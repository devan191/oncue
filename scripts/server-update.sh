#!/usr/bin/env bash
# Installs a new version by itself, once GitHub has tested and published it, and only while nobody is in a
# call. A timer that server.sh sets up runs this every ten minutes. What it did: journalctl -u oncue-update
set -euo pipefail
cd "$(dirname "$0")/.."

compose() { docker compose -f docker-compose.prod.yml --env-file .env.prod "$@"; }
# The folder belongs to whoever cloned it, and Git refuses to work in other people's folders.
as_owner() { sudo -u "$(stat -c %U .)" git "$@"; }

# Asked from outside the container: starting a program inside it makes a small server stutter.
calls() {
  local id ip n total=0
  for id in $(compose ps -q agent); do
    # One that is not well has no calls, and may be waiting for exactly this update.
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$id")" = healthy ] || continue
    ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$id")
    n=$(curl -fsS --max-time 10 "http://$ip:4100/metrics" | sed -n 's/^interject_agent_active_sessions //p') || true
    # No answer is not the same as no calls.
    [[ $n =~ ^[0-9]+$ ]] || { echo unknown; return; }
    total=$((total + n))
  done
  echo "$total"
}
revision() { docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1"; }

# In a function, so that all of it is read before the update replaces this file.
main() {
  exec 9>/run/oncue-update.lock
  flock -n 9 || exit 0

  as_owner fetch -q origin main
  [ "$(as_owner rev-parse HEAD)" != "$(as_owner rev-parse FETCH_HEAD)" ] || exit 0
  [ "$(calls)" = 0 ] || { echo "There is a new version, but somebody may be in a call. Trying again later."; exit 0; }

  # There is new code. What counts is what has been published: the tests may still be running, or have failed.
  compose pull -q api agent web
  local image seen published=''
  for image in $(compose config --images | grep -E -- '-(api|agent|web):' | sort -u); do
    seen=$(revision "$image")
    # The three parts are published one after the other.
    [ -z "$published" ] || [ "$seen" = "$published" ] || { echo "Still being published."; exit 0; }
    published=$seen
  done
  local before
  before=$(as_owner rev-parse HEAD)
  [ -n "$published" ] && [ "$published" != "$before" ] || exit 0
  # Never back to something older than what is running.
  as_owner merge-base --is-ancestor "$before" "$published" || exit 0
  # Downloading took a while.
  [ "$(calls)" = 0 ] || { echo "A call has begun. Trying again later."; exit 0; }

  as_owner merge -q --ff-only "$published"
  echo "Installing $(as_owner log -1 --format='%h %s')"
  if ! bash scripts/server.sh --update; then
    # So that the next run tries again instead of believing that all is well.
    as_owner reset -q --keep "$before"
    echo "That did not work. Trying again later." >&2
    exit 1
  fi
}
main
