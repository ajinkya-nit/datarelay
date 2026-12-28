package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

const viewSchema = "datarelay_views"

type joinTable struct {
	Pipeline string   `json:"pipeline"`
	Source   string   `json:"source"`
	Table    string   `json:"table"`
	Columns  []column `json:"columns"`
}

type joinSpec struct {
	Name     string `json:"name"`
	Left     string `json:"left"`
	Right    string `json:"right"`
	LeftKey  string `json:"left_key"`
	RightKey string `json:"right_key"`
	Mode     string `json:"mode"`
}

type joinCatalog struct {
	Tables []joinTable `json:"tables"`
	Views  []string    `json:"views"`
}

type joinResult struct {
	Columns []string    `json:"columns"`
	Rows    [][]*string `json:"rows"`
	More    bool        `json:"more"`
}

// Only replicated tables on the selected PostgreSQL destination are eligible.
func (m *manager) joinTables(dsn string) []joinTable {
	m.mu.Lock()
	defer m.mu.Unlock()
	var tables []joinTable
	for name, a := range m.pipelines {
		a.mu.Lock()
		if a.engine != nil && a.destination == dsn {
			c := a.engine.config
			if c.Kind == "" || c.Kind == "postgres" {
				for _, table := range c.Tables {
					target := tableID(c.mapping(table).Target)
					tables = append(tables, joinTable{Pipeline: name, Source: endpoint(a.source), Table: tableName(target[0], target[1])})
				}
			}
		}
		a.mu.Unlock()
	}
	sort.Slice(tables, func(i, j int) bool { return tables[i].Table < tables[j].Table })
	return tables
}

func (m *manager) joinCatalog(ctx context.Context, db *pgx.Conn, dsn string) (joinCatalog, error) {
	result := joinCatalog{Tables: []joinTable{}, Views: []string{}}
	catalog, err := discover(ctx, db)
	if err != nil {
		return result, err
	}
	for _, t := range m.joinTables(dsn) {
		if info, ok := catalog[t.Table]; ok {
			t.Columns = info.Columns
			result.Tables = append(result.Tables, t)
		}
	}
	rows, err := db.Query(ctx, `SELECT viewname FROM pg_views WHERE schemaname=$1 ORDER BY viewname`, viewSchema)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return result, err
		}
		result.Views = append(result.Views, name)
	}
	return result, rows.Err()
}

func (spec joinSpec) query(tables []joinTable) (string, error) {
	var left, right joinTable
	for _, table := range tables {
		if table.Table == spec.Left {
			left = table
		}
		if table.Table == spec.Right {
			right = table
		}
	}
	if left.Table == "" || right.Table == "" || left.Table == right.Table || left.Source == right.Source {
		return "", errors.New("choose two tables from different sources on this destination")
	}
	var columns []string
	var hasLeft, hasRight bool
	used := map[string]bool{}
	for _, col := range left.Columns {
		if col.Name == spec.LeftKey {
			hasLeft = true
		}
		used[col.Name] = true
		columns = append(columns, pgx.Identifier{"l", col.Name}.Sanitize())
	}
	for _, col := range right.Columns {
		if col.Name == spec.RightKey {
			hasRight = true
		}
		alias := "right_" + col.Name
		if len(alias) > 63 || used[alias] {
			return "", fmt.Errorf("conflicting output column %q", alias)
		}
		columns = append(columns, pgx.Identifier{"r", col.Name}.Sanitize()+" AS "+pgx.Identifier{alias}.Sanitize())
	}
	if !hasLeft || !hasRight {
		return "", errors.New("choose a column from each table")
	}
	mode := "LEFT JOIN"
	switch spec.Mode {
	case "left":
	case "inner":
		mode = "INNER JOIN"
	default:
		return "", errors.New("choose a left or inner join")
	}
	return "SELECT " + strings.Join(columns, ", ") + " FROM " + tableID(left.Table).Sanitize() + " AS l " + mode + " " + tableID(right.Table).Sanitize() + " AS r ON " + pgx.Identifier{"l", spec.LeftKey}.Sanitize() + " = " + pgx.Identifier{"r", spec.RightKey}.Sanitize(), nil
}

func previewJoin(ctx context.Context, db *pgx.Conn, query string) (joinResult, error) {
	result := joinResult{Rows: [][]*string{}}
	rows, err := db.Query(ctx, query+" LIMIT 51", pgx.QueryResultFormats{pgx.TextFormatCode})
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for _, field := range rows.FieldDescriptions() {
		result.Columns = append(result.Columns, field.Name)
	}
	for rows.Next() {
		if len(result.Rows) == 50 {
			result.More = true
			break
		}
		row := make([]*string, len(result.Columns))
		for i, raw := range rows.RawValues() {
			if raw != nil {
				value := string(raw)
				row[i] = &value
			}
		}
		result.Rows = append(result.Rows, row)
	}
	return result, rows.Err()
}

func (m *manager) joins(w http.ResponseWriter, r *http.Request) {
	alias := r.PathValue("destination")
	dsn := m.resolve("DESTINATION", alias)
	if !aliasPattern.MatchString(alias) || dsn == "" || describeConnection("destination", alias, dsn).Kind != "postgres" {
		http.Error(w, "choose a PostgreSQL destination", 400)
		return
	}
	if r.Method == "POST" && !localJSON(r) {
		http.Error(w, "local JSON requests only", 403)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	db, err := connect(ctx, dsn)
	if err != nil {
		http.Error(w, "destination unavailable", 502)
		return
	}
	defer db.Close(context.Background())
	catalog, err := m.joinCatalog(ctx, db, dsn)
	if err != nil {
		http.Error(w, "cannot load destination schema", 502)
		return
	}
	if r.Method == "GET" {
		name := r.PathValue("view")
		if name == "" {
			jsonResponse(w, catalog)
			return
		}
		for _, view := range catalog.Views {
			if name == view {
				result, err := previewJoin(ctx, db, "SELECT * FROM "+pgx.Identifier{viewSchema, name}.Sanitize())
				if err != nil {
					http.Error(w, "cannot read this view", 502)
					return
				}
				jsonResponse(w, result)
				return
			}
		}
		http.NotFound(w, r)
		return
	}
	var spec joinSpec
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&spec); err != nil {
		http.Error(w, "invalid join definition", 400)
		return
	}
	query, err := spec.query(catalog.Tables)
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	if spec.Name == "" {
		result, err := previewJoin(ctx, db, query)
		if err != nil {
			http.Error(w, "Cannot join these columns. Check their types and permissions.", 400)
			return
		}
		jsonResponse(w, result)
		return
	}
	if !aliasPattern.MatchString(spec.Name) || strings.Contains(spec.Name, "-") {
		http.Error(w, "use a lowercase name with letters, digits or underscores", 400)
		return
	}
	err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "CREATE SCHEMA IF NOT EXISTS "+viewSchema); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "CREATE VIEW "+pgx.Identifier{viewSchema, spec.Name}.Sanitize()+" AS "+query)
		return err
	})
	if err != nil {
		http.Error(w, "Cannot save the view. Check the name, column types and database permissions.", 409)
		return
	}
	w.WriteHeader(http.StatusCreated)
}
