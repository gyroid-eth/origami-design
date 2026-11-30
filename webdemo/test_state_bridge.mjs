import { readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStateBridge } from "./state_bridge.mjs";
import { startStaticServer } from "./serve.mjs";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const stateFile = join(tmpdir(), `origami_playground_state_test_${process.pid}.json`);

const bridge = await startStateBridge({ port: 0, stateFile });
try {
  const sample = {
    modelSource: "json",
    anchors: [{ node: 88, axes: [0, 0, 1] }],
    fixedDofs: [266],
    fixedDofCount: 1,
    pending: false,
  };
  const base = `http://${bridge.host}:${bridge.port}`;
  const post = await fetch(`${base}/state`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sample),
  });
  assert(post.ok, `POST /state failed: ${post.status}`);
  const written = JSON.parse(await readFile(stateFile, "utf8"));
  assert(written.fixedDofCount === 1 && written.fixedDofs[0] === 266, "state file must preserve fixedDofs payload");
  const get = await fetch(`${base}/state`);
  assert(get.ok, `GET /state failed: ${get.status}`);
  const fetched = await get.json();
  assert(fetched.anchors[0].node === 88 && fetched.fixedDofCount === 1, "GET /state must return latest payload");
} finally {
  bridge.server.close();
  await unlink(stateFile).catch(() => {});
}

const staticServer = await startStaticServer({ port: 0 });
try {
  const response = await fetch(`http://${staticServer.host}:${staticServer.port}/playground.html`);
  assert(response.ok, `static playground fetch failed: ${response.status}`);
  assert(response.headers.get("cache-control") === "no-store", "dev server must send Cache-Control: no-store");
  assert(response.headers.get("pragma") === "no-cache", "dev server must send Pragma: no-cache");
} finally {
  staticServer.server.close();
}

console.log(JSON.stringify({ state_bridge: "ok", no_cache_static: "ok" }));
