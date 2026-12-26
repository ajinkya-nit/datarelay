package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"
)

func TestConnectors(t *testing.T) {
	for _, kind := range []string{"redis", "elasticsearch"} {
		t.Run(kind, func(t *testing.T) {
			dsn := os.Getenv("DATARELAY_TEST_" + kind)
			if dsn == "" {
				t.Skip("connector not configured")
			}
			ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancel()
			var s sinkConnector
			var err error
			if kind == "redis" {
				s, err = openRedis(ctx, dsn)
			} else {
				s, err = openSearch(ctx, dsn)
			}
			if err != nil {
				t.Fatal(err)
			}
			defer s.close()
			prefix := fmt.Sprintf("test%d", time.Now().UnixNano())
			event := ChangeEvent{Table: "demo", Operation: "INSERT", PrimaryKey: map[string]any{"k": "one"}, After: map[string]any{"k": "one", "quantity": json.Number("1")}}
			apply := func() {
				t.Helper()
				for range 2 {
					if err := s.apply(ctx, prefix, transaction{Events: []ChangeEvent{event}}); err != nil {
						t.Fatal(err)
					}
				}
			}
			apply()
			event.Operation = "UPDATE"
			event.After["quantity"] = json.Number("2")
			event.After["k"] = "two"
			apply()
			event.PrimaryKey["k"] = "two"
			if redis, ok := s.(redisSink); ok {
				key := "datarelay:" + prefix + ":demo:" + rowID(event.PrimaryKey)
				if got, err := redis.client.HGet(ctx, key, "quantity").Result(); err != nil || got != "2" {
					t.Fatalf("quantity = %s: %v", got, err)
				}
			}
			event.Operation = "DELETE"
			event.After = nil
			apply()
		})
	}
}
