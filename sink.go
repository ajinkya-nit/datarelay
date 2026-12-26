package main

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type postgresSink struct{ conn *pgx.Conn }

func (s postgresSink) apply(ctx context.Context, pipeline string, batch transaction) error {
	return deliver(ctx, s.conn, pipeline, batch)
}
func (s postgresSink) ping(ctx context.Context) error { return s.conn.Ping(ctx) }
func (s postgresSink) close()                         { s.conn.Close(context.Background()) }

func applyRow(ctx context.Context, tx pgx.Tx, event ChangeEvent) error {
	if !validName(event.Table) || len(event.PrimaryKey) == 0 {
		return fmt.Errorf("unknown destination table %q", event.Table)
	}
	table := tableID(event.Table).Sanitize()
	var err error
	var args []any
	var where []string
	add := func(v any) string {
		if v != nil {
			v = fmt.Sprint(v)
		}
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	predicate := func() string {
		for name, value := range event.PrimaryKey {
			where = append(where, pgx.Identifier{name}.Sanitize()+"="+add(value))
		}
		return strings.Join(where, " AND ")
	}
	if event.Operation == "DELETE" {
		_, err = tx.Exec(ctx, "DELETE FROM "+table+" WHERE "+predicate(), args...)
		return err
	}
	names := make([]string, 0, len(event.After))
	for name := range event.After {
		names = append(names, name)
	}
	sort.Strings(names)
	cols := make([]string, 0, len(names))
	placeholders := make([]string, 0, len(names))

	for _, name := range names {
		cols = append(cols, pgx.Identifier{name}.Sanitize())
		placeholders = append(placeholders, add(event.After[name]))
	}
	switch event.Operation {
	case "INSERT":
		_, err = tx.Exec(ctx, "INSERT INTO "+table+" ("+strings.Join(cols, ",")+") VALUES ("+strings.Join(placeholders, ",")+")", args...)
	case "UPDATE":

		sql := "UPDATE " + table + " SET (" + strings.Join(cols, ",") + ")=ROW(" + strings.Join(placeholders, ",") + ") WHERE " + predicate()
		tag, e := tx.Exec(ctx, sql, args...)
		if e != nil {
			return e
		}
		if tag.RowsAffected() != 1 {
			return fmt.Errorf("missing destination row in %s", event.Table)
		}
	default:
		return fmt.Errorf("unsupported operation %q", event.Operation)
	}
	return err
}

func deliver(ctx context.Context, conn *pgx.Conn, pipeline string, batch transaction) error {
	position := batch.Position
	if batch.Part > 0 {
		pipeline += fmt.Sprintf("/snapshot/%d", batch.Part)
		position, _, _ = strings.Cut(position, "#")
	}
	return pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
		// A crash after this commit can cause redelivery. The marker and rows share a transaction.
		tag, err := tx.Exec(ctx, `INSERT INTO public.datarelay_applied(pipeline,position) VALUES($1,$2)
 ON CONFLICT DO NOTHING`, pipeline, position)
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
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		return nil, err
	}
	// Send PostgreSQL text values through the destination column's input function.
	cfg.DefaultQueryExecMode = pgx.QueryExecModeExec
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	conn, err := pgx.ConnectConfig(ctx, cfg)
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
