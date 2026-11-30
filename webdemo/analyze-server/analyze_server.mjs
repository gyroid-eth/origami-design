import { createServer } from "node:http";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

export const ANALYZE_PORT = 8741;
export const ANALYZE_HOST = "127.0.0.1";
export const ANALYZE_STATE_DIR = "/tmp/origami-analyze";
export const MAX_BODY_BYTES = 40 * 1024 * 1024;
export const ANALYZE_UV_WITH_PACKAGES = ["numpy", "scipy", "matplotlib"];
export const ANALYZE_SERVER_BUILD = "analyze-chain-ci-v4";
export const ANALYZE_FEATURES = [
  "acceptedAnalyzeOptions",
  "inlineStateIndexMapping",
  "persistentJobs",
  "saddleMethod",
  "minmodeAlphas",
  "minmodeMaxiter",
  "arclengthInitialLoad",
  "arclengthMaxIcr",
  "chainImages",
  "chainIterations",
  "chainClimbing",
  "gaugeMode",
  "contact",
  "contactD0",
  "contactD0Scale",
  "contactKc",
  "contactKcScale",
  "contactRefineMidpoints",
];

const PROJECT_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
let analyzeRunnerSelfCheckPromise = null;
const JOB_CHILD = Symbol("analyzeJobChild");
const JOB_CHILD_KILL_GROUP = Symbol("analyzeJobChildKillGroup");

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

function responseHeaders(extra = {}) {
  return {
    ...CORS_HEADERS,
    "Cache-Control": "no-store",
    ...extra,
  };
}

function send(res, status, body = "", headers = {}) {
  res.writeHead(status, responseHeaders(headers));
  res.end(body);
}

function sendJson(res, status, value) {
  send(res, status, `${JSON.stringify(value, null, 2)}\n`, {
    "Content-Type": "application/json; charset=utf-8",
  });
}

function httpError(status, error, detail) {
  const err = new Error(detail || error);
  err.status = status;
  err.error = error;
  return err;
}

async function readRequestBody(req, limitBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) {
      throw httpError(413, "body_too_large", `request body exceeds ${limitBytes} bytes`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJsonBody(text) {
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw httpError(400, "invalid_json", "request body must be a JSON object");
    }
    return value;
  } catch (error) {
    if (error?.status) throw error;
    throw httpError(400, "invalid_json", error?.message || "invalid JSON");
  }
}

function splitPath(pathname) {
  return pathname.split("/").filter(Boolean);
}

function requirePlaygroundModel(payload) {
  const model = payload?.model || payload?.document || payload?.payload;
  if (!model || model.schema !== "origami_design_playground_v1" || !model.model) {
    throw httpError(400, "invalid_model", "request requires model: origami_design_playground_v1 payload");
  }
  return model;
}

function statePayload(value, name) {
  const state = value?.positions ? value : { positions: value };
  if (!Array.isArray(state.positions) && !ArrayBuffer.isView(state.positions)) {
    throw httpError(400, `invalid_${name}`, `${name} requires positions`);
  }
  return { positions: state.positions };
}

function pythonRunner(env = process.env) {
  if (env.ANALYZE_PYTHON) {
    return { command: env.ANALYZE_PYTHON, prefix: [], source: "ANALYZE_PYTHON" };
  }
  const withArgs = ANALYZE_UV_WITH_PACKAGES.flatMap((name) => ["--with", name]);
  return { command: env.ANALYZE_RUNNER || "uv", prefix: ["run", ...withArgs, "python"], source: "default-uv-with" };
}

function runnerCommandLine(runner, args = []) {
  return [runner.command, ...runner.prefix, "scripts/analyze_ab.py", ...args];
}

function runnerSelfCheckCommandLine(runner) {
  return [runner.command, ...runner.prefix, "-c", "import numpy, scipy, matplotlib"];
}

function runnerHealth(runner) {
  return {
    command: runner.command,
    prefix: [...runner.prefix],
    source: runner.source,
    commandLine: runnerCommandLine(runner),
    selfCheckCommandLine: runnerSelfCheckCommandLine(runner),
  };
}

