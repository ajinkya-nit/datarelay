package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestMappedPipeline(t *testing.T) {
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
	name := fmt.Sprintf("relay_map_%d", time.Now().UnixNano())
	srcDSN, dstDSN := testDatabase(t, admin, name+"_src"), testDatabase(t, admin, name+"_dst")
	src, err := connect(ctx, srcDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer src.Close(context.Background())
	dst, err := openSink(ctx, dstDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer dst.Close(context.Background())
	if _, err = src.Exec(ctx, `CREATE SCHEMA shop; CREATE TABLE shop.stock(tenant text, sku uuid, units text, private text, PRIMARY KEY(tenant,sku));
 INSERT INTO shop.stock VALUES('a','12345678-1234-1234-1234-123456789012','17','hidden')`); err != nil {
		t.Fatal(err)
	}
	if _, err = dst.Exec(ctx, "CREATE TABLE inventory(account text, sku uuid, quantity bigint, PRIMARY KEY(account,sku))"); err != nil {
		t.Fatal(err)
	}
	cfg := config{Tables: []string{"shop.stock"}, Mappings: map[string]mapping{"shop.stock": {Target: "inventory", Rename: map[string]string{"tenant": "account", "units": "quantity"}, Convert: map[string]string{"units": "integer"}, Omit: []string{"private"}}}}
	q, err := openQueue(filepath.Join(t.TempDir(), "state.db"), name)
	if err != nil {
		t.Fatal(err)
	}
	defer q.db.Close()
	q.slot = name
	repl, position, err := startSource(ctx, srcDSN, cfg, q)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		repl.Close(context.Background())
		if _, err := src.Exec(context.Background(), "SELECT pg_drop_replication_slot($1)", name); err != nil {
			t.Error(err)
		}
	}()
	apply := func(want int) {
		t.Helper()
		batch, err := q.next(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if err = cfg.transform(&batch); err != nil {
			t.Fatal(err)
		}
		if err = deliver(ctx, dst, name, batch); err != nil {
			t.Fatal(err)
		}
		if err = q.finish(ctx, batch); err != nil {
			t.Fatal(err)
		}
		var got int
		if err = dst.QueryRow(ctx, "SELECT quantity FROM inventory WHERE account='a'").Scan(&got); err != nil || got != want {
			t.Fatalf("quantity %d, want %d: %v", got, want, err)
		}
	}
	apply(17)
	if _, err = src.Exec(ctx, "UPDATE shop.stock SET units='20'"); err != nil {
		t.Fatal(err)
	}
	read, cancelRead := context.WithCancel(ctx)
	defer cancelRead()
	err = stream(read, repl, name, position, func(ctx context.Context, batch transaction) error {
		if err := q.save(ctx, batch); err != nil {
			return err
		}
		cancelRead()
		return nil
	})
	if read.Err() == nil || ctx.Err() != nil {
		t.Fatal(err)
	}
	apply(20)
}
