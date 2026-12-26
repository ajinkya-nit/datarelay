package main

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

type mapping struct {
	Target  string            `json:"target,omitempty"`
	Rename  map[string]string `json:"rename,omitempty"`
	Convert map[string]string `json:"convert,omitempty"`
	Omit    []string          `json:"omit,omitempty"`
}

func (c config) mapping(name string) mapping {
	m := c.Mappings[name]
	if m.Target == "" {
		m.Target = name
	}
	return m
}

func (m mapping) output(name string) string {
	if value := m.Rename[name]; value != "" {
		return value
	}
	return name
}

func (m mapping) validate(t tableInfo) error {
	seen := map[string]bool{}
	sources := map[string]bool{}
	for _, col := range t.Columns {
		sources[col.Name] = true
		out := m.output(col.Name)
		if !validName(out) || strings.Contains(out, ".") || seen[out] {
			return fmt.Errorf("invalid or repeated output column %q", out)
		}
		seen[out] = true
		if col.Key && m.Convert[col.Name] != "" {
			return fmt.Errorf("cannot convert primary key %s", col.Name)
		}
		for _, omit := range m.Omit {
			if col.Key && omit == col.Name {
				return fmt.Errorf("cannot omit primary key %s", col.Name)
			}
		}
	}
	for name := range m.Rename {
		if !sources[name] {
			return fmt.Errorf("unknown column %s", name)
		}
	}
	for name, kind := range m.Convert {
		if !sources[name] || (kind != "text" && kind != "integer" && kind != "boolean") {
			return fmt.Errorf("invalid conversion for %s", name)
		}
	}
	for _, name := range m.Omit {
		if !sources[name] {
			return fmt.Errorf("unknown column %s", name)
		}
	}
	return nil
}

func (m mapping) renamed(fields map[string]any) map[string]any {
	if fields == nil || len(m.Rename) == 0 {
		return fields
	}
	result := make(map[string]any, len(fields))
	for name, v := range fields {
		result[m.output(name)] = v
	}
	return result
}

func (c config) transform(batch *transaction) error {
	for i := range batch.Events {
		event := &batch.Events[i]
		m := c.mapping(event.Table)
		if c.HideEmail && event.Table == "customers" {
			delete(event.After, "email")
		}
		for _, name := range m.Omit {
			delete(event.After, name)
		}
		for name, kind := range m.Convert {
			v := event.After[name]
			if v == nil {
				continue
			}
			raw := fmt.Sprint(v)
			switch kind {
			case "text":
				event.After[name] = raw
			case "integer":
				n, err := strconv.ParseInt(raw, 10, 64)
				if err != nil {
					return fmt.Errorf("%s.%s: invalid integer", event.Table, name)
				}
				event.After[name] = json.Number(strconv.FormatInt(n, 10))
			case "boolean":
				b, err := strconv.ParseBool(raw)
				if err != nil {
					return fmt.Errorf("%s.%s: invalid boolean", event.Table, name)
				}
				event.After[name] = b
			}
		}
		event.After = m.renamed(event.After)
		event.PrimaryKey = m.renamed(event.PrimaryKey)
		event.Table = m.Target
	}
	return nil
}
