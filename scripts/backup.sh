#!/bin/sh
# Backs up the Docker Compose deployment: the database and the encrypted attachments.
#
#   npm run backup                 -> backups/<UTC timestamp>/
#   BACKUP_DIR=/mnt/nas npm run backup
#   KEEP=7 npm run backup          -> also deletes all but the 7 newest backups in BACKUP_DIR
#
# The database is dumped before the files are copied. A file written in between has no row in the dump;
# the server removes such stray files on its own. The reverse (a row without its file) cannot happen for
# new uploads, because a file is written before its row.
set -eu

cd "$(dirname "$0")/.."

BACKUP_DIR=${BACKUP_DIR:-backups}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
TARGET="$BACKUP_DIR/$STAMP"

if ! docker compose exec -T db pg_isready -U chat -d chat > /dev/null 2>&1; then
  echo "The db service is not running. Start it with: docker compose up -d db" >&2
  exit 1
fi

mkdir -p "$TARGET"
trap 'echo "Backup failed; removing $TARGET" >&2; rm -rf "$TARGET"' EXIT

echo "backup: database"
docker compose exec -T db pg_dump -U chat -d chat --format=custom > "$TARGET/db.dump"

echo "backup: attachments"
# A one-off container mounts the same volume, so this works whether or not the app is running.
docker compose run --rm --no-deps -T app \
  sh -c 'mkdir -p /app/data/uploads && tar -C /app/data -czf - uploads' > "$TARGET/uploads.tar.gz"

trap - EXIT
echo "Backup written to $TARGET ($(du -sh "$TARGET" | cut -f1))"

if [ -n "${KEEP:-}" ]; then
  # Timestamped names sort chronologically; keep the newest $KEEP.
  ls -1d "$BACKUP_DIR"/*/ 2>/dev/null | sort -r | tail -n +"$((KEEP + 1))" | while read -r old; do
    echo "Removing old backup $old"
    rm -rf "$old"
  done
fi
