package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pglogrepl"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type postgresSource struct {
	dsn    string
	config config
	ready  func()
}

func (s postgresSource) capture(ctx context.Context, q *queue, save func(context.Context, transaction) error) error {
	conn, start, err := startSource(ctx, s.dsn, s.config, q)
	if err != nil {
		return err
	}
	defer conn.Close(context.Background())
	s.ready()
	return stream(ctx, conn, q.slot, start, save)
}

func snapshot(ctx context.Context, db *pgx.Conn, c config, point pglogrepl.CreateReplicationSlotResult, catalog map[string]tableInfo) (transaction, error) {
	batch := transaction{Position: point.ConsistentPoint, Committed: time.Now()}
	tx, err := db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return batch, err
	}
	defer tx.Rollback(context.Background())
	// The exported snapshot is valid until the next command on the replication connection.
	if _, err = tx.Exec(ctx, "SET TRANSACTION SNAPSHOT '"+strings.ReplaceAll(point.SnapshotName, "'", "''")+"'"); err != nil {
		return batch, err
	}
	for _, table := range c.Tables {
		keys := catalog[table].keys()
		var fields []string
		for _, col := range catalog[table].Columns {
			fields = append(fields, pgx.Identifier{col.Name}.Sanitize())
		}
		rows, err := tx.Query(ctx, "SELECT "+strings.Join(fields, ",")+" FROM "+c.from(table), pgx.QueryResultFormats{pgx.TextFormatCode})
		if err != nil {
			return batch, err
		}
		for rows.Next() {
			row := map[string]any{}
			for i, field := range rows.FieldDescriptions() {
				raw := rows.RawValues()[i]
				if raw == nil {
					row[field.Name] = nil
				} else {
					row[field.Name] = value(field.DataTypeOID, raw)
				}
			}
			key := map[string]any{}
			for _, name := range keys {
				key[name] = row[name]
			}
			batch.Events = append(batch.Events, ChangeEvent{EventID: fmt.Sprintf("%s:%d", batch.Position, len(batch.Events)), LSN: batch.Position, Operation: "INSERT", Table: table, PrimaryKey: key, After: row})
		}
		if err = rows.Err(); err != nil {
			return batch, err
		}
	}
	return batch, tx.Commit(ctx)
}

func startSource(ctx context.Context, source string, c config, q *queue) (*pgconn.PgConn, string, error) {
	db, err := connect(ctx, source)
	if err != nil {
		return nil, "", err
	}
	defer db.Close(context.Background())
	catalog, err := discover(ctx, db)
	if err != nil {
		return nil, "", err
	}
	if err = c.checkCatalog(catalog); err != nil {
		return nil, "", err
	}
	state, err := q.status(ctx)
	if err != nil {
		return nil, "", err
	}
	cfg := db.Config().Config.Copy()
	cfg.RuntimeParams["replication"] = "database"
	repl, err := pgconn.ConnectConfig(ctx, cfg)
	if err != nil {
		return nil, "", err
	}
	ready := false
	defer func() {
		if !ready {
			repl.Close(context.Background())
		}
	}()
	var confirmed string
	err = db.QueryRow(ctx, `SELECT coalesce(confirmed_flush_lsn::text,'') FROM pg_replication_slots WHERE slot_name=$1 AND database=current_database() AND plugin='pgoutput' AND wal_status<>'lost'`, q.slot).Scan(&confirmed)
	if state.Capture != "" {
		if err != nil {
			return nil, "", fmt.Errorf("source slot missing or lost: %w", err)
		}
		server, err := pglogrepl.ParseLSN(confirmed)
		if err != nil {
			return nil, "", err
		}
		local, err := pglogrepl.ParseLSN(state.Capture)
		if err != nil {
			return nil, "", err
		}
		if server > local {
			return nil, "", errors.New("source is ahead of local state; restore the matching queue")
		}
		ready = true
		return repl, state.Capture, nil
	}
	if err == nil {
		return nil, "", errors.New("existing replication slot without local checkpoint; restore the queue before starting")
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, "", err
	}
	// Own a dedicated publication. A pre-existing one may belong to another pipeline.
	if c.InStock {
		// PostgreSQL needs the previous stock value to classify filter transitions.
		if _, err = db.Exec(ctx, "ALTER TABLE public.products REPLICA IDENTITY FULL"); err != nil {
			return nil, "", err
		}
	}
	if _, err = db.Exec(ctx, c.publicationSQL()); err != nil {
		return nil, "", err
	}
	point, err := pglogrepl.CreateReplicationSlot(ctx, repl, q.slot, "pgoutput", pglogrepl.CreateReplicationSlotOptions{SnapshotAction: "EXPORT_SNAPSHOT"})
	if err != nil {
		return nil, "", err
	}
	batch, err := snapshot(ctx, db, c, point, catalog)
	if err != nil {
		return nil, "", err
	}
	if err = q.save(ctx, batch); err != nil {
		return nil, "", err
	}
	ready = true
	return repl, batch.Position, nil
}
