package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSnapshotRestart(t *testing.T) {
	if os.Getenv("DATARELAY_INTEGRATION") != "1" {
		t.Skip("integration disabled")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	admin, err := connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close(context.Background()) })
	name := fmt.Sprintf("datarelay_test_%d", time.Now().UnixNano())
	source := testDatabase(t, admin, name+"_src")
	db, err := connect(ctx, source)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close(context.Background())
	if _, err = db.Exec(ctx, "CREATE TABLE events(k int PRIMARY KEY); INSERT INTO events SELECT generate_series(1,1001)"); err != nil {
		t.Fatal(err)
	}
	q, err := openQueue(filepath.Join(t.TempDir(), "queue.db"), name)
	if err != nil {
		t.Fatal(err)
	}
	defer q.db.Close()
	q.slot = name
	cfg := config{Tables: []string{"events"}}
	if _, err = q.db.Exec("INSERT INTO bootstrap(slot) VALUES(?)", name); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(ctx, cfg.publicationSQL(name)); err != nil {
		t.Fatal(err)
	}
	repl, pos, err := startSource(ctx, source, cfg, q)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		repl.Close(context.Background())
		if _, err = db.Exec(context.Background(), "SELECT pg_drop_replication_slot($1)", name); err != nil {
			t.Error(err)
		}
	}()
	for i, n := range []int{500, 500, 1} {
		batch, err := q.next(ctx)
		if err != nil || len(batch.Events) != n {
			t.Fatalf("chunk %d: %d rows, %v", i, len(batch.Events), err)
		}
		if err = q.finish(ctx, batch); err != nil {
			t.Fatal(err)
		}
		p, err := q.status(ctx)
		if err != nil || p.Capture != pos || (i < 2 && p.Delivery != "") || (i == 2 && p.Delivery != pos) {
			t.Fatalf("checkpoint: %v %v", p, err)
		}
	}
}
