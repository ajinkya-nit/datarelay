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
The JSON tags control their names in the output.

## Milestone 1 · Connect to the source

Start Docker Desktop, then run these commands in PowerShell from the project
root. The first command creates a local password only on the first run.
Compose reads it from `.env` and PostgreSQL stores its data in a named volume.

```powershell
if (!(Test-Path .env)) {
    Set-Content .env ('PGPASSWORD=' + [guid]::NewGuid().ToString('N')) -Encoding ascii
}
docker compose up -d --wait source
$env:PGHOST = '127.0.0.1'
$env:PGPORT = '5433'
$env:PGUSER = 'datarelay'
$env:PGDATABASE = 'ecommerce'
$env:PGPASSWORD = (Get-Content .env -Raw).Trim().Split('=', 2)[1]
.\.tools\go\bin\go.exe run . --check-source
```

Use `go run . --check-source` if Go is on your PATH. The check reads the
database name and user from PostgreSQL to confirm where the connection landed.
Run `docker compose stop source` to stop the database and keep its data.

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
