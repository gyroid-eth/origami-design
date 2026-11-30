# Origami Twin Server

Persistent observability server for the origami playground digital twin. Browser tabs push their internal state plus real rendered canvas pixels here so AI tools and other tabs can inspect the current state without depending on a tab-local process.

The server listens on `http://127.0.0.1:8740` and uses only Node built-in modules. Latest snapshots are held in memory and atomically mirrored to `/tmp/origami-twin/<tab_id>.json` for crash recovery.

## Snapshot Contract

`POST /tab/:id`

Request body is JSON:

```json
{
  "state": {},
  "canvasPNG": "data:image/png;base64,...",
  "cpPNG": "data:image/png;base64,...",
  "frame": 123,
  "ts": 1782350000000,
  "visibility": "visible",
  "url": "http://localhost:8732/playground.html",
  "model": "miura-ori"
}
```

`canvasPNG` must be the real visible 3D canvas captured immediately after the playground `animate()` render path, for example `canvas.toDataURL("image/png")`. Do not use `testRenderPNG` or any proxy path that bypasses the real render loop. `cpPNG` is the crease-pattern canvas captured the same way when available. `fullPagePNG` is a composited full-page screenshot (DOM chrome + real WebGL canvases overlaid via html2canvas at scale 0.75) pushed every 3 s; it lets AI tools see sliders, buttons, status bars, and panel layout that the individual canvas snapshots do not capture.

When a `POST` omits `canvasPNG`, `cpPNG`, or `fullPagePNG` (or sends `null`/empty string), the server keeps the previous image payload for that tab while merging the newer fields.

The server adds `id` and numeric `lastSeen` fields. Body size is limited to 5 MiB.

Response:

```json
{ "ok": true, "id": "tab-a", "lastSeen": 1782350000123 }
```

## Command Contract

The twin also exposes a small command channel so an AI process can ask the foreground playground tab to call an allowlisted `window.playgroundAPI` method. This is not arbitrary JavaScript execution: the browser client only runs methods that exist directly on `playgroundAPI` and rejects internal `__*` methods.

Commands are held in a per-tab FIFO queue. The queue is capped at 32 entries; older entries are discarded with `queue_limit_exceeded` when the cap is exceeded. A queued command must be taken within 10 seconds. Dispatch gives it a distinct 30-second execution lease, so a browser that accepted work is not expired against the older queue deadline. Either deadline fails visibly with `command_expired`; no default command waits a minute. Discards are returned in command/pending responses and are also visible through `GET /tab/:id/command/:cmdId`.

Long barrier searches must use `scripts/twin.py drive-barrier`, which sends one bounded `driveBarrierStep` command at a time and checks the energy peak between commands. The CLI intentionally refuses `cmd driveUntilBarrier` because the monolithic browser call hides interruption boundaries.

`POST /tab/:id/command`

Request:

```json
{ "method": "applyParams", "args": [{ "foldProgress": 0.5 }] }
```

Response:

```json
{
  "cmdId": "cmd-mabc123-1",
  "queued": true,
  "status": "pending",
  "queueLength": 1,
  "expiresTs": 1782350010000,
  "discarded": []
}
```

`GET /tab/:id/commands/pending[?wait=<seconds>]`

Drains the current queue in FIFO order. Without `wait`, the response is immediate for backward compatibility with `scripts/twin.py` and older clients. With `wait` (the playground uses `wait=25`), an empty queue holds the HTTP response until a command is posted or the timeout expires; a timeout returns `{"commands":[],"discarded":[]}`. Aborted clients, pruned tabs, and server shutdown remove the waiter and its timer.

The response advertises `X-Twin-Command-Mode: longpoll|interval` and `X-Twin-Wait-Result: command|timeout|immediate`, allowing the browser client to expose whether it fell back to the legacy one-second interval path.

Playwright note: the always-in-flight long poll means `page.goto(..., {waitUntil:"networkidle"})` never becomes idle. Wait for `window.playgroundAPI` with `page.waitForFunction()` instead.

```json
{
  "commands": [
    { "cmdId": "cmd-mabc123-1", "method": "applyParams", "args": [{ "foldProgress": 0.5 }], "createdTs": 1782350000000, "expiresTs": 1782350010000 }
  ],
  "discarded": []
}
```

`POST /tab/:id/command_result`

Used by the playground client after executing each command:

```json
{ "cmdId": "cmd-mabc123-1", "ok": true, "result": { "foldPercent": 0.5 } }
```

Failures are returned loudly:

```json
{ "cmdId": "cmd-mabc123-1", "ok": false, "error": "Twin command rejected: method \"__fwView\" is not an allowed playgroundAPI method" }
```

`GET /tab/:id/command/:cmdId`

Used by AI callers to poll command completion:

```json
{ "cmdId": "cmd-mabc123-1", "status": "done", "result": { "foldPercent": 0.5 } }
```

Status is one of `pending`, `done`, or `error`.

Hidden/background tabs may delay command execution because browsers throttle timers in hidden documents. Treat delayed command results the same way as a stale snapshot: bring the tab foreground or wait for the next heartbeat.

