package main

import (
	"context"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

type column struct {
	Name     string `json:"name"`
	Type     string `json:"type"`
	Key      bool   `json:"key"`
	Nullable bool   `json:"nullable"`
}
type tableInfo struct {
	Name    string   `json:"name"`
	Columns []column `json:"columns"`
}

func tableID(name string) pgx.Identifier {
	schema, table, qualified := strings.Cut(name, ".")
	if !qualified {
		return pgx.Identifier{"public", name}
	}
	return pgx.Identifier{schema, table}
}

func tableName(schema, table string) string {
	if schema == "public" {
		return table
	}
	return schema + "." + table
}

func validName(name string) bool {
	if strings.Count(name, ".") > 1 {
		return false
	}
	for _, part := range strings.Split(name, ".") {
		if part == "" || len(part) > 63 || strings.ContainsRune(part, 0) {
			return false
		}
	}
	return true
}

func discover(ctx context.Context, db *pgx.Conn) (map[string]tableInfo, error) {
	rows, err := db.Query(ctx, `SELECT n.nspname,t.relname,a.attname,format_type(a.atttypid,a.atttypmod),
 exists(SELECT 1 FROM pg_index i WHERE i.indrelid=t.oid AND i.indisprimary AND a.attnum=ANY(i.indkey[0:i.indnkeyatts-1])), NOT a.attnotnull
 FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace JOIN pg_attribute a ON a.attrelid=t.oid
 WHERE t.relkind='r' AND t.relpersistence='p' AND NOT t.relispartition AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated=''
 AND n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema' AND t.relname<>'datarelay_applied'
 AND has_table_privilege(t.oid,'SELECT') AND n.nspname NOT LIKE 'datarelay_stage_%' AND n.nspname<>'datarelay_views'
 ORDER BY n.nspname,t.relname,a.attnum`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	tables := map[string]tableInfo{}
	for rows.Next() {
		var schema, name string
		var field column
		if err := rows.Scan(&schema, &name, &field.Name, &field.Type, &field.Key, &field.Nullable); err != nil {
			return nil, err
		}
		if strings.Contains(schema, ".") || strings.Contains(name, ".") {
			continue
		}
		key := tableName(schema, name)
		t := tables[key]
		t.Name = key
		t.Columns = append(t.Columns, field)
		tables[key] = t
	}
	return tables, rows.Err()
}

func (t tableInfo) keys() []string {
	var keys []string
	for _, field := range t.Columns {
		if field.Key {
			keys = append(keys, field.Name)
		}
	}
	return keys
}

func (c config) checkCatalog(tables map[string]tableInfo) error {
	for _, name := range c.Tables {
		t, ok := tables[name]
		if !ok || len(t.keys()) == 0 {
			return fmt.Errorf("%s requires a readable table with a primary key", name)
		}
		fields := map[string]bool{}
		for _, col := range t.Columns {
			fields[col.Name] = true
		}
		if name == "products" && c.InStock && !fields["stock"] {
			return fmt.Errorf("products has no stock column")
		}
		if err := c.mapping(name).validate(t); err != nil {
			return err
		}
	}
	return nil
}
