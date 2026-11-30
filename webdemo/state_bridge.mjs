import { createServer } from "node:http";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_STATE_FILE = process.env.ORIGAMI_PLAYGROUND_STATE_FILE || "/tmp/origami_playground_state.json";
export const DEFAULT_STATE_BRIDGE_PORT = Number(process.env.ORIGAMI_PLAYGROUND_STATE_PORT || 8733);

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    ...CORS_HEADERS,
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(body);
}

function sendJson(res, status, value) {
  send(res, status, JSON.stringify(value, null, 2), { "Content-Type": "application/json; charset=utf-8" });
}

async function readRequestBody(req, limitBytes = 25_000_000) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) throw new Error("request body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function writeStateFile(value, stateFile = DEFAULT_STATE_FILE) {
  await mkdir(dirname(stateFile), { recursive: true });
  const tmp = `${stateFile}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(tmp, stateFile);
}

export function createStateBridgeHandler({ stateFile = DEFAULT_STATE_FILE } = {}) {
  return async function handleStateBridge(req, res) {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (req.method === "OPTIONS") {
      send(res, 204, "");
      return;
    }
    if (url.pathname !== "/state") {
      sendJson(res, 404, { error: "not_found" });
      return;
    }
    try {
      if (req.method === "POST") {
        const text = await readRequestBody(req);
        const payload = text ? JSON.parse(text) : {};
        await writeStateFile(payload, stateFile);
        sendJson(res, 200, { ok: true, stateFile });
        return;
      }
      if (req.method === "GET") {
        try {
          const text = await readFile(stateFile, "utf8");
          send(res, 200, text, { "Content-Type": "application/json; charset=utf-8" });
        } catch (error) {
          if (error?.code === "ENOENT") sendJson(res, 404, { error: "no_state", stateFile });
          else throw error;
        }
        return;
      }
      sendJson(res, 405, { error: "method_not_allowed" });
    } catch (error) {
      sendJson(res, 400, { error: error?.message || String(error) });
    }
  };
}

export function startStateBridge({ port = DEFAULT_STATE_BRIDGE_PORT, host = "127.0.0.1", stateFile = DEFAULT_STATE_FILE } = {}) {
  const server = createServer(createStateBridgeHandler({ stateFile }));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve({ server, port: server.address().port, host, stateFile });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, port, host, stateFile } = await startStateBridge();
  console.log(`origami state bridge listening on http://${host}:${port}/state -> ${stateFile}`);
  server.on("error", (error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
