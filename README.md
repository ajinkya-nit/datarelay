# DataRelay

DataRelay is a Go project for synchronizing data between databases. Our first
target is to copy existing rows between two PostgreSQL databases and then
stream inserts, updates and deletes as they happen.

## Milestone 0 · A change event in Go

The first program builds a sample product update in memory and prints it as
JSON. The product with ID 101 now has 49 units in stock.

Run it from the project root with `go run .`. If you installed Go in
`.tools` on Windows, use `.\.tools\go\bin\go.exe run .` in PowerShell.

In `main.go`, the `ChangeEvent` struct groups the fields of a change.
The JSON tags control their names in the output. Try changing the stock
count to 48 and running the program again. Which JSON field changed?

## Roadmap

1. Connect to PostgreSQL with pgx and run a query.
2. Capture committed changes using logical replication and convert them to events.
3. Apply inserts, updates and deletes to a second PostgreSQL database.
4. Coordinate an initial snapshot with the live change stream.
5. Store pending transactions in SQLite and recover using separate capture
   and delivery checkpoints. Make retries safe to repeat.
6. Measure throughput and latency, then introduce batching and concurrency.
7. Add configurable pipelines, connector interfaces and transformations.
8. Manage pipelines through a Go REST API and a React dashboard.
9. Test recovery, verify data consistency and publish benchmark results.
