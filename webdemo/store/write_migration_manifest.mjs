// Generated M5 Slice 2 cutover inventory. Update intentionally through the
// inventory test whenever a source write surface is added, removed, or reclassified.

export const WRITE_MIGRATION_MANIFEST_VERSION = 1;
export const WRITE_MIGRATION_CLASSES = Object.freeze(["dispatch", "runtime-only", "deny"]);

function frozenRecord(value) {
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, item])));
}

// All live playgroundAPI methods are included, not only durable writers. Query,
// view, draft, and solver-session methods are runtime-only because they must never
// move a document head. Production-internal seams are deny; durable/lineage methods
// converge on command-registry dispatch.
export const PLAYGROUND_API_MIGRATION = frozenRecord({
  "describe": "runtime-only",
  "getTabId": "runtime-only",
  "getStoreState": "runtime-only",
  "getState": "runtime-only",
  "getSelfIntersections": "runtime-only",
  "exportJson": "runtime-only",
  "getSelectionLog": "runtime-only",
  "getDriveResult": "runtime-only",
  "getDriveBackend": "runtime-only",
  "getFoldWeld": "runtime-only",
  "getMaterialChoice": "runtime-only",
  "getViewSnapshot": "runtime-only",
  "getViewOffer": "runtime-only",
  "applyViewSnapshot": "runtime-only",
  "getSelectedWeldEdges": "runtime-only",
  "getMaterialFaces": "runtime-only",
  "selectAreaWeldFaces": "runtime-only",
  "getAreaWelds": "runtime-only",
  "addAreaWeld": "dispatch",
  "removeAreaWeld": "dispatch",
  "getSnap": "runtime-only",
  "getAnchors": "runtime-only",
  "getCamera": "runtime-only",
  "alignModel": "runtime-only",
  "getModelTransform": "runtime-only",
  "resetModelTransform": "runtime-only",
  "getAnalyzeState": "runtime-only",
  "markA": "dispatch",
  "markB": "dispatch",
  "goToMark": "runtime-only",
  "goToMarkA": "runtime-only",
  "goToMarkB": "runtime-only",
  "analyzeAB": "dispatch",
  "cancelAnalyze": "runtime-only",
  "scrubAnalyze": "runtime-only",
  "listLibraryModels": "runtime-only",
  "loadLibraryModel": "dispatch",
  "loadModelPreset": "dispatch",
  "loadModelPayload": "dispatch",
  "previewCandidate": "runtime-only",
  "clearPreview": "runtime-only",
  "getPreviewState": "runtime-only",
  "applyParams": "dispatch",
  "setStiffness": "dispatch",
  "resolveMaterialChoice": "dispatch",
  "setNodeAnchor": "dispatch",
  "setCamera": "runtime-only",
  "testFoldStep": "deny",
  "testDriveOsFold": "deny",
  "testCommitPositions": "deny",
  "testSetAnalyzeResult": "deny",
  "testRenderPNG": "deny",
  "testElementClientPoint": "deny",
  "testCreasePatternClientPoint": "deny",
  "driveEdge": "dispatch",
  "flipSelectedEdge": "dispatch",
  "setSelectedEdgeTarget": "dispatch",
  "editEdge": "dispatch",
  "setDriveBackend": "deny",
  "setStrainView": "runtime-only",
  "getStrainView": "runtime-only",
  "setFoldabilityColoring": "runtime-only",
  "getFoldabilityColoring": "runtime-only",
  "setKLabels": "runtime-only",
  "getKLabels": "runtime-only",
  "setStrainClip": "runtime-only",
  "getStrainClip": "runtime-only",
  "setNodesVisible": "runtime-only",
  "getNodesVisible": "runtime-only",
  "setPinsVisible": "runtime-only",
  "getPinsVisible": "runtime-only",
  "select": "runtime-only",
  "selectByPatternVertex": "runtime-only",
  "declareWeldPair": "dispatch",
  "getDeclaredWeldPair": "runtime-only",
  "clearDeclaredWeldPair": "dispatch",
  "weldSelectedEdges": "dispatch",
  "addExplicitWeldPair": "dispatch",
  "addExplicitWeldPairEdges": "dispatch",
  "pairSelectedWeldEdgesInOrder": "dispatch",
  "pairSelectedWeldEdgesConsecutive": "dispatch",
  "selectEdgesInDevRect": "runtime-only",
  "proposeWeldPairsFromSelection": "runtime-only",
  "proposeSeamPatternContinuation": "runtime-only",
  "applySeamPatternContinuation": "dispatch",
  "getExplicitWeldPairs": "runtime-only",
  "getExplicitWeldPairDetails": "runtime-only",
  "flipWeldPair": "dispatch",
  "attachSoftSprings": "dispatch",
  "detachSoftSprings": "runtime-only",
  "setSoftSpringContraction": "runtime-only",
  "setSoftSpringTension": "runtime-only",
  "nudgeSoftSpring": "runtime-only",
  "getSpringState": "runtime-only",
  "highlightSpringPair": "runtime-only",
  "setSoftSpringPreviewVisible": "runtime-only",
  "setSoftSpringLinesVisible": "runtime-only",
  "getSoftSpringLinesVisible": "runtime-only",
  "setCreaseHighlight": "runtime-only",
  "getCreaseHighlight": "runtime-only",
  "setAutoClip": "runtime-only",
  "getAutoClip": "runtime-only",
  "setFaceAppearance": "runtime-only",
  "getFaceAppearance": "runtime-only",
  "setNodeAppearance": "runtime-only",
  "getNodeAppearance": "runtime-only",
  "setGlassAppearance": "runtime-only",
  "getGlassAppearance": "runtime-only",
  "saveViewDefaults": "runtime-only",
  "resetViewDefaults": "runtime-only",
  "getViewDefaults": "runtime-only",
  "savePanelDefaults": "runtime-only",
  "resetPanelDefaults": "runtime-only",
  "getPanelDefaults": "runtime-only",
  "pingTab": "runtime-only",
  "setTwinPush": "runtime-only",
  "setCpPaneCollapsed": "runtime-only",
  "getCpPaneCollapsed": "runtime-only",
  "setAsideCollapsed": "runtime-only",
  "setMarkerSize": "runtime-only",
  "getMarkerSize": "runtime-only",
  "setFlipHighlight": "runtime-only",
  "getFlipHighlight": "runtime-only",
  "setFlipDeadband": "runtime-only",
  "getFlippedEdges": "runtime-only",
  "setEdgesAssignment": "dispatch",
  "getCpLines": "runtime-only",
  "setCpEditMode": "runtime-only",
  "getCpEditMode": "runtime-only",
  "setCpSnapOptions": "runtime-only",
  "getCpSnapOptions": "runtime-only",
  "addCreaseLine": "runtime-only",
  "deleteCreaseLines": "runtime-only",
  "moveCpVertex": "runtime-only",
  "undoCpEdit": "runtime-only",
  "redoCpEdit": "runtime-only",
  "applyCpEdits": "dispatch",
  "revertCpEdits": "runtime-only",
  "markDiffReference": "runtime-only",
  "clearDiffReference": "runtime-only",
  "getDiffDistribution": "runtime-only",
  "setDiffClip": "runtime-only",
  "getVertexFoldabilityLive": "runtime-only",
  "getPanelLayout": "runtime-only",
  "setPanelLayout": "runtime-only",
  "getHingeResiduals": "runtime-only",
  "undoExplicitWeldPair": "dispatch",
  "removeExplicitWeldPair": "dispatch",
  "setFoldWeldHoverPairIndex": "runtime-only",
  "clearExplicitWeldPairs": "dispatch",
  "weldExplicitPairs": "dispatch",
  "runFoldWeldClose": "dispatch",
  "moveVertex": "dispatch",
  "vertexMoveGesture": "dispatch",
  "applyNodeForce": "runtime-only",
  "releaseNodeForce": "runtime-only",
  "exitFoldWeld": "runtime-only",
  "setFoldWeldView": "runtime-only",
  "snapPush": "runtime-only",
  "driveSelection": "runtime-only",
  "releaseSelection": "runtime-only",
  "getSelectionDrive": "runtime-only",
  "driveNodeZ": "runtime-only",
  "releaseNodeDrive": "runtime-only",
  "snapRelease": "runtime-only",
  "snapReset": "runtime-only",
  "replayReferenceSnapPath": "runtime-only",
  "highlight": "runtime-only",
  "clearHighlights": "runtime-only",
  "annotate": "runtime-only",
  "undo": "dispatch",
  "redo": "dispatch",
  "startRecording": "runtime-only",
  "stopRecording": "runtime-only",
  "printCreasePattern": "runtime-only",
  "__renderDrive": "deny",
  "__fwView": "deny",
  "__simulateBuildWatchdog": "deny",
  "__foldWeld": "deny",
  "__foldWeldError": "deny"
});

