package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"os"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

type engine struct {
	source, destination string
	config              config
	queue               *queue
	wake                chan struct{}
	mu                  sync.Mutex
	health              map[string]string
	failures            int64
	recent              []string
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
	e.recent = append(e.recent, time.Now().Format("15:04:05")+"  "+line)
	if len(e.recent) > 12 {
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
	conn, start, err := startSource(ctx, e.source, e.config, e.queue)
	if err != nil {
		return err
	}
	defer conn.Close(context.Background())
	e.report("source", "streaming")
	e.notify()
	return stream(ctx, conn, e.queue.slot, start, func(ctx context.Context, batch transaction) error {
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
	conn, err := openSink(ctx, e.destination)
	if err != nil {
		return err
	}
	defer conn.Close(context.Background())
	e.report("destination", "connected")
	for ctx.Err() == nil {
		batch, err := e.queue.next(ctx)
		if errors.Is(err, sql.ErrNoRows) {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-e.wake:
			case <-time.After(5 * time.Second):
				if err := conn.Ping(ctx); err != nil {
					return err
				}
			}
			continue
		}
		if err != nil {
			return err
		}
		if err = deliver(ctx, conn, e.queue.pipeline, batch); err != nil {
			return err
		}
		if err = e.queue.finish(ctx, batch); err != nil {
			return err
		}
		e.mu.Lock()
		e.record(fmt.Sprintf("Delivered %d changes at %s", len(batch.Events), batch.Position))
		e.mu.Unlock()
	}
	return ctx.Err()
}

func (e *engine) run(ctx context.Context) {
	var workers sync.WaitGroup
	workers.Go(func() { e.retry(ctx, "source", e.capture) })
	workers.Go(func() { e.retry(ctx, "destination", e.delivery) })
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
	if err := checkEndpoints(source, destination); err != nil {
		return err
	}
	if initialize {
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
	id := fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%q:%q:%v", source, destination, c))))
	q, err := openQueue(path, id)
	if err != nil {
		return nil, err
	}
	e := &engine{source: source, destination: destination, config: c, queue: q, wake: make(chan struct{}, 1), health: map[string]string{}}
	return e, nil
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
