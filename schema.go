package main

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var demoTables = map[string]string{
	"products":  "id bigint PRIMARY KEY, name text NOT NULL, stock integer NOT NULL",
	"orders":    "id bigint PRIMARY KEY, product_id bigint NOT NULL, quantity integer NOT NULL",
	"customers": "id bigint PRIMARY KEY, name text NOT NULL, email text",
}

type config struct {
	SourceRef      string             `json:"source_ref,omitempty"`
	DestinationRef string             `json:"destination_ref,omitempty"`
	Kind           string             `json:"kind,omitempty"`
	Mappings       map[string]mapping `json:"mappings,omitempty"`
	Tables         []string           `json:"tables"`
	InStock        bool               `json:"in_stock"`
	HideEmail      bool               `json:"hide_email,omitempty"`
}

func (c config) validate() error {
	switch c.Kind {
	case "", "postgres", "redis", "elasticsearch":
	default:
		return fmt.Errorf("unknown destination type")
	}
	if len(c.Tables) == 0 {
		return fmt.Errorf("select at least one table")
	}
	seen := map[string]bool{}
	targets := map[string]bool{}
	for _, table := range c.Tables {
		if !validName(table) || tableName(tableID(table)[0], tableID(table)[1]) != table || seen[table] {
			return fmt.Errorf("unknown or repeated table %q", table)
		}
		seen[table] = true
		target := c.mapping(table).Target
		if !validName(target) || targets[tableID(target).Sanitize()] || tableID(target)[1] == "datarelay_applied" {
			return fmt.Errorf("invalid or repeated target %q", target)
		}
		targets[tableID(target).Sanitize()] = true
	}
	for name := range c.Mappings {
		if !seen[name] {
			return fmt.Errorf("mapping for unselected table %q", name)
		}
	}
	if c.InStock && !seen["products"] {
		return fmt.Errorf("stock filter requires products")
	}
	if c.HideEmail && !seen["customers"] {
		return fmt.Errorf("email removal requires customers")
	}
	return nil
}

func (c config) from(table string) string {
	name := tableID(table).Sanitize()
	if table == "products" && c.InStock {
		name += " WHERE (stock > 0)"
	}
	return name
}

func publicationFor(slot string) string {
	if strings.HasPrefix(slot, "datarelay_") {
		return slot
	}
	return publication
}

func (c config) publicationSQL(slot string) string {
	tables := make([]string, 0, len(c.Tables))
	for _, table := range c.Tables {
		tables = append(tables, c.from(table))
	}
	return "CREATE PUBLICATION " + pgx.Identifier{publicationFor(slot)}.Sanitize() + " FOR TABLE " + strings.Join(tables, ",") + " WITH (publish='insert,update,delete')"
}

func createTables(ctx context.Context, conn *pgx.Conn) error {
	for table, columns := range demoTables {
		_, err := conn.Exec(ctx, "CREATE TABLE IF NOT EXISTS "+pgx.Identifier{"public", table}.Sanitize()+" ("+columns+")")
		if err != nil {
			return err
		}
	}
	return nil
}

func connect(ctx context.Context, dsn string) (*pgx.Conn, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return pgx.Connect(ctx, dsn)
}

func setup(ctx context.Context, source, destination string) error {
	for _, dsn := range []string{source, destination} {
		conn, err := connect(ctx, dsn)
		if err != nil {
			return err
		}
		err = createTables(ctx, conn)
		conn.Close(context.Background())
		if err != nil {
			return err
		}
	}
	return nil
}