// Durable/lineage facade targets. S2a activates only commands already backed by
// Slice 1 reducers; the explicit pending set is the S2b implementation boundary.
export const PLAYGROUND_API_COMMAND_TARGETS = frozenRecord({
  markA: "org.origami.analysis.endpoint.mark",
  markB: "org.origami.analysis.endpoint.mark",
  analyzeAB: "org.origami.analysis.run.record",
  loadLibraryModel: "org.origami.import.replace",
  loadModelPreset: "org.origami.import.replace",
  loadModelPayload: "org.origami.import.replace",
  applyParams: "org.origami.document.parameters.set",
  setStiffness: "org.origami.material.parameters.set",
  // answering "apply file" IS a material parameter set — same command, same head move
  resolveMaterialChoice: "org.origami.material.parameters.set",
  setNodeAnchor: "org.origami.constraint.anchor.set",
  driveEdge: "org.origami.edge.targetAngle.set",
  flipSelectedEdge: "org.origami.edge.assignment.set",
  setSelectedEdgeTarget: "org.origami.edge.targetAngle.set",
  editEdge: "org.origami.edge.assignment.set",
  declareWeldPair: "org.origami.topology.weldPair.upsert",
  clearDeclaredWeldPair: "org.origami.topology.weldPair.delete",
  weldSelectedEdges: "org.origami.topology.weld.apply",
  addExplicitWeldPair: "org.origami.topology.weldPair.upsert",
  addExplicitWeldPairEdges: "org.origami.topology.weldPair.upsert",
  pairSelectedWeldEdgesInOrder: "org.origami.topology.weldPair.upsert",
  pairSelectedWeldEdgesConsecutive: "org.origami.topology.weldPair.upsert",
  applySeamPatternContinuation: "org.origami.edge.assignment.set",
  flipWeldPair: "org.origami.topology.weldPair.upsert",
  attachSoftSprings: "org.origami.constraint.thread.upsert",
  setEdgesAssignment: "org.origami.edge.assignment.set",
  applyCpEdits: "org.origami.geometry.cp.apply",
  undoExplicitWeldPair: "org.origami.topology.weldPair.delete",
  removeExplicitWeldPair: "org.origami.topology.weldPair.delete",
  clearExplicitWeldPairs: "org.origami.topology.weldPair.delete",
  weldExplicitPairs: "org.origami.topology.weld.apply",
  runFoldWeldClose: "org.origami.topology.weld.apply",
  addAreaWeld: "org.origami.topology.areaWeld.apply",
  removeAreaWeld: "org.origami.topology.areaWeld.apply",
  moveVertex: "org.origami.geometry.vertex.move",
  vertexMoveGesture: "org.origami.geometry.vertex.move",
  undo: "org.origami.history.revert",
  redo: "org.origami.history.revert",
});

