package main

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
)

type postgresSink struct{ conn *pgx.Conn }

func (s postgresSink) apply(ctx context.Context, pipeline string, batch transaction) error {
	return deliver(ctx, s.conn, pipeline, batch)
}
func (s postgresSink) ping(ctx context.Context) error { return s.conn.Ping(ctx) }
func (s postgresSink) close()                         { s.conn.Close(context.Background()) }

func applyRow(ctx context.Context, tx pgx.Tx, event ChangeEvent) error {
	if demoTables[event.Table] == "" {
		return fmt.Errorf("unknown destination table %q", event.Table)
	}
	table := pgx.Identifier{"public", event.Table}.Sanitize()
	key, ok := event.PrimaryKey["id"].(json.Number)
	if !ok {
		return fmt.Errorf("expected an integer id")
	}
	id, err := key.Int64()
	if err != nil {
		return err
	}
	if event.Operation == "DELETE" {
		_, err = tx.Exec(ctx, "DELETE FROM "+table+" WHERE id=$1", id)
		return err
	}
	names := make([]string, 0, len(event.After))
	for name := range event.After {
		names = append(names, name)
	}
	sort.Strings(names)
	cols := make([]string, 0, len(names))
	placeholders := make([]string, 0, len(names))
	args := make([]any, 0, len(names))
	for _, name := range names {
		cols = append(cols, pgx.Identifier{name}.Sanitize())
		placeholders = append(placeholders, fmt.Sprintf("$%d", len(cols)))
		v := event.After[name]
		if num, ok := v.(json.Number); ok {
			v, err = num.Int64()
			if err != nil {
				return err
			}
		}
		args = append(args, v)
	}
	switch event.Operation {
	case "INSERT":
		_, err = tx.Exec(ctx, "INSERT INTO "+table+" ("+strings.Join(cols, ",")+") VALUES ("+strings.Join(placeholders, ",")+")", args...)
	case "UPDATE":
		args = append(args, id)
		sql := "UPDATE " + table + " SET (" + strings.Join(cols, ",") + ")=ROW(" + strings.Join(placeholders, ",") + ") WHERE id=$" + fmt.Sprint(len(args))
		tag, e := tx.Exec(ctx, sql, args...)
		if e != nil {
			return e
		}
		if tag.RowsAffected() != 1 {
			return fmt.Errorf("missing destination row %s/%d", event.Table, id)
		}
	default:
		return fmt.Errorf("unsupported operation %q", event.Operation)
	}
	return err
}

func deliver(ctx context.Context, conn *pgx.Conn, pipeline string, batch transaction) error {
	return pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
		// A crash after this commit can cause redelivery. The marker and rows share a transaction.
		tag, err := tx.Exec(ctx, `INSERT INTO public.datarelay_applied(pipeline,position) VALUES($1,$2)
 ON CONFLICT DO NOTHING`, pipeline, batch.Position)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		for _, event := range batch.Events {
			if err := applyRow(ctx, tx, event); err != nil {
				return fmt.Errorf("%s: %w", event.EventID, err)
			}
		}
		return nil
	})
}

func openSink(ctx context.Context, dsn string) (*pgx.Conn, error) {
	conn, err := connect(ctx, dsn)
	if err != nil {
		return nil, err
	}
	_, err = conn.Exec(ctx, `CREATE TABLE IF NOT EXISTS public.datarelay_applied(
 pipeline text NOT NULL, position pg_lsn NOT NULL, PRIMARY KEY(pipeline,position))`)
	if err != nil {
		conn.Close(context.Background())
		return nil, err
	}
	return conn, nil
}
