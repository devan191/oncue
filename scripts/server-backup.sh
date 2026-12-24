#!/usr/bin/env bash
# Saves the database: accounts, meetings, notes and voices. A timer that server.sh sets up runs this once a
# day. The files are readable by root only. How to put one back: docs/deployment.md
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077

folder=${1:-/var/backups/oncue}
keep=14
mkdir -p "$folder"
file="$folder/oncue-$(date -u +%Y-%m-%d-%H%M%S).sql.gz"
trap 'rm -f "$file.part"' EXIT

docker compose -f docker-compose.prod.yml --env-file .env.prod \
  exec -T postgres pg_dump -U interject interject </dev/null | gzip >"$file.part"
# Half a backup is worse than none, because nobody notices until it is needed.
gunzip -c "$file.part" | tail -n 10 | grep -q 'database dump complete' || { echo "The backup is not complete." >&2; exit 1; }
mv "$file.part" "$file"
find "$folder" -name 'oncue-*.sql.gz' | sort -r | tail -n +$((keep + 1)) | xargs -r rm --
echo "Saved $file ($(du -h "$file" | cut -f1)), $(find "$folder" -name 'oncue-*.sql.gz' | wc -l) kept"