export const S2B_PENDING_COMMANDS = Object.freeze([
  "org.origami.analysis.endpoint.mark",
  "org.origami.edge.targetAngle.set",
  "org.origami.geometry.cp.apply",
  "org.origami.history.revert",
  "org.origami.material.parameters.set",
]);

// Incoming playground_worker message types. "deny" means the raw legacy message is
// forbidden in authority mode; the replacement is a revision-stamped compiled input,
// proposal, or registry command. Runtime-only messages require document identity and
// modeGeneration before the store-mode worker accepts them.
export const WORKER_MESSAGE_MIGRATION = frozenRecord({
  "checkSelfIntersections": "runtime-only",
  "commitRuntimeFoldState": "runtime-only",
  "drag": "runtime-only",
  "editEdge": "deny",
  "exportDocument": "deny",
  "foldWeldClose": "runtime-only",
  "foldWeldGapPreview": "runtime-only",
  "liveFoldPreview": "runtime-only",
  "liveFoldStep": "runtime-only",
  "loadModel": "deny",
  "rebuild": "deny",
  "redoEdit": "deny",
  "release": "runtime-only",
  "reset": "deny",
  "sampleEnergyCurve": "runtime-only",
  "setAnchors": "deny",
  "setGpuFoldForceCpu": "runtime-only",
  "snapshot": "runtime-only",
  "softSpringAttach": "deny",
  "softSpringDetach": "runtime-only",
  "softSpringGetState": "runtime-only",
  "softSpringNudge": "runtime-only",
  "softSpringSetContraction": "runtime-only",
  "softSpringSetTension": "runtime-only",
  "step": "runtime-only",
  "undoEdit": "deny"
});

