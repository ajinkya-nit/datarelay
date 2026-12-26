package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func testDatabase(t *testing.T, admin *pgx.Conn, name string) string {
	t.Helper()
	ctx := t.Context()
	quoted := pgx.Identifier{name}.Sanitize()
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+quoted); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if _, err := admin.Exec(ctx, "DROP DATABASE "+quoted); err != nil {
			t.Error(err)
		}
	})
	return "dbname=" + name
}

func TestPostgresPipeline(t *testing.T) {
	if os.Getenv("DATARELAY_INTEGRATION") != "1" {
		t.Skip("set DATARELAY_INTEGRATION=1 with local PG settings")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	admin, err := connect(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Close(context.Background()) })
	prefix := fmt.Sprintf("relay_test_%d", time.Now().UnixNano())
	source := testDatabase(t, admin, prefix+"_src")
	destination := testDatabase(t, admin, prefix+"_dst")
	if err := setup(ctx, source, destination); err != nil {
		t.Fatal(err)
	}
	src, err := connect(ctx, source)
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close(context.Background())
	sink, err := openSink(ctx, destination)
	if err != nil {
		t.Fatal(err)
	}
	defer sink.Close(context.Background())
	if _, err := src.Exec(ctx, "INSERT INTO products VALUES(1,'Laptop',5),(2,'Desk',0)"); err != nil {
		t.Fatal(err)
	}
	q, err := openQueue(filepath.Join(t.TempDir(), "queue.db"), prefix)
	if err != nil {
		t.Fatal(err)
	}
	defer q.db.Close()
	q.slot = prefix
	config := config{Tables: []string{"products", "orders"}, InStock: true}
	repl, position, err := startSource(ctx, source, config, q)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		repl.Close(context.Background())
		_, _ = src.Exec(context.Background(), "ROLLBACK")
		if _, err := src.Exec(context.Background(), "SELECT pg_drop_replication_slot($1)", q.slot); err != nil {
			t.Error(err)
		}
	}()
	apply := func(expected int) {
		t.Helper()
		batch, err := q.next(ctx)
		if err != nil || len(batch.Events) != expected {
			t.Fatalf("expected %d rows: %v %v", expected, batch, err)
		}
		for range 2 {
			if err = deliver(ctx, sink, prefix, batch); err != nil {
				t.Fatal(err)
			}
		}
		if err := q.finish(ctx, batch); err != nil {
			t.Fatal(err)
		}
	}
	apply(1)
	if _, err = src.Exec(ctx, `BEGIN; UPDATE products SET stock=0 WHERE id=1;
 UPDATE products SET stock=7 WHERE id=2; INSERT INTO orders VALUES(3,2,1); COMMIT`); err != nil {
		t.Fatal(err)
	}
	readCtx, stop := context.WithCancel(ctx)
	defer stop()
	err = stream(readCtx, repl, q.slot, position, func(ctx context.Context, batch transaction) error {
		if err := q.save(ctx, batch); err != nil {
			return err
		}
		stop()
		return nil
	})
	if readCtx.Err() == nil || ctx.Err() != nil {
		t.Fatalf("capture failed: %v", err)
	}
	apply(3)
	var count, stock int
	if err = sink.QueryRow(ctx, "SELECT count(*),max(stock) FROM products").Scan(&count, &stock); err != nil || count != 1 || stock != 7 {
		t.Fatalf("destination products: %d %d %v", count, stock, err)
	}
	if err = sink.QueryRow(ctx, "SELECT count(*) FROM orders").Scan(&count); err != nil || count != 1 {
		t.Fatalf("destination orders: %d %v", count, err)
	}
	bad := transaction{Position: "F/FF", Events: []ChangeEvent{
		{Table: "products", Operation: "DELETE", PrimaryKey: map[string]any{"id": json.Number("2")}},
		{Table: "orders", Operation: "INVALID", PrimaryKey: map[string]any{"id": json.Number("3")}},
	}}
	if err := deliver(ctx, sink, prefix, bad); err == nil {
		t.Fatal("expected rollback")
	}
	if err = sink.QueryRow(ctx, "SELECT count(*) FROM products").Scan(&count); err != nil || count != 1 {
		t.Fatalf("partial commit: %d %v", count, err)
	}
}

func BenchmarkQueue(b *testing.B) {
	q, err := openQueue(filepath.Join(b.TempDir(), "queue.db"), "bench")
	if err != nil {
		b.Fatal(err)
	}
	defer q.db.Close()
	batch := transaction{Events: make([]ChangeEvent, 100)}
	for i := range batch.Events {
		batch.Events[i] = ChangeEvent{Table: "products", Operation: "INSERT", After: map[string]any{"id": i, "name": "Laptop", "stock": 49}}
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		batch.Position = fmt.Sprint(i)
		batch.Committed = time.Now()
		if err := q.save(b.Context(), batch); err != nil {
			b.Fatal(err)
		}
		saved, err := q.next(b.Context())
		if err != nil {
			b.Fatal(err)
		}
		if err := q.finish(b.Context(), saved); err != nil {
			b.Fatal(err)
		}
	}
	b.ReportMetric(float64(b.N*100)/b.Elapsed().Seconds(), "rows/s")
}
