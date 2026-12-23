#!/usr/bin/env bash
# Puts OnCue on a fresh Ubuntu or Debian server. Run it again to update.
#   sudo bash scripts/server.sh           downloads the version that GitHub built and tested
#   sudo bash scripts/server.sh --build   builds it here, for example after changing the code
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE=.env.prod
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
secret() { openssl rand -hex 32; }

[ "$(id -u)" = 0 ] || fail "Run this with sudo: sudo bash scripts/server.sh"
command -v apt-get >/dev/null || fail "This script needs Ubuntu or Debian."

# ---------------------------------------------------------------- the server
install_docker() {
  command -v docker >/dev/null && docker compose version >/dev/null 2>&1 && return
  say "Installing Docker"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  apt-get install -yq docker.io openssl curl ca-certificates
  # Ubuntu and Debian name these differently.
  apt-get install -yq docker-compose-v2 docker-buildx || apt-get install -yq docker-compose docker-buildx
  docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is missing. See https://docs.docker.com/engine/install/"
  systemctl enable --now docker
}

# Running takes about 600 MB, and building about 3 GB for a few minutes. Swap lets a small server do both.
add_swap() {
  local have
  have=$(awk '/MemTotal|SwapTotal/ {sum += $2} END {print int(sum / 1024)}' /proc/meminfo)
  if [ "$have" -ge 3800 ] || [ -e /swapfile ]; then return; fi
  say "Adding swap, because this server has little memory"
  fallocate -l 3G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=3072
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
}

# Oracle's images reject everything but SSH, even after you open ports on their website.
open_ports() {
  command -v iptables >/dev/null || return 0
  grep -q -- '-j REJECT' <<<"$(iptables -S INPUT 2>/dev/null)" || return 0
  say "Opening ports in this server's own firewall"
  local spec rule
  for spec in tcp:80 tcp:443 tcp:7881 udp:7882; do
    rule=(-p "${spec%:*}" --dport "${spec#*:}" -j ACCEPT)
    iptables -C INPUT "${rule[@]}" 2>/dev/null || iptables -I INPUT 1 "${rule[@]}"
  done
  if command -v netfilter-persistent >/dev/null; then netfilter-persistent save >/dev/null; fi
}

# ----------------------------------------------------------------- questions
ask() { # ask VARIABLE "question" [hidden]
  local answer
  if [ "${3:-}" = hidden ]; then
    read -rsp "$2: " answer </dev/tty
    echo
  else
    read -rp "$2: " answer </dev/tty
  fi
  # Pasted values often bring spaces or quotes along.
  answer=$(printf '%s' "$answer" | tr -d "\"'[:space:]")
  printf -v "$1" '%s' "$answer"
}
need() { # like ask, but insists
  local -n value=$1
  until [ -n "${value:-}" ]; do ask "$@"; done
}

configure() {
  local ip DOMAIN='' DEEPGRAM='' ASSEMBLY='' GROQ='' TAVILY='' LK_URL='' LK_KEY='' LK_SECRET='' CODE=''
  ip=$(curl -4fsS --max-time 10 https://api.ipify.org || true)
  say "Setting up. Keys stay in $ENV_FILE on this server and are not shown as you paste them."

  local fallback="${ip//./-}.sslip.io"
  ask DOMAIN "Web address, for example my-calls.duckdns.org (Enter for $fallback)"
  DOMAIN=${DOMAIN#http*://}
  DOMAIN=${DOMAIN%%/*}
  DOMAIN=${DOMAIN:-$fallback}
  local points_to
  points_to=$(getent ahostsv4 "$DOMAIN" | awk 'NR == 1 {print $1}' || true)
  if [ -n "$ip" ] && [ "$points_to" != "$ip" ]; then
    fail "$DOMAIN points to ${points_to:-nothing}, but this server is $ip. Fix that where you got the name, wait a minute and run this again."
  fi

  need DEEPGRAM "Deepgram API key" hidden
  ask ASSEMBLY "AssemblyAI API key, for more accurate transcripts (Enter to do without)" hidden
  need GROQ "Groq API key" hidden
  ask TAVILY "Tavily API key, so that Nova can search the web (Enter to do without)" hidden
  ask LK_URL "LiveKit Cloud address, wss://… (Enter to run LiveKit on this server)"
  if [ -n "$LK_URL" ]; then
    LK_URL=wss://${LK_URL#*://}
    need LK_KEY "LiveKit API key" hidden
    need LK_SECRET "LiveKit API secret" hidden
  fi
  CODE=$(openssl rand -hex 4)

  umask 077
  {
    echo "DOMAIN=$DOMAIN"
    echo "DEEPGRAM_API_KEY=$DEEPGRAM"
    echo "ASSEMBLYAI_API_KEY=$ASSEMBLY"
    echo "LLM_API_KEY=$GROQ"
    echo "TAVILY_API_KEY=$TAVILY"
    if [ -n "$LK_URL" ]; then
      printf 'LIVEKIT_URL=%s\nLIVEKIT_PUBLIC_URL=%s\nLIVEKIT_API_KEY=%s\nLIVEKIT_API_SECRET=%s\n' "$LK_URL" "$LK_URL" "$LK_KEY" "$LK_SECRET"
    else
      printf 'COMPOSE_PROFILES=livekit\nLIVEKIT_API_KEY=interject\nLIVEKIT_API_SECRET=%s\n' "$(secret)"
    fi
    echo "POSTGRES_PASSWORD=$(secret)"
    echo "METRICS_TOKEN=$(secret)"
    echo "SIGNUP_CODE=$CODE"
    echo "AGENT_MAX_SESSIONS=4"
    echo "AGENT_MAX_MINUTES=120"
  } >"$ENV_FILE"
}

# ---------------------------------------------------------------------- go
install_docker
add_swap
open_ports
[ -s "$ENV_FILE" ] || configure

compose() { docker compose -f docker-compose.prod.yml --env-file "$ENV_FILE" "$@"; }
build() {
  say "Building. The first time takes 5 to 20 minutes, depending on the server."
  # One at a time: three builds at once can run a small server out of memory.
  for image in api agent web; do compose build "$image"; done
}
if [ "${1:-}" = --build ]; then
  build
else
  say "Downloading OnCue"
  # There is no finished version for Arm processors, for example.
  compose pull api agent web || { say "There is nothing to download for this server, so it is built here."; build; }
fi
compose up -d --no-build --remove-orphans
docker image prune -f >/dev/null

value() { sed -n "s/^$1=//p" "$ENV_FILE"; }
domain=$(value DOMAIN)
say "Waiting for https://$domain"
for _ in $(seq 60); do
  if curl -fsS --max-time 5 "https://$domain/api/readyz" >/dev/null 2>&1; then
    say "It is live: https://$domain"
    echo "Invite code for creating accounts: $(value SIGNUP_CODE)"
    echo "Guests only need a meeting link."
    exit 0
  fi
  sleep 3
done
compose ps
fail "It started, but https://$domain does not answer yet.
Check that ports 80 and 443 are open in your provider's firewall, then look at:
  docker compose -f docker-compose.prod.yml --env-file $ENV_FILE logs --tail 50 caddy api"
