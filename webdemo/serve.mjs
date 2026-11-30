import { createServer } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { stat, writeFile, readFile, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { extname, join, normalize, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startStateBridge } from "./state_bridge.mjs";

const WEBDEMO_ROOT = fileURLToPath(new URL("./", import.meta.url));
// scripts/ (the python converters) live one level up from webdemo/ in the dev
// repo, but the OSS mirror serves webdemo content from its repo root with
// scripts/ as a sibling subdir — so prefer a scripts/ next to this file.
const REPO_ROOT = existsSync(join(WEBDEMO_ROOT, "scripts"))
  ? WEBDEMO_ROOT
  : resolve(WEBDEMO_ROOT, "..");
const DEFAULT_STATIC_PORT = Number(process.env.ORIGAMI_PLAYGROUND_PORT || 8732);
export const PLAYGROUND_SERVER_BUILD = "playground-static-v1";
export const PLAYGROUND_FEATURES = ["noStoreStatic", "convert", "stateBridge"];

// Shuto要望 (2026-07-09): in-browser FOLD/SVG/DXF/image import. The converters are validated Python
// (numpy) — fold_to_playground.py / svg_to_playground.py — so rather than re-port them to JS
// (divergence risk, esp. SVG's X-crossing/face-covering logic), the local dev server shells
// out to them behind POST /convert and returns the origami_design_playground_v1 JSON. This
// only works where python+numpy exist (the local dev host); the OSS static demo keeps
// shipping prebuilt gallery JSON. Interpreter overridable via ORIGAMI_CONVERT_PYTHON.
const CONVERT_PYTHON = process.env.ORIGAMI_CONVERT_PYTHON || "python3";
const CONVERT_MAX_BYTES = 20 * 1024 * 1024;
const CONVERTERS = new Map([
  ["fold", "scripts/fold_to_playground.py"],
  ["svg", "scripts/svg_to_playground.py"],
  ["dxf", "scripts/dxf_to_playground.py"],
  ["img", "scripts/img_to_playground.py"],
]);

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function runConverter(scriptRel, inPath, outPath, extraArgs = []) {
  return new Promise((resolve) => {
    const child = spawn(CONVERT_PYTHON, [scriptRel, inPath, outPath, ...extraArgs], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", (err) => resolve({ code: -1, stdout, stderr: String(err?.message || err) }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

// POST /convert?kind=fold|svg|dxf|img (raw file bytes in the body) -> playground_v1 JSON.
async function handleConvert(req, res, url) {
  const kind = String(url.searchParams.get("kind") || "").toLowerCase();
  const scriptRel = CONVERTERS.get(kind);
  if (!scriptRel) {
    res.writeHead(400, noCacheHeaders("application/json; charset=utf-8"));
    res.end(JSON.stringify({ error: `unknown convert kind "${kind}" (expected fold|svg|dxf|img)` }));
    return;
  }
  let body;
  try {
    body = await readRequestBody(req, CONVERT_MAX_BYTES);
  } catch (err) {
    res.writeHead(413, noCacheHeaders("application/json; charset=utf-8"));
    res.end(JSON.stringify({ error: String(err?.message || err) }));
    return;
  }
  if (!body.length) {
    res.writeHead(400, noCacheHeaders("application/json; charset=utf-8"));
    res.end(JSON.stringify({ error: "empty request body" }));
    return;
  }
  const token = randomUUID();
  const inPath = join(tmpdir(), `origami_convert_${token}.${kind}`);
  const outPath = join(tmpdir(), `origami_convert_${token}.json`);
  // Carry the original filename stem through as the payload name (both converters accept
  // --name); otherwise the model badge shows the random temp filename.
  const rawName = String(url.searchParams.get("name") || "").replace(/\.[^.]+$/, "").trim();
  const safeName = rawName.replace(/[^A-Za-z0-9._ -]/g, "").slice(0, 64);
  const extraArgs = safeName ? ["--name", safeName] : [];
  if (kind === "svg" && url.searchParams.has("vertTol")) {
    const vertTol = Number(url.searchParams.get("vertTol"));
    if (!Number.isFinite(vertTol) || vertTol <= 0) {
      res.writeHead(400, noCacheHeaders("application/json; charset=utf-8"));
      res.end(JSON.stringify({ error: "vertTol must be a finite positive number" }));
      return;
    }
    extraArgs.push("--vert-tol", String(vertTol));
  }
  try {
    await writeFile(inPath, body);
    const result = await runConverter(scriptRel, inPath, outPath, extraArgs);
    if (result.code !== 0) {
      res.writeHead(400, noCacheHeaders("application/json; charset=utf-8"));
      res.end(JSON.stringify({
        error: `converter failed (exit ${result.code})`,
        detail: (result.stderr || result.stdout || "").slice(-2000),
      }));
      return;
    }
    const payloadText = await readFile(outPath, "utf-8");
    res.writeHead(200, noCacheHeaders("application/json; charset=utf-8"));
    res.end(payloadText);
  } catch (err) {
    res.writeHead(500, noCacheHeaders("application/json; charset=utf-8"));
    res.end(JSON.stringify({ error: String(err?.message || err) }));
  } finally {
    unlink(inPath).catch(() => {});
    unlink(outPath).catch(() => {});
  }
}

const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".wasm", "application/wasm"],
  [".csv", "text/csv; charset=utf-8"],
]);

function noCacheHeaders(contentType = "application/octet-stream") {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
    "Expires": "0",
  };
}

function resolvePath(root, pathname) {
  const decoded = decodeURIComponent(pathname === "/" ? "/playground.html" : pathname);
  const safeRel = normalize(decoded).replace(/^(\.\.(?:\/|\\|$))+/, "").replace(/^[/\\]+/, "");
  const target = resolve(root, safeRel);
  const rel = relative(root, target);
  if (rel.startsWith("..") || rel === ".." || rel.includes(`..${sep}`)) return null;
  return target;
}

export function createStaticHandler({ root = WEBDEMO_ROOT } = {}) {
  return async function handleStatic(req, res) {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, noCacheHeaders("application/json; charset=utf-8"));
      res.end(`${JSON.stringify({
        status: "ok",
        build: PLAYGROUND_SERVER_BUILD,
        features: PLAYGROUND_FEATURES,
        port: DEFAULT_STATIC_PORT,
        uptime: process.uptime(),
      }, null, 2)}\n`);
      return;
    }
    if (req.method === "POST" && url.pathname === "/convert") {
      return handleConvert(req, res, url);
    }
    const target = resolvePath(root, url.pathname);
    if (!target) {
      res.writeHead(403, noCacheHeaders("text/plain; charset=utf-8"));
      res.end("forbidden\n");
      return;
    }
    try {
      const info = await stat(target);
      const filePath = info.isDirectory() ? join(target, "playground.html") : target;
      await stat(filePath);
      const contentType = MIME_TYPES.get(extname(filePath)) || "application/octet-stream";
      res.writeHead(200, noCacheHeaders(contentType));
      const stream = createReadStream(filePath);
      stream.on("error", () => {
        if (!res.headersSent) res.writeHead(500, noCacheHeaders("text/plain; charset=utf-8"));
        res.end("read error\n");
      });
      stream.pipe(res);
    } catch {
      res.writeHead(404, noCacheHeaders("text/plain; charset=utf-8"));
      res.end("not found\n");
    }
  };
}

export function startStaticServer({ port = DEFAULT_STATIC_PORT, host = process.env.ORIGAMI_PLAYGROUND_HOST || "127.0.0.1", root = WEBDEMO_ROOT } = {}) {
  const server = createServer(createStaticHandler({ root }));
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve({ server, port: server.address().port, host, root });
    });
  });
}

export async function startDevServers(options = {}) {
  const staticServer = await startStaticServer(options.static || {});
  const bridgeServer = await startStateBridge(options.bridge || {});
  return { static: staticServer, bridge: bridgeServer };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const servers = await startDevServers();
  console.log(`origami playground no-cache server: http://${servers.static.host}:${servers.static.port}/playground.html?stateBridge=1`);
  console.log(`origami state bridge: http://${servers.bridge.host}:${servers.bridge.port}/state -> ${servers.bridge.stateFile}`);
}