export const HEADLESS_RAW_SEND_MIGRATION = Object.freeze({
  classification: "deny",
  authorityMode: "host dispatch only",
  ephemeralMode: "same command registry/reducers on a temp-dir store",
  legacyMode: "explicit legacy-worker-harness capability only",
});
export const HEADLESS_RAW_SEND_EXPECTED = Object.freeze({
  file: "webdemo/headless_session.mjs",
  baselineCallSites: 17,
  remainingInternalCallSites: 0,
});

// Mechanical snapshot of direct world.* mutations in webdemo/ui/playground.js.
// Counts exclude comments and include direct/nested assignments plus Set/Map/Array
// mutators. Keeping counts per top-level property makes an added site red even when
// it reuses an already-known property.
export const WORLD_WRITE_PROPERTY_COUNTS = frozenRecord({
  activeNodeForceActuations: 2,
  analyzeJob: 10,
  analyzeMarkSettling: 2,
  analyzeMarks: 2,
  analyzeResult: 4,
  analyzeSafeRelease: 2,
  analyzeScrubActive: 8,
  analyzeScrubDiagnostics: 4,
  analyzeScrubIndex: 7,
  analyzeStrainScale: 4,
  anchorRequestId: 3,
  anchorSignature: 2,
  annotations: 2,
  areaWeldBonds: 2,
  areaWeldFaceA: 7,
  areaWeldFaceB: 7,
  areaWeldFaces: 2,
  areaWeldMode: 1,
  areaWeldPending: 2,
  areaWeldPreview: 5,
  areaWeldSelectedBondId: 2,
  asideCollapsed: 1,
  asideWidth: 2,
  autoClip: 1,
  autoFit: 1,
  autoFitFillPercent: 2,
  axisRenderHeight: 1,
  axisRenderWidth: 1,
  bars: 1,
  cpBoxSelectRect: 4,
  cpCollapsed: 1,
  cpConnectLine: 4,
  cpEditAnchor: 7,
  cpEditAppliedNotice: 3,
  cpEditApplyRedoStack: 3,
  cpEditApplyUndoStack: 3,
  cpEditAssignment: 2,
  cpEditGhost: 11,
  cpEditMode: 2,
  cpEditState: 4,
  cpEditTool: 2,
  cpEnergyInset: 2,
  cpHeight: 1,
  cpLayerInset: 3,
  cpLayerView: 1,
  cpPreWeldPattern: 1,
  cpPreWeldPatternSource: 1,
  cpShowFacet: 2,
  cpShowK: 1,
  cpSnapOptions: 2,
  cpTx: 4,
  cpTy: 4,
  cpView: 2,
  cpWeldedReadModel: 1,
  cpWidth: 3,
  cpZoom: 3,
  detachSoftSpringAfterWeldLoad: 2,
  diff: 12,
  dragging: 13,
  driveBackend: 4,
  driveEdgeHistory: 2,
  driveEdgeSig: 1,
  editBatchLabel: 2,
  energyCurve: 1,
  energyCurvePending: 2,
  energyCurveRequestId: 1,
  energyCurveSignature: 1,
  energyCurveTimer: 1,
  energyElementMax: 2,
  energyMax: 1,
  energyMode: 3,
  exportRequestId: 1,
  exportRequests: 3,
  faceAppearance: 3,
  fitScale: 1,
  flatFoldDoc: 2,
  flipHighlight: 1,
  foldEnergy: 5,
  foldEnergyMode: 1,
  foldWeld: 8,
  foldWeldActive: 8,
  foldWeldDeclaration: 2,
  foldWeldExplicitPairs: 11,
  foldWeldExplicitPairsIndependent: 4,
  foldWeldGapPreview: 2,
  foldWeldGapPreviewDirty: 3,
  foldWeldGapPreviewInputSignature: 2,
  foldWeldGapPreviewPending: 3,
  foldWeldGapPreviewPendingRequestId: 3,
  foldWeldGapPreviewRequestId: 2,
  foldWeldGapPreviewRequestedPositions: 2,
  foldWeldHoverPairIndex: 2,
  foldWeldNeedFrame: 3,
  foldWeldReqId: 1,
  foldWeldRestoreFoldProgress: 1,
  foldWeldView: 4,
  foldabilityColoring: 1,
  guideSignature: 3,
  hasFitted: 3,
  highlightGroups: 3,
  highlights: 3,
  hinges: 2,
  hoverId: 1,
  lastDeniedCommand: 1,
  lastDriveResult: 1,
  lastRenderTs: 3,
  lineBatches: 2,
  liveFoldCommitPending: 6,
  liveFoldController: 2,
  liveFoldLatestRequestId: 4,
  liveFoldPending: 12,
  liveFoldPreviewSettled: 6,
  liveFoldRequests: 4,
  loading: 3,
  loadingHadPriorModel: 3,
  loadingLabel: 1,
  loadingStalled: 2,
  manualRelaxDepth: 2,
  markerBaseSize: 2,
  markerSizeExplicit: 1,
  materialFoldAngleScale: 3,
  modelLoadGeneration: 1,
  modelSource: 3,
  moveAxis: 1,
  mvHighlight: 1,
  nodeAppearance: 1,
  nodeAwaitSettle: 3,
  nodeAxis: 2,
  nodeBatch: 3,
  nodeBranchBefore: 1,
  nodeHold: 10,
  nodes: 3,
  osLiveFoldDiagnostics: 2,
  osLiveFoldEligibility: 2,
  osLiveFoldError: 4,
  osLiveFoldFreshCommitPending: 7,
  osLiveFoldHold: 2,
  osLiveFoldLastFrame: 2,
  osLiveFoldPayload: 2,
  osLiveFoldPayloadEligible: 2,
  osLiveFoldTransform: 2,
  osOracle: 2,
  osOracleLoadedKey: 2,
  pattern: 3,
  pending: 44,
  pendingDrive: 2,
  pendingEmptyClick: 3,
  pinMenuNode: 2,
  pinVisible: 1,
  pingTab: 1,
  positions: 4,
  preWeldModelDoc: 1,
  preserveFoldProgressForWeldReset: 2,
  queuedDrive: 2,
  queuedSeamPatternEdits: 2,
  queuedSoftSpringContraction: 2,
  queuedSoftSpringTension: 2,
  queuedWeldPairFlips: 3,
  reapplyWeldAfterReset: 2,
  relaxStallObserved: 2,
  releaseQueuedAfterPending: 9,
  renderDirty: 4,
  renderDirtyReason: 1,
  renderFrames: 3,
  renderHeight: 1,
  renderTopologyKey: 1,
  renderWidth: 1,
  runtimeCommandRequests: 4,
  scale: 2,
  seamPatternTotal: 3,
  seamProgressHideTimer: 1,
  seamProposalApplied: 4,
  selectedId: 8,
  selectedIds: 8,
  selectionDrive: 3,
  selectionLog: 6,
  selfIntersectHighlightIds: 2,
  selfIntersections: 2,
  selfIntersectionsRequestId: 1,
  selfIntersectionsSettledPrev: 2,
  setTwinPush: 1,
  settleLastGradient: 3,
  settleLastMaxDelta: 4,
  settleLastReason: 5,
  settleStableFrames: 5,
  settled: 5,
  skippedRenderFrames: 1,
  snapActive: 7,
  snapAudioContext: 1,
  snapAutoCommit: 2,
  snapBaseEvents: 2,
  snapCommitted: 3,
  snapCurrentDh: 2,
  snapEvents: 4,
  snapFlashTimer: 1,
  snapForce: 2,
  snapH0: 2,
  snapIds: 2,
  snapKinkTimer: 1,
  snapLastDh: 2,
  snapLastE: 2,
  snapMuted: 1,
  snapPeakE: 2,
  softSpringHoverPairIndex: 3,
  softSpringLinesVisible: 1,
  softSpringPreferredTension: 1,
  softSpringPreviewVisible: 2,
  softSpringWarningSample: 4,
  softSpringWarnings: 2,
  solverStateWaiters: 3,
  span: 1,
  sphereVisible: 1,
  state: 7,
  stepPosts: 1,
  stiffnessFile: 2,
  stiffnessMismatch: 4,
  stiffnessSource: 4,
  storeProjectionSummary: 1,
  strainDiagState: 1,
  strainMode: 3,
  strainView: 2,
  twinConnected: 2,
  twinPushEnabled: 2,
  twinTabId: 1,
  twinUrl: 1,
  userAnchors: 5,
  vertexDiagnostics: 1,
  workerAuthorityAdvancePending: 2,
  workerAuthorityIdentity: 1,
  workerPosts: 1,
});
export const WORLD_WRITE_EXPECTED = Object.freeze({
  file: "webdemo/ui/playground.js",
  propertyCount: 230,
  siteCount: 688,
});

