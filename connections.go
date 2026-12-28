package main

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type connectionInfo struct {
	Side    string `json:"side"`
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Address string `json:"address"`
}

func describeConnection(side, name, dsn string) connectionInfo {
	info := connectionInfo{Side: side, Name: name, Kind: "postgres", Address: endpoint(dsn)}
	if side == "destination" {
		if u, err := url.Parse(dsn); err == nil && u.Host != "" {
			switch u.Scheme {
			case "redis", "rediss":
				info.Kind = "redis"
			case "http", "https":
				info.Kind = "elasticsearch"
			default:
				return info
			}
			info.Address = u.Host
			if info.Kind == "redis" && u.Path != "" {
				info.Address += u.Path
			}
		}
	}
	return info
}

func (m *manager) endpoints(w http.ResponseWriter, r *http.Request) {
	var items []connectionInfo
	aliases := m.aliases()
	for _, side := range []string{"source", "destination"} {
		for _, name := range aliases[side] {
			items = append(items, describeConnection(side, name, m.resolve(strings.ToUpper(side), name)))
		}
	}
	jsonResponse(w, items)
}

func (m *manager) testEndpoint(w http.ResponseWriter, r *http.Request) {
	if !localJSON(r) {
		http.Error(w, "local JSON requests only", 403)
		return
	}
	side, name := r.PathValue("side"), r.PathValue("name")
	if (side != "source" && side != "destination") || !aliasPattern.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	dsn := m.resolve(strings.ToUpper(side), name)
	if dsn == "" {
		http.NotFound(w, r)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	info := describeConnection(side, name, dsn)
	started := time.Now()
	result := map[string]any{"kind": info.Kind}
	switch info.Kind {
	case "redis", "elasticsearch":
		open := openRedis
		if info.Kind == "elasticsearch" {
			open = openSearch
		}
		sink, err := open(ctx, dsn)
		if err != nil {
			http.Error(w, "Connection failed. Check the service and its credentials.", 502)
			return
		}
		defer sink.close()
	case "postgres":
		db, err := connect(ctx, dsn)
		if err != nil {
			http.Error(w, "Connection failed. Check PostgreSQL and its credentials.", 502)
			return
		}
		defer db.Close(context.Background())
		var database, wal string
		if err = db.QueryRow(ctx, "SELECT current_database(), current_setting('wal_level')").Scan(&database, &wal); err != nil {
			http.Error(w, "Cannot read database settings.", 502)
			return
		}
		result["database"] = database
		result["wal_level"] = wal
		catalog, err := discover(ctx, db)
		if err != nil {
			http.Error(w, "Connected, but cannot read the schema. Check table permissions.", 502)
			return
		}
		tables := make([]tableInfo, 0, len(catalog))
		for _, table := range catalog {
			tables = append(tables, table)
		}
		sort.Slice(tables, func(i, j int) bool { return tables[i].Name < tables[j].Name })
		result["tables"] = tables
	}
	result["elapsed_ms"] = time.Since(started).Milliseconds()
	jsonResponse(w, result)
}

// A second pipeline writing the same SQL table could replay a snapshot on top
// of the first. Compare resolved endpoints, including aliases for the same DB.
func (m *manager) checkTargets(a *control, c config) error {
	for _, other := range m.pipelines {
		if err := checkTargetPair(a, c, other); err != nil {
			return err
		}
	}
	return nil
}

func checkTargetPair(a *control, c config, other *control) error {
	if other.engine == nil {
		return nil
	}
	existing := other.engine.config
	if c.Kind != "" && c.Kind != "postgres" {
		if a.destination == other.destination && a.source == other.source && c.Kind == existing.Kind {
			for _, table := range c.Tables {
				for _, used := range existing.Tables {
					if c.mapping(table).Target == existing.mapping(used).Target {
						return fmt.Errorf("destination %s already has a route for %s", c.DestinationRef, table)
					}
				}
			}
		}
		return nil
	}
	target, err := pgx.ParseConfig(a.destination)
	if err != nil {
		return err
	}
	if existing.Kind != "" && existing.Kind != "postgres" {
		return nil
	}
	db, err := pgx.ParseConfig(other.destination)
	if err != nil {
		return err
	}
	if db.Host != target.Host || db.Port != target.Port || db.Database != target.Database {
		return nil
	}
	for _, table := range c.Tables {
		for _, used := range existing.Tables {
			if tableID(c.mapping(table).Target).Sanitize() == tableID(existing.mapping(used).Target).Sanitize() {
				return fmt.Errorf("Destination table %s already has a route. Choose a separate target.", c.mapping(table).Target)
			}
		}
	}
	return nil
}
