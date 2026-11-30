import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSession, listHeadlessLibraryModels } from "../webdemo/headless_session.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const manifest = JSON.parse(await readFile(resolve(ROOT, "webdemo/data/os_model_manifest.json"), "utf8"));
const local = JSON.parse(await readFile(resolve(ROOT, "webdemo/data/local_models.json"), "utf8").catch(() => '{"models":[]}'));
const html = await readFile(resolve(ROOT, "webdemo/playground.html"), "utf8");
const models = await listHeadlessLibraryModels();
const byName = new Map(models.map((model) => [model.name, model]));

assert.equal(byName.size, models.length, "library names must be unique because loadLibraryModel resolves by name");
for (const model of models) {
  for (const field of ["name", "source", "status", "vert_count", "heavy", "category", "special", "reason"]) {
    assert.ok(Object.hasOwn(model, field), `${model.name} missing required library field ${field}`);
  }
}

const plain = byName.get("miura3x3");
assert.ok(plain, "plain miura3x3 must be discoverable without knowing a file path");
assert.equal(plain.special, false, "plain miura3x3 is the standard fixture");
assert.equal(plain.vert_count, 16);
assert.equal(plain.loadable, true);

const beta = byName.get("miura3x3_beta");
assert.ok(beta?.special, "miura3x3_beta must fail visibly as a special model in discovery");
assert.match(beta.reason, /β=15° wedge-defect/);
assert.match(beta.reason, /use miura3x3/);

const kreslingVariants = models.filter((model) => model.display_name === "kresling");
assert.deepEqual(kreslingVariants.map((model) => model.name), ["kresling", "kresling@preset", "kresling@svg"],
  "different FOLD/SVG/preset Kresling payloads must each have a unique load name");
assert.equal(new Set(kreslingVariants.map((model) => model.load_path)).size, 3,
  "Kresling aliases must not collapse distinct payload paths");

for (const model of manifest.models.filter((model) => model.status === "ready" && model.prebaked)) {
  assert.ok(byName.get(model.name)?.loadable, `ready UI gallery model ${model.name} must be API-loadable`);
}
for (const model of manifest.models.filter((model) => model.status === "ready" && !model.prebaked)) {
  assert.equal(byName.get(model.name)?.loadable, false,
    `unbaked gallery model ${model.name} must stay visibly non-loadable instead of failing after selection`);
}
for (const model of local.models.filter((model) => model.status === "ready" && model.prebaked)) {
  assert.ok(byName.get(model.name)?.loadable, `ready local gallery model ${model.name} must be API-loadable`);
  assert.ok(byName.get(model.name)?.origins.includes("local"),
    `local overlay model ${model.name} must remain distinguishable from the OS manifest`);
}
const presetSelect = html.match(/<select\s+id="modelPreset"[^>]*>([\s\S]*?)<\/select>/)?.[1] || "";
for (const match of presetSelect.matchAll(/<option\s+value="([^"]+)"[^>]*>([^<]+)<\/option>/g)) {
  const path = match[1];
  const name = path === "sheet" ? "sheet" : path.split("/").pop().replace(/^playground_/, "").replace(/\.json$/, "");
  assert.ok(byName.get(name)?.loadable, `preset ${name} must be API-loadable`);
}

const session = await createSession();
try {
  const state = await session.loadLibraryModel("miura3x3", { iterationsPerStep: 4 });
  assert.equal(state.playgroundModel?.name, "miura3x3");
  assert.equal(state.playgroundModel?.nodes?.length, 16);
  assert.equal(session.getState().playgroundModel?.name, "miura3x3");
  const presetKresling = await session.loadLibraryModel("kresling@preset", { iterationsPerStep: 1 });
  assert.equal(presetKresling.playgroundModel?.topology?.canonical_nodes, 12,
    "source-qualified alias must load retained welded JSON Kresling rather than the 14-canonical-node FOLD asset");
  await assert.rejects(() => session.loadLibraryModel("not-a-real-library-model"), /unknown library model/,
    "unknown names must fail loudly instead of selecting a fallback");
} finally {
  await session.close();
}

assert.equal(byName.get("miura_vertex")?.vert_count, null,
  "preset entries with unknown size must not report the impossible count zero");

console.log(`test_model_library.mjs: ok (${models.length} unique models)`);
