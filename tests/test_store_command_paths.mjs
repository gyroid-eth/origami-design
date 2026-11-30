import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMMAND_REGISTRY_BUILD_DIGEST,
  commandDescriptor,
  commandRegistrySnapshot,
  listCommandDescriptors,
  registryAuthorizationDecision,
  validateCommandArgs,
} from "../webdemo/store/command_registry.mjs";
import {
  createCapabilityAuthority,
  createStoreClient,
  createEphemeralStoreClient,
} from "../webdemo/store/store_client.mjs";
import {
  HEADLESS_RAW_SEND_EXPECTED,
  PLAYGROUND_API_COMMAND_TARGETS,
  PLAYGROUND_API_MIGRATION,
  S2B_PENDING_COMMANDS,
  WORKER_MESSAGE_MIGRATION,
  WORLD_WRITE_EXPECTED,
  WORLD_WRITE_PROPERTY_COUNTS,
  migrationManifestSummary,
  maskJavaScriptNonCode,
  scanWorldWriteSites,
  worldWriteMigrationClass,
} from "../webdemo/store/write_migration_manifest.mjs";
import { createEphemeralSession, createSession } from "../webdemo/headless_session.mjs";
import { openDocumentHost } from "../webdemo/store/document_store.mjs";
import { STORE_ROUTE_API_NAMES_BY_COMMAND } from "../webdemo/store/store_route_metadata.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function stripJsCommentsPreserveStrings(source) {
  let output = "";
  let quote = null;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (quote) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "\"" || char === "'" || char === "`") {
      quote = char;
      output += char;
      continue;
    }
    if (char === "/" && next === "/") {
      output += "  ";
      index += 2;
      while (index < source.length && source[index] !== "\n") {
        output += " ";
        index += 1;
      }
      if (index < source.length) output += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      output += "  ";
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        output += source[index] === "\n" ? "\n" : " ";
        index += 1;
      }
      output += "  ";
      index += 1;
      continue;
    }
    output += char;
  }
  return output;
}