function spawnRunner(command, args, { projectRoot = PROJECT_ROOT, onChild = null, detached = false } = {}) {
  const commandLine = [command, ...args];
  const env = {
    ...process.env,
    UV_CACHE_DIR: process.env.UV_CACHE_DIR || "/private/tmp/origami_uv_cache",
  };
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached,
    });
    if (typeof onChild === "function") onChild(child, { killGroup: detached && process.platform !== "win32" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", (error) => {
      rejectRun(new Error(`failed to spawn analyze runner (${commandLine.join(" ")}): ${error?.message || error}`));
    });
    child.on("close", (code, signal) => {
      if (code === 0) resolveRun({ stdout, stderr, commandLine });
      else {
        const exit = signal ? `signal ${signal}` : `code ${code}`;
        const error = new Error(`analyze runner exited ${exit} (${commandLine.join(" ")}): ${stderr || stdout}`);
        error.code = code;
        error.signal = signal;
        error.stdout = stdout;
        error.stderr = stderr;
        error.commandLine = commandLine;
        rejectRun(error);
      }
    });
  });
}

export async function selfCheckAnalyzeRunner({ projectRoot = PROJECT_ROOT } = {}) {
  const runner = pythonRunner();
  const checkArgs = [...runner.prefix, "-c", "import numpy, scipy, matplotlib"];
  return spawnRunner(runner.command, checkArgs, { projectRoot });
}

function ensureAnalyzeRunnerSelfChecked(options = {}) {
  if (!analyzeRunnerSelfCheckPromise) {
    analyzeRunnerSelfCheckPromise = selfCheckAnalyzeRunner(options).catch((error) => {
      analyzeRunnerSelfCheckPromise = null;
      throw error;
    });
  }
  return analyzeRunnerSelfCheckPromise;
}

async function runAnalyzeCli(args, { projectRoot = PROJECT_ROOT, onChild = null, detached = false, shouldCancel = null } = {}) {
  const runner = pythonRunner();
  const fullArgs = [...runner.prefix, "scripts/analyze_ab.py", ...args];
  await ensureAnalyzeRunnerSelfChecked({ projectRoot });
  if (typeof shouldCancel === "function" && shouldCancel()) {
    const error = new Error("analysis cancelled before runner started");
    error.cancelled = true;
    throw error;
  }
  return spawnRunner(runner.command, fullArgs, { projectRoot, onChild, detached });
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function writeInputFiles(dir, payload, { needB = false } = {}) {
  await mkdir(dir, { recursive: true });
  const model = requirePlaygroundModel(payload);
  const modelPath = join(dir, "model.json");
  await writeFile(modelPath, `${JSON.stringify(model, null, 2)}\n`, "utf8");

  let stateAPath = null;
  let stateBPath = null;
  if (payload.stateA != null) {
    stateAPath = join(dir, "state_a.json");
    await writeFile(stateAPath, `${JSON.stringify(statePayload(payload.stateA, "stateA"), null, 2)}\n`, "utf8");
  }
  if (payload.stateB != null) {
    stateBPath = join(dir, "state_b.json");
    await writeFile(stateBPath, `${JSON.stringify(statePayload(payload.stateB, "stateB"), null, 2)}\n`, "utf8");
  } else if (needB) {
    throw httpError(400, "missing_state_b", "analyze requires stateB.positions");
  }
  return { modelPath, stateAPath, stateBPath };
}

async function collectInlineStates(summary, outDir) {
  // The state files are authoritative. Minmode has IRC rows but intentionally no
  // sweep rows, and limiting this list by sweep.rows silently erased every dumped
  // minmode state from /result. Prefer the rehydrated job's local out directory;
  // summary artifact paths may still point at the producer's old /tmp location.
  const statesDir = join(outDir, "states");
  let files;
  try {
    files = (await readdir(statesDir))
      .map((name) => {
        const match = /^state_(\d+)\.json$/.exec(name);
        return match ? { name, stateIndex: Number(match[1]) } : null;
      })
      .filter(Boolean)
      .sort((left, right) => left.stateIndex - right.stateIndex);
  } catch {
    return [];
  }
  const ircRows = Array.isArray(summary?.irc?.path_rows) ? summary.irc.path_rows : [];
  const sweepRows = Array.isArray(summary?.sweep?.rows) ? summary.sweep.rows : [];
  const rows = ircRows.length ? ircRows : sweepRows;
  const rowsByStateIndex = new Map();
  rows.forEach((row, rowIndex) => {
    const rawStateIndex = ircRows.length
      ? row?.state_index
      : (row?.state_index ?? row?.index ?? rowIndex);
    const stateIndex = Number(rawStateIndex);
    if (Number.isInteger(stateIndex) && !rowsByStateIndex.has(stateIndex)) {
      rowsByStateIndex.set(stateIndex, row);
    }
  });
  const states = [];
  for (const file of files) {
    const state = await readJson(join(statesDir, file.name));
    const row = rowsByStateIndex.get(file.stateIndex) || null;
    states.push({
      index: file.stateIndex,
      h: row?.reaction_h ?? row?.h ?? null,
      E_rel: row?.E_rel ?? null,
      positions: state.positions,
    });
  }
  return states;
}

function firstPayloadValue(payload, names) {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(payload, name) && payload[name] !== undefined && payload[name] !== null && payload[name] !== "") {
      return payload[name];
    }
  }
  return undefined;
}

