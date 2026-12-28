# DataRelay interview walkthrough

## The 30-second pitch

A shop writes orders and stock changes to PostgreSQL. Analytics and search need
those changes, even when a destination is offline. DataRelay reads committed
changes from PostgreSQL, saves them in SQLite, and applies them in order.
The dashboard shows where each pipeline is up to. I can stop the destination,
keep writing to the source, then prove that the destination catches up.

## Five-minute demo

Start in **Connections**. Test the `warehouse` source and select `public.shipments`.
Point out that a shipment is identified by the pair `warehouse_id` and
`shipment_id`. Test the `default` destination to compare the analytics schema.
Open **commerce** if it already exists. The diagram shows ecommerce and
warehouse sending to analytics and Redis. Each pair has its own queue.
On a fresh demo, start Redis with `docker compose up -d redis` and use
**New pipeline** to select both sources and both destinations. Choose
`products` and `shipments` for their respective sources. Give products
a separate empty target with the same schema because the default pipeline
already writes to analytics.products. Wait for the initial copy to finish.

Click **Pause** on Redis in **Replication path**. Run these commands in
PowerShell to change one product and one shipment.

```powershell
docker compose exec source psql -U datarelay -d ecommerce -c "INSERT INTO products VALUES (101,'Laptop',50) ON CONFLICT (id) DO UPDATE SET stock=products.stock+1"
docker compose exec source psql -U datarelay -d warehouse -c "INSERT INTO shipments (warehouse_id,shipment_id,carrier,shipped_at,order_id) VALUES (3,1001,'Demo Carrier',now(),1) ON CONFLICT (warehouse_id,shipment_id) DO UPDATE SET shipped_at=now(),order_id=1"
docker compose exec destination psql -U datarelay -d analytics -c "SELECT * FROM shipments WHERE warehouse_id=3 AND shipment_id=1001"
```

Check **Route checkpoints**. With no other writes, each Redis route has
one pending change while both analytics routes catch up. Click **Resume**
on Redis and watch the pending count return to zero. Pausing a source
instead stops capture for that source while queued changes can still drain.

Open **Joined views** and select `order_shipments`. The first pipeline copies
`ecommerce.orders` and the second copies `warehouse.shipments`. The view
matches `orders.id` to `shipments.order_id` in analytics. If order 1 is missing
on a fresh demo, create it in the source first.

```powershell
docker compose exec source psql -U datarelay -d ecommerce -c "INSERT INTO orders VALUES (1,101,1) ON CONFLICT DO NOTHING"
```

The view reads the latest committed data at the destination. It can show an
order without a shipment while the shipment pipeline is catching up.

For a quick explanation, select **Try a demo** on the sign-in page or in
**Overview**. Commit the sample sale, save it to SQLite and choose **Simulate
outage**. Compare the two checkpoints, then choose **Reconnect and retry**.
This browser simulation uses sample values. The terminal rehearsal below
exercises the actual databases and verifies the copied rows.

