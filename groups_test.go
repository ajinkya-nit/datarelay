package main

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestGroupPersistence(t *testing.T) {
	t.Setenv("DATARELAY_SOURCE_WAREHOUSE", "host=localhost dbname=warehouse")
	t.Setenv("DATARELAY_DESTINATION_REDIS", "redis://localhost:6380")
	root := &control{ctx: t.Context(), path: filepath.Join(t.TempDir(), "relay.db"), source: "host=localhost dbname=shop", destination: "host=localhost dbname=analytics"}
	m := manager{root: root, pipelines: map[string]*control{"default": root}}
	routes := []config{{Tables: []string{"orders"}}, {Tables: []string{"shipments"}, SourceRef: "warehouse"}, {Tables: []string{"orders"}, Kind: "redis", DestinationRef: "redis"}}
	if err := m.installGroup("invalid", groupDefinition{Routes: append(routes, routes[0])}, true, false); err == nil {
		t.Fatal("duplicate route accepted")
	}
	if len(m.pipelines) != 1 {
		t.Fatal("partially registered group")
	}
	if err := m.installGroup("sales", groupDefinition{Routes: routes}, true, false); err != nil {
		t.Fatal(err)
	}
	if len(m.visibleGroups()) != 2 || len(m.groups["sales"]) != 3 {
		t.Fatal("incorrect group members")
	}
	m.close()
	next := manager{root: root, pipelines: map[string]*control{"default": root}}
	defer next.close()
	if err := next.restoreGroups(false); err != nil {
		t.Fatal(err)
	}
	if len(next.groups["sales"]) != 3 || len(next.visibleGroups()) != 2 {
		t.Fatal("group did not survive restart")
	}
}

func TestPauseDestination(t *testing.T) {
	a, source, dest := pipelineFixture(t)
	ctx := t.Context()
	m := manager{root: a, pipelines: map[string]*control{"default": a}}
	a.start()
	waitProgress(t, a, func(p progress) bool { return p.Delivery != "" })
	command := func(body string) {
		req := httptest.NewRequest(http.MethodPost, "/api/groups/default/connection", strings.NewReader(body))
		req.SetPathValue("action", "connection")
		req.SetPathValue("name", "default")
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		m.groupAction(w, req)
		if w.Code != 204 {
			t.Fatal(w.Body.String())
		}
	}
	command(`{"side":"destination","alias":"default","run":false}`)
	if _, err := source.Exec(ctx, "INSERT INTO products VALUES (1,'Demo',7)"); err != nil {
		t.Fatal(err)
	}
	waitProgress(t, a, func(p progress) bool { return p.Pending == 1 && p.Capture != p.Delivery })
	a.pause()
	a.start()
	if a.workers["destination"] != nil || a.workers["source"] == nil {
		t.Fatal("worker pause lost on restart")
	}
	var count int
	if err := dest.QueryRow(ctx, "SELECT count(*) FROM products").Scan(&count); err != nil || count != 0 {
		t.Fatalf("unexpected delivery: %d %v", count, err)
	}
	command(`{"side":"destination","alias":"default","run":true}`)
	waitProgress(t, a, func(p progress) bool { return p.Pending == 0 && p.Capture == p.Delivery })
	if err := dest.QueryRow(ctx, "SELECT count(*) FROM products").Scan(&count); err != nil || count != 1 {
		t.Fatalf("queued change missing: %d %v", count, err)
	}
	command(`{"side":"source","alias":"default","run":false}`)
	if a.workers["source"] != nil || a.workers["destination"] == nil {
		t.Fatal("capture pause affected delivery")
	}
}