export function maskJavaScriptNonCode(source) {
  const input = String(source);
  const output = Array.from(input, (character) => character === "\n" ? "\n" : " ");
  let mode = "code";
  let quote = null;
  let regexCharacterClass = false;
  const templateExpressionDepth = [];
  const regexCanStartAt = (index) => {
    let previous = index - 1;
    while (previous >= 0 && /\s/.test(input[previous])) previous -= 1;
    if (previous < 0 || /[=(:,!&|?{}\[\];]/.test(input[previous])) return true;
    return /\b(?:return|case|throw|yield|await|else|do)\s*$/.test(input.slice(Math.max(0, previous - 12), index));
  };
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    const next = input[index + 1];
    if (mode === "line-comment") {
      if (character === "\n") mode = "code";
      continue;
    }
    if (mode === "block-comment") {
      if (character === "*" && next === "/") { index += 1; mode = "code"; }
      continue;
    }
    if (mode === "string") {
      if (character === "\\") { index += 1; continue; }
      if (character === quote) { mode = "code"; quote = null; }
      continue;
    }
    if (mode === "regex") {
      if (character === "\\") { index += 1; continue; }
      if (character === "[") { regexCharacterClass = true; continue; }
      if (character === "]") { regexCharacterClass = false; continue; }
      if (character === "/" && !regexCharacterClass) { mode = "code"; }
      continue;
    }
    if (mode === "template") {
      if (character === "\\") { index += 1; continue; }
      if (character === "`") { mode = "code"; continue; }
      if (character === "$" && next === "{") {
        templateExpressionDepth.push(1);
        index += 1;
        mode = "code";
      }
      continue;
    }
    if (character === "/" && next === "/") { index += 1; mode = "line-comment"; continue; }
    if (character === "/" && next === "*") { index += 1; mode = "block-comment"; continue; }
    if (character === "/" && regexCanStartAt(index)) { mode = "regex"; regexCharacterClass = false; continue; }
    if (character === "'" || character === "\"") { quote = character; mode = "string"; continue; }
    if (character === "`") { mode = "template"; continue; }
    if (templateExpressionDepth.length) {
      if (character === "{") templateExpressionDepth[templateExpressionDepth.length - 1] += 1;
      if (character === "}") {
        templateExpressionDepth[templateExpressionDepth.length - 1] -= 1;
        if (templateExpressionDepth.at(-1) === 0) {
          templateExpressionDepth.pop();
          mode = "template";
          continue;
        }
      }
    }
    output[index] = character;
  }
  return output.join("");
}

