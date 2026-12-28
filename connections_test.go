package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestConnectionAPI(t *testing.T) {
	const secret = "private-password"
	t.Setenv("DATARELAY_DESTINATION_CACHE", "redis://:"+secret+"@localhost:6380/0")
	t.Setenv("DATARELAY_DESTINATION_STORE", "host=localhost dbname=analytics user=demo password="+secret)
	m := manager{token: "test-token", root: &control{source: "host=localhost dbname=shop", destination: "host=localhost dbname=analytics"}}
	mux := http.NewServeMux()
	m.routes(mux)
	call := func(method, path string, auth bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, nil)
		req.Header.Set("Content-Type", "application/json")
		if auth {
			req.Header.Set("Authorization", "Bearer test-token")
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		return w
	}
	if got := call("GET", "/api/endpoints", false).Code; got != 401 {
		t.Fatalf("anonymous status %d", got)
	}
	w := call("GET", "/api/endpoints", true)
	if w.Code != 200 || strings.Contains(w.Body.String(), secret) || !strings.Contains(w.Body.String(), "localhost:6380/0") {
		t.Fatalf("invalid endpoint listing: %s", w.Body.String())
	}
	if got := call("POST", "/api/endpoints/source/missing/test", true).Code; got != 404 {
		t.Fatalf("unknown alias status %d", got)
	}
	if got := call("POST", "/api/endpoints/destination/cache/test", false).Code; got != 401 {
		t.Fatalf("unprotected test: %d", got)
	}
}

func TestTargetConflict(t *testing.T) {
	existing := &control{destination: "host=localhost dbname=analytics", engine: &engine{config: config{Tables: []string{"products"}}}}
	m := manager{pipelines: map[string]*control{"default": existing}}
	next := &control{destination: "host=localhost dbname=analytics user=other"}
	c := config{Tables: []string{"inventory"}, Mappings: map[string]mapping{"inventory": {Target: "public.products"}}}
	if m.checkTargets(next, c) == nil {
		t.Fatal("duplicate target accepted")
	}
	c.Mappings["inventory"] = mapping{Target: "other.products"}
	if err := m.checkTargets(next, c); err != nil {
		t.Fatal(err)
	}
}
