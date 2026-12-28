package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/jackc/pgx/v5"
)

// A lost slot cannot provide the missing changes. Rebuild into a separate copy
// so a user can inspect the old destination before switching readers.
func (m *manager) recover(ctx context.Context, old *control) (string, error) {
	if old.engine == nil {
		return "", errors.New("pipeline is not configured")
	}
	e := old.engine
	db, err := connect(ctx, old.source)
	if err != nil {
		return "", err
	}
	defer db.Close(context.Background())
	var lost bool
	err = db.QueryRow(ctx, `SELECT NOT EXISTS(SELECT 1 FROM pg_replication_slots
 WHERE database=current_database() AND slot_name=$1 AND wal_status<>'lost')`, e.queue.slot).Scan(&lost)
	if err != nil {
		return "", err
	}
	if !lost {
		return "", errors.New("the slot is still available; resume the existing pipeline")
	}
	state, err := e.queue.status(ctx)
	if err != nil {
		return "", err
	}
	if state.Capture == "" {
		return "", errors.New("initial snapshot is still pending")
	}
	name := "rebuild_" + strings.ToLower(rand.Text()[:12])
	c := e.config
	c.Mappings = map[string]mapping{}
	for _, table := range c.Tables {
		rule := e.config.mapping(table)
		rule.Target = name + "." + tableID(table)[1]
		c.Mappings[table] = rule
	}
	if err = c.validate(); err != nil {
		return "", err
	}
	next, err := m.newControl(name, c)
	if err != nil {
		return "", err
	}
	if c.Kind == "" || c.Kind == "postgres" {
		target, err := connect(ctx, next.destination)
		if err != nil {
			return "", err
		}
		defer target.Close(context.Background())
		err = pgx.BeginFunc(ctx, target, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, "CREATE SCHEMA "+pgx.Identifier{name}.Sanitize()); err != nil {
				return err
			}
			for _, table := range c.Tables {
				original := tableID(e.config.mapping(table).Target).Sanitize()
				fresh := tableID(c.mapping(table).Target).Sanitize()
				if _, err := tx.Exec(ctx, "CREATE TABLE "+fresh+" (LIKE "+original+" INCLUDING INDEXES INCLUDING DEFAULTS)"); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return "", fmt.Errorf("create recovery schema: %w", err)
		}
	}
	if err := next.create(c); err != nil {
		return "", err
	}
	old.pause()
	if err := os.WriteFile(old.path+".paused", []byte("1"), 0600); err != nil {
		next.engine.queue.db.Close()
		return "", err
	}
	m.pipelines[name] = next
	next.start()
	return name, nil
}

func (a *control) shouldStart() bool {
	_, err := os.Stat(a.path + ".paused")
	return os.IsNotExist(err)
}

func (a *control) persistPause(paused bool) error {
	return persistFlag(a.path+".paused", paused)
}

func persistFlag(path string, paused bool) error {
	if paused {
		return os.WriteFile(path, []byte("1"), 0600)
	}
	err := os.Remove(path)
	if os.IsNotExist(err) {
		return nil
	}
	return err
}
