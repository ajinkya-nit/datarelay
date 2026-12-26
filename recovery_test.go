package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func pipelineFixture(t *testing.T) (*control, *pgx.Conn, *pgx.Conn) {
	t.Helper()
	if os.Getenv("DATARELAY_INTEGRATION") != "1" {
		t.Skip("integration disabled")
	}
	ctx := t.Context()
	admin, err := connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close(context.Background()) })
	name := fmt.Sprintf("test_%d", time.Now().UnixNano())
	src, dst := testDatabase(t, admin, name+"_source"), testDatabase(t, admin, name+"_sink")
	if err := setup(ctx, src, dst); err != nil {
		t.Fatal(err)
	}
	source, err := connect(ctx, src)
	if err != nil {
		t.Fatal(err)
	}
	dest, err := connect(ctx, dst)
	if err != nil {
		source.Close(ctx)
		t.Fatal(err)
	}
	t.Cleanup(func() { source.Close(context.Background()); dest.Close(context.Background()) })
	a := &control{ctx: ctx, source: src, destination: dst, path: filepath.Join(t.TempDir(), "relay.db"), name: name}
	if err := a.create(config{Tables: []string{"products"}}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		a.pause()
		a.engine.queue.db.Close()
		_, err := source.Exec(context.Background(), "SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE database=current_database()")
		if err != nil {
			t.Error(err)
		}
	})
	return a, source, dest
}

func waitProgress(t *testing.T, a *control, ready func(progress) bool) progress {
	t.Helper()
	until := time.Now().Add(20 * time.Second)
	for {
		p, err := a.engine.queue.status(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if ready(p) {
			return p
		}
		if time.Now().After(until) {
			t.Fatalf("timed out at %+v", p)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestOutageAndSlotRecovery(t *testing.T) {
	a, src, dst := pipelineFixture(t)
	ctx := t.Context()
	if _, err := src.Exec(ctx, "INSERT INTO products VALUES(1,'initial',10)"); err != nil {
		t.Fatal(err)
	}
	a.start()
	waitProgress(t, a, func(p progress) bool { return p.Delivered == 1 })
	a.pause()
	a.engine.connectSink = func(context.Context) (sinkConnector, error) { return nil, errors.New("simulated destination outage") }
	a.start()
	if _, err := src.Exec(ctx, `BEGIN; UPDATE products SET stock=9 WHERE id=1; INSERT INTO products VALUES (2,'second',20),(3,'third',30); DELETE FROM products WHERE id=2; COMMIT`); err != nil {
		t.Fatal(err)
	}
	waitProgress(t, a, func(p progress) bool { return p.Pending == 4 && p.Capture != p.Delivery })
	a.pause()
	a.engine.queue.db.Close()
	slot := a.engine.queue.slot
	e, err := newEngine(a.source, a.destination, a.path, a.engine.config)
	if err != nil {
		t.Fatal(err)
	}
	e.queue.slot = slot
	a.engine = e
	a.start()
	waitProgress(t, a, func(p progress) bool { return p.Delivered == 5 && p.Pending == 0 && p.Capture == p.Delivery })
	compare := func(target string) {
		t.Helper()
		var left, right string
		query := "SELECT coalesce(json_agg(t ORDER BY id)::text,'[]') FROM "
		if err := src.QueryRow(ctx, query+"products t").Scan(&left); err != nil {
			t.Fatal(err)
		}
		if err := dst.QueryRow(ctx, query+target+" t").Scan(&right); err != nil {
			t.Fatal(err)
		}
		if left != right {
			t.Fatalf("source %s, destination %s", left, right)
		}
	}
	compare("products")
	a.pause()
	if _, err := src.Exec(ctx, "SELECT pg_drop_replication_slot($1)", slot); err != nil {
		t.Fatal(err)
	}
	if _, err := src.Exec(ctx, "UPDATE products SET stock=1"); err != nil {
		t.Fatal(err)
	}
	m := manager{root: a, pipelines: map[string]*control{"default": a}}
	name, err := m.recover(ctx, a)
	if err != nil {
		t.Fatal(err)
	}
	next := m.pipelines[name]
	defer func() { next.pause(); next.engine.queue.db.Close() }()
	waitProgress(t, next, func(p progress) bool { return p.Delivered == 2 })
	compare(pgx.Identifier{name, "products"}.Sanitize())
	if a.shouldStart() {
		t.Fatal("old pipeline should stay paused")
	}
	var stock int
	if err := dst.QueryRow(ctx, "SELECT stock FROM products WHERE id=1").Scan(&stock); err != nil || stock != 9 {
		t.Fatalf("original destination changed: %v", err)
	}
}

func TestPipelineThroughput(t *testing.T) {
	a, src, _ := pipelineFixture(t)
	a.start()
	waitProgress(t, a, func(p progress) bool { return p.Delivery != "" })
	start := time.Now()
	for i := 0; i < 10; i++ {
		if _, err := src.Exec(t.Context(), "INSERT INTO products SELECT n,'benchmark',5 FROM generate_series($1::integer,$2::integer) n", i*100+1, (i+1)*100); err != nil {
			t.Fatal(err)
		}
	}
	p := waitProgress(t, a, func(p progress) bool { return p.Delivered == 1000 })
	elapsed := time.Since(start)
	t.Logf("End-to-end 1000 rows in 10 commits: %s, %.0f rows/s, last commit latency %d ms", elapsed, 1000/elapsed.Seconds(), p.LatencyMS)
}
