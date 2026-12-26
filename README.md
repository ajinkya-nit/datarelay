# DataRelay

DataRelay synchronizes three example tables from PostgreSQL to PostgreSQL. The Go
engine takes a consistent snapshot, captures committed changes with logical
replication and delivers transactions in order. A React dashboard displays
progress and controls one local pipeline.

## Run the demo

Start Docker Desktop. Use PowerShell 7, Go 1.27.5 or newer (the script also
recognizes the local `.tools/go` installation) and Node.js 22.12+ with npm.
From the project root run:

```powershell
.\demo.ps1
```

Open [the dashboard](http://127.0.0.1:8080). The script creates a local
password in `.env` on first use, starts both databases, builds the dashboard
and Go executable, and creates the example tables if needed. The source is
`ecommerce` on port 5433 and the destination is `analytics` on 5434.
Both ports bind to loopback. Use fresh, empty destination tables.

On the first run, use `.\demo.ps1 -Configure` to select tables and options in
the dashboard before starting. For an existing pipeline this opens the dashboard
with the workers paused. The configuration is stored next to `state/relay.db`.
Keep the state directory, database volumes and `.env` together across restarts.
Stop the Go process with Ctrl+C before starting another instance.

## Follow an event

From another terminal, insert a product and check the destination after the
pending count returns to zero. The upsert also works on the seeded demo.

```powershell
docker compose exec source psql -U datarelay -d ecommerce -c "INSERT INTO products VALUES (101,'Laptop',50) ON CONFLICT (id) DO UPDATE SET stock=50"
docker compose exec destination psql -U datarelay -d analytics -c "SELECT * FROM products"
```

To reproduce the recovery test, stop the destination, update the product and
watch the capture position move ahead of delivery. Restart the destination
and check that stock is 49. Retry intervals grow from one to thirty seconds.

```powershell
docker compose stop destination
docker compose exec source psql -U datarelay -d ecommerce -c "UPDATE products SET stock=49 WHERE id=101"
docker compose up -d --wait destination
docker compose exec destination psql -U datarelay -d analytics -c "SELECT * FROM products"
```

## How the Go code works

1. [main.go](main.go) selects the CLI mode. Running with no flags prints the original JSON example. The `--check-source` flag checks the database identity using standard PostgreSQL environment variables.
2. [source.go](source.go) creates a publication and a logical slot. A repeatable-read transaction imports the slot's exported snapshot. The snapshot and the change stream share the same starting log position.
3. [capture.go](capture.go) reads pgoutput messages. [decode.go](decode.go) uses relation metadata to map tuple fields to names and groups events until COMMIT. The transaction end position and event index form a stable event ID.
4. [queue.go](queue.go) stores the batch and capture checkpoint atomically in SQLite. Only then can the stream acknowledge that WAL position. A crash before this commit leaves the source free to resend the transaction.
5. [engine.go](engine.go) runs capture and delivery in separate goroutines. A buffered channel wakes the delivery worker. SQLite holds the actual work, so multiple wakeups can safely merge. Delivery stays sequential to preserve ordering.
6. [sink.go](sink.go) commits changes and a unique pipeline/position marker together. A repeat delivery sees the existing marker and skips the writes. Only after this commit does SQLite remove the batch and advance delivery.
7. [api.go](api.go) serves the dashboard and `GET /api/pipeline`. JSON POST requests to `/api/pipeline/create`, `/api/pipeline/pause` and `/api/pipeline/start` control the workers. The browser polls every 1.5 seconds.

## Tests and measurements

Run `go test ./...` and `go vet ./...` using the local Go executable if needed.
To run the integration test with the demo source available, use PowerShell:

```powershell
$env:PGPASSWORD = (Get-Content .env -Raw).Trim().Split('=', 2)[1]
$env:PGHOST = '127.0.0.1'
$env:PGPORT = '5433'
$env:PGUSER = 'datarelay'
$env:PGDATABASE = 'ecommerce'
$env:DATARELAY_INTEGRATION = '1'
.\.tools\go\bin\go.exe test -v -count=1 -bench BenchmarkQueue -benchtime=1s ./...
```

The integration test creates two temporary databases and a unique slot. It checks
snapshot consistency, filter transitions, duplicate delivery and rollback. On
Windows amd64 with an Intel i5-10300H, two one-second queue runs measured
33,081 and 43,193 rows/s. Each iteration saved, read and completed a 100-row
batch. These figures cover SQLite and JSON only. One local live update took
27 ms from source commit to delivery checkpoint.

## Current limits

- One pipeline per process with a dedicated publication and slot. The three demo schemas use bigint IDs. The destination must be dedicated to the pipeline. Schema changes, TRUNCATE and other connectors are outside this version.
- The positive-stock option sets `REPLICA IDENTITY FULL` on source products so PostgreSQL can evaluate old and new stock. Email omission applies at delivery. Pending data in SQLite still contains the source email.
- The snapshot and each transaction are buffered in memory. Capture waits when pending payloads reach 64 MiB, so a single large transaction can exceed that threshold. The destination keeps a marker per transaction.
- A stopped or paused pipeline can retain WAL. The local source has a 1 GiB slot retention setting. If the slot is lost, or initialization fails between slot creation and the first SQLite commit, inspect the publication, slot and state before rebuilding from a fresh snapshot.
- This is a local development demo. The dashboard has no authentication. The API binds to loopback. The two demo databases use a shared development password.
