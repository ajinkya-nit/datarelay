package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
)

// Reserve negative IDs for the demo. A conflicting row with different
// identifying values is left alone, even when the query is repeated.
var demoStatements = map[string]map[string]string{
	"ecommerce": {
		"products": `INSERT INTO public.products (id, name, stock)
VALUES (-1, 'DataRelay demo', 1)
ON CONFLICT (id) DO UPDATE SET stock = products.stock + 1
WHERE products.name = 'DataRelay demo'
RETURNING stock::text`,
		"orders": `INSERT INTO public.orders (id, product_id, quantity)
VALUES (-1, -1, 1)
ON CONFLICT (id) DO UPDATE SET quantity = orders.quantity + 1
WHERE orders.product_id = -1
RETURNING quantity::text`,
		"customers": `INSERT INTO public.customers (id, name, email)
VALUES (-1, 'DataRelay demo', NULL)
ON CONFLICT (id) DO UPDATE SET name = 'DataRelay demo'
WHERE customers.name = 'DataRelay demo' AND customers.email IS NULL
RETURNING name`,
	},
	"warehouse": {
		"shipments": `INSERT INTO public.shipments (warehouse_id, shipment_id, carrier, shipped_at, order_id)
VALUES (-1, -1, 'DataRelay demo', now(), -1)
ON CONFLICT (warehouse_id, shipment_id) DO UPDATE SET shipped_at = now()
WHERE shipments.carrier = 'DataRelay demo' AND shipments.order_id = -1
RETURNING shipped_at::text`,
	},
}

func (a *control) demoQueries() map[string]string {
	if os.Getenv("DATARELAY_DEMO_WRITES") != "1" || a.engine == nil {
		return nil
	}
	cfg, err := pgx.ParseConfig(a.source)
	if err != nil || cfg.Host != "127.0.0.1" || cfg.Port != 5433 || cfg.User != "datarelay" {
		return nil
	}
	queries := map[string]string{}
	for _, table := range a.engine.config.Tables {
		if sql := demoStatements[cfg.Database][table]; sql != "" {
			queries[table] = sql
		}
	}
	return queries
}

func (m *manager) runDemo(w http.ResponseWriter, r *http.Request, dec *json.Decoder) {
	var choice struct {
		Route string `json:"route"`
		Table string `json:"table"`
	}
	if dec.Decode(&choice) != nil || dec.Decode(&struct{}{}) != io.EOF {
		http.Error(w, "Send only the route and demo table.", 400)
		return
	}
	// Release the manager before opening a database connection so the
	// dashboard can keep polling while the write is in progress.
	m.mu.Lock()
	if !slices.Contains(m.visibleGroups()[r.PathValue("name")], choice.Route) {
		m.mu.Unlock()
		http.Error(w, "Select a demo table in this pipeline.", 400)
		return
	}
	a := m.pipelines[choice.Route]
	sql := a.demoQueries()[choice.Table]
	if sql == "" {
		m.mu.Unlock()
		http.Error(w, "Demo writes are unavailable for this table.", 403)
		return
	}
	a.engine.mu.Lock()
	streaming := a.workers["source"] != nil && a.engine.health["source"] == "streaming"
	a.engine.mu.Unlock()
	m.mu.Unlock()
	if !streaming {
		http.Error(w, "Resume capture and wait for the source to connect.", 409)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	conn, err := connect(ctx, a.source)
	if err != nil {
		http.Error(w, "Could not connect to the demo source.", 503)
		return
	}
	defer conn.Close(ctx)
	var value string
	err = conn.QueryRow(ctx, sql).Scan(&value)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, "The demo key is occupied by another row. No change was made.", 409)
		return
	}
	if err != nil {
		http.Error(w, "Could not confirm the write. Check the source before retrying.", 502)
		return
	}
	jsonResponse(w, map[string]string{"value": value})
}
