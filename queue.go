package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

type queue struct {
	db       *sql.DB
	pipeline string
	slot     string
}

type progress struct {
	Capture   string `json:"capture"`
	Delivery  string `json:"delivery"`
	Pending   int64  `json:"pending"`
	Delivered int64  `json:"delivered"`
	Bytes     int64  `json:"bytes"`
	LatencyMS int64  `json:"latency_ms"`
}

func openQueue(path, pipeline string) (*queue, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	q := &queue{db: db, pipeline: pipeline, slot: "datarelay_v1"}
	_, err = db.Exec(`PRAGMA journal_mode=WAL;
 PRAGMA synchronous=FULL;
 PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS progress (
 id INTEGER PRIMARY KEY CHECK(id=1), pipeline TEXT NOT NULL,
 capture TEXT NOT NULL DEFAULT '', delivery TEXT NOT NULL DEFAULT '',
 delivered INTEGER NOT NULL DEFAULT 0, latency INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS pending (
 seq INTEGER PRIMARY KEY, pos TEXT UNIQUE NOT NULL, payload BLOB NOT NULL, count INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS bootstrap (slot TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS activity (id INTEGER PRIMARY KEY, message TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS throughput (bucket INTEGER PRIMARY KEY, delivered INTEGER NOT NULL);
 INSERT OR IGNORE INTO progress(id,pipeline) VALUES(1,?)`, pipeline)
	if err == nil {
		var stored string
		err = db.QueryRow("SELECT pipeline FROM progress").Scan(&stored)
		if err == nil && stored != pipeline {
			err = errors.New("state belongs to another pipeline")
		}
	}
	if err != nil {
		db.Close()
		return nil, err
	}
	return q, nil
}

type deliveryWindow struct {
	At   int64 `json:"at"`
	Rows int64 `json:"rows"`
}

func (q *queue) throughput(ctx context.Context, now int64) ([]deliveryWindow, error) {
	rows, err := q.db.QueryContext(ctx, "SELECT bucket,delivered FROM throughput WHERE bucket>=? ORDER BY bucket", now-3600)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	samples := []deliveryWindow{}
	for rows.Next() {
		var sample deliveryWindow
		if err := rows.Scan(&sample.At, &sample.Rows); err != nil {
			return nil, err
		}
		samples = append(samples, sample)
	}
	return samples, rows.Err()
}

func (q *queue) logActivity(message string) {
	_, err := q.db.Exec("INSERT INTO activity(message) VALUES(?)", message)
	if err == nil {
		_, _ = q.db.Exec("DELETE FROM activity WHERE id <= (SELECT max(id)-500 FROM activity)")
	}
}

func (q *queue) history() []string {
	rows, err := q.db.Query("SELECT message FROM activity ORDER BY id DESC LIMIT 50")
	if err != nil {
		return nil
	}
	defer rows.Close()
	var recent []string
	for rows.Next() {
		var line string
		if rows.Scan(&line) == nil {
			recent = append([]string{line}, recent...)
		}
	}
	return recent
}

func (q *queue) status(ctx context.Context) (progress, error) {
	var p progress
	err := q.db.QueryRowContext(ctx, `SELECT capture,delivery,delivered,latency,
 (SELECT coalesce(sum(count),0) FROM pending),
 (SELECT coalesce(sum(length(payload)),0) FROM pending) FROM progress`).Scan(&p.Capture, &p.Delivery, &p.Delivered, &p.LatencyMS, &p.Pending, &p.Bytes)
	return p, err
}

func (q *queue) save(ctx context.Context, batch transaction) error {
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	return storeBatch(ctx, tx, batch)
}

func storeBatch(ctx context.Context, tx *sql.Tx, batch transaction) error {
	payload, err := json.Marshal(batch)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO pending(pos,payload,count) VALUES(?,?,?)", batch.Position, payload, len(batch.Events))
	if err != nil {
		return err
	}
	if batch.Part > 0 {
		return nil
	}
	if _, err = tx.ExecContext(ctx, "UPDATE progress SET capture=?", batch.Position); err != nil {
		return err
	}
	return tx.Commit()
}

func (q *queue) next(ctx context.Context) (transaction, error) {
	var batch transaction
	var payload []byte
	err := q.db.QueryRowContext(ctx, "SELECT payload FROM pending ORDER BY seq LIMIT 1").Scan(&payload)
	if err != nil {
		return batch, err
	}
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.UseNumber()
	err = decoder.Decode(&batch)
	return batch, err
}

func (q *queue) finish(ctx context.Context, batch transaction) error {
	tx, err := q.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, "DELETE FROM pending WHERE pos=? AND seq=(SELECT min(seq) FROM pending)", batch.Position)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return fmt.Errorf("queue order mismatch at %s", batch.Position)
	}
	_, err = tx.ExecContext(ctx, "UPDATE progress SET delivery=CASE WHEN ?=0 THEN ? ELSE delivery END,delivered=delivered+?,latency=?", batch.Part, batch.Position, len(batch.Events), time.Since(batch.Committed).Milliseconds())
	if err != nil {
		return err
	}
	// Count delivered rows in five-second windows in the same commit as the checkpoint.
	bucket := time.Now().Unix() / 5 * 5
	if _, err = tx.ExecContext(ctx, `INSERT INTO throughput(bucket,delivered) VALUES(?,?)
	ON CONFLICT(bucket) DO UPDATE SET delivered=delivered+excluded.delivered`, bucket, len(batch.Events)); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM throughput WHERE bucket<?", bucket-3600); err != nil {
		return err
	}
	return tx.Commit()
}
