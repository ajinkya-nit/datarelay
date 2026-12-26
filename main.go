package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strings"
)

// ChangeEvent describes one row change in a committed transaction.
type ChangeEvent struct {
	EventID       string         `json:"event_id"`
	Operation     string         `json:"operation"`
	Table         string         `json:"table"`
	PrimaryKey    map[string]any `json:"primary_key"`
	After         map[string]any `json:"after,omitempty"`
	TransactionID uint32         `json:"transaction_id"`
	LSN           string         `json:"lsn"`
}

func main() {
	checkSource := flag.Bool("check-source", false, "connect to the source database and print its identity")
	start := flag.Bool("run", false, "run the synchronization pipeline")
	kind := flag.String("kind", "postgres", "destination type: postgres, redis or elasticsearch")
	serve := flag.Bool("serve", false, "serve the local dashboard and API on 127.0.0.1:8080")
	initialize := flag.Bool("setup", false, "create demo tables in both databases")
	tables := flag.String("tables", "products,orders,customers", "comma-separated source tables")
	filter := flag.Bool("in-stock", false, "replicate only products with positive stock")
	hideEmail := flag.Bool("hide-email", false, "omit customer email from destination rows")
	path := flag.String("state", "state/relay.db", "SQLite state file")
	flag.Parse()

	if *start || *initialize || *serve {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		defer stop()
		c := config{Tables: strings.Split(*tables, ","), InStock: *filter, HideEmail: *hideEmail, Kind: *kind}
		if err := launch(ctx, c, *path, *initialize, *start, *serve); err != nil {
			log.Fatal(err)
		}
		return
	}

	if *checkSource {
		if err := checkPostgres(); err != nil {
			log.Fatal(err)
		}
		return
	}

	event := ChangeEvent{
		EventID:       "evt_001",
		Operation:     "UPDATE",
		Table:         "products",
		PrimaryKey:    map[string]any{"id": 101},
		After:         map[string]any{"name": "Laptop", "stock": 49},
		TransactionID: 502,
		LSN:           "0/16B3740",
	}

	data, err := json.MarshalIndent(event, "", "  ")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(string(data))
}