function appendChoiceArg(args, payload, names, flag, choices) {
  const raw = firstPayloadValue(payload, names);
  if (raw === undefined) return;
  const value = String(raw).trim();
  if (!choices.includes(value)) {
    throw httpError(400, "invalid_analyze_option", `${flag} must be one of ${choices.join(", ")}`);
  }
  args.push(flag, value);
}

function appendIntArg(args, payload, names, flag, { min = 1 } = {}) {
  const raw = firstPayloadValue(payload, names);
  if (raw === undefined) return;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw httpError(400, "invalid_analyze_option", `${flag} must be an integer >= ${min}`);
  }
  args.push(flag, String(value));
}

function appendFloatArg(args, payload, names, flag, { min = null } = {}) {
  const raw = firstPayloadValue(payload, names);
  if (raw === undefined) return;
  const value = Number(raw);
  if (!Number.isFinite(value) || (min !== null && value < min)) {
    const bound = min === null ? "finite" : `finite and >= ${min}`;
    throw httpError(400, "invalid_analyze_option", `${flag} must be ${bound}`);
  }
  args.push(flag, String(value));
}

function parseBooleanOption(raw, flag) {
  if (typeof raw === "boolean") return raw;
  const value = String(raw).trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(value)) return true;
  if (["false", "0", "no", "off"].includes(value)) return false;
  throw httpError(400, "invalid_analyze_option", `${flag} must be boolean`);
}

function appendBooleanArg(args, payload, names, flag, negativeFlag) {
  const raw = firstPayloadValue(payload, names);
  if (raw === undefined) return;
  args.push(parseBooleanOption(raw, flag) ? flag : negativeFlag);
}

function appendMinmodeAlphas(args, payload) {
  const raw = firstPayloadValue(payload, ["minmodeAlphas", "minmode_alphas", "minmode-alphas"]);
  if (raw === undefined) return;
  const values = Array.isArray(raw)
    ? raw.map((value) => Number(value))
    : String(raw).split(",").map((part) => Number(part.trim())).filter((value) => !Number.isNaN(value));
  if (!values.length || values.some((value) => !Number.isFinite(value) || value <= 0 || value >= 1)) {
    throw httpError(400, "invalid_analyze_option", "--minmode-alphas values must be finite and inside (0, 1)");
  }
  args.push("--minmode-alphas", values.map((value) => `${value}`).join(","));
}

