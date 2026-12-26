package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

const address = "127.0.0.1:8080"

type control struct {
	name                      string
	mu                        sync.Mutex
	ctx                       context.Context
	source, destination, path string
	engine                    *engine
	cancel                    context.CancelFunc
	done                      chan struct{}
}

func (a *control) create(c config) error {
	if err := c.validate(); err != nil {
		return err
	}
	if a.name == "" && (c.SourceRef != "" || c.DestinationRef != "") {
		return errors.New("use a named pipeline for connection aliases")
	}
	if err := checkConnections(c, a.source, a.destination); err != nil {
		return err
	}
	if a.engine != nil {
		return errors.New("pipeline already configured")
	}
	e, err := newEngine(a.source, a.destination, a.path, c)
	if err != nil {
		return err
	}
	if a.name != "" {
		e.queue.slot = "datarelay_" + a.name
	}
	data, err := json.Marshal(c)
	if err == nil {
		err = os.WriteFile(a.path+".json.tmp", data, 0600)
	}
	if err == nil {
		err = os.Rename(a.path+".json.tmp", a.path+".json")
	}
	if err != nil {
		e.queue.db.Close()
		return err
	}
	a.engine = e
	return nil
}

func (a *control) start() {
	if a.cancel != nil {
		return
	}
	ctx, cancel := context.WithCancel(a.ctx)
	a.cancel = cancel
	a.done = make(chan struct{})
	go func() { defer close(a.done); a.engine.run(ctx) }()
}

func (a *control) pause() {
	if a.cancel == nil {
		return
	}
	a.cancel()
	<-a.done
	a.cancel = nil
}

func endpoint(dsn string) string {
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		return "Configured destination"
	}
	return fmt.Sprintf("%s:%d / %s", cfg.Host, cfg.Port, cfg.Database)
}

func (a *control) status(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	defer a.mu.Unlock()
	target := endpoint(a.destination)
	if a.engine != nil && a.engine.config.Kind != "" && a.engine.config.Kind != "postgres" {
		target = a.engine.config.Kind
	}
	result := map[string]any{"source": endpoint(a.source), "destination": target, "running": a.cancel != nil}
	if e := a.engine; e != nil {
		p, err := e.queue.status(r.Context())
		if err != nil {
			http.Error(w, "queue unavailable", 500)
			return
		}
		now := time.Now().Unix()
		samples, err := e.queue.throughput(r.Context(), now)
		if err != nil {
			http.Error(w, "metrics unavailable", 500)
			return
		}
		result["throughput"] = samples
		result["server_time"] = now
		e.mu.Lock()
		defer e.mu.Unlock()
		result["config"] = e.config
		result["progress"] = p
		result["health"] = e.health
		result["failures"] = e.failures
		result["recent"] = e.recent
		result["wal_bytes"] = e.walBytes
		result["wal_status"] = e.walStatus
		if a.cancel != nil && p.Pending > 0 && time.Since(e.lastDelivery) > 30*time.Second {
			result["alert"] = "Delivery has stalled for more than 30 seconds"
		}
		if e.walStatus == "lost" || (e.walStatus == "missing" && p.Capture != "") {
			result["recoverable"] = true
			result["alert"] = "Replication slot lost. A fresh snapshot is required."
		} else if e.walStatus == "unreserved" || e.walBytes > 768<<20 {
			result["alert"] = "High WAL retention. Check source and destination connectivity."
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(result)
}

func (a *control) change(w http.ResponseWriter, r *http.Request) {
	if !localJSON(r) {
		http.Error(w, "local JSON requests only", 403)
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.ctx.Err() != nil {
		http.Error(w, "shutting down", 503)
		return
	}
	switch r.PathValue("action") {
	case "create":
		var c config
		if err := decodeConfig(w, r, &c); err != nil {
			http.Error(w, "invalid configuration", 400)
			return
		}
		if err := a.create(c); err != nil {
			http.Error(w, err.Error(), 409)
			return
		}
		a.start()
	case "start":
		if a.engine == nil {
			http.Error(w, "create a pipeline first", 409)
			return
		}
		if err := a.persistPause(false); err != nil {
			http.Error(w, "cannot update state", 500)
			return
		}
		a.start()
	case "pause":
		if err := a.persistPause(true); err != nil {
			http.Error(w, "cannot update state", 500)
			return
		}
		a.pause()
	default:
		http.NotFound(w, r)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func dashboard(ctx context.Context, source, destination, path string, c config, start bool) error {
	if _, err := os.Stat("web/dist/index.html"); err != nil {
		return errors.New("build dashboard first with npm run build --prefix web")
	}
	listener, err := net.Listen("tcp", address)
	if err != nil {
		return err
	}
	defer listener.Close()
	a := &control{ctx: ctx, source: source, destination: destination, path: path}
	token, err := dashboardToken(path)
	if err != nil {
		return err
	}
	m := &manager{root: a, token: token, pipelines: map[string]*control{"default": a}}
	defer m.close()
	data, err := os.ReadFile(path + ".json")
	if err == nil {
		if err := json.Unmarshal(data, &c); err != nil {
			return err
		}
		if err := c.validate(); err != nil {
			return err
		}
		a.engine, err = newEngine(source, destination, path, c)
		if err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	} else if _, err := os.Stat(path); err == nil || start {
		if err := a.create(c); err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	if start && a.shouldStart() {
		a.start()
	}
	mux := http.NewServeMux()
	if err = m.restore(start); err != nil {
		return err
	}
	m.routes(mux)
	mux.Handle("GET /", http.FileServer(http.Dir(filepath.Join("web", "dist"))))
	server := http.Server{ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != address && r.Host != "localhost:8080" {
			http.Error(w, "invalid host", 403)
			return
		}
		mux.ServeHTTP(w, r)
	})}
	log.Print("Dashboard at http://" + address)
	go func() { <-ctx.Done(); server.Close() }()
	err = server.Serve(listener)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}
