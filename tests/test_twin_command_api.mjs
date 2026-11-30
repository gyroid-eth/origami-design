import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTwinServer } from "../webdemo/twin-server/twin_server.mjs";

const ONE_PIXEL_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTwinServer(options, fn) {
  const stateDir = await mkdtemp(join(tmpdir(), "origami-twin-api-"));
  const twin = createTwinServer({ stateDir, ...options });
  await twin.loadSnapshots();
  await new Promise((resolve, reject) => {
    twin.server.once("error", reject);
    twin.server.listen(0, "127.0.0.1", () => {
      twin.server.off("error", reject);
      resolve();
    });
  });
  const { port } = twin.server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    await fn({ base, twin, stateDir });
  } finally {
    await new Promise((resolve) => twin.server.close(resolve));
    await rm(stateDir, { recursive: true, force: true });
  }
}

async function jsonRequest(base, path, { method = "GET", body, expectStatus = 200 } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text.trim() ? JSON.parse(text) : null;
  assert.equal(res.status, expectStatus, `${method} ${path} => ${res.status}: ${text}`);
  return data;
}

async function testSnapshotMergeAndCommandResult() {
  await withTwinServer({ commandTtlMs: 5_000, maxQueuedCommands: 32 }, async ({ base }) => {
    await jsonRequest(base, "/tab/demo-a", {
      method: "POST",
      body: {
        state: { foldProgress: 0 },
        canvasPNG: ONE_PIXEL_PNG,
        cpPNG: ONE_PIXEL_PNG,
        frame: 1,
        ts: 1,
        visibility: "visible",
        url: "http://localhost/playground.html",
        model: "demo",
      },
    });
    await jsonRequest(base, "/tab/demo-a", {
      method: "POST",
      body: { state: { foldProgress: 0.5 }, frame: 2, ts: 2 },
    });
    const snapshot = await jsonRequest(base, "/tab/demo-a");
    assert.equal(snapshot.state.foldProgress, 0.5);
    assert.equal(snapshot.canvasPNG, ONE_PIXEL_PNG);
    assert.equal(snapshot.cpPNG, ONE_PIXEL_PNG);

    const queued = await jsonRequest(base, "/tab/demo-a/command", {
      method: "POST",
      body: { method: "applyParams", args: [{ foldProgress: 0.5 }] },
    });
    assert.equal(queued.queued, true);
    assert.equal(queued.status, "pending");
    assert.equal(queued.queueLength, 1);
    assert.deepEqual(queued.discarded, []);

    const pending = await jsonRequest(base, "/tab/demo-a/commands/pending");
    assert.equal(pending.commands.length, 1);
    assert.equal(pending.commands[0].cmdId, queued.cmdId);
    assert.equal(pending.commands[0].method, "applyParams");
    assert.deepEqual(pending.commands[0].args, [{ foldProgress: 0.5 }]);

    const drained = await jsonRequest(base, "/tab/demo-a/commands/pending");
    assert.deepEqual(drained.commands, []);

    const stillPending = await jsonRequest(base, `/tab/demo-a/command/${queued.cmdId}`);
    assert.equal(stillPending.status, "pending");

    await jsonRequest(base, "/tab/demo-a/command_result", {
      method: "POST",
      body: { cmdId: queued.cmdId, ok: true, result: { accepted: true } },
    });
    const done = await jsonRequest(base, `/tab/demo-a/command/${queued.cmdId}`);
    assert.equal(done.status, "done");
    assert.deepEqual(done.result, { accepted: true });
  });
}

async function testInvalidCommandAndQueueLimit() {
  await withTwinServer({ commandTtlMs: 5_000, maxQueuedCommands: 2 }, async ({ base }) => {
    await jsonRequest(base, "/tab/demo-b/command", {
      method: "POST",
      body: { method: "applyParams", args: { foldProgress: 0.5 } },
      expectStatus: 400,
    });

    const first = await jsonRequest(base, "/tab/demo-b/command", {
      method: "POST",
      body: { method: "applyParams", args: [{ foldProgress: 0.1 }] },
    });
    const second = await jsonRequest(base, "/tab/demo-b/command", {
      method: "POST",
      body: { method: "applyParams", args: [{ foldProgress: 0.2 }] },
    });
    const third = await jsonRequest(base, "/tab/demo-b/command", {
      method: "POST",
      body: { method: "applyParams", args: [{ foldProgress: 0.3 }] },
    });
    assert.equal(third.queueLength, 2);
    assert.equal(third.discarded.length, 1);
    assert.equal(third.discarded[0].cmdId, first.cmdId);
    assert.equal(third.discarded[0].reason, "queue_limit_exceeded");

    const firstStatus = await jsonRequest(base, `/tab/demo-b/command/${first.cmdId}`);
    assert.equal(firstStatus.status, "error");
    assert.equal(firstStatus.error, "queue_limit_exceeded");

    const pending = await jsonRequest(base, "/tab/demo-b/commands/pending");
    assert.deepEqual(pending.commands.map((command) => command.cmdId), [second.cmdId, third.cmdId]);
  });
}

