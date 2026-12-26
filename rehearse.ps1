param([switch]$Interactive)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location $PSScriptRoot

$token = if ($env:DATARELAY_TOKEN) { $env:DATARELAY_TOKEN } else { (Get-Content state/dashboard.token -Raw).Trim() }
$headers = @{ Authorization = "Bearer $token" }
$endpoint = 'http://127.0.0.1:8080/api/pipelines/default'

function Get-RelayStatus {
    Invoke-RestMethod -Uri $endpoint -Headers $headers -TimeoutSec 5
}

function Wait-RelayProgress([scriptblock]$Ready) {
    $deadline = [datetime]::UtcNow.AddSeconds(55)
    do {
        $status = Get-RelayStatus
        if (& $Ready $status.progress) { return $status.progress }
        Start-Sleep -Milliseconds 300
    } while ([datetime]::UtcNow -lt $deadline)
    throw "Pipeline timed out. Check the dashboard activity for the latest error."
}

function Invoke-DemoQuery([string]$Service, [string]$Query) {
    $database = if ($Service -eq 'source') { 'ecommerce' } else { 'analytics' }
    docker compose exec -T $Service psql -U datarelay -d $database -v ON_ERROR_STOP=1 -At -c $Query
}

function Show-DemoStep([string]$Message) {
    Write-Host $Message
    if ($Interactive) { [void](Read-Host 'Press Enter to continue') }
}

$initial = Get-RelayStatus
if (!$initial.running -or $initial.config.kind -notin @('postgres', '', $null) -or
    'products' -notin $initial.config.tables -or $initial.config.mappings.products -or
    $initial.health.source -ne 'streaming' -or $initial.health.destination -ne 'connected' -or
    $initial.progress.pending -ne 0) {
    throw 'Start the default PostgreSQL demo with the products table and wait for it to catch up.'
}

# Select a fresh range so the rehearsal never overwrites existing products.
$first = [int64](Get-Random -Minimum 100000000 -Maximum 999999000)
$last = $first + 11
$range = "id BETWEEN $first AND $last"
$readRows = "SELECT id, name, stock FROM products WHERE $range ORDER BY id"
$baseline = $initial.progress.delivered
$inserted = $false
$stopping = $false
try {
    Show-DemoStep '1. Insert twelve demo products in one source transaction.'
    Invoke-DemoQuery source "INSERT INTO products SELECT n, 'Interview demo', 50 FROM generate_series($first,$last) AS n" | Out-Null
    $inserted = $true
    $before = Wait-RelayProgress { param($p) $p.delivered -ge ($baseline + 12) -and $p.pending -eq 0 }
    Show-DemoStep "2. Both positions are $($before.capture). Stop only the destination and update four rows."
    $stopping = $true
    docker compose stop destination
    Invoke-DemoQuery source "UPDATE products SET stock=49 WHERE id BETWEEN $first AND $($first+3)" | Out-Null
    $queued = Wait-RelayProgress { param($p) $p.pending -ge 4 -and $p.capture -ne $p.delivery }
    Show-DemoStep "3. Capture $($queued.capture), delivery $($queued.delivery), pending $($queued.pending). Restore the destination."
    docker compose up -d --wait destination
    $stopping = $false
    $done = Wait-RelayProgress { param($p) $p.capture -eq $p.delivery -and $p.pending -eq 0 -and $p.delivered -ge ($baseline+16) }
    $left = @(Invoke-DemoQuery source $readRows)
    $right = @(Invoke-DemoQuery destination $readRows)
    if ($left.Count -ne 12 -or ($left -join '|') -cne ($right -join '|') -or
        @($right | Where-Object { $_ -like '*|49' }).Count -ne 4) {
        throw 'Source and destination comparison failed.'
    }
    Show-DemoStep "4. Verified all 12 rows, including four stock changes. Both checkpoints are $($done.delivery)."
} finally {
    if ($stopping) { docker compose up -d --wait destination }
    if ($inserted) {
        Invoke-DemoQuery source "DELETE FROM products WHERE $range AND name='Interview demo'" | Out-Null
        $null = Wait-RelayProgress { param($p) $p.pending -eq 0 -and $p.capture -eq $p.delivery -and $p.delivered -ge ($baseline+28) }
        if (@(Invoke-DemoQuery destination $readRows).Count -ne 0) { throw 'Demo rows still present at the destination.' }
        Write-Host 'Cleanup verified. All twelve deletes reached the destination.'
    }
}
