# DataRelay

DataRelay synchronizes PostgreSQL tables to PostgreSQL, Redis or Elasticsearch. The Go
engine takes a consistent snapshot, captures committed changes with logical
replication and delivers transactions in order. A React dashboard displays
progress and controls multiple local pipelines.

**Interview demo** · [Walkthrough, architecture and practice questions](INTERVIEW.md)
· [Rehearsal script](rehearse.ps1)

The dashboard shows the replication path, capture and delivery checkpoints,
retained WAL and activity per pipeline. Throughput uses real delivery counts
in five-second windows. Run `.\rehearse.ps1 -Interactive` in a second terminal
to walk through an outage and verify recovery against both databases.

## Explore the public website

Choose **Explore live demo** on the home page. Each tab simulates the Go
API in memory with its own commerce pipeline. No login, database or Go
process is needed. Reload or choose **Reset demo** to restore sample data,
presets, pipelines and views.

Turn off **Auto data** and wait for zero pending changes. Pause Redis and
click **Run query** three times on ecommerce. Analytics catches up while
Redis holds three changes. Resume Redis to drain its queue. SQL, connection
tests, timings and storage sizes are simulated. Use the local Go stack
below to test actual persistence and recovery.

Preview the Railway build from the project root with Node.js 22.12 or newer.

```powershell
npm.cmd ci --prefix web
npm.cmd test --prefix web
npm.cmd run build:website --prefix web
npm.cmd run preview:website --prefix web
```

### Deploy to Railway

