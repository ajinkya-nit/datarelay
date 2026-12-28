package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

// A source owns its cursor. The sink must commit a whole batch or roll it back.
type sourceConnector interface {
	capture(context.Context, *queue, func(context.Context, transaction) error) error
}

type sinkConnector interface {
	apply(context.Context, string, transaction) error
	ping(context.Context) error
	close()
}

type engine struct {
	source       sourceConnector
	connectSink  func(context.Context) (sinkConnector, error)
	config       config
	queue        *queue
	wake         chan struct{}
	mu           sync.Mutex
	health       map[string]string
	failures     int64
	recent       []string
	walBytes     int64
	walStatus    string
	lastDelivery time.Time
}

func (e *engine) report(stage, status string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.health[stage] != status {
		e.record(stage + ": " + status)
	}
	e.health[stage] = status
}

func (e *engine) record(line string) {
	log.Print(line)
	entry := time.Now().Format("2006-01-02 15:04:05") + "  " + line
	e.queue.logActivity(entry)
	e.recent = append(e.recent, entry)
	if len(e.recent) > 50 {
		e.recent = e.recent[1:]
	}
}

func (e *engine) retry(ctx context.Context, stage string, run func(context.Context) error) {
	delay := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		err := run(ctx)
		if ctx.Err() != nil {
			return
		}
		e.mu.Lock()
		e.failures++
		e.mu.Unlock()
		if time.Since(started) > 30*time.Second {
			delay = time.Second
		}
		e.report(stage, fmt.Sprintf("retry in %s: %v", delay, err))
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(delay*2, 30*time.Second)
	}
}

func (e *engine) capture(ctx context.Context) error {
	e.report("source", "connecting")
	return e.source.capture(ctx, e.queue, func(ctx context.Context, batch transaction) error {
		e.report("source", "streaming")
		if err := e.queue.save(ctx, batch); err != nil {
			return err
		}
		e.notify()
		for {
			p, err := e.queue.status(ctx)
			if err != nil {
				return err
			}
			if p.Bytes < 64<<20 {
				break
			}
			e.report("source", "waiting for queue space")
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(time.Second):
			}
		}
		e.report("source", "streaming")
		return nil
	})
}

func (e *engine) notify() {
	select {
	case e.wake <- struct{}{}:
	default:
	}
}

func (e *engine) delivery(ctx context.Context) error {
	e.report("destination", "connecting")
	conn, err := e.connectSink(ctx)
	if err != nil {
		return err
	}
	defer conn.close()
	e.report("destination", "connected")
	for ctx.Err() == nil {
		batch, err := e.queue.next(ctx)
		if errors.Is(err, sql.ErrNoRows) {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-e.wake:
			case <-time.After(5 * time.Second):
				if err := conn.ping(ctx); err != nil {
					return err
				}
			}
			continue
		}
		if err != nil {
			return err
		}
		if err = e.config.transform(&batch); err != nil {
			return err
		}
		if err = conn.apply(ctx, e.queue.pipeline, batch); err != nil {
			return err
		}
		if err = e.queue.finish(ctx, batch); err != nil {
			return err
		}
		e.mu.Lock()
		e.lastDelivery = time.Now()
		e.record(fmt.Sprintf("Delivered %d changes at %s", len(batch.Events), batch.Position))
		e.mu.Unlock()
	}
	return ctx.Err()
}

func (e *engine) run(ctx context.Context) {
	var workers sync.WaitGroup
	workers.Go(func() { e.retry(ctx, "source", e.capture) })
	workers.Go(func() { e.retry(ctx, "destination", e.delivery) })
	workers.Go(func() { e.monitor(ctx) })
	workers.Wait()
}

func launch(ctx context.Context, c config, path string, initialize, start, serve bool) error {
	if err := c.validate(); err != nil {
		return err
	}
	source, destination := os.Getenv("DATARELAY_SOURCE"), os.Getenv("DATARELAY_DESTINATION")
	if destination == "" {
		return errors.New("set DATARELAY_DESTINATION")
	}
	if err := checkConnections(c, source, destination); err != nil {
		return err
	}
	if initialize && (c.Kind == "" || c.Kind == "postgres") {
		if err := setup(ctx, source, destination); err != nil {
			return err
		}
		if !start && !serve {
			return nil
		}
	}
	if serve {
		return dashboard(ctx, source, destination, path, c, start)
	}
	e, err := newEngine(source, destination, path, c)
	if err != nil {
		return err
	}
	defer e.queue.db.Close()
	e.run(ctx)
	return nil
}

func newEngine(source, destination, path string, c config) (*engine, error) {
	// Keep the original pipeline identity for existing queues.
	key := fmt.Sprintf("%q:%q:{%v %t}", source, destination, c.Tables, c.InStock)
	if c.HideEmail {
		key += ":hide-email"
	}
	if c.Kind != "" && c.Kind != "postgres" {
		key += ":" + c.Kind
	}
	if c.SourceRef != "" || c.DestinationRef != "" {
		key += fmt.Sprintf("%q:%q", c.SourceRef, c.DestinationRef)
	}
	if len(c.Mappings) > 0 {
		data, err := json.Marshal(c.Mappings)
		if err != nil {
			return nil, err
		}
		key += string(data)
	}
	id := fmt.Sprintf("%x", sha256.Sum256([]byte(key)))
	q, err := openQueue(path, id)
	if err != nil {
		return nil, err
	}
	e := &engine{config: c, queue: q, wake: make(chan struct{}, 1), health: map[string]string{}}
	e.recent = q.history()
	e.lastDelivery = time.Now()
	e.source = postgresSource{source, c, func() { e.report("source", "streaming"); e.notify() }}
	e.connectSink = func(ctx context.Context) (sinkConnector, error) {
		switch c.Kind {
		case "redis":
			return openRedis(ctx, destination)
		case "elasticsearch":
			return openSearch(ctx, destination)
		}
		conn, err := openSink(ctx, destination)
		if err != nil {
			return nil, err
		}
		return postgresSink{conn}, nil
	}
	return e, nil
}

func checkConnections(c config, source, destination string) error {
	kind := c.Kind
	if kind == "" {
		kind = "postgres"
	}
	if describeConnection("destination", "", destination).Kind != kind {
		return errors.New("destination connector does not match the configured endpoint")
	}
	if c.Kind == "redis" || c.Kind == "elasticsearch" {
		_, err := pgx.ParseConfig(source)
		return err
	}
	return checkEndpoints(source, destination)
}

func checkEndpoints(source, destination string) error {
	a, err := pgx.ParseConfig(source)
	if err != nil {
		return err
	}
	b, err := pgx.ParseConfig(destination)
	if err != nil {
		return err
	}
	if a.Host == b.Host && a.Port == b.Port && a.Database == b.Database {
		return errors.New("source and destination must be different databases")
	}
	return nil
}