async function testCommandTtlDiscardIsVisible() {
  await withTwinServer({ commandTtlMs: 30, maxQueuedCommands: 32 }, async ({ base }) => {
    const queued = await jsonRequest(base, "/tab/demo-c/command", {
      method: "POST",
      body: { method: "applyParams", args: [{ foldProgress: 0.4 }] },
    });
    await sleep(60);
    const pending = await jsonRequest(base, "/tab/demo-c/commands/pending");
    assert.deepEqual(pending.commands, []);
    assert.equal(pending.discarded.length, 1);
    assert.equal(pending.discarded[0].cmdId, queued.cmdId);
    assert.equal(pending.discarded[0].reason, "command_expired");

    const status = await jsonRequest(base, `/tab/demo-c/command/${queued.cmdId}`);
    assert.equal(status.status, "error");
    assert.equal(status.error, "command_expired");
  });
}

async function testDispatchedCommandGetsSeparateExecutionLease() {
  await withTwinServer({ commandTtlMs: 30, commandExecutionTtlMs: 100 }, async ({ base }) => {
    const queued = await jsonRequest(base, "/tab/demo-lease/command", {
      method: "POST",
      body: { method: "driveBarrierStep", args: [[0, 1, 0], { step: -1 }] },
    });
    const pending = await jsonRequest(base, "/tab/demo-lease/commands/pending");
    assert.equal(pending.commands.length, 1);
    await sleep(55);
    const dispatched = await jsonRequest(base, `/tab/demo-lease/command/${queued.cmdId}`);
    assert.equal(dispatched.status, "pending");
    assert.equal(dispatched.phase, "dispatched");
    assert.ok(dispatched.dispatchedTs > 0);
    assert.ok(dispatched.expiresTs >= dispatched.dispatchedTs + 100);
    await sleep(70);
    const expired = await jsonRequest(base, `/tab/demo-lease/command/${queued.cmdId}`);
    assert.equal(expired.status, "error");
    assert.equal(expired.error, "command_expired");
  });
}

// ㉓ (Shuto直接要望): the tab-id chip's click POSTs /tab/:id/ping so an AI reading
// GET /tabs can tell which of several concurrently-open tabs a human is pointing
// at right now (most recent pingedAt wins). Pinging an unknown tab is a client
// bug (stale id / wrong twin URL) and must 404, not silently create an entry.
async function testTabPing() {
  await withTwinServer({}, async ({ base }) => {
    const unknown = await jsonRequest(base, "/tab/never-seen/ping", { method: "POST", expectStatus: 404 });
    assert.equal(unknown.error, "tab_not_found");

    await jsonRequest(base, "/tab/demo-ping", {
      method: "POST",
      body: { state: { foldProgress: 0 }, frame: 1, ts: 1, visibility: "visible", url: "http://localhost/playground.html", model: "demo" },
    });
    let tabs = await jsonRequest(base, "/tabs");
    assert.equal(tabs.find((t) => t.id === "demo-ping").pingedAt, null);

    const ping = await jsonRequest(base, "/tab/demo-ping/ping", { method: "POST" });
    assert.equal(ping.ok, true);
    assert.equal(ping.id, "demo-ping");
    assert.equal(typeof ping.pingedAt, "number");

    tabs = await jsonRequest(base, "/tabs");
    const entry = tabs.find((t) => t.id === "demo-ping");
    assert.equal(entry.pingedAt, ping.pingedAt);

    // a subsequent regular state push must not clobber the ping timestamp
    await jsonRequest(base, "/tab/demo-ping", { method: "POST", body: { state: { foldProgress: 0.3 }, frame: 2, ts: 2 } });
    const snapshot = await jsonRequest(base, "/tab/demo-ping");
    assert.equal(snapshot.pingedAt, ping.pingedAt);
    assert.equal(snapshot.state.foldProgress, 0.3);
  });
}

await testSnapshotMergeAndCommandResult();
await testInvalidCommandAndQueueLimit();
await testCommandTtlDiscardIsVisible();
await testDispatchedCommandGetsSeparateExecutionLease();
await testTabPing();
console.log("test_twin_command_api.mjs: ok");
