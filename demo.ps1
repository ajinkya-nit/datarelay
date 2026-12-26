param([switch]$Configure)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location $PSScriptRoot

if (!(Test-Path .env)) {
    Set-Content .env ('PGPASSWORD=' + [guid]::NewGuid().ToString('N')) -Encoding ascii
}
$env:PGPASSWORD = (Get-Content .env -Raw).Trim().Split('=', 2)[1]
$env:DATARELAY_SOURCE = 'host=127.0.0.1 port=5433 user=datarelay dbname=ecommerce sslmode=disable'
$env:DATARELAY_DESTINATION = 'host=127.0.0.1 port=5434 user=datarelay dbname=analytics sslmode=disable'

$env:DATARELAY_DESTINATION_REDIS = "redis://:$($env:PGPASSWORD)@127.0.0.1:6380/0"
$env:DATARELAY_DESTINATION_SEARCH = "http://elastic:$($env:PGPASSWORD)@127.0.0.1:9200"
$go = if (Test-Path .tools/go/bin/go.exe) { '.\.tools\go\bin\go.exe' } else { 'go' }
docker compose up -d --wait
npm.cmd ci --prefix web --no-audit --no-fund
npm.cmd run build --prefix web
& $go build -o datarelay.exe .
if ($Configure) {
    .\datarelay.exe --setup --serve
} else {
    .\datarelay.exe --setup --serve --run
}