For isolated testing, the playground client accepts a local-only override: `playground.html?twinUrl=http%3A%2F%2F127.0.0.1%3A9999`. The production default remains `http://127.0.0.1:8740`.

## Endpoints

`GET /health`

```json
{ "status": "ok", "tabs": 2, "uptime": 12.34 }
```

`GET /tabs`

Returns registry entries without image payloads:

```json
[
  {
    "id": "tab-a",
    "model": "miura-ori",
    "url": "http://localhost:8732/playground.html",
    "visibility": "visible",
    "frame": 123,
    "ts": 1782350000000,
    "lastSeen": 1782350000123,
    "stale": false
  }
]
```

Tabs become `stale: true` when `lastSeen` is more than 10 seconds old. Tabs older than 5 minutes are pruned from the registry.

`GET /tab/:id`

Returns the full latest snapshot, including `state`, `canvasPNG`, `cpPNG`, `lastSeen`, and `stale`.

`GET /tab/:id/compact`

Returns the small iterative-automation projection: energy/top height, basin and branch, pending/convergence, solver progress, held/released state, compact snap/selection-drive rows, selected nodes, strain, and weld gap. It deliberately omits coordinates, topology, images, history, static descriptors, and per-edge tables. Use `scripts/twin.py state` for a terse human view or `scripts/twin.py compact` for this JSON.

`GET /tab/:id/summary[?verbose=1]` remains the backward-compatible diagnostic projection with bounded history and static ETag descriptors. Use it when trends or per-edge diagnostics are needed, not for every actuation step.

`GET /tab/:id/waitSettle?timeout=30[&view=compact]` waits until the command queue and browser-owned command are complete, a post-dispatch snapshot is observable, and that snapshot has `converged=true` / `pending=false`. The default response is summary-shaped; `view=compact` returns the compact shape. Async workflows normally publish their final snapshot immediately before `command_result`; that ordering is accepted without requiring an extra heartbeat after release.

`GET /tab/:id/canvas.png`

Decodes `canvasPNG` and serves real PNG bytes with `Content-Type: image/png`.

`GET /tab/:id/cp.png`

Decodes `cpPNG` and serves real PNG bytes with `Content-Type: image/png`.

`GET /tab/:id/page.png`

Decodes `fullPagePNG` and serves real PNG bytes with `Content-Type: image/png`. Returns 404 JSON if no full-page snapshot has been received yet.

All endpoints send CORS headers:

```http
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET,POST,OPTIONS
Access-Control-Allow-Headers: content-type
```

Unknown paths return 404 JSON.

## Launchd

Operational plists:

```bash
/path/to/origami-design
/path/to/origami-design
/path/to/origami-design
```

The three idle Node processes use about 130 MiB RSS in total on this Mac and
normally sit at 0% CPU. Install or refresh all three so they start at login and
restart after an abnormal exit:

```bash
install -m 644 webdemo/com.shutoito.origami-serve.plist /path/to/origami-design
install -m 644 webdemo/twin-server/org.example.origami-twin.plist /path/to/origami-design
install -m 644 webdemo/analyze-server/com.shutoito.origami-analyze.plist /path/to/origami-design
tmux kill-session -t origami-dev-servers 2>/dev/null || true
for service in serve twin analyze; do
  launchctl bootout "gui/$(id -u)/com.shutoito.origami-$service" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "/path/to/origami-design"
done
```

Check status:

```bash
for service in serve twin analyze; do
  launchctl print "gui/$(id -u)/com.shutoito.origami-$service"
done
curl -sS http://127.0.0.1:8732/health
curl -sS http://127.0.0.1:8740/health
curl -sS http://127.0.0.1:8741/health
```

Logs:

```bash
/tmp/origami-serve.log
/tmp/origami-twin-server.log
/tmp/origami-analyze.log
```

## Curl Examples

Health:

```bash
curl -sS http://127.0.0.1:8740/health
```

Push a 1 px PNG snapshot:

```bash
curl -sS -X POST http://127.0.0.1:8740/tab/demo-a \
  -H 'Content-Type: application/json' \
  --data '{"state":{"foldProgress":0.5},"canvasPNG":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=","cpPNG":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=","frame":1,"ts":1782350000000,"visibility":"visible","url":"http://localhost:8732/playground.html","model":"demo"}'
```

Read registry and snapshot:

```bash
curl -sS http://127.0.0.1:8740/tabs
curl -sS http://127.0.0.1:8740/tab/demo-a
```

Fetch PNG bytes:

```bash
curl -sS http://127.0.0.1:8740/tab/demo-a/canvas.png --output /tmp/origami-twin-demo-a.png
file /tmp/origami-twin-demo-a.png
```

CORS preflight:

```bash
curl -i -X OPTIONS http://127.0.0.1:8740/tab/demo-a
```

Queue and run a playground command:

```bash
cmd_id=$(curl -sS -X POST http://127.0.0.1:8740/tab/demo-a/command \
  -H 'Content-Type: application/json' \
  --data '{"method":"applyParams","args":[{"foldProgress":0.5}]}' \
  | /usr/bin/python3 -c 'import json,sys; print(json.load(sys.stdin)["cmdId"])')

curl -sS "http://127.0.0.1:8740/tab/demo-a/command/$cmd_id"
```

#codex