export function scanWorldWriteSites(source) {
  const counts = {};
  const code = maskJavaScriptNonCode(source);
  const chain = String.raw`(?:(?:\??\.[A-Za-z_$][A-Za-z0-9_$]*)|\[[^\]]+\])*`;
  const operator = String.raw`(?:\*\*=|&&=|\|\|=|\?\?=|>>>=|<<=|>>=|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|=(?!=|>)|\+\+|--)`;
  const identifier = String.raw`[A-Za-z_$][A-Za-z0-9_$]*`;
  const aliasDeclarations = [...code.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+(${identifier})\s*=\s*(${identifier})\s*(?=;|,|\n|$)`, "g"))];
  const roots = new Set(["world"]);
  const trackedAliasRanges = [];
  let foundAlias = true;
  while (foundAlias) {
    foundAlias = false;
    for (const declaration of aliasDeclarations) {
      const [, alias, sourceRoot] = declaration;
      if (!roots.has(sourceRoot) || roots.has(alias)) continue;
      roots.add(alias);
      trackedAliasRanges.push([declaration.index, declaration.index + declaration[0].length]);
      foundAlias = true;
    }
  }
  const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mutations = [];
  for (const root of roots) {
    const escapedRoot = escapeRegex(root);
    mutations.push(
      new RegExp(String.raw`\b${escapedRoot}\.(${identifier})${chain}\s*${operator}`, "g"),
      new RegExp(String.raw`\b${escapedRoot}\s*\[[^\]]+\]${chain}\s*${operator}`, "g"),
      new RegExp(String.raw`\b${escapedRoot}\.(${identifier})${chain}\.(?:push|pop|shift|unshift|splice|sort|reverse|set|delete|clear|add)\s*\(`, "g"),
      new RegExp(String.raw`\b${escapedRoot}\s*\[[^\]]+\]${chain}\.(?:push|pop|shift|unshift|splice|sort|reverse|set|delete|clear|add)\s*\(`, "g"),
      new RegExp(String.raw`\bdelete\s+${escapedRoot}\.(${identifier})`, "g"),
      new RegExp(String.raw`\bdelete\s+${escapedRoot}\s*\[[^\]]+\]`, "g"),
      new RegExp(String.raw`\b(?:Object\.(?:assign|defineProperty|defineProperties)|Reflect\.set)\s*\(\s*${escapedRoot}\.(${identifier})`, "g"),
      new RegExp(String.raw`\b(?:Object\.(?:assign|defineProperty|defineProperties)|Reflect\.set)\s*\(\s*${escapedRoot}\s*\[[^\]]+\]`, "g"),
    );
  }
  for (const mutation of mutations) {
    for (const match of code.matchAll(mutation)) {
      const property = match[1] || "<computed>";
      counts[property] = (counts[property] || 0) + 1;
    }
  }
  const aliasSafeCode = Array.from(code);
  for (const [start, end] of trackedAliasRanges) {
    for (let index = start; index < end; index += 1) aliasSafeCode[index] = aliasSafeCode[index] === "\n" ? "\n" : " ";
  }
  const rootDeclaration = /\b(?:const|let|var)\s+world\s*=/g;
  for (const match of code.matchAll(rootDeclaration)) {
    for (let index = match.index; index < match.index + match[0].length; index += 1) aliasSafeCode[index] = " ";
  }
  const aliasSafeText = aliasSafeCode.join("");
  for (const root of roots) {
    const bareUse = new RegExp(String.raw`\b${escapeRegex(root)}\b(?!\s*(?:\?\.|\.|\[))`, "g");
    if (bareUse.test(aliasSafeText)) {
      const error = new Error(`world alias ${root} escapes lexical inventory tracking`);
      error.code = "world_alias_escape";
      throw error;
    }
  }
  return Object.freeze(Object.fromEntries(Object.entries(counts).sort(([left], [right]) => left.localeCompare(right))));
}

const WORLD_WRITE_DENY_PROPERTIES = new Set([
  "cpPreWeldPattern",
  "cpPreWeldPatternSource",
  "flatFoldDoc",
  "foldWeldDeclaration",
  "foldWeldExplicitPairs",
  "foldWeldExplicitPairsIndependent",
  "osLiveFoldPayload",
  "pattern",
  "preWeldModelDoc",
  "userAnchors"
]);

export function worldWriteMigrationClass(property) {
  if (!Object.prototype.hasOwnProperty.call(WORLD_WRITE_PROPERTY_COUNTS, property)) return null;
  return WORLD_WRITE_DENY_PROPERTIES.has(property) ? "deny" : "runtime-only";
}

export function migrationManifestSummary() {
  const count = (record, classification) => Object.values(record).filter((value) => value === classification).length;
  return Object.freeze({
    playgroundApi: Object.freeze({
      total: Object.keys(PLAYGROUND_API_MIGRATION).length,
      dispatch: count(PLAYGROUND_API_MIGRATION, "dispatch"),
      runtimeOnly: count(PLAYGROUND_API_MIGRATION, "runtime-only"),
      deny: count(PLAYGROUND_API_MIGRATION, "deny"),
    }),
    workerMessages: Object.freeze({
      total: Object.keys(WORKER_MESSAGE_MIGRATION).length,
      runtimeOnly: count(WORKER_MESSAGE_MIGRATION, "runtime-only"),
      deny: count(WORKER_MESSAGE_MIGRATION, "deny"),
    }),
    worldWrites: Object.freeze({
      properties: WORLD_WRITE_EXPECTED.propertyCount,
      sites: WORLD_WRITE_EXPECTED.siteCount,
      denyProperties: [...WORLD_WRITE_DENY_PROPERTIES].filter((property) => property in WORLD_WRITE_PROPERTY_COUNTS).length,
      runtimeOnlyProperties: Object.keys(WORLD_WRITE_PROPERTY_COUNTS).filter((property) => !WORLD_WRITE_DENY_PROPERTIES.has(property)).length,
    }),
  });
}

for (const [surface, record] of [["playgroundAPI", PLAYGROUND_API_MIGRATION], ["worker", WORKER_MESSAGE_MIGRATION]]) {
  for (const [name, classification] of Object.entries(record)) {
    if (!WRITE_MIGRATION_CLASSES.includes(classification)) {
      throw new Error(`invalid migration classification for ${surface} ${name}: ${classification}`);
    }
  }
}
for (const property of Object.keys(WORLD_WRITE_PROPERTY_COUNTS)) {
  if (!worldWriteMigrationClass(property)) throw new Error(`unclassified world write property: ${property}`);
}
