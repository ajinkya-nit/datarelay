package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

var aliasPattern = regexp.MustCompile("^[a-z][a-z0-9_-]{0,31}$")

type manager struct {
	mu        sync.Mutex
	root      *control
	pipelines map[string]*control
	groups    map[string][]string
	token     string
}

func dashboardToken(path string) (string, error) {
	token := os.Getenv("DATARELAY_TOKEN")
	if token == "" {
		file := filepath.Join(filepath.Dir(path), "dashboard.token")
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			return "", err
		}
		raw, err := os.ReadFile(file)
		if os.IsNotExist(err) {
			token = rand.Text()
			fd, err := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
			if err != nil {
				return "", err
			}
			_, err = fd.WriteString(token)
			fd.Close()
			if err != nil {
				return "", err
			}
		} else if err != nil {
			return "", err
		} else {
			token = strings.TrimSpace(string(raw))
		}
	}
	if len(token) < 24 {
		return "", errors.New("dashboard token must have at least 24 characters")
	}
	return token, nil
}

func (m *manager) authorized(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+m.token)) != 1 {
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}
		next(w, r)
	}
}

func (m *manager) resolve(side, name string) string {
	if name == "" || name == "default" {
		if side == "SOURCE" {
			return m.root.source
		}
		return m.root.destination
	}
	if !aliasPattern.MatchString(name) {
		return ""
	}
	return os.Getenv("DATARELAY_" + side + "_" + strings.ToUpper(strings.ReplaceAll(name, "-", "_")))
}

func (m *manager) newControl(name string, c config) (*control, error) {
	if !aliasPattern.MatchString(name) || strings.Contains(name, "-") || name == "default" || name == "v1" {
		return nil, errors.New("invalid pipeline name")
	}
	source := m.resolve("SOURCE", c.SourceRef)
	destination := m.resolve("DESTINATION", c.DestinationRef)
	if source == "" || destination == "" {
		return nil, errors.New("connection alias not configured")
	}
	if err := checkConnections(c, source, destination); err != nil {
		return nil, err
	}
	return &control{ctx: m.root.ctx, source: source, destination: destination, path: filepath.Join(m.root.path+".pipelines", name+".db"), name: name}, nil
}

func (m *manager) restore(start bool) error {
	files, err := filepath.Glob(filepath.Join(m.root.path+".pipelines", "*.db.json"))
	if err != nil {
		return err
	}
	for _, file := range files {
		name := strings.TrimSuffix(filepath.Base(file), ".db.json")
		raw, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		var c config
		if err = json.Unmarshal(raw, &c); err != nil {
			return err
		}
		if err = c.validate(); err != nil {
			return err
		}
		a, err := m.newControl(name, c)
		if err != nil {
			return err
		}
		a.engine, err = newEngine(a.source, a.destination, a.path, c)
		if err != nil {
			return err
		}
		a.engine.queue.slot = "datarelay_" + name
		m.pipelines[name] = a
		if start && a.shouldStart() {
			a.start()
		}
	}
	return nil
}

func (m *manager) close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, a := range m.pipelines {
		a.mu.Lock()
		a.pause()
		if a.engine != nil {
			a.engine.queue.db.Close()
		}
		a.mu.Unlock()
	}
}

func (m *manager) list(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var names []string
	for name := range m.pipelines {
		names = append(names, name)
	}
	sort.Strings(names)
	jsonResponse(w, names)
}

func jsonResponse(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(value)
}

