#!/bin/sh
# Restores a backup made by scripts/backup.sh into the Docker Compose deployment.
#
#   npm run restore -- backups/20261130T120000Z
#
# This REPLACES the current database and attachments. The app is stopped during the restore and started
# again afterwards; every user stays signed in only if their session exists in the backup.
set -eu

cd "$(dirname "$0")/.."

SOURCE=${1:-}
if [ -z "$SOURCE" ] || [ ! -f "$SOURCE/db.dump" ] || [ ! -f "$SOURCE/uploads.tar.gz" ]; then
  echo "Usage: npm run restore -- <backup directory containing db.dump and uploads.tar.gz>" >&2
  exit 1
fi

if [ "${CONFIRM:-}" != "yes" ]; then
  printf 'This replaces the current database and attachments with %s. Type "yes" to continue: ' "$SOURCE"
  read -r answer
  [ "$answer" = "yes" ] || { echo "Aborted."; exit 1; }
fi

if ! docker compose exec -T db pg_isready -U chat -d chat > /dev/null 2>&1; then
  echo "The db service is not running. Start it with: docker compose up -d db" >&2
  exit 1
fi

echo "restore: stopping the app"
docker compose stop app

# Start the app again even if a step below fails, so a failed restore does not leave the service down.
trap 'echo "restore: starting the app"; docker compose start app > /dev/null || true' EXIT

echo "restore: database"
docker compose exec -T db pg_restore -U chat -d chat --clean --if-exists --no-owner --single-transaction < "$SOURCE/db.dump"

echo "restore: attachments"
docker compose run --rm --no-deps -T app \
  sh -c 'rm -rf /app/data/uploads && mkdir -p /app/data && tar -C /app/data -xzf -' < "$SOURCE/uploads.tar.gz"

echo "Restore complete."
