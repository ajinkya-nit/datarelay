package main

import (
	"context"
	"errors"
	"github.com/jackc/pgx/v5"
	"time"
)

func (e *engine) monitor(ctx context.Context) {
	src, ok := e.source.(postgresSource)
	if !ok {
		return
	}
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		var retained int64
		var status string
		queryCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		db, err := connect(queryCtx, src.dsn)
		if err == nil {
			err = db.QueryRow(queryCtx, `SELECT coalesce(pg_wal_lsn_diff(pg_current_wal_lsn(),restart_lsn),0)::bigint,coalesce(wal_status,'unknown')
 FROM pg_replication_slots WHERE slot_name=$1 AND database=current_database()`, e.queue.slot).Scan(&retained, &status)
			db.Close(context.Background())
		}
		cancel()
		if errors.Is(err, pgx.ErrNoRows) {
			status = "missing"
		} else if err != nil {
			status = "unavailable"
		}
		e.mu.Lock()
		e.walBytes = retained
		e.walStatus = status
		e.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
