package main

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type groupDefinition struct {
	Members []string `json:"members,omitempty"`
	Routes  []config `json:"routes,omitempty"`
}

type groupCommand struct {
	Side  string `json:"side"`
	Alias string `json:"alias"`
	Run   bool   `json:"run"`
}

func (m *manager) groupPath(name string) string {
	return filepath.Join(m.root.path+".groups", name+".json")
}

func (m *manager) visibleGroups() map[string][]string {
	visible := map[string][]string{}
	for name := range m.pipelines {
		visible[name] = []string{name}
	}
	for name, members := range m.groups {
		for _, member := range members {
			delete(visible, member)
		}
		visible[name] = members
	}
	return visible
}

func (m *manager) groupList(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	defer m.mu.Unlock()
	names := []string{}
	for name := range m.visibleGroups() {
		names = append(names, name)
	}
	sort.Strings(names)
	jsonResponse(w, names)
}

func (m *manager) groupStatus(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	defer m.mu.Unlock()
	members := m.visibleGroups()[r.PathValue("name")]
	if len(members) == 0 {
		http.NotFound(w, r)
		return
	}
	routes := make([]map[string]any, 0, len(members))
	for _, name := range members {
		a := m.pipelines[name]
		a.mu.Lock()
		status, err := a.snapshot(r.Context())
		a.mu.Unlock()
		if err != nil {
			http.Error(w, "queue unavailable", 500)
			return
		}
		status["route"] = name
		if queries := a.demoQueries(); len(queries) > 0 {
			status["demo_queries"] = queries
		}
		routes = append(routes, status)
	}
	jsonResponse(w, routes)
}

func (m *manager) restoreGroups(start bool) error {
	m.groups = map[string][]string{}
	files, err := filepath.Glob(m.groupPath("*"))
	if err != nil {
		return err
	}
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		var definition groupDefinition
		if err = json.Unmarshal(raw, &definition); err != nil {
			return err
		}
		name := strings.TrimSuffix(filepath.Base(file), ".json")
		if err = m.installGroup(name, definition, false, start); err != nil {
			return err
		}
	}
	return nil
}

func (m *manager) installGroup(name string, definition groupDefinition, save, start bool) error {
	if !aliasPattern.MatchString(name) || strings.Contains(name, "-") || m.pipelines[name] != nil || m.groups[name] != nil {
		return errors.New("choose a unique pipeline name using lowercase letters, digits and underscores")
	}
	if len(definition.Routes)+len(definition.Members) > 32 || (len(definition.Routes) == 0) == (len(definition.Members) == 0) {
		return errors.New("choose up to 32 routes or existing members")
	}
	visible := m.visibleGroups()
	members := []string{}
	seen := map[string]bool{}
	for _, member := range definition.Members {
		a := m.pipelines[member]
		if a == nil || a.engine == nil || seen[member] || visible[member] == nil || m.groups[member] != nil {
			return errors.New("invalid or already grouped pipeline")
		}
		seen[member] = true
		members = append(members, member)
	}
	// Prepare all routes before publishing one manifest. A failed request
	// cannot leave a partially started group visible in the dashboard.
	prepared := map[string]*control{}
	success := false
	defer func() {
		if !success {
			for _, a := range prepared {
				a.engine.queue.db.Close()
			}
		}
	}()
	for _, c := range definition.Routes {
		if err := c.validate(); err != nil {
			return err
		}
		if c.SourceRef == "" {
			c.SourceRef = "default"
		}
		if c.DestinationRef == "" {
			c.DestinationRef = "default"
		}
		key := fmt.Sprintf("%s/%s/%s", name, c.SourceRef, c.DestinationRef)
		id := fmt.Sprintf("r_%x", sha256.Sum256([]byte(key)))[:26]
		if seen[id] || m.pipelines[id] != nil {
			return errors.New("duplicate route")
		}
		seen[id] = true
		a, err := m.newControl(id, c)
		if err != nil {
			return errors.New("check your source and destination connections")
		}
		if err = m.checkTargets(a, c); err != nil {
			return err
		}
		for _, other := range prepared {
			if err = checkTargetPair(a, c, other); err != nil {
				return err
			}
		}
		a.engine, err = newEngine(a.source, a.destination, a.path, c)
		if err != nil {
			return err
		}
		a.engine.queue.slot = "datarelay_" + id
		prepared[id] = a
		members = append(members, id)
	}
	if save {
		path := m.groupPath(name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return err
		}
		data, err := json.Marshal(definition)
		if err != nil {
			return err
		}
		if err = os.WriteFile(path+".tmp", data, 0600); err != nil {
			return err
		}
		if err = os.Rename(path+".tmp", path); err != nil {
			return err
		}
	}
	if m.groups == nil {
		m.groups = map[string][]string{}
	}
	m.groups[name] = members
	for id, a := range prepared {
		m.pipelines[id] = a
		if start && a.shouldStart() {
			a.start()
		}
	}
	success = true
	return nil
}

func (m *manager) groupAction(w http.ResponseWriter, r *http.Request) {
	if !localJSON(r) {
		http.Error(w, "local JSON requests only", 403)
		return
	}
	name, action := r.PathValue("name"), r.PathValue("action")
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if action == "demo" {
		m.runDemo(w, r, dec)
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if action == "create" {
		var d groupDefinition
		if err := dec.Decode(&d); err != nil {
			http.Error(w, "invalid group definition", 400)
			return
		}
		if err := m.installGroup(name, d, true, true); err != nil {
			http.Error(w, err.Error(), 409)
			return
		}
		w.WriteHeader(201)
		return
	}
	members := m.visibleGroups()[name]
	if len(members) == 0 {
		http.NotFound(w, r)
		return
	}
	var command groupCommand
	if action == "connection" {
		if err := dec.Decode(&command); err != nil || command.Alias == "" || (command.Side != "source" && command.Side != "destination") {
			http.Error(w, "choose a source or destination", 400)
			return
		}
	} else if action != "pause" && action != "start" {
		http.NotFound(w, r)
		return
	}
	changed := 0
	for _, member := range members {
		a := m.pipelines[member]
		if a.engine == nil {
			continue
		}
		c := a.engine.config
		if action == "connection" {
			alias := c.SourceRef
			if command.Side == "destination" {
				alias = c.DestinationRef
			}
			if alias == "" {
				alias = "default"
			}
			if alias != command.Alias {
				continue
			}
		}
		a.mu.Lock()
		var err error
		if action == "connection" {
			err = a.setWorker(command.Side, command.Run)
		} else {
			err = a.persistPause(action == "pause")
			if err == nil {
				if action == "pause" {
					a.pause()
				} else {
					a.start()
				}
			}
		}
		a.mu.Unlock()
		if err != nil {
			http.Error(w, err.Error(), 409)
			return
		}
		changed++
	}
	if changed == 0 {
		http.Error(w, "connection not found", 404)
		return
	}
	w.WriteHeader(204)
}
