# DataRelay

**Replicate PostgreSQL changes to PostgreSQL, Redis and Elasticsearch.** DataRelay is a change data capture (CDC) engine written in Go. Each source–destination pair has its own durable SQLite queue. If Redis goes offline, analytics can keep receiving orders while the Redis queue grows.

Use the React dashboard to inspect schemas, map columns, pause individual connections and join replicated tables from different sources.

[**Try the interactive demo**](https://datarelay-postgres.vercel.app/#demo) · [Architecture](https://datarelay-postgres.vercel.app/#architecture) · [Documentation](https://datarelay-postgres.vercel.app/#docs) · [Run locally](#run-locally) · [Code guide](#how-replication-works)

[![Two PostgreSQL sources feed DataRelay. Each route has its own SQLite queue for delivery to PostgreSQL, Redis or Elasticsearch.](docs/replication.svg)](https://datarelay-postgres.vercel.app/#architecture)

## Watch Redis fall behind and catch up

The [browser demo](https://datarelay-postgres.vercel.app/#demo) opens a simulated `commerce` pipeline with two sources and two destinations. Each tab has its own sample data. **Reset demo** restores the starting state.

1. Turn off **Auto data** and wait for **Pending changes** to reach zero.
2. Pause **Redis** under **Destinations**. Leave both sources capturing.
3. Click **Run query** three times on **ecommerce**. Each click changes one product. Wait for **analytics** to catch up.
4. Filter **Route checkpoints** by **Pending**. The ecommerce → Redis route should be the only one left. Resume **Redis** and switch back to **All routes** to compare checkpoints.

| What to check | After analytics catches up | After Redis resumes and catches up |
| --- | --- | --- |
| ecommerce → analytics | 0 pending | 0 pending |
| ecommerce → Redis | 3 pending | 0 pending |
| Redis route checkpoints | Capture ahead of delivery | Capture and delivery match |

One write to a table with two destinations creates two deliveries. The dashboard counts pending **row changes per route**, so pausing both destinations would leave six pending changes after the same three clicks.

## How replication works

A **pipeline** groups routes for monitoring and control. Each **route** owns a PostgreSQL publication, a replication slot, a SQLite queue and two checkpoints. Ordering is per route. Different destinations can be at different positions in the same source stream.

| Stage | What the Go engine does | Implementation |
| --- | --- | --- |
| Initial copy | Imports the slot’s exported snapshot into a repeatable-read transaction. Changes made during the copy stay available from the same starting position. | [source.go](source.go) |
| Capture | Decodes PostgreSQL `pgoutput` messages and groups row changes until commit. | [capture.go](capture.go), [decode.go](decode.go) |
| Queue | Saves each committed batch and its capture position in one SQLite transaction before acknowledging that position to PostgreSQL. | [queue.go](queue.go) |
| Delivery | A separate goroutine reads the oldest batch, applies mappings and waits for the destination to succeed. SQLite then removes the batch and advances delivery atomically. | [engine.go](engine.go), [mapping.go](mapping.go) |
| Recovery | Retries transient failures with backoff from 1 to 30 seconds. A lost replication slot requires an explicit rebuild into fresh targets. | [engine.go](engine.go), [recovery.go](recovery.go) |

### What happens if the process crashes?

Delivery attempts are **at least once**. A crash after the destination commits but before SQLite records completion can cause a replay. Each connector handles that case differently.

| Destination | Replay behavior |
| --- | --- |
| [PostgreSQL](sink.go) | The row changes and a unique delivery marker commit together. A retry finds the marker and skips the already-applied batch. |
| [Redis](connectors.go) | Each mapped primary key identifies a hash. Replaying a batch repeats writes to the same keys. Redis groups the commands in a transaction. |
| [Elasticsearch](connectors.go) | Stable document IDs let retries target the same documents. Writes are individual, so a partially delivered batch can be visible before a retry finishes. |

### Reading the dashboard

A log sequence number (LSN) identifies a position in PostgreSQL’s write-ahead log (WAL). Compare **Capture LSN** and **Delivery LSN** within the same route.

| Dashboard signal | Interpretation |
| --- | --- |
| Capture advances while delivery stays still | The route has saved changes locally. Check for a paused destination or delivery errors in **Activity log**. |
| Zero pending changes while a source is paused | Delivery has drained the queue. New commits can still be waiting in PostgreSQL. Check **Retained WAL**. |
| Checkpoints match and the source is streaming | The destination has applied everything captured so far. |

Select a route to inspect latency, retries and delivery throughput. The chart uses five-second delivery counts and shows up to one hour of history.

## Run locally

Use the local stack to exercise real PostgreSQL logical replication, stop a destination and verify recovered rows. The included launcher targets Windows with **PowerShell 7**, **Docker Desktop** with Compose, **Go 1.27.5+** and **Node.js 22.12+** with npm.

```powershell
git clone https://github.com/ajinkya-nit/datarelay.git
Set-Location datarelay
.\demo.ps1
```

The [launcher](demo.ps1) creates a development password in `.env`, starts two PostgreSQL instances, prepares the tables and builds the React dashboard and Go executable. On a fresh run, the default pipeline copies `products`, `orders` and `customers` from `ecommerce` to `analytics`.

1. Open [the local workspace](http://127.0.0.1:8080/#workspace). In a second PowerShell window at the repository root, run `Get-Content .\state\dashboard.token` to get the sign-in token. If you set `DATARELAY_TOKEN`, use that value instead.
2. Wait for **Capturing** on the source and **Connected** on the destination.
3. Click **Run query** on **ecommerce**. Watch **Rows delivered** increase, then verify the product at the destination.

```powershell
docker compose exec destination psql -U datarelay -d analytics -c "SELECT id, name, stock FROM products WHERE id = -1"
```

The default products preset creates the demo row with stock 1 on the first click and increments it on subsequent clicks. **Edit** previews the preset and saves your choice in the browser. **Run query** executes it immediately. The launcher enables these fixed statements with `DATARELAY_DEMO_WRITES=1`. They use reserved keys of `-1` and affect every pipeline subscribed to that table.

### Verify recovery against both databases

With the default PostgreSQL pipeline running, the original `products` mapping and an empty queue, run this in a second terminal on the dedicated demo stack.

```powershell
.\rehearse.ps1 -Interactive
```

The [rehearsal](rehearse.ps1) inserts 12 temporary products, stops the destination container and updates four products on the source. It then restarts the destination, compares all 12 rows across both databases and verifies that the cleanup deletes reached the destination. If interrupted while the destination is down, run `docker compose up -d --wait destination`.

[Five-minute walkthrough and design questions](INTERVIEW.md)

## Configure a pipeline

Start with **Connections → Test connection**. PostgreSQL reports columns, types, primary keys and nullability. The source needs logical WAL, replication privileges and a primary key on each selected table. For PostgreSQL delivery, prepare dedicated, empty target tables with compatible columns and keys.

| Local connection | Alias | Address | Data |
| --- | --- | --- | --- |
| Source | `default` | `127.0.0.1:5433` | `ecommerce` · products, orders, customers |
| Source | `warehouse` | `127.0.0.1:5433` | `warehouse` · shipments keyed by `warehouse_id` and `shipment_id` |
| Destination | `default` | `127.0.0.1:5434` | `analytics` · PostgreSQL tables and joined views |
| Optional destination | `redis` | `127.0.0.1:6380` | Redis hashes |
| Optional destination | `search` | `127.0.0.1:9200` | Elasticsearch documents |

To add Redis or Elasticsearch after the launcher creates `.env`, start the desired [Compose services](compose.yaml).

```powershell
docker compose up -d redis elasticsearch
```

1. Select **New pipeline**. Enter a unique name of up to 32 characters beginning with a lowercase letter. Use lowercase letters, digits and underscores.
2. Pick the sources and destinations. Under **Tables and routes**, choose tables and destinations for each source. Two sources sending to both destinations create four independent routes.
3. Expand **Table and column mappings** to rename tables or fields, omit non-key columns or convert values to text, signed 64-bit integers or booleans. Use `schema.table` outside the public schema.
4. Select **Create and start**. Use the pause button on a destination to suspend its deliveries. Pausing a source suspends capture while previously queued work can still drain.

### Join orders and shipments

The default pipeline already delivers orders. Create a second pipeline from **warehouse** to **analytics**, select **shipments** and keep its original table name. After the initial copy, run the **orders** preset on ecommerce and the **shipments** preset on warehouse. Both reference order `-1`.

Open **Joined views → order_shipments**. The [demo view](demo-views.sql) matches `orders.id` to `shipments.order_id`. Each route commits independently, so an order can first appear with NULL shipment fields. Multiple shipments produce multiple rows.

Use **Create a view** for a custom left or inner join. Select tables from different sources at the same PostgreSQL destination, preview up to 50 rows and save a unique name. Saved views live in `datarelay_views` and refresh on the dashboard every five seconds. The destination user needs permission to create views.

<details>
<summary><strong>Local settings, state and restart behavior</strong></summary>

- Stop the Go process with Ctrl+C before starting another instance. Run `.\demo.ps1 -Configure` to choose tables before the first start or open an existing configuration with workers stopped. The launcher also recognizes Go in `.tools/go`.
- The default connections use `DATARELAY_SOURCE` and `DATARELAY_DESTINATION`. For extra aliases, set variables such as `DATARELAY_SOURCE_SHOP` or `DATARELAY_DESTINATION_REPORTS` to connection strings before launch. The server resolves credentials.
- Keep `.env`, the database volumes and `state/` together across restarts. The default queue lives in `state/relay.db`. Named routes use `state/relay.db.pipelines` and group definitions use `state/relay.db.groups`. Connection pauses persist.
- The [CLI](main.go) also supports `--check-source` with PostgreSQL environment variables, `--run` for replication and `--serve` for the dashboard and API. Running the executable without flags prints an example change event.

</details>

<details>
<summary><strong>Local HTTP API</strong></summary>

The local API listens on `http://127.0.0.1:8080`. Send `Authorization: Bearer <token>` with each request and `Content-Type: application/json` with POST requests.

| Request | Purpose |
| --- | --- |
| `GET /api/endpoints` | List connection aliases and sanitized addresses. |
| `POST /api/endpoints/{side}/{name}/test` | Send `{}` to check access and inspect the schema. |
| `GET /api/tables?source=default` | Discover tables for a source. |
| `GET /api/groups` · `GET /api/groups/{name}` | List dashboard pipelines and inspect their routes. |
| `POST /api/groups/{name}/create` | Define routes or group existing workers with `{"members":["default","cache"]}`. |
| `POST /api/groups/{name}/connection` | Pause Redis with `{"side":"destination","alias":"redis","run":false}`. Use `true` to resume. |
| `GET /api/pipelines` · `GET /api/pipelines/{name}` | Inspect individual workers. |
| `POST /api/pipelines/{name}/{action}` | Select `create`, `start`, `pause` or `recover`. |

See [manager.go](manager.go) for route registration, including the original `/api/pipeline` endpoints, and [groups.go](groups.go) for grouped operations.

</details>

## Tests and measurements

Run these checks from the repository root. The Go suite skips external services unless you enable them. The browser simulation tests run under Node.js.

```powershell
go test ./...
go vet ./...
npm.cmd ci --prefix web
npm.cmd test --prefix web
```

| Behavior | Tests |
| --- | --- |
| Commit boundaries and queue restart | [Decoder](decode_test.go) · [SQLite queue](queue_test.go) |
| Independent pauses and saved groups | [Workers and groups](groups_test.go) |
| Replay, rollback and slot recovery | [PostgreSQL](integration_test.go) · [Recovery](recovery_test.go) |
| Schema mappings, joins and connector writes | [Mappings](catalog_test.go) · [Views](joins_test.go) · [Connectors](connectors_test.go) |
| Simulated backlog, replay order and reset | [Browser simulation](web/tests/simulation.test.mjs) |

<details>
<summary><strong>Integration tests with the local demo services</strong></summary>

The PostgreSQL tests create temporary databases and replication slots. Start the demo stack first. Use a separate PowerShell session for the test environment.

```powershell
$env:PGPASSWORD = (Get-Content .env -Raw).Trim().Split('=', 2)[1]
$env:PGHOST = '127.0.0.1'
$env:PGPORT = '5433'
$env:PGUSER = 'datarelay'
$env:PGDATABASE = 'ecommerce'
$env:DATARELAY_INTEGRATION = '1'
go test -v -count=1 ./...
```

To include optional connectors, set the corresponding variables for running services and rerun the tests.

```powershell
$env:DATARELAY_TEST_redis = "redis://:$($env:PGPASSWORD)@127.0.0.1:6380/0"
$env:DATARELAY_TEST_elasticsearch = "http://elastic:$($env:PGPASSWORD)@127.0.0.1:9200"
go test -v -count=1 -run TestConnectors ./...
```

</details>

<details>
<summary><strong>Reproduce the benchmarks and interpret earlier runs</strong></summary>

```powershell
go test -run '^$' -bench BenchmarkQueue -benchtime=1s -count=3 ./...
```

The queue benchmark saves, reads and completes a 100-row batch per iteration. For end-to-end timing, run `go test -v -run TestPipelineThroughput -count=1 ./...` with the PostgreSQL integration environment above.

| Scope | Previously recorded local results |
| --- | --- |
| SQLite queue and JSON only, Windows amd64, Intel i5-10300H | 33,081 and 43,193 rows/s across two one-second runs |
| PostgreSQL to PostgreSQL, 1,000 rows in 10 commits | 693 ms and 3.47 s across two runs, approximately 1,443 and 288 rows/s |

These are individual observations. The end-to-end runs include source commits, capture, queueing and destination writes. Sustained throughput depends on the workload and hardware.

</details>

## Operational limits

- **Schema support.** Use permanent tables with primary keys. Schema changes, `TRUNCATE`, partitions and generated columns are unsupported. Give each PostgreSQL route its own target tables.
- **Backpressure.** Capture waits once pending payloads reach 64 MiB. A single large transaction or snapshot can exceed this threshold. Live transactions are buffered in memory. The initial copy stages 500-row chunks in one SQLite transaction.
- **WAL retention.** The demo sets a 1 GiB slot retention limit. A long pause can cause slot loss. [Recovery](recovery.go) takes a fresh snapshot into a new schema or namespace and leaves the old pipeline paused. Verify the new copy before switching readers.
- **Transformations.** The positive-stock filter sets `REPLICA IDENTITY FULL` on source products. Omitting a field affects delivery, so the SQLite queue can still contain the original value. A conversion error blocks the affected route at that batch.
- **Access and storage.** The development API binds to loopback and uses a single bearer token. Demo services share a local password. PostgreSQL retains delivery markers.

## Public website

The [hosted demo](https://datarelay-postgres.vercel.app/) runs the React dashboard against an [in-memory simulation](web/src/simulation.ts). Queries, connection tests, timing and storage are simulated. Use the [local stack](#run-locally) to connect to real databases.

<details>
<summary><strong>Preview or deploy the static site</strong></summary>

```powershell
npm.cmd ci --prefix web
npm.cmd run build:website --prefix web
npm.cmd run preview:website --prefix web
```

Open the URL printed by Vite. The public build supports `/#demo`, `/#architecture` and `/#docs`. Visiting `/#workspace` returns to the home page.

For a static host such as Vercel or [Railway Websites](https://railway.com/guides/static-hosting), select the repository's `main` branch and use these settings.

| Setting | Value |
| --- | --- |
| Project root | `web` |
| Build command | `npm run build:website` |
| Output directory relative to the project root | `website-dist` |

Publish only the static output. The public demo runs without a database, dashboard token or runtime service.

</details>