func (m *manager) pipeline(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	defer m.mu.Unlock()
	name := r.PathValue("name")
	a := m.pipelines[name]
	if a == nil && r.Method == "POST" && r.PathValue("action") == "create" {
		if !localJSON(r) {
			http.Error(w, "local JSON requests only", 403)
			return
		}
		var c config
		if err := decodeConfig(w, r, &c); err != nil {
			http.Error(w, "invalid configuration", 400)
			return
		}
		var err error
		if m.groups[name] != nil {
			http.Error(w, "pipeline name already in use", 409)
			return
		}
		a, err = m.newControl(name, c)
		if err == nil {
			err = m.checkTargets(a, c)
		}
		if err == nil {
			err = a.create(c)
		}
		if err != nil {
			http.Error(w, err.Error(), 409)
			return
		}
		m.pipelines[name] = a
		a.start()
		w.WriteHeader(204)
		return
	}
	if a == nil {
		http.NotFound(w, r)
		return
	}
	if r.Method == "GET" {
		a.status(w, r)
		return
	}
	if r.PathValue("action") == "recover" {
		if !localJSON(r) {
			http.Error(w, "local JSON requests only", 403)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		name, err := m.recover(ctx, a)
		if err != nil {
			http.Error(w, err.Error(), 409)
			return
		}
		jsonResponse(w, map[string]string{"name": name})
		return
	}
	a.change(w, r)
}

func (m *manager) connections(w http.ResponseWriter, r *http.Request) {
	jsonResponse(w, m.aliases())
}

func (m *manager) aliases() map[string][]string {
	refs := map[string][]string{"source": {"default"}, "destination": {"default"}}
	for _, side := range []string{"SOURCE", "DESTINATION"} {
		prefix := "DATARELAY_" + side + "_"
		for _, entry := range os.Environ() {
			key, _, _ := strings.Cut(entry, "=")
			if !strings.HasPrefix(key, prefix) {
				continue
			}
			name := strings.ToLower(strings.TrimPrefix(key, prefix))
			if aliasPattern.MatchString(name) && name != "default" && m.resolve(side, name) != "" {
				refs[strings.ToLower(side)] = append(refs[strings.ToLower(side)], name)
			}
		}
		sort.Strings(refs[strings.ToLower(side)])
	}
	return refs
}

func (m *manager) catalog(w http.ResponseWriter, r *http.Request) {
	dsn := m.resolve("SOURCE", r.URL.Query().Get("source"))
	if dsn == "" {
		http.Error(w, "unknown source", 400)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	db, err := connect(ctx, dsn)
	if err != nil {
		http.Error(w, "cannot connect to source", 502)
		return
	}
	defer db.Close(context.Background())
	tables, err := discover(ctx, db)
	if err != nil {
		http.Error(w, "cannot read source schema", 502)
		return
	}
	result := make([]tableInfo, 0, len(tables))
	for _, t := range tables {
		if len(t.keys()) > 0 {
			result = append(result, t)
		}
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Name < result[j].Name })
	jsonResponse(w, result)
}

func (m *manager) routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/groups", m.authorized(m.groupList))
	mux.HandleFunc("GET /api/groups/{name}", m.authorized(m.groupStatus))
	mux.HandleFunc("POST /api/groups/{name}/{action}", m.authorized(m.groupAction))
	mux.HandleFunc("GET /api/connections", m.authorized(m.connections))
	mux.HandleFunc("GET /api/endpoints", m.authorized(m.endpoints))
	mux.HandleFunc("GET /api/joins/{destination}", m.authorized(m.joins))
	mux.HandleFunc("GET /api/joins/{destination}/{view}", m.authorized(m.joins))
	mux.HandleFunc("POST /api/joins/{destination}", m.authorized(m.joins))
	mux.HandleFunc("POST /api/endpoints/{side}/{name}/test", m.authorized(m.testEndpoint))
	mux.HandleFunc("GET /api/tables", m.authorized(m.catalog))
	mux.HandleFunc("GET /api/pipelines", m.authorized(m.list))
	mux.HandleFunc("GET /api/pipelines/{name}", m.authorized(m.pipeline))
	mux.HandleFunc("POST /api/pipelines/{name}/{action}", m.authorized(m.pipeline))
	mux.HandleFunc("GET /api/pipeline", m.authorized(m.root.status))
	mux.HandleFunc("POST /api/pipeline/{action}", m.authorized(m.root.change))
}

func localJSON(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	return r.Header.Get("Content-Type") == "application/json" && (origin == "" || origin == "http://"+address || origin == "http://localhost:8080")
}

func decodeConfig(w http.ResponseWriter, r *http.Request, c *config) error {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(c); err != nil {
		return fmt.Errorf("invalid configuration: %w", err)
	}
	return c.validate()
}
