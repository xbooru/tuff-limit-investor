#!/usr/bin/env bash
set -euo pipefail

DB="${PAYMENTS_DB_PATH:-/var/lib/lava/payments.sqlite3}"
DEST="${BACKUP_DIR:-/var/backups/lava}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
umask 077
mkdir -p "$DEST"

if [ ! -f "$DB" ]; then
  echo "payments database not found: $DB" >&2
  exit 1
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TMP="$DEST/payments-$STAMP.sqlite3"
OUT="$TMP.gz"

cleanup() { rm -f "$TMP"; }
trap cleanup EXIT

node --input-type=module - "$DB" "$TMP" <<'NODE'
import { DatabaseSync } from 'node:sqlite';
const [dbPath, outPath] = process.argv.slice(2);
const db = new DatabaseSync(dbPath);
try {
  db.exec('PRAGMA wal_checkpoint(PASSIVE)');
  db.exec(`VACUUM INTO '${outPath.replaceAll("'", "''")}'`);
} finally {
  db.close();
}
NODE

chmod 600 "$TMP"
gzip -9 -c "$TMP" > "$OUT"
chmod 600 "$OUT"
rm -f "$TMP"
trap - EXIT

# Off-site copy is opt-in and configured on the server only (e.g. rclone remote:lava-backups).
if [ -n "${LAVA_BACKUP_REMOTE:-}" ] && command -v rclone >/dev/null 2>&1; then
  rclone copy "$OUT" "$LAVA_BACKUP_REMOTE"
fi

# Keep local copies for KEEP_DAYS.
find "$DEST" -type f -name 'payments-*.sqlite3.gz' -mtime "+$KEEP_DAYS" -delete
echo "backup ok: $OUT"