function appendAnalyzeCliOptions(args, payload) {
  appendChoiceArg(args, payload, ["saddleMethod", "saddle_method", "saddle-method"], "--saddle-method", ["auto", "sweep", "minmode", "arclength", "chain"]);
  appendMinmodeAlphas(args, payload);
  appendIntArg(args, payload, ["minmodeMaxiter", "minmode_maxiter", "minmode-maxiter"], "--minmode-maxiter", { min: 1 });
  appendFloatArg(args, payload, ["arclengthInitialLoad", "arclength_initial_load", "arclength-initial-load"], "--arclength-initial-load", { min: 0 });
  appendIntArg(args, payload, ["arclengthMaxIcr", "arclength_max_icr", "arclength-max-icr"], "--arclength-max-icr", { min: 1 });
  appendIntArg(args, payload, ["chainImages", "chain_images", "chain-images"], "--chain-images", { min: 5 });
  appendIntArg(args, payload, ["chainIterations", "chain_iterations", "chain-iterations"], "--chain-iterations", { min: 1 });
  appendBooleanArg(args, payload, ["chainClimbing", "chain_climbing", "chain-climbing"], "--chain-climbing", "--no-chain-climbing");
  appendChoiceArg(args, payload, ["gaugeMode", "gauge_mode", "gauge-mode"], "--gauge-mode", ["auto", "projection", "anchors", "pin_321", "pin_4corner"]);
  appendChoiceArg(args, payload, ["contact", "contactMode", "contact_mode", "contact-mode"], "--contact", ["off", "penalty"]);
  appendFloatArg(args, payload, ["contactD0", "contact_d0", "contact-d0"], "--contact-d0", { min: 0 });
  appendFloatArg(args, payload, ["contactD0Scale", "contact_d0_scale", "contact-d0-scale"], "--contact-d0-scale", { min: 0 });
  appendFloatArg(args, payload, ["contactKc", "contact_kc", "contact-kc"], "--contact-kc", { min: 0 });
  appendFloatArg(args, payload, ["contactKcScale", "contact_kc_scale", "contact-kc-scale"], "--contact-kc-scale", { min: 0 });
  appendIntArg(args, payload, ["contactRefineMidpoints", "contact_refine_midpoints", "contact-refine-midpoints"], "--contact-refine-midpoints", { min: 0 });
}

function acceptedAnalyzeOptions(payload) {
  // Reuse the CLI append validators before queueing, then echo the canonical values
  // the server understood. A stale server lacks this field, which lets clients detect
  // silent option drops before trusting a long-running analysis.
  appendAnalyzeCliOptions([], payload);
  const specs = [
    ["saddleMethod", ["saddleMethod", "saddle_method", "saddle-method"], "string"],
    ["minmodeAlphas", ["minmodeAlphas", "minmode_alphas", "minmode-alphas"], "alphas"],
    ["minmodeMaxiter", ["minmodeMaxiter", "minmode_maxiter", "minmode-maxiter"], "number"],
    ["arclengthInitialLoad", ["arclengthInitialLoad", "arclength_initial_load", "arclength-initial-load"], "number"],
    ["arclengthMaxIcr", ["arclengthMaxIcr", "arclength_max_icr", "arclength-max-icr"], "number"],
    ["chainImages", ["chainImages", "chain_images", "chain-images"], "number"],
    ["chainIterations", ["chainIterations", "chain_iterations", "chain-iterations"], "number"],
    ["chainClimbing", ["chainClimbing", "chain_climbing", "chain-climbing"], "boolean"],
    ["gaugeMode", ["gaugeMode", "gauge_mode", "gauge-mode"], "string"],
    ["contact", ["contact", "contactMode", "contact_mode", "contact-mode"], "string"],
    ["contactD0", ["contactD0", "contact_d0", "contact-d0"], "number"],
    ["contactD0Scale", ["contactD0Scale", "contact_d0_scale", "contact-d0-scale"], "number"],
    ["contactKc", ["contactKc", "contact_kc", "contact-kc"], "number"],
    ["contactKcScale", ["contactKcScale", "contact_kc_scale", "contact-kc-scale"], "number"],
    ["contactRefineMidpoints", ["contactRefineMidpoints", "contact_refine_midpoints", "contact-refine-midpoints"], "number"],
  ];
  const accepted = {};
  for (const [canonical, names, kind] of specs) {
    const raw = firstPayloadValue(payload, names);
    if (raw === undefined) continue;
    if (kind === "number") accepted[canonical] = Number(raw);
    else if (kind === "boolean") accepted[canonical] = parseBooleanOption(raw, `--${canonical}`);
    else if (kind === "alphas") {
      accepted[canonical] = Array.isArray(raw)
        ? raw.map(Number)
        : String(raw).split(",").map((part) => Number(part.trim()));
    } else accepted[canonical] = String(raw).trim();
  }
  return accepted;
}

