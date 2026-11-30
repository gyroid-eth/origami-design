import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTwinServer } from "../webdemo/twin-server/twin_server.mjs";

async function withTwinServer(fn) {
  const stateDir = await mkdtemp(join(tmpdir(), "origami-twin-server-"));
  const twin = createTwinServer({ stateDir });
  await twin.loadSnapshots();
  await new Promise((resolve, reject) => {
    twin.server.once("error", reject);
    twin.server.listen(0, "127.0.0.1", () => {
      twin.server.off("error", reject);
      resolve();
    });
  });
  const base = `http://127.0.0.1:${twin.server.address().port}`;
  try {
    await fn({ base, stateDir });
  } finally {
    await new Promise((resolve) => twin.server.close(resolve));
    await rm(stateDir, { recursive: true, force: true });
  }
}

async function testMissingTabAndConcurrentSnapshotWrites() {
  await withTwinServer(async ({ base, stateDir }) => {
    const missing = await fetch(`${base}/tab/not-registered`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error, "tab_not_found");

    // Browser state/canvas/page pushes can overlap. Holding Date.now() constant
    // makes the former same-millisecond temp-name collision deterministic enough
    // to protect the atomic-write contract.
    const realDateNow = Date.now;
    Date.now = () => 1_773_650_000_000;
    try {
      const responses = await Promise.all(Array.from({ length: 64 }, (_, frame) => (
        fetch(`${base}/tab/concurrent`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ frame, ts: frame, state: { frame } }),
        })
      )));
      const failures = [];
      for (const response of responses) {
        if (!response.ok) failures.push({ status: response.status, body: await response.text() });
      }
      assert.deepEqual(failures, [], `concurrent snapshot POST returned errors: ${JSON.stringify(failures.slice(0, 3))}`);
    } finally {
      Date.now = realDateNow;
    }

    const current = await fetch(`${base}/tab/concurrent`);
    assert.equal(current.status, 200);
    const snapshot = await current.json();
    assert.equal(Number.isInteger(snapshot.frame), true);
    assert.equal(snapshot.state.frame, snapshot.frame);
    assert.equal((await readdir(stateDir)).some((name) => name.endsWith(".tmp")), false);
  });
}

await testMissingTabAndConcurrentSnapshotWrites();
console.log("test_twin_server.mjs: ok");
