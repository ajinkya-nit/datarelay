param([switch]$Configure)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location $PSScriptRoot

if (!(Test-Path .env)) {
    Set-Content .env ('PGPASSWORD=' + [guid]::NewGuid().ToString('N')) -Encoding ascii
}
$env:PGPASSWORD = (Get-Content .env -Raw).Trim().Split('=', 2)[1]
$env:DATARELAY_SOURCE = 'host=127.0.0.1 port=5433 user=datarelay dbname=ecommerce sslmode=disable'
$env:DATARELAY_DEMO_WRITES = '1'
$env:DATARELAY_SOURCE_WAREHOUSE = 'host=127.0.0.1 port=5433 user=datarelay dbname=warehouse sslmode=disable'
$env:DATARELAY_DESTINATION = 'host=127.0.0.1 port=5434 user=datarelay dbname=analytics sslmode=disable'

$env:DATARELAY_DESTINATION_REDIS = "redis://:$($env:PGPASSWORD)@127.0.0.1:6380/0"
$env:DATARELAY_DESTINATION_SEARCH = "http://elastic:$($env:PGPASSWORD)@127.0.0.1:9200"
$go = if (Test-Path .tools/go/bin/go.exe) { '.\.tools\go\bin\go.exe' } else { 'go' }
docker compose up -d --wait
$exists = docker compose exec -T source psql -U datarelay -d ecommerce -At -c "SELECT 1 FROM pg_database WHERE datname='warehouse'"
if ($exists -ne '1') {
    docker compose exec -T source psql -U datarelay -d ecommerce -v ON_ERROR_STOP=1 -c 'CREATE DATABASE warehouse'
}
$schema = 'CREATE TABLE IF NOT EXISTS public.shipments (warehouse_id integer, shipment_id bigint, carrier text NOT NULL, shipped_at timestamptz, PRIMARY KEY (warehouse_id, shipment_id)); ALTER TABLE public.shipments ADD COLUMN IF NOT EXISTS order_id bigint; CREATE INDEX IF NOT EXISTS shipments_order_id_idx ON public.shipments(order_id)'
docker compose exec -T destination psql -U datarelay -d analytics -v ON_ERROR_STOP=1 -c $schema
docker compose exec -T source psql -U datarelay -d warehouse -v ON_ERROR_STOP=1 -c $schema
npm.cmd ci --prefix web --no-audit --no-fund
npm.cmd run build --prefix web
& $go build -o datarelay.exe .
.\datarelay.exe --setup
Get-Content -Raw demo-views.sql | docker compose exec -T destination psql -U datarelay -d analytics -v ON_ERROR_STOP=1 -f -
if ($Configure) {
    .\datarelay.exe --serve
} else {
    .\datarelay.exe --serve --run
}
