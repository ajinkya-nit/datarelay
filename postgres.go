package main

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

func checkPostgres() error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// An empty connection string lets pgx read the standard PG environment variables.
	conn, err := pgx.Connect(ctx, "")
	if err != nil {
		return fmt.Errorf("connect to source: %w", err)
	}
	defer conn.Close(context.Background())

	var database, user string
	err = conn.QueryRow(ctx, "SELECT current_database(), current_user").Scan(&database, &user)
	if err != nil {
		return fmt.Errorf("read source identity: %w", err)
	}
	fmt.Printf("Connected to PostgreSQL database %s as %s\n", database, user)
	return nil
}
