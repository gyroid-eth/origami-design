#!/bin/bash
set -euo pipefail

SESSION="origami-dev-servers"
WEB_DIR="$(cd "$(dirname "$0")" && pwd)"
LAUNCHD_PREFIX="${ORIGAMI_LAUNCHD_PREFIX:-}"
SERVE_LAUNCHD_SERVICE="${LAUNCHD_PREFIX:+gui/$(id -u)/${LAUNCHD_PREFIX}.origami-serve}"
TWIN_LAUNCHD_SERVICE="${LAUNCHD_PREFIX:+gui/$(id -u)/${LAUNCHD_PREFIX}.origami-twin}"
ANALYZE_LAUNCHD_SERVICE="${LAUNCHD_PREFIX:+gui/$(id -u)/${LAUNCHD_PREFIX}.origami-analyze}"
RESTART=0

if [[ "${1:-}" == "--restart" ]]; then
  RESTART=1
elif [[ $# -gt 0 ]]; then
  echo "usage: $0 [--restart]" >&2
  exit 2
fi

port_is_listening() {
  nc -z 127.0.0.1 "$1" >/dev/null 2>&1
}

launchd_manages() {
  [[ -n "$1" ]] && command -v launchctl >/dev/null 2>&1 && launchctl print "$1" >/dev/null 2>&1
}

stop_port_listener() {
  local port="$1"
  local pids
  pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
  if [[ -n "$pids" ]]; then
    echo "stopping listener on :$port ($pids)"
    kill $pids 2>/dev/null || true
  fi
}

restart_managed_or_stop() {
  local name="$1"
  local port="$2"
  local service="$3"
  if launchd_manages "$service"; then
    echo "$name is launchd-managed ($service); kickstarting instead of killing :$port"
    launchctl kickstart -k "$service"
  else
    stop_port_listener "$port"
  fi
}

if [[ $RESTART -eq 1 ]]; then
  tmux kill-session -t "$SESSION" 2>/dev/null || true
  restart_managed_or_stop serve 8732 "$SERVE_LAUNCHD_SERVICE"
  restart_managed_or_stop twin 8740 "$TWIN_LAUNCHD_SERVICE"
  restart_managed_or_stop analyze 8741 "$ANALYZE_LAUNCHD_SERVICE"
  sleep 0.4
fi

start_server() {
  local name="$1"
  local port="$2"
  local entry="$3"
  local log="$4"
  # Bind the static server to all interfaces by default so phones/tablets on the
  # same LAN can open sample pages (mockups, specimen). Set
  # ORIGAMI_PLAYGROUND_HOST=127.0.0.1 before running to keep it loopback-only.
  local host="${ORIGAMI_PLAYGROUND_HOST:-0.0.0.0}"
  local command="cd '$WEB_DIR' && exec env ORIGAMI_PLAYGROUND_HOST='$host' node --watch '$entry' >> '$log' 2>&1"

  if port_is_listening "$port"; then
    echo "$name :$port already listening; skip"
    return
  fi

  if ! tmux has-session -t "$SESSION" 2>/dev/null; then
    tmux new-session -d -s "$SESSION" -n "$name" -e CLAUDECODE=1 "$command"
  elif tmux list-windows -t "$SESSION" -F '#{window_name}' | grep -Fxq "$name"; then
    tmux respawn-window -k -t "$SESSION:$name" "$command"
  else
    tmux new-window -d -t "$SESSION:" -n "$name" -e CLAUDECODE=1 "$command"
  fi
  echo "$name :$port starting in tmux $SESSION:$name (log $log)"
}

start_managed_or_tmux() {
  local name="$1"
  local port="$2"
  local entry="$3"
  local log="$4"
  local service="$5"
  if launchd_manages "$service"; then
    echo "$name is launchd-managed ($service); tmux window intentionally skipped"
    if ! port_is_listening "$port"; then
      echo "$name :$port is not listening; asking launchd to start it"
      launchctl kickstart "$service"
    fi
  else
    start_server "$name" "$port" "$entry" "$log"
  fi
}

start_managed_or_tmux serve 8732 serve.mjs /tmp/origami-serve.log "$SERVE_LAUNCHD_SERVICE"
start_managed_or_tmux twin 8740 twin-server/twin_server.mjs /tmp/origami-twin.log "$TWIN_LAUNCHD_SERVICE"
start_managed_or_tmux analyze 8741 analyze-server/analyze_server.mjs /tmp/origami-analyze.log "$ANALYZE_LAUNCHD_SERVICE"

for attempt in {1..30}; do
  ready=1
  for port in 8732 8740 8741; do
    port_is_listening "$port" || ready=0
  done
  [[ $ready -eq 1 ]] && break
  sleep 0.2
done

for port in 8732 8740 8741; do
  if port_is_listening "$port"; then
    echo "ready :$port"
  else
    echo "not ready :$port — inspect /tmp/origami-*.log" >&2
    exit 1
  fi
done
