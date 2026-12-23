param(
  [string]$DatabaseUrl = $env:DATABASE_URL,
  [string]$RestoreDatabaseUrl = $env:RESTORE_DATABASE_URL,
  [string]$DumpFile = (Join-Path ([System.IO.Path]::GetTempPath()) "ksdf_backup_drill.dump")
)

$ErrorActionPreference = "Stop"

if (-not $DatabaseUrl) { throw "DATABASE_URL is required." }
if (-not $RestoreDatabaseUrl) { throw "RESTORE_DATABASE_URL is required." }

try {
  Write-Host "[1/4] Dumping source database..."
  $dumpSw = [System.Diagnostics.Stopwatch]::StartNew()
  & pg_dump --format=custom --no-owner --dbname="$DatabaseUrl" --file="$DumpFile"
  if ($LASTEXITCODE -ne 0) { throw "pg_dump failed ($LASTEXITCODE)" }
  $dumpSw.Stop()
  $dumpBytes = (Get-Item $DumpFile).Length
  Write-Host "Dump completed in $($dumpSw.ElapsedMilliseconds)ms ($dumpBytes bytes)"

  Write-Host "[2/4] Restoring into independent database..."
  $restoreSw = [System.Diagnostics.Stopwatch]::StartNew()
  & pg_restore --no-owner --clean --if-exists --dbname="$RestoreDatabaseUrl" "$DumpFile"
  if ($LASTEXITCODE -ne 0) { throw "pg_restore failed ($LASTEXITCODE)" }
  $restoreSw.Stop()
  Write-Host "Restore completed in $($restoreSw.ElapsedMilliseconds)ms (measured RTO)"

  Write-Host "[3/4] Comparing schema migrations and row counts..."
  $countSql = "SELECT (SELECT count(*) FROM schema_migrations) || '|' || (SELECT count(*) FROM accounts) || '|' || (SELECT count(*) FROM branches) || '|' || (SELECT count(*) FROM enrollments) || '|' || (SELECT count(*) FROM placements WHERE active = true) || '|' || (SELECT count(*) FROM certificates) || '|' || (SELECT count(*) FROM audit_events) || '|' || (SELECT count(*) FROM outbox WHERE delivered_at IS NULL);"
  $srcCounts = (& psql "$DatabaseUrl" -At -c $countSql).Trim()
  $dstCounts = (& psql "$RestoreDatabaseUrl" -At -c $countSql).Trim()
  Write-Host "Source counts (mig|acc|br|enr|plc|cert|aud|outbox):  $srcCounts"
  Write-Host "Restore counts (mig|acc|br|enr|plc|cert|aud|outbox): $dstCounts"
  if ($srcCounts -ne $dstCounts) { throw "Row count mismatch between source and restored DB!" }

  Write-Host "[4/4] Comparing certificate SHA-256 digests..."
  $digestSql = "SELECT COALESCE(string_agg(verification_code || ':' || COALESCE(digest, ''), ',' ORDER BY verification_code), '') FROM certificates;"
  $srcDigests = (& psql "$DatabaseUrl" -At -c $digestSql)
  $dstDigests = (& psql "$RestoreDatabaseUrl" -At -c $digestSql)
  if ("$srcDigests" -ne "$dstDigests") { throw "Certificate digest mismatch!" }

  Write-Host "PASS: Backup & restore verified. Measured RTO=$($restoreSw.ElapsedMilliseconds)ms, RPO=0 rows (snapshot point)."
} finally {
  Remove-Item $DumpFile -ErrorAction SilentlyContinue
}

