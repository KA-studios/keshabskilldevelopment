#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
: "${RESTORE_DATABASE_URL:?RESTORE_DATABASE_URL is required}"

DUMP_FILE="${DUMP_FILE:-$(mktemp -t ksdf_backup_XXXXXX.dump)}"
trap 'rm -f "$DUMP_FILE"' EXIT

echo "[1/4] Dumping source database..."
DUMP_START=$(date +%s%3N)
pg_dump --format=custom --no-owner --dbname="$DATABASE_URL" --file="$DUMP_FILE"
DUMP_END=$(date +%s%3N)
DUMP_MS=$((DUMP_END - DUMP_START))
echo "Dump completed in ${DUMP_MS}ms ($(wc -c < "$DUMP_FILE") bytes)"

echo "[2/4] Restoring into independent database..."
RESTORE_START=$(date +%s%3N)
pg_restore --no-owner --clean --if-exists --dbname="$RESTORE_DATABASE_URL" "$DUMP_FILE"
RESTORE_END=$(date +%s%3N)
RTO_MS=$((RESTORE_END - RESTORE_START))
echo "Restore completed in ${RTO_MS}ms (measured RTO)"

echo "[3/4] Comparing schema migrations and row counts..."
COUNT_SQL="SELECT
  (SELECT count(*) FROM schema_migrations) AS migrations,
  (SELECT count(*) FROM accounts) AS accounts,
  (SELECT count(*) FROM branches) AS branches,
  (SELECT count(*) FROM enrollments) AS enrollments,
  (SELECT count(*) FROM placements WHERE active = true) AS active_placements,
  (SELECT count(*) FROM certificates) AS certificates,
  (SELECT count(*) FROM audit_events) AS audit_events,
  (SELECT count(*) FROM outbox WHERE delivered_at IS NULL) AS pending_outbox;"

SRC_COUNTS=$(psql "$DATABASE_URL" -At -c "$COUNT_SQL")
DST_COUNTS=$(psql "$RESTORE_DATABASE_URL" -At -c "$COUNT_SQL")

echo "Source counts:  $SRC_COUNTS"
echo "Restore counts: $DST_COUNTS"

if [ "$SRC_COUNTS" != "$DST_COUNTS" ]; then
  echo "ERROR: Row count mismatch between source and restored database!"
  exit 1
fi

echo "[4/4] Comparing certificate SHA-256 digests..."
DIGEST_SQL="SELECT COALESCE(string_agg(verification_code || ':' || COALESCE(digest, ''), ',' ORDER BY verification_code), '') FROM certificates;"
SRC_DIGESTS=$(psql "$DATABASE_URL" -At -c "$DIGEST_SQL")
DST_DIGESTS=$(psql "$RESTORE_DATABASE_URL" -At -c "$DIGEST_SQL")

if [ "$SRC_DIGESTS" != "$DST_DIGESTS" ]; then
  echo "ERROR: Certificate digest mismatch!"
  exit 1
fi

echo "PASS: Backup & restore verified. Measured RTO=${RTO_MS}ms, RPO=0 rows (snapshot point)."