Create a [Railway Website](https://railway.com/guides/static-hosting)
from this GitHub repository and select the `main` branch.

| Setting | Value |
| --- | --- |
| Root directory | `/web` |
| Build command | `npm run build:website` |
| Static output directory | `website-dist` |

Publish only the static output. The website needs no start command,
environment secrets, database service or volume. Hash links such as
`/#demo`, `/#architecture` and `/#docs` work directly on static hosting.
Verify that **Explore live demo** starts without credentials and that
`/#workspace` on the public build returns to the home page.

## Run the local Go demo

Start Docker Desktop. Use PowerShell 7, Go 1.27.5 or newer (the script also
recognizes the local `.tools/go` installation) and Node.js 22.12+ with npm.
From the project root run:

```powershell
.\demo.ps1
```

Select **Open workspace** or open [the local dashboard](http://127.0.0.1:8080/#workspace). Sign in with the token in
`state/dashboard.token` or set `DATARELAY_TOKEN` before starting the server.
The script creates a local
password in `.env` on first use, starts both databases, builds the dashboard
and Go executable, and creates the example tables if needed. The source is
`ecommerce` on port 5433 and the destination is `analytics` on 5434.
Both ports bind to loopback. Use fresh, empty destination tables.

The demo script enables **Run query** on source cards with supported tables.
Each click immediately writes one row to the displayed table and shows the
result on the card. Use **Edit** (pencil) to preview the SQL, choose a table
and **Save default** for this source in your browser without running it.
The server selects the statement from a fixed set for the demo
databases. These writes use reserved IDs of `-1` and can reach every pipeline
subscribed to the table. Pause a destination to watch its queue grow, then
resume it to deliver the changes. The feature requires `DATARELAY_DEMO_WRITES=1`.

On the first run, use `.\demo.ps1 -Configure` to select tables and options in
the dashboard before starting. For an existing pipeline this opens the dashboard
with the workers paused. The configuration is stored next to `state/relay.db`.
Keep the state directory, database volumes and `.env` together across restarts.
Stop the Go process with Ctrl+C before starting another instance.

## Configure a pipeline

Open **Connections** and choose **Test connection** on any endpoint. The
test reads the database catalog or pings the service without writing data.
PostgreSQL shows table names, types, primary keys and nullability. A source
needs logical WAL, a primary key and replication privileges to sync. A
successful test confirms access, while a running pipeline verifies delivery.

The demo includes two source databases on the same PostgreSQL instance.
`ecommerce` contains products, orders and customers. `warehouse` contains
`shipments` with a composite key of `warehouse_id` and `shipment_id`.
The demo prepares an empty `shipments` target in `analytics` on first setup.

The default pipeline uses `DATARELAY_SOURCE` and `DATARELAY_DESTINATION`.
To add a connection, set an environment variable such as
`DATARELAY_SOURCE_SHOP` or `DATARELAY_DESTINATION_REPORTS` to its connection
string before launch. The browser receives aliases and endpoint names. The
server resolves credentials. Use lowercase pipeline names with letters, digits
or underscores, beginning with a letter.

Choose **New pipeline** and select one or more sources and destinations.
For each source, choose tables and tick the destinations that should receive
them. The dashboard shows one pipeline with a route for each selected pair.
Two sources sending to both destinations give four routes. Each has its own
publication, slot, SQLite queue and checkpoints. DataRelay saves group
membership under `state/relay.db.groups` and named route state under
`state/relay.db.pipelines`.

Pause a destination in **Replication path** to queue changes for that
destination while others continue. Resume it to drain its queues. Capture
can slow or stop at the queue limit. Pausing a source stops new capture for
that source while delivery can finish queued work. PostgreSQL retains WAL
for paused slots subject to its retention limit. Click a route in
**Route checkpoints** to inspect delivery progress. Connection pauses survive restarts.

The catalog lists readable, permanent PostgreSQL tables
with primary keys. Use `schema.table` outside the public schema. For PostgreSQL,
prepare empty destination tables with compatible columns and keys first.
Use separate targets for different pipelines. The mapping editor can rename
tables and columns, omit non-key columns, and convert values to text,
signed 64-bit integers or booleans. Conversion errors stop delivery at the
failed batch so later transactions cannot overtake it.

## Combine two sources

Use **Joined views** to read `datarelay_views.order_shipments` in analytics.
The demo script installs this PostgreSQL view. The default pipeline copies
orders and the warehouse pipeline must copy shipments to the same database.
The join uses `orders.id = shipments.order_id`. An order without a shipment
still appears with NULL shipment fields. Multiple shipments give multiple rows.

Select **Create a view** to choose two replicated tables from distinct sources
on the same PostgreSQL destination. Select one matching column per table and a
left or inner join. Preview up to 50 rows and save with a unique name. The
saved view uses the `datarelay_views` schema and prefixes the second table's
columns with `right_`. The destination user needs permission to create views.
The dashboard refreshes saved results every five seconds. Each input pipeline
replicates independently, so there is no shared transaction across sources.

## Optional connectors

For the optional local connectors, run this after the demo has created `.env`.

```powershell
docker compose up -d redis elasticsearch
```

The demo script provides the `redis` and `search` aliases. Select Redis or
Elasticsearch respectively. Redis stores JSON-encoded fields in hashes.
Elasticsearch stores documents in one index per pipeline and table. Both
derive stable IDs from the mapped key. Redis groups commands in a transaction.
Elasticsearch writes documents individually, so a retry can replay a partially
delivered batch. Allow time for Elasticsearch to start.

The API requires a bearer token. Use `GET /api/endpoints` to list sanitized
connection details and `POST /api/endpoints/{side}/{name}/test` with a JSON
body of `{}` to test a source or destination. Use `GET /api/pipelines` to list pipelines,
`GET /api/tables?source=default` to discover tables, and
`GET /api/pipelines/{name}` for progress. Send JSON POST requests to
`/api/pipelines/{name}/create`, `/start`, `/pause` or `/recover` under the
same pipeline path. The dashboard uses `GET /api/groups` and
`GET /api/groups/{name}` for grouped status. To group existing routes,
POST `{"members":["default","cache"]}` to `/api/groups/commerce/create`.
To pause Redis delivery, POST `{"side":"destination","alias":"redis","run":false}`
to `/api/groups/commerce/connection`. Set `run` to true to resume.
The default pipeline also supports the original
`/api/pipeline` routes. Pauses persist across restarts.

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
7. [manager.go](manager.go) authenticates requests and manages named workers. [monitor.go](monitor.go) checks retained WAL every ten seconds. The dashboard polls every 1.5 seconds and shows the latest 50 activity records from SQLite. Each delivery checkpoint also records its row count in a five-second bucket. The chart displays up to one hour of those samples.
8. [recovery.go](recovery.go) verifies a missing or lost slot before rebuilding. The new pipeline snapshots into a separate PostgreSQL schema or a new Redis or Elasticsearch namespace. The original remains paused. Verify the new copy before switching readers.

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
$env:DATARELAY_TEST_redis = "redis://:$($env:PGPASSWORD)@127.0.0.1:6380/0"
$env:DATARELAY_TEST_elasticsearch = "http://elastic:$($env:PGPASSWORD)@127.0.0.1:9200"
.\.tools\go\bin\go.exe test -v -count=1 -bench BenchmarkQueue -benchtime=1s ./...
```

Set the optional connector variables only for services that are running. The
integration suite creates temporary databases and slots. It tests snapshots,
filter transitions, composite keys, duplicate delivery, rollback, a simulated
outage with queue restart, full row comparison and lost-slot recovery. On
Windows amd64 with an Intel i5-10300H, two one-second queue runs measured
33,081 and 43,193 rows/s. Each iteration saved, read and completed a 100-row
batch. These figures cover SQLite and JSON only. One local live update took
27 ms from source commit to delivery checkpoint. A separate end-to-end run
delivered 1,000 rows in ten commits in 693 ms, about 1,443 rows/s. A later
run of the same test during the full integration suite took 3.47 seconds,
about 288 rows/s. The measurements are individual local runs. Use repeated
runs under controlled load to estimate sustained capacity.

## Current limits

- Schema changes, TRUNCATE, partitioned tables and generated columns are outside this version. The destination must be dedicated to the pipeline.
- The positive-stock option sets `REPLICA IDENTITY FULL` on source products so PostgreSQL can evaluate old and new stock. Email omission applies at delivery. Pending data in SQLite still contains the source email.
- Snapshots use 500-row chunks staged in one SQLite transaction. A failed initial copy can retry using its recorded bootstrap state. Live transactions are buffered in memory. Capture waits when pending payloads reach 64 MiB, so a large transaction or snapshot can exceed that threshold. PostgreSQL retains delivery markers.
- A stopped or paused pipeline can retain WAL. The local source has a 1 GiB slot retention setting. A lost slot requires an explicit rebuild into fresh targets. Existing consumers must switch to those targets manually.
- This is a local development demo. The API binds to loopback and uses a single bearer token. The demo services use a shared development password.
