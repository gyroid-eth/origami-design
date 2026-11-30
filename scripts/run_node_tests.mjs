#!/usr/bin/env node
/**
 * Explicit Node test runner for CI and local development.
 * Runs each test file in its own Node process so standalone assert scripts and
 * node:test suites both execute cleanly without cross-file global state leaks.
 */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
const suiteFlagIdx = args.indexOf("--suite");
const suite = suiteFlagIdx >= 0 ? args[suiteFlagIdx + 1] : "all";

function listTests(dir, skip = new Set()) {
  return readdirSync(dir)
    .filter((name) => name.startsWith("test_") && name.endsWith(".mjs") && !skip.has(name))
    .sort()
    .map((name) => join(dir, name));
}

// Tests that require a live browser/Playwright or optional external tools are
// run separately and excluded from the pure-Node CI suite.
const TESTS_SKIP = new Set([
  "test_characterization_pixels.mjs",
  "test_twin_parity.mjs",
  "test_twin_command_e2e.mjs",
  "test_ui_recorder_e2e.mjs",
  "test_ui_api_parity.mjs",
]);

const targets = [];
if (suite === "webdemo" || suite === "all") {
  targets.push(...listTests(join(ROOT, "webdemo")));
}
if (suite === "tests" || suite === "all") {
  targets.push(...listTests(join(ROOT, "tests"), TESTS_SKIP));
}

if (!targets.length) {
  console.error(`No tests matched suite=${suite}`);
  process.exit(2);
}

let passed = 0;
const failures = [];

for (const file of targets) {
  const rel = file.slice(ROOT.length + 1);
  const res = spawnSync(process.execPath, [file], {
    cwd: ROOT,
    stdio: "inherit",
    timeout: 120_000,
  });
  if (res.status === 0 && !res.signal) {
    passed += 1;
    console.log(`PASS ${rel}`);
  } else {
    const why = res.signal ? `signal ${res.signal}` : `exit ${res.status}`;
    failures.push({ rel, why });
    console.error(`FAIL ${rel} (${why})`);
  }
}

console.log(`\nSummary (${suite}): ${passed}/${targets.length} passed, ${failures.length} failed.`);
if (failures.length) {
  for (const f of failures) console.error(`  - ${f.rel}: ${f.why}`);
  process.exit(1);
}
