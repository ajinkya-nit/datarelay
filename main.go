package main

import (
	"encoding/json"
	"fmt"
	"log"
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