function browserImportSpecifiers(source) {
  const code = stripJsCommentsPreserveStrings(source);
  const specifiers = [];
  const staticImport = /(?:^|\n)\s*(?:import|export)\s+(?:[^;]*?\s+from\s+)?["']([^"']+)["']/g;
  const dynamicImport = /\bimport\s*\(\s*["']([^"']+)["']/g;
  for (const matcher of [staticImport, dynamicImport]) {
    let match;
    while ((match = matcher.exec(code))) specifiers.push(match[1]);
  }
  return specifiers;
}

async function assertBrowserReachableModuleGraph(entryPath) {
  const queue = [resolve(entryPath)];
  const visited = new Set();
  while (queue.length) {
    const modulePath = queue.pop();
    if (visited.has(modulePath)) continue;
    visited.add(modulePath);
    const source = await readFile(modulePath, "utf8");
    const executable = maskJavaScriptNonCode(source);
    assert.doesNotMatch(executable, /\brequire\s*\(/, `browser module graph contains require(): ${modulePath}`);
    for (const specifier of browserImportSpecifiers(source)) {
      assert.equal(specifier.startsWith("node:"), false, `browser module graph contains ${specifier}: ${modulePath}`);
      if (!specifier.startsWith(".")) continue; // browser import-map/bare dependency
      queue.push(resolve(dirname(modulePath), specifier));
    }
  }
  return Object.freeze(Array.from(visited).sort());
}

async function testBrowserReachableModuleGraph() {
  const visited = await assertBrowserReachableModuleGraph(join(ROOT, "webdemo/ui/playground.js"));
  assert.ok(visited.length > 20, `browser graph gate unexpectedly visited only ${visited.length} modules`);
  assert.deepEqual(browserImportSpecifiers(`// import "node:fake"\nimport value from "node:crypto";`), ["node:crypto"]);
  assert.match(maskJavaScriptNonCode(`const value = require("node:crypto");`), /\brequire\s*\(/);
  const mutationDir = await mkdtemp(join(tmpdir(), "origami-browser-graph-mutation-"));
  try {
    const entry = join(mutationDir, "entry.mjs");
    const child = join(mutationDir, "child.mjs");
    await writeFile(entry, `import "./child.mjs";\n`, "utf8");
    await writeFile(child, `import { createHash } from "node:crypto";\nexport default createHash;\n`, "utf8");
    await assert.rejects(
      assertBrowserReachableModuleGraph(entry),
      (error) => /browser module graph contains node:crypto/.test(error.message),
      "a transitive node: import mutation must fail the browser graph gate",
    );
    await writeFile(child, `const crypto = require("node:crypto");\nexport default crypto;\n`, "utf8");
    await assert.rejects(
      assertBrowserReachableModuleGraph(entry),
      (error) => /browser module graph contains require\(\)/.test(error.message),
      "a transitive require() mutation must fail the browser graph gate",
    );
  } finally {
    await rm(mutationDir, { recursive: true, force: true });
  }
}

function extractObjectBlock(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `missing ${marker}`);
  const end = source.indexOf("\n};", start);
  assert.ok(end > start, `unterminated ${marker}`);
  return source.slice(start, end);
}

function extractPlaygroundApiNames(source) {
  const docs = [];
  for (const line of extractObjectBlock(source, "const PLAYGROUND_API_DOC = {").split(/\n/)) {
    const match = line.match(/^  ([A-Za-z_$][A-Za-z0-9_$]*)\s*:/);
    if (match) docs.push(match[1]);
  }
  return ["describe", ...docs];
}

function extractLivePlaygroundApiNames(source) {
  // The API object has been declared both ways over time; accept either form
  // so a rename does not silently disable this gate (2026-07-17).
  const markers = ["window.playgroundAPI = {", "const playgroundAPI = {"];
  const marker = markers.find((candidate) => source.indexOf(candidate) >= 0);
  assert.ok(marker, `missing any of: ${markers.join(" / ")}`);
  const start = source.indexOf(marker);
  const masked = maskJavaScriptNonCode(source.slice(start));
  const originalLines = source.slice(start).split(/\n/);
  const names = [];
  let depth = 0;
  let lineIndex = -1;
  for (const line of masked.split(/\n/)) {
    lineIndex += 1;
    if (depth === 1) {
      const match = line.match(/^\s*(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/);
      // Masking blanks string keys including their quotes, so a quoted-key
      // method like `async "ledger.fork"(...)` reads as `async (...)` and the
      // reserved word would be captured as a method name. Quoted-key methods
      // are outside this static gate on both the live and the doc side (they
      // are covered by describe().drift and test_ui_api_parity instead), so
      // skip the artifact rather than counting it (2026-07-17).
      const quotedKeyAsyncArtifact = match && match[1] === "async"
        && /^\s*async\s*"/.test(originalLines[lineIndex] || "");
      if (match && !quotedKeyAsyncArtifact) names.push(match[1]);
    }
    for (const character of line) {
      if (character === "{") depth += 1;
      else if (character === "}") depth -= 1;
    }
    if (depth === 0 && names.length) break;
  }
  return names;
}

function extractWorkerMessageTypes(source) {
  return Array.from(new Set(Array.from(source.matchAll(/message\.type === "([^"]+)"/g), (match) => match[1]))).sort();
}

async function pathExists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function testGeneratedInventoryGate() {
  const [playgroundSource, workerSource, headlessSource] = await Promise.all([
    readFile(resolve(ROOT, "webdemo/ui/playground.js"), "utf8"),
    readFile(resolve(ROOT, "webdemo/playground_worker.js"), "utf8"),
    readFile(resolve(ROOT, "webdemo/headless_session.mjs"), "utf8"),
  ]);
  const apiNames = extractPlaygroundApiNames(playgroundSource);
  const liveApiNames = extractLivePlaygroundApiNames(playgroundSource);
  assert.ok(apiNames.includes("undoCpEdit") && apiNames.includes("redoCpEdit"), "CP history APIs must be authored and classified");
  {
    const liveSorted = [...liveApiNames].sort();
    const docSorted = [...apiNames].sort();
    const liveOnly = liveSorted.filter((name) => !docSorted.includes(name));
    const docOnly = docSorted.filter((name) => !liveSorted.includes(name));
    assert.deepEqual(
      liveSorted,
      docSorted,
      `live playgroundAPI and authored docs must not drift (live-only: [${liveOnly.join(", ")}] doc-only: [${docOnly.join(", ")}] counts live=${liveSorted.length} doc=${docSorted.length})`,
    );
  }
  assert.deepEqual([...Object.keys(PLAYGROUND_API_MIGRATION)].sort(), [...apiNames].sort(), "every playgroundAPI method has one migration class");
  const mutatedApiNames = extractPlaygroundApiNames(playgroundSource.replace(
    "const PLAYGROUND_API_DOC = {",
    "const PLAYGROUND_API_DOC = {\n  injectedS2aMutation: { args: [] },",
  ));
  assert.equal(mutatedApiNames.length, apiNames.length + 1);
  assert.equal(PLAYGROUND_API_MIGRATION.injectedS2aMutation, undefined, "API mutation negative control must be unclassified");
  const dispatchMethods = Object.entries(PLAYGROUND_API_MIGRATION).filter(([, classification]) => classification === "dispatch").map(([name]) => name).sort();
  assert.deepEqual(Object.keys(PLAYGROUND_API_COMMAND_TARGETS).sort(), dispatchMethods, "every dispatch facade has one canonical target");
  for (const commandId of new Set(Object.values(PLAYGROUND_API_COMMAND_TARGETS))) {
    if (S2B_PENDING_COMMANDS.includes(commandId)) {
      assert.throws(() => commandDescriptor(commandId), (error) => error.code === "unknown_command", `${commandId} must stay explicitly pending until S2b`);
    } else {
      assert.equal(commandDescriptor(commandId).id, commandId, `${commandId} must be active in S2a registry`);
    }
  }

  const workerTypes = extractWorkerMessageTypes(workerSource);
  assert.equal(workerTypes.length, 26);
  assert.deepEqual([...Object.keys(WORKER_MESSAGE_MIGRATION)].sort(), workerTypes, "every worker inbound message has one migration class");
  const mutatedWorkerTypes = extractWorkerMessageTypes(`${workerSource}\nif (message.type === "injectedS2aMutation") {}`);
  assert.equal(mutatedWorkerTypes.length, workerTypes.length + 1);
  assert.equal(WORKER_MESSAGE_MIGRATION.injectedS2aMutation, undefined, "worker mutation negative control must be unclassified");

  const worldCounts = scanWorldWriteSites(playgroundSource);
  assert.deepEqual(worldCounts, WORLD_WRITE_PROPERTY_COUNTS, "new/removed world.* mutation sites require an intentional manifest update");
  assert.equal(Object.keys(worldCounts).length, WORLD_WRITE_EXPECTED.propertyCount);
  assert.equal(Object.values(worldCounts).reduce((sum, count) => sum + count, 0), WORLD_WRITE_EXPECTED.siteCount);
  assert.ok(Object.keys(worldCounts).every((property) => worldWriteMigrationClass(property)), "world writes must never default-classify an unknown property");
  assert.deepEqual(scanWorldWriteSites(`
    "world.inString = 1"; // world.inLineComment = 1
    /* world.inBlockComment = 1 */
    const matcher = /world\\.inRegex\\s*=/;
    const url = "http://localhost"; world.afterString = 1;
    const rendered = \`ignored \${world.inTemplateExpression = 1}\`;
    world.direct.set("x", 1);
    world.deep.nested ||= {};
    world["computed"] = true;
    Object.assign(world.assigned, { value: 1 });
    delete world.removed;
  `), { "<computed>": 1, afterString: 1, assigned: 1, deep: 1, direct: 1, inTemplateExpression: 1, removed: 1 }, "scanner must distinguish executable mutations and cover nested/computed/compound mutation forms");
  assert.deepEqual(
    scanWorldWriteSites(`const runtime = world; const nextRuntime = runtime; nextRuntime.flatFoldDoc = candidate;`),
    { flatFoldDoc: 1 },
    "simple world alias chains must remain inventoried",
  );
  assert.deepEqual(
    scanWorldWriteSites(`Object.defineProperties(world.flatFoldDoc, { model: { value: candidate } });`),
    { flatFoldDoc: 1 },
    "reflective defineProperties writes must remain inventoried",
  );
  assert.throws(
    () => scanWorldWriteSites(`mutateSomewhereElse(world);`),
    (error) => error.code === "world_alias_escape",
    "untrackable world alias escapes must fail loud",
  );
  const mutatedWorldCounts = scanWorldWriteSites(`${playgroundSource}\nworld.injectedS2aMutation = true;`);
  assert.equal(mutatedWorldCounts.injectedS2aMutation, 1);
  assert.equal(worldWriteMigrationClass("injectedS2aMutation"), null, "world mutation negative control must be unclassified");

  const remainingRawCalls = (headlessSource.match(/this\.send\s*\(/g) || []).length;
  assert.equal(remainingRawCalls, HEADLESS_RAW_SEND_EXPECTED.remainingInternalCallSites, "headless high-level paths must not route through public raw send()");
  assert.equal((`${headlessSource}\nthis.send({type:"injected"});`.match(/this\.send\s*\(/g) || []).length, remainingRawCalls + 1, "raw-send mutation negative control must trip the count gate");

  const summary = migrationManifestSummary();
  assert.equal(summary.playgroundApi.total, apiNames.length);
  assert.equal(summary.playgroundApi.dispatch, dispatchMethods.length);
  assert.equal(summary.playgroundApi.runtimeOnly,
    Object.values(PLAYGROUND_API_MIGRATION).filter((value) => value === "runtime-only").length);
  assert.equal(summary.playgroundApi.deny,
    Object.values(PLAYGROUND_API_MIGRATION).filter((value) => value === "deny").length);
  assert.equal(summary.workerMessages.total, workerTypes.length);
  assert.deepEqual(summary.worldWrites, {
    properties: Object.keys(worldCounts).length,
    sites: Object.values(worldCounts).reduce((sum, count) => sum + count, 0),
    denyProperties: summary.worldWrites.denyProperties,
    runtimeOnlyProperties: Object.keys(worldCounts).length - summary.worldWrites.denyProperties,
  });
}

function testRegistryBuildAndDecisionMatrix() {
  const descriptors = listCommandDescriptors();
  assert.equal(descriptors.length, 26);
  assert.equal(Object.isFrozen(descriptors), true);
  for (const descriptor of descriptors) {
    assert.equal(Object.isFrozen(descriptor), true, descriptor.id);
    assert.ok(descriptor.argsSchema && descriptor.resultSchema && descriptor.commandClass && descriptor.capabilityPredicate, descriptor.id);
    if (descriptor.effect === "document" || descriptor.effect === "lineage") {
      assert.ok(descriptor.opBuilder && descriptor.reducer && descriptor.reducerBuildDigest && descriptor.allowedPointers.length, descriptor.id);
    }
  }
  for (const [commandId, routeApiNames] of Object.entries(STORE_ROUTE_API_NAMES_BY_COMMAND)) {
    assert.deepEqual(
      commandDescriptor(commandId).storeRouteApiNames,
      routeApiNames,
      `${commandId} must consume the browser-safe route metadata without a second copy`,
    );
  }
  const snapshot = commandRegistrySnapshot();
  assert.equal(COMMAND_REGISTRY_BUILD_DIGEST, "sha256:2759aa60d4d329b0b93af79bdd7f945202cf4a91ff46966c7b2d8bd836ca2c6b", "registry semantic changes require an intentional version/digest update");
  assert.equal(snapshot.commandRegistryBuildDigest, COMMAND_REGISTRY_BUILD_DIGEST);
  assert.equal(commandDescriptor("org.origami.geometry.vertex.move").uiExposure, false, "parked move must stay out of M6 generated palettes");
  assert.equal(snapshot.commands.length, descriptors.length);
  assert.equal(Object.isFrozen(snapshot.commands), true);
  assert.deepEqual(
    snapshot.commands.flatMap((command) => command.storeRouteApiNames).sort(),
    ["addAreaWeld", "applyNodeForce", "applyParams", "loadLibraryModel", "loadModelPayload", "loadModelPreset", "moveVertex", "releaseNodeForce", "removeAreaWeld", "runFoldWeldClose", "setStiffness", "vertexMoveGesture", "weldExplicitPairs", "weldSelectedEdges"],
    "store-mode routes must be command-registry metadata rather than a second hand-maintained allowlist",
  );
  assert.throws(() => { snapshot.commands[0].id = "mutated"; }, TypeError);
  const mutableArgs = { patch: { title: "before" } };
  const builtOp = commandDescriptor("org.origami.document.metadata.patch").opBuilder(mutableArgs);
  mutableArgs.patch.title = "after";
  assert.equal(builtOp.args.patch.title, "before");
  assert.equal(Object.isFrozen(builtOp.args.patch), true);
  assert.throws(() => commandDescriptor("org.origami.missing"), (error) => error.code === "unknown_command");
  assert.throws(
    () => validateCommandArgs("org.origami.document.metadata.patch", { patch: {}, typo: true }),
    (error) => error.code === "unknown_args_field",
  );

  const publicCommand = commandDescriptor("org.origami.document.metadata.patch");
  const internalCommand = commandDescriptor("org.origami.test.fold.step");
  const legacyCommand = commandDescriptor("org.origami.legacy.worker.send");
  assert.deepEqual(registryAuthorizationDecision(publicCommand, "headless", "session"), { allowed: true, code: "allow", expected: "session" });
  assert.deepEqual(registryAuthorizationDecision(publicCommand, "ephemeral-headless", "ephemeral-owner"), { allowed: true, code: "allow", expected: "ephemeral-owner" });
  assert.equal(registryAuthorizationDecision(publicCommand, "headless", "ephemeral-owner").allowed, false);
  assert.equal(registryAuthorizationDecision(internalCommand, "internal-test-ephemeral", "internal-test").allowed, true);
  assert.equal(registryAuthorizationDecision(internalCommand, "internal-test-ephemeral", null).allowed, false);
  assert.equal(registryAuthorizationDecision(internalCommand, "headless", "internal-test").allowed, false);
  assert.equal(registryAuthorizationDecision(legacyCommand, "legacy-worker-harness", "legacy-worker").allowed, true);
  assert.equal(registryAuthorizationDecision(legacyCommand, "ephemeral-headless", "legacy-worker").allowed, false);
  assert.equal(registryAuthorizationDecision(publicCommand, "future-undefined-context", "session").allowed, false);
}

async function testCapabilityBindingAndClients() {
  let clock = 10_000;
  const authority = createCapabilityAuthority({ now: () => clock });
  assert.throws(
    () => authority.issueSession({ sessionId: "s", tabId: "t", machineEpoch: "e", restartGeneration: 0, runtimeContext: "headless" }, { ttlMs: Infinity }),
    (error) => error.code === "invalid_capability_ttl",
  );
  const storeDir = await mkdtemp(join(tmpdir(), "origami-command-capability-"));
  const host = await openDocumentHost({ storeDir, hostname: "command-capability-test" });
  try {
    await host.createDocument({ docId: "doc_command_paths", machineEpoch: "epoch_command_paths" });
    const baseIdentity = {
      sessionId: "session_command_paths",
      tabId: "tab_command_paths",
      machineEpoch: "epoch_command_paths",
      restartGeneration: 3,
      runtimeContext: "headless",
    };
    const sessionToken = authority.issueSession(baseIdentity, { ttlMs: 1000 });
    const client = createStoreClient({
      host,
      docId: "doc_command_paths",
      identity: baseIdentity,
      capabilityAuthority: authority,
      capabilityToken: sessionToken,
      runtimeDispatcher: async (_descriptor, args, context) => ({ args, context }),
    });
    const receipt = await client.dispatch("org.origami.document.metadata.patch", { patch: { viaProductionHeadless: true } }, { clientRequestId: "req_production_headless" });
    assert.equal(receipt.durableResult.metadata.viaProductionHeadless, true);
    const runtimeResult = await client.dispatch("org.origami.sim.step", { iterations: 1 });
    assert.deepEqual(runtimeResult.context.documentIdentity, { docId: "doc_command_paths", machineEpoch: "epoch_command_paths" });
    assert.equal(runtimeResult.context.sessionId, baseIdentity.sessionId);
    assert.equal(Object.isFrozen(runtimeResult.context), true, "runtime identity is server-derived and immutable");
    await assert.rejects(
      client.dispatch("org.origami.sim.step", { iterations: 1, actor: { id: "forged" } }),
      (error) => error.code === "unknown_args_field",
    );

    for (const [field, value] of [["tabId", "tab_other"], ["machineEpoch", "epoch_other"], ["restartGeneration", 4]]) {
      const wrongIdentity = { ...baseIdentity, [field]: value };
      const wrongClient = createStoreClient({
        host,
        docId: "doc_command_paths",
        identity: wrongIdentity,
        capabilityAuthority: authority,
        capabilityToken: sessionToken,
        runtimeDispatcher: async () => ({}),
      });
      await assert.rejects(
        wrongClient.dispatch("org.origami.sim.step", { iterations: 1 }),
        (error) => error.code === "capability_identity_mismatch" && error.field === field,
      );
    }

    const internalIdentity = { ...baseIdentity, runtimeContext: "internal-test-ephemeral" };
    const internalToken = authority.issueInternalTest(internalIdentity, { ttlMs: 1000 });
    const internalClient = createStoreClient({
      host,
      docId: "doc_command_paths",
      identity: internalIdentity,
      capabilityAuthority: authority,
      capabilityToken: internalToken,
      runtimeDispatcher: async (descriptor, args) => ({ commandId: descriptor.id, fp: args.fp }),
    });
    assert.deepEqual(await internalClient.dispatch("org.origami.test.fold.step", { fp: 0.5 }), { commandId: "org.origami.test.fold.step", fp: 0.5 });
    await assert.rejects(
      internalClient.dispatch("org.origami.document.metadata.patch", { patch: { forbiddenCrossClass: true } }),
      (error) => ["capability_kind_mismatch", "runtime_context_denied"].includes(error.code),
    );
    await assert.rejects(
      client.dispatch("org.origami.test.fold.step", { fp: 0.5 }),
      (error) => ["capability_kind_mismatch", "runtime_context_denied"].includes(error.code),
    );
    const tokenlessInternal = createStoreClient({
      host,
      docId: "doc_command_paths",
      identity: internalIdentity,
      capabilityAuthority: authority,
      capabilityToken: null,
      runtimeDispatcher: async () => ({}),
    });
    assert.equal(Object.isFrozen(tokenlessInternal), true, "client shell is frozen while private generation/close state remains mutable");
    assert.throws(() => { tokenlessInternal.capabilityAuthority = { verify: () => "internal-test" }; }, TypeError);
    assert.throws(() => { tokenlessInternal._authorize = () => "internal-test"; }, TypeError);
    await assert.rejects(tokenlessInternal.dispatch("org.origami.test.fold.step", { fp: 0.5 }), (error) => error.code === "capability_required");

    const legacyIdentity = { ...baseIdentity, runtimeContext: "legacy-worker-harness" };
    const legacyToken = authority.issueLegacyWorker(legacyIdentity, { ttlMs: 1000 });
    const legacyClient = createStoreClient({
      host,
      docId: "doc_command_paths",
      identity: legacyIdentity,
      capabilityAuthority: authority,
      capabilityToken: legacyToken,
      runtimeDispatcher: async (_descriptor, args) => args.message,
    });
    assert.deepEqual(await legacyClient.dispatchRawWorker({ type: "snapshot" }), { type: "snapshot" });
    await assert.rejects(client.dispatchRawWorker({ type: "snapshot" }), (error) => ["capability_kind_mismatch", "runtime_context_denied"].includes(error.code));

    const staleGeneration = client.modeGeneration;
    const delayedUnstampedCallback = () => client.dispatch("org.origami.sim.step", { iterations: 1 });
    client.advanceModeGeneration();
    await assert.rejects(
      client.dispatch("org.origami.sim.step", { iterations: 1 }, { modeGeneration: staleGeneration }),
      (error) => error.code === "stale_mode_generation",
    );
    await assert.rejects(
      delayedUnstampedCallback(),
      (error) => error.code === "stale_mode_generation" && error.modeGenerationRequired === true,
      "an old callback must not inherit the current generation when its stamp is omitted",
    );
    const currentGeneration = client.modeGeneration;
    assert.equal(
      (await client.dispatch("org.origami.sim.step", { iterations: 1 }, { modeGeneration: currentGeneration })).context.modeGeneration,
      currentGeneration,
      "a freshly captured explicit generation remains dispatchable",
    );

    clock += 1000;
    await assert.rejects(client.dispatch("org.origami.sim.step", { iterations: 1 }), (error) => error.code === "capability_expired");
  } finally {
    await host.close();
    await rm(storeDir, { recursive: true, force: true });
  }
}

async function testEphemeralCleanupAndRawDeny() {
  const ephemeral = await createEphemeralStoreClient({ docId: "doc_cleanup", machineEpoch: "epoch_cleanup" });
  const storeDir = ephemeral.storeDir;
  assert.equal("host" in ephemeral, false, "ephemeral callers receive no direct host write capability");
  assert.equal("capabilityAuthority" in ephemeral, false, "token issuer remains server-owned");
  assert.equal(await pathExists(storeDir), true);
  const imported = await ephemeral.client.dispatch("org.origami.import.replace", { document: { metadata: { importedThroughRegistry: true } } });
  assert.equal(imported.durableResult.documentBlobRef.startsWith("sha256:"), true, "ephemeral import uses the same CAS/reducer path as production");
  const receipt = await ephemeral.client.dispatch("org.origami.document.metadata.patch", { patch: { ephemeral: true } });
  assert.equal(receipt.durableResult.metadata.ephemeral, true);
  await ephemeral.close();
  await ephemeral.close();
  assert.equal(await pathExists(storeDir), false, "ephemeral temp-dir must be removed on close");
  await assert.rejects(ephemeral.client.dispatch("org.origami.document.metadata.patch", { patch: {} }), (error) => error.code === "store_client_closed");

  const authoritySession = await createEphemeralSession({
    docId: "doc_headless_authority",
    machineEpoch: "epoch_headless_authority",
  });
  try {
    assert.equal(authoritySession.worker, undefined, "raw worker object must not escape the authority boundary");
    const before = (await authoritySession.getDocumentProjection()).heads;
    authoritySession._authorityMode = false;
    authoritySession._runtimeContext = "legacy-worker-harness";
    for (const message of [{ type: "editEdge" }, { type: "loadModel" }, { type: "undoEdit" }]) {
      await assert.rejects(authoritySession.send(message), (error) => error.code === "legacy_worker_message_forbidden");
    }
    await assert.rejects(authoritySession.loadDocument({ schema: "origami_design_playground_v1" }), (error) => error.code === "legacy_worker_message_forbidden");
    await assert.rejects(authoritySession.step(1), (error) => error.code === "worker_message_requires_registry");
    const after = (await authoritySession.getDocumentProjection()).heads;
    assert.deepEqual(after, before, "denied raw worker paths must not move store heads");
    const committed = await authoritySession.dispatchCommand("org.origami.document.metadata.patch", { patch: { throughRegistry: true } });
    assert.equal(committed.durableResult.metadata.throughRegistry, true);
    await assert.rejects(
      authoritySession.dispatchCommand("org.origami.test.fold.step", { fp: 0.5 }),
      (error) => ["capability_kind_mismatch", "runtime_context_denied"].includes(error.code),
    );
    const state = await authoritySession.dispatchCommand("org.origami.sim.step", { iterations: 1 });
    assert.equal(state.type, "state", "ephemeral runtime command uses the worker after registry authorization");
    const headsBeforeForce = (await authoritySession.getDocumentProjection()).heads;
    const forceArgs = {
      nodeId: "canonical-node:0",
      direction: [0, 0, 1],
      magnitude: 0.01,
      space: "world",
      mode: "hold",
      termination: { kind: "explicit-release" },
      actuationId: "act_headless_1",
      clientRequestId: "req_headless_force_1",
      iterations: 1,
    };
    const forced = await authoritySession.dispatchCommand("org.origami.sim.node.force.apply", forceArgs);
    const forceRetry = await authoritySession.dispatchCommand("org.origami.sim.node.force.apply", forceArgs);
    assert.deepEqual(forceRetry.runtimeReceipt, forced.runtimeReceipt, "ack-loss retry must return the same worker receipt");
    assert.equal(forced.runtimeActuation.active.length, 1);
    const released = await authoritySession.dispatchCommand("org.origami.sim.node.force.release", {
      actuationId: "act_headless_1",
      clientRequestId: "req_headless_release_1",
      iterations: 1,
    });
    assert.equal(released.runtimeReceipt.status, "released");
    assert.equal(released.runtimeActuation.active.length, 0, "release must leave no active runtime force");
    assert.deepEqual((await authoritySession.getDocumentProjection()).heads, headsBeforeForce, "runtime force lifecycle must not change durable heads");
  } finally {
    await authoritySession.close();
  }

  const legacySession = await createSession();
  try {
    const snapshot = await legacySession.send({ type: "snapshot" });
    assert.equal(snapshot.type, "state", "store-OFF legacy harness remains available for existing M1 characterization");
  } finally {
    await legacySession.close();
  }
}

// Each gate runs independently so one failure cannot silently disable the
// others — testBrowserReachableModuleGraph is the node:* import guard from the
// 2026-07-12 boot-failure incident and must always execute (2026-07-17).
const gateFailures = [];
async function runGate(name, gate) {
  try {
    await gate();
  } catch (error) {
    gateFailures.push(name);
    console.error(`GATE FAILED: ${name}`);
    console.error(error);
  }
}
await runGate("generatedInventoryGate", testGeneratedInventoryGate);
await runGate("browserReachableModuleGraph", testBrowserReachableModuleGraph);
await runGate("registryBuildAndDecisionMatrix", async () => testRegistryBuildAndDecisionMatrix());
await runGate("capabilityBindingAndClients", testCapabilityBindingAndClients);
await runGate("ephemeralCleanupAndRawDeny", testEphemeralCleanupAndRawDeny);
if (gateFailures.length) {
  throw new Error(`store command path gates failed: ${gateFailures.join(", ")}`);
}
console.log("test_store_command_paths.mjs: ok");