async function runCertify(payload, dir, options = {}) {
  const { modelPath } = await writeInputFiles(dir, payload);
  const statePath = join(dir, "state.json");
  await writeFile(statePath, `${JSON.stringify(statePayload(payload.state, "state"), null, 2)}\n`, "utf8");
  const outDir = join(dir, "out");
  const args = [
    "--model", modelPath,
    "--certify-state", statePath,
    "--out", outDir,
  ];
  if (payload.reaction || options.reaction) args.push("--reaction", String(payload.reaction || options.reaction));
  await runAnalyzeCli(args, options);
  return readJson(join(outDir, "certify.json"));
}

async function runAnalyze(payload, dir, options = {}) {
  const { modelPath, stateAPath, stateBPath } = await writeInputFiles(dir, payload, { needB: true });
  const outDir = join(dir, "out");
  const args = [
    "--model", modelPath,
    "--state-b", stateBPath,
    "--steps", String(Math.max(2, Number(payload.steps || 21))),
    "--refine", String(Math.max(1, Number(payload.refine || 25))),
    "--dump-states",
    "--out", outDir,
  ];
  if (stateAPath) args.push("--state-a", stateAPath);
  if (payload.reaction || options.reaction) args.push("--reaction", String(payload.reaction || options.reaction));
  appendAnalyzeCliOptions(args, payload);
  await runAnalyzeCli(args, options);
  const summary = await readJson(join(outDir, "summary.json"));
  return {
    summary,
    states: await collectInlineStates(summary, outDir),
    artifacts: {
      out_dir: outDir,
      summary_json: join(outDir, "summary.json"),
      curve_png: join(outDir, "energy_force_curve.png"),
      states_dir: join(outDir, "states"),
    },
  };
}

