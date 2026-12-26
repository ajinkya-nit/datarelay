package main

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"
)

func TestQueueRestart(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "queue.db")
	q, err := openQueue(path, "test")
	if err != nil {
		t.Fatal(err)
	}
	for _, pos := range []string{"0/9", "0/10"} {
		batch := transaction{Position: pos, Committed: time.Now(), Events: []ChangeEvent{{PrimaryKey: map[string]any{"id": json.Number("9007199254740993")}}}}
		if err := q.save(ctx, batch); err != nil {
			t.Fatal(err)
		}
	}
	q.db.Close()
	q, err = openQueue(path, "test")
	if err != nil {
		t.Fatal(err)
	}
	defer q.db.Close()
	batch, err := q.next(ctx)
	if err != nil || batch.Position != "0/9" || batch.Events[0].PrimaryKey["id"] != json.Number("9007199254740993") {
		t.Fatalf("wrong batch: %v %v", batch, err)
	}
	if err = q.finish(ctx, batch); err != nil {
		t.Fatal(err)
	}
	samples, err := q.throughput(ctx, time.Now().Unix())
	if err != nil || len(samples) != 1 || samples[0].Rows != 1 {
		t.Fatalf("delivery history: %v %v", samples, err)
	}
	if err := q.finish(ctx, batch); err == nil {
		t.Fatal("duplicate completion accepted")
	}
	samples, err = q.throughput(ctx, time.Now().Unix())
	if err != nil || len(samples) != 1 || samples[0].Rows != 1 {
		t.Fatal("duplicate delivery counted twice")
	}
	p, err := q.status(ctx)
	if err != nil || p.Capture != "0/10" || p.Delivery != "0/9" || p.Pending != 1 || p.Delivered != 1 {
		t.Fatalf("wrong progress: %v %v", p, err)
	}
}