Start Docker Desktop, then run `.\demo.ps1` in PowerShell 7. If DataRelay is
already running, reuse it. Open [the dashboard](http://127.0.0.1:8080/) and
sign in before sharing the screen. The local token is in `state/dashboard.token`.
Select **default** or its ecommerce → analytics route in **commerce** and
confirm it is running, with matching checkpoints and zero
pending rows. If the optional cache pipeline is configured, start Redis with
`docker compose up -d redis`.

Use a second terminal in the repository. The script uses temporary products
and briefly stops the local analytics container. Use a dedicated demo stack.

```powershell
.\rehearse.ps1 -Interactive
```

| Step | Show | Explain |
| --- | --- | --- |
| 1 | Replication path and throughput | A single insert commits twelve products. The source and destination positions advance together. |
| 2 | Four pending rows | With analytics stopped, the source commits four updates. SQLite still accepts them. |
| 3 | Different capture and delivery LSNs | A log sequence number identifies a position in PostgreSQL's write-ahead log. Capture means durably queued. Delivery means successfully applied. |
| 4 | Matching checkpoints and zero pending | Restore analytics. The worker retries, applies the batch and compares all twelve rows across both databases. |
| 5 | Activity log and configuration | The script removes its twelve rows and verifies the deletes. Show the retry and delivery entries, then the table mappings. |

Click the **Source**, **Queue**, or **Destination** stage to explain its role.
The queue explanation is especially useful during the outage. Press Enter at
each terminal prompt. For a quick practice run, omit `-Interactive`.
If interrupted during the outage, run `docker compose up -d --wait destination`.
The script prints the recovery result and checks that its own rows disappear.
Use the **1h** range to show recent activity after the five-minute window expires.

## Explain a single change in Go

1. [source.go](source.go) creates a logical replication slot and imports its
   exported snapshot into a repeatable-read transaction. This gives the initial
   copy and the live stream a shared boundary. Snapshot rows are staged in
   groups of 500. SQLite makes the staged work visible in one commit.
2. [capture.go](capture.go) reads pgoutput messages. [decode.go](decode.go)
   caches relation metadata, translates tuples and collects changes until
   COMMIT. An update can carry an old key when a primary key changes.
3. [queue.go](queue.go) saves a batch and the capture position together.
   Only after that succeeds does the stream acknowledge the position.
4. [engine.go](engine.go) runs capture and delivery concurrently. A buffered
   channel signals that work is available. The durable queue holds the work.
   A single delivery worker preserves transaction order within each pipeline.
5. [sink.go](sink.go) writes the PostgreSQL marker and row changes in one
   transaction. If the process crashes after the sink commits, the next
   attempt sees the existing marker. The worker can then finish the queue item.
6. [api.go](api.go) exposes the checkpoints and five-second delivery counts.
   [overview.tsx](web/src/overview.tsx) aggregates those counts into the
   selected time range. A flat chart means no deliveries in that interval.

## Questions worth practicing

**What if the source commits while the initial copy is running?**

The slot retains changes after the snapshot boundary. Once the initial
copy is durable, the stream starts at that boundary and picks up later commits.

**What happens when the process crashes at each boundary?**

Before the local commit, PostgreSQL can resend. After the local commit,
SQLite has the batch. After the sink commit, the marker prevents a second
application. These are at-least-once delivery attempts with idempotent
PostgreSQL effects under the dedicated-target assumption.

**Why can the dashboard show zero pending and still be behind?**

The queue only counts captured work. If the source disconnects, changes can
accumulate in WAL before capture. Check source health and retained WAL too.

**What happens if the slot is lost?**

The missing history can no longer be replayed. [recovery.go](recovery.go)
takes a fresh snapshot into separate targets and pauses the old pipeline.
Compare the results before switching downstream readers.

**How does this compare with native PostgreSQL logical replication?**

PostgreSQL already provides logical decoding and replication. DataRelay adds
a local durable queue, field mappings, alternate destinations and visibility
into delivery. PostgreSQL commits a batch atomically. Elasticsearch can expose
partial results while the worker retries individual documents.

**What would you improve next?**

A large live transaction is still buffered in memory. I would spill its changes
to disk, publish the batch only on commit and test rollback and crash recovery.
I would also add schema-change handling and per-user access controls before
deploying beyond the local demo.

## Evidence

- [Recovery tests](recovery_test.go) simulate an outage, reopen the queue,
  compare rows and verify a lost-slot rebuild. The PowerShell rehearsal stops
  the actual destination container.
- [Snapshot test](snapshot_test.go) checks a 1,001-row copy across three chunks.
- [Mapping test](catalog_test.go) exercises a composite key and type conversion.
- [Connector tests](connectors_test.go) exercise replay and key changes.
- [Measurements](README.md#tests-and-measurements) distinguish SQLite throughput
  from the full pipeline. Two local runs of 1,000 rows in ten commits measured
  1,443 and 288 rows/s. The variation is a reason to measure sustained throughput
  and latency percentiles under controlled load before estimating capacity.