export function createAnalyzeServer({
  stateDir = ANALYZE_STATE_DIR,
  projectRoot = PROJECT_ROOT,
} = {}) {
  const jobs = new Map();

  async function persistJobMetadata(record) {
    const dir = join(stateDir, "jobs", record.jobId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "job.json"), `${JSON.stringify({
      jobId: record.jobId,
      status: record.status,
      resultUrl: record.resultUrl,
      createdTs: record.createdTs,
      updatedTs: record.updatedTs,
      error: record.error,
      acceptedOptions: record.acceptedOptions,
    }, null, 2)}\n`, "utf8");
  }

  async function loadJobs() {
    const jobsDir = join(stateDir, "jobs");
    await mkdir(jobsDir, { recursive: true });
    const entries = await readdir(jobsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const jobId = entry.name;
      const dir = join(jobsDir, jobId);
      const outDir = join(dir, "out");
      let metadata = {};
      try {
        metadata = await readJson(join(dir, "job.json"));
      } catch {
        // Jobs created before metadata persistence are still recoverable from summary.json.
      }
      const now = Date.now();
      const record = {
        jobId,
        status: "error",
        resultUrl: `/result/${encodeURIComponent(jobId)}`,
        createdTs: Number(metadata.createdTs || now),
        updatedTs: Number(metadata.updatedTs || now),
        outDir,
        cancelRequested: false,
        cancelledTs: null,
        result: null,
        error: null,
        acceptedOptions: metadata.acceptedOptions || {},
      };
      try {
        const summary = await readJson(join(outDir, "summary.json"));
        record.status = "done";
        record.result = {
          summary,
          states: await collectInlineStates(summary, outDir),
          artifacts: {
            out_dir: outDir,
            summary_json: join(outDir, "summary.json"),
            curve_png: join(outDir, "energy_force_curve.png"),
            states_dir: join(outDir, "states"),
          },
        };
        record.error = null;
      } catch {
        let progress = null;
        try {
          progress = await readJson(join(outDir, "progress.json"));
        } catch {
          // A job can restart before the analyzer creates progress.json.
        }
        if (metadata.status === "error" || progress?.phase === "error") {
          record.error = metadata.error || "analysis failed before server restart";
          if (!metadata.error && progress?.message) record.error = String(progress.message);
        } else if (metadata.status === "cancelled") {
          record.status = "cancelled";
          record.cancelledTs = Number(metadata.updatedTs || now);
        } else {
          record.error = "server restarted";
          record.updatedTs = now;
        }
      }
      jobs.set(jobId, record);
      await persistJobMetadata(record);
    }
    return jobs.size;
  }

  async function readJobProgress(record) {
    if (record?.status !== "running" || !record?.outDir) return null;
    try {
      const progress = await readJson(join(record.outDir, "progress.json"));
      if (progress && typeof progress === "object" && !Array.isArray(progress)) return progress;
    } catch {
      // The producer may not have emitted progress.json yet, or may be mid-write.
    }
    return null;
  }

  async function jobView(record) {
    const view = {
      jobId: record.jobId,
      status: record.status,
      resultUrl: record.resultUrl,
      createdTs: record.createdTs,
      updatedTs: record.updatedTs,
      result: record.result,
      error: record.error,
      acceptedOptions: record.acceptedOptions,
    };
    if (record.cancelledTs) view.cancelledTs = record.cancelledTs;
    const progress = await readJobProgress(record);
    if (progress) view.progress = progress;
    return view;
  }

  function childStillRunning(child) {
    return Boolean(child && child.exitCode == null && child.signalCode == null);
  }

  function killChild(child, signal, killGroup) {
    if (!childStillRunning(child)) return false;
    try {
      if (killGroup && child.pid) process.kill(-child.pid, signal);
      else child.kill(signal);
      return true;
    } catch (error) {
      if (error?.code !== "ESRCH") console.warn(`failed to ${signal} analyze runner:`, error);
      return false;
    }
  }

  function terminateJob(record) {
    const child = record[JOB_CHILD];
    const killGroup = Boolean(record[JOB_CHILD_KILL_GROUP]);
    const sent = killChild(child, "SIGTERM", killGroup);
    if (sent) {
      const timer = setTimeout(() => killChild(child, "SIGKILL", killGroup), 2000);
      timer.unref?.();
    }
    return sent;
  }

  function startJob(payload, acceptedOptions) {
    const jobId = `job-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    const dir = join(stateDir, "jobs", jobId);
    const outDir = join(dir, "out");
    const record = {
      jobId,
      status: "running",
      resultUrl: `/result/${encodeURIComponent(jobId)}`,
      createdTs: Date.now(),
      updatedTs: Date.now(),
      outDir,
      cancelRequested: false,
      cancelledTs: null,
      result: null,
      error: null,
      acceptedOptions,
    };
    jobs.set(jobId, record);
    (async () => {
      await persistJobMetadata(record);
      return runAnalyze(payload, dir, {
        projectRoot,
        detached: process.platform !== "win32",
        shouldCancel: () => record.status === "cancelled" || record.cancelRequested,
        onChild: (child, childInfo = {}) => {
          record[JOB_CHILD] = child;
          record[JOB_CHILD_KILL_GROUP] = Boolean(childInfo.killGroup);
          if (record.status === "cancelled" || record.cancelRequested) terminateJob(record);
        },
      });
    })()
      .then((result) => {
        if (record.status === "cancelled") return;
        record.status = "done";
        record.result = result;
        record.updatedTs = Date.now();
      })
      .catch((error) => {
        if (record.status === "cancelled" || error?.cancelled) {
          record.status = "cancelled";
          record.cancelledTs = record.cancelledTs || Date.now();
          record.updatedTs = Date.now();
          return;
        }
        record.status = "error";
        record.error = error?.stack || error?.message || String(error);
        record.updatedTs = Date.now();
      })
      .finally(() => {
        record[JOB_CHILD] = null;
        record[JOB_CHILD_KILL_GROUP] = false;
        persistJobMetadata(record).catch((error) => console.warn(`failed to persist analyze job ${jobId}:`, error));
      });
    return record;
  }

  async function handle(req, res) {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const parts = splitPath(url.pathname);

    try {
      if (req.method === "OPTIONS") {
        send(res, 204);
        return;
      }

      if (req.method === "GET" && parts.length === 1 && parts[0] === "health") {
        const runner = pythonRunner();
        sendJson(res, 200, {
          status: "ok",
          jobs: jobs.size,
          runner: runner.command,
          runnerInfo: runnerHealth(runner),
          build: ANALYZE_SERVER_BUILD,
          features: ANALYZE_FEATURES,
          port: ANALYZE_PORT,
          uptime: process.uptime(),
        });
        return;
      }

      if (req.method === "POST" && parts.length === 1 && parts[0] === "certify") {
        const payload = parseJsonBody(await readRequestBody(req));
        const dir = join(stateDir, "certify", `cert-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`);
        const result = await runCertify(payload, dir, { projectRoot });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "POST" && parts.length === 1 && parts[0] === "analyze") {
        const payload = parseJsonBody(await readRequestBody(req));
        requirePlaygroundModel(payload);
        if (payload.stateB == null) throw httpError(400, "missing_state_b", "analyze requires stateB.positions");
        const acceptedOptions = acceptedAnalyzeOptions(payload);
        const record = startJob(payload, acceptedOptions);
        sendJson(res, 202, await jobView(record));
        return;
      }

      if (req.method === "GET" && parts.length === 2 && parts[0] === "result") {
        const jobId = decodeURIComponent(parts[1]);
        const record = jobs.get(jobId);
        if (!record) {
          sendJson(res, 404, { error: "job_not_found", jobId });
          return;
        }
        sendJson(res, 200, await jobView(record));
        return;
      }

      if (req.method === "POST" && parts.length === 2 && parts[0] === "cancel") {
        const jobId = decodeURIComponent(parts[1]);
        const record = jobs.get(jobId);
        if (!record) {
          sendJson(res, 404, { error: "job_not_found", jobId });
          return;
        }
        if (record.status === "running") {
          record.cancelRequested = true;
          record.status = "cancelled";
          record.cancelledTs = Date.now();
          record.updatedTs = record.cancelledTs;
          terminateJob(record);
          await persistJobMetadata(record);
        }
        sendJson(res, 200, await jobView(record));
        return;
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (error) {
      sendJson(res, error?.status || 500, {
        error: error?.error || "internal_error",
        detail: error?.message || String(error),
      });
    }
  }

  const server = createServer(handle);
  return { server, handle, loadJobs, jobs };
}

export async function startAnalyzeServer({ host = ANALYZE_HOST, port = ANALYZE_PORT, stateDir = ANALYZE_STATE_DIR } = {}) {
  await ensureAnalyzeRunnerSelfChecked({ projectRoot: PROJECT_ROOT });
  const analyzer = createAnalyzeServer({ stateDir });
  await analyzer.loadJobs();
  const { server } = analyzer;
  return new Promise((resolveStart, rejectStart) => {
    server.once("error", rejectStart);
    server.listen(port, host, () => {
      server.off("error", rejectStart);
      resolveStart({ ...analyzer, host, port: server.address().port, stateDir });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { host, port, stateDir } = await startAnalyzeServer();
  console.log(`origami analyze server listening on http://${host}:${port} -> ${stateDir}`);
}
