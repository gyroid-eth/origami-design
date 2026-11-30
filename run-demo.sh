#!/usr/bin/env bash
# Launch the Origami Physics Playground locally (static server + optional twin server for Model Ledger).
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${ORIGAMI_PLAYGROUND_PORT:-8790}"
STATE_PORT="${ORIGAMI_PLAYGROUND_STATE_PORT:-8791}"
TWIN_PORT="${ORIGAMI_TWIN_PORT:-8740}"
URL="http://localhost:${PORT}/playground.html"

TWIN_PID=""
if command -v nc >/dev/null 2>&1 && nc -z 127.0.0.1 "$TWIN_PORT" 2>/dev/null; then
  echo "Port ${TWIN_PORT} already in use — reusing the running twin server for the Model Ledger."
else
  node "${ROOT_DIR}/webdemo/twin-server/twin_server.mjs" &
  TWIN_PID=$!
  sleep 1
  if kill -0 "$TWIN_PID" 2>/dev/null; then
    echo "Twin server started (pid ${TWIN_PID}) on :${TWIN_PORT} — Model Ledger enabled."
  else
    TWIN_PID=""
    echo "Twin server failed to start — core Playground still works; Model Ledger will report unreachable."
  fi
fi

echo "Origami Physics Playground -> ${URL}"
ORIGAMI_PLAYGROUND_PORT="$PORT" ORIGAMI_PLAYGROUND_STATE_PORT="$STATE_PORT" node "${ROOT_DIR}/webdemo/serve.mjs" &
SERVE_PID=$!
sleep 1

if command -v open >/dev/null 2>&1; then
  open "$URL" 2>/dev/null || true
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" 2>/dev/null || true
fi

echo "Playground running (pid ${SERVE_PID}). Press Ctrl-C to stop."
cleanup() {
  kill "$SERVE_PID" ${TWIN_PID:+"$TWIN_PID"} 2>/dev/null || true
}
trap cleanup INT TERM EXIT
wait "$SERVE_PID"
