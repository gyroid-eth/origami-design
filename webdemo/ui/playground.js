import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { computeFlatFoldLayout } from "../flatfold_layers.js";
import { makeMiuraSheet } from "../sheetgen.js";
import { LiveFoldController } from "../live_fold_controller.mjs";
import { buildModelLibrary, findLibraryModel, presetLibraryModels } from "../model_library.mjs";
import { createOrigamiSimulatorOracle } from "../os_oracle/oracle.mjs";
import {
  canonicalModelWithRuntimeRestSchedule,
  liveHingeRowsForPositions,
  stateWithLiveHingeDiagnostics,
  stateWithLiveStrainDiagnostics,
  wrappedDegDiff,
} from "../playground_live_hinges.js";
import { playgroundExportFileName, serializePlaygroundExport } from "../playground_export.js";
import { buildCreasePatternPrintDocument, creasePatternPrintFileName, openCreasePatternPrintPage } from "../playground_print.js";
import { cpSelectableGeometry } from "../cp_selection_model.js";
import { workerMessageClearsSettled } from "../worker_message_protocol.js";
import {
  CP_EDIT_HISTORY_LIMIT,
  CpEditError,
  addCpCreaseLine,
  cloneCpEditState,
  composeCpSvg,
  cpEditVertexTolerance,
  constrainCpAxisPoint,
  constrainCpLineEndpoint,
  createCpEditState,
  decorateCpEditPayload,
  deleteCpLines,
  hitCpLine,
  hitCpVertex,
  moveCpVertex as moveCpVertexInState,
  normalizeCpSnapOptions,
  redoCpEdit as redoCpEditInState,
  revertCpEdits as revertCpEditState,
  setCpLineAssignments,
  snapCpPoint,
  undoCpEdit as undoCpEditInState,
} from "../playground_cp_edit.js";
import {
  WELDED_CP_READ_ONLY_REASON,
  projectWeldedCpReadModel,
} from "../welded_cp_read_model.js";
import {
  AreaWeldError,
  applyAreaWeld as applyAreaWeldCore,
  listAreaWeldFaces as listAreaWeldFacesCore,
  listAreaWelds as listAreaWeldsCore,
  previewAreaWeld as previewAreaWeldCore,
} from "../area_weld.mjs";
import {
  defaultProgressFromPlaygroundPayload,
  effectiveAnchors,
  foldPercentToFoldDepth,
  foldPercentToRestAngleDeg,
  normalizeFoldProgress,
  normalizeAnchors,
  normalizePinAxes,
  pinAxesLabel,
  pinAxesType,
} from "../playground_core.js";
import {
  adaptiveNodeHitRadius,
  applySelectionSet,
  canonicalEdgeId,
  canonicalFaceId,
  canonicalGazeLabel,
  canonicalizeIncomingId,
  canonicalNodeId,
  displayId,
  edgeKey,
  hitCreasePattern,
  normalizeIds,
  normalizeSelectionInput,
} from "../playground_selection.js";
import { osApplySimilarity, osComputeSimilarity } from "./os_similarity.js";
import { createPreviewCandidateController } from "./preview_candidate.js";
import { createLedgerPanel } from "./ledger_panel.js";
import { installPlaygroundWorkflows } from "./playground_workflows.js";
import { splitterDragMoved, splitterReleaseDecision } from "../splitter_drag.mjs";
import { createBrowserDocumentFacade } from "../store/browser_document_facade.mjs";
import { GESTURE_TUNING_PROVISIONAL } from "../store/gesture_session.mjs";
import { sameWorkerIdentity } from "../store/worker_authority.mjs";
import { PLAYGROUND_API_MIGRATION } from "../store/write_migration_manifest.mjs";
import { installStoreModeApiDenyGuards } from "../store/store_deny_observability.mjs";
import {
  canvas,
  axisCanvas,
  workbench,
  cpSplitter,
  cpCollapse,
  asideSplitter,
  asideCollapse,
  asideEl,
  cpPanel,
  pinMenu,
  pinMenuTitle,
  pinAxisChecks,
  moveMenu,
  moveMenuTitle,
  moveAxisButtons,
  moveStepInput,
  moveMinus,
  movePlus,
  moveRelease,
  edgeMenu,
  edgeMenuTitle,
  edgeFlip,
  edgeUndo,
  edgeRedo,
  edgeAngleInput,
  edgeAngleApply,
  cpCanvas,
  cpStatus,
  cpEditToggle,
  cpEditToolbar,
  cpEditApply,
  cpEditRevert,
  cpEditPenButtons,
  cpEditToolButtons,
  cpEditorSection,
  cpSnapVerticesToggle,
  cpSnapIntersectionsToggle,
  cpSnapEdgesToggle,
  cpSnapNormalsToggle,
  cpSnapAxisSelect,
  cpSnapRadiusSlider,
  cpSnapRadiusLabel,
  modelPreset,
  modelFile,
  exportJson,
  printCp,
  modelDrop,
  importPrompt,
  modelBadge,
  topologyBadge,
  foldabilityBadge,
  hingeResidualBadge,
  fabricationBadge,
  selfIntersectBadge,
  relaxStallBadge,
  heftBadge,
  facetToggle,
  foldabilityToggle,
  cpZoomReset,
  kLabelToggle,
  statusEl,
  energyValue,
  strainValue,
  perfValue,
  energyBar,
  energyFill,
  strainViewSelect,
  nodeVisToggle,
  pinVisToggle,
  markerSizeSlider,
  creaseToggle,
  creaseRow,
  energyToggle,
  layerToggle,
  foldEnergyToggle,
  residualMaxRow,
  axialClipRow,
  residualScale,
  axialScale,
  barScale,
  barClipRow,
  autoClipRow,
  energyScale,
  strainMidTick,
  strainMaxTick,
  axialMidTick,
  axialMaxTick,
  barMidTick,
  barMaxTick,
  energyMaxTick,
  themeToggle,
  uiScaleSlider,
  uiScaleLabel,
  snapSoundToggle,
  snapReplay,
  analyzeMarkAButton,
  analyzeMarkBButton,
  analyzeGoAButton,
  analyzeGoBButton,
  analyzeButton,
  analyzeAdvancedToggle,
  analyzeAdvanced,
  analyzeSaddleMethodSelect,
  analyzeGaugeModeSelect,
  analyzeChainHint,
  analyzeMethodUsed,
  analyzeCancelButton,
  analyzeProgress,
  analyzeProgressBar,
  analyzeProgressFill,
  analyzeProgressText,
  analyzePathWarning,
  analyzeCurve,
  analyzeCurveTooltip,
  analyzeScrub,
  analyzeScrubLabel,
  analyzeStatus,
  analyzeReadout,
  analyzeMarkAState,
  analyzeMarkBState,
  analyzeBarrierLabel,
  analyzeWellDeltaLabel,
  analyzePointLabel,
  analyzeBarrier,
  analyzeSaddle,
  analyzeWellDelta,
  analyzePoint,
  startInput,
  resetButton,
  foldLabel,
  foldMarker,
  pinReset,
  dragHint,
  recToggle,
  recOptionsToggle,
  recOptions,
  recSettingsChip,
  recSourceButtons,
  recFps,
  recSampleHz,
  recSessionName,
  recDownloadCopy,
  recElapsedRow,
  recElapsed,
  recStatus,
  agentStateEl,
  inputs,
} from "./elements.js";

const HEAVY_VERT_THRESHOLD = 3000; // matches os_model_manifest.json heavy_threshold_verts
let creaseRepresentationUI = "compliant";
const STATE_BRIDGE_URL = "http://localhost:8733/state";
const STATE_BRIDGE_DEBOUNCE_MS = 200;
let stateBridgeTimer = null;
let stateBridgePendingPayload = null;

const RENDER_PIXEL_RATIO_CAP = 1.5;
function cappedPixelRatio() {
  return Math.min(window.devicePixelRatio || 1, RENDER_PIXEL_RATIO_CAP);
}

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(cappedPixelRatio());
renderer.outputColorSpace = THREE.SRGBColorSpace;

// Package A (edge/gaze labels, Shuto実機フィードバック 2026-07-07): replaces the old
// THREE.Sprite + canvas-texture labels (see former makeDriveEdgeSprite/scaleLabelSprite)
// whose raster texture blurred and whose scale tracked MODEL-space size (so dolly-zoom
// made them balloon). CSS2DRenderer renders real DOM text at a fixed CSS-pixel size no
// matter the camera distance, and a translucent div background lets the geometry behind
// it stay visible instead of being fully occluded by an opaque canvas quad.
const labelRenderer = new CSS2DRenderer();
labelRenderer.domElement.style.position = "absolute";
labelRenderer.domElement.style.inset = "0";
labelRenderer.domElement.style.pointerEvents = "none";
labelRenderer.domElement.style.zIndex = "5";
document.getElementById("viewport3d").appendChild(labelRenderer.domElement);

const axisRenderer = new THREE.WebGLRenderer({ canvas: axisCanvas, antialias: true, alpha: true });
axisRenderer.setPixelRatio(cappedPixelRatio());
axisRenderer.outputColorSpace = THREE.SRGBColorSpace;
const axisScene = new THREE.Scene();
const axisCamera = new THREE.PerspectiveCamera(42, 1, 0.1, 10);
axisCamera.position.set(0, 0, 3.2);
const axisGroup = new THREE.Group();
axisScene.add(axisGroup);

function axisLabel(text, color) {
  const labelCanvas = document.createElement("canvas");
  labelCanvas.width = 64;
  labelCanvas.height = 64;
  const ctx = labelCanvas.getContext("2d");
  ctx.clearRect(0, 0, 64, 64);
  ctx.fillStyle = color;
  ctx.font = "700 34px ui-sans-serif, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 32, 32);
  const texture = new THREE.CanvasTexture(labelCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
  sprite.scale.set(0.26, 0.26, 0.26);
  return sprite;
}

function addAxis(direction, color, label) {
  const arrow = new THREE.ArrowHelper(direction.clone().normalize(), new THREE.Vector3(0, 0, 0), 0.92, color, 0.18, 0.08);
  axisGroup.add(arrow);
  const sprite = axisLabel(label, `#${color.toString(16).padStart(6, "0")}`);
  sprite.position.copy(direction.clone().normalize().multiplyScalar(1.12));
  axisGroup.add(sprite);
}

addAxis(new THREE.Vector3(1, 0, 0), 0xff5a54, "x");
addAxis(new THREE.Vector3(0, 1, 0), 0x51d88a, "y");
addAxis(new THREE.Vector3(0, 0, 1), 0x66a0ff, "z");

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 100);
// Canonical authored camera pose. Marker projection compensation is referenced
// to this same tuple so the historical 0.01..0.20 size vocabulary keeps its
// original appearance at the default view instead of depending on a sampled
// live-camera distance.
const DEFAULT_CAMERA_POSITION = Object.freeze([2.9, -4.2, 2.5]);
const DEFAULT_CAMERA_DISTANCE = Math.hypot(...DEFAULT_CAMERA_POSITION);
camera.position.fromArray(DEFAULT_CAMERA_POSITION);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.target.set(0, 0, 0);

scene.add(new THREE.HemisphereLight(0xffffff, 0x8fa098, 1.85));
const keyLight = new THREE.DirectionalLight(0xffffff, 2.35);
keyLight.position.set(3, -4, 5);
scene.add(keyLight);
// Washi backlight: warm fill from the far side so folded paper panels catch light
// on their back face (DoubleSide) and read as glowing translucent 和紙. Only
// visible in washi mode (strain view off) so it never skews the strain colormap —
// toggled by applyWashiMode().
const washiBackLight = new THREE.DirectionalLight(0xfff4e0, 1.5);
washiBackLight.position.set(-3.5, 4.5, -2.5);
washiBackLight.visible = false;
scene.add(washiBackLight);

// Studio environment (PMREM of a RoomEnvironment) purely so the glass/tracing-paper
// surface has real reflections + a background to refract — transmissive glass reads
// flat without one. Attached to the surface material's own .envMap (NOT
// scene.environment) so nodes/bars/lines keep their look; envMapIntensity is raised
// only in washi/glass mode (applyWashiMode) so it never skews the strain colormap.
const _pmrem = new THREE.PMREMGenerator(renderer);
const _studioEnv = _pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

const root = new THREE.Group();
scene.add(root);

const previewCandidateController = createPreviewCandidateController({
  THREE,
  root,
  camera,
  viewport: document.getElementById("viewport3d"),
  getCommittedCp: () => world.pattern,
  requestCpRedraw: () => drawCreasePattern(),
});

const surfaceGeometry = new THREE.BufferGeometry();
const surfaceMaterial = new THREE.MeshPhysicalMaterial({
  side: THREE.DoubleSide,
  vertexColors: true,
  roughness: 0.68,
  metalness: 0.02,
  transparent: false,
  opacity: 1.0,
  depthTest: false,
  depthWrite: false,
  polygonOffset: true,
  polygonOffsetFactor: 1,
  polygonOffsetUnits: 1,
  envMap: _studioEnv,
  envMapIntensity: 0,   // raised only in washi/glass mode (applyWashiMode)
  transmission: 0,      // real glass refraction, on only in washi/glass mode
});
surfaceMaterial.transparent = false;
surfaceMaterial.opacity = 1.0;
surfaceMaterial.side = THREE.DoubleSide;
surfaceMaterial.depthTest = false;
surfaceMaterial.depthWrite = false;
surfaceMaterial.needsUpdate = true;
const surfaceMesh = new THREE.Mesh(surfaceGeometry, surfaceMaterial);
surfaceMesh.frustumCulled = false;
surfaceMesh.renderOrder = 0;
root.add(surfaceMesh);

const barGroup = new THREE.Group();
const hingeGroup = new THREE.Group();
const nodeGroup = new THREE.Group();
const pinAxisGroup = new THREE.Group();
const guideGroup = new THREE.Group();
const weldGuideGroup = new THREE.Group();
const softSpringGuideGroup = new THREE.Group(); // msg 4297 INTEGRATION.md ss/pair 3D lines
const driveOverlayGroup = new THREE.Group();
const highlightOverlayGroup = new THREE.Group(); // ⑫ 共同注視: AI-driven pointing (highlight()/clearHighlights())
// Shuto要望 (2026-07-07): per-vertex Kawasaki/Maekawa foldability coloring. NOT an
// InstancedMesh — makeNodeBatch()'s own comment documents that per-instance color
// on InstancedMesh+MeshBasicMaterial silently fails to render on this three
// version/combination. THREE.Points with a plain per-VERTEX color attribute is a
// different (non-instanced) code path that this file's own ⑰ strain-view surface
// coloring already proves works, so this sidesteps the bug instead of fighting it.
const foldabilityGroup = new THREE.Group();
root.add(barGroup, hingeGroup, nodeGroup, pinAxisGroup, weldGuideGroup, softSpringGuideGroup, driveOverlayGroup, highlightOverlayGroup, foldabilityGroup);
scene.add(guideGroup);

const raycaster = new THREE.Raycaster();
raycaster.params.Line.threshold = 0.08;
// Package B (edge pick, Shuto実機フィードバック 2026-07-07): Line2/LineSegments2's own
// raycast is screen-space (adds this threshold, in CSS px, to material.linewidth — see
// LineSegments2.raycast in three/addons/lines/LineSegments2.js), so hit area scales with
// how fat the line actually renders and stays easy to hit at any zoom — unlike the old
// fixed 0.08 world-unit Line.threshold above, which only ever covered plain THREE.Line
// objects (leader lines, pin axes) and never adapted to camera distance.
raycaster.params.Line2 = { threshold: 6 };
const pointer = new THREE.Vector2();
const twinCommandChannelState = {
  mode: "longpoll",
  lastPollAt: null,
  lastCommandAt: null,
  consecutiveErrors: 0,
  pendingWait: false,
};
function twinCommandChannelSnapshot() {
  return { ...twinCommandChannelState };
}
const world = {
  state: null,
  positions: [],
  bars: [],
  hinges: [],
  nodes: [],
  lineBatches: [],
  renderTopologyKey: null,
  nodeBatch: null,
  strainMode: false,
  // ⑰ strain view two-way split: "off" | "axial" | "residual". strainMode stays
  // a plain boolean derived from this (strainView !== "off") so the existing
  // hinge/crease line opacity code (which only asked "is a strain view active",
  // not which one) keeps working unchanged.
  // ㉕ (Shuto直接要望 id 4198): default to axial so a fresh session shows the
  // strain color immediately instead of a flat/uncolored surface every time.
  strainView: "off",
  energyMode: false,
  foldEnergy: new Map(),
  foldEnergyMode: false,
  analyzeMarks: { A: null, B: null },
  analyzeResult: null,
  analyzeJob: null,
  analyzeScrubIndex: null,
  analyzeScrubActive: false,
  analyzeScrubDiagnostics: new Map(),
  analyzeStrainScale: null,
  analyzeMarkSettling: false,
  analyzeSafeRelease: null,
  solverStateWaiters: [],
  releaseQueuedAfterPending: false,
  pending: false,
  anchorRequestId: 0,
  energyMax: 1.0e-8,
  energyElementMax: 1.0e-8,
  energyCurve: null,
  energyCurvePending: false,
  energyCurveRequestId: 0,
  energyCurveSignature: "",
  energyCurveTimer: null,
  dragging: null,
  selectionDrive: null,
  pattern: null,
  vertexDiagnostics: [],
  // PLAN_self_intersection_contact P3: {count, pairs} from the last worker-side
  // tri-tri check, or null before the first check has landed. Fired on the
  // world.settled RISING EDGE, polled from the animate() render loop -- NOT from
  // applyState() alone, because several code paths (applyOsOracleFrame's OS-live-fold
  // frame commit, applyAnalyzeScrubState's scrub) set world.settled=true directly and
  // never call applyState/the normal worker relax-step handler (msg re: huffmanExtrudedBoxes
  // false-negative bug, 2026-07-09). Polling the shared world.settled flag from the one
  // render loop that already observes every one of these paths is more robust than
  // hooking each mutation site individually. Also fires on model load (topologyChanged
  // in applyState). Never every relax step / every rAF frame -- see
  // requestSelfIntersectionCheck.
  selfIntersections: null,
  selfIntersectionsRequestId: 0,
  selfIntersectionsSettledPrev: false,
  // ids most recently highlighted by clicking #selfIntersectBadge -- tracked so the
  // count-drops-to-0 / model-reload auto-clear only removes THESE ids, not any
  // unrelated highlight() the user/AI may have set independently.
  selfIntersectHighlightIds: [],
  cpView: null,
  cpLayerInset: null,
  cpEnergyInset: null,
  cpShowFacet: false,
  // Shuto要望 (2026-07-09): 3D M/V crease highlight は show/hide + 太さ + 不透明度を
  // ライブ調整できる。width は px（LineMaterial linewidth, mountain/valley 既定 4）、
  // opacity は per-vertex alpha に掛かる global 乗数（applyMvHighlight）。
  mvHighlight: { visible: true, width: 2.5, opacity: 0.7 },
  // Shuto要望 (2026-07-09): auto-fit the active strain view's clip to the model's
  // current strain distribution (p98) each frame so the colormap spans the real range.
  autoClip: false,
  // Shuto要望 (2026-07-09): general face appearance — opacity (fade faces so bar/edge
  // colours read through them) and a flat mono colour that replaces the height/strain
  // face colormap (which competes with bar-strain colours when focusing on bars).
  // washi: warm-paper (和紙) surface look for the plain view (strain view off), the
  // default 3D appearance. Turn Flat faces on to override it with a mono colour.
  faceAppearance: { opacity: 0.75, flat: false, color: "#4e6373", washi: true,
    // Glass look (strain view off): transmission = see-through, reflection =
    // env-map + clearcoat gloss, roughness = frost. Live-tunable in the View panel.
    glass: { transmission: 0.9, reflection: 0.1, roughness: 0.55, color: "#bcd4d6" } },
  // Shuto要望 (2026-07-09): node marker colour + opacity. Its material is separate from
  // the surface/line materials (so face/M-V opacity never touched node opacity — the
  // perceived change was just faded faces revealing nodes). Per-instance colour doesn't
  // render on this three build (see makeNodeBatch), so we use a flat material colour
  // (vertexColors off); selection stays distinguished by marker SIZE, not hue.
  nodeAppearance: { opacity: 0.6, color: "#dbf556" },
  // Shuto要望 (2026-07-09): flip highlight — mark creases whose LIVE dihedral sign
  // (energyDiagnostics.hinges[].thetaDeg) is opposite their scheduled rest sign
  // (restDeg) on the CP, lemon. This is the honest primitive: "flipped crease",
  // NOT "snap" (a flip only MEANS a snap for the miura+local-non-developable type;
  // regular bistability also flips). deadbandDeg skips near-flat/smoothed creases.
  flipHighlight: { visible: true, deadbandDeg: 15 },
  // Shuto要望 (2026-07-09): differential (Δ dihedral) analyzer. Mark a reference config, then
  // as the model deforms, colour every crease on the CP AND 3D by |Δθ| = |current − reference|
  // (magnitude of dihedral change), revealing where the snap moved creases. The global
  // axial-dominated residual cancels in the difference (it's in the reference too). autoClip
  // fits the colour scale to the live |Δθ| p98.
  diff: { active: false, referenceByEdge: null, refLabel: "", clipDeg: 60, autoClip: true },
  // Shuto要望 (2026-07-07): foldability コーディングが常時レイヤーになった今、全頂点
  // 常時 K 数値ラベルは冗長・cluttering。色分けを既定 ON・数値ラベルを既定 OFF に
  // 反転し、K 数値は on-demand（選択/hover の foldabilityBadge、または violation
  // 頂点だけの控えめラベル）に格下げする。
  cpShowK: false,
  foldabilityColoring: true,
  cpZoom: 1,
  cpTx: 0,
  cpTy: 0,
  cpBoxSelectRect: null, // {x0,y0,x1,y1} canvas px, live while shift-dragging (msg 4250)
  cpConnectLine: null, // {x0,y0,x1,y1} canvas px, live while alt-dragging (declare mode)
  cpEditMode: false,
  cpEditState: null,
  cpEditTool: "add",
  cpEditAssignment: "M",
  cpSnapOptions: normalizeCpSnapOptions(),
  cpEditAnchor: null,
  cpEditGhost: null,
  cpEditAppliedNotice: null,
  cpEditApplyUndoStack: [],
  cpEditApplyRedoStack: [],
  cpLayerView: false,
  cpHeight: null,
  hoverId: null,
  selectedId: null,
  selectedIds: new Set(),
  selectionLog: [],
  foldWeldDeclaration: null,
  foldWeldGapPreview: null,
  foldWeldGapPreviewPending: false,
  foldWeldGapPreviewDirty: false,
  foldWeldGapPreviewRequestId: 0,
  foldWeldGapPreviewPendingRequestId: null,
  foldWeldGapPreviewRequestedPositions: null,
  foldWeldGapPreviewInputSignature: null,
  foldWeldExplicitPairs: [],
  areaWeldMode: "edges",
  areaWeldFaces: [],
  areaWeldFaceA: null,
  areaWeldFaceB: null,
  areaWeldPreview: null,
  areaWeldBonds: [],
  areaWeldSelectedBondId: null,
  areaWeldPending: false,
  modelLoadGeneration: 0,
  activeNodeForceActuations: new Map(),
  highlights: new Map(),
  highlightGroups: [], // [{ids, color, label}] — one label per highlight() call, not per id
  annotations: new Map(),
  userAnchors: null,
  pinMenuNode: null,
  anchorSignature: "",
  guideSignature: "",
  flatFoldDoc: null,
  modelSource: "sheet",
  stiffnessSource: "user",
  stiffnessFile: null,
  stiffnessMismatch: false,
  materialFoldAngleScale: 1,
  osLiveFoldEnabled: globalThis.__ORIGAMI_OS_LIVE_FOLD__ !== false,
  osOracle: null,
  osOracleLoadedKey: null,
  osLiveFoldTransform: null,
  osLiveFoldHold: false,
  osLiveFoldPayload: null,
  osLiveFoldPayloadEligible: false,
  osLiveFoldEligibility: null,
  osLiveFoldLastFrame: null,
  osLiveFoldError: null,
  osLiveFoldDiagnostics: null,
  osLiveFoldTestRequestId: 0,
  osLiveFoldFreshCommitPending: false,
  snapEvents: [],
  snapIds: new Set(),
  snapMuted: false,
  snapAudioContext: null,
  snapKinkTimer: null,
  snapFlashTimer: null,
  cpCollapsed: false,
  cpWidth: null,
  asideCollapsed: false,
  asideWidth: null,
  moveAxis: 2,
  center: new THREE.Vector3(),
  scale: 1,
  span: 1,
  // (BraveGuericke) Auto-fit view: ON (default) re-normalizes the model against the
  // live camera frustum every frame (updateBounds). OFF freezes the fitted transform so a
  // folding model visibly shrinks at constant scale (compact fold vs blown-up crumple
  // become distinguishable). hasFitted forces one fit on the first frame of a new model
  // even when auto-fit is OFF.
  autoFit: true,
  autoFitFillPercent: 84,
  hasFitted: false,
  fitScale: 1,
  fitCenter: new THREE.Vector3(),
  exportRequests: new Map(),
  exportRequestId: 0,
  markerBaseSize: 0.066,
  // False until the user/API/saved-view explicitly chooses a marker size. Auto
  // sizing may seed the untouched default for a new topology, but must never
  // overwrite an authored View choice afterwards.
  markerSizeExplicit: false,
  // ㉕ (Shuto直接要望 id 4198): default to visible — node markers were opt-in
  // every session, which was the friction being reported.
  sphereVisible: true,
  pinVisible: true,
  settled: false,
  settleStableFrames: 0,
  settleLastMaxDelta: Infinity,
  settleLastGradient: Infinity,
  settleLastReason: "boot",
  manualRelaxDepth: 0,
  relaxStallObserved: false,
  stepPosts: 0,
  workerPosts: 0,
  renderDirty: true,
  renderDirtyReason: "boot",
  renderFrames: 0,
  skippedRenderFrames: 0,
  renderWidth: 0,
  renderHeight: 0,
  axisRenderWidth: 0,
  axisRenderHeight: 0,
  lastRenderTs: 0,
  liveFoldController: null,
  liveFoldRequests: new Map(),
  liveFoldLatestRequestId: null,
  liveFoldPending: false,
  liveFoldCommitPending: false,
  liveFoldPreviewSettled: false,
  workerAuthorityIdentity: null,
  workerAuthorityAdvancePending: false,
  storeProjectionSummary: null,
  lastDeniedCommand: null,
  runtimeCommandRequests: new Map(),
};
const BROWSER_STORE_MODE = (() => {
  try { return new URLSearchParams(location.search).get("storeMode") === "1"; }
  catch { return false; }
})();
let browserDocumentFacadePromise = null;

function browserStoreIdentifier(prefix) {
  const uuid = globalThis.crypto?.randomUUID?.()?.replaceAll("-", "")
    || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${uuid}`;
}

function browserStoreSessionValue(storage, key, fallback) {
  try {
    const current = storage.getItem(key);
    if (current) return current;
    storage.setItem(key, fallback);
  } catch {}
  return fallback;
}

function browserStoreIdentity() {
  const params = new URLSearchParams(location.search);
  const defaultDocId = browserStoreSessionValue(sessionStorage, "origami-store-doc-id", browserStoreIdentifier("doc_browser"));
  const docId = params.get("docId") || defaultDocId;
  const machineEpoch = browserStoreSessionValue(localStorage, `origami-store-epoch:${docId}`, browserStoreIdentifier("epoch_browser"));
  const tabId = browserStoreSessionValue(sessionStorage, "origami-twin-tab-id", browserStoreIdentifier("tab"));
  return { docId, machineEpoch, tabId };
}

function ensureBrowserDocumentFacade() {
  if (!BROWSER_STORE_MODE) return Promise.reject(new Error("browser store mode is not enabled"));
  if (!browserDocumentFacadePromise) {
    browserDocumentFacadePromise = (async () => {
      const facade = createBrowserDocumentFacade({
        baseUrl: resolveTwinUrl(),
        ...browserStoreIdentity(),
      });
      await facade.connect();
      return facade;
    })().catch((error) => {
      browserDocumentFacadePromise = null;
      throw error;
    });
  }
  return browserDocumentFacadePromise;
}

async function loadPlaygroundPayloadThroughStore(payload, label = payload?.name || "store model", options = {}) {
  const facade = await ensureBrowserDocumentFacade();
  const committed = await facade.importDocument(payload);
  activateWorkerCommittedProjection(committed.projection);
  loadPlaygroundPayload(committed.projection.document, label, { ...options, compiledProjection: true });
  return true;
}

async function applyParamsThroughStore(partial = {}) {
  const facade = await ensureBrowserDocumentFacade();
  const committed = await facade.setParameters(partial);
  activateWorkerCommittedProjection(committed.projection);
  return applyParams(partial);
}

async function moveVertexThroughStore(vertexId, direction, amount, options = {}) {
  const facade = await ensureBrowserDocumentFacade();
  const committed = await facade.dispatch("org.origami.geometry.vertex.move", {
    vertexId: String(vertexId),
    direction: Array.from(direction || []),
    amount: Number(amount),
    space: options.space || "document",
    ...(options.preconditionPosition ? { preconditionPosition: Array.from(options.preconditionPosition) } : {}),
  }, { clientRequestId: options.clientRequestId });
  activateWorkerCommittedProjection(committed.projection);
  loadPlaygroundPayload(committed.projection.document, committed.projection.document.name || "moved document", { compiledProjection: true });
  return committed;
}

async function vertexMoveGestureThroughStore(action, payload = {}) {
  const facade = await ensureBrowserDocumentFacade();
  if (action === "begin") {
    return facade.beginGesture("org.origami.geometry.vertex.move", payload.args || {}, {
      coalesceKey: payload.coalesceKey,
      maxLifetimeMs: payload.maxLifetimeMs ?? GESTURE_TUNING_PROVISIONAL.maxLifetimeMs,
    });
  }
  if (action === "update") return facade.updateGesture(payload.gestureId, payload.args || {}, { coalesceKey: payload.coalesceKey });
  if (action === "cancel") return facade.cancelGesture(payload.gestureId, payload.reason || "cancel");
  if (action === "commit") {
    const committed = await facade.commitGesture(payload.gestureId, { clientRequestId: payload.clientRequestId });
    activateWorkerCommittedProjection(committed.result.projection);
    loadPlaygroundPayload(committed.result.projection.document, committed.result.projection.document.name || "moved document", { compiledProjection: true });
    return committed;
  }
  throw new Error(`unknown vertex move gesture action: ${action}`);
}

function runtimeCommandId(prefix) {
  return browserStoreIdentifier(prefix);
}

function runtimeCommandError(code, message, detail = {}) {
  const error = new Error(message);
  error.name = "RuntimeCommandError";
  error.code = code;
  Object.assign(error, detail);
  return error;
}

function rejectRuntimeCommandRequests(code, message, detail = {}) {
  for (const [clientRequestId, pending] of world.runtimeCommandRequests.entries()) {
    pending.reject(runtimeCommandError(code, message, {
      ...detail,
      clientRequestId,
      commandId: pending.commandId,
    }));
  }
  world.runtimeCommandRequests.clear();
}

function dispatchBrowserRuntimeCommand(commandId, args) {
  if (!BROWSER_STORE_MODE || !world.workerAuthorityIdentity) return Promise.reject(new Error("runtime command requires an active store-mode projection"));
  const clientRequestId = String(args.clientRequestId || runtimeCommandId("runtime_req"));
  if (world.runtimeCommandRequests.has(clientRequestId)) {
    return Promise.reject(runtimeCommandError(
      "runtime_request_in_flight",
      `runtime request ${clientRequestId} is already in flight`,
      { clientRequestId, commandId },
    ));
  }
  const normalizedArgs = { ...args, clientRequestId };
  const type = commandId.endsWith(".release") ? "release" : "drag";
  const context = {
    sessionId: browserStoreIdentity().tabId,
    modeGeneration: world.workerAuthorityIdentity.modeGeneration,
  };
  return new Promise((resolve, reject) => {
    world.runtimeCommandRequests.set(clientRequestId, { resolve, reject, commandId });
    worker.postMessage(messageWithCurrentSolverSeed({
      type,
      iterations: normalizedArgs.iterations,
      runtimeCommand: { commandId, args: normalizedArgs, context },
    }));
  });
}

// The runtime command's response carries the AUTHORITATIVE active-actuation
// list (runtime.active) straight from the server-side registry — mirror it
// into world.activeNodeForceActuations rather than inferring "held" from
// world.runtimeCommandRequests (which only tracks the in-flight round-trip
// and is already empty by the time a 'hold' mode force has been acked, so a
// held force was invisible to assertAreaWeldSnapshotSafe — LoyalEdison review
// msg 4335, confirmed live: removeAreaWeld succeeded under an active hold).
function captureActiveNodeForceActuations(result) {
  if (Array.isArray(result?.runtime?.active)) {
    world.activeNodeForceActuations = new Map(result.runtime.active.map((entry) => [String(entry.actuationId), entry]));
  }
  return result;
}

function applyNodeForceThroughStore(options = {}) {
  return dispatchBrowserRuntimeCommand("org.origami.sim.node.force.apply", {
    nodeId: String(options.nodeId),
    direction: Array.from(options.direction || []),
    magnitude: Number(options.magnitude),
    space: options.space || "world",
    mode: options.mode || "impulse",
    termination: options.termination || (options.mode === "hold" ? { kind: "explicit-release" } : { kind: "solver-steps", steps: 1 }),
    actuationId: String(options.actuationId || runtimeCommandId("actuation")),
    clientRequestId: String(options.clientRequestId || runtimeCommandId("runtime_req")),
    iterations: Math.max(1, Math.floor(Number(options.iterations) || Number(inputs.iter.value) || 1)),
  }).then(captureActiveNodeForceActuations);
}

function releaseNodeForceThroughStore(options = {}) {
  return dispatchBrowserRuntimeCommand("org.origami.sim.node.force.release", {
    actuationId: String(options.actuationId),
    clientRequestId: String(options.clientRequestId || runtimeCommandId("runtime_req")),
    iterations: Math.max(1, Math.floor(Number(options.iterations) || Number(inputs.iter.value) * 2 || 1)),
  }).then((result) => {
    captureActiveNodeForceActuations(result);
    world.activeNodeForceActuations.delete(String(options.actuationId));
    return result;
  });
}

window.addEventListener("blur", () => {
  if (!browserDocumentFacadePromise) return;
  browserDocumentFacadePromise.then((facade) => facade.cancelAllGestures("window-blur")).catch(() => {});
});

function markSoftSpringDetachAfterWeldLoad() {
  if (world.state?.softSpring?.attached) world.detachSoftSpringAfterWeldLoad = true;
}

async function commitTopologyWeldThroughStore(proposal, stageB) {
  const facade = await ensureBrowserDocumentFacade();
  const committed = await facade.dispatch(
    "org.origami.topology.weld.apply",
    {
      directedPairs: JSON.parse(JSON.stringify(proposal.directedPairs || [])),
      options: JSON.parse(JSON.stringify(proposal.options || {})),
    },
  );
  activateWorkerCommittedProjection(committed.projection);
  clearWeldDeclaration({ silent: true });
  markSoftSpringDetachAfterWeldLoad();
  const residualNote = stageB.converged === false
    ? `low residual, strict convergence not reached; max residual ${fwFmt(Number(stageB.maxResidualDeg), 2)}°`
    : `Kabsch vs static = ${fwFmtSci(Number(stageB.kabschRelVsStatic))}`;
  setFoldWeldStatus(`closed ✓  ${residualNote} — weld committed to document revision ${committed.projection.identity.documentRevision}.`, "info");
  promoteWeldedModel(committed.projection.document, { compiledProjection: true });
  return committed;
}

function workerIdentityFromProjection(projection, modeGeneration) {
  const identity = projection?.identity;
  if (!identity?.docId || !identity?.machineEpoch || !identity?.documentHash) throw new Error("committed projection lacks worker identity");
  return Object.freeze({
    docId: identity.docId,
    machineEpoch: identity.machineEpoch,
    documentHash: identity.documentHash,
    modeGeneration: Number(modeGeneration),
  });
}

function activateWorkerCommittedProjection(projection) {
  const previous = world.workerAuthorityIdentity;
  const changedHead = previous && (previous.docId !== projection.identity.docId
    || previous.machineEpoch !== projection.identity.machineEpoch
    || previous.documentHash !== projection.identity.documentHash);
  const modeGeneration = Number(previous?.modeGeneration || 0) + (changedHead ? 1 : 0);
  if (changedHead) {
    rejectRuntimeCommandRequests(
      "runtime_generation_advanced",
      `runtime command cancelled because mode generation advanced to ${modeGeneration}`,
      {
        previousModeGeneration: Number(previous.modeGeneration),
        nextModeGeneration: modeGeneration,
      },
    );
  }
  world.workerAuthorityIdentity = workerIdentityFromProjection(projection, modeGeneration);
  world.workerAuthorityAdvancePending = true;
  if (changedHead && browserDocumentFacadePromise) {
    browserDocumentFacadePromise.then((facade) => facade.cancelAllGestures("mode-generation-advance")).catch(() => {});
  }
  world.storeProjectionSummary = Object.freeze({
    docId: projection.identity.docId,
    machineEpoch: projection.identity.machineEpoch,
    documentRevision: projection.identity.documentRevision,
    documentHash: projection.identity.documentHash,
    logSeq: projection.heads?.logHead?.logSeq ?? null,
    health: projection.health ? JSON.parse(JSON.stringify(projection.health)) : null,
  });
}

const WORKER_DENY_METHODS = Object.freeze({
  editEdge: "editEdge",
  exportDocument: "exportJson",
  setAnchors: "setNodeAnchor",
  undoEdit: "undo",
  redoEdit: "redo",
  loadModel: "loadModelPayload",
  rebuild: "applyParams",
});

function recordStoreDenial(method, code, detail = null) {
  world.lastDeniedCommand = Object.freeze({
    method,
    code,
    ts: new Date().toISOString(),
  });
  console.error(`[origami-store] ${method} denied: ${code}`, detail || {});
  return world.lastDeniedCommand;
}

function recordStoreWorkerDenial(errorState) {
  const method = WORKER_DENY_METHODS[errorState.commandType] || errorState.commandType || "worker";
  return recordStoreDenial(method, errorState.code || "worker_denied", errorState);
}
const SETTLE_GRADIENT_TOL = 1.0e-5;
const SETTLE_POSITION_REL_TOL = 1.0e-8;
const SETTLE_POSITION_ABS_TOL = 1.0e-9;
const SETTLE_STABLE_FRAMES = 2;
const ANALYZE_MARK_SETTLE_MIN_ITERATIONS = 500;
const ANALYZE_MARK_SETTLE_MAX_PASSES = 2;
const ANALYZE_MARK_SETTLE_REL_ENERGY_TOL = 1.0e-6;
const ANALYZE_MARK_SETTLE_ABS_ENERGY_TOL = 1.0e-5;
const ANALYZE_MARK_SETTLE_TIMEOUT_MS = 90000;
const ANALYZE_POLL_INTERVAL_MS = 900;
const ANALYZE_MAX_RUNTIME_MS = 30 * 60 * 1000;
const OS_LIVE_LOG_NAME = "[os-live-fold]";
const OS_LIVE_TIMEOUT_MS = 30000;
const OS_LIVE_PREVIEW_SUBSTEPS = 100;
const OS_LIVE_FINISH_SUBSTEPS = 300;
const OS_LIVE_TARGET_TOL = 0.001;
const OS_LIVE_INTERACTIVE_SETTLE_OPTIONS = Object.freeze({
  chunk: 100,
  maxSteps: 600,
  maxMs: 900,
  stretchTol: 0.008,
  residTol: 0.2,
});
const OS_LIVE_IMPORTED_SINGULAR_DEG = 150.0;
const OS_LIVE_IMPORTED_FLAT_TOL = 1.0e-3;
// (BraveGuericke) Max acceptable flat-fit residual (fraction of model diagonal)
// for the OS->model similarity. A clean unit-scale OS frame fits with ~0 residual;
// a large residual means the import distorted the mesh (not a pure similarity) and
// we must fail loud rather than render a sheared frame.
const OS_LIVE_TRANSFORM_MAX_RESID_FRAC = 0.02;
const OS_LIVE_REGIME = Object.freeze({
  axialStiffness: 20,
  creaseStiffness: 0.7,
  panelStiffness: 0.7,
  faceStiffness: 0.2,
  percentDamping: 0.45,
  numSteps: 100,
  integration: "Euler",
});
const OS_LIVE_SETTLE_OPTIONS = Object.freeze({
  chunk: 300,
  maxSteps: 60000,
  maxMs: 30000,
  stretchTol: 0.008,
  residTol: 0.2,
});
const lastCameraMatrixWorld = new THREE.Matrix4();
const lastCameraProjectionMatrix = new THREE.Matrix4();
let cameraSnapshotReady = false;

const REC_SETTINGS_KEY = "origami.playground.recorder.v1";
const REC_FPS_VALUES = [60, 30, 15, 5, 1];
const REC_SAMPLE_HZ_VALUES = [10, 5, 2, 1];
const REC_LIGHT_PARAM_KEYS = [
  "modelName", "creaseRepresentation", "foldProgress",
  "axialStiffness", "creaseStiffness", "facetStiffness",
  "rows", "cols", "angleDeg",
];
const REC_HEARTBEAT_MS = 20_000;
let recorderState = { active: false, settings: loadRecordingSettings() };

function closestChoice(value, choices, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return choices.includes(n) ? n : fallback;
}

function normalizeRecordingSource(value) {
  return value === "ui" ? "ui" : "3d";
}

function normalizeRecordingName(value) {
  return String(value || "").replace(/[^A-Za-z0-9]/g, "").slice(0, 32);
}

function normalizeRecordingSettings(input = {}) {
  const base = {
    source: "3d",
    fps: 30,
    sampleHz: 2,
    sessionName: "",
    downloadCopy: false,
  };
  const merged = { ...base, ...input };
  return {
    source: normalizeRecordingSource(merged.source),
    fps: closestChoice(merged.fps, REC_FPS_VALUES, base.fps),
    sampleHz: closestChoice(merged.sampleHz, REC_SAMPLE_HZ_VALUES, base.sampleHz),
    sessionName: normalizeRecordingName(merged.sessionName),
    downloadCopy: Boolean(merged.downloadCopy),
  };
}

function loadRecordingSettings() {
  try {
    const raw = localStorage.getItem(REC_SETTINGS_KEY);
    return normalizeRecordingSettings(raw ? JSON.parse(raw) : {});
  } catch {
    return normalizeRecordingSettings();
  }
}

function saveRecordingSettings(settings) {
  const clean = normalizeRecordingSettings(settings);
  try { localStorage.setItem(REC_SETTINGS_KEY, JSON.stringify(clean)); } catch {}
  recorderState.settings = clean;
  return clean;
}

function recordingSourceLabel(source) {
  return source === "ui" ? "UI" : "3D";
}

function recordingSettingsLabel(settings) {
  const clean = normalizeRecordingSettings(settings);
  return [
    `${recordingSourceLabel(clean.source)} · ${clean.fps}fps`,
    clean.sessionName || "",
    clean.downloadCopy ? "DL" : "",
  ].filter(Boolean).join(" · ");
}

function formatRecordingElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function recordingSessionId(date = new Date(), sessionName = "") {
  const p = (n) => String(n).padStart(2, "0");
  const base = `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}_ui_rec`;
  const cleanName = normalizeRecordingName(sessionName);
  return cleanName ? `${base}_${cleanName}` : base;
}

function recordingElapsedMs(state = recorderState) {
  return state?.startedPerf ? performance.now() - state.startedPerf : 0;
}

function recordingRunDir(sessionId) {
  return sessionId ? `runs/${sessionId}` : null;
}

function recordingVideoPath(sessionId) {
  return sessionId ? `${recordingRunDir(sessionId)}/session.webm` : null;
}

function recordingPublicState(state = recorderState) {
  const settings = normalizeRecordingSettings(state?.settings || {});
  const runDir = recordingRunDir(state?.sessionId);
  const videoPath = recordingVideoPath(state?.sessionId);
  return {
    active: Boolean(state?.active),
    sessionId: state?.sessionId || null,
    source: settings.source,
    fps: settings.fps,
    sampleHz: settings.sampleHz,
    sessionName: settings.sessionName,
    downloadCopy: settings.downloadCopy,
    elapsedMs: Math.round(recordingElapsedMs(state)),
    samples: state?.nSamples || 0,
    events: state?.nEvents || 0,
    runDir,
    video: state?.sessionId ? "session.webm" : null,
    videoPath,
    fullPath: state?.videoFile || null,
    videoFile: state?.videoFile || null,
    downloadedCopy: Boolean(state?.downloadedCopy),
    lastError: state?.lastError || null,
  };
}

function syncRecorderUi() {
  const state = recorderState || {};
  const settings = normalizeRecordingSettings(state.settings || {});
  const active = Boolean(state.active);
  if (recToggle) {
    recToggle.textContent = active ? "STOP" : "REC";
    recToggle.setAttribute("aria-pressed", String(active));
  }
  if (recElapsedRow) recElapsedRow.hidden = !active;
  if (recElapsed) recElapsed.textContent = formatRecordingElapsed(recordingElapsedMs(state));
  if (recSettingsChip) recSettingsChip.textContent = recordingSettingsLabel(settings);
  for (const button of recSourceButtons) {
    const source = normalizeRecordingSource(button.dataset.recSource);
    button.setAttribute("aria-pressed", String(source === settings.source));
  }
  if (recFps) recFps.value = String(settings.fps);
  if (recSampleHz) recSampleHz.value = String(settings.sampleHz);
  if (recSessionName && recSessionName.value !== settings.sessionName) recSessionName.value = settings.sessionName;
  if (recDownloadCopy) {
    recDownloadCopy.setAttribute("aria-pressed", String(settings.downloadCopy));
    recDownloadCopy.textContent = settings.downloadCopy ? "on" : "off";
  }
}

function setRecordingStatus(text, kind = "info", copyPath = "") {
  if (!recStatus) return;
  recStatus.textContent = text || "";
  recStatus.dataset.displayText = text || "";
  recStatus.classList.toggle("error", kind === "error");
  recStatus.classList.toggle("busy", kind === "busy");
  recStatus.classList.toggle("copyable", Boolean(copyPath));
  recStatus.dataset.copyPath = copyPath || "";
  recStatus.title = copyPath ? `Click to copy ${copyPath}` : "";
  if (copyPath) recStatus.tabIndex = 0;
  else recStatus.removeAttribute("tabindex");
}

function downloadRecordingCopy(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName || "session.webm";
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function preferredRecordingMime() {
  const candidates = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ];
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

async function recordingStreamFor(settings) {
  if (settings.source === "ui") {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error("Full UI recording requires navigator.mediaDevices.getDisplayMedia");
    }
    return navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: settings.fps },
      audio: false,
    });
  }
  if (typeof canvas.captureStream !== "function") {
    throw new Error("3D canvas recording requires canvas.captureStream");
  }
  return canvas.captureStream(settings.fps);
}

function canvasPngBlob() {
  return new Promise((resolveBlob, rejectBlob) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolveBlob(blob);
        else rejectBlob(new Error("canvas.toBlob returned empty"));
      }, "image/png");
    } catch (error) {
      rejectBlob(error);
    }
  });
}

async function uploadRecordingFile(sessionId, relPath, body, { append = false, contentType = "application/octet-stream" } = {}) {
  const url = new URL(`/recordings/${encodeURIComponent(sessionId)}/file`, resolveTwinUrl());
  url.searchParams.set("path", relPath);
  if (append) url.searchParams.set("append", "1");
  const headers = contentType ? { "Content-Type": contentType } : {};
  const res = await fetch(url, { method: "POST", headers, body });
  const text = await res.text();
  let data = null;
  try { data = text.trim() ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`recording upload failed ${res.status}: ${text}`);
  return data;
}

function trackRecordingUpload(state, promise) {
  const wrapped = Promise.resolve(promise).catch((error) => {
    state.lastError = error?.message || String(error);
    setRecordingStatus(`Recording upload error: ${state.lastError}`, "error");
  }).finally(() => state.pendingUploads.delete(wrapped));
  state.pendingUploads.add(wrapped);
  return wrapped;
}

async function flushRecordingUploads(state) {
  while (state.pendingUploads.size) {
    await Promise.allSettled(Array.from(state.pendingUploads));
  }
}

function appendRecordingJsonLine(state, relPath, row) {
  return trackRecordingUpload(state, uploadRecordingFile(
    state.sessionId,
    relPath,
    `${JSON.stringify(row)}\n`,
    { append: true, contentType: "application/jsonl; charset=utf-8" },
  ));
}

function uploadRecordingJson(state, relPath, value) {
  return uploadRecordingFile(
    state.sessionId,
    relPath,
    JSON.stringify(value, null, 2),
    { contentType: "application/json; charset=utf-8" },
  );
}

function lightRecordingParams(params = {}) {
  const out = {};
  for (const key of REC_LIGHT_PARAM_KEYS) {
    if (Object.prototype.hasOwnProperty.call(params, key)) out[key] = params[key];
  }
  return out;
}

function countBranchFlips(from, to) {
  if (typeof from !== "string" || typeof to !== "string" || from.length !== to.length) return null;
  let flips = 0;
  for (let i = 0; i < from.length; i += 1) if (from[i] !== to[i]) flips += 1;
  return flips;
}

function selectedRecordingRows(snapshot) {
  return Array.isArray(snapshot.selectedNodes) && snapshot.selectedNodes.length
    ? snapshot.selectedNodes
    : snapshot.selection;
}

function recordingFrameToken(frame, fallback) {
  return frame == null ? `sample${fallback}` : String(frame);
}

async function uploadRecordingPositions(state, tag, frame, positions) {
  const rel = `positions/${tag}_frame${recordingFrameToken(frame, state.nSamples)}.json`;
  await uploadRecordingFile(state.sessionId, rel, JSON.stringify(positions), {
    contentType: "application/json; charset=utf-8",
  });
  return rel;
}

async function uploadRecordingMeta(state, extra = {}) {
  const settings = normalizeRecordingSettings(state.settings || {});
  const meta = {
    tab: (() => { try { return sessionStorage.getItem("origami-twin-tab-id"); } catch { return null; } })(),
    base: resolveTwinUrl(),
    started_unix: state.startedUnix,
    interval_s: 1 / Math.max(settings.sampleHz, 1),
    heartbeat_s: REC_HEARTBEAT_MS / 1000,
    source: settings.source,
    fps: settings.fps,
    sampleHz: settings.sampleHz,
    sessionName: settings.sessionName,
    downloadCopy: settings.downloadCopy,
    source_tradeoff: settings.source === "ui"
      ? "Full UI uses getDisplayMedia for faithful pixels and requires the browser's share picker."
      : "3D records canvas.captureStream only; no picker, no side panels.",
    url: location.href,
    model: (() => { try { return modelBadge?.textContent?.trim() || null; } catch { return null; } })(),
    userAgent: navigator.userAgent,
    files: {
      samples: "samples.jsonl",
      events: "events.jsonl",
      video: "session.webm",
      positions: "positions/",
      canvas: "canvas/",
    },
    ...extra,
  };
  await uploadRecordingJson(state, "meta.json", meta);
  return meta;
}

function recordingTopologyModel() {
  const liveState = world.state || {};
  const liveHinges = Array.isArray(liveState.hinges) ? liveState.hinges : [];
  const nodeCount = Math.floor((world.positions?.length || liveState.positions?.length || 0) / 3);
  if (liveHinges.length && nodeCount > 0) {
    return {
      node_count: nodeCount,
      hinges: liveHinges.map((row) => ({
        edge: (row.edge || []).map(Number),
        face_a: (row.face_a || row.faceA || []).map(Number),
        face_b: (row.face_b || row.faceB || []).map(Number),
        rest_angle: Number(row.rest_angle ?? row.restAngle ?? 0),
        stiffness: Number(row.stiffness ?? 0),
        kind: String(row.kind || "crease"),
        assignment: row.assignment || null,
        source: row.source || null,
      })),
    };
  }
  const payload = buildFlatFoldDoc();
  if (payload?.model && Array.isArray(payload.model.hinges)) return payload.model;
  if (payload && Array.isArray(payload.hinges)) return payload;
  return null;
}

function maybeUploadRecordingTopology(state) {
  const model = recordingTopologyModel();
  if (!model || !Array.isArray(model.hinges)) return;
  trackRecordingUpload(state, uploadRecordingJson(state, "model.json", {
    model,
    source: "playground.recordingTopologyModel",
    exported_unix: Date.now() / 1000,
  }));
}

async function recordSample(state, reason = "timer") {
  if (!state?.active && reason !== "stop") return null;
  if (state.sampleBusy) return null;
  state.sampleBusy = true;
  try {
    const snapshot = window.playgroundAPI?.getState ? window.playgroundAPI.getState() : {};
    const frame = world.renderFrames ?? snapshot.frame ?? null;
    if (reason === "timer" && frame != null && state.lastFrame === frame && state.nSamples > 0) return null;
    const now = Date.now();
    const positions = Array.isArray(snapshot.positions) ? snapshot.positions.slice() : null;
    const branch = snapshot.branchId ?? null;
    const rec = {
      t: Math.round((performance.now() - state.startedPerf) / 100) / 10,
      unix: Math.round(now) / 1000,
      frame,
      energy: snapshot.energy ?? null,
      maxFaceStrain: snapshot.maxFaceStrain ?? null,
      converged: snapshot.converged ?? null,
      pending: snapshot.pending ?? null,
      branchId: branch,
      selection: selectedRecordingRows(snapshot),
      ui: snapshot.ui ?? null,
      params: lightRecordingParams(snapshot.params || {}),
    };
    appendRecordingJsonLine(state, "samples.jsonl", rec);
    state.nSamples += 1;

    const snapEventCount = Number(snapshot.snapEventCount ?? 0);
    const snapEvent = snapshot.lastSnapEvent || null;
    const branchChanged = branch !== null && state.lastBranch !== null && branch !== state.lastBranch;
    const snapChanged = Number.isFinite(snapEventCount)
      && snapEventCount > (state.lastSnapEventCount ?? 0)
      && snapEvent;
    if (branchChanged || snapChanged) {
      const eventIndex = state.nEvents;
      const ev = {
        t: rec.t,
        unix: rec.unix,
        frame,
        branch_from: state.lastBranch,
        branch_to: branch,
        n_flips: countBranchFlips(state.lastBranch, branch),
        event_kind: branchChanged ? "branch" : "snap",
        snap: snapEvent ? {
          snapId: snapEvent.snapId ?? null,
          phase: snapEvent.phase ?? null,
          wellChange: snapEvent.wellChange ?? null,
          flippedCreases: Array.isArray(snapEvent.flippedCreases) ? snapEvent.flippedCreases.slice() : [],
          layers: snapEvent.layers ? { ...snapEvent.layers } : null,
        } : null,
        params: rec.params,
        selection: rec.selection,
        energy: rec.energy,
      };
      if (state.lastPositions) {
        ev.pre_positions = await uploadRecordingPositions(state, `ev${String(eventIndex).padStart(3, "0")}_pre`, frame, state.lastPositions);
      }
      if (positions) {
        ev.post_positions = await uploadRecordingPositions(state, `ev${String(eventIndex).padStart(3, "0")}_post`, frame, positions);
      }
      try {
        const blob = await canvasPngBlob();
        const cpath = `canvas/ev${String(eventIndex).padStart(3, "0")}_frame${recordingFrameToken(frame, state.nSamples)}.png`;
        await uploadRecordingFile(state.sessionId, cpath, blob, { contentType: "image/png" });
        ev.canvas = cpath;
      } catch (error) {
        ev.canvas_error = error?.message || String(error);
      }
      await uploadRecordingFile(
        state.sessionId,
        "events.jsonl",
        `${JSON.stringify(ev)}\n`,
        { append: true, contentType: "application/jsonl; charset=utf-8" },
      );
      state.nEvents += 1;
    }

    if (positions && (performance.now() - state.lastHeartbeatPerf) >= REC_HEARTBEAT_MS) {
      state.lastHeartbeatPerf = performance.now();
      trackRecordingUpload(state, uploadRecordingPositions(state, "hb", frame, positions));
    }

    state.lastFrame = frame;
    if (branch !== null) state.lastBranch = branch;
    if (Number.isFinite(snapEventCount)) state.lastSnapEventCount = snapEventCount;
    if (positions) state.lastPositions = positions;
    return rec;
  } finally {
    state.sampleBusy = false;
  }
}

function startRecorderTimers(state) {
  state.elapsedTimer = setInterval(syncRecorderUi, 500);
  const period = Math.max(100, Math.round(1000 / Math.max(1, state.settings.sampleHz)));
  state.sampleTimer = setInterval(() => {
    recordSample(state, "timer").catch((error) => {
      state.lastError = error?.message || String(error);
      setRecordingStatus(`Recording sample error: ${state.lastError}`, "error");
    });
  }, period);
}

function stopRecorderTimers(state) {
  if (state.sampleTimer) clearInterval(state.sampleTimer);
  if (state.elapsedTimer) clearInterval(state.elapsedTimer);
  state.sampleTimer = null;
  state.elapsedTimer = null;
}

async function startRecording(options = {}) {
  if (recorderState.active) return recordingPublicState(recorderState);
  const settings = saveRecordingSettings({ ...recorderState.settings, ...(options || {}) });
  if (typeof MediaRecorder === "undefined") throw new Error("MediaRecorder is not available in this browser");
  setRecordingStatus(settings.source === "ui" ? "Choose a tab or window to record..." : "Starting recording...", "busy");
  syncRecorderUi();
  const stream = await recordingStreamFor(settings);
  const mimeType = preferredRecordingMime();
  const state = {
    active: true,
    stopping: false,
    settings,
    sessionId: String(options.sessionId || recordingSessionId(new Date(), settings.sessionName)),
    startedPerf: performance.now(),
    startedUnix: Date.now() / 1000,
    stream,
    mediaRecorder: null,
    mediaChunks: [],
    mediaMime: mimeType || "video/webm",
    mediaStopped: null,
    pendingUploads: new Set(),
    nSamples: 0,
    nEvents: 0,
    lastFrame: null,
    lastBranch: null,
    lastSnapEventCount: Number(window.playgroundAPI?.getState?.().snapEventCount ?? world.snapEvents.length ?? 0) || 0,
    lastPositions: null,
    lastHeartbeatPerf: -Infinity,
    sampleBusy: false,
    videoFile: null,
    downloadedCopy: false,
    downloadError: null,
    lastError: null,
  };
  recorderState = state;
  const recorderOptions = mimeType ? { mimeType } : undefined;
  state.mediaRecorder = new MediaRecorder(stream, recorderOptions);
  state.mediaStopped = new Promise((resolveStopped) => {
    state.mediaRecorder.addEventListener("dataavailable", (event) => {
      if (event.data && event.data.size > 0) state.mediaChunks.push(event.data);
    });
    state.mediaRecorder.addEventListener("stop", () => {
      resolveStopped(new Blob(state.mediaChunks, { type: state.mediaMime }));
    }, { once: true });
  });
  state.mediaRecorder.addEventListener("error", (event) => {
    state.lastError = event.error?.message || "MediaRecorder error";
    setRecordingStatus(`Recording video error: ${state.lastError}`, "error");
  });
  for (const track of stream.getVideoTracks()) {
    track.addEventListener("ended", () => {
      if (recorderState === state && state.active) stopRecording().catch(() => {});
    }, { once: true });
  }
  state.mediaRecorder.start(1000);
  try {
    await uploadRecordingMeta(state);
    await uploadRecordingFile(state.sessionId, "events.jsonl", "", {
      contentType: "application/jsonl; charset=utf-8",
    });
    maybeUploadRecordingTopology(state);
    await recordSample(state, "start");
  } catch (error) {
    state.active = false;
    stopRecorderTimers(state);
    try {
      if (state.mediaRecorder?.state !== "inactive") state.mediaRecorder.stop();
      for (const track of stream.getTracks()) track.stop();
    } catch {}
    recorderState = { active: false, settings, lastError: error?.message || String(error) };
    syncRecorderUi();
    setRecordingStatus(`Recording failed: ${recorderState.lastError}`, "error");
    throw error;
  }
  startRecorderTimers(state);
  setRecordingStatus(`Recording ${recordingSourceLabel(settings.source)} to runs/${state.sessionId}`);
  syncRecorderUi();
  return recordingPublicState(state);
}

async function stopRecording() {
  const state = recorderState;
  if (!state?.active) return recordingPublicState(state);
  state.stopping = true;
  stopRecorderTimers(state);
  setRecordingStatus("Stopping recording...", "busy");
  syncRecorderUi();
  try { await recordSample(state, "stop"); } catch {}
  state.active = false;
  try {
    if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") state.mediaRecorder.stop();
  } catch {}
  for (const track of state.stream?.getTracks?.() || []) {
    try { track.stop(); } catch {}
  }
  const videoBlob = state.mediaStopped ? await state.mediaStopped : new Blob([], { type: "video/webm" });
  const settings = normalizeRecordingSettings(state.settings || {});
  if (settings.downloadCopy) {
    try {
      downloadRecordingCopy(videoBlob, `${state.sessionId}.webm`);
      state.downloadedCopy = true;
    } catch (error) {
      state.downloadError = error?.message || String(error);
    }
  }
  const videoUpload = await uploadRecordingFile(state.sessionId, "session.webm", videoBlob, { contentType: state.mediaMime || "video/webm" });
  state.videoFile = videoUpload?.file || null;
  const videoPath = recordingVideoPath(state.sessionId);
  await uploadRecordingMeta(state, {
    stopped_unix: Date.now() / 1000,
    duration_s: Math.round(recordingElapsedMs(state) / 100) / 10,
    samples: state.nSamples,
    events: state.nEvents,
    video_path: videoPath,
    video_file: state.videoFile,
    downloaded_copy: Boolean(state.downloadedCopy),
    download_error: state.downloadError || null,
  });
  await flushRecordingUploads(state);
  setRecordingStatus(`Saved to ${videoPath}`, "info", state.videoFile || videoPath);
  syncRecorderUi();
  return recordingPublicState(state);
}

function updateRecordingSettingFromUi() {
  const activeSource = recSourceButtons.find((button) => button.getAttribute("aria-pressed") === "true")?.dataset.recSource
    || recorderState.settings?.source
    || "3d";
  const settings = saveRecordingSettings({
    source: activeSource,
    fps: recFps?.value,
    sampleHz: recSampleHz?.value,
    sessionName: recSessionName?.value,
    downloadCopy: recDownloadCopy?.getAttribute("aria-pressed") === "true",
  });
  syncRecorderUi();
  return settings;
}

async function copyRecordingStatusPath() {
  const copyPath = recStatus?.dataset.copyPath || "";
  if (!copyPath) return false;
  const displayText = recStatus?.dataset.displayText || `Saved to ${copyPath}`;
  try {
    if (!navigator.clipboard?.writeText) throw new Error("Clipboard API is not available");
    await navigator.clipboard.writeText(copyPath);
    setRecordingStatus(`${displayText} (copied)`, "info", copyPath);
    return true;
  } catch (error) {
    setRecordingStatus(`${displayText} (copy failed: ${error?.message || error})`, "error", copyPath);
    return false;
  }
}

recOptionsToggle?.addEventListener("click", () => {
  const expanded = recOptions?.hidden !== false;
  if (recOptions) recOptions.hidden = !expanded;
  recOptionsToggle.setAttribute("aria-expanded", String(expanded));
});
for (const button of recSourceButtons) {
  button.addEventListener("click", () => {
    for (const other of recSourceButtons) other.setAttribute("aria-pressed", String(other === button));
    updateRecordingSettingFromUi();
  });
}
recFps?.addEventListener("change", updateRecordingSettingFromUi);
recSampleHz?.addEventListener("change", updateRecordingSettingFromUi);
recSessionName?.addEventListener("input", () => {
  const clean = normalizeRecordingName(recSessionName.value);
  if (recSessionName.value !== clean) recSessionName.value = clean;
  updateRecordingSettingFromUi();
});
recDownloadCopy?.addEventListener("click", () => {
  const next = recDownloadCopy.getAttribute("aria-pressed") !== "true";
  recDownloadCopy.setAttribute("aria-pressed", String(next));
  updateRecordingSettingFromUi();
});
recStatus?.addEventListener("click", () => {
  copyRecordingStatusPath().catch(() => {});
});
recStatus?.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  copyRecordingStatusPath().catch(() => {});
});
recToggle?.addEventListener("click", async () => {
  if (!recToggle) return;
  recToggle.disabled = true;
  try {
    if (recorderState.active) await stopRecording();
    else await startRecording(updateRecordingSettingFromUi());
  } catch (error) {
    setRecordingStatus(error?.message || String(error), "error");
  } finally {
    recToggle.disabled = false;
    syncRecorderUi();
  }
});
syncRecorderUi();

function requestRender(reason = "dirty") {
  world.renderDirty = true;
  world.renderDirtyReason = reason || "dirty";
}

let markerCameraRefreshFrame = 0;
controls.addEventListener("change", () => {
  requestRender("controls");
  // OrbitControls emits repeatedly while damping. Coalesce marker matrix work
  // to one pass per animation frame, after any synchronous topology rebuild has
  // finished, and leave solver positions/physics untouched.
  if (!world.state || markerCameraRefreshFrame) return;
  markerCameraRefreshFrame = requestAnimationFrame(() => {
    markerCameraRefreshFrame = 0;
    if (!world.state) return;
    updateNodes(world.state, { rebuildFoldability: false });
    syncFoldabilityMarkerSize();
    requestRender("marker-camera-scale");
  });
});

function relaxStallObservation(overrides = {}) {
  const rawGradient = Object.hasOwn(overrides, "lastGradient")
    ? overrides.lastGradient
    : world.settleLastGradient;
  const lastGradient = typeof rawGradient === "number" && Number.isFinite(rawGradient)
    ? rawGradient
    : null;
  const hidden = Object.hasOwn(overrides, "hidden") ? Boolean(overrides.hidden) : Boolean(document.hidden);
  const relaxDriver = overrides.relaxDriver === "manual"
    ? "manual"
    : overrides.relaxDriver === "raf"
      ? "raf"
      : world.manualRelaxDepth > 0 ? "manual" : "raf";
  const stalled = Boolean(
    hidden
    && relaxDriver === "raf"
    && lastGradient !== null
    && Math.abs(lastGradient) > SETTLE_GRADIENT_TOL
  );
  return {
    lastGradient,
    stalled,
    stallReason: stalled ? "raf-starved:tab-hidden" : null,
    relaxDriver,
  };
}

function updateRelaxStallBadge() {
  if (!relaxStallBadge) return;
  const idle = relaxStallObservation();
  if (idle.stalled) world.relaxStallObserved = true;
  if (world.settled) world.relaxStallObserved = false;
  const resumed = !document.hidden && world.relaxStallObserved && !world.settled;
  relaxStallBadge.hidden = !idle.stalled && !resumed;
  if (idle.stalled) {
    relaxStallBadge.textContent = "⏸ relax paused (tab hidden)";
    relaxStallBadge.title = `rAF is paused; worker relaxation is not advancing (last gradient ${idle.lastGradient})`;
    relaxStallBadge.dataset.state = "paused";
  } else if (resumed) {
    relaxStallBadge.textContent = "▶ relax resumed after tab pause";
    relaxStallBadge.title = "The tab was hidden while unconverged; rAF relaxation has resumed.";
    relaxStallBadge.dataset.state = "resumed";
  } else {
    relaxStallBadge.textContent = "";
    relaxStallBadge.title = "";
    delete relaxStallBadge.dataset.state;
  }
}

// Observability fix (NobleFeynman 2026-06-25, corrected 2026-07-13): Chrome FULLY
// pauses requestAnimationFrame for hidden tabs, so animate() freezes. Because animate()
// is also the normal caller of postStep(), the worker does NOT keep solving in the
// background: both relaxation and rendering stop. Force a render when revealed; the
// API/header diagnostic above separately exposes the solver pause instead of reporting
// pending:false as if it meant convergence.
function forceRenderOnReveal(reason) {
  requestRender(reason);
  // rAF resumes on visibility, but commit immediately too so the reveal is never a stale frame.
  try {
    resize();
    controls.update();
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    labelRenderer.render(scene, camera);
    renderAxisGizmo();
    world.renderDirty = false;
    world.renderFrames += 1;
    world.lastRenderTs = performance.now();
  } catch (err) {
    // If the scene isn't ready yet, the dirty flag above still guarantees the next animate frame paints.
  }
}
document.addEventListener("visibilitychange", () => {
  updateRelaxStallBadge();
  publishAgentState();
  if (!document.hidden) forceRenderOnReveal("visibilitychange");
});
window.addEventListener("focus", () => forceRenderOnReveal("focus"));
window.addEventListener("pageshow", () => forceRenderOnReveal("pageshow"));

function cameraChangedSinceLastRender() {
  camera.updateMatrixWorld();
  if (
    !cameraSnapshotReady
    || !lastCameraMatrixWorld.equals(camera.matrixWorld)
    || !lastCameraProjectionMatrix.equals(camera.projectionMatrix)
  ) {
    lastCameraMatrixWorld.copy(camera.matrixWorld);
    lastCameraProjectionMatrix.copy(camera.projectionMatrix);
    cameraSnapshotReady = true;
    return true;
  }
  return false;
}

function estimatePositionSpan(positions) {
  if (!positions || positions.length < 6) return 1;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index + 2 < positions.length; index += 3) {
    const x = Number(positions[index]);
    const y = Number(positions[index + 1]);
    const z = Number(positions[index + 2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  const span = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  return Number.isFinite(span) && span > 0 ? span : 1;
}

function maxPositionDelta(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let maxDelta = 0;
  for (let index = 0; index < a.length; index += 1) {
    const delta = Math.abs((Number(b[index]) || 0) - (Number(a[index]) || 0));
    if (delta > maxDelta) maxDelta = delta;
  }
  return maxDelta;
}

function clearSettled(reason = "input") {
  world.settled = false;
  world.settleStableFrames = 0;
  world.settleLastMaxDelta = Infinity;
  world.settleLastReason = reason;
  requestRender(reason);
  updateRelaxStallBadge();
}

// PLAN_self_intersection_contact P3: fire-and-forget request to the worker's
// checkSelfIntersections handler. Called only from the settle-edge fire point in
// animate() -- NOT every relax step (the worker's O(F^2) tri-tri scan is cheap for
// this project's 12-200 facet models at that cadence, but would add up over a
// multi-step drag/fold if run every frame).
//
// Bug fix (Shuto実使用, 2026-07-09): sends world.positions (the CURRENT displayed
// geometry) explicitly -- OS-live-fold/analyze-scrub write straight into
// world.positions without ever updating the worker's OWN internal positions, so
// relying on the worker's default (its internal state) silently checked a stale
// pre-fold layout and reported a false {count:0}. See playground_worker.js's
// checkSelfIntersections handler for the fallback-to-internal-state case (headless).
function requestSelfIntersectionCheck() {
  if (!worker) return;
  world.selfIntersectionsRequestId += 1;
  worker.postMessage({
    type: "checkSelfIntersections",
    requestId: world.selfIntersectionsRequestId,
    positions: world.positions ? Array.from(world.positions) : null,
  });
}

function updateSettledFromState(state, previousPositions) {
  if (!state?.positions || state.type === "error" || world.dragging || world.snapActive || world.nodeHold || world.foldWeldActive) {
    clearSettled("active");
    return;
  }
  const span = Math.max(world.span || estimatePositionSpan(state.positions), 1.0e-9);
  const positionTol = Math.max(SETTLE_POSITION_ABS_TOL, span * SETTLE_POSITION_REL_TOL);
  const maxDelta = maxPositionDelta(previousPositions, state.positions);
  const gradient = Number(state.gradientNorm);
  const success = state.success !== false || state.converged === true;
  const gradientSettled = Number.isFinite(gradient) && Math.abs(gradient) <= SETTLE_GRADIENT_TOL;
  const positionSettled = Number.isFinite(maxDelta) && maxDelta <= positionTol;
  if (success && (state.converged === true || gradientSettled || positionSettled)) {
    world.settleStableFrames += 1;
  } else {
    world.settleStableFrames = 0;
  }
  world.settled = world.settleStableFrames >= SETTLE_STABLE_FRAMES;
  world.settleLastMaxDelta = maxDelta;
  world.settleLastGradient = gradient;
  world.settleLastReason = world.settled ? "settled" : "relaxing";
  updateRelaxStallBadge();
}

function createPlaygroundWorker() {
  const nextWorker = new Worker("./playground_worker.js", { type: "module" });
  const nativePostMessage = nextWorker.postMessage.bind(nextWorker);
  nextWorker.postMessage = (message, transfer) => {
    const type = message && typeof message === "object" ? message.type : null;
    world.workerPosts += 1;
    if (type === "step") world.stepPosts += 1;
    // Classification is exhaustive and fail-loud. In particular, read-only
    // settle-edge observers must not destroy the latch which triggered them.
    if (workerMessageClearsSettled(type)) clearSettled(type);
    let outbound = message;
    if (BROWSER_STORE_MODE && world.workerAuthorityIdentity && message && typeof message === "object") {
      outbound = { ...message, authority: { ...world.workerAuthorityIdentity } };
      if (world.workerAuthorityAdvancePending) {
        outbound.authorityAdvance = "committed-projection";
        world.workerAuthorityAdvancePending = false;
      }
    }
    if (transfer === undefined) return nativePostMessage(outbound);
    return nativePostMessage(outbound, transfer);
  };
  return nextWorker;
}

let worker = createPlaygroundWorker();
const MODEL_PRESETS = new Map(Array.from(modelPreset.options)
  .filter((option) => option.value !== "sheet")
  .map((option) => [option.value, option.textContent.trim()]));
const PRESET_KEYS = new Map(Array.from(MODEL_PRESETS.keys()).flatMap((path) => {
  const key = path.split("/").pop().replace(/^playground_/, "").replace(/\.json$/, "");
  const label = MODEL_PRESETS.get(path).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return [[key, path], [label, path]];
}));

function resolveModelPresetPath(value) {
  if (value === "sheet") return "sheet";
  return PRESET_KEYS.get(value) || value;
}

function setTheme(theme) {
  const normalized = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = normalized;
  themeToggle.textContent = normalized;
  themeToggle.setAttribute("aria-pressed", String(normalized === "dark"));
  try {
    localStorage.setItem("origami-playground-theme", normalized);
  } catch {
    // localStorage may be disabled in private contexts.
  }
}

const CP_WIDTH_KEY = "origami-playground-cp-width";
const CP_HEIGHT_KEY = "origami-playground-cp-height";
const CP_COLLAPSED_KEY = "origami-playground-cp-collapsed";

function narrowLayout() {
  return window.matchMedia("(max-width: 900px)").matches;
}

function clampCpWidth(width) {
  const rect = workbench.getBoundingClientRect();
  const min = 250;
  // Allow the CP to grow until the 3D pane is nearly gone (specimen §14 — either
  // pane fully collapsible); the drag snaps 3D shut past the threshold below.
  const max = Math.max(min, rect.width - 160);
  return Math.max(min, Math.min(max, Number(width) || min));
}

function setCpWidth(width, persist = true) {
  if (narrowLayout()) return;
  world.cpWidth = clampCpWidth(width);
  // Set on the root, not `workbench` — .hud (the M/V/facet-bend legend +
  // model badges) is a SIBLING of .workbench under <main>, not a descendant,
  // so it never saw a value set only on workbench and always fell back to
  // the static :root default (28vw), leaving it stuck in place while the
  // crease-pattern splitter dragged. Setting on documentElement covers both
  // (workbench still inherits it as a descendant of <html>).
  document.documentElement.style.setProperty("--cp-width", `${world.cpWidth}px`);
  if (persist) {
    try {
      localStorage.setItem(CP_WIDTH_KEY, String(Math.round(world.cpWidth)));
    } catch {
      // localStorage may be disabled in private contexts.
    }
  }
  resize();
}

function clampCpHeight(height) {
  const rect = workbench.getBoundingClientRect();
  const min = 190;
  const max = Math.max(min, rect.height * 0.68);
  return Math.max(min, Math.min(max, Number(height) || min));
}

function setCpHeight(height, persist = true) {
  if (!narrowLayout()) return;
  world.cpHeight = clampCpHeight(height);
  workbench.style.setProperty("--cp-height", `${world.cpHeight}px`);
  if (persist) {
    try {
      localStorage.setItem(CP_HEIGHT_KEY, String(Math.round(world.cpHeight)));
    } catch {
      // localStorage may be disabled in private contexts.
    }
  }
  resize();
}

function setCpCollapsed(collapsed, persist = true) {
  world.cpCollapsed = Boolean(collapsed);
  workbench.classList.toggle("cp-collapsed", world.cpCollapsed);
  const label = world.cpCollapsed ? "<" : ">";
  const title = world.cpCollapsed ? "show crease pattern" : "collapse crease pattern";
  cpCollapse.textContent = label;
  cpCollapse.setAttribute("aria-pressed", String(world.cpCollapsed));
  cpCollapse.title = title;
  if (persist) {
    try {
      localStorage.setItem(CP_COLLAPSED_KEY, world.cpCollapsed ? "1" : "0");
    } catch {
      // localStorage may be disabled in private contexts.
    }
  }
  resize();
}

function restoreCpLayout() {
  try {
    const width = Number(localStorage.getItem(CP_WIDTH_KEY));
    if (Number.isFinite(width) && width > 0) setCpWidth(width, false);
    const height = Number(localStorage.getItem(CP_HEIGHT_KEY));
    if (Number.isFinite(height) && height > 0) setCpHeight(height, false);
    setCpCollapsed(localStorage.getItem(CP_COLLAPSED_KEY) === "1", false);
  } catch {
    setCpCollapsed(false, false);
  }
}

// Control panel (aside) resize/collapse — same instrument as the
// crease-pattern splitter above (Shuto asked for parity: "右のcontrol panel
// も引っ込めたり、幅を調整できたりするといい"). aside sits on the OUTER body
// grid (main / asideSplitter / aside), not the inner .workbench grid, so
// this is a separate var/class/localStorage key rather than reusing --cp-width.
const ASIDE_WIDTH_KEY = "origami-playground-aside-width";
const ASIDE_COLLAPSED_KEY = "origami-playground-aside-collapsed";

function clampAsideWidth(width) {
  const min = 260;
  const max = Math.max(min, window.innerWidth * 0.6);
  return Math.max(min, Math.min(max, Number(width) || min));
}

function setAsideWidth(width, persist = true) {
  if (narrowLayout()) return;
  world.asideWidth = clampAsideWidth(width);
  document.documentElement.style.setProperty("--aside-width", `${world.asideWidth}px`);
  if (persist) {
    try {
      localStorage.setItem(ASIDE_WIDTH_KEY, String(Math.round(world.asideWidth)));
    } catch {
      // localStorage may be disabled in private contexts.
    }
  }
  resize();
}

function setAsideCollapsed(collapsed, persist = true) {
  world.asideCollapsed = Boolean(collapsed);
  document.body.classList.toggle("aside-collapsed", world.asideCollapsed);
  const label = world.asideCollapsed ? "<" : ">";
  const title = world.asideCollapsed ? "show control panel" : "collapse control panel";
  asideCollapse.textContent = label;
  asideCollapse.setAttribute("aria-pressed", String(world.asideCollapsed));
  asideCollapse.title = title;
  if (persist) {
    try {
      localStorage.setItem(ASIDE_COLLAPSED_KEY, world.asideCollapsed ? "1" : "0");
    } catch {
      // localStorage may be disabled in private contexts.
    }
  }
  resize();
}

function setPaneCollapsed(kind, collapsed) {
  if (typeof collapsed !== "boolean") throw new Error(`${kind} collapsed must be boolean`);
  const current = kind === "CP pane" ? world.cpCollapsed : world.asideCollapsed;
  if (current === collapsed) return { collapsed: current, changed: false };
  if (kind === "CP pane") setCpCollapsed(collapsed);
  else setAsideCollapsed(collapsed);
  return { collapsed, changed: true };
}

function restoreAsideLayout() {
  try {
    const width = Number(localStorage.getItem(ASIDE_WIDTH_KEY));
    if (Number.isFinite(width) && width > 0) setAsideWidth(width, false);
    setAsideCollapsed(localStorage.getItem(ASIDE_COLLAPSED_KEY) === "1", false);
  } catch {
    setAsideCollapsed(false, false);
  }
}

// Settings > UI text size. Drives the --ui-scale custom property that
// html's font-size is defined from (see :root), so every rem-sized label/
// button/section-title in the control rail scales together.
const UI_SCALE_KEY = "origami-playground-ui-scale";
function setUiScale(scale, persist = true) {
  const clamped = Math.min(1.3, Math.max(0.85, Number(scale) || 1));
  document.documentElement.style.setProperty("--ui-scale", String(clamped));
  if (uiScaleSlider) uiScaleSlider.value = String(clamped);
  if (uiScaleLabel) uiScaleLabel.textContent = `UI text size ${Math.round(clamped * 100)}%`;
  if (persist) {
    try {
      localStorage.setItem(UI_SCALE_KEY, String(clamped));
    } catch {
      // localStorage may be disabled in private contexts.
    }
  }
}
function restoreUiScale() {
  let saved = 1;
  try {
    const raw = Number(localStorage.getItem(UI_SCALE_KEY));
    if (Number.isFinite(raw) && raw > 0) saved = raw;
  } catch {
    saved = 1;
  }
  setUiScale(saved, false);
}

// Chromium has no lower-fill pseudo-element for appearance:none range inputs.
// Keep the progress custom property on each input itself (never a parent) and
// intercept programmatic `.value = ...` writes as well as real user input.
function syncRangeProgress(el) {
  const min = el.min === "" ? 0 : Number(el.min);
  const max = el.max === "" ? 100 : Number(el.max);
  const value = Number(el.value);
  const progress = Number.isFinite(min) && Number.isFinite(max) && Number.isFinite(value) && max > min
    ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100))
    : 0;
  el.style.setProperty("--range-progress", `${progress}%`);
}
const rangeValueProperty = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
for (const el of document.querySelectorAll('input[type="range"]')) {
  if (rangeValueProperty?.get && rangeValueProperty?.set) {
    Object.defineProperty(el, "value", {
      configurable: true,
      enumerable: rangeValueProperty.enumerable,
      get() { return rangeValueProperty.get.call(this); },
      set(value) {
        rangeValueProperty.set.call(this, value);
        syncRangeProgress(this);
      },
    });
  }
  el.addEventListener("input", () => syncRangeProgress(el));
  syncRangeProgress(el);
}

function readParams() {
  const foldPercent = Number(inputs.fold.value);
  return {
    rows: Number(inputs.rows.value),
    cols: Number(inputs.cols.value),
    angleDeg: Number(inputs.angle.value),
    foldPercent,
    foldDepth: foldPercentToFoldDepth(foldPercent),
    restDepth: foldPercent,
    restAngleDeg: foldPercentToRestAngleDeg(foldPercent),
    axialStiffness: Number(inputs.ka.value),
    creaseStiffness: Number(inputs.kc.value),
    facetStiffness: Number(inputs.kb.value),
    foldAngleScale: Number(world.materialFoldAngleScale) || 1,
    stiffnessSource: world.stiffnessSource || "user",
    stiffnessFile: world.stiffnessFile ? { ...world.stiffnessFile } : null,
    stiffnessMismatch: Boolean(world.stiffnessMismatch),
    discretization: inputs.disc.value,
    iterationsPerStep: Number(inputs.iter.value),
    creaseRepresentation: creaseRepresentationUI,
  };
}

const DEFAULT_IMPORTED_STIFFNESS = Object.freeze({
  axialStiffness: 30,
  creaseStiffness: 0.9,
  facetStiffness: 0.9,
});

function finiteStiffnessValue(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function stiffnessParamsFromPayload(payload) {
  const params = { ...DEFAULT_IMPORTED_STIFFNESS };
  const stiffness = payload?.stiffness;
  if (!stiffness || typeof stiffness !== "object") return params;
  const axial = finiteStiffnessValue(stiffness.axial ?? stiffness.axialStiffness ?? stiffness.axial_stiffness);
  const crease = finiteStiffnessValue(stiffness.crease ?? stiffness.creaseStiffness ?? stiffness.crease_stiffness);
  const facet = finiteStiffnessValue(stiffness.facet ?? stiffness.facetStiffness ?? stiffness.facet_stiffness);
  if (axial != null) params.axialStiffness = axial;
  if (crease != null) params.creaseStiffness = crease;
  if (facet != null) params.facetStiffness = facet;
  const foldAngleScale = finiteStiffnessValue(stiffness.fold_angle_scale ?? stiffness.foldAngleScale);
  params.foldAngleScale = foldAngleScale ?? 1;
  return params;
}

const MATERIAL_LOAD_CHOICES = new Set(["file", "keep", "prompt"]);

function currentMaterialParams() {
  return {
    axialStiffness: finiteStiffnessValue(inputs.ka.value) ?? DEFAULT_IMPORTED_STIFFNESS.axialStiffness,
    creaseStiffness: finiteStiffnessValue(inputs.kc.value) ?? DEFAULT_IMPORTED_STIFFNESS.creaseStiffness,
    facetStiffness: finiteStiffnessValue(inputs.kb.value) ?? DEFAULT_IMPORTED_STIFFNESS.facetStiffness,
    foldAngleScale: finiteStiffnessValue(world.materialFoldAngleScale) ?? 1,
  };
}

function materialParamsDiffer(left, right) {
  return ["axialStiffness", "creaseStiffness", "facetStiffness", "foldAngleScale"]
    .some((key) => Math.abs(Number(left?.[key]) - Number(right?.[key])) > 1.0e-12 * Math.max(1, Math.abs(Number(left?.[key])), Math.abs(Number(right?.[key]))));
}

function normalizeMaterialLoadChoice(options = {}, fallback = "file") {
  if (options == null || typeof options !== "object" || Array.isArray(options)) {
    throw new Error("model load options must be an object");
  }
  const choice = options.materials ?? fallback;
  if (!MATERIAL_LOAD_CHOICES.has(choice)) {
    throw new Error("materials must be 'file' or 'keep' (UI loaders may use internal 'prompt')");
  }
  return choice;
}

// The material choice, pending. It is deliberately NOT a question the loader
// blocks on: window.confirm() stops every timer, rAF and message pump on the
// page, so the old dialog did not merely violate §9 #13 — it froze any headless
// or twin driver stone dead until a human clicked it, which is the same class of
// harm as the alert() warning in CLAUDE.md. The design lands first with the safe
// fallback (keep current, marked mat:user≠file, exactly the old Cancel), and the
// question waits inline until it is answered or the next load supersedes it.
let pendingMaterialChoice = null;

function materialChoiceRow(label, value) {
  return `<span class="material-choice-key">${label}</span><span class="material-choice-val num">${value}</span>`;
}

function renderMaterialChoice() {
  const box = document.getElementById("materialChoice");
  if (!box) return;
  if (!pendingMaterialChoice) {
    // Only visibility changes here. Do NOT reassign innerHTML "to keep the
    // markup": that re-parses the subtree, replacing the buttons with fresh
    // elements and silently dropping their click listeners — the choice then
    // renders perfectly and does nothing at all.
    box.hidden = true;
    return;
  }
  const { label, file, current } = pendingMaterialChoice;
  const head = document.getElementById("materialChoiceHead");
  const diff = document.getElementById("materialChoiceDiff");
  if (head) head.textContent = `${label} declares different materials. Keeping current for now.`;
  if (diff) {
    const rows = [
      ["", `<span class="material-choice-col">file</span><span class="material-choice-col">current</span>`],
      ["ka", `<span class="material-choice-col num">${file.axialStiffness}</span><span class="material-choice-col num">${current.axialStiffness}</span>`],
      ["kc", `<span class="material-choice-col num">${file.creaseStiffness}</span><span class="material-choice-col num">${current.creaseStiffness}</span>`],
      ["kb", `<span class="material-choice-col num">${file.facetStiffness}</span><span class="material-choice-col num">${current.facetStiffness}</span>`],
      ["fold scale", `<span class="material-choice-col num">${file.foldAngleScale}</span><span class="material-choice-col num">${current.foldAngleScale}</span>`],
    ];
    diff.innerHTML = rows
      .map(([key, cols]) => `<div class="material-choice-row"><span class="material-choice-key">${key}</span>${cols}</div>`)
      .join("");
  }
  box.hidden = false;
}

function setPendingMaterialChoice(next) {
  pendingMaterialChoice = next;
  renderMaterialChoice();
}

// ── Restore view on import (2026-07-17, Shuto: 「view の種類は export/import
// 経路だと再現できなかったね」→「復元時に restore view の option があるのはいいね」).
//
// The file now carries the look (payload.view), but a plain file import has no
// ledger row to hang the offer on — so the view would ride in the JSON with no
// way to reach it. This is the same contextual offer the ledger foot makes,
// placed where a file import's attention already is (§5), and it NEVER applies
// itself: an import must not rearrange the human's camera and colours behind
// their back. It waits until answered or until the next load supersedes it —
// the same "does not silently vanish" rule as the material choice, because it is
// the only route to the file's view.
let pendingViewOffer = null;

function renderViewOffer() {
  const box = document.getElementById("viewOffer");
  if (!box) return;
  if (!pendingViewOffer) {
    box.hidden = true;
    return;
  }
  const head = document.getElementById("viewOfferHead");
  if (head) head.textContent = `${pendingViewOffer.label} was saved with a view.`;
  box.hidden = false;
}

function setPendingViewOffer(next) {
  pendingViewOffer = next;
  renderViewOffer();
}

// Observable for the same reason the material question is: an agent must be able
// to see that a restorable look is on offer rather than infer it from pixels.
function viewOfferState() {
  if (!pendingViewOffer) return null;
  return { label: pendingViewOffer.label, view: cloneViewSnapshot(pendingViewOffer.view), applied: false };
}

function cloneViewSnapshot(view) {
  try { return JSON.parse(JSON.stringify(view)); } catch { return null; }
}

// Observable, because "a physics question is open" is state an agent must be able
// to read — otherwise the twin sees materials silently differ and cannot tell
// whether that is a decision or an unanswered prompt.
function materialChoiceState() {
  if (!pendingMaterialChoice) return null;
  return {
    label: pendingMaterialChoice.label,
    file: { ...pendingMaterialChoice.file },
    current: { ...pendingMaterialChoice.current },
    applied: "keep",
    reason: "materials differ from the file declaration; current values kept until answered",
  };
}

function resolveMaterialLoad(payload, label, options = {}) {
  const file = stiffnessParamsFromPayload(payload);
  const current = currentMaterialParams();
  const hasDeclaration = payload?.stiffness && typeof payload.stiffness === "object";
  const differs = hasDeclaration && materialParamsDiffer(file, current);
  let choice = normalizeMaterialLoadChoice(options, "file");
  if (choice === "prompt") {
    // Identical declarations are an identity, not a question — never ask.
    // A real difference resolves to the safe fallback and asks inline instead of
    // blocking the page (and every agent driving it) on a native dialog.
    if (!differs) {
      choice = "file";
      setPendingMaterialChoice(null);
    } else {
      choice = "keep";
      setPendingMaterialChoice({ label, file: { ...file }, current: { ...current } });
    }
  } else {
    // An explicit choice (every API path) answers the question by definition.
    setPendingMaterialChoice(null);
  }
  // A payload without a material block has no file value to apply. Preserve the
  // current controls and say so instead of silently inventing a declaration.
  if (!hasDeclaration) choice = "keep";
  const selected = choice === "file" ? file : current;
  world.stiffnessSource = choice === "file" ? "file" : "user";
  world.stiffnessFile = hasDeclaration ? { ...file } : null;
  world.stiffnessMismatch = choice === "keep" && differs;
  world.materialFoldAngleScale = selected.foldAngleScale;
  return { selected, source: world.stiffnessSource, file: world.stiffnessFile, differs, choice };
}

function markUserStiffnessSource() {
  world.stiffnessSource = "user";
  world.stiffnessMismatch = world.stiffnessFile ? materialParamsDiffer(currentMaterialParams(), world.stiffnessFile) : false;
}

// Accepts both the short form ({axial,crease,facet}, matching payload.stiffness) and the
// long form ({axialStiffness,creaseStiffness,facetStiffness}, matching readParams()/applyParams).
// A key that matches neither is a caller typo, not an intentional no-op — throw loudly instead
// of silently dropping it (task ㉒: "silent no-op only is forbidden").
const STIFFNESS_KEY_ALIASES = {
  axialStiffness: "axialStiffness", axial: "axialStiffness", axial_stiffness: "axialStiffness",
  creaseStiffness: "creaseStiffness", crease: "creaseStiffness", crease_stiffness: "creaseStiffness",
  facetStiffness: "facetStiffness", facet: "facetStiffness", facet_stiffness: "facetStiffness",
};
function stiffnessPartialFromKeys(partial = {}) {
  const out = {};
  for (const [key, value] of Object.entries(partial || {})) {
    if (value == null) continue;
    const canonical = STIFFNESS_KEY_ALIASES[key];
    if (!canonical) {
      throw new Error(`setStiffness: unrecognized key "${key}" (expected axial/axialStiffness, crease/creaseStiffness, or facet/facetStiffness)`);
    }
    out[canonical] = value;
  }
  return out;
}

function setStiffnessInputs(partial = {}) {
  if (partial.axialStiffness != null) inputs.ka.value = String(partial.axialStiffness);
  if (partial.creaseStiffness != null) inputs.kc.value = String(partial.creaseStiffness);
  if (partial.facetStiffness != null) inputs.kb.value = String(partial.facetStiffness);
}

function setControlLocked(input, locked, title) {
  input.disabled = Boolean(locked);
  input.title = title || "";
  const row = input.closest(".row");
  if (row) row.title = title || "";
}

function setSheetControlsEnabled(enabled) {
  const lockTitle = "Imported model fixes sheet geometry; use Fold progress for crease targets";
  for (const input of [inputs.rows, inputs.cols, inputs.angle, inputs.disc, startInput]) {
    setControlLocked(input, !enabled, enabled ? "" : lockTitle);
  }
  const stiffnessTitle = enabled ? "" : "Imported model stiffness stays editable; geometry stays fixed";
  for (const input of [inputs.ka, inputs.kc, inputs.kb]) setControlLocked(input, false, stiffnessTitle);
  inputs.fold.disabled = false;
  inputs.fold.min = "0";
  inputs.fold.max = "1";
  inputs.fold.step = "0.01";
  foldLabel.textContent = "Fold progress";
  inputs.fold.title = "0 = flat development rest, 1 = document target fold angles";
  const foldRow = inputs.fold.closest(".row");
  if (foldRow) foldRow.title = inputs.fold.title;
  foldMarker.hidden = true;
  foldMarker.textContent = "";
}

function loadPlaygroundPayload(payload, label = payload?.name || "imported model", options = {}) {
  if (!payload || payload.schema !== "origami_design_playground_v1" || !payload.model) {
    throw new Error("Import expects origami_design_playground_v1 JSON");
  }
  // Bumped on EVERY load (including area weld's own reload) so an async
  // snapshot→commit span (currentAreaWeldDocument / store dispatch) can detect
  // "something else replaced the model while I was computing" and refuse to
  // clobber it (LoyalEdison review msg 4327) — store mode gets this for free
  // from the document hash; this is the default-mode equivalent.
  world.modelLoadGeneration += 1;
  // The offer belongs to the design being replaced, so it never outlives it:
  // cleared on EVERY load, re-raised below only for a human import that actually
  // carries a view. materials:"prompt" is the human signal — API loads reject it
  // outright, so an agent can never be shown an offer it cannot see.
  setPendingViewOffer(null);
  if (options.materials === "prompt") {
    const fileView = payload.view;
    if (fileView && typeof fileView === "object" && !Array.isArray(fileView)) {
      setPendingViewOffer({ label, view: cloneViewSnapshot(fileView) });
    }
  }
  resetSnapInteractionForModelLoad();
  resetAnalyzeState("model-load");
  resetCpEditSession({ preserveHistory: options.preserveCpHistory === true });
  world.foldWeldActive = false; // (RainyTuring) loading a model leaves the fold-weld view
  world.foldWeldExplicitPairs = [];
  clearWeldDeclaration({ silent: true });
  resetOsLiveFoldSession({ clearPayload: false });
  hidePinMenu();
  world.modelSource = "json";
  world.flatFoldDoc = JSON.parse(JSON.stringify(payload));
  world.osLiveFoldPayload = JSON.parse(JSON.stringify(payload));
  world.osLiveFoldEligibility = classifyOsLiveFoldPayload(payload);
  world.osLiveFoldPayloadEligible = world.osLiveFoldEligibility.eligible === true;
  world.userAnchors = null;
  world.anchorRequestId = 0;
  world.guideSignature = "";
  setSheetControlsEnabled(false);
  const defaultProgress = defaultProgressFromPlaygroundPayload(payload);
  inputs.fold.value = String(defaultProgress);
  const materialLoad = resolveMaterialLoad(payload, label, options);
  setStiffnessInputs(materialLoad.selected);
  world.pending = true;
  dragHint.textContent = `${label} loaded · materials:${materialLoad.source}${materialLoad.differs ? (materialLoad.source === "file" ? " (file applied)" : " (current kept)") : ""}`;
  beginLoad(label);
  worker.postMessage({
    type: "loadModel",
    payload,
    params: readParams(),
    iterations: Number(inputs.iter.value),
    compiledProjection: options.compiledProjection === true,
    restoreExactState: options.restoreExactState === true
      || (options.restoreExactState !== false && Boolean(payload.current_state?.positions ?? payload.currentState?.positions)),
  });
}

async function loadPreset(path, options = { materials: "prompt" }) {
  resetSnapInteractionForModelLoad();
  resetAnalyzeState("preset-load");
  world.foldWeldActive = false; // (RainyTuring) switching model leaves the fold-weld view
  world.foldWeldExplicitPairs = [];
  clearWeldDeclaration({ silent: true });
  resetOsLiveFoldSession({ clearPayload: true });
  deselectAll();
  const resolvedPath = resolveModelPresetPath(path);
  if (resolvedPath === "sheet") {
    world.modelSource = "sheet";
    world.flatFoldDoc = null;
    world.stiffnessSource = "user";
    world.stiffnessFile = null;
    world.stiffnessMismatch = false;
    world.materialFoldAngleScale = 1;
    world.guideSignature = "";
    setSheetControlsEnabled(true);
    hidePinMenu();
    world.pending = true;
    worker.postMessage({ type: "rebuild", source: "sheet", params: readParams(), preservePositions: false, initialState: startInput.value || "open" });
    dragHint.textContent = "Miura sheet";
    return;
  }
  if (MODEL_PRESETS.has(resolvedPath)) modelPreset.value = resolvedPath;
  const response = await fetch(resolvedPath, { cache: "no-store" });
  if (!response.ok) throw new Error(`Failed to load ${resolvedPath}`);
  const payload = await response.json();
  loadPlaygroundPayload(payload, MODEL_PRESETS.get(resolvedPath) || payload.name || resolvedPath, options);
}

// Shuto要望 (2026-07-09): FOLD/SVG import now works in-browser by POSTing the raw file to
// the dev server's /convert endpoint (serve.mjs), which shells out to the validated Python
// converters (fold_to_playground.py / svg_to_playground.py) and returns playground_v1 JSON.
// Only works on the local dev server (python+numpy); .json still imports directly with no
// server round-trip. If /convert is unreachable (e.g. static host), we fall back to the
// honest "convert offline" message.
async function convertViaServer(file, kind) {
  const response = await fetch(`/convert?kind=${encodeURIComponent(kind)}&name=${encodeURIComponent(file.name || "")}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: await file.arrayBuffer(),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  if (!response.ok) {
    const detail = data?.detail ? ` — ${data.detail.split("\n").slice(-1)[0]}` : "";
    throw new Error(`${data?.error || `convert failed (${response.status})`}${detail}`);
  }
  return data;
}

async function importModelFile(file) {
  if (!file) return;
  const isFold = /\.fold$/i.test(file.name);
  const isSvg = /\.svg$/i.test(file.name);
  const isDxf = /\.dxf$/i.test(file.name);
  const isImg = /\.(png|jpe?g)$/i.test(file.name);
  if (isFold || isSvg || isDxf || isImg) {
    const kind = isFold ? "fold" : (isSvg ? "svg" : (isDxf ? "dxf" : "img"));
    statusEl.textContent = `Converting ${file.name} (${kind.toUpperCase()})…`;
    dragHint.textContent = `converting ${kind.toUpperCase()}…`;
    let payload;
    try {
      payload = await convertViaServer(file, kind);
    } catch (err) {
      // /convert only exists on the python-capable dev server. Give the honest offline path.
      const converter = `${kind}_to_playground.py`;
      statusEl.textContent = `${kind.toUpperCase()} convert unavailable (${String(err?.message || err)}). Offline: python3 scripts/${converter} <in.${kind}> <out.json> — then import the JSON.`;
      dragHint.textContent = `${kind.toUpperCase()} convert failed — see status`;
      return;
    }
    let importWarning = "";
    // DXF exports usually carry no real M/V (one crease color/layer): surface the
    // converter's warning so the user knows to fix per-edge M/V before folding.
    if (kind === "dxf") {
      const st = payload?.meta?.dxf_import;
      const m = st?.by_assign?.M ?? 0;
      const v = st?.by_assign?.V ?? 0;
      if ((m === 0) !== (v === 0)) {
        importWarning = `${file.name}: creases are single-colored (no M/V info in DXF) — fix per-edge M/V (select edge → flip) before trusting fold results.`;
      }
    }
    if (kind === "img") {
      const warnings = payload?.meta?.img_import?.warnings;
      if (Array.isArray(warnings) && warnings.length) {
        importWarning = `${file.name}: ${warnings.join(" ")}`;
      }
    }
    modelPreset.value = "sheet";
    loadPlaygroundPayload(payload, file.name, { materials: "prompt" });
    if (importWarning) statusEl.textContent = importWarning;
    return;
  }
  // .json (or extensionless): parse directly, no server round-trip.
  let payload;
  try {
    payload = JSON.parse(await file.text());
  } catch {
    statusEl.textContent = `Could not parse ${file.name} — expected JSON, FOLD, SVG, DXF, PNG, or JPEG.`;
    dragHint.textContent = "import failed: not JSON/FOLD/SVG/DXF/IMG";
    return;
  }
  // A .json that is actually raw FOLD content (vertices_coords/edges_vertices, no playground
  // schema) — route it through the converter too, by writing it back out as FOLD bytes.
  const looksFold = payload && payload.schema !== "origami_design_playground_v1"
    && (Array.isArray(payload.vertices_coords) || Array.isArray(payload.edges_vertices));
  if (looksFold) {
    statusEl.textContent = `Converting ${file.name} (FOLD content)…`;
    try {
      const foldBlob = new File([JSON.stringify(payload)], file.name, { type: "application/json" });
      payload = await convertViaServer(foldBlob, "fold");
    } catch (err) {
      statusEl.textContent = `FOLD convert unavailable (${String(err?.message || err)}). Offline: python3 scripts/fold_to_playground.py <in.fold> <out.json> — then import the JSON.`;
      dragHint.textContent = "FOLD convert failed — see status";
      return;
    }
  }
  modelPreset.value = "sheet";
  loadPlaygroundPayload(payload, file.name, { materials: "prompt" });
}

function exportSourceLabel() {
  if (world.modelSource === "sheet") return "sheet";
  return world.state?.playgroundModel?.name || world.flatFoldDoc?.name || "imported model";
}

function printSourceLabel() {
  if (world.modelSource === "json" && modelPreset.value !== "sheet") {
    return modelPreset.selectedOptions?.[0]?.textContent || exportSourceLabel();
  }
  return exportSourceLabel();
}

function requestExportDocument() {
  if (!world.state) return Promise.reject(new Error("model is not ready"));
  const requestId = world.exportRequestId + 1;
  world.exportRequestId = requestId;
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      world.exportRequests.delete(requestId);
      reject(new Error("export timed out"));
    }, 5000);
    world.exportRequests.set(requestId, {
      resolve: (payload) => {
        window.clearTimeout(timeout);
        resolve(payload);
      },
      reject: (error) => {
        window.clearTimeout(timeout);
        reject(error);
      },
    });
    worker.postMessage({ type: "exportDocument", requestId });
  });
}

function downloadJsonText(text, filename) {
  const blob = new Blob([text], { type: "application/json" });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(href);
}

function downloadSvgText(text, filename) {
  const blob = new Blob([text], { type: "image/svg+xml" });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(href);
}

async function copyJsonText(text) {
  if (!navigator.clipboard?.writeText) return false;
  await navigator.clipboard.writeText(text);
  return true;
}

// In store/authority mode the raw "exportDocument" worker message is denied
// (WORKER_MESSAGE_MIGRATION: legacy_worker_message_forbidden — it is not an
// identity-stamped command). world.flatFoldDoc is already the last COMMITTED
// projection's document (every topology-changing store dispatch reloads it
// via loadPlaygroundPayload(committed.projection.document, ...)), so reuse
// that as the structural base instead of round-tripping the denied worker
// message — no authority widening, same serializer either way (LoyalEdison
// review msg 4332/4334: exportJson/the JSON button hit the same denial).
async function storeSafeDocumentBase() {
  if (BROWSER_STORE_MODE) {
    if (!world.flatFoldDoc) throw new Error("export: no committed document loaded yet");
    return world.flatFoldDoc;
  }
  return (await requestExportDocument()).payload;
}

async function exportCurrentJson(options = {}) {
  const base = await storeSafeDocumentBase();
  const exportedAt = new Date().toISOString();
  const exported = serializePlaygroundExport(base, world.state, {
    exportedFrom: exportSourceLabel(),
    exportedAt,
    // The look travels with the design (and is stripped from its identity).
    view: collectViewSnapshot(),
  });
  const text = JSON.stringify(exported, null, 2);
  if (options.download !== false) downloadJsonText(text, playgroundExportFileName(exported, exportedAt));
  let copied = false;
  if (options.clipboard !== false) {
    try {
      copied = await copyJsonText(text);
    } catch {
      copied = false;
    }
  }
  dragHint.textContent = copied ? "JSON exported + copied" : "JSON exported";
  return exported;
}

async function ledgerHttpRequest(path, { method = "GET", body } = {}) {
  const base = world.twinUrl || resolveTwinUrl();
  let response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (cause) {
    const error = new Error(`ledger host is unreachable: ${cause?.message || cause}`);
    error.code = "ledger_host_unreachable";
    error.reason = "twin-server HTTP connection failed; local filesystem fallback is forbidden";
    throw error;
  }
  const text = await response.text();
  let payload = null;
  if (text.trim()) {
    try {
      payload = JSON.parse(text);
    } catch {
      const error = new Error(`ledger host returned non-JSON (${response.status})`);
      error.code = "ledger_invalid_response";
      throw error;
    }
  }
  if (!response.ok) {
    const error = new Error(payload?.detail || `ledger HTTP ${response.status}`);
    error.code = payload?.error || "ledger_http_error";
    error.reason = payload?.detail || null;
    error.status = response.status;
    throw error;
  }
  return payload;
}

function printCurrentCreasePattern(options = {}) {
  if (!world.pattern) throw new Error("crease pattern is not ready");
  const exportedAt = new Date().toISOString();
  const documentPayload = buildCreasePatternPrintDocument({
    pattern: world.pattern,
    units: world.state?.playgroundModel?.units || null,
    state: world.state || { params: readParams() },
    modelName: printSourceLabel(),
    exportedAt,
  });
  const filename = creasePatternPrintFileName(documentPayload, exportedAt);
  let downloaded = false;
  if (options.download === true) downloadSvgText(documentPayload.svg, filename);
  if (options.download === true) downloaded = true;
  const opened = options.open === false ? false : openCreasePatternPrintPage(documentPayload);
  if (!opened && options.download !== false) {
    downloadSvgText(documentPayload.svg, filename);
    downloaded = true;
  }
  dragHint.textContent = opened ? "print page opened" : downloaded ? "print SVG downloaded" : "print export ready";
  return documentPayload;
}

function configuredStrainMaxDeg() {
  return Math.max(1, Math.min(180, Number(inputs.strainMax.value) || 30));
}

function strainMaxDeg() {
  const pathScale = world.analyzeScrubActive ? Number(world.analyzeStrainScale?.residualDeg) : NaN;
  return Number.isFinite(pathScale) ? pathScale : configuredStrainMaxDeg();
}

// ⑰ axial view's own clip, independent of the residual view's "Strain max" (deg)
// — the two views measure different quantities (% vs deg) and must not share a max.
function configuredAxialClipPct() {
  return Math.max(0.1, Math.min(100, Number(inputs.axialClip.value) || 5));
}

function axialClipPct() {
  const pathScale = world.analyzeScrubActive ? Number(world.analyzeStrainScale?.axialPct) : NaN;
  return Number.isFinite(pathScale) ? pathScale : configuredAxialClipPct();
}

// msg 4262: bar view's own clip — separate from axial's (per-NODE max-aggregated
// strain) since bar view is per-EDGE and meant to surface local frustration that
// per-node aggregation hides; a tighter default clip (2%) keeps that visible.
function configuredBarClipPct() {
  return Math.max(0.1, Math.min(100, Number(inputs.barClip?.value) || 2));
}

function barClipPct() {
  const pathScale = world.analyzeScrubActive ? Number(world.analyzeStrainScale?.barPct) : NaN;
  return Number.isFinite(pathScale) ? pathScale : configuredBarClipPct();
}

// Enough decimals that a small clip (e.g. axial 0.1%) doesn't round its
// mid/max ticks to the same displayed string.
function tickDecimals(value) {
  if (value >= 10) return 0;
  if (value >= 1) return 1;
  return 2;
}

function updateStrainScale() {
  const max = strainMaxDeg();
  const pathScale = Boolean(world.analyzeScrubActive && world.analyzeStrainScale);
  if (!pathScale) inputs.strainMax.value = String(max);
  strainMidTick.textContent = `${(max / 2).toFixed(tickDecimals(max))}`;
  strainMaxTick.textContent = `${max.toFixed(tickDecimals(max))} deg${pathScale ? " · path" : ""}`;
  const clip = axialClipPct();
  if (!pathScale) inputs.axialClip.value = String(clip);
  axialMidTick.textContent = `${(clip / 2).toFixed(tickDecimals(clip))}%`;
  axialMaxTick.textContent = `${clip.toFixed(tickDecimals(clip))}%${pathScale ? " · path" : ""}`;
  const barClip = barClipPct();
  if (!pathScale) inputs.barClip.value = String(barClip);
  barMidTick.textContent = `${(barClip / 2).toFixed(tickDecimals(barClip))}%`;
  barMaxTick.textContent = `${barClip.toFixed(tickDecimals(barClip))}%${pathScale ? " · path" : ""}`;
}

// Shuto要望 (2026-07-09): the per-element magnitudes the ACTIVE strain view colours by,
// in that view's own units (bar/axial = %, residual = deg). Used by autoClipFit to fit
// the clip to the real distribution. bar = per-edge axial bar strain %, axial = per-node
// axial strain (nodeAxialStrain is a FRACTION → ×100 to %), residual = per-hinge deg.
function strainDistributionValues(view, state) {
  if (!state) return [];
  if (view === "bar") {
    return (state.energyDiagnostics?.bars || []).map((b) => {
      const rest = Number(b.restLength);
      return rest > 1e-12 ? (100 * Math.abs(Number(b.length) - rest)) / rest : 0;
    });
  }
  if (view === "axial") return (state.nodeAxialStrain || []).map((v) => 100 * (Number(v) || 0));
  if (view === "residual") return (state.nodeHingeResidualDeg || []).map((v) => Number(v) || 0);
  return [];
}

// Fit the active view's clip to a high percentile (p98) of the current distribution so
// one outlier element can't compress the whole colormap into blue, while the bulk of the
// strain still spreads across the full colour range. Writes the fitted value into the
// view's clip input and refreshes the legend. No-op unless world.autoClip is on.
// Does this state carry the arrays a given strain view needs to fit against?
function stateHasStrainArrays(st, view) {
  if (!st) return false;
  if (view === "bar") return Boolean(st.energyDiagnostics?.bars?.length);
  if (view === "axial") return Boolean(st.nodeAxialStrain?.length);
  if (view === "residual") return Boolean(st.nodeHingeResidualDeg?.length);
  return false;
}

function autoClipFit(state) {
  if (!world.autoClip) return;
  // Analyze scrub compares states along one path. Its clip is precomputed once from
  // every path state; fitting each selected state would destroy that comparison.
  if (world.analyzeScrubActive && world.analyzeStrainScale) return;
  const view = world.strainView;
  if (view !== "bar" && view !== "axial" && view !== "residual") return;
  // The passed state can be a lightweight render-loop frameState that lacks
  // energyDiagnostics/strain arrays (this made toggling Auto clip while idle a silent
  // no-op — Shuto 2026-07-09). Fall back to the last full state that DID carry them.
  const src = stateHasStrainArrays(state, view) ? state
    : (stateHasStrainArrays(world.strainDiagState, view) ? world.strainDiagState : null);
  if (!src) return;
  const vals = strainDistributionValues(view, src)
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
  if (!vals.length) return;
  const p98 = vals[Math.min(vals.length - 1, Math.floor(0.98 * (vals.length - 1)))];
  const floor = view === "residual" ? 1 : 0.1;
  const input = view === "bar" ? inputs.barClip : view === "axial" ? inputs.axialClip : inputs.strainMax;
  const rounded = Number(Math.max(floor, p98).toFixed(view === "residual" ? 0 : 2));
  if (String(rounded) !== input.value) {
    input.value = String(rounded);
    updateStrainScale();
    // Reflect the new clip immediately: bar recolours edges (applyElementStyles), axial/
    // residual recolour the surface (updateSurface). Only on an actual change.
    applyElementStyles();
    if (view !== "bar" && world.state) updateSurface(world.state);
    requestRender("auto-clip");
  }
}

function setAutoClip(enabled) {
  world.autoClip = Boolean(enabled);
  const toggle = document.getElementById("autoClipToggle");
  if (toggle) {
    toggle.setAttribute("aria-pressed", String(world.autoClip));
    toggle.textContent = world.autoClip ? "on" : "off";
  }
  if (world.autoClip) autoClipFit(world.state);
  refreshVisuals();
  publishAgentState();
  return world.autoClip;
}

function edgeRole(assignment) {
  if (assignment === "B") return "boundary";
  if (assignment === "F") return "facet";
  return "crease";
}

function patternNodeSelectionId(node) {
  return String(node?.selectionId || node?.id || "");
}

function resetRuntimeNodeMaps(pattern) {
  pattern.runtimeNodeIdsBySelectionId = new Map();
  pattern.runtimeNodeElementIdByNode = new Map();
  pattern.patternUnmappedRuntimeNodes = new Set();
  pattern.provenanceUnmappedRuntimeNodes = new Set();
  pattern.runtimeMapping = {
    source: "pattern.canonical_index",
    runtimeNodeCount: 0,
    patternNodeCount: pattern.nodes.length,
    patternUnmappedRuntimeNodeCount: 0,
    provenanceUnmappedRuntimeNodeCount: 0,
    provenanceUnmappedRuntimeNodes: [],
    bundles: [],
  };
}

function addRuntimeNodeMapping(pattern, selectionId, runtimeNode) {
  const cleanId = String(selectionId || "");
  const node = Number(runtimeNode);
  if (!cleanId || !Number.isInteger(node) || node < 0) return false;
  const rows = pattern.runtimeNodeIdsBySelectionId.get(cleanId) || [];
  if (!rows.includes(node)) rows.push(node);
  rows.sort((a, b) => a - b);
  pattern.runtimeNodeIdsBySelectionId.set(cleanId, rows);
  if (!pattern.runtimeNodeElementIdByNode.has(node)) pattern.runtimeNodeElementIdByNode.set(node, cleanId);
  return true;
}

function refreshRuntimeMappingSummary(pattern, source, runtimeNodeCount, provenanceUnmappedNodes = []) {
  const count = Math.max(0, Math.floor(Number(runtimeNodeCount) || 0));
  pattern.patternUnmappedRuntimeNodes = new Set();
  for (let node = 0; node < count; node += 1) {
    if (!pattern.nodeIdByCanonical.has(node)) pattern.patternUnmappedRuntimeNodes.add(node);
  }
  pattern.provenanceUnmappedRuntimeNodes = new Set(
    provenanceUnmappedNodes
      .map(Number)
      .filter((node) => Number.isInteger(node) && node >= 0)
  );
  const bundles = Array.from(pattern.runtimeNodeIdsBySelectionId.entries())
    .map(([selectionId, runtimeNodes]) => ({
      selectionId,
      runtimeNodes: runtimeNodes.slice(),
      patternUnmappedRuntimeNodeCount: runtimeNodes.filter((node) => pattern.patternUnmappedRuntimeNodes.has(node)).length,
    }))
    .sort((a, b) => a.selectionId.localeCompare(b.selectionId));
  pattern.runtimeMapping = {
    source,
    runtimeNodeCount: count,
    patternNodeCount: pattern.nodes.length,
    patternUnmappedRuntimeNodeCount: pattern.patternUnmappedRuntimeNodes.size,
    provenanceUnmappedRuntimeNodeCount: pattern.provenanceUnmappedRuntimeNodes.size,
    provenanceUnmappedRuntimeNodes: Array.from(pattern.provenanceUnmappedRuntimeNodes).sort((a, b) => a - b),
    bundles,
  };
}

function seedDefaultRuntimeNodeMaps(pattern) {
  resetRuntimeNodeMaps(pattern);
  let maxNode = -1;
  for (const node of pattern.nodes) {
    const canonical = Number(node.canonical_index);
    if (!Number.isInteger(canonical) || canonical < 0) continue;
    maxNode = Math.max(maxNode, canonical);
    addRuntimeNodeMapping(pattern, patternNodeSelectionId(node), canonical);
  }
  refreshRuntimeMappingSummary(pattern, "pattern.canonical_index", maxNode + 1, []);
}

function compliantMappingRows(payload) {
  const rows = payload?.compliant_model?.old_to_new_nodes;
  if (Array.isArray(rows)) return rows;
  if (rows && typeof rows === "object") return Object.values(rows);
  return [];
}

function payloadWithRuntimeMapping(payload) {
  if (!payload || compliantMappingRows(payload).length) return payload;
  for (const candidate of [world.flatFoldDoc, world.osLiveFoldPayload]) {
    if (!candidate || !compliantMappingRows(candidate).length) continue;
    if (candidate.schema === payload.schema && candidate.name === payload.name) return candidate;
  }
  return payload;
}

function compliantRuntimeNodeCount(payload, rows) {
  const explicit = Number(payload?.compliant_model?.node_count);
  if (Number.isInteger(explicit) && explicit >= 0) return explicit;
  const positions = payload?.compliant_model?.positions0;
  if (Array.isArray(positions)) return positions.length;
  const maxNode = rows.reduce((acc, row) => Math.max(acc, Number(row?.new_node ?? -1)), -1);
  return maxNode + 1;
}

function applyCompliantRuntimeNodeMaps(pattern, payload) {
  const rows = compliantMappingRows(payload);
  if (!rows.length) return pattern;
  resetRuntimeNodeMaps(pattern);
  const byOldIndex = new Map();
  const byOldId = new Map();
  for (const node of pattern.nodes) {
    const selectionId = patternNodeSelectionId(node);
    const original = Number(node.original_index);
    if (selectionId && Number.isInteger(original)) byOldIndex.set(original, selectionId);
    if (selectionId && node.id != null) byOldId.set(String(node.id), selectionId);
  }
  const provenanceUnmapped = [];
  for (const row of rows) {
    const runtimeNode = Number(row?.new_node);
    if (!Number.isInteger(runtimeNode) || runtimeNode < 0) continue;
    const oldId = row?.old_node_id == null ? "" : String(row.old_node_id);
    const oldIndex = Number(row?.old_node);
    const selectionId = (oldId && byOldId.get(oldId))
      || (Number.isInteger(oldIndex) ? byOldIndex.get(oldIndex) : null);
    if (selectionId) addRuntimeNodeMapping(pattern, selectionId, runtimeNode);
    else provenanceUnmapped.push(runtimeNode);
  }
  for (const node of pattern.nodes) {
    const selectionId = patternNodeSelectionId(node);
    if (selectionId && !pattern.runtimeNodeIdsBySelectionId.has(selectionId)) {
      addRuntimeNodeMapping(pattern, selectionId, node.canonical_index);
    }
  }
  refreshRuntimeMappingSummary(
    pattern,
    "compliant_model.old_to_new_nodes",
    compliantRuntimeNodeCount(payload, rows),
    provenanceUnmapped
  );
  return pattern;
}

function buildPatternMaps(pattern) {
  pattern.nodeById = new Map(pattern.nodes.map((node) => [node.id, node]));
  pattern.edgeById = new Map(pattern.edges.map((edge) => [edge.id, edge]));
  pattern.faceById = new Map((pattern.faces || []).map((face) => [face.id, face]));
  pattern.nodeIdByCanonical = new Map();
  pattern.edgeIdByCanonical = new Map();
  pattern.faceIdByIndex = new Map();
  for (const node of pattern.nodes) {
    const selectionId = node.selectionId || node.id;
    pattern.nodeById.set(selectionId, node);
    if (!pattern.nodeIdByCanonical.has(node.canonical_index)) {
      pattern.nodeIdByCanonical.set(node.canonical_index, selectionId);
    }
  }
  for (const edge of pattern.edges) {
    if (!Array.isArray(edge.canonical) || edge.canonical.length < 2) continue;
    const selectionId = edge.selectionId || edge.id;
    pattern.edgeById.set(selectionId, edge);
    pattern.edgeIdByCanonical.set(edgeKey(edge.canonical[0], edge.canonical[1]), selectionId);
  }
  for (const face of pattern.faces || []) {
    const selectionId = face.selectionId || face.id;
    pattern.faceById.set(selectionId, face);
    pattern.faceIdByIndex.set(face.index, selectionId);
  }
  seedDefaultRuntimeNodeMaps(pattern);
  return pattern;
}

function attachPatternFaces(pattern, triangles) {
  pattern.triangles = (triangles || []).map((face) => face.slice());
  pattern.faces = pattern.triangles.map((face, index) => ({
    id: canonicalFaceId(index),
    selectionId: canonicalFaceId(index),
    index,
    canonical: face.slice(),
    vertices: face.map((node) => pattern.nodeIdByCanonical.get(node)).filter(Boolean),
  }));
  return buildPatternMaps(pattern);
}

function patternFromParams(params) {
  const fold = makeMiuraSheet({
    rows: params.rows,
    cols: params.cols,
    a: 1.0,
    b: 1.2,
    angleDeg: params.angleDeg,
    restAngleDeg: params.restAngleDeg,
    foldDepth: params.foldDepth,
    discretization: params.discretization,
  });
  const vertexIds = fold.x_origami_design_vertex_ids || fold.vertices_coords.map((_, index) => `v_${index}`);
  const edgeIds = fold.x_origami_design_edge_ids || fold.edges_vertices.map((_, index) => `e_${String(index).padStart(3, "0")}`);
  const nodes = fold.vertices_coords.map((coord, index) => ({
    id: vertexIds[index],
    original_index: index,
    canonical_index: index,
    selectionId: vertexIds[index],
    dev: [coord[0], coord[1]],
    rest3d: [coord[0], coord[1], coord[2] || 0],
  }));
  const edges = fold.edges_vertices.map((pair, index) => {
    const assignment = fold.edges_assignment[index] || "U";
    const canonical = pair.map(Number);
    return {
      id: edgeIds[index],
      vertices: canonical.map((node) => vertexIds[node]),
      canonical,
      selectionId: edgeIds[index],
      assignment,
      role: edgeRole(assignment),
      target_fold_angle_deg: fold.edges_foldAngle[index] || 0,
      is_manufacturing_crease: assignment === "M" || assignment === "V",
      is_simulation_hinge: assignment !== "B",
    };
  });
  return buildPatternMaps({
    schema: "origami_design_playground_v1",
    schema_version: 1,
    name: "parametric_miura_live",
    nodes,
    edges,
  });
}

function patternFromPayload(payload) {
  const mappingPayload = payloadWithRuntimeMapping(payload);
  const nodes = (payload?.nodes || []).map((node, index) => {
    const canonical = Number(node.canonical_index ?? node.canonicalIndex ?? index);
    return {
      ...node,
      id: String(node.id ?? `v_${index}`),
      original_index: Number(node.original_index ?? node.originalIndex ?? index),
      canonical_index: canonical,
      selectionId: canonicalNodeId(canonical),
      dev: [Number(node.dev?.[0] ?? node.rest3d?.[0] ?? 0), Number(node.dev?.[1] ?? node.rest3d?.[1] ?? 0)],
      rest3d: [
        Number(node.rest3d?.[0] ?? 0),
        Number(node.rest3d?.[1] ?? 0),
        Number(node.rest3d?.[2] ?? 0),
      ],
    };
  });
  const edges = (payload?.edges || []).map((edge, index) => {
    const canonical = (edge.canonical || []).map(Number);
    return {
      ...edge,
      id: String(edge.id ?? `e_${String(index).padStart(3, "0")}`),
      vertices: (edge.vertices || []).map(String),
      canonical,
      selectionId: canonicalEdgeId(canonical) || String(edge.id ?? `e_${String(index).padStart(3, "0")}`),
      assignment: String(edge.assignment || "U"),
      role: String(edge.role || edgeRole(edge.assignment || "U")),
    };
  });
  const pattern = buildPatternMaps({
    schema: payload?.schema || "origami_design_playground_v1",
    schema_version: payload?.schema_version || 1,
    name: payload?.name || "imported_model",
    description: payload?.description || "",
    topology: payload?.topology || null,
    weldRecords: (payload?.weld_records || []).map((record) => ({ ...record })),
    nodes,
    edges,
  });
  return applyCompliantRuntimeNodeMaps(pattern, mappingPayload);
}

// Shuto直接要望 (2026-07-07): facet-bend diagonals need to be SELECTABLE (click in
// CP or 3D), not just visible. Parametric/sheet-generated models never emit
// role==="facet" pattern.edges (only the FOLD-import path does — see
// patternFromParams), even though the same diagonal exists as a solver-level
// kind==="facet_bend" hinge in state.hinges and already renders in 3D. Selection
// (selectionEdge/edgeById), CP click hit-testing (cpHit), and 3D pick
// (rebuildLines' elementId lookup) all key off pattern.edges/edgeIdByCanonical —
// so promoting these hinges into real pattern edges (once, here) makes them
// selectable everywhere for free, with no separate pick-path needed. Guarded by
// `edgeIdByCanonical.has` so models that already have real pattern-level facet
// edges (miura3x3_beta etc.) don't get anything duplicated.
function injectFacetHingeEdges(pattern, state) {
  const hinges = state?.hinges;
  if (!Array.isArray(hinges) || !hinges.length) return pattern;
  let added = false;
  for (const hinge of hinges) {
    if (hinge.kind !== "facet_bend") continue;
    const [a, b] = hinge.edge || [];
    if (!Number.isInteger(a) || !Number.isInteger(b)) continue;
    const key = edgeKey(a, b);
    if (pattern.edgeIdByCanonical.has(key)) continue;
    const vA = pattern.nodeIdByCanonical.get(a);
    const vB = pattern.nodeIdByCanonical.get(b);
    if (!vA || !vB) continue;
    const canonical = [a, b];
    pattern.edges.push({
      id: `facet_${key}`,
      vertices: [vA, vB],
      canonical,
      selectionId: canonicalEdgeId(canonical),
      assignment: "F",
      role: "facet",
      target_fold_angle_deg: hinge.restDeg || 0,
      is_manufacturing_crease: false,
      is_simulation_hinge: true,
    });
    added = true;
  }
  return added ? buildPatternMaps(pattern) : pattern;
}

function patternFromState(state) {
  const mappingPayload = state.playgroundModel ? payloadWithRuntimeMapping(state.playgroundModel) : null;
  const pattern = state.playgroundModel ? patternFromPayload(state.playgroundModel) : patternFromParams(state.params);
  const withFaces = attachPatternFaces(pattern, state.triangles || []);
  const withFacetHinges = injectFacetHingeEdges(withFaces, state);
  return mappingPayload ? applyCompliantRuntimeNodeMaps(withFacetHinges, mappingPayload) : withFacetHinges;
}

function angleBetween(v0, v1) {
  const n0 = Math.hypot(v0[0], v0[1]);
  const n1 = Math.hypot(v1[0], v1[1]);
  if (n0 <= 1.0e-12 || n1 <= 1.0e-12) return 0;
  const dot = (v0[0] * v1[0] + v0[1] * v1[1]) / (n0 * n1);
  return Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
}

function signedAngleAround(v) {
  return Math.atan2(v[1], v[0]);
}

function normalizeAngleRad(value) {
  const tau = Math.PI * 2;
  const wrapped = value % tau;
  return wrapped < 0 ? wrapped + tau : wrapped;
}

function angleInArcRad(value, start, end) {
  const tau = Math.PI * 2;
  let adjustedEnd = end;
  if (adjustedEnd <= start) adjustedEnd += tau;
  let adjustedValue = value;
  if (adjustedValue < start) adjustedValue += tau;
  return adjustedValue >= start - 1.0e-9 && adjustedValue < adjustedEnd - 1.0e-9;
}

function uniqueAnglesRad(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const unique = [];
  for (const value of sorted) {
    const last = unique[unique.length - 1];
    if (last === undefined || Math.abs(value - last) > 1.0e-7) unique.push(value);
  }
  if (unique.length > 1 && Math.abs(unique[0] + Math.PI * 2 - unique[unique.length - 1]) <= 1.0e-7) {
    unique.pop();
  }
  return unique;
}

function sectorAnglesFromCorners(corners, creaseDirections) {
  const directions = uniqueAnglesRad(creaseDirections);
  if (directions.length < 2) return corners.map((row) => row.angleDeg);
  const sectors = directions.map(() => 0);
  let assigned = 0;
  for (const corner of corners) {
    const angle = normalizeAngleRad(corner.order);
    for (let index = 0; index < directions.length; index += 1) {
      if (angleInArcRad(angle, directions[index], directions[(index + 1) % directions.length])) {
        sectors[index] += corner.angleDeg;
        assigned += 1;
        break;
      }
    }
  }
  return assigned === corners.length ? sectors : corners.map((row) => row.angleDeg);
}

function computeVertexDiagnostics(pattern) {
  if (!pattern?.nodes?.length) return [];
  const canonicalNodes = new Map();
  const duplicateCounts = new Map();
  for (const node of pattern.nodes) {
    if (!Number.isInteger(node.canonical_index)) continue;
    if (!canonicalNodes.has(node.canonical_index)) canonicalNodes.set(node.canonical_index, node);
    duplicateCounts.set(node.canonical_index, (duplicateCounts.get(node.canonical_index) || 0) + 1);
  }
  const incident = new Map();
  for (const edge of pattern.edges || []) {
    for (const vertexId of edge.vertices || []) {
      const node = pattern.nodeById.get(vertexId);
      if (!node) continue;
      if (!incident.has(node.canonical_index)) incident.set(node.canonical_index, []);
      incident.get(node.canonical_index).push(edge);
    }
  }
  const cornerRows = new Map();
  for (const face of pattern.triangles || []) {
    if (!Array.isArray(face) || face.length < 3) continue;
    for (let i = 0; i < 3; i += 1) {
      const center = canonicalNodes.get(face[i]);
      const left = canonicalNodes.get(face[(i + 1) % 3]);
      const right = canonicalNodes.get(face[(i + 2) % 3]);
      if (!center || !left || !right) continue;
      const v0 = [left.dev[0] - center.dev[0], left.dev[1] - center.dev[1]];
      const v1 = [right.dev[0] - center.dev[0], right.dev[1] - center.dev[1]];
      const bisector = [v0[0] + v1[0], v0[1] + v1[1]];
      const row = {
        angleDeg: angleBetween(v0, v1),
        order: signedAngleAround(Math.hypot(bisector[0], bisector[1]) > 1.0e-12 ? bisector : v0),
      };
      if (!cornerRows.has(center.canonical_index)) cornerRows.set(center.canonical_index, []);
      cornerRows.get(center.canonical_index).push(row);
    }
  }
  const diagnostics = [];
  for (const [canonicalIndex, node] of canonicalNodes.entries()) {
    const edges = incident.get(canonicalIndex) || [];
    const creaseEdges = edges.filter((edge) => edge.role === "crease");
    const hasBoundaryLike = edges.some((edge) => edge.role === "boundary" || edge.role === "seam");
    const welded = (duplicateCounts.get(canonicalIndex) || 0) > 1;
    const corners = (cornerRows.get(canonicalIndex) || []).slice().sort((a, b) => a.order - b.order);
    const sumAlpha = corners.reduce((acc, row) => acc + row.angleDeg, 0);
    const developabilityDeltaDeg = sumAlpha - 360;
    const assignments = creaseEdges.map((edge) => edge.assignment).filter(Boolean);
    const knownMv = assignments.length === creaseEdges.length && assignments.every((value) => value === "M" || value === "V");
    const mountainCount = assignments.filter((value) => value === "M").length;
    const valleyCount = assignments.filter((value) => value === "V").length;
    const maekawaDelta = knownMv ? Math.abs(mountainCount - valleyCount) - 2 : null;
    // CoralOstwald訂正 (2026-07-07, msg 4264): Kawasaki/Maekawa are PER-VERTEX
    // local conditions, and msg 4264's flat-coordinate fix (see
    // patternWithFlatDevForDiagnostics) does correctly zero out the garbage K
    // for ordinary internal vertices. A WELDED/seam vertex is a different,
    // harder problem than "wrong coordinates": its two pre-weld copies (e.g.
    // v_b_0 and v_b_6) each have their OWN local dev position — creaseDirections
    // below measures every incident crease as a vector FROM ONE representative
    // copy's position (canonicalNodes.get(canonicalIndex), i.e. always v_b_0),
    // including creases that physically belong to the OTHER copy (v_b_6) and
    // should be measured from ITS position instead. Naively combining them
    // under one origin doesn't correctly stitch the two half-vertex angular
    // sequences into the single 360° neighborhood the merged 3D point actually
    // has — that needs each copy's own local sector list computed and then
    // concatenated in the correct cyclic order, not implemented here (attempted
    // and reverted rather than risk a confidently-wrong number). Left "weld n/a"
    // pending that follow-up; the reported garbage was specifically ordinary
    // internal vertices, which this fix does resolve (verified K≈0).
    const internal = !hasBoundaryLike && !welded && creaseEdges.length >= 2;
    const creaseDirections = creaseEdges.flatMap((edge) => {
      const otherId = (edge.vertices || []).find((vertexId) => {
        const endpoint = pattern.nodeById.get(vertexId);
        return endpoint && endpoint.canonical_index !== canonicalIndex;
      });
      const other = otherId ? pattern.nodeById.get(otherId) : null;
      if (!other) return [];
      const canonicalOther = canonicalNodes.get(other.canonical_index) || other;
      const vector = [canonicalOther.dev[0] - node.dev[0], canonicalOther.dev[1] - node.dev[1]];
      if (Math.hypot(vector[0], vector[1]) <= 1.0e-12) return [];
      return [normalizeAngleRad(signedAngleAround(vector))];
    });
    const sectorAngles = sectorAnglesFromCorners(corners, creaseDirections);
    let kawasakiDeltaDeg = null;
    if (internal && sectorAngles.length >= 4 && sectorAngles.length % 2 === 0) {
      const even = sectorAngles.reduce((acc, value, index) => acc + (index % 2 === 0 ? value : 0), 0);
      const odd = sectorAngles.reduce((acc, value, index) => acc + (index % 2 === 1 ? value : 0), 0);
      kawasakiDeltaDeg = even - odd;
    }
    diagnostics.push({
      id: node.selectionId || node.id,
      vertexId: node.id,
      canonicalIndex,
      internal,
      reason: welded ? "weld n/a" : hasBoundaryLike ? "boundary n/a" : internal ? "internal" : "n/a",
      creaseCount: creaseEdges.length,
      cornerCount: sectorAngles.length,
      triangleCornerCount: corners.length,
      kawasakiDeltaDeg,
      developabilityDeltaDeg,
      maekawaDelta,
      mountainCount,
      valleyCount,
      maekawaKnown: knownMv,
    });
  }
  return diagnostics.sort((a, b) => a.canonicalIndex - b.canonicalIndex);
}

// CoralOstwald訂正 (2026-07-07, msg 4264): computeVertexDiagnostics() reads
// node.dev for its sector-angle geometry — fine on a normal pattern, garbage on
// a welded/closed one (world.pattern.nodes[].dev there is a z-projection of the
// closed 3D shape, same root cause as the CP fix). Build a shadow pattern with
// the SAME topology/canonical-merging as the real (welded) pattern — so seam
// vertices still correctly combine both pre-weld copies' incident creases —
// but with dev coordinates patched in from world.preWeldModelDoc (the flat,
// pre-weld payload snapshot captured in runFoldWeldClose(), the same source the
// CP reconstruction uses), keyed by original_index (stable across the merge).
function patternWithFlatDevForDiagnostics(pattern) {
  const preWeldDoc = world.preWeldModelDoc;
  if (!pattern?.nodes?.length || !preWeldDoc?.nodes?.length) return pattern;
  const flatDevByOriginalIndex = new Map();
  preWeldDoc.nodes.forEach((node, index) => {
    const oi = Number(node.original_index ?? node.originalIndex ?? index);
    if (Array.isArray(node.dev)) flatDevByOriginalIndex.set(oi, node.dev);
  });
  if (!flatDevByOriginalIndex.size) return pattern;
  let changed = false;
  const patchedNodes = pattern.nodes.map((node) => {
    const flatDev = flatDevByOriginalIndex.get(node.original_index);
    if (!flatDev) return node;
    changed = true;
    return { ...node, dev: flatDev.slice() };
  });
  if (!changed) return pattern;
  // Replicate buildPatternMaps()' DUAL keying exactly (raw node.id first, then
  // selectionId) — computeVertexDiagnostics()'s incident-edge loop looks nodes
  // up by the RAW id in edge.vertices (e.g. "v_b_0"), which a merged/welded
  // vertex's TWO pre-weld copies still have distinct values for even though
  // they share one selectionId/canonical_index. Keying only by selectionId (as
  // an earlier version of this function did) silently collapses the two
  // duplicate nodes' raw-id lookups to whichever one is set last, breaking the
  // incident-edge resolution for every welded vertex.
  const patchedNodeById = new Map(patchedNodes.map((node) => [node.id, node]));
  for (const node of patchedNodes) patchedNodeById.set(node.selectionId || node.id, node);
  return { ...pattern, nodes: patchedNodes, nodeById: patchedNodeById };
}

// Shuto要望 (2026-07-07): "満たす/満たさない" node coloring, driven entirely by
// computeVertexDiagnostics()'s existing per-vertex diagnostics — no new geometry
// math. Tolerance/colors named here (not inlined) so the eventual Appearance
// panel (D) has one place to bind sliders to, same convention as LINE_WIDTH_PX.
// Deliberately conservative on "violation": both Kawasaki (angle-sum parity) and
// Maekawa (|M-V|=2, only when every incident crease is fully M/V-assigned) must
// hold — either failing is a REAL local flat-foldability defect. "na" (boundary/
// weld/odd-degree vertices, where kawasakiDeltaDeg is null) is left uncolored —
// these aren't defects, and coloring every boundary node would just be noise.
const FOLDABILITY_TOL_DEG = 1;
const FOLDABILITY_OK_COLOR = "#43d17a";
const FOLDABILITY_VIOLATION_COLOR = "#ffb020";
// Shuto実機フィードバック (2026-07-07, regression on FTpoly7): "na" vertices
// (boundary-adjacent/welded/odd-degree) were left at the DEFAULT unmarked node
// fill (--ink, #eef2f4 in dark theme — nearly white), which is invisible among
// other equally-white unmarked nodes normally — but once foldability coloring
// turns most vertices green/amber, the leftover white ones read as a stray
// marker at a "wrong" spot (reported as a white circle at diagonal×edge
// intersections) rather than the intentionally-uncolored na vertices they are.
// Explicit dim gray only when the coloring mode is actually on.
const FOLDABILITY_NA_COLOR = "#5b6570";
function vertexFoldabilityStatus(diag) {
  if (!diag || diag.kawasakiDeltaDeg === null || diag.kawasakiDeltaDeg === undefined) return "na";
  const kawasakiOk = Math.abs(diag.kawasakiDeltaDeg) < FOLDABILITY_TOL_DEG;
  const maekawaOk = diag.maekawaKnown ? diag.maekawaDelta === 0 : true;
  return kawasakiOk && maekawaOk ? "ok" : "violation";
}

function formatDeg(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "n/a";
  const clean = Math.abs(value) < 0.05 ? 0 : Number(value);
  return `${clean.toFixed(Math.abs(clean) >= 10 ? 0 : 1)} deg`;
}

function diagnosticSummary(diag) {
  if (!diag || !diag.internal) return "K n/a";
  const k = diag.kawasakiDeltaDeg === null ? "K n/a" : `K Δ ${formatDeg(diag.kawasakiDeltaDeg)}`;
  const dev = `Σ ${formatDeg(diag.developabilityDeltaDeg)}`;
  const m = diag.maekawaKnown ? `M Δ ${diag.maekawaDelta}` : "M unknown";
  return `${k} | ${dev} | ${m}`;
}

function selectedVertexDiagnostic() {
  const node = selectionNode(world.selectedId);
  if (!node) return null;
  return world.vertexDiagnostics.find((row) => row.canonicalIndex === node.canonical_index) || null;
}

// msg 4240: the fallback "worst offender" score only weighed kawasaki/developability
// magnitude, so a vertex that violates ONLY Maekawa (kawasakiDeltaDeg ~ 0, but
// |M-V| != 2) could never surface as worst — it'd score 0 same as a clean vertex.
function foldabilityBadgeScore(item) {
  const maekawaScore = item.maekawaKnown ? Math.abs(item.maekawaDelta || 0) * 90 : 0;
  return Math.abs(item.kawasakiDeltaDeg || 0) + Math.abs(item.developabilityDeltaDeg || 0) + maekawaScore;
}

function updateFoldabilityBadge() {
  const selected = selectedVertexDiagnostic();
  const rows = world.vertexDiagnostics.filter((row) => row.internal);
  const row = selected?.internal ? selected : rows.reduce((best, item) => {
    const score = foldabilityBadgeScore(item);
    const bestScore = best ? foldabilityBadgeScore(best) : -1;
    return score > bestScore ? item : best;
  }, null);
  foldabilityBadge.textContent = diagnosticSummary(row);
  foldabilityBadge.title = "Local necessary conditions only; Kawasaki defect values are design information; popped states can show M-V=0 normally.";
}

function syncFoldDepthFromSlider() {
  return foldPercentToFoldDepth(Number(inputs.fold.value));
}

function setFoldPercent(percent) {
  inputs.fold.value = String(Math.max(0, Math.min(1, percent)));
  syncFoldDepthFromSlider();
}

function currentFoldProgress() {
  const fromInput = Number(inputs.fold?.value);
  if (Number.isFinite(fromInput)) return Math.max(0, Math.min(1, fromInput));
  const fromState = Number(world.state?.params?.foldProgress ?? world.state?.params?.foldPercent);
  return Number.isFinite(fromState) ? Math.max(0, Math.min(1, fromState)) : 0;
}

function payloadWithFoldProgress(payload, foldProgress) {
  const fp = Math.max(0, Math.min(1, Number(foldProgress)));
  if (!Number.isFinite(fp)) return payload;
  const next = JSON.parse(JSON.stringify(payload));
  next.default_progress = fp;
  next.fold_progress = fp;
  next.rest_angle_scale = fp;
  next.current_state = {
    ...(next.current_state || {}),
    fold_progress: fp,
    rest_angle_scale: fp,
  };
  next.current_state.params = {
    ...(next.current_state.params || {}),
    foldProgress: fp,
    foldPercent: fp,
    restDepth: fp,
  };
  return next;
}

// CoralOstwald修正 (msg 4305): a spring force is only ever applied inside the
// worker's per-step gradient wrap — it needs MANY consecutive steps to actually
// pull a seam together, not a single one. Bug: `postStep()`'s `world.settled` gate
// (below) already latched true from before the spring was attached, so attaching /
// raising tension alone did nothing until some UNRELATED event happened to
// un-settle (e.g. toggling spring-lines) — that's why the pull only "kicked in"
// at seemingly random moments. This predicate keeps the step loop (and the
// render-continuity flag in animate()) running whenever the spring is actually
// loaded, exactly like foldWeldActive/snapActive/nodeHold already do for their
// own continuous-drive cases — but it still lets updateSettledFromState() flip
// world.settled back to true once the geometry genuinely stops moving (the
// gate below is `&& !isSoftSpringForceActive()`, not a permanent override).
function isSoftSpringForceActive() {
  const spring = world.state?.softSpring;
  return Boolean(spring?.attached) && Number(spring?.params?.tension) > 0;
}

function postStep() {
  // offload/import-centric (NobleEuler): the app boots with NO model (import-first).
  // Don't step the worker until a model has actually loaded, or it would relax an
  // empty solver. Cleared the moment applyState() lands the first imported model.
  if (!world.state) return;
  // W2-3→MVP (RainyTuring): the fold→weld→close view owns the render with its
  // own real-coords state; do not relax the loaded model over it. Cleared on
  // exitFoldWeld() or any user-initiated model load/reset.
  if (world.foldWeldActive) return;
  // Snap test (RainyTuring): while the user is holding the top ring down (push),
  // gate the free relax step so it doesn't undo the displacement hold. The push
  // (drag) and release commands drive relaxation explicitly. Cleared on release/reset.
  if (world.snapActive) return;
  // Node dynamics (NobleEuler): same hold gate, generic — while the user holds a
  // node displacement, don't let the free relax undo it. Cleared on release/reset.
  if (world.nodeHold) return;
  // A/B analyzer scrub uses server-polished static coordinates for visual inspection.
  // Keep them on screen until the next model/solver action replaces the state.
  if (world.analyzeScrubActive) return;
  if (world.liveFoldController?.isActive || world.liveFoldPending) return;
  // (BraveGuericke) North star: OS is the fold-truth. Once an OS frame has been applied
  // to an OS-eligible developable, the OS lane OWNS the fold — the normal bar-hinge
  // solver must NOT relax it back to flat (rest). Without this gate, releasing the
  // slider snaps the fold back to flat. Cleared on model reset/switch (resetOsLiveFoldSession)
  // so non-OS models and post-weld closed surfaces keep the normal relax loop.
  if (world.osLiveFoldHold && world.osLiveFoldPayloadEligible) return;
  if (world.settled && !isSoftSpringForceActive()) return;
  if (world.pending) return;
  world.pending = true;
  worker.postMessage({ type: "step", iterations: Number(inputs.iter.value) });
}

function rebuild(preservePositions = true, initialState = "auto", source = "progress") {
  exitAnalyzeScrubPreview(source === "progress" ? "applyParams" : `rebuild:${source}`);
  // Fold energy samples are only valid for the current geometry/mechanics. A non-progress
  // rebuild (model/mechanics edit) invalidates the curve; a "progress" rebuild (fold sweep)
  // must NOT clear — that is exactly what grows the curve.
  if (source !== "progress") world.foldEnergy.clear();
  const osGate = osLiveGateDecision(source, "rebuild");
  osLiveLog("gate", osGate);
  if (osGate.decision) {
    updateLiveFoldTarget("rebuild");
    return;
  }
  world.pending = true;
  worker.postMessage(messageWithCurrentSolverSeed({
    type: "rebuild",
    source,
    params: readParams(),
    preservePositions,
    initialState,
    streamFoldFrames: false,
  }));
}

function shouldUseOsLiveFoldPreview(source = "progress") {
  return osLiveGateDecision(source, "shouldUse").decision;
}

function osLiveGateDecision(source = "progress", context = "gate") {
  const reasons = [];
  if (!world.osLiveFoldEnabled) reasons.push("disabled");
  if (source !== "progress") reasons.push(`source:${source}`);
  if (world.modelSource !== "json") reasons.push(`modelSource:${world.modelSource}`);
  if (!world.state) reasons.push("no-state");
  if (!osLiveFoldEligible()) reasons.push("not-imported-developable");
  if (world.foldWeldActive) reasons.push("fold-weld-active");
  if (world.snapActive) reasons.push("snap-active");
  if (world.nodeHold) reasons.push("node-hold");
  const decision = reasons.length === 0;
  return {
    context,
    source,
    decision,
    reason: decision ? "eligible" : reasons.join(","),
    importedDevelopableFold: world.state?.importedDevelopableFold ?? null,
    payloadEligible: Boolean(world.osLiveFoldPayloadEligible),
    payloadReason: world.osLiveFoldEligibility?.reasons?.join(",") || null,
    modelSource: world.modelSource,
    hasState: Boolean(world.state),
    pending: Boolean(world.pending),
    liveFoldPending: Boolean(world.liveFoldPending || world.liveFoldCommitPending),
  };
}

function osLiveFoldEligible() {
  return world.state?.importedDevelopableFold === true || world.osLiveFoldPayloadEligible === true;
}

function osLiveLog(event, detail = undefined, level = "log") {
  const logger = console[level] || console.log;
  if (detail === undefined) logger.call(console, `${OS_LIVE_LOG_NAME} ${event}`);
  else logger.call(console, `${OS_LIVE_LOG_NAME} ${event}`, detail);
}

function positionRowsForOsLivePayload(model) {
  const source = model?.positions0 || model?.original_positions || [];
  if (!Array.isArray(source) || source.length === 0) return [];
  if (Array.isArray(source[0])) {
    return source
      .map((row) => [Number(row?.[0]), Number(row?.[1]), Number(row?.[2] ?? 0)])
      .filter((row) => row.every(Number.isFinite));
  }
  const rows = [];
  for (let i = 0; i + 2 < source.length; i += 3) {
    const row = [Number(source[i]), Number(source[i + 1]), Number(source[i + 2])];
    if (row.every(Number.isFinite)) rows.push(row);
  }
  return rows;
}

function isFlatOsLivePayloadModel(model) {
  const rows = positionRowsForOsLivePayload(model);
  if (rows.length < 3) return false;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const row of rows) {
    for (let axis = 0; axis < 3; axis += 1) {
      if (row[axis] < lo[axis]) lo[axis] = row[axis];
      if (row[axis] > hi[axis]) hi[axis] = row[axis];
    }
  }
  let span = 0;
  let minRange = Infinity;
  for (let axis = 0; axis < 3; axis += 1) {
    const range = hi[axis] - lo[axis];
    span = Math.max(span, range);
    minRange = Math.min(minRange, range);
  }
  return span > 0 && minRange / span <= OS_LIVE_IMPORTED_FLAT_TOL;
}

function maxOsLiveRestDeg(payload) {
  let maxRestDeg = 0;
  for (const hinge of payload?.model?.hinges || []) {
    if (hinge?.kind === "facet_bend") continue;
    const restRad = Number(hinge?.rest_angle ?? hinge?.restAngle);
    if (Number.isFinite(restRad)) maxRestDeg = Math.max(maxRestDeg, Math.abs(restRad) * 180.0 / Math.PI);
  }
  for (const edge of payload?.edges || []) {
    const target = Number(edge?.target_fold_angle_deg ?? edge?.targetFoldAngleDeg);
    if (Number.isFinite(target)) maxRestDeg = Math.max(maxRestDeg, Math.abs(target));
  }
  return maxRestDeg;
}

function classifyOsLiveFoldPayload(payload) {
  const reasons = [];
  const hints = payload?.interaction_hints || {};
  if (!payload || payload.schema !== "origami_design_playground_v1" || !payload.model) reasons.push("not-playground-v1");
  if (payload?.compliant_model || payload?.model?.metadata?.representation === "compliant") reasons.push("compliant");
  if (payload?.crease_representation?.selected === "compliant") reasons.push("compliant-selected");
  if (hints.welded_closed) reasons.push("welded-closed");
  if (hints.reference_snap_path || hints.reference_push_path) reasons.push("snap-reference");
  if (Array.isArray(payload?.push_candidates) && payload.push_candidates.length > 0) reasons.push("push-candidates");
  if (!isFlatOsLivePayloadModel(payload?.model)) reasons.push("not-flat-developable");
  const maxRestDeg = maxOsLiveRestDeg(payload);
  if (maxRestDeg < OS_LIVE_IMPORTED_SINGULAR_DEG) reasons.push("not-singular-rest");
  return {
    eligible: reasons.length === 0,
    reasons,
    maxRestDeg,
    nodeCount: Number(payload?.model?.node_count ?? payload?.model?.positions0?.length ?? 0),
    source: "payload",
  };
}

function osLiveHash(value) {
  const text = JSON.stringify(value ?? null);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function osLivePayloadKey(payload) {
  const model = payload?.model || {};
  const fold = payload?.fold || payload?.foldDoc || payload?.fold_doc || payload?.sourceFold || {};
  const nodes = payload?.nodes || fold.vertices_coords || [];
  const edges = payload?.edges || fold.edges_vertices || model.bars || [];
  const faces = model.triangles || fold.faces_vertices || [];
  const hinges = model.hinges || [];
  return [
    payload?.schema || fold.file_spec || "unknown",
    payload?.name || fold.file_title || "unnamed",
    nodes.length,
    edges.length,
    faces.length,
    hinges.length,
    osLiveHash({ nodes, edges, faces, hinges }),
  ].join(":");
}

function resetOsLiveFoldSession(options = {}) {
  const resetError = new Error("OS live fold session reset");
  for (const pending of world.liveFoldRequests.values()) pending.reject?.(resetError);
  world.liveFoldRequests.clear();
  if (world.liveFoldController) {
    try { world.liveFoldController.cancel("model-change"); } catch (_) { /* best-effort */ }
  }
  world.liveFoldController = null;
  world.liveFoldLatestRequestId = null;
  world.liveFoldPending = false;
  world.liveFoldCommitPending = false;
  world.liveFoldPreviewSettled = false;
  world.osLiveFoldFreshCommitPending = false;
  world.osOracleLoadedKey = null;
  world.osLiveFoldTransform = null;
  world.osLiveFoldHold = false;
  world.osLiveFoldLastFrame = null;
  world.osLiveFoldError = null;
  world.osLiveFoldDiagnostics = null;
  if (options.clearPayload) {
    world.osLiveFoldPayload = null;
    world.osLiveFoldPayloadEligible = false;
    world.osLiveFoldEligibility = null;
  }
  if (options.disposeOracle && world.osOracle) {
    try { world.osOracle.dispose(); } catch (_) { /* best-effort */ }
    world.osOracle = null;
  }
}

function osLiveMetricsSummary(metrics = {}) {
  return {
    frame: metrics.frame ?? null,
    substeps: metrics.substeps ?? null,
    creasePercent: metrics.creasePercent ?? null,
    maxNodeError: metrics.maxNodeError ?? null,
    globalError: metrics.globalError ?? null,
    maxStretch: metrics.strain?.maxStretch ?? null,
    nodeCount: metrics.nodeCount ?? null,
    osRequestId: metrics.requestId ?? null,
  };
}

function setOsLiveFoldError(error, context = "os-live-fold") {
  const message = error?.message || String(error);
  const payload = error?.payload || null;
  const failure = {
    message,
    context,
    requestId: payload?.requestId || world.liveFoldLatestRequestId || null,
    requestOp: payload?.requestOp || null,
    timestamp: new Date().toISOString(),
  };
  world.osLiveFoldError = failure;
  world.liveFoldPending = false;
  world.liveFoldCommitPending = false;
  world.osLiveFoldFreshCommitPending = false;
  world.pending = false;
  world.liveFoldPreviewSettled = false;
  clearSettled("os-live-fail-closed");
  statusEl.textContent = `OS live fold failed (${context}): ${message}`;
  dragHint.textContent = "OS live fold fail-closed";
  osLiveLog("fail-closed", {
    ...failure,
    keptFrame: Boolean(world.osLiveFoldLastFrame),
  }, "error");
  publishAgentState();
  return failure;
}

async function ensureOsLiveFoldOracle() {
  if (!world.osLiveFoldPayload) throw new Error("OS live fold missing imported payload");
  if (!osLiveFoldEligible()) {
    throw new Error("OS live fold requires imported developable state");
  }
  if (!world.osOracle) {
    osLiveLog("create-oracle", { hidden: true, width: 1024, height: 768 });
    world.osOracle = createOrigamiSimulatorOracle({
      hidden: true,
      width: 1024,
      height: 768,
      timeoutMs: OS_LIVE_TIMEOUT_MS,
    });
  }
  await world.osOracle.ready;
  await world.osOracle.pause();
  await world.osOracle.configure(OS_LIVE_REGIME);
  const key = osLivePayloadKey(world.osLiveFoldPayload);
  if (world.osOracleLoadedKey !== key) {
    osLiveLog("load-fold", { key });
    const frame = await world.osOracle.loadFold(world.osLiveFoldPayload, { timeoutMs: OS_LIVE_TIMEOUT_MS });
    await world.osOracle.configure(OS_LIVE_REGIME);
    await world.osOracle.pause();
    world.osOracleLoadedKey = key;
    world.osLiveFoldError = null;
    // (BraveGuericke) Compute the OS->model-mm similarity ONCE per loaded model
    // from the flat (creasePercent 0) state, where OS-flat and the playground's
    // model.positions0 are congruent. OS normalizes geometry once at load and keeps
    // that frame for the whole fold, so this single transform maps every later
    // OS frame back into model mm (see mapOsOracleFrame).
    world.osLiveFoldTransform = await computeOsLiveFoldTransform();
    osLiveLog("frame-transform", osLiveFoldTransformSummary(world.osLiveFoldTransform));
  }
  return world.osOracle;
}

// (BraveGuericke) bug#3 fix: osMaxStretch is a flat-false-positive (low for both flat
// and degenerate frames). Report the APPLIED (model-mm) bbox + z-extent so callers can
// judge "did it actually fold?" from data, not stretch alone.
function osAppliedFrameBbox(positions = world.positions) {
  if (!positions || !positions.length) return null;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let k = 0; k < 3; k += 1) {
      const v = positions[i + k];
      if (v < mn[k]) mn[k] = v;
      if (v > mx[k]) mx[k] = v;
    }
  }
  const dx = mx[0] - mn[0], dy = mx[1] - mn[1], dz = mx[2] - mn[2];
  const inPlane = Math.max(dx, dy) || 1;
  return {
    nodeCount: positions.length / 3,
    dx: +dx.toFixed(2), dy: +dy.toFixed(2), dz: +dz.toFixed(2),
    zExtent: +dz.toFixed(2),
    foldedness: +(dz / inPlane).toFixed(4),
  };
}
function osLiveFoldTransformSummary(transform) {
  if (!transform) return { ok: false };
  return {
    ok: true,
    scale: Number(transform.s?.toFixed?.(4) ?? transform.s),
    residRMS: Number(transform.residRMS?.toFixed?.(4) ?? transform.residRMS),
    t: transform.t?.map?.((v) => Number(v.toFixed(2))),
  };
}
async function computeOsLiveFoldTransform() {
  const model = world.osLiveFoldPayload?.model;
  const positions0 = model?.positions0;
  if (!Array.isArray(positions0) || !positions0.length) {
    throw new Error("OS live fold transform: payload missing model.positions0 flat reference");
  }
  const n = positions0.length;
  const modelFlat = new Float32Array(n * 3);
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i += 1) {
    const p = positions0[i];
    for (let k = 0; k < 3; k += 1) {
      const v = Number(p[k]) || 0;
      modelFlat[3 * i + k] = v;
      if (v < mn[k]) mn[k] = v;
      if (v > mx[k]) mx[k] = v;
    }
  }
  const modelDiag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  await world.osOracle.setCreasePercent(0);
  const osFlatRaw = await world.osOracle.getPositions({ timeoutMs: OS_LIVE_TIMEOUT_MS });
  const osFlat = ArrayBuffer.isView(osFlatRaw) ? Float32Array.from(osFlatRaw) : Float32Array.from(osFlatRaw || []);
  if (osFlat.length !== modelFlat.length) {
    throw new Error(`OS live fold transform: OS flat has ${osFlat.length / 3} nodes, model has ${n}`);
  }
  const transform = osComputeSimilarity(osFlat, modelFlat, n);
  if (!Number.isFinite(transform.s) || transform.s <= 0) {
    throw new Error(`OS live fold transform: non-physical scale ${transform.s}`);
  }
  const maxResid = OS_LIVE_TRANSFORM_MAX_RESID_FRAC * modelDiag;
  if (!(transform.residRMS <= maxResid)) {
    throw new Error(`OS live fold transform: flat residual RMS ${transform.residRMS.toFixed(3)} exceeds ${maxResid.toFixed(3)} (import distorted — not a pure similarity)`);
  }
  transform.modelDiag = modelDiag;
  transform.nodeCount = n;
  return transform;
}

function mapOsOracleFrame(frame, options = {}) {
  const rawPositions = frame?.positions;
  if (!rawPositions || typeof rawPositions.length !== "number") {
    throw new Error("OS oracle returned no positions");
  }
  const playgroundLength = world.positions?.length || world.state?.positions?.length || 0;
  if (!playgroundLength) throw new Error("Playground has no loaded positions for OS identity map");
  const positions = ArrayBuffer.isView(rawPositions)
    ? new Float32Array(rawPositions)
    : Float32Array.from(rawPositions);
  if (positions.length !== playgroundLength) {
    throw new Error(`OS identity map unsafe: OS has ${positions.length / 3} nodes, playground has ${playgroundLength / 3}`);
  }
  for (let index = 0; index < positions.length; index += 1) {
    if (!Number.isFinite(positions[index])) {
      throw new Error(`OS identity map unsafe: non-finite position at index ${index}`);
    }
  }
  // (BraveGuericke) Map OS normalized coords back into the playground model-mm frame.
  // Without this the applied bbox collapses to unit scale (the dx1/dy0.1/dz1.5 bug).
  const transform = world.osLiveFoldTransform;
  if (!transform) {
    throw new Error("OS oracle frame: missing model-frame transform (ensureOsLiveFoldOracle must run first)");
  }
  const modelPositions = osApplySimilarity(transform, positions, positions.length / 3);
  for (let index = 0; index < modelPositions.length; index += 1) {
    if (!Number.isFinite(modelPositions[index])) {
      throw new Error(`OS model-frame map unsafe: non-finite position at index ${index}`);
    }
  }
  const metrics = frame.metrics || {};
  const metricsNodeCount = Number(metrics.nodeCount);
  if (Number.isFinite(metricsNodeCount) && Math.abs(metricsNodeCount * 3 - positions.length) > 0.5) {
    throw new Error(`OS identity map unsafe: metrics nodeCount=${metricsNodeCount}, positions=${positions.length / 3}`);
  }
  const targetFraction = Number(options.targetFraction);
  const realized = Number.isFinite(Number(metrics.creasePercent)) ? Number(metrics.creasePercent) : targetFraction;
  const diagnostics = {
    source: "os-oracle",
    context: options.context || "pumpFrame",
    controllerRequestId: options.requestId || null,
    osRequestId: metrics.requestId || null,
    targetFraction: Number.isFinite(targetFraction) ? targetFraction : null,
    realizedProgress: Number.isFinite(realized) ? realized : null,
    frame: metrics.frame ?? null,
    substeps: metrics.substeps ?? null,
    globalError: metrics.globalError ?? null,
    maxNodeError: metrics.maxNodeError ?? null,
    maxStretch: metrics.strain?.maxStretch ?? null,
    nodeCount: positions.length / 3,
    importSeq: metrics.importSeq ?? null,
    settled: Boolean(options.settled),
    settleSteps: options.settleSteps ?? null,
    settleTrace: options.settleTrace || null,
    frameScale: transform.s,
    frameResidRMS: transform.residRMS,
  };
  return {
    positions: modelPositions,
    diagnostics,
    realizedFraction: diagnostics.realizedProgress,
    foldProgress: diagnostics.realizedProgress,
    settled: Boolean(options.settled),
  };
}

function applyOsOracleFrame(mapped) {
  if (!world.state || !mapped?.positions) return;
  const positions = mapped.positions;
  const progress = Number.isFinite(Number(mapped.foldProgress))
    ? Number(mapped.foldProgress)
    : liveFoldTargetFraction();
  const diagnostics = mapped.diagnostics || {};
  const integrity = { ...(world.state.integrity || {}) };
  if (Number.isFinite(Number(diagnostics.maxStretch))) {
    integrity.max_bar_strain = Math.abs(Number(diagnostics.maxStretch));
  } else if (!Number.isFinite(Number(integrity.max_bar_strain))) {
    integrity.max_bar_strain = 0;
  }
  const runtimeDiagnosticModel = canonicalModelWithRuntimeRestSchedule(
    world.flatFoldDoc || world.osLiveFoldPayload || world.state.playgroundModel,
    progress,
  );
  const frameBase = {
    ...world.state,
    params: {
      ...(world.state.params || {}),
      foldPercent: progress,
      foldProgress: progress,
      foldDepth: foldPercentToFoldDepth(progress),
      restDepth: progress,
      restAngleDeg: foldPercentToRestAngleDeg(progress),
    },
    integrity,
    energyDiagnostics: {
      ...(world.state.energyDiagnostics || {}),
      osLiveFold: diagnostics,
      simulationEngine: "os-oracle",
    },
    osLiveFold: diagnostics,
    success: true,
  };
  // A full canonical evaluation is O(bars + hinges). Large library models have
  // thousands of each, so doing it on every preview frame destroys interactivity.
  // The settled frame is the authoritative observation point; preview frames keep
  // live hinge diagnostics and explicitly mark energy evaluation as deferred.
  const frameState = mapped.settled
    ? stateWithLiveStrainDiagnostics(frameBase, positions, runtimeDiagnosticModel, {
      recomputeEnergy: true,
      energyEvaluator: "canonical-bar-hinge-at-os-positions",
      coordinateSource: "os-oracle-settled-frame",
    })
    : stateWithLiveHingeDiagnostics({
      ...frameBase,
      energyDiagnostics: {
        ...frameBase.energyDiagnostics,
        livePositionEnergy: {
          evaluator: "canonical-bar-hinge-at-os-positions",
          coordinateSource: "os-oracle-preview-frame",
          status: "deferred-until-settle",
          replacedReportedEnergy: Number(world.state?.energy),
        },
      },
    }, positions, runtimeDiagnosticModel, { authoritativeSourceRest: true });
  world.positions = positions;
  world.state = frameState;
  world.osLiveFoldLastFrame = mapped;
  world.osLiveFoldDiagnostics = diagnostics;
  world.osLiveFoldError = null;
  // (BraveGuericke) OS frame applied -> OS lane now owns this developable's fold.
  // postStep gates on this so the normal solver can't relax it back to flat.
  world.osLiveFoldHold = true;
  world.pending = false;
  updateBounds(positions);
  updateSurface(frameState);
  updateLinePositions(world.bars, frameState);
  updateLinePositions(world.hinges, frameState);
  updateNodes(frameState);
  updatePinAxes(frameState);
  updateGuides(frameState);
  applyElementStyles();
  updateReadout(frameState);
  if (mapped.settled) {
    world.settled = true;
    world.settleStableFrames = SETTLE_STABLE_FRAMES;
    world.settleLastMaxDelta = 0;
    world.settleLastGradient = 0;
    world.settleLastReason = "os-live-settled";
  } else {
    clearSettled("os-live-frame");
  }
  // OS-live-fold updates world.positions directly and never runs the normal
  // relax-step commit (see postStep's foldWeldDeclaration hook) — without this,
  // a declared weld gap preview never refreshes while dragging fold on an
  // OS-live-fold (imported) model, even though requestFoldWeldGapPreview()
  // itself now reads live positions correctly.
  if (world.foldWeldDeclaration || world.foldWeldExplicitPairs?.length) {
    renderDeclaredWeldGuide();
    requestFoldWeldGapPreview();
  }
  // Same bypass applies to soft-spring observability: this path never runs the
  // worker snapshot, so refresh pair lengths from the just-applied positions and
  // redraw the thread guides/ledger (else endpoint markers and gaps freeze —
  // discipline #10, 2026-07-11 earwig session).
  if (world.state?.softSpring?.attached) {
    refreshSoftSpringLiveLengths();
    rebuildSoftSpringGuides();
    syncSoftSpringUI();
  }
  requestRender(mapped.settled ? "os-live-settled" : "os-live-frame");
  publishAgentState();
}

async function driveOsLiveFoldFrame({ requestId, targetFraction, maxSubsteps, releasing = false } = {}) {
  if (!Number.isFinite(Number(targetFraction))) throw new Error("OS live fold target is not finite");
  const oracle = await ensureOsLiveFoldOracle();
  const steps = Math.max(1, Math.floor(Number(maxSubsteps) || (releasing ? OS_LIVE_FINISH_SUBSTEPS : OS_LIVE_PREVIEW_SUBSTEPS)));
  osLiveLog("pump-frame", { requestId, targetFraction, steps, releasing });
  const frame = await oracle.pumpFrame({
    percent: Math.max(0, Math.min(1, Number(targetFraction))),
    steps,
    chunks: 1,
    timeoutMs: OS_LIVE_TIMEOUT_MS,
  });
  const mapped = mapOsOracleFrame(frame, { requestId, targetFraction, context: "pumpFrame", settled: false });
  applyOsOracleFrame(mapped);
  return {
    diagnostics: mapped.diagnostics,
    realizedFraction: mapped.realizedFraction,
    foldProgress: mapped.foldProgress,
  };
}

async function settleOsLiveFoldFrame({
  requestId,
  targetFraction,
  settleOptions = OS_LIVE_INTERACTIVE_SETTLE_OPTIONS,
  fresh = false,
} = {}) {
  if (!Number.isFinite(Number(targetFraction))) throw new Error("OS live fold settle target is not finite");
  const oracle = await ensureOsLiveFoldOracle();
  const clampedTarget = Math.max(0, Math.min(1, Number(targetFraction)));
  // A fresh API evaluation is a deterministic oracle query, so it must consume
  // one fixed integration budget. Threshold-based early exit can branch at
  // 500/600 steps on tiny GPU readback differences and reintroduce history-like
  // output variance even after reset. Pointer commits remain warm and keep the
  // interactive early-exit behavior.
  const effectiveSettleOptions = fresh
    ? {
      ...settleOptions,
      maxMs: Math.max(OS_LIVE_TIMEOUT_MS, Number(settleOptions.maxMs) || 0),
      stretchTol: -1,
      residTol: -1,
    }
    : settleOptions;
  osLiveLog("settle-start", {
    requestId,
    targetFraction: clampedTarget,
    fresh,
    ...effectiveSettleOptions,
  });
  if (fresh) {
    await oracle.reset({ timeoutMs: OS_LIVE_TIMEOUT_MS });
  }
  await oracle.setCreasePercent(clampedTarget);
  const settled = await oracle.settle(effectiveSettleOptions);
  const mapped = mapOsOracleFrame(settled.frame, {
    requestId,
    targetFraction,
    context: "settle",
    settled: true,
    settleSteps: settled.stepped,
    settleTrace: settled.trace,
  });
  applyOsOracleFrame(mapped);
  osLiveLog("settle-done", {
    requestId,
    diagnostics: mapped.diagnostics,
  });
  return {
    diagnostics: mapped.diagnostics,
    realizedFraction: mapped.realizedFraction,
    foldProgress: mapped.foldProgress,
  };
}

function liveFoldTargetFraction() {
  return normalizeFoldProgress(inputs.fold.value);
}

function ensureLiveFoldController() {
  if (world.liveFoldController) return world.liveFoldController;
  world.liveFoldController = new LiveFoldController({
    getTargetFraction: liveFoldTargetFraction,
    scheduleFrame: (cb) => requestAnimationFrame(cb),
    stepByBudget: async ({ requestId, targetFraction, maxSubsteps, releasing }) => {
      if (!shouldUseOsLiveFoldPreview("progress")) {
        throw new Error("OS live fold preview is not eligible");
      }
      world.liveFoldLatestRequestId = requestId;
      world.liveFoldPending = true;
      world.pending = true;
      try {
        return await driveOsLiveFoldFrame({ requestId, targetFraction, maxSubsteps, releasing });
      } finally {
        world.liveFoldPending = false;
      }
    },
    commitFinal: async ({ requestId, targetFraction }) => {
      const fresh = world.osLiveFoldFreshCommitPending === true;
      world.osLiveFoldFreshCommitPending = false;
      world.liveFoldCommitPending = true;
      world.pending = true;
      try {
        return await settleOsLiveFoldFrame({ requestId, targetFraction, fresh });
      } catch (error) {
        setOsLiveFoldError(error, `commitFinal:${requestId}`);
        throw error;
      } finally {
        world.liveFoldCommitPending = false;
        world.liveFoldPending = false;
      }
    },
    onFrame: () => {
      world.liveFoldPreviewSettled = false;
    },
    onCommit: () => {
      world.liveFoldPreviewSettled = true;
      world.liveFoldPending = false;
      world.pending = false;
    },
    onCancel: () => {
      world.liveFoldPending = false;
      world.liveFoldCommitPending = false;
      world.osLiveFoldFreshCommitPending = false;
      world.pending = false;
      world.liveFoldPreviewSettled = false;
    },
    onError: (error) => {
      setOsLiveFoldError(error, "controller");
    },
  }, {
    previewSubsteps: OS_LIVE_PREVIEW_SUBSTEPS,
    finishSubsteps: OS_LIVE_FINISH_SUBSTEPS,
    targetTolerance: OS_LIVE_TARGET_TOL,
    minFinishFrames: 0,
    maxFinishFrames: 1,
    requestPrefix: "os-live-fold",
  });
  return world.liveFoldController;
}

function startLiveFoldPreview() {
  if (!shouldUseOsLiveFoldPreview("progress")) return false;
  ensureLiveFoldController().start();
  return true;
}

function updateLiveFoldTarget(context = "updateLiveFoldTarget") {
  const gate = osLiveGateDecision("progress", context);
  osLiveLog("update-target-entry", gate);
  if (!gate.decision) {
    osLiveLog("update-target-exit", { ...gate, accepted: false });
    return false;
  }
  // targetChanged() schedules its first OS preview frame asynchronously. Clear
  // the public quiescence latch now, not when that frame eventually arrives;
  // otherwise a real pointer drag temporarily reports settled=true between the
  // input event and onFrame even though the preview gesture is active.
  clearSettled("os-live-preview-target");
  const controller = ensureLiveFoldController();
  controller.targetChanged();
  if (!controller.isStepping) {
    void controller.stepOnce({ force: true });
  }
  osLiveLog("update-target-exit", {
    ...gate,
    accepted: true,
    active: controller.isActive,
    stepping: controller.isStepping,
  });
  return true;
}

function releaseLiveFoldPreview() {
  if (!world.liveFoldController?.isActive) return false;
  world.liveFoldController.release();
  return true;
}

function cancelLiveFoldPreview(reason = "cancel") {
  world.osLiveFoldFreshCommitPending = false;
  world.liveFoldController?.cancel(reason);
}

// CoralOstwald指示 (msg 4352, Shuto承認済): reset should restore the SHAPE (fold%/
// positions) to initial, but a declared weld pair set and any seam M/V pattern-continuation
// intent the user already dialed in are the SLOW part of iterating on a weld — losing them
// on every reset forced a full re-declare/re-propose each retry. Model-switch (loadPreset/
// loadModel) still clears pairs (world.foldWeldExplicitPairs = [] there is untouched;
// topology can change so stale canonical edges would misfire) — this preserve is
// resetToInitialState-only. world.reapplyWeldAfterReset flags the NEXT state landing after
// this reset's worker round-trip to redraw the (still-set) pairs and, if the user had
// applied seam M/V propose before, re-run it (topology is unchanged by reset, so the same
// boundary edges get the same M/V/target deterministically — see applyState()'s drain).
function resetToInitialState() {
  exitAnalyzeScrubPreview("reset");
  world.foldWeldActive = false; // (RainyTuring) reset leaves the fold-weld view
  deselectAll();
  world.foldEnergy.clear();
  world.userAnchors = null;
	      world.anchorRequestId = 0;
	      if (world.foldWeldExplicitPairs?.length) world.reapplyWeldAfterReset = true;
	      const preservedFold = Number(world.preserveFoldProgressForWeldReset);
	      const hasPreservedFold = Number.isFinite(preservedFold);
	      if (hasPreservedFold) {
	        setFoldPercent(preservedFold);
	        world.preserveFoldProgressForWeldReset = null;
	      }
	      if (world.modelSource === "json") {
	        hidePinMenu();
	        world.pending = true;
	        worker.postMessage({ type: "reset", params: readParams(), iterations: Number(inputs.iter.value) });
	        dragHint.textContent = "model reset";
	        return;
	      }
	      const initialState = startInput.value;
	      if (!hasPreservedFold) {
	        if (initialState === "open") setFoldPercent(0);
	        if (initialState === "flat") setFoldPercent(1);
	        if (initialState === "rest") syncFoldDepthFromSlider();
	      }
  world.pending = true;
  worker.postMessage({ type: "reset", params: readParams(), initialState });
  dragHint.textContent = `${initialState} reset`;
}

function cloneAnchors(anchors) {
  return (anchors || []).map((anchor) => ({ node: anchor.node, axes: normalizePinAxes(anchor.axes) }));
}

function anchorByNode(anchors) {
  return new Map((anchors || []).map((anchor) => [anchor.node, anchor]));
}

function userAnchorEditBase() {
  if (world.userAnchors !== null) return cloneAnchors(world.userAnchors);
  return cloneAnchors(world.state?.userAnchorSeed || []);
}

function anchorSignature(anchors) {
  return (anchors || []).map((anchor) => `${anchor.node}:${normalizePinAxes(anchor.axes).join("")}`).join("|");
}

function setAnchorAxes(node, axes) {
  if (!world.state) return null;
  const cleanAxes = normalizePinAxes(axes);
  const base = userAnchorEditBase();
  const index = base.findIndex((anchor) => anchor.node === node);
  if (index < 0) base.push({ node, axes: cleanAxes });
  else base[index] = { node, axes: cleanAxes };
  setAnchors(base);
  dragHint.textContent = `node ${node} pin ${pinAxesLabel(cleanAxes)}`;
  return base.find((anchor) => anchor.node === node) || null;
}

function resolveNodeAnchorIndex(nodeId) {
  if (nodeId != null && Number.isInteger(Number(nodeId)) && String(nodeId).trim() !== "") {
    const node = Math.trunc(Number(nodeId));
    const nodeCount = Math.floor((world.state?.positions?.length || 0) / 3);
    if (node >= 0 && node < nodeCount) return node;
  }
  const runtimeNodes = runtimeNodesForSelectionId(nodeId);
  if (runtimeNodes.length) return runtimeNodes[0];
  const node = selectionNode(nodeId);
  return node ? node.canonical_index : null;
}

function normalizeApiAnchorAxes(axes) {
  if (axes == null) return [1, 1, 1];
  if (Array.isArray(axes) && axes.length === 0) return [];
  if (Array.isArray(axes) && axes.every((axis) => typeof axis === "string")) {
    const names = new Set(axes.map((axis) => axis.toLowerCase()));
    return ["x", "y", "z"].map((axis) => (names.has(axis) ? 1 : 0));
  }
  if (axes && typeof axes === "object" && !Array.isArray(axes)) {
    return ["x", "y", "z"].map((axis) => (axes[axis] ? 1 : 0));
  }
  return normalizePinAxes(axes);
}

function setNodeAnchor(nodeId, axes = [1, 1, 1]) {
  if (!world.state) return null;
  const node = resolveNodeAnchorIndex(nodeId);
  if (!Number.isInteger(node)) return null;
  const cleanAxes = normalizeApiAnchorAxes(axes);
  if (cleanAxes.length === 0 || !cleanAxes.some(Boolean)) {
    const base = userAnchorEditBase().filter((anchor) => anchor.node !== node);
    setAnchors(base);
    dragHint.textContent = `node ${node} unpinned`;
    return null;
  }
  return setAnchorAxes(node, cleanAxes);
}

function currentAnchorsSnapshot() {
  return {
    anchorMode: world.state?.anchorMode || "default",
    anchors: cloneAnchors(world.state?.anchors || []),
    defaultAnchors: cloneAnchors(world.state?.defaultAnchors || []),
    userAnchors: world.state?.userAnchors === null ? null : cloneAnchors(world.state?.userAnchors || []),
    userAnchorSeed: cloneAnchors(world.state?.userAnchorSeed || []),
    fixedDofs: Array.from(world.state?.fixedDofs || []),
    fixedDofCount: Number(world.state?.fixedDofCount ?? (world.state?.fixedDofs || []).length),
    solverFixedNodes: Array.from(world.state?.solverFixedNodes || []),
    solverFixedDofCount: Number(world.state?.solverFixedDofCount ?? 0),
  };
}

function hidePinMenu() {
  pinMenu.hidden = true;
  world.pinMenuNode = null;
}

function syncOpenPinMenu(state = world.state) {
  if (world.pinMenuNode === null || pinMenu.hidden) return;
  const anchor = anchorByNode(state?.anchors).get(world.pinMenuNode);
  if (!anchor) {
    hidePinMenu();
    return;
  }
  syncPinMenu(anchor);
}

function syncPinMenu(anchor) {
  const axes = normalizePinAxes(anchor.axes);
  for (const input of pinAxisChecks) {
    input.checked = Boolean(axes[Number(input.dataset.pinAxis)]);
  }
  pinMenuTitle.textContent = `Pin ${anchor.node}`;
}

function showPinMenu(event, node) {
  if (!world.state) return false;
  const anchor = anchorByNode(world.state.anchors).get(node);
  if (!anchor) return false;
  world.pinMenuNode = node;
  syncPinMenu(anchor);
  const parentRect = canvas.parentElement.getBoundingClientRect();
  const menuWidth = 150;
  const menuHeight = 118;
  pinMenu.style.left = `${Math.max(8, Math.min(parentRect.width - menuWidth - 8, event.clientX - parentRect.left + 10))}px`;
  pinMenu.style.top = `${Math.max(8, Math.min(parentRect.height - menuHeight - 8, event.clientY - parentRect.top + 10))}px`;
  pinMenu.hidden = false;
  return true;
}

function pinSummary(state) {
  const anchors = state.anchors || [];
  if ((state.anchorMode || "default") !== "user") return String(anchors.length);
  const counts = new Map();
  for (const anchor of anchors) {
    const label = pinAxesLabel(anchor.axes);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const detail = Array.from(counts.entries()).map(([label, count]) => `${count} ${label}`).join(", ");
  return `${anchors.length} user${detail ? ` (${detail})` : ""}`;
}

function applyAnchorPreview(anchors, anchorVersion) {
  if (!world.state) return;
  const nodeCount = world.state.positions.length / 3;
  const anchorInfo = effectiveAnchors(world.state.defaultAnchors, anchors, nodeCount);
  const nextState = {
    ...world.state,
    anchors: anchorInfo.anchors,
    anchorMode: anchorInfo.mode,
    anchorVersion,
    userAnchors: anchors === null ? null : cloneAnchors(anchors),
  };
  world.state = nextState;
  world.userAnchors = nextState.userAnchors;
  const signature = `${nextState.anchorMode}:${anchorSignature(nextState.anchors)}`;
  if (world.anchorSignature !== signature) {
    world.anchorSignature = signature;
    rebuildNodes(nextState);
    rebuildPinAxes(nextState);
  }
  updateNodes(nextState);
  updatePinAxes(nextState);
  updateReadout(nextState);
  syncOpenPinMenu(nextState);
}

function setAnchors(anchors) {
  const nodeCount = world.state ? world.state.positions.length / 3 : 0;
  const normalized = anchors === null ? null : normalizeAnchors(anchors, nodeCount);
  world.userAnchors = normalized;
  world.anchorRequestId += 1;
  applyAnchorPreview(normalized, world.anchorRequestId);
  world.pending = true;
  const message = {
    type: "setAnchors",
    anchors: normalized,
    anchorVersion: world.anchorRequestId,
    iterations: Number(inputs.iter.value),
  };
  worker.postMessage(messageWithCurrentSolverSeed(message));
}

function makeLine(color, dashed = false, opacity = 1, width = 1) {
  const material = dashed
    ? new THREE.LineDashedMaterial({ color, dashSize: 0.055, gapSize: 0.04, transparent: true, opacity })
    : new THREE.LineBasicMaterial({ color, transparent: true, opacity, linewidth: width });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6), 3));
  return new THREE.Line(geometry, material);
}

const lineBatchColorScratch = new THREE.Color();
const nodeBatchColorScratch = new THREE.Color();
const nodeBatchMatrixScratch = new THREE.Matrix4();
const nodeBatchPositionScratch = new THREE.Vector3();
const nodeBatchQuaternionScratch = new THREE.Quaternion();
const nodeBatchScaleScratch = new THREE.Vector3();

// Package B (Shuto実機フィードバック 2026-07-07): pixel widths for each crease/bar
// style, in the fixed vocabulary the future Appearance panel (D) will bind sliders to
// — kept as named constants rather than inlined so that panel has a single place to
// read/write. M and V are the mountain-valley language the print kit legend uses
// (CLAUDE.md 印刷キット規約) and get emphasized; plain bars and facet-bend (virtual,
// non-physical) diagonals stay thin/dim so they read as structure, not creases.
const LINE_WIDTH_PX = { solid: 1.5, mountain: 4, valley: 4, facet: 1.25 };
const lineDashParams = {
  valley: { dashSize: 0.055, gapSize: 0.04 },
  facet: { dashSize: 0.035, gapSize: 0.035 },
};
// Populated by makeLineBatch(); resize() keeps every material's resolution uniform
// (screen-space px, required for both line width and Line2's own raycast) in sync.
const fatLineMaterials = [];

// WebGL ignores THREE.LineBasicMaterial#linewidth on (almost) every platform, so the
// old batches rendered every crease/bar at a flat 1px regardless of the `width` field
// callers set — no way to make M/V "significantly thicker" as Shuto asked. Line2/
// LineSegmentsGeometry/LineMaterial draw lines as camera-facing quads, so linewidth (in
// CSS px, worldUnits:false) actually renders and its screen-space raycast (see the
// Line2 raycaster.params above) makes fat creases easy to click too.
//
// LineSegmentsGeometry.setColors() only stores RGB (see three's own source — no alpha
// channel), but this scene already leans on a *per-vertex alpha* channel for strain/
// energy/highlight fades and for discarding fully-transparent segments so they don't
// still occlude/pick. onBeforeCompile patches LineMaterial's shader to add that back:
// an instanceAlphaStart/End pair (mirroring instanceColorStart/End's own start/end
// split) feeding a `vLineAlpha` that multiplies the final fragment alpha.
function makeBatchedLineMaterial(style) {
  const dashed = style === "valley" || style === "facet";
  const dash = lineDashParams[style] || { dashSize: 0.055, gapSize: 0.04 };
  const material = new LineMaterial({
    color: 0xffffff,
    linewidth: LINE_WIDTH_PX[style] ?? 1.5,
    vertexColors: true,
    transparent: true,
    dashed,
    dashScale: 1,
    dashSize: dash.dashSize,
    gapSize: dash.gapSize,
    alphaToCoverage: false,
  });
  const currentSize = renderer.getSize(new THREE.Vector2());
  material.resolution.set(currentSize.x || 1, currentSize.y || 1);
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "attribute vec3 instanceColorEnd;",
        "attribute vec3 instanceColorEnd;\n\t\tattribute float instanceAlphaStart;\n\t\tattribute float instanceAlphaEnd;\n\t\tvarying float vLineAlpha;"
      )
      .replace(
        "void main() {",
        "void main() {\n\n\t\t\tvLineAlpha = ( position.y < 0.5 ) ? instanceAlphaStart : instanceAlphaEnd;"
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("varying float vLineDistance;", "varying float vLineDistance;\n\t\tvarying float vLineAlpha;")
      .replace(
        "gl_FragColor = vec4( diffuseColor.rgb, alpha );",
        "if ( vLineAlpha <= 0.001 ) discard;\n\t\t\tgl_FragColor = vec4( diffuseColor.rgb, alpha * vLineAlpha );"
      );
  };
  material.customProgramCacheKey = () => `origami-line2-alpha-v1-${style}`;
  fatLineMaterials.push(material);
  return material;
}

function lineBatchStyleForHinge(row) {
  if (row.kind === "facet_bend" || row.assignment === "F") return "facet";
  if (row.assignment === "M") return "mountain";
  if (row.assignment === "V") return "valley";
  return "solid";
}

function renderTopologyKey(state) {
  if (!state) return "";
  // Counts alone are not a topology key: CP Apply can replace one crease with
  // another while preserving |V|/|E|/|F|. In that case reusing the old line
  // batches makes their saved node pairs index the new positions, leaving a
  // detached/stale crease in the 3D view. Include every field that determines
  // surface indices, line endpoints/style, or node instances.
  const triangles = (state.triangles || []).map((row) => row.join(",")).join(";");
  const bars = (state.bars || []).map((row) => `${row.i},${row.j}`).join(";");
  const hinges = (state.hinges || []).map((row) => (
    `${row.edge?.[0]},${row.edge?.[1]},${row.kind || ""},${row.assignment || ""}`
  )).join(";");
  const nodes = (state.internalNodes || []).join(",");
  return `t:${triangles}|b:${bars}|h:${hinges}|n:${nodes}`;
}

function makeLineBatch(style, segments) {
  const geometry = new LineSegmentsGeometry();
  const positions = new Float32Array(segments.length * 6);
  // rgb only — LineSegmentsGeometry#setColors() has no alpha channel; alpha is a
  // separate custom instanceAlphaStart/End pair patched into the shader above.
  const colors = new Float32Array(segments.length * 6);
  geometry.setPositions(positions);
  geometry.setColors(colors);
  const alphas = new Float32Array(segments.length * 2).fill(1);
  const alphaBuffer = new THREE.InstancedInterleavedBuffer(alphas, 2, 1);
  geometry.setAttribute("instanceAlphaStart", new THREE.InterleavedBufferAttribute(alphaBuffer, 1, 0));
  geometry.setAttribute("instanceAlphaEnd", new THREE.InterleavedBufferAttribute(alphaBuffer, 1, 1));
  const dashed = style === "valley" || style === "facet";
  let dashDistances = null;
  if (dashed) {
    dashDistances = new Float32Array(segments.length * 2);
    const distanceBuffer = new THREE.InstancedInterleavedBuffer(dashDistances, 2, 1);
    geometry.setAttribute("instanceDistanceStart", new THREE.InterleavedBufferAttribute(distanceBuffer, 1, 0));
    geometry.setAttribute("instanceDistanceEnd", new THREE.InterleavedBufferAttribute(distanceBuffer, 1, 1));
  }
  const line = new LineSegments2(geometry, makeBatchedLineMaterial(style));
  line.userData.batchStyle = style;
  line.userData.segments = segments;
  line.userData.dashDistances = dashDistances;
  line.frustumCulled = false;
  return line;
}

// ⑲ (id 4143, Shuto実機フィードバック): node markers were a FIXED absolute size
// (world.markerBaseSize default 0.066) scaled only by handleScale=1/world.scale
// — a viewport-fit compensation tied to the model's overall bounding span, not
// its mesh density. A large/fine model (sharpangle, 325 nodes) has the same
// bounding span class as a small one but a much shorter median bar length, so
// fixed-size spheres overlap into a solid mass that swallows the geometry and
// hides which node is a pin. Deriving the base size from the model's OWN median
// bar length fixes this per-model, automatically, on every load/rebuild.
const MARKER_SIZE_BAR_FRACTION = 0.1; // mid of the suggested 8-15% range
function medianBarLength(state) {
  const bars = state?.bars;
  const positions = state?.positions;
  if (!Array.isArray(bars) || !bars.length || !positions) return null;
  const lengths = [];
  for (const bar of bars) {
    const ax = positions[3 * bar.i], ay = positions[3 * bar.i + 1], az = positions[3 * bar.i + 2];
    const bx = positions[3 * bar.j], by = positions[3 * bar.j + 1], bz = positions[3 * bar.j + 2];
    const length = Math.hypot(bx - ax, by - ay, bz - az);
    if (Number.isFinite(length) && length > 0) lengths.push(length);
  }
  if (!lengths.length) return null;
  lengths.sort((a, b) => a - b);
  const mid = Math.floor(lengths.length / 2);
  return lengths.length % 2 ? lengths[mid] : (lengths[mid - 1] + lengths[mid]) / 2;
}

// markerBaseSize's UNIT CONTRACT (found the hard way — matters for this fix):
// markerScale in updateNodes() is handleScale*mult where handleScale cancels
// both world.scale and the camera-distance change relative to the authored view,
// and world.scale is what shrinks the WHOLE scene root to fit the live camera
// frustum regardless of the model's own coordinate units. Because
// the node markers apply handleScale on top of markerBaseSize, and the parent
// root applies world.scale on top of THAT, the two cancel EXACTLY — the final
// world radius is markerBaseSize*cameraDistanceScale*mult. Perspective divides
// that by camera distance, keeping its projected size stable while auto-fit keeps
// the sheet footprint stable.
// That means markerBaseSize must already be expressed in VIEWPORT-normalized
// units (the ~0.01-0.2 range the old fixed 0.066 constant / the Marker size
// slider's min/max live in) — NOT in the model's own raw coordinate units.
// A first pass at this fix used medianBarLength(state)*FRACTION directly (raw
// model units) and looked right on the small parametric model (whose own units
// happen to be ~1) but silently broke on an imported mm-scale model
// (miura_sharpangle, span≈1682mm): the marker geometry came out ~8.5mm radius,
// i.e. ~8.5 viewport-units after handleScale/world.scale cancel — several
// TIMES the whole fitted model, so large the camera ended up INSIDE the
// sphere (front-face culling from inside made the 3D view render as an empty
// black frame, not an oversized black blob as expected). The `* world.scale`
// below converts medianBarLength from raw model units into that same
// viewport-normalized space the rest of this formula lives in. Dividing by the
// same camera compensation applied at render time prevents an auto-size seeded
// at a near camera from being compensated twice.
function markerCameraDistanceScale() {
  const distance = camera.position.distanceTo(controls.target);
  if (!Number.isFinite(distance) || distance <= 0) return 1;
  return Math.max(distance, camera.near * 2, 1.0e-6) / DEFAULT_CAMERA_DISTANCE;
}

function autoMarkerBaseSize(state) {
  const median = medianBarLength(state);
  if (!Number.isFinite(median) || median <= 0) return world.markerBaseSize;
  return median * world.scale * MARKER_SIZE_BAR_FRACTION / markerCameraDistanceScale();
}

function makeNodeBatch(state) {
  const count = state.internalNodes.length;
  if (!count) return null;
  const geometry = new THREE.SphereGeometry(world.markerBaseSize, 18, 12);
  // ⑲ KNOWN LIMITATION (investigated, not fixed): with this three@0.160.0 /
  // InstancedMesh / MeshBasicMaterial combination, per-instance color
  // (mesh.setColorAt + material.vertexColors=true) renders every instance a
  // uniform near-black regardless of what's written into instanceColor —
  // confirmed by direct inspection: the instanceColor buffer holds the
  // correct values (verified byte-for-byte against pinColor()'s hues), yet
  // sampled output pixels are (0,0,0)/(20,21,22) everywhere, even right after
  // a synchronous re-render. Tried and ruled out: MeshStandardMaterial (same
  // result, plus a lighting-dependent specular highlight that made it look
  // like a lit-material issue at first), depthTest/depthWrite variations,
  // populating instanceColor before vs. after adding the mesh to the scene,
  // and NoColorSpace-tagged raw color values (rules out an sRGB double-
  // conversion). Root cause not isolated within this task's scope. Per-
  // VERTEX color on a plain (non-instanced) BufferGeometry works fine
  // elsewhere in this file (see the ⑰ strain-view surface coloring) — only
  // per-INSTANCE color on an InstancedMesh is affected.
  //
  // Given that, ⑲'s "tell a pin apart from a regular node" requirement is
  // met WITHOUT relying on sphere body color: size (markerScale below: pins
  // 1.4x vs regular 0.7x — a 2x ratio) and the axis-constraint lines
  // (makePinAxisLine, which DO render in their assigned color; see
  // updatePinAxes) are suffient and were verified in a live pixel check.
  // pinColor()/nodeBatchColorScratch below are left in place — they compute
  // and write the intended color correctly, so if the instancing-color
  // rendering issue is ever root-caused/fixed upstream, the hue-based
  // distinction starts working with no further change here.
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.userData.nodeIds = [];
  mesh.userData.elementIds = [];
  mesh.userData.anchored = [];
  // Batched replacement for the old per-marker guard: marker.frustumCulled = false.
  mesh.frustumCulled = false;
  mesh.renderOrder = 20;
  return mesh;
}

function lineHitElementId(hit) {
  const segments = hit?.object?.userData?.segments;
  if (!segments) return hit?.object?.userData?.elementId || null;
  // Package B: LineSegments2#raycast() (Line2/fat-line batches) reports the hit
  // instance directly as `faceIndex` — there's no flat position-buffer `index` to
  // halve the way the old THREE.LineSegments raycast worked (see former per-vertex
  // `hit.index` math this replaced).
  const segmentIndex = Number.isInteger(hit.faceIndex) ? hit.faceIndex : 0;
  return segments[segmentIndex]?.elementId || null;
}

function nodeHitNode(hit) {
  const nodeIds = hit?.object?.userData?.nodeIds;
  if (nodeIds && Number.isInteger(hit.instanceId)) return nodeIds[hit.instanceId] ?? null;
  return hit?.object?.userData?.node ?? null;
}

function disposeObject(object) {
  object.traverse((child) => {
    child.geometry?.dispose();
    if (Array.isArray(child.material)) {
      for (const material of child.material) material.dispose();
    } else {
      child.material?.dispose();
    }
  });
}

function clearGroup(group) {
  // Package A: group.remove() (not a raw array splice) so CSS2DObject's "removed"
  // listener fires and detaches its DOM element — without it, labels never leave
  // the page even after the THREE.Object3D holding them is gone.
  while (group.children.length) {
    const child = group.children[group.children.length - 1];
    group.remove(child);
    disposeObject(child);
  }
}

function lineColor(row) {
  if (row.assignment === "M") return 0xff5a54;
  if (row.assignment === "V") return 0x66a0ff;
  if (row.kind === "facet_bend" || row.assignment === "F") return 0xff70bd;
  return 0xaeb8be;
}

function pinColor(axes) {
  const type = pinAxesType(axes);
  if (type === "z") return 0x66a0ff;
  if (type === "xy") return 0x51d88a;
  return 0xffd166;
}

function makePinAxisLine(axis, color) {
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  const geometry = new THREE.BufferGeometry().setFromPoints([from, to]);
  const material = new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
    depthWrite: false,
  });
  const line = new THREE.Line(geometry, material);
  line.userData.axis = axis;
  line.renderOrder = 35;
  return line;
}

function rebuildPinAxes(state) {
  clearGroup(pinAxisGroup);
  for (const anchor of state.anchors) {
    const axes = normalizePinAxes(anchor.axes);
    const group = new THREE.Group();
    group.userData.node = anchor.node;
    if (axes[0]) group.add(makePinAxisLine(0, 0xff5a54));
    if (axes[1]) group.add(makePinAxisLine(1, 0x51d88a));
    if (axes[2]) group.add(makePinAxisLine(2, 0x66a0ff));
    pinAxisGroup.add(group);
  }
  updatePinAxes(state);
}

function updatePinAxes(state) {
  const length = 0.18 / Math.max(world.scale, 1.0e-6);
  const lift = 0.16 / Math.max(world.scale, 1.0e-6);
  const directions = [
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(0, 0, 1),
  ];
  for (const group of pinAxisGroup.children) {
    const node = group.userData.node;
    const center = new THREE.Vector3(
      state.positions[3 * node],
      state.positions[3 * node + 1],
      state.positions[3 * node + 2] + lift,
    );
    for (const line of group.children) {
      const dir = directions[line.userData.axis];
      const p = line.geometry.attributes.position.array;
      p[0] = center.x - dir.x * length;
      p[1] = center.y - dir.y * length;
      p[2] = center.z - dir.z * length;
      p[3] = center.x + dir.x * length;
      p[4] = center.y + dir.y * length;
      p[5] = center.z + dir.z * length;
      line.geometry.attributes.position.needsUpdate = true;
    }
  }
}

function guideSignature(state) {
  const model = state.playgroundModel;
  if (!model) return "sheet";
  const path = model.interaction_hints?.reference_snap_path;
  const pushPath = model.interaction_hints?.reference_push_path;
  const push = model.push_candidates || [];
  return `${model.name}:${push.map((item) => item.node).join(",")}:${path?.node ?? ""}:${path?.pins?.length ?? 0}:${pushPath?.target_heights_forward?.length ?? 0}`;
}

function makeGuideMarker(node, color = 0xffd166) {
  const marker = new THREE.Mesh(
    new THREE.TorusGeometry(0.13, 0.014, 8, 28),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
      depthWrite: false,
    })
  );
  marker.userData.node = node;
  marker.renderOrder = 40;
  return marker;
}

function shouldRenderPushCandidateGuides(model) {
  if (!model) return false;
  if (model.interaction_hints?.generated_sheet_params) return false;
  return Array.isArray(model.push_candidates) && model.push_candidates.length > 0;
}

function modelPointToScene(point, zLift = 0) {
  return new THREE.Vector3(
    (Number(point[0]) - world.center.x) * world.scale,
    (Number(point[1]) - world.center.y) * world.scale,
    (Number(point[2]) - world.center.z) * world.scale + zLift,
  );
}

function makeGuidePathLine(pins) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pins.length * 3), 3));
  const material = new THREE.LineDashedMaterial({
    color: 0xffe08a,
    dashSize: 0.09,
    gapSize: 0.055,
    transparent: true,
    opacity: 0.98,
    depthTest: false,
    depthWrite: false,
  });
  const line = new THREE.Line(geometry, material);
  line.userData.guidePins = pins.map((pin) => [Number(pin[0]), Number(pin[1]), Number(pin[2])]);
  line.renderOrder = 38;
  return line;
}

function updateGuidePathLine(line) {
  const pins = line.userData.guidePins || [];
  const array = line.geometry.attributes.position.array;
  for (let index = 0; index < pins.length; index += 1) {
    const point = modelPointToScene(pins[index], 0.035);
    array[3 * index] = point.x;
    array[3 * index + 1] = point.y;
    array[3 * index + 2] = point.z;
  }
  line.geometry.attributes.position.needsUpdate = true;
  line.geometry.computeBoundingBox();
  line.geometry.computeBoundingSphere();
  line.computeLineDistances();
}

function rebuildGuides(state) {
  clearGroup(guideGroup);
  const model = state.playgroundModel;
  if (!model) return;
  if (model.interaction_hints?.welded_closed) return;
  if (shouldRenderPushCandidateGuides(model)) {
    for (const candidate of model.push_candidates || []) {
      const node = Number(candidate.node);
      if (!Number.isInteger(node)) continue;
      guideGroup.add(makeGuideMarker(node, 0xffd166));
    }
  }
  const path = model.interaction_hints?.reference_snap_path;
  if (path?.pins?.length > 1) {
    guideGroup.add(makeGuidePathLine(path.pins));
    guideGroup.add(makeGuideMarker(Number(path.node), 0xff70bd));
  }
  updateGuides(state);
}

function updateGuides(state) {
  const lift = 0.12;
  for (const item of guideGroup.children) {
    if (item.userData.guidePins) {
      updateGuidePathLine(item);
      continue;
    }
    const node = item.userData.node;
    if (!Number.isInteger(node)) continue;
    item.position.copy(modelPointToScene([
      state.positions[3 * node],
      state.positions[3 * node + 1],
      state.positions[3 * node + 2],
    ], lift));
    item.quaternion.copy(camera.quaternion);
    item.scale.setScalar(1);
  }
}

function rebuildLines(state) {
  clearGroup(barGroup);
  clearGroup(hingeGroup);
  world.lineBatches = [];
  world.bars = [];
  world.hinges = [];
  const buckets = {
    solid: [],
    mountain: [],
    valley: [],
    facet: [],
  };
  for (const [index, bar] of state.bars.entries()) {
    buckets.solid.push({
      edge: [bar.i, bar.j],
      elementId: world.pattern?.edgeIdByCanonical.get(edgeKey(bar.i, bar.j)) || null,
      energyKind: "bar",
      energyIndex: index,
      baseColor: 0x8a969e,
      baseOpacity: 0.34,
    });
  }
  for (const [index, row] of state.hinges.entries()) {
    const strainU = Math.min(1, (Number(row.residualAbsDeg) || 0) / strainMaxDeg());
    const opacity = world.strainMode ? 0.22 + 0.78 * strainU : 0.95;
    const baseColor = lineColor(row);
    buckets[lineBatchStyleForHinge(row)].push({
      edge: row.edge,
      elementId: world.pattern?.edgeIdByCanonical.get(edgeKey(row.edge[0], row.edge[1])) || null,
      energyKind: "hinge",
      energyIndex: index,
      baseColor,
      baseOpacity: opacity,
    });
  }
  for (const style of ["solid", "mountain", "valley", "facet"]) {
    if (!buckets[style].length) continue;
    const batch = makeLineBatch(style, buckets[style]);
    hingeGroup.add(batch);
    world.lineBatches.push(batch);
  }
  world.hinges = world.lineBatches;
  applyMvHighlight();
  syncFacetBatchVisibility();
}

// Shuto直接要望 (2026-07-07): the CP pane's "diagonals" toggle used to only filter
// what drawCreasePattern() drew in 2D — the 3D facet-bend batch (pink dashed,
// style "facet" from makeLineBatch) always rendered regardless. One flag now
// drives both surfaces. Called after every rebuildLines() (new batch instance)
// and from the toggle's click handler (existing batch, no rebuild needed).
function syncFacetBatchVisibility() {
  for (const batch of world.lineBatches) {
    if (batch.userData.batchStyle === "facet") batch.visible = world.cpShowFacet;
  }
}

// Shuto要望 (2026-07-09): live M/V crease appearance. applyElementStyles() only writes
// per-vertex color/alpha (instanceColor/instanceAlpha) — it never touches
// material.linewidth or material.opacity — so setting those per mountain/valley batch
// material here persists across frames. opacity multiplies the shader's per-vertex alpha
// (gl_FragColor alpha * vLineAlpha), giving a global M/V dimmer on top of strain fades.
// Re-applied after every rebuildLines() (fresh material instances) and on control change.
function applyMvHighlight() {
  const mv = world.mvHighlight || { visible: true, width: 4, opacity: 1 };
  for (const batch of world.lineBatches) {
    const style = batch.userData.batchStyle;
    if (style !== "mountain" && style !== "valley") continue;
    batch.visible = mv.visible !== false;
    if (batch.material) {
      batch.material.linewidth = Number(mv.width) || 4;
      batch.material.opacity = Number.isFinite(Number(mv.opacity)) ? Number(mv.opacity) : 1;
      batch.material.needsUpdate = true;
    }
  }
}

function syncMvHighlightUI() {
  const mv = world.mvHighlight;
  const toggle = document.getElementById("mvHighlightToggle");
  const widthSlider = document.getElementById("mvWidthSlider");
  const widthLabel = document.getElementById("mvWidthLabel");
  const opacitySlider = document.getElementById("mvOpacitySlider");
  const opacityLabel = document.getElementById("mvOpacityLabel");
  if (toggle) {
    toggle.setAttribute("aria-pressed", String(mv.visible !== false));
    toggle.textContent = mv.visible !== false ? "on" : "off";
  }
  if (widthSlider && document.activeElement !== widthSlider) widthSlider.value = String(mv.width);
  if (widthLabel) widthLabel.textContent = Number(mv.width).toFixed(1);
  if (opacitySlider && document.activeElement !== opacitySlider) opacitySlider.value = String(mv.opacity);
  if (opacityLabel) opacityLabel.textContent = Number(mv.opacity).toFixed(2);
}

// Single entry point for the toggle, both sliders, and the playgroundAPI mirror so UI and
// API can't drift (UI↔API parity, CLAUDE.md). patch = {visible?, width?, opacity?}.
function setMvHighlight(patch = {}) {
  const mv = world.mvHighlight || (world.mvHighlight = { visible: true, width: 4, opacity: 1 });
  if (patch.visible !== undefined) mv.visible = Boolean(patch.visible);
  if (patch.width !== undefined && Number.isFinite(Number(patch.width))) {
    mv.width = Math.min(12, Math.max(1, Number(patch.width)));
  }
  if (patch.opacity !== undefined && Number.isFinite(Number(patch.opacity))) {
    mv.opacity = Math.min(1, Math.max(0.1, Number(patch.opacity)));
  }
  applyMvHighlight();
  syncMvHighlightUI();
  requestRender("mv-highlight");
  return { ...mv };
}

// Shuto要望 (2026-07-09): general face appearance. Opacity is a pure material tweak (no
// geometry rebuild); flat/colour change the vertex colours so they need updateSurface().
function applyFaceOpacity() {
  const op = Number(world.faceAppearance?.opacity);
  const opacity = Number.isFinite(op) ? Math.min(1, Math.max(0, op)) : 1;
  surfaceMaterial.opacity = opacity;
  surfaceMaterial.transparent = opacity < 1;
  surfaceMaterial.needsUpdate = true;
}

// Shuto要望 (2026-07-14): "strain view off → washi (和紙)". In the plain view the
// surface renders as warm matte Japanese paper — a light paper base with a subtle
// deterministic fibre mottle, a matte roughness, slight translucency, and a warm
// backlight so folded panels glow — instead of the height colormap. Any strain /
// energy / bar view (or the Flat faces override) turns washi off so the
// quantitative colours read true. Single sync point: applyWashiMode() runs at the
// end of updateSurface(), which every appearance/view change funnels through.
const _washiScratch = new THREE.Color();
function washiIsActive() {
  return world.strainView === "off"
    && !world.energyMode
    && !(world.faceAppearance?.flat)
    && world.faceAppearance?.washi !== false;
}
function washiVertexColor(node) {
  // The glass hue comes from material.color / attenuationColor (settable in the
  // View panel), so keep the per-vertex colour ~white and only add a whisper of
  // luminance mottle (deterministic, no RNG) so large panels aren't dead-flat.
  const a = Math.sin(node * 12.9898) * 43758.5453; const r1 = a - Math.floor(a);
  return _washiScratch.setRGB(1, 1, 1).offsetHSL(0, 0, (r1 - 0.5) * 0.03);
}
function applyWashiMode() {
  const on = washiIsActive();
  if (on) {
    // Real glass: physical transmission (refracts the structure behind it) + an
    // env map for reflections + a clearcoat gloss layer. Cool near-white tint from
    // the vertex colours. depthWrite:false lets overlapping folded panels layer.
    // Live-tunable from the View panel (Glass: transmission / reflection / frost).
    const gl = world.faceAppearance?.glass || {};
    const transmission = Number.isFinite(Number(gl.transmission)) ? Math.min(1, Math.max(0, Number(gl.transmission))) : 0.98;
    const reflection = Number.isFinite(Number(gl.reflection)) ? Math.min(1.5, Math.max(0, Number(gl.reflection))) : 0.4;
    const frost = Number.isFinite(Number(gl.roughness)) ? Math.min(1, Math.max(0, Number(gl.roughness))) : 0.16;
    const tint = typeof gl.color === "string" ? gl.color : "#bcd4d6";
    // The glass hue comes from the surface tint AND volumetric absorption
    // (attenuationColor over the panel thickness) — that Beer-Lambert depth is what
    // reads as real tinted glass rather than a flat coloured film.
    surfaceMaterial.color.set(tint);
    surfaceMaterial.attenuationColor.set(tint);
    surfaceMaterial.attenuationDistance = 0.9;
    surfaceMaterial.roughness = frost;
    surfaceMaterial.metalness = 0.0;
    surfaceMaterial.transmission = transmission;
    surfaceMaterial.thickness = 0.8;
    surfaceMaterial.ior = 1.5;
    // "Reflection" drives ALL specular reflectivity — env-map, clearcoat gloss AND
    // the direct-light specular highlight (specularIntensity, default 1). Without
    // the last one, reflection:0 still left a hard white glint from the key light,
    // which read as "reflection too strong" (Shuto 2026-07-14). At reflection:0 the
    // surface is pure matte translucent — tracing paper.
    surfaceMaterial.specularIntensity = Math.min(1, reflection);
    surfaceMaterial.clearcoat = Math.min(1, reflection) * 0.5;
    surfaceMaterial.clearcoatRoughness = 0.18;
    surfaceMaterial.envMapIntensity = reflection;
    surfaceMaterial.opacity = 1.0;
    surfaceMaterial.transparent = true;
  } else {
    surfaceMaterial.color.set(0xffffff);   // let the strain colormap read true
    surfaceMaterial.roughness = 0.68;
    surfaceMaterial.metalness = 0.02;
    surfaceMaterial.transmission = 0;
    surfaceMaterial.clearcoat = 0;
    surfaceMaterial.envMapIntensity = 0;
    surfaceMaterial.specularIntensity = 1;
    applyFaceOpacity();
  }
  surfaceMaterial.needsUpdate = true;
  washiBackLight.visible = on;
}

function syncFaceAppearanceUI() {
  const fa = world.faceAppearance;
  const flatToggle = document.getElementById("faceFlatToggle");
  const opacitySlider = document.getElementById("faceOpacitySlider");
  const opacityLabel = document.getElementById("faceOpacityLabel");
  const colorInput = document.getElementById("faceColorInput");
  if (flatToggle) {
    flatToggle.setAttribute("aria-pressed", String(Boolean(fa.flat)));
    flatToggle.textContent = fa.flat ? "on" : "off";
  }
  if (opacitySlider && document.activeElement !== opacitySlider) opacitySlider.value = String(fa.opacity);
  if (opacityLabel) opacityLabel.textContent = Number(fa.opacity).toFixed(2);
  if (colorInput && document.activeElement !== colorInput) colorInput.value = fa.color;
}

// Single entry point (UI↔API parity). patch = {opacity?, flat?, color?}. Opacity-only
// changes skip the surface rebuild; flat/colour changes rebuild the vertex colours.
function setFaceAppearance(patch = {}) {
  const fa = world.faceAppearance || (world.faceAppearance = { opacity: 1, flat: false, color: "#8a969e" });
  let needsSurface = false;
  if (patch.opacity !== undefined && Number.isFinite(Number(patch.opacity))) {
    fa.opacity = Math.min(1, Math.max(0, Number(patch.opacity)));
  }
  if (patch.flat !== undefined) { fa.flat = Boolean(patch.flat); needsSurface = true; }
  if (patch.color !== undefined && typeof patch.color === "string") { fa.color = patch.color; needsSurface = true; }
  applyFaceOpacity();
  if (needsSurface && world.state) updateSurface(world.state);
  syncFaceAppearanceUI();
  requestRender("face-appearance");
  publishAgentState();
  return { ...fa };
}

function syncGlassUI() {
  const gl = world.faceAppearance?.glass || {};
  const rows = [
    ["glassTransmissionSlider", "glassTransmissionLabel", gl.transmission ?? 0.9, 2],
    ["glassReflectionSlider", "glassReflectionLabel", gl.reflection ?? 0.1, 2],
    ["glassRoughnessSlider", "glassRoughnessLabel", gl.roughness ?? 0.55, 2],
  ];
  for (const [sliderId, labelId, val, digits] of rows) {
    const slider = document.getElementById(sliderId);
    const label = document.getElementById(labelId);
    if (slider && document.activeElement !== slider) slider.value = String(val);
    if (label) label.textContent = Number(val).toFixed(digits);
  }
  const colorInput = document.getElementById("glassColorInput");
  if (colorInput && document.activeElement !== colorInput) colorInput.value = gl.color ?? "#bcd4d6";
}

// Single entry point (UI↔API parity). patch = {transmission?, reflection?, roughness?}.
// Pure material tweak — no surface rebuild — so it's a cheap live adjustment.
function setGlassAppearance(patch = {}) {
  const fa = world.faceAppearance || (world.faceAppearance = {});
  const gl = fa.glass || (fa.glass = { transmission: 0.9, reflection: 0.1, roughness: 0.55, color: "#bcd4d6" });
  if (patch.transmission !== undefined && Number.isFinite(Number(patch.transmission))) {
    gl.transmission = Math.min(1, Math.max(0, Number(patch.transmission)));
  }
  if (patch.reflection !== undefined && Number.isFinite(Number(patch.reflection))) {
    gl.reflection = Math.min(1.5, Math.max(0, Number(patch.reflection)));
  }
  if (patch.roughness !== undefined && Number.isFinite(Number(patch.roughness))) {
    gl.roughness = Math.min(1, Math.max(0, Number(patch.roughness)));
  }
  if (patch.color !== undefined && typeof patch.color === "string") {
    gl.color = patch.color;
  }
  applyWashiMode();
  syncGlassUI();
  requestRender("glass-appearance");
  publishAgentState();
  return { ...gl };
}

// Node markers: flat material colour (per-instance colour doesn't render on this three
// build — see makeNodeBatch) + opacity, on the InstancedMesh's own material. Re-applied
// after each rebuildNodes() (fresh material) and on control change. vertexColors is
// forced off so material.color actually shows instead of the broken near-black instances.
function applyNodeAppearance() {
  const na = world.nodeAppearance || { opacity: 1, color: "#8a939a" };
  const batch = world.nodeBatch;
  if (!batch?.material) return;
  batch.material.vertexColors = false;
  batch.material.color.set(na.color || "#8a939a");
  const op = Number(na.opacity);
  const opacity = Number.isFinite(op) ? Math.min(1, Math.max(0, op)) : 1;
  batch.material.opacity = opacity;
  batch.material.transparent = opacity < 1;
  batch.material.needsUpdate = true;
}

function syncNodeAppearanceUI() {
  const na = world.nodeAppearance;
  const opacitySlider = document.getElementById("nodeOpacitySlider");
  const opacityLabel = document.getElementById("nodeOpacityLabel");
  const colorInput = document.getElementById("nodeColorInput");
  if (opacitySlider && document.activeElement !== opacitySlider) opacitySlider.value = String(na.opacity);
  if (opacityLabel) opacityLabel.textContent = Number(na.opacity).toFixed(2);
  if (colorInput && document.activeElement !== colorInput) colorInput.value = na.color;
}

function setNodeAppearance(patch = {}) {
  const na = world.nodeAppearance || (world.nodeAppearance = { opacity: 1, color: "#8a939a" });
  if (patch.opacity !== undefined && Number.isFinite(Number(patch.opacity))) {
    na.opacity = Math.min(1, Math.max(0, Number(patch.opacity)));
  }
  if (patch.color !== undefined && typeof patch.color === "string") na.color = patch.color;
  applyNodeAppearance();
  syncNodeAppearanceUI();
  requestRender("node-appearance");
  publishAgentState();
  return { ...na };
}

// Shuto要望 (2026-07-09): map a runtime node index -> its canonical vertex index.
// Robust for welded models (runtime != canonical); falls back to identity for the
// common unwelded case where runtime index == canonical_index.
function canonicalIndexForRuntimeNode(runtimeNode) {
  const selId = selectionIdForRuntimeNode(runtimeNode);
  if (selId != null) {
    const node = world.pattern?.nodeById?.get(selId);
    if (node && Number.isInteger(node.canonical_index)) return node.canonical_index;
  }
  const n = Number(runtimeNode);
  return Number.isInteger(n) ? n : null;
}

// The CP flip data plane must be derived from CURRENT POSITIONS. The cached
// energyDiagnostics theta can remain flat/stale on the OS-fold lane, which made
// a real one-crease branch flip invisible in both getCpLines() and the overlay.
// Assignment is the static design language (M=-, V=+); liveAssignment is the
// measured positions-derived sign after the deadband.
function computeLiveCreaseStates(deadbandDeg) {
  const db = Number.isFinite(Number(deadbandDeg)) ? Number(deadbandDeg) : (world.flipHighlight?.deadbandDeg ?? 15);
  const measured = recomputedLiveHingeRows(world.state);
  const out = [];
  for (const h of measured.rows) {
    if (h?.kind !== "crease") continue;
    const td = Number(h.thetaDeg);
    const rd = Number(h.restDeg);
    if (!Number.isFinite(td)) continue;
    const assignment = ["M", "V"].includes(String(h.assignment || "").toUpperCase())
      ? String(h.assignment).toUpperCase()
      : null;
    const scheduledSign = assignment === "M" ? -1
      : assignment === "V" ? 1
      : Number.isFinite(rd) && Math.abs(rd) > 1.0e-9 ? Math.sign(rd)
      : null;
    const liveAssignment = Math.abs(td) < db ? "flat" : td < 0 ? "M" : "V";
    const flipped = scheduledSign != null && liveAssignment !== "flat" && Math.sign(td) !== scheduledSign;
    const edge = Array.isArray(h.edge) ? h.edge : [];
    const cA = edge.length === 2 ? canonicalIndexForRuntimeNode(edge[0]) : null;
    const cB = edge.length === 2 ? canonicalIndexForRuntimeNode(edge[1]) : null;
    let patternEdgeId = null;
    if (cA != null && cB != null) {
      patternEdgeId = world.pattern?.edgeIdByCanonical?.get(edgeKey(cA, cB)) || null;
    }
    out.push({
      edge: edge.slice(),
      canonical: (cA != null && cB != null) ? [cA, cB] : null,
      patternEdgeId,
      flipped,
      liveAssignment,
      thetaDeg: td,
      restDeg: Number.isFinite(rd) ? rd : null,
      residualDeg: Number.isFinite(Number(h.residualDeg)) ? Number(h.residualDeg) : null,
      assignment,
      source: h.source ?? null,
      measurementSource: "positions-recomputed",
    });
  }
  return {
    available: measured.available,
    reason: measured.reason,
    source: measured.available ? "positions-recomputed" : null,
    deadbandDeg: db,
    rows: out,
  };
}

function computeFlippedCreases(deadbandDeg) {
  return computeLiveCreaseStates(deadbandDeg).rows.filter((row) => row.flipped);
}

// Shuto要望 (2026-07-09): live per-vertex foldability — recompute each internal vertex's
// M/V counts from LIVE crease dihedral signs (neg=M, pos=V) instead of the scheduled
// assignment (which is what world.vertexDiagnostics/maekawaDelta uses, so those are
// identical for a snapped vs a resting vertex and can't observe the live config). This
// closes an observability gap (CLAUDE.md: fill twin read-gaps as you hit them). NOTE it
// is NOT an independent snap-vertex detector: a vertex's live |M-V| deviates from 2 iff
// it touches a flipped crease, so for M/V-flip snaps it's derivative of computeFlipped-
// Creases(). Its real future use is branch-switch bistability where signs DON'T flip.
function computeVertexFoldabilityLive(deadbandDeg) {
  const db = Number.isFinite(Number(deadbandDeg)) ? Number(deadbandDeg) : (world.flipHighlight?.deadbandDeg ?? 15);
  const hinges = recomputedLiveHingeRows(world.state).rows;
  const diag = world.vertexDiagnostics || [];
  const liveM = new Map();
  const liveV = new Map();
  const flat = new Map();
  for (const h of (Array.isArray(hinges) ? hinges : [])) {
    if (h?.kind !== "crease") continue;
    const td = Number(h.thetaDeg);
    if (!Number.isFinite(td)) continue;
    for (const r of (Array.isArray(h.edge) ? h.edge : [])) {
      const c = canonicalIndexForRuntimeNode(r);
      if (c == null) continue;
      if (Math.abs(td) < db) flat.set(c, (flat.get(c) || 0) + 1);
      else if (td < 0) liveM.set(c, (liveM.get(c) || 0) + 1);
      else liveV.set(c, (liveV.get(c) || 0) + 1);
    }
  }
  const rows = [];
  for (const v of diag) {
    if (!v.internal) continue;
    const c = v.canonicalIndex;
    const m = liveM.get(c) || 0;
    const vv = liveV.get(c) || 0;
    const delta = Math.abs(m - vv);
    rows.push({
      id: v.id,
      canonicalIndex: c,
      liveMountain: m,
      liveValley: vv,
      liveMaekawaAbs: delta,
      liveMaekawaSatisfied: delta === 2,
      scheduledMountain: v.mountainCount ?? null,
      scheduledValley: v.valleyCount ?? null,
      kawasakiDeltaDeg: v.kawasakiDeltaDeg ?? null,
      flatCreaseCount: flat.get(c) || 0,
    });
  }
  return rows;
}

function syncFlipHighlightUI() {
  const fh = world.flipHighlight;
  const toggle = document.getElementById("flipHighlightToggle");
  const dbSlider = document.getElementById("flipDeadbandSlider");
  const dbLabel = document.getElementById("flipDeadbandLabel");
  if (toggle) {
    toggle.setAttribute("aria-pressed", String(Boolean(fh.visible)));
    toggle.textContent = fh.visible ? "on" : "off";
  }
  if (dbSlider && document.activeElement !== dbSlider) dbSlider.value = String(fh.deadbandDeg);
  if (dbLabel) dbLabel.textContent = `${Number(fh.deadbandDeg).toFixed(0)}°`;
}

// Single entry point (UI↔API parity). patch = {visible?, deadbandDeg?}. Pure CP overlay —
// no geometry/material touch, just a crease-pattern redraw.
function setFlipHighlight(patch = {}) {
  const fh = world.flipHighlight || (world.flipHighlight = { visible: false, deadbandDeg: 15 });
  if (patch.visible !== undefined) fh.visible = Boolean(patch.visible);
  if (patch.deadbandDeg !== undefined && Number.isFinite(Number(patch.deadbandDeg))) {
    fh.deadbandDeg = Math.min(90, Math.max(0, Number(patch.deadbandDeg)));
  }
  syncFlipHighlightUI();
  drawCreasePattern();
  publishAgentState();
  return { ...fh };
}

function setFlipDeadband(deadbandDeg) {
  if (typeof deadbandDeg !== "number" || !Number.isFinite(deadbandDeg)) {
    throw new Error("flip deadband must be a finite number");
  }
  const slider = document.getElementById("flipDeadbandSlider");
  const min = Number(slider?.min ?? 0);
  const max = Number(slider?.max ?? 45);
  if (deadbandDeg < min || deadbandDeg > max) {
    throw new Error(`flip deadband must be within ${min}..${max} degrees`);
  }
  const previous = Number(world.flipHighlight?.deadbandDeg);
  if (deadbandDeg === previous) return { deadbandDeg: previous, changed: false };
  const current = setFlipHighlight({ deadbandDeg }).deadbandDeg;
  return { deadbandDeg: current, changed: true };
}

// CP overlay: draw each flipped crease as a lemon line + endpoint dots. The design
// assignment remains visible underneath as red-solid/blue-dashed; the lemon inner
// stroke uses the LIVE assignment's same solid-M/dashed-V language. Called near the
// end of drawCreasePatternBody so it sits above the base M/V creases and node dots.
function drawFlippedCreases(ctx) {
  if (!world.flipHighlight?.visible) return;
  const flips = computeFlippedCreases();
  if (!flips.length) return;
  const LEMON = "#f2ec3a";
  for (const f of flips) {
    const edge = f.patternEdgeId ? world.pattern?.edgeById?.get(f.patternEdgeId) : null;
    if (!edge) continue;
    const a = world.pattern.nodeById.get(edge.vertices[0]);
    const b = world.pattern.nodeById.get(edge.vertices[1]);
    if (!a || !b) continue;
    const [x0, y0] = cpPoint(a);
    const [x1, y1] = cpPoint(b);
    ctx.save();
    ctx.lineCap = "round";
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.strokeStyle = LEMON;
    ctx.lineWidth = 12;
    ctx.globalAlpha = 0.26;
    ctx.stroke();
    ctx.setLineDash(f.liveAssignment === "V" ? [10, 7] : []);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineWidth = 4.5;
    ctx.globalAlpha = 1;
    ctx.stroke();
    for (const [x, y] of [[x0, y0], [x1, y1]]) {
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, Math.PI * 2);
      ctx.fillStyle = LEMON;
      ctx.globalAlpha = 0.92;
      ctx.fill();
    }
    ctx.restore();
  }
}

// ── Differential (Δ dihedral) analyzer ──────────────────────────────────────────────────
// Ground-truth per-crease dihedral, recomputed FROM POSITIONS (solver.js hingeDiagnostics via
// liveHingeRowsForPositions), NOT from the cached energyDiagnostics.hinges — because on OS-fold
// imported models that cache goes stale (thetaDeg≈0 at the instant you press Mark even though
// the sheet is folded; note #11). Marking a stale reference made Δ swamp the real snap with the
// whole fold. Both mark and read go through here, so they're always from the same positions
// source and Δ isolates only what actually moved. Falls back to the cache if positions/model
// are unavailable (non-imported models still populate energyDiagnostics.hinges live).
function recomputedLiveHingeRows(state) {
  try {
    const positions = world.positions || state?.positions;
    const src = state || world.state;
    // The source model (with .hinges indexed to `positions`) is NOT in the published state's
    // playgroundModel — it lives on world.flatFoldDoc/osLiveFoldPayload (same source
    // applyOsOracleFrame uses). Passing it explicitly is what makes the positions recompute
    // actually run; without it liveHingeRowsForPositions returned null and we silently fell
    // back to the STALE energyDiagnostics.hinges (bug: reference captured flat θ). (2026-07-09)
    const sourceModel = world.flatFoldDoc?.model
      || world.osLiveFoldPayload?.model
      || src?.playgroundModel?.model
      || null;
    if (positions && positions.length && sourceModel && Array.isArray(sourceModel.hinges)) {
      const rows = liveHingeRowsForPositions(src, positions, sourceModel);
      if (Array.isArray(rows) && rows.length) return { available: true, reason: null, rows };
    }
    return { available: false, reason: "positions-derived hinge model unavailable", rows: [] };
  } catch (error) {
    return { available: false, reason: `positions-derived hinge evaluation failed: ${error?.message || String(error)}`, rows: [] };
  }
}

function liveHingeRows(state) {
  const recomputed = recomputedLiveHingeRows(state);
  if (recomputed.available) return recomputed.rows;
  return state?.energyDiagnostics?.hinges || state?.hinges || [];
}

// Per-crease dihedral (thetaDeg) keyed by CANONICAL edge key, so a captured reference stays
// comparable across fold/relax/snap (and welded remaps).
function hingeThetaByCanonicalEdge(state) {
  const map = new Map();
  const hinges = liveHingeRows(state);
  if (!Array.isArray(hinges)) return map;
  for (const h of hinges) {
    if (h?.kind !== "crease") continue;
    const td = Number(h.thetaDeg);
    if (!Number.isFinite(td)) continue;
    const e = Array.isArray(h.edge) ? h.edge : null;
    if (!e || e.length !== 2) continue;
    const cA = canonicalIndexForRuntimeNode(e[0]);
    const cB = canonicalIndexForRuntimeNode(e[1]);
    if (cA == null || cB == null) continue;
    map.set(edgeKey(cA, cB), td);
  }
  return map;
}

function diffDeltaByEdge() {
  const d = world.diff;
  if (!d?.active || !d.referenceByEdge) return null;
  const cur = hingeThetaByCanonicalEdge(world.state);
  const out = new Map();
  for (const [key, refTheta] of d.referenceByEdge) {
    const c = cur.get(key);
    if (c == null) continue;
    out.set(key, c - refTheta);
  }
  return out;
}

function diffClipDeg() {
  const v = Number(world.diff?.clipDeg);
  return Number.isFinite(v) && v > 0 ? v : 60;
}

function fitDiffClip() {
  const deltas = diffDeltaByEdge();
  if (!deltas || !deltas.size) return;
  const mags = Array.from(deltas.values()).map((x) => Math.abs(x)).sort((a, b) => a - b);
  const p98 = mags[Math.min(mags.length - 1, Math.floor(mags.length * 0.98))];
  world.diff.clipDeg = Math.max(5, Math.round(p98) || 5);
}

// Shuto決定 (2026-07-09, "一旦変化の絶対値で"): |Δθ| MAGNITUDE colormap — unchanged creases
// fade to grey, larger change ramps orange→red. Single scale; the smoothed-vs-deepened
// DIRECTION is intentionally dropped for now (signed Δθ conflates M/V so it can't label
// direction honestly; the correct 2-category version would use Δ|θ| = |θ_cur|−|θ_ref|, deferred).
function colorByDiff(deltaDeg, clipDeg = diffClipDeg()) {
  const clip = Math.max(clipDeg, 1e-6);
  const m = Math.min(1, Math.abs(Number(deltaDeg) || 0) / clip);
  const hue = 0.08 * (1 - m); // orange → red as |Δθ| grows
  return new THREE.Color().setHSL(hue, m, 0.55 - 0.12 * m);
}

function computeDiffDistribution() {
  const deltas = diffDeltaByEdge();
  if (!deltas) return null;
  const rows = [];
  let maxAbs = 0;
  let sum = 0;
  let changed = 0;
  for (const [key, delta] of deltas) {
    rows.push({ edgeKey: key, deltaDeg: delta });
    const a = Math.abs(delta);
    if (a > maxAbs) maxAbs = a;
    sum += a;
    if (a > 5) changed += 1;
  }
  return {
    active: true,
    refLabel: world.diff.refLabel,
    clipDeg: diffClipDeg(),
    count: rows.length,
    changed,
    maxAbsDeg: maxAbs,
    meanAbsDeg: rows.length ? sum / rows.length : 0,
    rows,
  };
}

function syncDiffUI() {
  const d = world.diff || {};
  const clearBtn = document.getElementById("diffClearBtn");
  const markBtn = document.getElementById("diffMarkBtn");
  const readout = document.getElementById("diffReadout");
  const legend = document.getElementById("diffLegend");
  const clipSlider = document.getElementById("diffClipSlider");
  const clipLabel = document.getElementById("diffClipLabel");
  const autoToggle = document.getElementById("diffAutoClipToggle");
  if (markBtn) markBtn.textContent = d.active ? "Re-mark reference" : "Mark reference";
  if (clearBtn) clearBtn.disabled = !d.active;
  if (legend) legend.hidden = !d.active;
  if (readout) {
    if (!d.active) readout.textContent = "no reference — Mark to start";
    else {
      const dist = computeDiffDistribution();
      readout.textContent = dist
        ? `ref: ${d.refLabel} · Δmax ${dist.maxAbsDeg.toFixed(0)}° · changed ${dist.changed}/${dist.count}`
        : `ref: ${d.refLabel}`;
    }
  }
  if (clipSlider && document.activeElement !== clipSlider) clipSlider.value = String(diffClipDeg());
  if (clipLabel) clipLabel.textContent = `${diffClipDeg()}°`;
  if (autoToggle) {
    autoToggle.setAttribute("aria-pressed", String(Boolean(d.autoClip)));
    autoToggle.textContent = d.autoClip ? "auto" : "manual";
  }
}

function markDiffReference() {
  if (!world.state) return { creases: 0 };
  world.diff = world.diff || { active: false, referenceByEdge: null, refLabel: "", clipDeg: 60, autoClip: true };
  world.diff.referenceByEdge = hingeThetaByCanonicalEdge(world.state);
  world.diff.active = true;
  const foldPct = Math.round((Number(inputs?.fold?.value) || 0) * 100);
  world.diff.refLabel = `fold ${foldPct}%`;
  if (world.diff.autoClip) fitDiffClip();
  syncDiffUI();
  applyElementStyles();
  drawCreasePattern();
  publishAgentState();
  return { creases: world.diff.referenceByEdge.size, refLabel: world.diff.refLabel };
}

function clearDiffReference() {
  world.diff = world.diff || {};
  world.diff.referenceByEdge = null;
  world.diff.active = false;
  syncDiffUI();
  applyElementStyles();
  drawCreasePattern();
  publishAgentState();
  return { active: false };
}

function setDiffClip(patch = {}) {
  world.diff = world.diff || {};
  if (patch.autoClip !== undefined) world.diff.autoClip = Boolean(patch.autoClip);
  if (patch.clipDeg !== undefined && Number.isFinite(Number(patch.clipDeg))) {
    world.diff.clipDeg = Math.max(1, Math.min(180, Number(patch.clipDeg)));
    world.diff.autoClip = false; // manual edit wins
  }
  if (world.diff.autoClip) fitDiffClip();
  syncDiffUI();
  applyElementStyles();
  drawCreasePattern();
  return { clipDeg: diffClipDeg(), autoClip: Boolean(world.diff.autoClip) };
}

function rebuildNodes(state) {
  clearGroup(nodeGroup);
  world.nodeBatch = null;
  world.nodes = [];
  const anchors = anchorByNode(state.anchors);
  const batch = makeNodeBatch(state);
  if (!batch) return;
  for (const [instance, node] of state.internalNodes.entries()) {
    const anchor = anchors.get(node);
    const anchored = Boolean(anchor);
    batch.userData.nodeIds[instance] = node;
    batch.userData.elementIds[instance] = selectionIdForRuntimeNode(node);
    batch.userData.anchored[instance] = anchored;
  }
  // Populate instanceMatrix/instanceColor via updateNodes() before the mesh
  // is added to the scene (harmless reordering; avoids ever rendering one
  // frame of default/zero instance data). NOTE: this does NOT fix the
  // instanceColor rendering issue documented on makeNodeBatch() below —
  // investigated and left as a known limitation, see that comment.
  world.nodeBatch = batch;
  world.nodes = [batch];
  updateNodes(state);
  applyNodeAppearance();
  nodeGroup.add(batch);
}

// Keep enough space for node markers and fat crease lines. The old fixed `3.1 / span`
// fit ignored camera aspect and perspective depth: a raw AABB could be centred at the
// origin yet project beyond the narrow viewport as the sheet folded toward the camera.
const AUTO_FIT_MIN_FILL_PERCENT = 50;
const AUTO_FIT_MAX_FILL_PERCENT = 150;

function normalizeAutoFitFillPercent(value) {
  const numeric = Number(value);
  const fallback = Number.isFinite(Number(world.autoFitFillPercent)) ? Number(world.autoFitFillPercent) : 84;
  return Math.round(Math.min(AUTO_FIT_MAX_FILL_PERCENT, Math.max(AUTO_FIT_MIN_FILL_PERCENT, Number.isFinite(numeric) ? numeric : fallback)));
}

function syncAutoFitControls() {
  const toggle = document.getElementById("autoFitToggle");
  const slider = document.getElementById("autoFitSizeSlider");
  const input = document.getElementById("autoFitSizeInput");
  const enabled = Boolean(world.autoFit);
  const percent = normalizeAutoFitFillPercent(world.autoFitFillPercent);
  if (toggle) toggle.checked = enabled;
  if (slider) {
    slider.value = String(percent);
    syncRangeProgress(slider);
    slider.disabled = !enabled;
  }
  if (input) {
    input.value = String(percent);
    input.disabled = !enabled;
  }
}

function setAutoFitView(options = {}, { render = true, publish = true } = {}) {
  const previousEnabled = Boolean(world.autoFit);
  const previousPercent = normalizeAutoFitFillPercent(world.autoFitFillPercent);
  if (options.autoFit !== undefined) world.autoFit = Boolean(options.autoFit);
  if (options.autoFitFillPercent !== undefined) {
    world.autoFitFillPercent = normalizeAutoFitFillPercent(options.autoFitFillPercent);
  } else {
    world.autoFitFillPercent = previousPercent;
  }
  const enabledChanged = previousEnabled !== Boolean(world.autoFit);
  const fillChanged = previousPercent !== world.autoFitFillPercent;
  if (world.autoFit && (enabledChanged || fillChanged)) world.hasFitted = false;
  syncAutoFitControls();
  if ((enabledChanged || fillChanged) && world.positions?.length) updateBounds(world.positions);
  if (render) requestRender("auto-fit-settings");
  if (publish) publishAgentState();
  return {
    autoFit: Boolean(world.autoFit),
    autoFitFillPercent: world.autoFitFillPercent,
  };
}

function recenterAutoFitCamera() {
  if (controls.target.lengthSq() <= 1.0e-18) return;
  // Move camera + target together, preserving orbit direction and distance exactly.
  // The presentation transform below maps the live model centre to render-world origin.
  camera.position.sub(controls.target);
  controls.target.set(0, 0, 0);
  camera.lookAt(controls.target);
  controls.update();
}

function autoFitScaleForRadius(radius) {
  const distance = Math.max(camera.position.distanceTo(controls.target), camera.near * 2, 1.0e-6);
  const verticalHalfFov = THREE.MathUtils.degToRad(camera.fov * 0.5);
  const horizontalHalfFov = Math.atan(Math.tan(verticalHalfFov) * Math.max(camera.aspect, 1.0e-6));
  const limitingHalfFov = Math.max(1.0e-4, Math.min(verticalHalfFov, horizontalHalfFov));
  // A sphere centred on the view axis subtends asin(r / distance). Bounding every
  // vertex with that sphere guarantees the folded model fits for any camera azimuth,
  // unlike fitting one raw-coordinate axis to a fixed world-space box.
  const fillFraction = normalizeAutoFitFillPercent(world.autoFitFillPercent) / 100;
  const availableWorldRadius = distance * Math.sin(limitingHalfFov) * fillFraction;
  return availableWorldRadius / Math.max(radius, 1.0e-6);
}

function updateBounds(positions) {
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  for (let i = 0; i < positions.length; i += 3) {
    min.x = Math.min(min.x, positions[i]);
    min.y = Math.min(min.y, positions[i + 1]);
    min.z = Math.min(min.z, positions[i + 2]);
    max.x = Math.max(max.x, positions[i]);
    max.y = Math.max(max.y, positions[i + 1]);
    max.z = Math.max(max.z, positions[i + 2]);
  }
  world.center.copy(min).add(max).multiplyScalar(0.5);
  // Floor only guards against a degenerate (zero-span) model. It must be a
  // tiny epsilon, NOT 1: a `1` floor silently clamps sub-unit models (e.g.
  // ZF compliant in metres, span ~0.09 m) so world.scale becomes enormous
  // and the fixed-radius node spheres swamp the model / break scroll-zoom.
  const sizeX = max.x - min.x;
  const sizeY = max.y - min.y;
  const sizeZ = max.z - min.z;
  const span = Math.max(sizeX, sizeY, sizeZ, 1.0e-6);
  const radius = Math.max(0.5 * Math.hypot(sizeX, sizeY, sizeZ), 1.0e-6);
  world.span = span;
  // (BraveGuericke) Auto-fit toggle. ON (or the first frame of a new model): refit the
  // model's bounding sphere to the live camera frustum and remember that transform.
  // OFF: reuse the locked fit so the model keeps a constant on-screen scale and visibly
  // shrinks as it folds.
  const doFit = world.autoFit || !world.hasFitted;
  if (doFit) {
    recenterAutoFitCamera();
    world.scale = autoFitScaleForRadius(radius);
    world.fitScale = world.scale;
    world.fitCenter.copy(world.center);
    world.hasFitted = true;
  } else {
    world.scale = world.fitScale;
  }
  const fitCenter = doFit ? world.center : world.fitCenter;
  root.position.copy(fitCenter).multiplyScalar(-world.scale);
  root.scale.setScalar(world.scale);
}

function colorByHeight(z, zMin, zMax) {
  const u = Math.max(0, Math.min(1, (z - zMin) / Math.max(zMax - zMin, 1e-9)));
  const stops = [
    [0.00, new THREE.Color(0x472777)],
    [0.35, new THREE.Color(0x2b7bba)],
    [0.68, new THREE.Color(0x21a784)],
    [1.00, new THREE.Color(0xf4d34a)],
  ];
  for (let i = 0; i < stops.length - 1; i += 1) {
    const [leftT, left] = stops[i];
    const [rightT, right] = stops[i + 1];
    if (u <= rightT) return left.clone().lerp(right, (u - leftT) / Math.max(rightT - leftT, 1e-9));
  }
  return stops.at(-1)[1].clone();
}

const FLAT_Z_SPREAD_EPS = 1.0e-5;
const flatLight = new THREE.Vector3(0.35, -0.45, 0.82).normalize();

function colorByFlatFace(face, positions) {
  const a = new THREE.Vector3(positions[3 * face[0]], positions[3 * face[0] + 1], positions[3 * face[0] + 2]);
  const b = new THREE.Vector3(positions[3 * face[1]], positions[3 * face[1] + 1], positions[3 * face[1] + 2]);
  const c = new THREE.Vector3(positions[3 * face[2]], positions[3 * face[2] + 1], positions[3 * face[2] + 2]);
  const normal = b.sub(a).cross(c.sub(a)).normalize();
  const lambert = 0.72 + 0.28 * Math.abs(normal.dot(flatLight));
  return new THREE.Color(0x8aa0a6).multiplyScalar(lambert);
}

// ⑰ unified colormap (Shuto確定仕様, id 4086): OS's dynamicSolver.js L213-216 —
// hue = (1 - clamp(v,0,clip)/clip) * 0.7, HSL(hue, 1, 0.5). v=0 -> hue 0.7 (blue),
// v=clip -> hue 0 (red). Used by axial, residual, and (for consistency) energy.
function colorByOS(value, clip) {
  const safeClip = Math.max(clip, 1e-9);
  const v = Math.max(0, Math.min(safeClip, Number(value) || 0));
  const hue = (1 - v / safeClip) * 0.7;
  return new THREE.Color().setHSL(hue, 1, 0.5);
}

function energyScaleMax(state = world.state) {
  return Math.max(world.energyElementMax, state?.energyDiagnostics?.maxElement || 0, 1.0e-12);
}

function energyU(value, maxValue = energyScaleMax()) {
  const clean = Math.max(0, Number(value) || 0);
  return Math.max(0, Math.min(1, Math.log1p(clean) / Math.log1p(Math.max(maxValue, 1.0e-12))));
}

function colorByEnergy(value, maxValue = energyScaleMax()) {
  // energyU already compresses to [0,1] via log scale; feed that straight into
  // the unified OS colormap (clip=1) so the (hidden, research-only) energy view
  // reads with the same hue language as axial/residual.
  return colorByOS(energyU(value, maxValue), 1);
}

function formatEnergyTick(value) {
  const clean = Number(value) || 0;
  if (clean <= 0) return "0";
  if (clean >= 1000 || clean < 0.01) return clean.toExponential(1);
  return clean.toPrecision(2);
}

function lineEnergyValue(line, state = world.state) {
  if (!state?.energyDiagnostics) return 0;
  const data = line.userData?.energyKind ? line.userData : line;
  if (data.energyKind === "bar") {
    return state.energyDiagnostics.bars?.[data.energyIndex]?.value || 0;
  }
  if (data.energyKind === "hinge") {
    return state.energyDiagnostics.hinges?.[data.energyIndex]?.value || 0;
  }
  return 0;
}

// Shuto要望 (2026-07-07, msg 4262): per-edge (bar) strain %, for the new "bar
// strain (%)" strain view — distinct from lineEnergyValue()'s `.value` field,
// which is an energy-like quantity (small, ~1e-3 in a 5-7%-strain model), NOT a
// strain fraction. The per-node axial view's maxBarStrainPct/nodeAxialStrain are
// MAX-aggregated over each node's incident bars specifically because that
// averaging/aggregation is what hides local seam frustration — a single
// stretched bar's own contribution disappears into its two endpoints' node
// maxes if OTHER incident bars at those nodes are more stretched. Derived
// directly from each bar's own length vs restLength (confirmed empirically:
// 100*|length-restLength|/restLength over all bars' max exactly equals
// getState().maxBarStrainPct).
function lineBarStrainPct(line, state = world.state) {
  const data = line.userData?.energyKind ? line.userData : line;
  if (data.energyKind !== "bar") return 0;
  const bar = state?.energyDiagnostics?.bars?.[data.energyIndex];
  if (!bar || !(bar.restLength > 1e-12)) return 0;
  return (100 * Math.abs(Number(bar.length) - Number(bar.restLength))) / Number(bar.restLength);
}

function cpEnergyValueForEdge(edge, state = world.state) {
  if (!edge?.canonical || !state?.energyDiagnostics) return 0;
  const key = edgeKey(edge.canonical[0], edge.canonical[1]);
  const rows = [...(state.energyDiagnostics.bars || []), ...(state.energyDiagnostics.hinges || [])];
  return rows
    .filter((row) => edgeKey(row.edge[0], row.edge[1]) === key)
    .reduce((acc, row) => Math.max(acc, row.value || 0), 0);
}

function cssColor(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function cpColor(edge) {
  if (edge.role === "seam") return "#e67e22";
  if (edge.role === "facet") return document.documentElement.dataset.theme === "light" ? "#8a969e" : "#69747c";
  // Shuto要望 (2026-07-09): a boundary/weld edge that has been given a real M/V assignment
  // (via propose seam M/V or the bulk Set M/V) must SHOW that M/V on the CP — otherwise the
  // seam assignment is invisible and you can't read it at a glance. Assignment wins over the
  // boundary colour; a plain, un-assigned border edge (assignment "B"/undefined) stays grey.
  if (edge.assignment === "M") return cssColor("--mountain");
  if (edge.assignment === "V") return cssColor("--valley");
  // Shuto認識 (2026-07-09): a neutral edge (assignment "B") reads the same as a boundary
  // edge — white/neutral, no fold. So a crease bulk-set to Neutral renders like a border.
  if (edge.assignment === "B" || edge.role === "boundary") {
    return document.documentElement.dataset.theme === "light" ? "#172026" : "#d5dde1";
  }
  return cssColor("--muted");
}

function setCanvasSize(canvasElement) {
  const rect = canvasElement.getBoundingClientRect();
  const dpr = cappedPixelRatio();
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));
  if (canvasElement.width !== width || canvasElement.height !== height) {
    canvasElement.width = width;
    canvasElement.height = height;
  }
  return { width, height, dpr };
}

function cpPoint(node) {
  const view = world.cpView;
  const x0 = (node.dev[0] - view.minX) * view.scale + view.offsetX;
  const y0 = view.height - ((node.dev[1] - view.minY) * view.scale + view.offsetY);
  const zoom = world.cpZoom;
  const tx = world.cpTx;
  const ty = world.cpTy;
  if (zoom === 1 && tx === 0 && ty === 0) return [x0, y0];
  return [x0 * zoom + tx, y0 * zoom + ty];
}

// Inverse of cpPoint() — canvas-px (dpr-scaled) -> dev-space. Used by box-select
// (msg 4250, Shuto設計) to turn a drawn rubber-band rectangle into the dev-space
// rect that selectEdgesInDevRect() tests edge midpoints against.
function cpCanvasToDev(cx, cy) {
  const view = world.cpView;
  if (!view) return null;
  const zoom = world.cpZoom;
  const tx = world.cpTx;
  const ty = world.cpTy;
  const x0 = zoom === 1 && tx === 0 && ty === 0 ? cx : (cx - tx) / zoom;
  const y0 = zoom === 1 && tx === 0 && ty === 0 ? cy : (cy - ty) / zoom;
  const devX = (x0 - view.offsetX) / view.scale + view.minX;
  const devY = (view.height - y0 - view.offsetY) / view.scale + view.minY;
  return [devX, devY];
}

function cpFacePoints(face) {
  return (face.vertices || [])
    .map((id) => world.pattern.nodeById.get(id))
    .filter(Boolean)
    .map((node) => cpPoint(node));
}

function centroid(points) {
  if (!points.length) return [0, 0];
  return [
    points.reduce((acc, point) => acc + point[0], 0) / points.length,
    points.reduce((acc, point) => acc + point[1], 0) / points.length,
  ];
}

function triangleIncenter(points) {
  if (points.length !== 3) return centroid(points);
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const weights = [distance(points[1], points[2]), distance(points[0], points[2]), distance(points[0], points[1])];
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (!(total > 1.0e-9)) return centroid(points);
  return [0, 1].map((axis) => points.reduce((sum, point, index) => sum + weights[index] * point[axis], 0) / total);
}

// CP 2D point for any canonical/pattern selection id (node/edge/face), or null.
// Shared by highlight-group centroid computation.
function cpPointForSelectionId(id) {
  const node = world.pattern?.nodeById.get(id);
  if (node) return cpPoint(node);
  const edge = world.pattern?.edgeById.get(id);
  if (edge) {
    const a = world.pattern.nodeById.get(edge.vertices[0]);
    const b = world.pattern.nodeById.get(edge.vertices[1]);
    if (a && b) return [(cpPoint(a)[0] + cpPoint(b)[0]) / 2, (cpPoint(a)[1] + cpPoint(b)[1]) / 2];
  }
  const face = world.pattern?.faceById.get(id);
  if (face) return centroid(cpFacePoints(face));
  return null;
}

function weldRecordEdges(record) {
  return [record?.edge_a, record?.edge_b]
    .map((id) => world.pattern?.edgeById.get(String(id)))
    .filter(Boolean);
}

function otherEdgeVertex(edge, vertexId) {
  return (edge?.vertices || []).find((id) => id !== vertexId) || null;
}

function weldWedgePoints(record) {
  const origin = world.pattern?.nodeById.get(String(record?.vertex || ""));
  const edges = weldRecordEdges(record);
  if (!origin || edges.length < 2) return [];
  const endpointIds = Array.isArray(record.opposite_endpoints) && record.opposite_endpoints.length >= 2
    ? record.opposite_endpoints
    : edges.map((edge) => otherEdgeVertex(edge, origin.id));
  const endpoints = endpointIds
    .map((id) => world.pattern.nodeById.get(String(id)))
    .filter(Boolean);
  if (endpoints.length < 2) return [];
  return [origin, endpoints[0], endpoints[1]].map((node) => cpPoint(node));
}

function weldRecordForEdge(edgeId) {
  return (world.pattern?.weldRecords || []).find((record) => record.edge_a === edgeId || record.edge_b === edgeId) || null;
}

function betaLabelForPattern() {
  const description = world.pattern?.description || "";
  const match = description.match(/beta=([0-9.]+)\s*deg/i);
  return match ? `β=${match[1]}°` : "β=15°";
}

function weldFabricationNote(record) {
  if (record?.fabrication_note) return String(record.fabrication_note);
  if (record?.type === "wedge_join") return `${betaLabelForPattern()}: 境界まで楔ダーツを切除し橙縁同士を接着→円錐欠損`;
  return record?.fabrication_instruction || "orange edges are weld pairs";
}

function declaredWeldHighlightColor(id) {
  const declaration = world.foldWeldDeclaration;
  if (!declaration) return null;
  const cleanId = String(id);
  const allIds = new Set([...(declaration.edgeIds || []), ...(declaration.selectionIds || [])].map(String));
  if (!allIds.has(cleanId)) return null;
  const preview = world.foldWeldGapPreview;
  // §2 truth ladder: a declared weld is PENDING until the weld actually runs, so it
  // must not be celebrated in gold/green (gold = confirmed physics only). Ready-to-
  // weld = bright seam (silver), still-computing = txt-2 (dim), invalid = danger.
  if (preview?.ok && preview.weldable) return "#c8d8e8";
  if (declaration.valid === false || preview?.ok === false) return "#c47a6a";
  return "#9aacbe";
}

// Shuto直接要望 (msg 4275): seam is "just a crease" — a boundary edge that is
// (a) part of a declared weld pair (pre-weld, CP-stage M/V authoring) or
// (b) an actual welded seam edge (post-weld, still often carries role==="boundary"
// since JadeFranklin's weldedPayloadFromClosedModel derives role from assignment,
// not from seam membership) must open the SAME edge-edit/crease-drive UI a normal
// role==="crease" edge does — no separate panel. role==="seam" is accepted too in
// case the worker starts emitting that role directly. Single predicate used by every
// gate site (isDriveEdgeId/editableSelectedEdge/listDriveEdges/driveEdge) so the four
// don't drift out of sync the way plain role==="crease" checks did before this.
function weldDeclaredEdgeIdSet() {
  const ids = new Set();
  const declaration = world.foldWeldDeclaration;
  if (declaration) {
    for (const id of declaration.edgeIds || []) ids.add(String(id));
    for (const id of declaration.selectionIds || []) ids.add(String(id));
  }
  for (const pair of world.foldWeldExplicitPairs || []) {
    for (const id of explicitWeldPairEdges(pair)) ids.add(String(id));
  }
  return ids;
}

function weldedSeamEdgeIdSet() {
  const ids = new Set();
  for (const record of world.pattern?.weldRecords || []) {
    for (const pair of record.seam_edges || []) {
      for (const id of pair || []) ids.add(String(id));
    }
  }
  return ids;
}

function isSeamCreaseEditable(role, rawId, selectionId, isSimulationHinge) {
  if (role === "crease") return isSimulationHinge !== false;
  if (role === "seam") return true;
  if (role === "boundary") {
    if (weldedSeamEdgeIdSet().has(String(rawId))) return true; // real welded seam (kept role "boundary")
    const declared = weldDeclaredEdgeIdSet();
    return declared.has(String(rawId)) || declared.has(String(selectionId));
  }
  return false;
}

function isDriveEdgeId(id) {
  const edge = selectionEdge(String(id));
  if (!edge) return false;
  const role = edge.role || edgeRole(edge.assignment || "U");
  return isSeamCreaseEditable(role, edge.id, edge.selectionId || edge.id, edge.is_simulation_hinge);
}

function activeDriveEdgeId() {
  const select = document.getElementById("driveEdgeSelect");
  const selected = String(select?.value || "");
  if (selected && isDriveEdgeId(selected)) return selected;
  const edge = editableSelectedEdge();
  return edge?.id && isDriveEdgeId(edge.id) ? edge.id : null;
}

function driveHighlightColor(id) {
  const cleanId = String(id);
  if (!isDriveEdgeId(cleanId)) return null;
  // Active edge = accent (§2: "the one active point" is gold's legitimate use);
  // hover is transient/pending → silver seam, never gold.
  if (activeDriveEdgeId() === cleanId) return "#d8c690";
  if (world.hoverId === cleanId) return "#c8d8e8";
  return null;
}

function highlightColor(id) {
  return world.highlights.get(id)
    || declaredWeldHighlightColor(id)
    || driveHighlightColor(id)
    || (world.selectedIds.has(id) || id === world.selectedId ? "#FF5F1F" : (id === world.hoverId ? "#FF44CC" : null));
}

function buildFlatFoldDoc() {
  if (world.modelSource === "sheet") {
    const params = readParams();
    return makeMiuraSheet({
      rows: params.rows,
      cols: params.cols,
      a: 1.0,
      b: 1.2,
      angleDeg: params.angleDeg,
      restAngleDeg: 180,
      foldDepth: 0,
      discretization: params.discretization,
    });
  }
  return world.flatFoldDoc || world.state?.playgroundModel || null;
}

function computeLayerView() {
  try {
    const layout = computeFlatFoldLayout(buildFlatFoldDoc());
    const ok = layout.cycleError <= 1.0e-3 && layout.unplacedFaces.length === 0;
    return { ok, layout, error: null };
  } catch (error) {
    return { ok: false, layout: null, error };
  }
}

function layerColor(index, maxIndex, alpha = 0.52) {
  const span = Math.max(1, Number(maxIndex) || 1);
  const t = Math.max(0, Math.min(1, Number(index || 0) / span));
  const hue = 208 - 198 * t;
  return `hsla(${hue.toFixed(1)}, 82%, 58%, ${alpha})`;
}

function layerPoint(point, view) {
  return [
    (view.x || 0) + (point[0] - view.minX) * view.scale + view.offsetX,
    (view.y || 0) + view.height - ((point[1] - view.minY) * view.scale + view.offsetY),
  ];
}

function fitLegendText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = String(text);
  while (out.length > 4 && ctx.measureText(`${out}...`).width > maxWidth) out = out.slice(0, -1);
  return `${out}...`;
}

function drawFlatFoldLayerView(ctx, layout, width, height) {
  const bbox = layout.footprintBbox;
  const dpr = cappedPixelRatio();
  const margin = 14 * dpr;
  const insetWidth = Math.max(210 * dpr, Math.min(width * 0.46, 320 * dpr));
  const insetHeight = Math.max(150 * dpr, Math.min(height * 0.38, 230 * dpr));
  const insetX = Math.max(margin, width - insetWidth - margin);
  const insetY = Math.max(margin, height - insetHeight - margin);
  world.cpLayerInset = { x: insetX, y: insetY, width: insetWidth, height: insetHeight };

  ctx.save();
  // Phase2 Step5 (B): consistent floating-card chrome with a soft shadow so the inset
  // reads cleanly above the busy crease pattern (no projection changes).
  ctx.fillStyle = "rgba(12, 22, 25, 0.88)";
  ctx.strokeStyle = "rgba(174, 184, 190, 0.5)";
  ctx.lineWidth = 1.2 * dpr;
  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = 14 * dpr;
  ctx.shadowOffsetY = 5 * dpr;
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") ctx.roundRect(insetX, insetY, insetWidth, insetHeight, 7 * dpr);
  else ctx.rect(insetX, insetY, insetWidth, insetHeight);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.stroke();
  ctx.clip();

  const titleX = insetX + 10 * dpr;
  const titleY = insetY + 10 * dpr;
  ctx.font = `${Math.round(10 * dpr)}px ui-sans-serif, system-ui, sans-serif`;
  ctx.fillStyle = cssColor("--ink");
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("flat-fold layers (heuristic)", titleX, titleY);

  const pad = 10 * dpr;
  const titleHeight = 24 * dpr;
  const legendWidth = Math.max(84 * dpr, Math.min(124 * dpr, insetWidth * 0.38));
  const plotWidth = Math.max(1, insetWidth - legendWidth - pad * 3);
  const plotHeight = Math.max(1, insetHeight - titleHeight - pad * 1.6);
  const plotX = insetX + pad;
  const plotY = insetY + titleHeight;
  const patternWidth = Math.max(bbox.width, 1.0e-9);
  const patternHeight = Math.max(bbox.height, 1.0e-9);
  const scale = Math.min(Math.max(1, plotWidth - pad) / patternWidth, Math.max(1, plotHeight - pad) / patternHeight);
  const drawnWidth = patternWidth * scale;
  const drawnHeight = patternHeight * scale;
  const view = {
    x: plotX,
    y: plotY,
    minX: bbox.min[0],
    minY: bbox.min[1],
    width: plotWidth,
    height: plotHeight,
    scale,
    offsetX: Math.max(pad * 0.4, (plotWidth - drawnWidth) / 2),
    offsetY: Math.max(pad * 0.4, (plotHeight - drawnHeight) / 2),
  };
  const orderedFaces = layout.faces
    .filter((face) => face.vertices2d.length >= 3)
    .slice()
    .sort((a, b) => Number(a.layerIndex ?? 0) - Number(b.layerIndex ?? 0));
  const layerMax = orderedFaces.reduce((acc, face) => Math.max(acc, Number(face.layerIndex ?? 0)), Math.max(0, layout.maxLayers - 1));

  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const face of orderedFaces) {
    const points = face.vertices2d.map((point) => layerPoint(point, view));
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (const point of points.slice(1)) ctx.lineTo(point[0], point[1]);
    ctx.closePath();
    ctx.fillStyle = layerColor(face.layerIndex, layerMax, 0.48);
    ctx.strokeStyle = "rgba(7, 17, 19, 0.62)";
    ctx.lineWidth = 1.1 * dpr;
    ctx.fill();
    ctx.stroke();
  }

  const legendX = insetX + insetWidth - legendWidth - pad;
  const legendY = plotY + 2 * dpr;
  const swatch = 10 * dpr;
  const lineHeight = 13 * dpr;
  const maxTextWidth = legendWidth - 22 * dpr;
  const byLayer = new Map();
  for (const face of orderedFaces) {
    const layer = Number(face.layerIndex ?? 0);
    if (!byLayer.has(layer)) byLayer.set(layer, []);
    byLayer.get(layer).push(face.faceId);
  }
  ctx.font = `${Math.round(9 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = cssColor("--ink");
  ctx.fillText("order", legendX, legendY);
  let y = legendY + lineHeight * 1.2;
  const layerRows = Array.from(byLayer.entries()).sort((a, b) => a[0] - b[0]);
  const rowLimit = Math.max(1, Math.floor((insetY + insetHeight - pad - y) / lineHeight));
  for (const [layer, ids] of layerRows.slice(0, rowLimit)) {
    ctx.fillStyle = layerColor(layer, layerMax, 0.74);
    ctx.fillRect(legendX, y + 2 * dpr, swatch, swatch);
    ctx.strokeStyle = "rgba(7, 17, 19, 0.55)";
    ctx.strokeRect(legendX, y + 2 * dpr, swatch, swatch);
    ctx.fillStyle = cssColor("--ink");
    const text = `L${layer}: ${ids.join(", ")}`;
    ctx.fillText(fitLegendText(ctx, text, maxTextWidth), legendX + swatch + 7 * dpr, y);
    y += lineHeight;
  }
  if (layerRows.length > rowLimit) {
    ctx.fillStyle = cssColor("--muted");
    ctx.fillText(`+${layerRows.length - rowLimit} layers`, legendX, y);
  }
  ctx.restore();
  cpStatus.textContent = `${cpStatus.textContent} | layer inset ${orderedFaces.length} f`;
}

function drawLayerUnavailable(ctx, layerView, width, height) {
  // Phase2 Step6: no floating red chip over the crease pattern.
  // The error is surfaced on the cp-status line instead (warning style).
  const cycle = layerView?.layout ? layerView.layout.cycleError.toFixed(3) : "error";
  const reason = layerView?.error?.message || `cycleError=${cycle}`;
  const unplaced = layerView?.layout?.unplacedFaces?.length || 0;
  world.cpLayerInset = null;
  cpStatus.classList.add("cp-warn");
  cpStatus.textContent = `${cpStatus.textContent} | ⚠ layer unavailable · ${reason} · unplaced ${unplaced}`;
}

function drawEnergyCurveInset(ctx, curve, width, height) {
  if (!curve || !Array.isArray(curve.samples) || curve.samples.length < 2) return;
  const dpr = cappedPixelRatio();
  const margin = 14 * dpr;
  const insetWidth = Math.max(230 * dpr, Math.min(width * 0.48, 340 * dpr));
  const insetHeight = Math.max(135 * dpr, Math.min(height * 0.34, 210 * dpr));
  const x = margin;
  const y = Math.max(margin, height - insetHeight - margin);
  world.cpEnergyInset = { x, y, width: insetWidth, height: insetHeight };

  const energies = curve.samples.map((sample) => Math.max(0, Number(sample.energy) || 0));
  const maxEnergy = Math.max(...energies, 1.0e-12);
  const xs = curve.samples.map((sample) => Number(sample.x));
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const pad = 12 * dpr;
  const titleHeight = 24 * dpr;
  const plotX = x + pad;
  const plotY = y + titleHeight;
  const plotW = insetWidth - pad * 2;
  const plotH = insetHeight - titleHeight - pad * 1.5;
  const xToScreen = (value) => plotX + ((value - xMin) / Math.max(xMax - xMin, 1.0e-12)) * plotW;
  const yToScreen = (value) => plotY + plotH - energyU(value, maxEnergy) * plotH;

  ctx.save();
  // Phase2 Step5 (B): consistent floating-card chrome with a soft shadow (matches layer inset).
  ctx.fillStyle = "rgba(12, 22, 25, 0.88)";
  ctx.strokeStyle = "rgba(174, 184, 190, 0.5)";
  ctx.lineWidth = 1.2 * dpr;
  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = 14 * dpr;
  ctx.shadowOffsetY = 5 * dpr;
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, insetWidth, insetHeight, 7 * dpr);
  else ctx.rect(x, y, insetWidth, insetHeight);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.stroke();
  ctx.clip();

  ctx.font = `${Math.round(10 * dpr)}px ui-sans-serif, system-ui, sans-serif`;
  ctx.fillStyle = cssColor("--ink");
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(`${curve.label || "U"} energy`, x + pad, y + 9 * dpr);
  ctx.font = `${Math.round(8.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = cssColor("--muted");
  ctx.textAlign = "right";
  ctx.fillText(`max ${formatEnergyTick(maxEnergy)}`, x + insetWidth - pad, y + 10 * dpr);

  ctx.strokeStyle = "rgba(174, 184, 190, 0.24)";
  ctx.lineWidth = 1 * dpr;
  for (const gy of [0, 0.5, 1]) {
    const yy = plotY + gy * plotH;
    ctx.beginPath();
    ctx.moveTo(plotX, yy);
    ctx.lineTo(plotX + plotW, yy);
    ctx.stroke();
  }

  ctx.strokeStyle = "#9aacbe"; // measured data curve = neutral txt-2 (§2: no off-palette hues)
  ctx.lineWidth = 2 * dpr;
  ctx.beginPath();
  curve.samples.forEach((sample, index) => {
    const px = xToScreen(Number(sample.x));
    const py = yToScreen(Number(sample.energy));
    if (index === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();

  if (curve.marker && Number.isFinite(Number(curve.marker.x))) {
    const markerX = xToScreen(Number(curve.marker.x));
    ctx.strokeStyle = "#d8c690"; // current-position marker = accent (the active point)
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.moveTo(markerX, plotY);
    ctx.lineTo(markerX, plotY + plotH);
    ctx.stroke();
  }

  ctx.fillStyle = cssColor("--muted");
  ctx.textAlign = "left";
  ctx.fillText(curve.kind === "reference_push_h" ? "h" : "path", plotX, plotY + plotH + 4 * dpr);
  ctx.textAlign = "right";
  ctx.fillText("log U", plotX + plotW, plotY + plotH + 4 * dpr);
  ctx.restore();
  cpStatus.textContent = `${cpStatus.textContent} | ${curve.label || "U"} ${curve.sampleCount || curve.samples.length} samples`;
}

// Phase2 (Shuto): strain energy vs fold progress. Samples accumulate as the Fold progress
// slider is swept (recorded in updateReadout, keyed by p). Same floating-card chrome as the
// U(h) energy inset, placed top-left to avoid the bottom-corner energy/layer insets.
function drawFoldEnergyInset(ctx, foldEnergy, width, height) {
  const dpr = cappedPixelRatio();
  const margin = 14 * dpr;
  const insetWidth = Math.max(230 * dpr, Math.min(width * 0.46, 320 * dpr));
  const insetHeight = Math.max(132 * dpr, Math.min(height * 0.32, 198 * dpr));
  const x = margin;
  const y = margin;
  const pad = 12 * dpr;
  const titleHeight = 24 * dpr;

  ctx.save();
  ctx.fillStyle = "rgba(12, 22, 25, 0.88)";
  ctx.strokeStyle = "rgba(174, 184, 190, 0.5)";
  ctx.lineWidth = 1.2 * dpr;
  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = 14 * dpr;
  ctx.shadowOffsetY = 5 * dpr;
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, insetWidth, insetHeight, 7 * dpr);
  else ctx.rect(x, y, insetWidth, insetHeight);
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.stroke();
  ctx.clip();

  const samples = Array.from(foldEnergy.values()).sort((a, b) => a.p - b.p);
  const maxEnergy = Math.max(...samples.map((s) => Math.max(0, Number(s.energy) || 0)), 1.0e-12);

  ctx.font = `${Math.round(10 * dpr)}px ui-sans-serif, system-ui, sans-serif`;
  ctx.fillStyle = cssColor("--ink");
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("energy vs fold", x + pad, y + 9 * dpr);
  ctx.font = `${Math.round(8.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = cssColor("--muted");
  ctx.textAlign = "right";
  ctx.fillText(`max ${formatEnergyTick(maxEnergy)}`, x + insetWidth - pad, y + 10 * dpr);

  const plotX = x + pad;
  const plotY = y + titleHeight;
  const plotW = insetWidth - pad * 2;
  const plotH = insetHeight - titleHeight - pad * 1.5;
  const xToScreen = (p) => plotX + Math.max(0, Math.min(1, p)) * plotW;
  const yToScreen = (e) => plotY + plotH - (Math.max(0, e) / maxEnergy) * plotH;

  ctx.strokeStyle = "rgba(174, 184, 190, 0.24)";
  ctx.lineWidth = 1 * dpr;
  for (const gy of [0, 0.5, 1]) {
    const yy = plotY + gy * plotH;
    ctx.beginPath();
    ctx.moveTo(plotX, yy);
    ctx.lineTo(plotX + plotW, yy);
    ctx.stroke();
  }

  if (samples.length === 0) {
    ctx.fillStyle = cssColor("--muted");
    ctx.font = `${Math.round(9 * dpr)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText("sweep the Fold progress slider", plotX + plotW / 2, plotY + plotH / 2 - 4 * dpr);
  } else {
    ctx.strokeStyle = "#9aacbe"; // measured data curve = neutral txt-2
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    samples.forEach((s, i) => {
      const px = xToScreen(Number(s.p));
      const py = yToScreen(Number(s.energy) || 0);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.fillStyle = "#9aacbe";
    for (const s of samples) {
      ctx.beginPath();
      ctx.arc(xToScreen(Number(s.p)), yToScreen(Number(s.energy) || 0), 1.6 * dpr, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const currentP = Number(inputs.fold.value);
  if (Number.isFinite(currentP)) {
    ctx.strokeStyle = "#d8c690"; // current fold position marker = accent (active point)
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.moveTo(xToScreen(currentP), plotY);
    ctx.lineTo(xToScreen(currentP), plotY + plotH);
    ctx.stroke();
  }

  ctx.fillStyle = cssColor("--muted");
  ctx.font = `${Math.round(8.5 * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = "left";
  ctx.fillText("fold 0", plotX, plotY + plotH + 4 * dpr);
  ctx.textAlign = "right";
  ctx.fillText("1", plotX + plotW, plotY + plotH + 4 * dpr);
  ctx.restore();
  cpStatus.textContent = `${cpStatus.textContent} | fold-energy ${samples.length} pts`;
}

// Shuto/CoralOstwald決定的修正 (2026-07-07, msg 4256): earlier fixes (msg 4246,
// 4253) tried to patch world.pattern.nodes[].dev in place after weld — but dev
// itself gets overwritten to a z-projection by weld, AND the merged/welded
// TOPOLOGY (fewer canonical nodes, altered vertex degree) makes Kawasaki/Maekawa
// diagnostics computed against it garbage even with correct coordinates patched
// in. The decisive fix: don't try to repair the live (post-weld) pattern at all.
// Rebuild a SEPARATE, correct pre-weld pattern from the IMMUTABLE payload
// snapshot captured at model-load time (world.flatFoldDoc/world.osLiveFoldPayload
// — a JSON.parse(JSON.stringify(...)) clone made once on load, never touched by
// weld) via the same patternFromPayload() used for a normal load. That payload's
// own node.dev is the flat net (verified against model.positions0 — Kresling/
// waterbomb both confirm dev===positions0.xy pre-weld), and its edges/topology
// are the original (unmerged) ones, so Kawasaki/Maekawa recompute clean (K≈0).
function ensureCpPreWeldPattern() {
  // ONLY world.preWeldModelDoc (captured in runFoldWeldClose(), before
  // promoteWeldedModel() clobbers flatFoldDoc/osLiveFoldPayload with the welded
  // result itself) is reliable here. world.flatFoldDoc/osLiveFoldPayload always
  // reflect the CURRENTLY loaded model — for an in-session weld that's now the
  // welded payload (same z-projection problem all over again), and for a model
  // that came in ALREADY welded (no weld happened this session) there was never
  // a pre-weld doc to begin with. Both cases correctly fall through to null here
  // -> caller shows the honest "no flat crease pattern" message instead of
  // reconstructing a projection and calling it flat.
  const sourceDoc = world.preWeldModelDoc;
  if (!sourceDoc?.nodes?.length || !sourceDoc?.edges?.length) return null;
  if (world.cpPreWeldPatternSource !== sourceDoc) {
    world.cpPreWeldPattern = attachPatternFaces(
      patternFromPayload(sourceDoc),
      sourceDoc?.model?.triangles || [],
    );
    world.cpPreWeldPatternSource = sourceDoc;
  }
  return world.cpPreWeldPattern;
}

function isWeldedClosedCp() {
  return Boolean(world.state?.playgroundModel?.interaction_hints?.welded_closed);
}

function currentCpReadModel() {
  if (!isWeldedClosedCp()) {
    return {
      pattern: world.pattern,
      readOnly: false,
      readOnlyReason: null,
      unavailableReason: null,
      seamEdgeIds: [],
    };
  }
  const sourcePattern = ensureCpPreWeldPattern();
  if (!sourcePattern) {
    return {
      pattern: null,
      readOnly: true,
      readOnlyReason: WELDED_CP_READ_ONLY_REASON,
      unavailableReason: "pre_weld_cp_unavailable",
      seamEdgeIds: [],
    };
  }
  const weldedPayload = world.state?.playgroundModel || null;
  const livePattern = world.pattern;
  const cache = world.cpWeldedReadModel;
  if (cache?.sourcePattern === sourcePattern
      && cache?.weldedPayload === weldedPayload
      && cache?.livePattern === livePattern) {
    return cache.value;
  }
  const projected = projectWeldedCpReadModel({ preWeldPattern: sourcePattern, weldedPayload, livePattern });
  const value = {
    pattern: projected.pattern ? buildPatternMaps(projected.pattern) : null,
    readOnly: true,
    readOnlyReason: WELDED_CP_READ_ONLY_REASON,
    unavailableReason: projected.pattern ? null : "pre_weld_cp_unavailable",
    seamEdgeIds: projected.seamEdgeIds,
  };
  world.cpWeldedReadModel = { sourcePattern, weldedPayload, livePattern, value };
  return value;
}

function drawCreasePattern() {
  const { width, height } = setCanvasSize(cpCanvas);
  const ctx = cpCanvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);
  if (!world.pattern) return;
  world.cpLayerInset = null;
  world.cpEnergyInset = null;
  const realPattern = world.pattern;
  const readModel = currentCpReadModel();
  const usingReadPattern = Boolean(readModel.pattern && readModel.pattern !== realPattern);
  if (usingReadPattern) world.pattern = readModel.pattern;
  try {
    return drawCreasePatternBody(ctx, width, height, readModel.readOnly && !readModel.pattern);
  } finally {
    if (usingReadPattern) world.pattern = realPattern;
  }
}

function drawCreasePatternBody(ctx, width, height, showNoFlatDevelopmentMessage) {
  if (showNoFlatDevelopmentMessage) {
    ctx.save();
    ctx.fillStyle = getComputedStyle(document.body).getPropertyValue("--muted") || "#8a93a6";
    ctx.font = "13px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const cx = width / 2;
    const cy = height / 2;
    ctx.fillText("Welded closed model — no flat crease pattern", cx, cy - 10);
    ctx.fillText("(no pre-weld model payload was captured this session,", cx, cy + 10);
    ctx.fillText("so the original flat development can't be recovered)", cx, cy + 28);
    ctx.restore();
    world.cpView = null;
    return;
  }
  // CoralOstwald訂正 (2026-07-07, msg 4264, retracting msg 4255/4256 item 3's
  // suppression): world.vertexDiagnostics is now computed against flat
  // (pre-weld) coordinates for welded models (patternWithFlatDevForDiagnostics),
  // so the foldability layer is safe to show here too — no more guard needed.
  const layerView = world.cpLayerView ? computeLayerView() : null;
  const xs = world.pattern.nodes.map((node) => node.dev[0]);
  const ys = world.pattern.nodes.map((node) => node.dev[1]);
  const pad = 22;
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const patternWidth = Math.max(maxX - minX, 1e-9);
  const patternHeight = Math.max(maxY - minY, 1e-9);
  const scale = Math.min((width - 2 * pad) / patternWidth, (height - 2 * pad) / patternHeight);
  const drawnWidth = patternWidth * scale;
  const drawnHeight = patternHeight * scale;
  const offsetX = Math.max(pad, (width - drawnWidth) / 2);
  const offsetY = Math.max(pad, (height - drawnHeight) / 2);
  world.cpView = { minX, minY, maxX, maxY, width, height, pad, scale, offsetX, offsetY };
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Shuto要望 (2026-07-09): Differential analyzer — colour creases by Δθ vs the marked
  // reference. Computed once here (O(creases)) so drawEdge's per-edge lookup is O(1).
  const diffMap = world.diff?.active ? diffDeltaByEdge() : null;
  const diffCpColor = (edge) => {
    if (!diffMap || !Array.isArray(edge?.canonical) || edge.canonical.length < 2) return null;
    const delta = diffMap.get(edgeKey(edge.canonical[0], edge.canonical[1]));
    return delta == null ? null : colorByDiff(delta);
  };

  const drawFace = (face) => {
    const points = cpFacePoints(face);
    if (points.length < 3) return;
    const marked = highlightColor(face.selectionId || face.id);
    if (!marked) return;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (const point of points.slice(1)) ctx.lineTo(point[0], point[1]);
    ctx.closePath();
    ctx.fillStyle = marked;
    ctx.globalAlpha = world.selectedIds.has(face.selectionId || face.id) ? 0.28 : 0.18;
    ctx.fill();
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = marked;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();
  };

  const drawWeldWedge = (record, index) => {
    if (record?.type !== "wedge_join") return;
    const points = weldWedgePoints(record);
    if (points.length < 3) return;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    ctx.lineTo(points[1][0], points[1][1]);
    ctx.lineTo(points[2][0], points[2][1]);
    ctx.closePath();
    ctx.fillStyle = "rgba(255, 238, 204, 0.34)";
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = "rgba(230, 126, 34, 0.78)";
    ctx.lineWidth = 1.4;
    const [minXw, maxXw] = [Math.min(...points.map((point) => point[0])), Math.max(...points.map((point) => point[0]))];
    const [minYw, maxYw] = [Math.min(...points.map((point) => point[1])), Math.max(...points.map((point) => point[1]))];
    for (let x = minXw - maxYw + minYw; x < maxXw + maxYw - minYw; x += 10) {
      ctx.beginPath();
      ctx.moveTo(x, maxYw + 8);
      ctx.lineTo(x + maxYw - minYw + 16, minYw - 8);
      ctx.stroke();
    }
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    ctx.lineTo(points[1][0], points[1][1]);
    ctx.lineTo(points[2][0], points[2][1]);
    ctx.closePath();
    ctx.strokeStyle = "#e67e22";
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.restore();

    const [cx, cy] = centroid(points);
    ctx.save();
    ctx.fillStyle = "#f2a24a";
    ctx.strokeStyle = "rgba(9, 20, 22, 0.72)";
    ctx.lineWidth = 2;
    ctx.font = `${Math.round(18 * cappedPixelRatio())}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.strokeText("✂", cx, cy);
    ctx.fillText("✂", cx, cy);
    ctx.font = `${Math.round(9 * cappedPixelRatio())}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillText(record.join_label || String(index + 1), cx, cy + 15);
    ctx.restore();
  };

  // Shuto要望 (2026-07-07, msg 4246): foldWeldClose emits a "seam" weld_record
  // (vertex_pairs of ORIGINAL ids merged at close-time — distinct schema from
  // wedge_join's edge_a/edge_b) whose seam vertices are, by construction of the
  // pre-weld flat net, coincident in dev-space (the two "duplicate" boundary
  // copies of the edge that gets glued closed). drawCreasePattern() used to
  // suppress the WHOLE panel for a welded-closed model rather than show this —
  // but the pre-weld flat pattern (world.pattern.nodes' dev coords) is always
  // valid/developable regardless of weld state, so there's no reason to blank it.
  const drawWeldSeamPairs = (record) => {
    if (record?.type !== "seam") return;
    const pairs = Array.isArray(record.vertex_pairs) ? record.vertex_pairs : [];
    pairs.forEach(([idA, idB], index) => {
      const a = world.pattern.nodeById.get(String(idA));
      const b = world.pattern.nodeById.get(String(idB));
      if (!a || !b) return;
      const [xa, ya] = cpPoint(a);
      const [xb, yb] = cpPoint(b);
      const coincident = Math.hypot(xb - xa, yb - ya) < 1.5;
      ctx.save();
      let mx = (xa + xb) / 2;
      let my = (ya + yb) / 2;
      if (!coincident) {
        // Shuto要望 (2026-07-07, msg 4253): a curved arc, not a straight chord —
        // reads as "these two connect" without visually implying the strip is
        // literally cut/folded along that line, and stays legible when a seam
        // pair sits at opposite ends of a large flat net.
        const dx = xb - xa;
        const dy = yb - ya;
        const bow = Math.hypot(dx, dy) * 0.18;
        const cx = mx - dy * (bow / Math.max(Math.hypot(dx, dy), 1e-6));
        const cy = my + dx * (bow / Math.max(Math.hypot(dx, dy), 1e-6));
        ctx.beginPath();
        ctx.moveTo(xa, ya);
        ctx.quadraticCurveTo(cx, cy, xb, yb);
        ctx.strokeStyle = "rgba(230, 126, 34, 0.85)";
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
        mx = 0.25 * xa + 0.5 * cx + 0.25 * xb;
        my = 0.25 * ya + 0.5 * cy + 0.25 * yb;
      }
      for (const [x, y] of coincident ? [[xa, ya]] : [[xa, ya], [xb, yb]]) {
        ctx.beginPath();
        ctx.arc(x, y, 7, 0, Math.PI * 2);
        ctx.strokeStyle = "#e67e22";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.font = `${Math.round(9 * cappedPixelRatio())}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#e67e22";
      ctx.strokeStyle = "rgba(9, 20, 22, 0.72)";
      ctx.lineWidth = 3;
      const label = `seam ${index + 1}`;
      ctx.strokeText(label, mx, my);
      ctx.fillText(label, mx, my);
      ctx.restore();
    });
  };

  const drawEdge = (edge) => {
    if (edge.role === "facet" && !world.cpShowFacet) return;
    const a = world.pattern.nodeById.get(edge.vertices[0]);
    const b = world.pattern.nodeById.get(edge.vertices[1]);
    if (!a || !b) return;
    const [x0, y0] = cpPoint(a);
    const [x1, y1] = cpPoint(b);
    const marked = highlightColor(edge.selectionId || edge.id);
    const energyValue = cpEnergyValueForEdge(edge);
    const energyColor = world.energyMode ? colorByEnergy(energyValue) : null;
    const diffColor = diffMap ? diffCpColor(edge) : null;
    if (marked) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = marked;
      ctx.lineWidth = edge.role === "facet" ? 12 : 14;
      ctx.globalAlpha = 0.22;
      ctx.lineCap = "round";
      ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.strokeStyle = marked || diffColor?.getStyle() || energyColor?.getStyle() || cpColor(edge);
    // Shuto実機フィードバック (2026-07-07): the un-marked facet-diagonal style
    // (1.0px @ 0.48 alpha, [2,5] dash — ~29% dash coverage) was so faint it read
    // as invisible even with the toggle ON, which defeats the point of having a
    // toggle. Still clearly thinner/dimmer than a real M/V crease (kept
    // subordinate per CLAUDE.md's "facet対角線=細グレー点線" convention) — just no
    // longer imperceptible.
    ctx.lineWidth = marked ? (edge.role === "facet" ? 3.2 : 5.0) : (world.energyMode && energyValue > 0 ? 2.8 : (edge.role === "boundary" ? 2.4 : edge.role === "facet" ? 1.6 : 2.0));
    if (edge.assignment === "V") ctx.setLineDash([8, 6]);
    if (edge.role === "facet") ctx.setLineDash([4, 4]);
    ctx.globalAlpha = marked ? 1 : (world.energyMode ? 0.35 + 0.65 * energyU(energyValue) : (edge.role === "facet" ? 0.85 : 1));
    ctx.stroke();
    ctx.restore();
  };
  // Shuto実機フィードバック (2026-07-07): "CPのdiagonalが見えない" on the DEFAULT
  // parametric Miura model turned out not to be a style/contrast bug — it's
  // patternFromState()'s injectFacetHingeEdges() that now promotes solver-level
  // kind==="facet_bend" hinges into real role==="facet" pattern.edges (once, at
  // pattern-build time) precisely so this loop has something to iterate AND so
  // they're selectable via the normal edge pick paths (cpHit/3D elementId), not
  // just visible. No separate draw path needed here anymore.
  for (const face of world.pattern.faces || []) drawFace(face);
  for (const edge of world.pattern.edges.filter((edge) => edge.role === "facet")) drawEdge(edge);
  // CP edit v1.1: the edited lineSet owns every editable line while the mode is
  // active. Drawing the loaded pattern here as well leaves a full-opacity copy
  // of the PRE-edit geometry under moved/deleted lines, making the old state read
  // as authoritative. Facet diagonals remain a separate, read-only layer above.
  if (!world.cpEditMode || !world.cpEditState) {
    for (const edge of world.pattern.edges.filter((edge) => edge.role !== "facet")) drawEdge(edge);
  }
  for (const record of world.pattern.weldRecords || []) drawWeldWedge(record);
  for (const record of world.pattern.weldRecords || []) drawWeldSeamPairs(record);

  for (const record of world.pattern.weldRecords || []) {
    const weldEdges = weldRecordEdges(record);
    weldEdges.forEach((edge, edgeIndex) => {
      const a = world.pattern.nodeById.get(edge.vertices[0]);
      const b = world.pattern.nodeById.get(edge.vertices[1]);
      if (!a || !b) return;
      const [x0, y0] = cpPoint(a);
      const [x1, y1] = cpPoint(b);
      const label = `${record.join_label || record.id || "W"}${edgeIndex + 1}`;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = "#e67e22";
      ctx.lineWidth = 4.6;
      ctx.stroke();
      const midX = (x0 + x1) / 2;
      const midY = (y0 + y1) / 2;
      ctx.fillStyle = "#e67e22";
      ctx.strokeStyle = "rgba(9, 20, 22, 0.72)";
      ctx.lineWidth = 3;
      ctx.font = `${Math.round(10 * cappedPixelRatio())}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.strokeText(label, midX, midY - 9);
      ctx.fillText(label, midX, midY - 9);
      ctx.restore();
    });
  }

  // Shuto設計 (2026-07-07, msg 4250): visualize the CANDIDATE/declared multi-pair
  // list (world.foldWeldExplicitPairs) itself — until now it was only a text list
  // (foldWeldPairList), with no way to SEE which edges got matched to which on
  // the pattern. Teal = looks compatible, red = length/orientation mismatch
  // (review before welding). Distinct from the orange weldRecords overlay above,
  // which only appears AFTER a weld has actually run.
  // msg 4382: row hover (renderExplicitWeldPairs) sets this; when set, the hovered
  // pair's connector + its two actual edges draw bright/opaque and everything else
  // dims, so a user scanning a long pair list can see exactly which two boundary
  // edges a given list row refers to.
  const hoverPairIndex = world.foldWeldHoverPairIndex;
  const hasPairHover = Number.isInteger(hoverPairIndex);
  for (const [index, pair] of (world.foldWeldExplicitPairs || []).entries()) {
    const normalized = normalizeExplicitWeldPair(pair);
    const edgeA = world.pattern.edgeById.get(String(normalized.edges[0]));
    const edgeB = world.pattern.edgeById.get(String(normalized.edges[1]));
    const a0 = edgeA ? world.pattern.nodeById.get(edgeA.vertices[0]) : null;
    const a1 = edgeA ? world.pattern.nodeById.get(edgeA.vertices[1]) : null;
    const b0 = edgeB ? world.pattern.nodeById.get(edgeB.vertices[0]) : null;
    const b1 = edgeB ? world.pattern.nodeById.get(edgeB.vertices[1]) : null;
    const endpoints = explicitWeldPairEndpointRows(pair);
    if (!a0 || !a1 || !b0 || !b1 || endpoints.length < 2) continue;
    const validity = explicitWeldPairValidity(pair);
    // §2: a candidate pair is pending review, not confirmed — compatible = seam
    // (silver), mismatch = danger (ember). Never gold/green for pre-weld candidates.
    const color = validity.valid ? "#c8d8e8" : "#c47a6a";
    const isHovered = hasPairHover && index === hoverPairIndex;
    const dimmed = hasPairHover && !isHovered;
    ctx.save();
    if (isHovered) {
      // The two actual boundary edges the connector links — drawn bright white so
      // they're findable on the sheet, not just the abstract midpoint connector.
      const [ax0, ay0] = cpPoint({ dev: a0.dev });
      const [ax1, ay1] = cpPoint({ dev: a1.dev });
      const [bx0, by0] = cpPoint({ dev: b0.dev });
      const [bx1, by1] = cpPoint({ dev: b1.dev });
      ctx.beginPath();
      ctx.moveTo(ax0, ay0);
      ctx.lineTo(ax1, ay1);
      ctx.moveTo(bx0, by0);
      ctx.lineTo(bx1, by1);
      ctx.strokeStyle = "#f4faf9";
      ctx.lineWidth = 4.5;
      ctx.globalAlpha = 0.95;
      ctx.stroke();
    }
    const connectorMidpoints = [];
    for (const row of endpoints) {
      const [xa, ya] = cpPoint({ dev: row.devA });
      const [xb, yb] = cpPoint({ dev: row.devB });
      connectorMidpoints.push([(xa + xb) / 2, (ya + yb) / 2]);
      ctx.beginPath();
      ctx.moveTo(xa, ya);
      ctx.lineTo(xb, yb);
      ctx.strokeStyle = color;
      ctx.lineWidth = isHovered ? 3.2 : 1.8;
      ctx.setLineDash(isHovered ? [] : [6, 5]);
      ctx.globalAlpha = dimmed ? 0.2 : isHovered ? 1 : 0.85;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(xa, ya, isHovered ? 4.2 : 3.0, 0, Math.PI * 2);
      ctx.arc(xb, yb, isHovered ? 4.2 : 3.0, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.globalAlpha = dimmed ? 0.2 : isHovered ? 0.95 : 0.72;
      ctx.fill();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = dimmed ? 0.35 : 1;
    const [mx, my] = connectorMidpoints.reduce((acc, point) => [acc[0] + point[0], acc[1] + point[1]], [0, 0]).map((v) => v / connectorMidpoints.length);
    ctx.font = `${Math.round((isHovered ? 10 : 9) * cappedPixelRatio())}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = color;
    ctx.strokeStyle = "rgba(9, 20, 22, 0.72)";
    ctx.lineWidth = 3;
    const label = `pair ${index + 1}${normalized.flipped ? " flip" : ""}`;
    ctx.strokeText(label, mx, my);
    ctx.fillText(label, mx, my);
    ctx.restore();
  }

  // Live rubber-band rectangle while shift-dragging (msg 4250 box-select).
  if (world.cpBoxSelectRect) {
    const { x0, y0, x1, y1 } = world.cpBoxSelectRect;
    ctx.save();
    ctx.fillStyle = "rgba(200, 216, 232, 0.12)";
    ctx.strokeStyle = "rgba(200, 216, 232, 0.85)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    const rx = Math.min(x0, x1);
    const ry = Math.min(y0, y1);
    const rw = Math.abs(x1 - x0);
    const rh = Math.abs(y1 - y0);
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.restore();
  }

  // Live connect line while alt-dragging ("declare mode" — Shuto設計 live):
  // starts pinned to the source edge's midpoint, follows the cursor.
  if (world.cpConnectLine) {
    const { x0, y0, x1, y1 } = world.cpConnectLine;
    ctx.save();
    ctx.strokeStyle = "#c8d8e8"; // live declare line = pending seam (§2), not green
    ctx.lineWidth = 2.2;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(x0, y0, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#c8d8e8";
    ctx.fill();
    ctx.restore();
  }

  // One selection language across both canvases (Shuto 2026-07-14): match the 3D
  // floating chip (.edge-label) — a dark translucent panel with an element-coloured
  // 1.5px border and matching text, no rounding (§4). Replaces CP's old inverted
  // badge (bright element-coloured fill + dark text), which read as a different
  // vocabulary beside the 3D chips. `accent` = the element colour (M red / V blue /
  // orange for face·boundary), now used for the text and border, not the fill.
  const dpr = cappedPixelRatio();
  const drawSelectionLabel = (label, x, y, accent = "#FF5F1F", fontPx = 12) => {
    ctx.save();
    ctx.font = `700 ${Math.round(fontPx * dpr)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const metrics = ctx.measureText(label);
    const padX = 8 * dpr;
    const boxH = Math.round(fontPx * dpr) + 8 * dpr;
    const boxW = metrics.width + padX * 2;
    const boxX = x - boxW / 2;
    const boxY = y - boxH - 2 * dpr;
    // Translucent so the crease pattern behind the chip stays legible (Shuto:
    // face/edge/node chips were hiding the pattern) — matches the 3D .edge-label 0.5.
    ctx.fillStyle = "rgba(7, 17, 19, 0.5)";
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5 * dpr;
    ctx.strokeRect(boxX, boxY, boxW, boxH);
    ctx.fillStyle = accent;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x, boxY + boxH / 2);
    ctx.restore();
  };

  for (const edge of world.pattern.edges) {
    const id = edge.selectionId || edge.id;
    if (!world.selectedIds.has(id)) continue;
    if (edge.role === "facet" && !world.cpShowFacet) continue;
    const a = world.pattern.nodeById.get(edge.vertices[0]);
    const b = world.pattern.nodeById.get(edge.vertices[1]);
    if (!a || !b) continue;
    const [x0, y0] = cpPoint(a);
    const [x1, y1] = cpPoint(b);
    const label = `${selectedLabel(id)} ${displayId(id)}`.trim();
    const x = (x0 + x1) / 2;
    const y = (y0 + y1) / 2;
    // Shuto要望 (2026-07-07): match the 3D chip fix — a selected M/V crease's tag
    // uses the same --mountain/--valley color the line itself and the 3D chip
    // already use, instead of the flat orange every other selection gets.
    const accent = edge.assignment === "M" ? cssColor("--mountain")
      : edge.assignment === "V" ? cssColor("--valley")
      : "#FF5F1F";
    drawSelectionLabel(label, x, y, accent);
  }

  for (const face of world.pattern.faces || []) {
    const id = face.selectionId || face.id;
    if (!world.selectedIds.has(id)) continue;
    const points = cpFacePoints(face);
    if (points.length < 3) continue;
    const [x, y] = centroid(points);
    drawSelectionLabel(`${selectedLabel(id)} ${displayId(id)}`.trim(), x, y);
  }

  // Shuto要望 (2026-07-07): color-code vertices by local flat-foldability
  // (Kawasaki/Maekawa necessary conditions) — computeVertexDiagnostics() already
  // has kawasakiDeltaDeg/maekawaDelta/maekawaKnown per vertex; this just maps
  // that to a marker color. Precomputed once per draw (not per-node .find()) —
  // O(n) either way at these vertex counts, but a Map reads cleaner here.
  const foldabilityById = world.foldabilityColoring
    ? new Map(world.vertexDiagnostics.map((diag) => [diag.id, vertexFoldabilityStatus(diag)]))
    : null;
  for (const node of world.pattern.nodes) {
    const id = node.selectionId || node.id;
    const marked = highlightColor(id);
    const [x, y] = cpPoint(node);
    if (marked) {
      ctx.beginPath();
      ctx.arc(x, y, 10, 0, Math.PI * 2);
      ctx.strokeStyle = marked;
      ctx.lineWidth = 2;
      ctx.globalAlpha = 0.55;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    const foldability = !marked ? foldabilityById?.get(id) : null;
    const foldabilityColor = foldability === "ok" ? FOLDABILITY_OK_COLOR
      : foldability === "violation" ? FOLDABILITY_VIOLATION_COLOR
      : foldability === "na" ? FOLDABILITY_NA_COLOR
      : null;
    ctx.beginPath();
    ctx.arc(x, y, marked ? 5.5 : foldabilityColor ? 4.4 : 3.2, 0, Math.PI * 2);
    ctx.fillStyle = marked || foldabilityColor || cssColor("--ink");
    ctx.globalAlpha = marked ? 1 : foldability === "na" ? 0.55 : foldabilityColor ? 0.95 : 0.82;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  // Shuto要望 (2026-07-09): flipped-crease overlay (View panel "Flipped creases").
  drawFlippedCreases(ctx);

  for (const node of world.pattern.nodes) {
    const id = node.selectionId || node.id;
    if (!world.selectedIds.has(id)) continue;
    const [x, y] = cpPoint(node);
    drawSelectionLabel(`${selectedLabel(id)} ${displayId(id)}`.trim(), x, y - 12);
  }

  // ⑫ 共同注視 (C, R2): ONE small chip per highlight() call (world.highlightGroups),
  // not one per id — the earlier per-id storage rendered the same label text once
  // per element (Shuto: "同文が二段組みで出る"). Chip sits at the group centroid,
  // offset above with a thin leader line down to the point, and uses a small font
  // (9px, matching the header badge scale) instead of the oversized 12px popup.
  for (const group of world.highlightGroups) {
    const points = group.ids.map((id) => cpPointForSelectionId(id)).filter(Boolean);
    if (!points.length) continue;
    const cx = points.reduce((sum, p) => sum + p[0], 0) / points.length;
    const cy = points.reduce((sum, p) => sum + p[1], 0) / points.length;
    const labelY = cy - 22;
    ctx.save();
    ctx.strokeStyle = group.color;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx, labelY + 4);
    ctx.stroke();
    ctx.restore();
    drawSelectionLabel(group.label, cx, labelY, group.color, 9);
  }

  // Shuto要望 (2026-07-07): full "K" numeric label mode is opt-in (cpShowK, off by
  // default now that foldability coloring is the always-on layer). But the K number
  // carries information color alone can't (defect magnitude/sign, Kawasaki-vs-Maekawa) —
  // so when coloring is on and full labels are off, violation (amber) vertices still
  // get their own small label. Progressive disclosure: color always -> violations
  // annotated -> full numeric readout only on explicit opt-in.
  const kLabelViolationsOnly = !world.cpShowK && world.foldabilityColoring;
  if (world.cpShowK || kLabelViolationsOnly) {
    ctx.save();
    ctx.font = `${Math.round(9 * cappedPixelRatio())}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const diag of world.vertexDiagnostics) {
      if (!diag.internal) continue;
      if (kLabelViolationsOnly && vertexFoldabilityStatus(diag) !== "violation") continue;
      const node = world.pattern.nodeById.get(diag.id);
      if (!node) continue;
      const [x, y] = cpPoint(node);
      const label = diag.kawasakiDeltaDeg === null ? "K n/a" : `K ${formatDeg(diag.kawasakiDeltaDeg).replace(" deg", "")}`;
      const selected = world.selectedIds.has(diag.id);
      const widthText = ctx.measureText(label).width + 8;
      ctx.fillStyle = selected ? "rgba(255, 95, 31, 0.9)" : "rgba(255, 209, 102, 0.78)";
      ctx.strokeStyle = "rgba(9, 20, 22, 0.62)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(x - widthText / 2, y + 7, widthText, 15, 4);
      else ctx.rect(x - widthText / 2, y + 7, widthText, 15);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#071113";
      ctx.fillText(label, x, y + 14.5);
    }
    ctx.restore();
  }

  ctx.font = `${Math.round(11 * cappedPixelRatio())}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = cssColor("--ink");
  for (const [id, text] of world.annotations.entries()) {
    const node = world.pattern.nodeById.get(id);
    const edge = world.pattern.edgeById.get(id);
    const face = world.pattern.faceById.get(id);
    let x = 0;
    let y = 0;
    if (node) {
      [x, y] = cpPoint(node);
    } else if (edge) {
      const a = cpPoint(world.pattern.nodeById.get(edge.vertices[0]));
      const b = cpPoint(world.pattern.nodeById.get(edge.vertices[1]));
      x = (a[0] + b[0]) / 2;
      y = (a[1] + b[1]) / 2;
    } else if (face) {
      [x, y] = centroid(cpFacePoints(face));
    } else {
      continue;
    }
    ctx.fillText(String(text).slice(0, 28), x + 8, y - 8);
  }

  const selectedDiag = selectedVertexDiagnostic();
  const diagText = selectedDiag ? ` | ${diagnosticSummary(selectedDiag)}` : "";
  cpStatus.textContent = `${world.pattern.nodes.length} v | ${world.pattern.edges.length} e | ${(world.pattern.faces || []).length} f | ${selectionSummary()}${diagText}`;
  cpStatus.classList.remove("cp-warn");
  drawCpEditOverlay(ctx);
  const wedgeNote = (world.pattern.weldRecords || []).find((record) => record.type === "wedge_join" || record.type === "seam");
  if (wedgeNote) {
    // GoldFermi (2026-07-14 demo): a quiet instrument caption, not an alert.
    // The old orange (#e67e22, off-palette) sans-serif (2nd font) banner with a
    // filled box violated DESIGN §2 (gold/off-palette discipline) and §9 (mono
    // family only, no invented chrome) — the brightest, loudest element on the
    // CP canvas. Same information, in the panel's voice: txt-3 mono caps, no box.
    const note = wedgeNote.type === "seam"
      ? "CLOSED MODEL · PRE-WELD DEVELOPMENT"
      : weldFabricationNote(wedgeNote);
    ctx.save();
    ctx.font = `${Math.round(9 * cappedPixelRatio())}px "Menlo","Monaco","Lucida Console",monospace`;
    ctx.fillStyle = "#5c7088";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    // Sit one line below the pane title overlay (.cp-title, top-left) so the two
    // don't collide — left-aligned to it, in device px (title is CSS 16/14).
    const cpr = cappedPixelRatio();
    ctx.fillText(note, Math.round(16 * cpr), Math.round(32 * cpr));
    ctx.restore();
  }
  if (layerView?.ok) drawFlatFoldLayerView(ctx, layerView.layout, width, height);
  else if (layerView) drawLayerUnavailable(ctx, layerView, width, height);
  if (world.energyMode) drawEnergyCurveInset(ctx, world.energyCurve, width, height);
  if (world.foldEnergyMode) drawFoldEnergyInset(ctx, world.foldEnergy, width, height);
  previewCandidateController.drawCpOverlay(ctx, { point: cpPoint, width, height });
}

function pointInLayerInset(x, y) {
  const inset = world.cpLayerInset;
  return Boolean(inset
    && x >= inset.x
    && x <= inset.x + inset.width
    && y >= inset.y
    && y <= inset.y + inset.height);
}

function pointInEnergyInset(x, y) {
  const inset = world.cpEnergyInset;
  return Boolean(inset
    && x >= inset.x
    && x <= inset.x + inset.width
    && y >= inset.y
    && y <= inset.y + inset.height);
}

function cpHit(event) {
  const pattern = currentCpReadModel().pattern;
  if (!pattern || !world.cpView) return null;
  const rect = cpCanvas.getBoundingClientRect();
  const dpr = cpCanvas.width / Math.max(rect.width, 1);
  const x = (event.clientX - rect.left) * dpr;
  const y = (event.clientY - rect.top) * dpr;
  if (pointInLayerInset(x, y) || pointInEnergyInset(x, y)) return null;
  const maxNodeRadius = 10 * dpr;
  const minIncidentSpanByNodeId = new Map();
  const updateIncidentSpan = (nodeId, span) => {
    const previous = minIncidentSpanByNodeId.get(nodeId);
    if (previous === undefined || span < previous) minIncidentSpanByNodeId.set(nodeId, span);
  };
  const edges = [];
  for (const edge of pattern.edges) {
    if (edge.role === "facet" && !world.cpShowFacet) continue;
    const left = pattern.nodeById.get(edge.vertices[0]);
    const right = pattern.nodeById.get(edge.vertices[1]);
    if (!left || !right) continue;
    const leftPoint = cpPoint(left);
    const rightPoint = cpPoint(right);
    const span = Math.hypot(rightPoint[0] - leftPoint[0], rightPoint[1] - leftPoint[1]);
    if (span > 1.0e-9) {
      updateIncidentSpan(left.selectionId || left.id, span);
      updateIncidentSpan(right.selectionId || right.id, span);
    }
    edges.push({
      id: edge.selectionId || edge.id,
      points: [leftPoint, rightPoint],
    });
  }
  const nodes = pattern.nodes.map((node) => {
    const id = node.selectionId || node.id;
    return {
      id,
      point: cpPoint(node),
      radius: adaptiveNodeHitRadius(maxNodeRadius, minIncidentSpanByNodeId.get(id)),
    };
  });
  const faces = [];
  for (const face of pattern.faces || []) {
    const points = (face.vertices || []).map((id) => pattern.nodeById.get(id)).filter(Boolean).map(cpPoint);
    if (points.length >= 3) faces.push({ id: face.selectionId || face.id, points });
  }
  // Node halos shrink locally on dense CPs so every non-degenerate edge keeps
  // a selectable interior. Vertex > edge > face priority remains unchanged.
  return hitCreasePattern([x, y], nodes, edges, faces, { nodeRadius: maxNodeRadius, edgeRadius: 4 * dpr });
}

function isMultiSelectEvent(event) {
  return Boolean(event?.metaKey || event?.ctrlKey);
}

function selectionNode(id) {
  const node = world.pattern?.nodeById.get(String(id));
  return node && Number.isInteger(node.canonical_index) ? node : null;
}

function selectionEdge(id) {
  return world.pattern?.edgeById.get(String(id)) || null;
}

function selectionFace(id) {
  return world.pattern?.faceById.get(String(id)) || null;
}

function hasSelectableElement(id) {
  return Boolean(selectionNode(id) || selectionEdge(id) || selectionFace(id));
}

function runtimeNodesForSelectionId(id) {
  const cleanId = id == null ? "" : String(id);
  const mapped = world.pattern?.runtimeNodeIdsBySelectionId?.get(cleanId);
  if (mapped?.length) return mapped.slice();
  const node = selectionNode(cleanId);
  return node && Number.isInteger(node.canonical_index) ? [node.canonical_index] : [];
}

function selectionIdForRuntimeNode(node) {
  const runtimeNode = Number(node);
  if (!Number.isInteger(runtimeNode)) return null;
  return world.pattern?.runtimeNodeElementIdByNode?.get(runtimeNode)
    || world.pattern?.nodeIdByCanonical.get(runtimeNode)
    || null;
}

function runtimeSelectionStats(ids = world.selectedIds) {
  const nodes = new Set();
  for (const id of ids) {
    for (const node of runtimeNodesForSelectionId(id)) nodes.add(node);
  }
  const sortedNodes = Array.from(nodes).sort((a, b) => a - b);
  const patternUnmapped = sortedNodes.filter((node) => world.pattern?.patternUnmappedRuntimeNodes?.has(node));
  return {
    runtimeNodes: sortedNodes,
    runtimeNodeCount: sortedNodes.length,
    patternUnmappedRuntimeNodeCount: patternUnmapped.length,
  };
}

function selectionBundleSuffix(ids = world.selectedIds) {
  const stats = runtimeSelectionStats(ids);
  if (!stats.runtimeNodeCount) return "";
  const parts = [];
  if (stats.runtimeNodeCount !== Array.from(ids).length) parts.push(`${stats.runtimeNodeCount} 3D nodes`);
  if (stats.patternUnmappedRuntimeNodeCount) parts.push(`unmapped ${stats.patternUnmappedRuntimeNodeCount} nodes`);
  return parts.length ? ` · ${parts.join(" · ")}` : "";
}

function selectionFeedbackText(id = world.selectedId) {
  const element = selectedElementInfo(id);
  if (!element) return "selected";
  if (element.type === "vertex") {
    const suffix = element.patternUnmappedRuntimeNodeCount
      ? `; unmapped ${element.patternUnmappedRuntimeNodeCount} nodes`
      : "";
    return `selected ${displayId(element.vertexId)} -> ${element.runtimeNodeCount} 3D node${element.runtimeNodeCount === 1 ? "" : "s"}${suffix}`;
  }
  return `selected ${displayId(element.id)}`;
}

function selectedElementInfo(id = world.selectedId) {
  if (!id) return null;
  const cleanId = String(id);
  const node = selectionNode(cleanId);
  if (node) {
    const runtimeNodes = runtimeNodesForSelectionId(cleanId);
    const patternUnmappedRuntimeNodeCount = runtimeNodes.filter((runtimeNode) => (
      world.pattern?.patternUnmappedRuntimeNodes?.has(runtimeNode)
    )).length;
    return {
      type: "vertex",
      id: cleanId,
      vertexId: node.id,
      canonicalIndex: node.canonical_index,
      runtimeNodes,
      runtimeNodeCount: runtimeNodes.length,
      patternUnmappedRuntimeNodeCount,
      dev: Array.isArray(node.dev) ? node.dev.slice() : null,
      rest3d: Array.isArray(node.rest3d) ? node.rest3d.slice() : null,
    };
  }
  const edge = selectionEdge(cleanId);
  if (edge) {
    return {
      type: "edge",
      id: cleanId,
      edgeId: edge.id,
      vertices: Array.isArray(edge.vertices) ? edge.vertices.slice() : [],
      canonical: Array.isArray(edge.canonical) ? edge.canonical.slice() : [],
      assignment: edge.assignment || "U",
      role: edge.role || edgeRole(edge.assignment || "U"),
      targetFoldAngleDeg: edge.target_fold_angle_deg ?? null,
      isManufacturingCrease: Boolean(edge.is_manufacturing_crease),
      isSimulationHinge: Boolean(edge.is_simulation_hinge),
    };
  }
  const face = selectionFace(cleanId);
  if (!face) return null;
  return {
    type: "face",
    id: cleanId,
    faceId: face.id,
    index: face.index,
    vertices: Array.isArray(face.vertices) ? face.vertices.slice() : [],
    canonical: Array.isArray(face.canonical) ? face.canonical.slice() : [],
  };
}

function selectedEdgeInfo() {
  const element = selectedElementInfo();
  return element?.type === "edge" ? element : null;
}

function selectedElementsInfo() {
  return Array.from(world.selectedIds)
    .map((id, index) => {
      const element = selectedElementInfo(id);
      return element ? { ...element, selectionIndex: index + 1 } : null;
    })
    .filter(Boolean);
}

function selectedEdgesInfo() {
  return selectedElementsInfo().filter((element) => element.type === "edge");
}

function selectedFacesInfo() {
  return selectedElementsInfo().filter((element) => element.type === "face");
}

function selectedLabel(id) {
  const index = Array.from(world.selectedIds).indexOf(String(id));
  return index >= 0 ? `#${index + 1}` : "";
}

function selectionSummary() {
  const elements = selectedElementsInfo();
  if (elements.length > 1) {
    const edgeCount = elements.filter((element) => element.type === "edge").length;
    const faceCount = elements.filter((element) => element.type === "face").length;
    const vertexCount = elements.length - edgeCount - faceCount;
    return [
      edgeCount ? `${edgeCount} edge${edgeCount === 1 ? "" : "s"}` : "",
      faceCount ? `${faceCount} face${faceCount === 1 ? "" : "s"}` : "",
      vertexCount ? `${vertexCount} vertex${vertexCount === 1 ? "" : "es"}` : "",
    ].filter(Boolean).join(", ") + selectionBundleSuffix();
  }
  if (elements.length === 1) return `${elements[0].selectionIndex ? `#${elements[0].selectionIndex} ` : ""}${displayId(elements[0].id)}${selectionBundleSuffix()}`;
  return world.hoverId ? displayId(world.hoverId) : "none";
}

function agentStateSnapshot() {
  return {
    modelSource: world.modelSource,
	        modelName: world.pattern?.name || world.state?.playgroundModel?.name || null,
	        selectedId: world.selectedId,
	        selectedElement: selectedElementInfo(),
	        selectedEdge: selectedEdgeInfo(),
	        selectedElements: selectedElementsInfo(),
	        selectedEdges: selectedEdgesInfo(),
	        selectedFaces: selectedFacesInfo(),
	        driveTargetEdge: activeDriveEdgeId(),
	        declaredWeldPair: world.foldWeldDeclaration ? JSON.parse(JSON.stringify(world.foldWeldDeclaration)) : null,
	        weldGapPreview: world.foldWeldGapPreview ? JSON.parse(JSON.stringify(world.foldWeldGapPreview)) : null,
	        explicitWeldPairs: explicitWeldPairDetailsList(),
	        vertexDiagnostics: world.vertexDiagnostics.map((row) => ({ ...row })),
    selection: Array.from(world.selectedIds),
    selectedNodes: selectedCanonicalNodes(),
    anchorMode: world.state?.anchorMode || "default",
    anchors: cloneAnchors(world.state?.anchors || []),
    fixedDofs: Array.from(world.state?.fixedDofs || []),
    fixedDofCount: Number(world.state?.fixedDofCount ?? (world.state?.fixedDofs || []).length),
    solverFixedNodes: Array.from(world.state?.solverFixedNodes || []),
    solverFixedDofCount: Number(world.state?.solverFixedDofCount ?? 0),
    editHistoryDepth: world.state?.editHistoryDepth || 0,
    editRedoDepth: world.state?.editRedoDepth || 0,
    snapEventCount: world.snapEvents.length,
    lastSnapEvent: world.snapEvents.at(-1) || null,
    snapMuted: world.snapMuted,
    energyMode: world.energyMode,
    energyCurveKind: world.energyCurve?.kind || null,
    analyze: window.playgroundAPI?.getAnalyzeState ? window.playgroundAPI.getAnalyzeState() : null,
    cpStatus: cpStatus.textContent,
    status: statusEl.textContent,
    updatedAt: new Date().toISOString(),
  };
}

function stateBridgeEnabled() {
  try {
    const params = new URLSearchParams(window.location.search || "");
    if (params.get("stateBridge") === "1" || params.get("stateBridge") === "true") return true;
    return localStorage.getItem("origami-playground-state-bridge") === "1";
  } catch {
    return false;
  }
}

function postStateBridgeNow(payload) {
  fetch(STATE_BRIDGE_URL, {
    method: "POST",
    mode: "cors",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).catch(() => {
    // Dev-only bridge: absence/failure must never affect the playground.
  });
}

function scheduleStateBridgePost(payload) {
  if (!stateBridgeEnabled() || !payload) return;
  stateBridgePendingPayload = payload;
  if (stateBridgeTimer !== null) clearTimeout(stateBridgeTimer);
  stateBridgeTimer = setTimeout(() => {
    stateBridgeTimer = null;
    const nextPayload = stateBridgePendingPayload;
    stateBridgePendingPayload = null;
    if (nextPayload) postStateBridgeNow(nextPayload);
  }, STATE_BRIDGE_DEBOUNCE_MS);
}

function publishAgentState() {
  const snapshot = agentStateSnapshot();
  agentStateEl.textContent = JSON.stringify(snapshot);
  document.documentElement.dataset.selectedElement = snapshot.selectedId || "";
  document.documentElement.dataset.selectedEdge = snapshot.selectedEdge?.id || "";
  document.documentElement.dataset.selectedEdges = snapshot.selectedEdges.map((edge) => edge.id).join(",");
  document.documentElement.dataset.selectedFaces = snapshot.selectedFaces.map((face) => face.id).join(",");
  if (stateBridgeEnabled() && window.playgroundAPI?.getState) {
    try {
      scheduleStateBridgePost(window.playgroundAPI.getState());
    } catch {
      // Dev-only bridge: state serialization problems must not break the UI.
    }
  }
  return snapshot;
}

function selectedCanonicalNodes() {
  const rows = [];
  for (const id of world.selectedIds) {
    for (const node of runtimeNodesForSelectionId(id)) rows.push(node);
  }
  return Array.from(new Set(rows)).sort((a, b) => a - b);
}

function pruneSelection() {
  if (!world.pattern) {
    world.selectedIds.clear();
    world.selectedId = null;
    syncMoveMenu();
    return;
  }
  for (const id of Array.from(world.selectedIds)) {
    if (!hasSelectableElement(id)) world.selectedIds.delete(id);
  }
  if (world.selectedId && !hasSelectableElement(world.selectedId)) {
    world.selectedId = Array.from(world.selectedIds).at(-1) || null;
  }
  syncMoveMenu();
  syncEdgeMenu();
  publishAgentState();
}

function syncMoveAxisButtons() {
  for (const button of moveAxisButtons) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.moveAxis) === world.moveAxis));
  }
}

// Clear the current vertex/edge/face selection and re-sync the floating menus.
// Without this, the "Move N vertices" box (shown for any non-empty selection)
// has no path to hide: empty-space clicks and Escape previously left the
// selection intact, so the box stayed stuck over the crease-pattern panel.
function deselectAll() {
  if (world.selectedIds.size === 0 && world.selectedId === null) return;
  world.selectedIds.clear();
  world.selectedId = null;
  syncMoveMenu();
  syncEdgeMenu();
  applyElementStyles();
  if (typeof syncDriveEdgeListState === "function") syncDriveEdgeListState();
  publishAgentState();
}

const alignModelMenuTitle = document.createElement("div");
alignModelMenuTitle.className = "move-menu-title";
alignModelMenuTitle.textContent = "Model orientation";
const alignModelMenuRow = document.createElement("div");
alignModelMenuRow.className = "move-menu-row";
alignModelMenuRow.setAttribute("role", "group");
alignModelMenuRow.setAttribute("aria-label", "Use selected plane as coordinate plane");
const ALIGN_MODEL_BOTTOM_PLANES = ["xy", "yz", "zx"];
const ALIGN_MODEL_ZERO_AXIS = { xy: "z", yz: "x", zx: "y" };
const alignModelPlaneButtons = ALIGN_MODEL_BOTTOM_PLANES.map((plane) => {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.bottomPlane = plane;
  button.textContent = plane.toUpperCase();
  button.setAttribute("aria-label", `Use selected plane as ${plane.toUpperCase()} plane`);
  button.title = `Rotate the selected plane onto ${plane.toUpperCase()} and place it at ${ALIGN_MODEL_ZERO_AXIS[plane]}=0`;
  return button;
});
alignModelMenuRow.append(...alignModelPlaneButtons);
if (moveMenu) moveMenu.append(alignModelMenuTitle, alignModelMenuRow);

for (const button of alignModelPlaneButtons) {
  button.addEventListener("click", async () => {
    const face = selectedFacesInfo()[0] || null;
    const nodes = selectedCanonicalNodes();
    try {
      for (const row of alignModelPlaneButtons) row.disabled = true;
      const plane = button.dataset.bottomPlane;
      await alignModel(face ? { bottomFace: face.id, plane } : { bottomNodes: nodes, plane });
    } catch (error) {
      dragHint.textContent = error?.message || String(error);
    } finally {
      syncMoveMenu();
    }
  });
}

function syncNodeDynamicsSelectionSummary(nodes = selectedCanonicalNodes()) {
  const selectionLabel = document.getElementById("ndSel");
  if (!selectionLabel) return;
  selectionLabel.textContent = nodes.length
    ? `${nodes.length} vertex${nodes.length === 1 ? "" : "es"} selected`
    : "select 1+ vertices";
}

function syncMoveMenu() {
  const nodes = selectedCanonicalNodes();
  const faces = selectedFacesInfo();
  const alignable = faces.length === 1 || nodes.length >= 3;
  if (moveMenu) moveMenu.hidden = !alignable;
  for (const button of alignModelPlaneButtons) {
    button.hidden = !alignable;
    button.disabled = Boolean(world.pending);
  }
  alignModelMenuTitle.textContent = faces.length === 1
    ? `Bottom ${displayId(faces[0].id)}`
    : `Bottom from ${nodes.length} vertices`;
  syncNodeDynamicsSelectionSummary(nodes);
  syncMoveAxisButtons();
}

function editableSelectedEdge() {
  const edge = selectedEdgeInfo() || selectedEdgesInfo()[0] || null;
  if (!edge) return null;
  const role = edge.role || edgeRole(edge.assignment || "U");
  if (!isSeamCreaseEditable(role, edge.edgeId, edge.id, edge.isSimulationHinge)) return null;
  return edge;
}

function activeReferenceSnapPath() {
  const path = world.state?.playgroundModel?.interaction_hints?.reference_snap_path;
  return path && Array.isArray(path.pins) && path.pins.length > 1 && Number.isInteger(Number(path.node)) ? path : null;
}

function activeReferencePushPath() {
  const path = world.state?.playgroundModel?.interaction_hints?.reference_push_path;
  const rings = referenceRingNodesFromState();
  return path && Array.isArray(path.target_heights_forward) && path.target_heights_forward.length > 1 && rings.ok
    ? { path, pushNodes: rings.top, axis: rings.axis, axisIndex: rings.axisIndex }
    : null;
}

function referencePushForNode(node) {
  const push = activeReferencePushPath();
  return push?.pushNodes?.includes(Number(node)) ? push : null;
}

function edgeSelector(edge) {
  return edge ? { id: edge.edgeId, canonical: edge.canonical } : null;
}

function syncEdgeMenu() {
  if (typeof syncDrivePanel === "function") syncDrivePanel(); // W2-3 (RainyTuring): keep drive picker in sync
  if (typeof syncFoldWeldSelection === "function") syncFoldWeldSelection(); // v2 (RainyTuring): keep weld-edge selection in sync
  // Shuto要望 (2026-07-09): when ≥2 creases are box-selected, show the bulk Set M/V panel and
  // suppress the single-edge menu (bulk takes over); 1 selected still uses the single menu.
  const bulkEdges = selectedCreaseEdgesForMv();
  const bulkMenu = document.getElementById("bulkMvMenu");
  const showBulk = bulkEdges.length >= 2;
  if (bulkMenu) {
    bulkMenu.hidden = !showBulk;
    if (showBulk) {
      const title = document.getElementById("bulkMvTitle");
      if (title) title.textContent = `${bulkEdges.length} creases selected`;
    }
  }
  const edge = editableSelectedEdge();
  edgeMenu.hidden = showBulk || !edge;
  if (showBulk || !edge) return;
  const target = Number(edge.targetFoldAngleDeg || 0);
  // R3: same short displayId + live badge as every other surface, not the raw
  // "canonical-edge:a,b" string (found via self pixel-check: this title still
  // showed the un-shortened id after the rest of the UI was fixed).
  edgeMenuTitle.textContent = canonicalGazeLabel(driveEdgeGazeInfo(edge.id));
  edgeAngleInput.value = Number.isFinite(target) ? target.toFixed(Math.abs(target) >= 10 ? 0 : 1) : "0";
  edgeUndo.disabled = !(world.state?.editHistoryDepth > 0);
  edgeRedo.disabled = !(world.state?.editRedoDepth > 0);
}

function sendEdgeEdit(operation, value = null) {
  if (world.pending) return false;
  const edge = editableSelectedEdge();
  if (!edge) return false;
  world.pending = true;
  const message = {
    type: "editEdge",
    operation,
    edge: edgeSelector(edge),
    iterations: Number(inputs.iter.value),
  };
  if (value !== null) message.targetFoldAngleDeg = value;
  // JadeFranklin msg 4285: the worker only accepts editEdge on a role==="boundary"
  // edge (no hinge yet) when this flag is set — our own isSeamCreaseEditable() gate
  // (editableSelectedEdge already ran it to admit `edge` here) is what decided this
  // boundary edge is seam-editable, so it's safe to assert to the worker.
  if ((edge.role || "crease") === "boundary") message.allowBoundarySeamEdit = true;
  worker.postMessage(messageWithCurrentSolverSeed(message));
  dragHint.textContent = operation === "flip" ? `${edge.id} M/V flipped` : `${edge.id} target set`;
  return true;
}

function sendHistoryEdit(type) {
  if (world.pending) return false;
  exitAnalyzeScrubPreview(type);
  world.pending = true;
  worker.postMessage({ type, iterations: Number(inputs.iter.value) });
  dragHint.textContent = type === "undoEdit" ? "edit undone" : "edit redone";
  return true;
}

function replayReferenceSnapPath() {
  const path = activeReferenceSnapPath();
  if (!path) {
    const push = activeReferencePushPath();
    if (push) return replayReferencePushPath(push);
    dragHint.textContent = "no snap path";
    return false;
  }
  world.pending = true;
  for (const pin of path.pins) {
    worker.postMessage({
      type: "drag",
      node: Number(path.node),
      position: pin,
      iterations: Math.max(120, Number(inputs.iter.value) * 8),
    });
  }
  worker.postMessage(messageWithCurrentSolverSeed({ type: "release", iterations: Math.max(240, Number(inputs.iter.value) * 16) }));
  dragHint.textContent = "replay snap path";
  return true;
}

function replayReferencePushPath(push = activeReferencePushPath()) {
  if (!push || !world.state) {
    dragHint.textContent = "no push path";
    return false;
  }
  const heights = push.path.target_heights_forward.map(Number).filter(Number.isFinite);
  if (heights.length < 2) return false;
  world.pending = true;
  for (const height of heights) {
    const constraints = push.pushNodes.map((node) => {
      const position = nodePosition(node);
      position[push.axisIndex] = height;
      return { node, position, axes: axisConstraintMask(push.axisIndex) };
    });
    worker.postMessage({
      type: "drag",
      constraints,
      iterations: Math.max(120, Number(inputs.iter.value) * 6),
    });
  }
  worker.postMessage(messageWithCurrentSolverSeed({ type: "release", iterations: Math.max(240, Number(inputs.iter.value) * 12) }));
  dragHint.textContent = `replay push path (${push.pushNodes.length} nodes · ${push.axis.toUpperCase()})`;
  return true;
}

function setMoveAxis(axis) {
  world.moveAxis = Math.max(0, Math.min(2, Number(axis) || 0));
  syncMoveAxisButtons();
}

function applySelectionOptions(currentIds, id, options = {}) {
  const cleanId = String(id);
  if (options.add && !options.toggle) {
    return currentIds.includes(cleanId) ? currentIds.slice() : [...currentIds, cleanId];
  }
  return applySelectionSet(currentIds, cleanId, options);
}

function canonicalSelectionId(id) {
  const cleanId = id == null ? "" : String(id);
  const node = selectionNode(cleanId);
  if (node) return patternNodeSelectionId(node);
  const edge = selectionEdge(cleanId);
  if (edge) return String(edge.selectionId || edge.id);
  const face = selectionFace(cleanId);
  if (face) return String(face.selectionId || face.id);
  return cleanId;
}

function resolvePatternVertexSelectionId(patternVertexId) {
  if (!world.pattern || patternVertexId == null) return null;
  const raw = String(patternVertexId);
  const direct = selectionNode(raw);
  if (direct) return patternNodeSelectionId(direct);
  const numeric = Number(patternVertexId);
  if (Number.isInteger(numeric)) {
    const canonical = selectionNode(canonicalNodeId(numeric));
    if (canonical) return patternNodeSelectionId(canonical);
    const original = (world.pattern.nodes || []).find((node) => Number(node.original_index) === numeric);
    if (original) return patternNodeSelectionId(original);
  }
  const byId = (world.pattern.nodes || []).find((node) => String(node.id) === raw);
  return byId ? patternNodeSelectionId(byId) : null;
}

function selectElement(id, source = "api", options = {}) {
  if (!id) return null;
  const rawId = String(id);
  if (!hasSelectableElement(rawId)) return null;
  const cleanId = canonicalSelectionId(rawId);
  const nextIds = applySelectionOptions(Array.from(world.selectedIds), cleanId, options);
  world.selectedIds = new Set(nextIds);
  world.selectedId = nextIds.at(-1) || null;
  syncMoveMenu();
  syncEdgeMenu();
  world.selectionLog.push({ id: cleanId, source, selection: Array.from(world.selectedIds), ts: new Date().toISOString() });
  if (world.selectionLog.length > 200) world.selectionLog.splice(0, world.selectionLog.length - 200);
  applyElementStyles();
  if (typeof syncDriveEdgeListState === "function") syncDriveEdgeListState();
  publishAgentState();
  dragHint.textContent = selectionFeedbackText(cleanId);
  // msg 4240: foldabilityBadge was only refreshed passively on the next relax-step
  // commit (updateReadout) — selecting a vertex between steps left it showing a
  // stale/unrelated diagnostic. Update it immediately on every selection change.
  updateFoldabilityBadge();
  return { id: cleanId, source, selection: Array.from(world.selectedIds) };
}

function setHover(id) {
  if (world.hoverId === id) return;
  world.hoverId = id;
  applyElementStyles();
  if (typeof syncDriveEdgeListState === "function") syncDriveEdgeListState();
  updateFoldabilityBadge();
}

// Short-form default label for a highlight() call that didn't pass one — join
// up to 3 display ids ("E83,139, N5"), then "+N" for the rest.
function defaultHighlightLabel(ids) {
  const shown = ids.slice(0, 3).map(displayId);
  const extra = ids.length - shown.length;
  return extra > 0 ? `${shown.join(", ")} +${extra}` : shown.join(", ");
}

// ⑫ 共同注視 (C): highlight(ids, {color?, label?}) — the AI's "point at this" seam.
// Second arg accepts a bare color string (legacy/back-compat) or an options object.
//
// R2 (Shuto実機フィードバック 2026-07-06): a label is ONE per highlight() CALL,
// not one per id — the original per-id storage (a Map<id,label>) rendered the
// same text once per element, so highlighting 3 ids with one label produced 3
// stacked duplicate chips. world.highlightGroups holds one entry per call that
// included a label; the chip renders once at that group's centroid.
//
// R3: ids accept EITHER form (canonical-edge:83,139 or the short E83,139 a
// human would type back from a chip they just read) — canonicalizeIncomingId
// is a no-op passthrough for anything already canonical. label defaults to the
// short displayId() form of the group when omitted (explicit "" opts out).
function setHighlights(ids, options = "#FF5F1F") {
  const opts = typeof options === "string" ? { color: options } : (options || {});
  const color = opts.color || "#FF5F1F";
  const normalized = normalizeIds(ids).filter(Boolean).map((id) => canonicalizeIncomingId(id));
  for (const id of normalized) world.highlights.set(id, color);
  const label = opts.label === undefined ? defaultHighlightLabel(normalized) : opts.label;
  if (label != null && label !== "") {
    world.highlightGroups.push({ ids: normalized.slice(), color, label: String(label) });
  }
  applyElementStyles();
  return normalized;
}

function clearHighlights() {
  world.highlights.clear();
  world.highlightGroups = [];
  applyElementStyles();
}

function annotateElement(id, text) {
  if (!id) return null;
  if (text == null || text === "") world.annotations.delete(String(id));
  else world.annotations.set(String(id), String(text));
  drawCreasePattern();
  return { id: String(id), text: text == null ? null : String(text) };
}

function updateSurface(state) {
  const source = state.positions;
  let zMin = Infinity;
  let zMax = -Infinity;
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (let i = 2; i < source.length; i += 3) {
    xMin = Math.min(xMin, source[i - 2]);
    xMax = Math.max(xMax, source[i - 2]);
    yMin = Math.min(yMin, source[i - 1]);
    yMax = Math.max(yMax, source[i - 1]);
    zMin = Math.min(zMin, source[i]);
    zMax = Math.max(zMax, source[i]);
  }
  const sheetSpan = Math.max(xMax - xMin, yMax - yMin, 1.0e-9);
  const flatFaceFallback = zMax - zMin < Math.max(FLAT_Z_SPREAD_EPS, sheetSpan * 0.01);
  const positions = new Float32Array(state.triangles.length * 9);
  const colors = new Float32Array(positions.length);
  // ⑰ axial/residual are PER-NODE (one value per mesh vertex, from the worker's
  // nodeAxialStrain/nodeHingeResidualDeg arrays) so adjacent faces sharing a node
  // get the same corner color and THREE's per-triangle Gouraud interpolation
  // reads as one continuous gradient across the sheet — matching OS's smooth
  // vertex-color look. Every other view (energy/height/flat-fallback) stays
  // per-face flat, unchanged from before.
  const perNodeView = world.strainView === "axial" || world.strainView === "residual";
  const axialClip = perNodeView ? axialClipPct() : 0;
  const residualClip = perNodeView ? strainMaxDeg() : 0;
  // Shuto要望 (2026-07-09): "Flat faces" replaces the height/strain colormap with one
  // mono colour so it stops competing with the bar/edge colours. Highlight (marked)
  // lerp below still applies, so selection still reads on flat faces.
  // Also: in BAR strain view the signal lives on the bars, not the faces, so the faces
  // ALWAYS inherit the Face colour & opacity settings there (regardless of the Flat
  // faces toggle) — otherwise the height colormap competes with the bar-strain colours.
  // BUT axial/residual (perNodeView) colour the FACES by per-node strain — that IS the
  // view's signal — so flat must never override it there (Shuto 2026-07-09: flat-default
  // was washing out the axial/residual strain map).
  const useFlatFaces = !perNodeView && (Boolean(world.faceAppearance?.flat) || world.strainView === "bar");
  const faceFlatColor = useFlatFaces ? new THREE.Color(world.faceAppearance?.color || "#8a969e") : null;
  // Washi (和紙) look for the plain view — warm paper per-node, no colormap.
  const washiActive = !perNodeView && !useFlatFaces && washiIsActive();
  for (let faceIndex = 0; faceIndex < state.triangles.length; faceIndex += 1) {
    const face = state.triangles[faceIndex];
    const z = face.reduce((acc, node) => acc + source[3 * node + 2] / face.length, 0);
    const faceColor = perNodeView || washiActive
      ? null
      : world.energyMode
      ? colorByEnergy(state.energyDiagnostics?.faceValues?.[faceIndex] || 0, energyScaleMax(state))
      : (flatFaceFallback ? colorByFlatFace(face, source) : colorByHeight(z, zMin, zMax));
    const faceId = world.pattern?.faceIdByIndex.get(faceIndex) || canonicalFaceId(faceIndex);
    const marked = highlightColor(faceId);
    const blend = marked ? (world.selectedIds.has(faceId) ? 0.08 : 0.28) : null;
    const zLift = flatFaceFallback ? 2.0e-4 * (faceIndex / Math.max(state.triangles.length - 1, 1)) : 0;
    for (let corner = 0; corner < face.length; corner += 1) {
      const node = face[corner];
      let color;
      if (perNodeView && !faceFlatColor) {
        const raw = world.strainView === "axial"
          ? (state.nodeAxialStrain?.[node] || 0) * 100
          : (state.nodeHingeResidualDeg?.[node] || 0);
        color = colorByOS(raw, world.strainView === "axial" ? axialClip : residualClip);
      } else if (washiActive) {
        color = washiVertexColor(node);
      } else {
        color = faceFlatColor || faceColor;
      }
      if (marked) color = new THREE.Color(marked).lerp(color, blend);
      const offset = 9 * faceIndex + 3 * corner;
      positions[offset] = source[3 * node];
      positions[offset + 1] = source[3 * node + 1];
      positions[offset + 2] = source[3 * node + 2] + zLift;
      colors[offset] = color.r;
      colors[offset + 1] = color.g;
      colors[offset + 2] = color.b;
    }
  }
  surfaceGeometry.setIndex(null);
  surfaceGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  surfaceGeometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  // three@0.160 reuses an existing normal attribute in computeVertexNormals(),
  // even when a model reload replaced position with a different vertex count.
  // Loading a larger triangulation after a smaller one therefore left the normal
  // GPU buffer too short; Chrome rejected the surface draw while bars/nodes kept
  // rendering, which looked like all faces had disappeared until a page reload.
  // Keep the allocation on same-topology frames, but force a correctly sized
  // normal buffer whenever the triangle soup grows or shrinks.
  const positionAttribute = surfaceGeometry.getAttribute("position");
  const normalAttribute = surfaceGeometry.getAttribute("normal");
  if (normalAttribute && normalAttribute.count !== positionAttribute.count) {
    surfaceGeometry.deleteAttribute("normal");
  }
  surfaceGeometry.computeVertexNormals();
  surfaceGeometry.computeBoundingSphere();
  surfaceGeometry.computeBoundingBox();
  // Keep the surface material + backlight in sync with the active view (washi vs
  // colormap). Every appearance/view change funnels through updateSurface().
  applyWashiMode();
}

function updateLinePositions(lines, state) {
  for (const line of lines) {
    const segments = line.userData.segments;
    if (!segments) {
      const [a, b] = line.userData.edge;
      const p = line.geometry.attributes.position.array;
      p[0] = state.positions[3 * a];
      p[1] = state.positions[3 * a + 1];
      p[2] = state.positions[3 * a + 2];
      p[3] = state.positions[3 * b];
      p[4] = state.positions[3 * b + 1];
      p[5] = state.positions[3 * b + 2];
      line.geometry.attributes.position.needsUpdate = true;
      line.computeLineDistances();
      continue;
    }
    // Package B: line.geometry is a LineSegmentsGeometry now (Line2/LineSegments2)
    // — instanceStart/instanceEnd are two views (offsets 0/3) into ONE shared
    // InterleavedBuffer of stride 6, i.e. exactly this function's old flat `p` layout
    // (a.xyz, b.xyz per segment). Writing straight into that shared array and flagging
    // it dirty once is the same shape of update as before, just retargeted.
    const p = line.geometry.attributes.instanceStart.data.array;
    const d = line.userData.dashDistances;
    for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
      const [a, b] = segments[segmentIndex].edge;
      const offset = 6 * segmentIndex;
      const ax = state.positions[3 * a];
      const ay = state.positions[3 * a + 1];
      const az = state.positions[3 * a + 2];
      const bx = state.positions[3 * b];
      const by = state.positions[3 * b + 1];
      const bz = state.positions[3 * b + 2];
      p[offset] = ax;
      p[offset + 1] = ay;
      p[offset + 2] = az;
      p[offset + 3] = bx;
      p[offset + 4] = by;
      p[offset + 5] = bz;
      // Each crease restarts its own dash phase at 0 (matches the pre-Line2 behavior)
      // rather than accumulating distance across unrelated segments the way
      // LineSegments2#computeLineDistances() does for a connected polyline.
      if (d) {
        d[2 * segmentIndex] = 0;
        d[2 * segmentIndex + 1] = Math.hypot(bx - ax, by - ay, bz - az);
      }
    }
    line.geometry.attributes.instanceStart.data.needsUpdate = true;
    if (d && line.geometry.attributes.instanceDistanceStart) {
      line.geometry.attributes.instanceDistanceStart.data.needsUpdate = true;
    }
    line.geometry.computeBoundingSphere();
    line.geometry.computeBoundingBox();
  }
}

// Shuto要望 (2026-07-07): 3D counterpart of the CP node-coloring above. Full
// rebuild-on-call (like driveOverlayGroup/highlightOverlayGroup elsewhere in this
// file) rather than incremental updates — cheap at these vertex counts and keeps
// this in sync for free whenever updateNodes() runs (toggle flip, relax step,
// model reload, resize-driven rescale).
// Lazily-built soft circular alpha map so the halo reads as a glow/ring, not
// THREE.Points' default hard square sprite.
let foldabilityDotTexture = null;
function foldabilityDotMap() {
  if (foldabilityDotTexture) return foldabilityDotTexture;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.55, "rgba(255,255,255,0.65)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  foldabilityDotTexture = new THREE.CanvasTexture(canvas);
  return foldabilityDotTexture;
}

function foldabilityMarkerPointSize() {
  return (world.markerBaseSize || 0.066) * markerCameraDistanceScale() * 3.4;
}

function syncFoldabilityMarkerSize() {
  const size = foldabilityMarkerPointSize();
  for (const points of foldabilityGroup.children) {
    const materials = Array.isArray(points.material) ? points.material : [points.material];
    for (const material of materials) {
      if (!material?.isPointsMaterial) continue;
      material.size = size;
      material.needsUpdate = true;
    }
  }
}

function updateFoldabilityOverlay(state = world.state) {
  clearGroup(foldabilityGroup);
  // CoralOstwald訂正 (2026-07-07, msg 4264, retracting msg 4263's suppression):
  // Kawasaki/Maekawa stay meaningful at a welded seam — world.vertexDiagnostics
  // is now computed against flat (pre-weld) coordinates for welded models (see
  // patternWithFlatDevForDiagnostics()), so this halo is safe to show as-is.
  if (!world.foldabilityColoring || !state?.positions?.length || !world.pattern) return;
  const positions = [];
  const colors = [];
  const okColor = new THREE.Color(FOLDABILITY_OK_COLOR);
  const violationColor = new THREE.Color(FOLDABILITY_VIOLATION_COLOR);
  for (const diag of world.vertexDiagnostics || []) {
    const status = vertexFoldabilityStatus(diag);
    if (status === "na") continue;
    const node = world.pattern.nodeById.get(diag.id);
    const canonicalIndex = node?.canonical_index;
    if (!Number.isInteger(canonicalIndex)) continue;
    const offset = 3 * canonicalIndex;
    if (offset + 2 >= state.positions.length) continue;
    positions.push(state.positions[offset], state.positions[offset + 1], state.positions[offset + 2]);
    const color = status === "ok" ? okColor : violationColor;
    colors.push(color.r, color.g, color.b);
  }
  if (!positions.length) return;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  // BUGFIX (Shuto実機フィードバック 2026-07-07, regression on FTpoly7 — a
  // large-raw-coordinate imported model): this used to divide by world.scale,
  // copying the pin-axis-length convention (0.18/world.scale) — but that
  // convention exists to compensate root.scale for GEOMETRY whose own vertex
  // positions get multiplied by root.scale AND ALSO need a counter-scale baked
  // in first (pin axis endpoints, or the InstancedMesh markers' per-instance
  // handleScale=1/world.scale). THREE.Points' `size` uniform is completely
  // different: with sizeAttenuation it only scales with view-space depth
  // (camera distance), never with the object's own model-matrix scale — so
  // dividing by world.scale here was pure inflation with no compensating
  // multiply anywhere else. For a model with a large raw coordinate span
  // (world.scale is tiny after fitting), that turned a small halo into a blob
  // covering the whole viewport. markerBaseSize is ALREADY viewport-normalized
  // (autoMarkerBaseSize() multiplies by world.scale to get there) — using it
  // directly, unscaled, keeps the halo a fixed small multiple of the marker's
  // own on-screen radius for any model. PointsMaterial still has perspective
  // size attenuation, so the camera-distance factor matches the sphere markers.
  const material = new THREE.PointsMaterial({
    size: foldabilityMarkerPointSize(),
    map: foldabilityDotMap(),
    vertexColors: true,
    transparent: true,
    opacity: 0.85,
    depthTest: false,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const points = new THREE.Points(geometry, material);
  points.renderOrder = 18;
  points.frustumCulled = false;
  foldabilityGroup.add(points);
}

function updateNodes(state, options = {}) {
  if (options.rebuildFoldability !== false) updateFoldabilityOverlay(state);
  if (world.nodeBatch) {
    const batch = world.nodeBatch;
    const anchors = anchorByNode(state.anchors);
    const selectedNodes = new Set([...(state.selectedNodes || []), ...selectedCanonicalNodes()]);
    const nodeIds = batch.userData.nodeIds || [];
    for (let instance = 0; instance < nodeIds.length; instance += 1) {
      const node = nodeIds[instance];
      const active = state.selectedNode === node || selectedNodes.has(node);
      const anchor = anchors.get(node);
      const anchored = Boolean(anchor);
      batch.userData.anchored[instance] = anchored;
      const id = batch.userData.elementIds[instance];
      const marked = id ? highlightColor(id) : null;
      const lift = anchored ? 0.14 / Math.max(world.scale, 1.0e-6) : 0;
      const handleScale = markerCameraDistanceScale() / Math.max(world.scale, 1.0e-6);
      const visible = anchored ? world.pinVisible : world.sphereVisible;
      // ⑲: widen the size gap between a regular node (0.7x, was 1x) and a pin
      // (1.4x, was 1.25x), a 2x ratio — this is the PRIMARY pin/regular
      // distinction now (see makeNodeBatch()'s comment: instance color does
      // not currently render), backed up by the axis-constraint lines.
      const markerScale = visible ? handleScale * (marked ? 1.9 : (active ? 1.65 : (anchored ? 1.4 : 0.7))) : 0;
      nodeBatchPositionScratch.set(
        state.positions[3 * node],
        state.positions[3 * node + 1],
        state.positions[3 * node + 2] + lift
      );
      nodeBatchScaleScratch.setScalar(markerScale);
      nodeBatchMatrixScratch.compose(nodeBatchPositionScratch, nodeBatchQuaternionScratch, nodeBatchScaleScratch);
      batch.setMatrixAt(instance, nodeBatchMatrixScratch);
      // ⑲: written correctly (regular=muted gray 0x8a939a, pins=pinColor's
      // blue/green/yellow) but currently NOT visible on screen — see the
      // instanceColor limitation documented in makeNodeBatch(). Left in place
      // so the hue distinction activates for free if that gets fixed upstream.
      nodeBatchColorScratch.set(marked || (active ? 0x48d2b6 : (anchored ? pinColor(anchor.axes) : 0x8a939a)));
      batch.setColorAt(instance, nodeBatchColorScratch);
    }
    batch.instanceMatrix.needsUpdate = true;
    if (batch.instanceColor) batch.instanceColor.needsUpdate = true;
    batch.visible = nodeIds.some((_, index) => batch.userData.anchored[index] ? world.pinVisible : world.sphereVisible);
    if (typeof batch.computeBoundingSphere === "function") batch.computeBoundingSphere();
    return;
  }
  const anchors = anchorByNode(state.anchors);
  const selectedNodes = new Set([...(state.selectedNodes || []), ...selectedCanonicalNodes()]);
  for (const marker of world.nodes) {
    const node = marker.userData.node;
    const active = state.selectedNode === node || selectedNodes.has(node);
    const anchor = anchors.get(node);
    const anchored = Boolean(anchor);
    const id = marker.userData.elementId;
    const marked = id ? highlightColor(id) : null;
    const lift = anchored ? 0.14 / Math.max(world.scale, 1.0e-6) : 0;
    const handleScale = markerCameraDistanceScale() / Math.max(world.scale, 1.0e-6);
    marker.position.set(state.positions[3 * node], state.positions[3 * node + 1], state.positions[3 * node + 2] + lift);
    if (anchored) marker.quaternion.copy(camera.quaternion);
    marker.scale.setScalar(handleScale * (marked ? 1.9 : (active ? 1.65 : (anchored ? 1.25 : 1))));
    marker.material.color.set(marked || (active ? 0x48d2b6 : (anchored ? pinColor(anchor.axes) : 0xeef2f4)));
  }
}

function driveEdgeCanonicalPair(edge) {
  if (Array.isArray(edge?.canonical) && edge.canonical.length >= 2) {
    const pair = edge.canonical.slice(0, 2).map(Number);
    if (pair.every(Number.isInteger)) return pair;
  }
  const pair = (edge?.vertices || [])
    .slice(0, 2)
    .map((id) => world.pattern?.nodeById.get(String(id))?.canonical_index)
    .map(Number);
  return pair.length >= 2 && pair.every(Number.isInteger) ? pair : null;
}

function driveEdgeEndpointVectors(edge, state = world.state) {
  const pair = driveEdgeCanonicalPair(edge);
  if (!pair || !state?.positions?.length) return null;
  const [a, b] = pair;
  if ((Math.max(a, b) + 1) * 3 > state.positions.length) return null;
  return [
    new THREE.Vector3(state.positions[3 * a], state.positions[3 * a + 1], state.positions[3 * a + 2]),
    new THREE.Vector3(state.positions[3 * b], state.positions[3 * b + 1], state.positions[3 * b + 2]),
  ];
}

// ⑫ 共同注視 (A): full text, never sliced — the old fixed 384px canvas +
// .slice(0,24) truncated "hover canonical-edge:83,139" to "hover canonical-
// edge:83," (dropping "139"), which is exactly the confusion that made Shuto
// and the parent AI unable to agree on which edge they meant.
//
// Package A rewrite (Shuto実機フィードバック 2026-07-07): this used to rasterize
// text onto a THREE.CanvasTexture Sprite, whose scale lived in MODEL-space units
// (see the old scaleLabelSprite helper) — so a dolly-zoom made the chip balloon,
// and the raster texture went visibly blurry when the camera got close. A
// CSS2DObject wrapping a real DOM element renders actual (crisp, GPU-native) text
// at a fixed CSS-pixel size regardless of camera distance — no rasterizing, no
// scaling math, no blur — and its CSS background can stay translucent so the
// geometry behind it doesn't fully disappear the way the old opaque canvas quad
// did. `variant` distinguishes hover (thin border, translucent — transient) from
// drive/highlight (solid border, opaque — persistent), same as before.
function makeDriveEdgeLabel(text, color = "#d8c690", variant = "drive") {
  const el = document.createElement("div");
  el.className = `edge-label edge-label--${variant === "hover" ? "hover" : "drive"}`;
  el.style.setProperty("--edge-label-color", color);
  el.textContent = String(text ?? "");
  const label = new CSS2DObject(el);
  label.center.set(0.5, 0.5);
  return label;
}

// BUGFIX (Shuto実機フィードバック, urgent, ②): this used to ALSO draw a colored
// THREE.Line tracing the whole edge, offset slightly in z. But the active/hover
// drive edge's real mesh line is ALREADY recolored teal/amber by
// driveHighlightColor() in applyElementStyles() — so selecting a crease produced
// two parallel teal lines (the real hinge segment + this redundant overlay trace).
// Now this only adds a small offset chip + a short leader line UP to it (not
// along the edge), matching the "小さく・端に・leader line" spec instead of
// duplicating the edge's own coloring.
// Shared by every 3D floating chip (drive/hover edge, and — Shuto直接要望 2026-07-07,
// unifying the design language across selection types — plain face/node selection
// too): a short leader line from `origin` up to an offset anchor, plus the label
// chip itself. `offsetIndex` staggers multiple simultaneous chips (active edge,
// hovered edge, selected face/node) so they don't stack on top of each other.
function addLabelOverlayAtPoint(origin, label, colorHex, offsetIndex = 0, variant = "drive") {
  const unitScale = 1 / Math.max(world.scale, 1.0e-6);
  const anchor = origin.clone();
  anchor.z += (0.14 + 0.10 * offsetIndex) * unitScale;

  // Short leader line from the origin up to the chip — hover is thin/faint
  // ("transient"), drive/selected is a touch bolder ("persistent"), per spec.
  const color = new THREE.Color(colorHex);
  const geometry = new THREE.BufferGeometry().setFromPoints([origin, anchor]);
  const material = new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity: variant === "hover" ? 0.45 : 0.85,
    depthTest: false,
    depthWrite: false,
  });
  const leader = new THREE.Line(geometry, material);
  leader.renderOrder = 34 + offsetIndex;
  driveOverlayGroup.add(leader);

  const labelObj = makeDriveEdgeLabel(label, colorHex, variant);
  labelObj.position.copy(anchor);
  labelObj.position.z += 0.05 * unitScale;
  driveOverlayGroup.add(labelObj);
  return true;
}

function addDriveEdgeOverlay(edgeId, label, colorHex, offsetIndex = 0, variant = "drive") {
  const edge = selectionEdge(edgeId);
  const points = driveEdgeEndpointVectors(edge);
  if (!edge || !points) return false;
  const [a, b] = points;
  const mid = a.clone().add(b).multiplyScalar(0.5);
  return addLabelOverlayAtPoint(mid, label, colorHex, offsetIndex, variant);
}

// Shuto直接要望 (2026-07-07): face/node selection used to get color-only feedback
// (highlightColor's fill/line tint) with no floating chip — only creases had one.
// Same chip, same leader line, same translucent CSS2D language as the edge chips;
// just resolves its anchor point via localPointForSelectionId() (node position /
// face centroid) instead of an edge midpoint.
function addElementLabelOverlay(id, colorHex, offsetIndex = 0, variant = "drive") {
  const point = localPointForSelectionId(id);
  if (!point) return false;
  const origin = new THREE.Vector3(point[0], point[1], point[2]);
  // Shuto実機フィードバック (2026-07-07): multi-selecting several M/V creases now
  // shows a chip for each (see the loop in renderDriveEdgeOverlay), but every one
  // EXCEPT the single "active" drive-target crease was passing this function
  // just {id, role} — canonicalGazeLabel then had no assignment to react to, so
  // it silently dropped the "· M -84.6° ✓" segment and printed the bare id only.
  // A crease (M/V) always gets the live gaze info now, same as the drive chip;
  // non-drive edges (boundary/facet) still get their role ("E1,7 · facet").
  const edge = typeof id === "string" && id.startsWith("canonical-edge:") ? selectionEdge(id) : null;
  const info = edge?.assignment === "M" || edge?.assignment === "V"
    ? driveEdgeGazeInfo(id)
    : { id, role: edge?.role };
  const label = canonicalGazeLabel(info);
  return addLabelOverlayAtPoint(origin, label, colorHex, offsetIndex, variant);
}

// Hover/drive gaze info for an edge id, in the shared canonicalGazeLabel() shape.
//
// BUGFIX (Shuto実機フィードバック 2026-07-06, urgent): the earlier version matched
// ANY hinge sharing this canonical edge key, including facet_bend (face-diagonal
// bending) hinges — which can coincidentally share a canonical edge key with the
// real crease hinge in compliant/imported meshes, and sit near-flat (thetaDeg≈0).
// That's exactly what produced "M +0.0° smoothed" on an edge that was really at
// -117.2°: it was reading the wrong hinge, not a stale one. Filter to kind==="crease"
// (matches playground_export.js::edgeStateRows' same filter) and, since a compliant
// strip can split one canonical edge into multiple crease-hinge segments, average
// thetaDeg across all matches — same convention as scripts/twin_rec_analyze.py's
// crease_angles() (np.mean over segments).
function driveEdgeGazeInfo(edgeId) {
  const edge = selectionEdge(edgeId);
  const pair = edge?.canonical?.length >= 2 ? [Number(edge.canonical[0]), Number(edge.canonical[1])] : null;
  const targetKey = pair && pair.every(Number.isInteger) ? edgeKey(pair[0], pair[1]) : null;
  const matches = targetKey
    ? (world.state?.hinges || []).filter((row) => (
        row.kind !== "facet_bend" && Array.isArray(row.edge) && edgeKey(row.edge[0], row.edge[1]) === targetKey
      ))
    : [];
  const angles = matches.map((row) => Number(row.thetaDeg)).filter(Number.isFinite);
  const currentDihedralDeg = angles.length ? angles.reduce((sum, a) => sum + a, 0) / angles.length : undefined;
  return {
    id: edgeId,
    assignment: edge?.assignment,
    role: edge?.role,
    currentDihedralDeg,
  };
}

function renderDriveEdgeOverlay() {
  clearGroup(driveOverlayGroup);
  if (!world.state || !world.pattern) return;
  const active = activeDriveEdgeId();
  const hovered = world.hoverId && isDriveEdgeId(world.hoverId) ? world.hoverId : null;
  let count = 0;
  if (active) {
    // ⑫ 共同注視 (A): full canonical id + role/assignment + live angle, never
    // sliced — see makeDriveEdgeSprite for why the old slice(0,24) was a bug.
    if (addDriveEdgeOverlay(active, canonicalGazeLabel(driveEdgeGazeInfo(active)), "#d8c690", count, "drive")) count += 1;
  }
  if (hovered && hovered !== active) {
    if (addDriveEdgeOverlay(hovered, canonicalGazeLabel(driveEdgeGazeInfo(hovered)), "#c8d8e8", count, "hover")) count += 1;
  }
  // Shuto直接要望 (2026-07-07): unify the design language — every selected/hovered
  // face, node, or non-drive edge (boundary, or a facet-bend diagonal — the
  // latter selectable since injectFacetHingeEdges) gets the same floating chip a
  // selected/hovered crease does, using the same orange/magenta the rest of the
  // app already uses for "selected"/"hovered" (see highlightColor()) rather than
  // the drive-specific teal/amber, so it reads as the same selection language,
  // not a crease-only one.
  //
  // BUGFIX (Shuto実機フィードバック 2026-07-07): this used to read only
  // world.selectedId — the single MOST RECENT pick — so multi-selecting several
  // edges showed a chip for just the last one. world.selectedIds is the actual
  // full multi-selection set; loop it so every selected element gets its chip
  // (the drive/active crease is skipped here since it already got its own teal
  // chip above — no double chip on the same element).
  const isSelectableElement = (id) => typeof id === "string"
    && (id.startsWith("canonical-face:") || id.startsWith("canonical-node:") || id.startsWith("canonical-edge:"));
  // Shuto直接要望 (2026-07-07): the selection chip is one flat orange regardless
  // of M vs V, while every OTHER surface in this app (3D fat-lines, CP 2D lines,
  // the hud legend swatch) already color M red / V blue via --mountain/--valley.
  // Match that existing language instead of introducing a third color scheme —
  // face/node/boundary/facet selections keep the plain orange.
  const chipColorFor = (id) => {
    const edge = id.startsWith("canonical-edge:") ? selectionEdge(id) : null;
    if (edge?.assignment === "M") return cssColor("--mountain");
    if (edge?.assignment === "V") return cssColor("--valley");
    return "#FF5F1F";
  };
  for (const id of world.selectedIds) {
    // Skip only the ONE edge already shown as the teal "driving this" chip
    // above — every other selected element (including OTHER selected creases:
    // multi-selecting several M/V edges no longer hides all but the last) gets
    // its own selection chip, colored to match the M/V language when applicable.
    if (id === active || !isSelectableElement(id)) continue;
    if (addElementLabelOverlay(id, chipColorFor(id), count, "drive")) count += 1;
  }
  if (isSelectableElement(world.hoverId) && !world.selectedIds.has(world.hoverId) && world.hoverId !== active && !isDriveEdgeId(world.hoverId)) {
    addElementLabelOverlay(world.hoverId, "#FF44CC", count, "hover");
  }
}

// ⑫ 共同注視 (C): render ONE floating chip per highlight() call — this is the
// "AI points, human sees a glowing label" half. The element's own color (bar/
// hinge/node/face) is already driven by highlightColor() in applyElementStyles;
// this only adds the text tag, at the group's centroid (R2: one chip per CALL,
// not one per id — see world.highlightGroups / setHighlights).
function renderHighlightLabelOverlay() {
  clearGroup(highlightOverlayGroup);
  if (!world.state || !world.highlightGroups.length) return;
  const unitScale = 1 / Math.max(world.scale, 1.0e-6);
  for (const group of world.highlightGroups) {
    const points = group.ids.map((id) => localPointForSelectionId(id)).filter(Boolean);
    if (!points.length) continue;
    const cx = points.reduce((sum, p) => sum + p[0], 0) / points.length;
    const cy = points.reduce((sum, p) => sum + p[1], 0) / points.length;
    const cz = points.reduce((sum, p) => sum + p[2], 0) / points.length;
    const labelObj = makeDriveEdgeLabel(group.label, group.color, "drive");
    labelObj.position.set(cx, cy, cz + 0.16 * unitScale);
    highlightOverlayGroup.add(labelObj);
  }
}

function applyElementStyles() {
  // Shuto要望 (2026-07-09): in "bar strain" view, let the axial-bar strain ALSO recolor
  // the M/V crease lines (which render as hinge segments — otherwise they keep their
  // red/blue and hide the strain field under the thickest lines in the scene). Precompute
  // edgeKey -> bar strain % once per frame (O(bars)) so the per-hinge lookup below is
  // O(1) rather than O(bars) per hinge. Any hinge whose edge has no axial bar (rare)
  // falls through to its normal M/V colour.
  const barViewOn = world.strainView === "bar";
  const barStrainByEdge = barViewOn ? new Map() : null;
  if (barViewOn) {
    for (const bar of (world.state?.energyDiagnostics?.bars || [])) {
      const e = bar.edge;
      const rest = Number(bar.restLength);
      if (!e || !(rest > 1e-12)) continue;
      barStrainByEdge.set(edgeKey(e[0], e[1]), (100 * Math.abs(Number(bar.length) - rest)) / rest);
    }
  }
  const hingeBarStrainColor = (edge) => {
    if (!barViewOn || !edge || !barStrainByEdge) return null;
    const s = barStrainByEdge.get(edgeKey(edge[0], edge[1]));
    return s == null ? null : colorByOS(s, barClipPct());
  };
  // Shuto要望 (2026-07-09): Differential analyzer colours the 3D crease lines by Δθ vs the
  // marked reference too (same map/colours as the CP), so the change distribution reads on
  // the folded form. Precomputed once (O(creases)).
  const diffOn = Boolean(world.diff?.active);
  const diffByEdge = diffOn ? diffDeltaByEdge() : null;
  const hingeDiffColor = (edge) => {
    if (!diffByEdge || !edge) return null;
    const d = diffByEdge.get(edgeKey(edge[0], edge[1]));
    return d == null ? null : colorByDiff(d);
  };
  for (const line of [...world.bars, ...world.hinges]) {
    const segments = line.userData.segments;
    if (segments) {
      // Package B: colors live in instanceColorStart/End (rgb, LineSegmentsGeometry's
      // own attribute), opacity in the custom instanceAlphaStart/End pair (see
      // makeBatchedLineMaterial's onBeforeCompile) since Line2 has no native per-vertex
      // alpha. Both share one InterleavedBuffer per segment-endpoint, same as before.
      const colors = line.geometry.attributes.instanceColorStart.data.array;
      const alphas = line.geometry.attributes.instanceAlphaStart.data.array;
      for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
        const segment = segments[segmentIndex];
        const id = segment.elementId;
        const marked = id ? highlightColor(id) : null;
        const energyValue = lineEnergyValue(segment);
        const energyColor = world.energyMode ? colorByEnergy(energyValue) : null;
        // msg 4262: "bar strain (%)" view — colors each bar LINE by its OWN
        // length-vs-restLength strain (lineBarStrainPct), unlike axial (per-node
        // max-aggregated, hides a single stretched bar behind relaxed neighbors).
        // Hinges have no bar strain; they keep their normal color in this view.
        const barStrainColor = barViewOn
          ? (segment.energyKind === "bar"
            ? colorByOS(lineBarStrainPct(segment), barClipPct())
            : hingeBarStrainColor(segment.edge))
          : null;
        // Residual-based opacity fade is a residual/axial-view cue; in bar view the M/V
        // lines carry the bar-strain COLOUR, so keep them at full baseOpacity there or the
        // fade would dim the very creases we just recoloured (Shuto, 2026-07-09).
        const strainOpacity = world.strainMode && barViewOn === false && segment.energyKind === "hinge"
          ? 0.22 + 0.78 * Math.min(1, (world.state?.hinges?.[segment.energyIndex]?.residualAbsDeg || 0) / strainMaxDeg())
          : null;
        const diffColor = diffOn && segment.energyKind === "hinge" ? hingeDiffColor(segment.edge) : null;
        const colorValue = marked || diffColor || energyColor || barStrainColor || segment.baseColor || 0xaeb8be;
        if (colorValue?.isColor) lineBatchColorScratch.copy(colorValue);
        else lineBatchColorScratch.set(colorValue);
        const opacity = marked ? 1 : (world.energyMode ? 0.30 + 0.70 * energyU(energyValue) : (strainOpacity ?? segment.baseOpacity ?? 0.9));
        const colorOffset = 6 * segmentIndex;
        const alphaOffset = 2 * segmentIndex;
        for (let vertex = 0; vertex < 2; vertex += 1) {
          const vOffset = colorOffset + 3 * vertex;
          colors[vOffset] = lineBatchColorScratch.r;
          colors[vOffset + 1] = lineBatchColorScratch.g;
          colors[vOffset + 2] = lineBatchColorScratch.b;
          alphas[alphaOffset + vertex] = opacity;
        }
      }
      line.geometry.attributes.instanceColorStart.data.needsUpdate = true;
      line.geometry.attributes.instanceAlphaStart.data.needsUpdate = true;
      continue;
    }
    const id = line.userData.elementId;
    const marked = id ? highlightColor(id) : null;
    const energyValue = lineEnergyValue(line);
    const energyColor = world.energyMode ? colorByEnergy(energyValue) : null;
    const barStrainColor = barViewOn
      ? (line.userData.energyKind === "bar"
        ? colorByOS(lineBarStrainPct(line), barClipPct())
        : hingeBarStrainColor(line.userData.edge))
      : null;
    const strainOpacity = world.strainMode && barViewOn === false && line.userData.energyKind === "hinge"
      ? 0.22 + 0.78 * Math.min(1, (world.state?.hinges?.[line.userData.energyIndex]?.residualAbsDeg || 0) / strainMaxDeg())
      : null;
    const diffColor = diffOn && line.userData.energyKind === "hinge" ? hingeDiffColor(line.userData.edge) : null;
    line.material.color.set(marked || diffColor || energyColor || barStrainColor || line.userData.baseColor || 0xaeb8be);
    line.material.opacity = marked ? 1 : (world.energyMode ? 0.30 + 0.70 * energyU(energyValue) : (strainOpacity ?? line.userData.baseOpacity ?? 0.9));
    line.material.linewidth = marked ? 3 : (world.energyMode && energyValue > 0 ? 2 : 1);
    line.material.needsUpdate = true;
  }
  if (!world.state) {
    renderDriveEdgeOverlay();
    renderHighlightLabelOverlay();
    drawCreasePattern();
    requestRender("visuals");
    return;
  }
  updateSurface(world.state);
  updateNodes(world.state);
  renderDriveEdgeOverlay();
  renderHighlightLabelOverlay();
  drawCreasePattern();
  // R (Shuto実機フィードバック 2026-07-06 バグ報告): the right-panel "selected"
  // readout (#driveEdgeCurrent) previously only refreshed on selection/hover
  // CHANGE events, not on every relax step — so its live angle+badge froze at
  // whatever it was when you selected the crease. applyElementStyles() already
  // runs on every world.state update (every relax step), so hooking the sync
  // here — not just the selection-change call sites — makes the readout track
  // live, the same cadence as the 3D chip.
  if (typeof syncDriveEdgeListState === "function") syncDriveEdgeListState();
  requestRender("visuals");
}

function renderBatchStats(state = world.state) {
  const lineBatches = world.lineBatches.map((batch) => {
    const segments = batch.userData.segments || [];
    const attributes = batch.geometry.attributes || {};
    return {
      style: batch.userData.batchStyle,
      segments: segments.length,
      mappedElements: segments.filter((segment) => segment.elementId).length,
      positionVertices: attributes.instanceStart
        ? attributes.instanceStart.count * 2
        : (attributes.position?.count || 0),
      colorVertices: attributes.instanceColorStart
        ? attributes.instanceColorStart.count * 2
        : (attributes.color?.count || 0),
      lineDistanceVertices: attributes.instanceDistanceStart
        ? attributes.instanceDistanceStart.count * 2
        : (attributes.lineDistance?.count || 0),
    };
  });
  const nodeIds = world.nodeBatch?.userData?.nodeIds || [];
  return {
    lineBatchCount: world.lineBatches.length,
    lineBatches,
    totalLineSegments: lineBatches.reduce((acc, batch) => acc + batch.segments, 0),
    expectedLineSegments: (state?.bars?.length || 0) + (state?.hinges?.length || 0),
    nodeBatchCount: world.nodeBatch ? 1 : 0,
    nodeInstances: nodeIds.length,
    expectedNodes: state?.internalNodes?.length || 0,
    rendererCalls: renderer.info.render.calls,
  };
}

function assertRenderBatchIntegrity(state = world.state) {
  const stats = renderBatchStats(state);
  const errors = [];
  if (stats.totalLineSegments !== stats.expectedLineSegments) {
    errors.push(`line segments ${stats.totalLineSegments} != expected ${stats.expectedLineSegments}`);
  }
  for (const batch of stats.lineBatches) {
    if (batch.positionVertices !== batch.segments * 2) errors.push(`${batch.style} position vertices mismatch`);
    if (batch.colorVertices !== batch.segments * 2) errors.push(`${batch.style} color vertices mismatch`);
    if ((batch.style === "valley" || batch.style === "facet") && batch.lineDistanceVertices !== batch.segments * 2) {
      errors.push(`${batch.style} lineDistance vertices mismatch`);
    }
  }
  const renderedSegments = new Map();
  for (const batch of world.lineBatches) {
    const style = batch.userData.batchStyle;
    for (const segment of batch.userData.segments || []) {
      const key = `${segment.energyKind}:${segment.energyIndex}`;
      if (renderedSegments.has(key)) errors.push(`duplicate rendered ${key}`);
      renderedSegments.set(key, { edge: segment.edge, style });
    }
  }
  for (const [index, bar] of (state?.bars || []).entries()) {
    const key = `bar:${index}`;
    const rendered = renderedSegments.get(key);
    if (!rendered) errors.push(`missing rendered ${key}`);
    else if (rendered.style !== "solid" || rendered.edge?.[0] !== bar.i || rendered.edge?.[1] !== bar.j) {
      errors.push(`${key} topology/style mismatch`);
    }
  }
  for (const [index, hinge] of (state?.hinges || []).entries()) {
    const key = `hinge:${index}`;
    const rendered = renderedSegments.get(key);
    const expectedStyle = lineBatchStyleForHinge(hinge);
    if (!rendered) errors.push(`missing rendered ${key}`);
    else if (rendered.style !== expectedStyle
      || rendered.edge?.[0] !== hinge.edge?.[0]
      || rendered.edge?.[1] !== hinge.edge?.[1]) {
      errors.push(`${key} topology/style mismatch`);
    }
  }
  if (stats.nodeInstances !== stats.expectedNodes) {
    errors.push(`node instances ${stats.nodeInstances} != expected ${stats.expectedNodes}`);
  }
  if (errors.length) throw new Error(`render batch integrity failed: ${errors.join("; ")}`);
  return stats;
}

function idleLoopStats() {
  const renderInfo = renderer.info.render;
  const relax = relaxStallObservation();
  return {
    settled: Boolean(world.settled),
    stableFrames: world.settleStableFrames,
    lastMaxDelta: Number.isFinite(world.settleLastMaxDelta) ? world.settleLastMaxDelta : null,
    lastGradient: relax.lastGradient,
    stalled: relax.stalled,
    stallReason: relax.stallReason,
    relaxDriver: relax.relaxDriver,
    reason: world.settleLastReason,
    pending: Boolean(world.pending),
    dragging: Boolean(world.dragging),
    snapActive: Boolean(world.snapActive),
    nodeHold: Boolean(world.nodeHold),
    foldWeldActive: Boolean(world.foldWeldActive),
    stepPosts: world.stepPosts,
    workerPosts: world.workerPosts,
    selfIntersectionChecks: world.selfIntersectionsRequestId,
    liveFold: world.liveFoldController ? {
      active: world.liveFoldController.isActive,
      releasing: Boolean(world.liveFoldController.releasing),
      stepping: world.liveFoldController.isStepping,
      frameCount: world.liveFoldController.frameCount,
      committed: world.liveFoldController.lastCommit != null,
    } : null,
    render: {
      dirty: Boolean(world.renderDirty),
      dirtyReason: world.renderDirtyReason,
      frames: world.renderFrames,
      skippedFrames: world.skippedRenderFrames,
      pixelRatio: renderer.getPixelRatio(),
      calls: renderInfo.calls,
      triangles: renderInfo.triangles,
      lines: renderInfo.lines,
      points: renderInfo.points,
    },
  };
}

window.__origamiRenderBatchStats = renderBatchStats;
window.__origamiAssertRenderBatchIntegrity = assertRenderBatchIntegrity;
window.__origamiIdleStats = idleLoopStats;
window.__origamiRelaxStallObservation = relaxStallObservation;

function testGateSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

function testFoldStateSummary(extra = {}) {
  const state = world.state;
  return {
    fp: Number(inputs.fold.value),
    strain: state?.maxFaceStrain ?? null,
    maxFaceStrain: state?.maxFaceStrain ?? null,
    maxCreaseResidual: state?.maxCreaseResidual ?? null,
    maxFacetBend: state?.maxFacetBend ?? null,
    maxBarStrain: state?.integrity?.max_bar_strain ?? null,
    energy: state?.energy ?? null,
    gradientNorm: state?.gradientNorm ?? null,
    converged: state ? (state.success !== false) : null,
    pending: Boolean(world.pending),
    settled: Boolean(world.settled),
    positionsFinite: (Array.isArray(world.positions) || ArrayBuffer.isView(world.positions))
      ? Array.from(world.positions).every((value) => Number.isFinite(Number(value)))
      : false,
    nodeCount: (Array.isArray(world.positions) || ArrayBuffer.isView(world.positions)) ? world.positions.length / 3 : 0,
    renderFrames: world.renderFrames,
    renderCalls: renderer.info.render.calls,
    osLiveFold: world.osLiveFoldDiagnostics || null,
    osLiveFoldError: world.osLiveFoldError || null,
    osLiveFoldPending: Boolean(world.liveFoldPending || world.liveFoldCommitPending),
    ...extra,
  };
}

async function testFoldStep(options = {}) {
  const maxMs = Math.max(0, Math.min(1000, Number(options.maxMs ?? 120)));
  const waitMs = Math.max(4, Math.min(50, Number(options.waitMs ?? 16)));
  const start = performance.now();
  let commandsPosted = 0;
  let targetApplied = false;

  world.manualRelaxDepth += 1;
  updateRelaxStallBadge();
  try {
    if (!world.pending && options.fp != null) {
      const fp = Math.max(0, Math.min(1, Number(options.fp)));
      const patch = { foldProgress: fp };
      if (Number.isFinite(Number(options.iterationsPerStep))) {
        patch.iterationsPerStep = Math.max(1, Math.min(40, Math.floor(Number(options.iterationsPerStep))));
      }
      applyParams(patch);
      commandsPosted += 1;
      targetApplied = true;
    } else if (!world.pending && world.state && !world.settled) {
      postStep();
      commandsPosted += 1;
    }

    while (performance.now() - start < maxMs) {
      if (!world.pending && world.state && !world.settled) {
        postStep();
        commandsPosted += 1;
      }
      if (!world.pending && world.state && world.settled) break;
      const remaining = maxMs - (performance.now() - start);
      if (remaining <= 0) break;
      await testGateSleep(Math.min(waitMs, remaining));
    }

    return testFoldStateSummary({
      targetApplied,
      commandsPosted,
      elapsedMs: performance.now() - start,
      maxMs,
      idle: idleLoopStats(),
    });
  } finally {
    world.manualRelaxDepth = Math.max(0, world.manualRelaxDepth - 1);
    updateRelaxStallBadge();
  }
}

async function testDriveOsFold(fp, options = {}) {
  const start = performance.now();
  const target = normalizeFoldProgress(fp ?? inputs.fold.value);
  const steps = Math.max(1, Math.min(300, Math.floor(Number(options.steps ?? OS_LIVE_PREVIEW_SUBSTEPS) || OS_LIVE_PREVIEW_SUBSTEPS)));
  inputs.fold.value = String(target);
  syncFoldDepthFromSlider();
  const gate = osLiveGateDecision("progress", "testDriveOsFold");
  osLiveLog("gate", gate);
  const iframeCountBefore = document.querySelectorAll("iframe").length;
  if (!gate.decision) {
    return {
      gateEngaged: false,
      gateReason: gate.reason,
      iframeCreated: false,
      iframeCount: iframeCountBefore,
      osMaxStretch: null,
      finite: Array.from(world.positions || []).every((value) => Number.isFinite(Number(value))),
      osLiveFoldError: world.osLiveFoldError || null,
      elapsedMs: performance.now() - start,
    };
  }
  const requestId = `os-live-fold-test-${++world.osLiveFoldTestRequestId}`;
  world.liveFoldLatestRequestId = requestId;
  world.liveFoldPending = true;
  world.pending = true;
  try {
    const result = await driveOsLiveFoldFrame({
      requestId,
      targetFraction: target,
      maxSubsteps: steps,
      releasing: false,
    });
    const diagnostics = result?.diagnostics || world.osLiveFoldDiagnostics || {};
    const iframeCount = document.querySelectorAll("iframe").length;
    const finite = Array.from(world.positions || []).every((value) => Number.isFinite(Number(value)));
    return {
      gateEngaged: true,
      gateReason: gate.reason,
      iframeCreated: iframeCount > iframeCountBefore,
      iframeCount,
      osMaxStretch: diagnostics.maxStretch ?? null,
      appliedBbox: osAppliedFrameBbox(),
      frameScale: diagnostics.frameScale ?? null,
      frameResidRMS: diagnostics.frameResidRMS ?? null,
      finite,
      osLiveFoldError: world.osLiveFoldError || null,
      diagnostics,
      elapsedMs: performance.now() - start,
    };
  } catch (error) {
    const failure = setOsLiveFoldError(error, `testDriveOsFold:${requestId}`);
    const iframeCount = document.querySelectorAll("iframe").length;
    return {
      gateEngaged: true,
      gateReason: gate.reason,
      iframeCreated: iframeCount > iframeCountBefore,
      iframeCount,
      osMaxStretch: null,
      finite: Array.from(world.positions || []).every((value) => Number.isFinite(Number(value))),
      osLiveFoldError: failure,
      elapsedMs: performance.now() - start,
    };
  } finally {
    world.liveFoldPending = false;
    world.pending = false;
  }
}

function testRenderPNG(options = {}) {
  resize();
  controls.update();
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
  renderAxisGizmo();
  world.renderDirty = false;
  world.renderFrames += 1;
  world.lastRenderTs = performance.now();
  const type = options.type === "image/jpeg" ? "image/jpeg" : "image/png";
  if (type === "image/jpeg") return canvas.toDataURL(type, Number(options.quality ?? 0.7));
  return canvas.toDataURL("image/png");
}

// Local (pre-root-matrix) [x,y,z] for a canonical node/edge/face selection id.
// Shared by projectElementClientPoint (client-space, for DOM overlays) and the
// highlight sprite overlay (root-local space, for scene-space THREE sprites).
function localPointForSelectionId(id) {
  const cleanId = id == null ? "" : String(id);
  if (!cleanId || !world.positions?.length) return null;
  let point = null;
  const node = selectionNode(cleanId);
  if (node && Number.isInteger(node.canonical_index)) {
    const runtimeNodes = runtimeNodesForSelectionId(cleanId);
    const runtimeNode = runtimeNodes.length ? runtimeNodes[0] : node.canonical_index;
    const offset = 3 * runtimeNode;
    point = [world.positions[offset], world.positions[offset + 1], world.positions[offset + 2]];
  }
  const edge = point ? null : selectionEdge(cleanId);
  if (edge?.canonical?.length >= 2) {
    const a = Number(edge.canonical[0]);
    const b = Number(edge.canonical[1]);
    point = [0, 1, 2].map((axis) => (world.positions[3 * a + axis] + world.positions[3 * b + axis]) / 2);
  }
  const face = point ? null : selectionFace(cleanId);
  if (face?.canonical?.length) {
    point = [0, 0, 0];
    for (const raw of face.canonical) {
      const n = Number(raw);
      for (let axis = 0; axis < 3; axis += 1) point[axis] += world.positions[3 * n + axis] || 0;
    }
    point = point.map((value) => value / face.canonical.length);
  }
  return point;
}

function projectElementClientPoint(id) {
  const point = localPointForSelectionId(id);
  if (!point) return null;
  root.updateWorldMatrix(true, false);
  const projected = new THREE.Vector3(point[0], point[1], point[2]).applyMatrix4(root.matrixWorld).project(camera);
  const rect = canvas.getBoundingClientRect();
  return {
    x: rect.left + (projected.x * 0.5 + 0.5) * rect.width,
    y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
  };
}

function projectCreasePatternClientPoint(id) {
  const cleanId = id == null ? "" : String(id);
  if (!cleanId || !world.cpView) return null;
  // The visible CP can be the projected pre-weld read model rather than the live
  // welded pattern. Resolve every target against exactly what draw/cpHit use.
  const pattern = currentCpReadModel().pattern;
  if (!pattern) return null;
  let points = [];
  const node = pattern.nodeById.get(cleanId);
  if (node) points = [cpPoint(node)];
  const edge = node ? null : pattern.edgeById.get(cleanId);
  if (edge?.vertices?.length >= 2) {
    points = edge.vertices
      .map((vertexId) => pattern.nodeById.get(vertexId))
      .filter(Boolean)
      .map((candidate) => cpPoint(candidate));
  }
  const face = (node || edge) ? null : pattern.faceById.get(cleanId);
  if (face) {
    points = (face.vertices || [])
      .map((vertexId) => pattern.nodeById.get(vertexId))
      .filter(Boolean)
      .map((candidate) => cpPoint(candidate));
  }
  if (!points.length) return null;
  const [x, y] = face ? triangleIncenter(points) : centroid(points);
  const rect = cpCanvas.getBoundingClientRect();
  const dpr = cpCanvas.width / Math.max(rect.width, 1);
  return { x: rect.left + x / dpr, y: rect.top + y / dpr };
}

function viewFrameSnapshot() {
  const positions = world.positions || [];
  const pointCount = Math.floor(positions.length / 3);
  if (!pointCount) {
    return {
      evaluated: false,
      withinFrame: null,
      clipped: null,
      pointCount: 0,
      visiblePointCount: 0,
      boundsNdc: null,
      marginNdc: null,
      clippedSides: [],
    };
  }

  root.updateWorldMatrix(true, false);
  camera.updateMatrixWorld(true);
  const worldPoint = new THREE.Vector3();
  const cameraPoint = new THREE.Vector3();
  const projected = new THREE.Vector3();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let visiblePointCount = 0;
  let invalidOrBehind = false;
  for (let i = 0; i < pointCount; i += 1) {
    worldPoint.set(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]).applyMatrix4(root.matrixWorld);
    cameraPoint.copy(worldPoint).applyMatrix4(camera.matrixWorldInverse);
    if (!Number.isFinite(cameraPoint.z) || cameraPoint.z >= -camera.near || cameraPoint.z <= -camera.far) {
      invalidOrBehind = true;
      continue;
    }
    projected.copy(worldPoint).project(camera);
    if (![projected.x, projected.y].every(Number.isFinite)) {
      invalidOrBehind = true;
      continue;
    }
    minX = Math.min(minX, projected.x);
    minY = Math.min(minY, projected.y);
    maxX = Math.max(maxX, projected.x);
    maxY = Math.max(maxY, projected.y);
    visiblePointCount += 1;
  }
  const hasBounds = visiblePointCount > 0;
  const clippedSides = [];
  if (hasBounds && minX < -1) clippedSides.push("left");
  if (hasBounds && maxX > 1) clippedSides.push("right");
  if (hasBounds && minY < -1) clippedSides.push("bottom");
  if (hasBounds && maxY > 1) clippedSides.push("top");
  if (invalidOrBehind) clippedSides.push("depth");
  const withinFrame = hasBounds && !invalidOrBehind && clippedSides.length === 0;
  return {
    evaluated: true,
    withinFrame,
    clipped: !withinFrame,
    pointCount,
    visiblePointCount,
    boundsNdc: hasBounds ? { min: [minX, minY], max: [maxX, maxY] } : null,
    marginNdc: hasBounds ? Math.min(1 + minX, 1 - maxX, 1 + minY, 1 - maxY) : null,
    clippedSides,
  };
}

function cameraSnapshot() {
  const offset = camera.position.clone().sub(controls.target);
  const distance = Math.max(offset.length(), 1.0e-9);
  const horizontal = Math.hypot(offset.x, offset.z);
  const azimuthDeg = Math.atan2(offset.z, offset.x) * 180 / Math.PI;
  const elevationDeg = Math.atan2(offset.y, horizontal) * 180 / Math.PI;
  const viewFrame = viewFrameSnapshot();
  return {
    position: camera.position.toArray(),
    target: controls.target.toArray(),
    distance,
    azimuthDeg,
    elevationDeg,
    autoFit: Boolean(world.autoFit),
    autoFitFillPercent: normalizeAutoFitFillPercent(world.autoFitFillPercent),
    autoFitEffective: Boolean(world.autoFit && viewFrame.withinFrame),
    viewFrame,
  };
}

function vector3FromInput(value, fallback) {
  if (Array.isArray(value) && value.length >= 3) {
    const values = value.slice(0, 3).map(Number);
    if (values.every(Number.isFinite)) return new THREE.Vector3(values[0], values[1], values[2]);
  }
  if (value && typeof value === "object") {
    const values = [value.x, value.y, value.z].map(Number);
    if (values.every(Number.isFinite)) return new THREE.Vector3(values[0], values[1], values[2]);
  }
  return fallback.clone();
}

function setCameraView(options = {}) {
  const current = cameraSnapshot();
  const target = vector3FromInput(options.target, controls.target);
  const distance = Math.max(0.01, Number.isFinite(Number(options.distance)) ? Number(options.distance) : current.distance);
  const azimuthDeg = Number.isFinite(Number(options.azimuthDeg)) ? Number(options.azimuthDeg) : current.azimuthDeg;
  const elevationDeg = Math.max(-89.5, Math.min(89.5, Number.isFinite(Number(options.elevationDeg)) ? Number(options.elevationDeg) : current.elevationDeg));
  const azimuth = azimuthDeg * Math.PI / 180;
  const elevation = elevationDeg * Math.PI / 180;
  const horizontal = distance * Math.cos(elevation);
  controls.target.copy(target);
  camera.position.set(
    target.x + horizontal * Math.cos(azimuth),
    target.y + distance * Math.sin(elevation),
    target.z + horizontal * Math.sin(azimuth),
  );
  camera.lookAt(controls.target);
  controls.update();
  if (options.autoFit !== undefined || options.autoFitFillPercent !== undefined) {
    setAutoFitView({
      autoFit: options.autoFit,
      autoFitFillPercent: options.autoFitFillPercent,
    }, { render: false, publish: false });
  }
  requestRender("api-camera");
  publishAgentState();
  return cameraSnapshot();
}

function resolveAnalyzeUrl() {
  const fallback = "http://127.0.0.1:8741";
  try {
    const raw = new URLSearchParams(location.search || "").get("analyzeUrl")
      || localStorage.getItem("origami-analyze-url");
    if (!raw) return fallback;
    const parsed = new URL(raw);
    const localHost = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname);
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && localHost) return parsed.origin;
  } catch {}
  return fallback;
}

function setAnalyzeStatus(text = "", kind = "info") {
  if (!analyzeStatus) return;
  analyzeStatus.textContent = text;
  analyzeStatus.classList.toggle("error", kind === "error");
  analyzeStatus.classList.toggle("busy", kind === "busy");
}

function exitAnalyzeScrubPreview(_reason = "solver-action") {
  if (!world.analyzeScrubActive) return false;
  world.analyzeScrubActive = false;
  world.analyzeScrubIndex = null;
  updateStrainScale();
  syncAnalyzeUI();
  return true;
}

function resetAnalyzeState(_reason = "reset") {
  if (!world.analyzeMarks) return;
  world.analyzeMarks = { A: null, B: null };
  world.analyzeResult = null;
  world.analyzeJob = null;
  world.analyzeScrubIndex = null;
  world.analyzeScrubActive = false;
  world.analyzeScrubDiagnostics.clear();
  world.analyzeStrainScale = null;
  updateStrainScale();
  syncAnalyzeUI();
}

async function analyzeJson(path, { method = "GET", body } = {}) {
  const res = await fetch(`${resolveAnalyzeUrl()}${path}`, {
    method,
    mode: "cors",
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text.trim() ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new Error(data?.detail || data?.error || `${method} ${path} failed with ${res.status}`);
  }
  return data;
}

function stableAnalyzeJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableAnalyzeJson(item)).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableAnalyzeJson(value[key])}`).join(",")}}`;
}

async function digestAnalyzeText(text) {
  if (globalThis.crypto?.subtle && typeof TextEncoder !== "undefined") {
    const bytes = new TextEncoder().encode(text);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `fallback-${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}`;
}

async function analyzeRestoreModelHash(payload) {
  if (!payload?.model) return null;
  return digestAnalyzeText(stableAnalyzeJson(payload.model));
}

async function currentAnalyzeRestoreModelHash() {
  const payload = await exportCurrentJson({ download: false, clipboard: false });
  return analyzeRestoreModelHash(payload);
}

function analyzeFoldProgressFromParams(source = {}, fallback = Number(inputs.fold?.value)) {
  return normalizeFoldProgress(
    source.foldProgress
      ?? source.fold_progress
      ?? source.foldPercent
      ?? source.fold_percent
      ?? source.restDepth
      ?? source.rest_depth
      ?? source.restAngleScale
      ?? source.rest_angle_scale
      ?? fallback
  );
}

function normalizeAnalyzeMarkParams(source = {}, fallback = readParams()) {
  const base = { ...(fallback || readParams()), ...(source || {}) };
  const foldProgress = analyzeFoldProgressFromParams(base, fallback?.foldProgress ?? fallback?.foldPercent ?? Number(inputs.fold?.value));
  return {
    ...base,
    foldPercent: foldProgress,
    foldProgress,
    foldDepth: foldPercentToFoldDepth(foldProgress),
    restDepth: foldProgress,
    restAngleDeg: foldPercentToRestAngleDeg(foldProgress),
    restAngleScale: foldProgress,
  };
}

function markAnalyzeParams(modelPayload = null) {
  return normalizeAnalyzeMarkParams({
    ...(world.state?.params || {}),
    ...readParams(),
    ...(modelPayload?.current_state || {}),
    ...(modelPayload?.currentState || {}),
  });
}

function applyAnalyzeParamsToInputs(params = {}) {
  const normalized = normalizeAnalyzeMarkParams(params);
  if (normalized.rows != null) inputs.rows.value = normalized.rows;
  if (normalized.cols != null) inputs.cols.value = normalized.cols;
  if (normalized.angleDeg != null) inputs.angle.value = normalized.angleDeg;
  if (normalized.fanAngle != null) inputs.angle.value = normalized.fanAngle;
  inputs.fold.value = String(normalized.foldProgress);
  if (normalized.axialStiffness != null) inputs.ka.value = normalized.axialStiffness;
  if (normalized.creaseStiffness != null) inputs.kc.value = normalized.creaseStiffness;
  if (normalized.facetStiffness != null) inputs.kb.value = normalized.facetStiffness;
  if (normalized.discretization != null) inputs.disc.value = normalized.discretization;
  if (normalized.iterationsPerStep != null) inputs.iter.value = normalized.iterationsPerStep;
  syncFoldDepthFromSlider();
  return normalizeAnalyzeMarkParams(readParams(), normalized);
}

function currentFlatPositions() {
  const source = world.positions || world.state?.positions || [];
  return Array.from(source, Number);
}

function resolveSolverStateWaiters(state) {
  const waiters = world.solverStateWaiters.splice(0);
  for (const waiter of waiters) {
    clearTimeout(waiter.timer);
    if (state?.type === "error") waiter.reject(new Error(state.message || "solver state error"));
    else waiter.resolve(state);
  }
}

function waitForNextSolverState(timeoutMs = ANALYZE_MARK_SETTLE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const waiter = {
      resolve,
      reject,
      timer: setTimeout(() => {
        const index = world.solverStateWaiters.indexOf(waiter);
        if (index >= 0) world.solverStateWaiters.splice(index, 1);
        reject(new Error("Timed out waiting for solver settle state."));
      }, Math.max(1000, Number(timeoutMs) || ANALYZE_MARK_SETTLE_TIMEOUT_MS)),
    };
    world.solverStateWaiters.push(waiter);
  });
}

function analyzeMarkSettleIterations() {
  return Math.max(
    ANALYZE_MARK_SETTLE_MIN_ITERATIONS,
    Math.floor(Number(inputs.iter.value) || 0) * 8,
  );
}

function energySettledForAnalyzeMark(previousEnergy, nextEnergy) {
  if (!Number.isFinite(previousEnergy) || !Number.isFinite(nextEnergy)) return false;
  const delta = Math.abs(nextEnergy - previousEnergy);
  const tol = Math.max(
    ANALYZE_MARK_SETTLE_ABS_ENERGY_TOL,
    Math.abs(previousEnergy) * ANALYZE_MARK_SETTLE_REL_ENERGY_TOL,
  );
  return delta <= tol;
}

function noteAnalyzeSafeRelease(iterations, source = "release") {
  world.analyzeSafeRelease = {
    iterations: Math.max(0, Number(iterations) || 0),
    source,
    postedAt: performance.now(),
    state: null,
  };
}

function updateAnalyzeSafeReleaseState(state) {
  if (!world.analyzeSafeRelease || !state?.releaseRelaxation) return;
  world.analyzeSafeRelease = {
    ...world.analyzeSafeRelease,
    state,
    energy: Number(state.energy),
    converged: state.releaseRelaxation.converged !== false,
  };
}

function hasAnalyzeSafeReleaseState() {
  const release = world.analyzeSafeRelease;
  if (world.state?.releaseRelaxation && world.state.releaseRelaxation.converged !== false) return true;
  return Boolean(
    release
      && release.state === world.state
      && release.iterations >= ANALYZE_MARK_SETTLE_MIN_ITERATIONS
      && release.converged !== false
  );
}

async function waitForAnalyzeIdle(timeoutMs = ANALYZE_MARK_SETTLE_TIMEOUT_MS) {
  const started = performance.now();
  while (world.pending) {
    if (performance.now() - started > timeoutMs) {
      throw new Error("Current state is pending; wait until the solver step finishes.");
    }
    await testGateSleep(50);
  }
}

async function settleBeforeAnalyzeMark(label) {
  if (!world.state || !world.positions?.length) throw new Error("Load a model before marking A/B.");
  if (world.analyzeScrubActive) throw new Error("Scrub preview is active; run/reset the model before marking a new endpoint.");
  if (world.dragging) throw new Error("Finish the current drag before marking A/B.");
  if (world.analyzeMarkSettling) throw new Error("Analyze mark settle is already running.");
  if (world.pending) {
    setAnalyzeStatus(`waiting for current solver step before Mark ${label}…`, "busy");
    await waitForAnalyzeIdle();
  }
  if (hasAnalyzeSafeReleaseState()) return world.state;

  world.analyzeMarkSettling = true;
  let previousEnergy = Number(world.state?.energy);
  let settledState = world.state;
  try {
    for (let pass = 0; pass < ANALYZE_MARK_SETTLE_MAX_PASSES; pass += 1) {
      const iterations = analyzeMarkSettleIterations();
      setAnalyzeStatus(`settling before Mark ${label}… ${pass + 1}/${ANALYZE_MARK_SETTLE_MAX_PASSES}`, "busy");
      world.pending = true;
      noteAnalyzeSafeRelease(iterations, "mark-pre-settle");
      worker.postMessage(messageWithCurrentSolverSeed({ type: "release", iterations }));
      const state = await waitForNextSolverState();
      settledState = state;
      const energy = Number(state.energy);
      if (pass > 0 && state.success !== false && energySettledForAnalyzeMark(previousEnergy, energy)) break;
      previousEnergy = energy;
    }
  } finally {
    world.analyzeMarkSettling = false;
  }
  return settledState;
}

function ensureAnalyzeMarkable() {
  if (!world.state || !world.positions?.length) throw new Error("Load a model before marking A/B.");
  if (world.analyzeScrubActive) throw new Error("Scrub preview is active; run/reset the model before marking a new endpoint.");
  if (world.pending) {
    throw new Error("Current state is pending; wait until the solver step finishes.");
  }
  if (world.state.success === false || world.settled === false) {
    // Settle detector can stick at converged=false on a true equilibrium (gradient ~1e-5
    // after a large move+release). Do not hard-reject here: the server-side /certify is the
    // authoritative equilibrium check (drift fail-loud). Surface the flag as a warning only.
    console.warn("markAnalyzeEndpoint: settle flag not set; relying on server certify (drift) to validate equilibrium.");
    setAnalyzeStatus("settle flag not set — server certify will validate", "busy");
  }
  const positions = currentFlatPositions();
  if (!positions.length || positions.some((value) => !Number.isFinite(value))) {
    throw new Error("Current state has invalid positions.");
  }
  return positions;
}

function summarizeMark(mark) {
  if (!mark) return "—";
  const drift = Number(mark.certify?.drift ?? 0);
  const branch = mark.certify?.branch_ok === false ? "branch fail" : "ok";
  return `${branch} · drift ${drift.toExponential(1)}`;
}

function analyzeJobFromRecord(record, requestedMethod = null, requestedGaugeMode = null) {
  if (!record) return null;
  const job = {
    jobId: record.jobId ?? null,
    status: record.status || "running",
  };
  const echoedRequestedMethod = record.requestedMethod ?? record.saddleMethodRequested ?? requestedMethod;
  if (echoedRequestedMethod != null) job.requestedMethod = String(echoedRequestedMethod);
  const echoedGaugeMode = record.requestedGaugeMode ?? record.acceptedOptions?.gaugeMode ?? requestedGaugeMode;
  if (echoedGaugeMode != null) job.requestedGaugeMode = String(echoedGaugeMode);
  if (record.acceptedOptions && typeof record.acceptedOptions === "object") {
    job.acceptedOptions = JSON.parse(JSON.stringify(record.acceptedOptions));
  }
  if (record.progress && typeof record.progress === "object") {
    job.progress = JSON.parse(JSON.stringify(record.progress));
  }
  if (record.error) job.error = record.error;
  if (record.cancelledTs) job.cancelledTs = record.cancelledTs;
  if (record.resultUrl) job.resultUrl = record.resultUrl;
  return job;
}

function analyzeProgressFraction(progress) {
  const frac = Number(progress?.frac);
  if (Number.isFinite(frac)) return Math.max(0, Math.min(1, frac));
  const step = Number(progress?.step);
  const total = Number(progress?.total);
  if (Number.isFinite(step) && Number.isFinite(total) && total > 0) {
    return Math.max(0, Math.min(1, step / total));
  }
  return null;
}

function analyzeProgressLabel(job) {
  const progress = job?.progress || {};
  const phase = progress.phase ? String(progress.phase) : "analysis";
  const step = Number(progress.step);
  const total = Number(progress.total);
  let label = phase;
  if (Number.isFinite(step) && Number.isFinite(total) && total > 0) {
    label = `${phase} ${Math.max(0, Math.min(total, step))}/${total}`;
  } else {
    const frac = analyzeProgressFraction(progress);
    if (frac != null) label = `${phase} ${Math.round(frac * 100)}%`;
  }
  const message = progress.message ? String(progress.message).trim() : "";
  return message && message !== label ? `${label} · ${message}` : label;
}

function syncAnalyzeProgressUI() {
  const job = world.analyzeJob || null;
  const running = job?.status === "running";
  if (analyzeProgress) analyzeProgress.hidden = !running;
  if (analyzeCancelButton) analyzeCancelButton.disabled = !running || Boolean(job?.cancelRequested);
  if (!running) return;
  const frac = analyzeProgressFraction(job.progress);
  const progressLabel = analyzeProgressLabel(job);
  const requestBits = [
    job.requestedMethod ? `method: ${job.requestedMethod}` : null,
    job.requestedGaugeMode ? `gauge: ${job.requestedGaugeMode}` : null,
  ].filter(Boolean);
  const label = requestBits.length ? `${progressLabel} · ${requestBits.join(" · ")}` : progressLabel;
  if (analyzeProgressText) {
    analyzeProgressText.textContent = label;
    analyzeProgressText.title = label;
  }
  if (analyzeProgressFill) analyzeProgressFill.style.width = frac == null ? "" : `${Math.round(frac * 100)}%`;
  if (analyzeProgressBar) {
    analyzeProgressBar.classList.toggle("indeterminate", frac == null);
    if (frac == null) analyzeProgressBar.removeAttribute("aria-valuenow");
    else analyzeProgressBar.setAttribute("aria-valuenow", String(Math.round(frac * 100)));
  }
}

function syncAnalyzeUI() {
  if (!analyzeMarkAState || !analyzeMarkBState) return;
  const markA = world.analyzeMarks?.A || null;
  const markB = world.analyzeMarks?.B || null;
  analyzeMarkAState.textContent = summarizeMark(markA);
  analyzeMarkBState.textContent = summarizeMark(markB);
  analyzeMarkAState.className = `value ${markA?.certify?.ok ? "ok" : ""}`;
  analyzeMarkBState.className = `value ${markB?.certify?.ok ? "ok" : ""}`;
  if (analyzeGoAButton) analyzeGoAButton.disabled = !markA || world.pending || Boolean(world.analyzeJob?.status === "running");
  if (analyzeGoBButton) analyzeGoBButton.disabled = !markB || world.pending || Boolean(world.analyzeJob?.status === "running");
  if (analyzeButton) {
    analyzeButton.disabled = !(markA?.certify?.ok && markB?.certify?.ok) || Boolean(world.analyzeJob?.status === "running");
  }
  syncAnalyzeProgressUI();
  const rows = analyzeScrubRows();
  if (analyzeScrub) {
    analyzeScrub.disabled = rows.length === 0;
    analyzeScrub.max = String(Math.max(0, rows.length - 1));
    if (!rows.length) analyzeScrub.value = "0";
    else analyzeScrub.value = String(Math.max(0, Math.min(rows.length - 1, Number(analyzeScrub.value) || 0)));
  }
  syncAnalyzeMethodReadout();
  drawAnalyzeCurve();
}

function defaultAnalyzeReaction(options = {}) {
  if (options?.reaction) return String(options.reaction);
  const selectedNodes = selectedCanonicalNodes();
  if (selectedNodes.length === 1) return `node:${selectedNodes[0]}:z`;
  return "top_ring_z";
}

function reactionForAnalyzeMark(label, options = {}) {
  if (options?.reaction) return String(options.reaction);
  if (label === "B" && world.analyzeMarks?.A?.reaction) return world.analyzeMarks.A.reaction;
  return defaultAnalyzeReaction(options);
}

async function markAnalyzeEndpoint(label, options = {}) {
  const cleanLabel = label === "B" ? "B" : "A";
  await settleBeforeAnalyzeMark(cleanLabel);
  const positions = ensureAnalyzeMarkable();
  const reaction = reactionForAnalyzeMark(cleanLabel, options || {});
  setAnalyzeStatus(`certifying ${cleanLabel}…`, "busy");
  const modelPayload = await exportCurrentJson({ download: false, clipboard: false });
  const params = markAnalyzeParams(modelPayload);
  const restoreModelHash = await analyzeRestoreModelHash(modelPayload);
  const certify = await analyzeJson("/certify", {
    method: "POST",
    body: {
      model: modelPayload,
      state: { positions },
      reaction,
    },
  });
  if (!certify?.certify?.ok) {
    throw new Error(`Mark ${cleanLabel} certify failed: ${certify?.certify?.message || "branch/certify check failed"}`);
  }
  const mark = {
    label: cleanLabel,
    model: modelPayload,
    modelHash: certify.inputs?.model_hash || null,
    restoreModelHash,
    positions: certify.state?.positions || positions,
    rawPositions: positions,
    params,
    certify: certify.certify,
    reaction: certify.inputs?.reaction || reaction,
    markedAt: new Date().toISOString(),
  };
  world.analyzeMarks[cleanLabel] = mark;
  world.analyzeResult = null;
  world.analyzeScrubIndex = null;
  world.analyzeScrubDiagnostics.clear();
  world.analyzeStrainScale = null;
  syncAnalyzeUI();
  setAnalyzeStatus(`marked ${cleanLabel}`, "info");
  return {
    label: mark.label,
    modelHash: mark.modelHash,
    restoreModelHash: mark.restoreModelHash,
    certify: mark.certify,
    reaction: mark.reaction,
  };
}

function flattenAnalyzePositions(positions) {
  if (!Array.isArray(positions)) return [];
  if (!Array.isArray(positions[0])) return positions.map(Number);
  return positions.flatMap((row) => [Number(row[0]), Number(row[1]), Number(row[2])]);
}

async function goToAnalyzeMark(label) {
  const cleanLabel = label === "B" ? "B" : "A";
  const mark = world.analyzeMarks?.[cleanLabel] || null;
  if (!mark) throw new Error(`Mark ${cleanLabel} is not set.`);
  if (!world.state || !world.positions?.length) throw new Error("Load a model before restoring an A/B mark.");
  if (world.pending) throw new Error("Current state is pending; wait until the solver step finishes.");
  const positions = flattenAnalyzePositions(mark.positions);
  if (!positions.length || positions.some((value) => !Number.isFinite(value))) {
    throw new Error(`Mark ${cleanLabel} has invalid positions.`);
  }
  if (positions.length !== world.positions.length) {
    throw new Error(`Mark ${cleanLabel} has ${positions.length / 3} nodes, current model has ${world.positions.length / 3}.`);
  }
  if (mark.restoreModelHash) {
    const currentHash = await currentAnalyzeRestoreModelHash();
    if (currentHash && currentHash !== mark.restoreModelHash) {
      throw new Error(`Mark ${cleanLabel} belongs to a different model hash; re-mark A/B on the current model.`);
    }
  }
  const params = applyAnalyzeParamsToInputs(mark.params || mark.model?.current_state || mark.model?.currentState || {});
  world.analyzeScrubActive = false;
  world.analyzeScrubIndex = null;
  // Restoring coordinates is a new interaction baseline. Keeping a previous
  // snap slider/drive baseline would make snapPush(6) apply only (6 - oldDh),
  // and stale peak energy could immediately auto-release that shortened push.
  resetSnapDriveInteraction();
  world.dragging = null;
  world.pending = true;
  clearSettled(`analyze-go-${cleanLabel}`);
  setAnalyzeStatus(`restoring Mark ${cleanLabel}…`, "busy");
  syncAnalyzeUI();
  const nextState = waitForNextSolverState(30_000);
  worker.postMessage({
    type: "commitRuntimeFoldState",
    source: `analyze-go-to-${cleanLabel}`,
    positions,
    params,
    runtimeRestParams: params,
  });
  const state = await nextState;
  setAnalyzeStatus(`restored Mark ${cleanLabel}`, "info");
  syncAnalyzeUI();
  return {
    label: cleanLabel,
    modelHash: mark.modelHash ?? null,
    restoreModelHash: mark.restoreModelHash ?? null,
    positionsLength: positions.length,
    foldProgress: Number(state?.params?.foldProgress ?? state?.params?.foldPercent ?? params.foldProgress),
    stateType: state?.type ?? null,
  };
}

const IDENTITY_3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
let modelTransformState = {
  active: false,
  matrix: [...IDENTITY_3],
  translation: [0, 0, 0],
  angleDeg: 0,
  source: "identity",
  appliedAt: null,
};

function resetModelTransformStateForLoad() {
  modelTransformState = {
    active: false,
    matrix: [...IDENTITY_3],
    translation: [0, 0, 0],
    angleDeg: 0,
    source: "identity",
    appliedAt: null,
  };
}

function normalizeDirectionVector(value, label = "direction") {
  if (!Array.isArray(value) || value.length !== 3) throw new Error(`${label} must be a finite 3-entry vector`);
  if (value.some((entry) => typeof entry !== "number" || !Number.isFinite(entry))) {
    throw new Error(`${label} must be a finite 3-entry numeric vector`);
  }
  const vector = value.slice();
  const length = Math.hypot(...vector);
  if (!(length > 1.0e-12)) throw new Error(`${label} must be non-zero`);
  return vector.map((entry) => entry / length);
}

function worldDirection(value, label = "to") {
  if (typeof value === "string") {
    const axis = DRIVE_AXIS_NAMES.indexOf(value.toLowerCase());
    if (axis < 0) throw new Error(`${label} must be 'x', 'y', 'z', or a finite 3-entry vector`);
    return axisConstraintMask(axis);
  }
  return normalizeDirectionVector(value, label);
}

function matrixVector(matrix, vector) {
  return [0, 1, 2].map((row) => (
    matrix[3 * row] * vector[0]
    + matrix[3 * row + 1] * vector[1]
    + matrix[3 * row + 2] * vector[2]
  ));
}

function matrixProduct(left, right) {
  const out = new Array(9).fill(0);
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      for (let k = 0; k < 3; k += 1) out[3 * row + column] += left[3 * row + k] * right[3 * k + column];
    }
  }
  return out;
}

function transposeMatrix(matrix) {
  return [matrix[0], matrix[3], matrix[6], matrix[1], matrix[4], matrix[7], matrix[2], matrix[5], matrix[8]];
}

function rotationFromTo(fromValue, toValue) {
  const from = normalizeDirectionVector(fromValue, "axis");
  const to = normalizeDirectionVector(toValue, "to");
  const cross = [
    from[1] * to[2] - from[2] * to[1],
    from[2] * to[0] - from[0] * to[2],
    from[0] * to[1] - from[1] * to[0],
  ];
  const cosine = Math.max(-1, Math.min(1, from.reduce((sum, entry, axis) => sum + entry * to[axis], 0)));
  const sine = Math.hypot(...cross);
  if (sine <= 1.0e-12 && cosine > 0) return { matrix: [...IDENTITY_3], angleDeg: 0 };
  let axis;
  let angle;
  if (sine <= 1.0e-12) {
    const helper = Math.abs(from[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
    axis = normalizeDirectionVector([
      from[1] * helper[2] - from[2] * helper[1],
      from[2] * helper[0] - from[0] * helper[2],
      from[0] * helper[1] - from[1] * helper[0],
    ], "rotation axis");
    angle = Math.PI;
  } else {
    axis = cross.map((entry) => entry / sine);
    angle = Math.atan2(sine, cosine);
  }
  const [x, y, z] = axis;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return {
    matrix: [
      t * x * x + c, t * x * y - s * z, t * x * z + s * y,
      t * x * y + s * z, t * y * y + c, t * y * z - s * x,
      t * x * z - s * y, t * y * z + s * x, t * z * z + c,
    ],
    angleDeg: angle * 180 / Math.PI,
  };
}

function transformedPositions(positions, matrix, translation) {
  const out = new Array(positions.length);
  for (let node = 0; node < positions.length / 3; node += 1) {
    const value = matrixVector(matrix, [positions[3 * node], positions[3 * node + 1], positions[3 * node + 2]]);
    for (let axis = 0; axis < 3; axis += 1) out[3 * node + axis] = value[axis] + translation[axis];
  }
  return out;
}

function composeModelTransform(matrix, translation, metadata = {}) {
  const priorMatrix = modelTransformState.matrix;
  const priorTranslation = modelTransformState.translation;
  const composedMatrix = matrixProduct(matrix, priorMatrix);
  const rotatedTranslation = matrixVector(matrix, priorTranslation);
  const traceCosine = Math.max(-1, Math.min(1, (composedMatrix[0] + composedMatrix[4] + composedMatrix[8] - 1) / 2));
  modelTransformState = {
    active: metadata.active ?? true,
    matrix: composedMatrix,
    translation: rotatedTranslation.map((value, axis) => value + translation[axis]),
    angleDeg: Math.acos(traceCosine) * 180 / Math.PI,
    source: metadata.source || "alignModel",
    appliedAt: new Date().toISOString(),
  };
}

function modelTransformSnapshot() {
  return {
    ...modelTransformState,
    matrix: [...modelTransformState.matrix],
    translation: [...modelTransformState.translation],
  };
}

function resolveBottomNodes(options = {}) {
  if (options.bottomFace != null) {
    const face = selectionFace(canonicalizeIncomingId(options.bottomFace));
    if (!face) throw new Error(`alignModel bottomFace ${options.bottomFace} is not a selectable face`);
    const nodes = Array.from(face.canonical || []).map(Number).filter(Number.isInteger);
    if (nodes.length < 3) throw new Error("alignModel bottomFace must resolve to at least 3 runtime nodes");
    return { nodes, source: `bottomFace:${face.selectionId || face.id}` };
  }
  const requested = options.bottomNodes ?? selectedCanonicalNodes();
  if (!Array.isArray(requested) || requested.length < 3) {
    throw new Error("alignModel requires bottomNodes with at least 3 nodes, one bottomFace, or 3+ selected nodes");
  }
  const nodeCount = Math.floor((world.positions?.length || 0) / 3);
  const nodes = Array.from(new Set(requested.map(Number)));
  if (nodes.some((node) => !Number.isInteger(node) || node < 0 || node >= nodeCount)) {
    throw new Error(`alignModel bottomNodes must be inside 0..${Math.max(0, nodeCount - 1)}`);
  }
  return { nodes, source: options.bottomNodes ? "bottomNodes" : "selection" };
}

const BOTTOM_PLANE_DIRECTIONS = Object.freeze({
  xy: Object.freeze([0, 0, 1]),
  yz: Object.freeze([1, 0, 0]),
  zx: Object.freeze([0, 1, 0]),
});

function normalizeBottomPlane(value = "zx") {
  const raw = String(value ?? "zx").trim().toLowerCase();
  const plane = raw === "xz" ? "zx" : raw;
  if (!BOTTOM_PLANE_DIRECTIONS[plane]) {
    throw new Error("alignModel plane must be 'xy', 'yz', or 'zx'");
  }
  return plane;
}

function bottomPlaneDirection(plane) {
  return [...BOTTOM_PLANE_DIRECTIONS[normalizeBottomPlane(plane)]];
}

function nonCollinearBottomTriple(nodes, positions = world.positions) {
  for (let i = 0; i < nodes.length - 2; i += 1) {
    for (let j = i + 1; j < nodes.length - 1; j += 1) {
      for (let k = j + 1; k < nodes.length; k += 1) {
        const point = (node) => [positions[3 * node], positions[3 * node + 1], positions[3 * node + 2]].map(Number);
        const a = point(nodes[i]);
        const b = point(nodes[j]);
        const c = point(nodes[k]);
        const ab = b.map((value, axis) => value - a[axis]);
        const ac = c.map((value, axis) => value - a[axis]);
        const normal = [
          ab[1] * ac[2] - ab[2] * ac[1],
          ab[2] * ac[0] - ab[0] * ac[2],
          ab[0] * ac[1] - ab[1] * ac[0],
        ];
        if (Math.hypot(...normal) > 1.0e-9) return { nodes: [nodes[i], nodes[j], nodes[k]], points: [a, b, c], normal };
      }
    }
  }
  throw new Error("alignModel bottom nodes are collinear");
}

async function commitRigidModelPositions(positions, source) {
  if (world.pending) await waitForAnalyzeIdle(30_000);
  world.snapActive = false;
  world.nodeHold = false;
  world.dragging = null;
  world.releaseQueuedAfterPending = false;
  world.pending = true;
  clearSettled(source);
  const nextState = waitForNextSolverState(30_000);
  const params = readParams();
  worker.postMessage({ type: "commitRuntimeFoldState", source, positions, params, runtimeRestParams: params });
  return nextState;
}

async function alignModel(options = {}) {
  if (!world.state || !world.positions?.length) throw new Error("alignModel requires a loaded model");
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("alignModel expects an options object");
  const hasBottom = options.bottomNodes != null || options.bottomFace != null;
  if (options.axis != null && (hasBottom || options.plane != null)) {
    throw new Error("alignModel axis/to and bottomNodes/bottomFace/plane are alternative modes");
  }
  if (options.to != null && options.axis == null) throw new Error("alignModel to requires options.axis");
  let rotation;
  let pivot;
  let translation;
  let source;
  let targetDirection;
  if (options.axis != null) {
    const axis = normalizeDirectionVector(options.axis, "alignModel axis");
    targetDirection = worldDirection(options.to ?? "y", "alignModel to");
    rotation = rotationFromTo(axis, targetDirection);
    pivot = groupCentroid(Array.from({ length: world.positions.length / 3 }, (_, node) => node));
    const rotatedPivot = matrixVector(rotation.matrix, pivot);
    translation = pivot.map((value, index) => value - rotatedPivot[index]);
    source = `axis-to-${typeof options.to === "string" ? options.to.toLowerCase() : "vector"}`;
  } else {
    const bottom = resolveBottomNodes(options);
    const bottomPlane = normalizeBottomPlane(options.plane);
    targetDirection = bottomPlaneDirection(bottomPlane);
    const targetAxis = dominantCoordinateAxis(targetDirection);
    const triple = nonCollinearBottomTriple(bottom.nodes);
    pivot = groupCentroid(bottom.nodes);
    const modelCenter = groupCentroid(Array.from({ length: world.positions.length / 3 }, (_, node) => node));
    let normal = normalizeDirectionVector(triple.normal, "bottom plane normal");
    const towardModel = modelCenter.map((value, axis) => value - pivot[axis]);
    const side = normal.reduce((sum, value, axis) => sum + value * towardModel[axis], 0);
    const targetDot = normal.reduce((sum, value, axis) => sum + value * targetDirection[axis], 0);
    if (side < -1.0e-10 || (Math.abs(side) <= 1.0e-10 && targetDot < 0)) normal = normal.map((value) => -value);
    rotation = rotationFromTo(normal, targetDirection);
    const rotatedPivot = matrixVector(rotation.matrix, pivot);
    translation = pivot.map((value, axis) => value - rotatedPivot[axis]);
    translation[targetAxis] -= pivot[targetAxis];
    source = `${bottom.source}-to-${bottomPlane}`;
  }
  // A rigid-state commit makes a round trip through the solver, whose settled
  // coordinates can leave the just-aligned plane a few 1e-8 units from its 0 plane.
  // Treat that residual as the same already-aligned operation and return before
  // transforming or posting anything. The observable identity is therefore
  // strict (the existing position array stays bit-identical), even though the
  // pre-commit classification necessarily recognizes solver-scale residue.
  const identityTranslation = Math.hypot(...translation) <= 1.0e-7;
  if (rotation.angleDeg <= 1.0e-7 && identityTranslation) {
    const targetAxis = dominantCoordinateAxis(targetDirection);
    setNodeAxis(targetAxis);
    return {
      changed: false,
      ...modelTransformSnapshot(),
      source,
      lastAngleDeg: 0,
      appliedAngleDeg: 0,
    };
  }
  const positions = transformedPositions(world.positions, rotation.matrix, translation);
  const state = await commitRigidModelPositions(positions, "align-model");
  composeModelTransform(rotation.matrix, translation, { source, angleDeg: rotation.angleDeg });
  const targetAxis = dominantCoordinateAxis(targetDirection);
  setNodeAxis(targetAxis);
  dragHint.textContent = `model aligned · ${source} · ${rotation.angleDeg.toFixed(2)}° · drag ${DRIVE_AXIS_NAMES[targetAxis].toUpperCase()}`;
  return {
    changed: true,
    ...modelTransformSnapshot(),
    source,
    lastAngleDeg: rotation.angleDeg,
    appliedAngleDeg: rotation.angleDeg,
    energy: state?.energy ?? null,
    maxBarStrainPct: state?.maxBarStrainPct ?? null,
  };
}

async function resetModelTransform() {
  if (!modelTransformState.active) return { changed: false, ...modelTransformSnapshot() };
  const inverse = transposeMatrix(modelTransformState.matrix);
  const inverseTranslation = matrixVector(inverse, modelTransformState.translation).map((value) => -value);
  const positions = transformedPositions(world.positions, inverse, inverseTranslation);
  const state = await commitRigidModelPositions(positions, "reset-model-transform");
  resetModelTransformStateForLoad();
  dragHint.textContent = "model transform reset";
  return { changed: true, ...modelTransformSnapshot(), energy: state?.energy ?? null };
}

async function testCommitPositions(positions, paramsPatch = {}) {
  const flat = flattenAnalyzePositions(positions);
  if (!flat.length || flat.some((value) => !Number.isFinite(value))) throw new Error("testCommitPositions expects finite positions");
  if (!world.positions?.length || flat.length !== world.positions.length) {
    throw new Error(`testCommitPositions got ${flat.length / 3} nodes, current model has ${(world.positions?.length || 0) / 3}`);
  }
  if (world.pending) await waitForAnalyzeIdle(30_000);
  const params = applyAnalyzeParamsToInputs({ ...readParams(), ...(paramsPatch || {}) });
  world.analyzeScrubActive = false;
  world.analyzeScrubIndex = null;
  world.snapActive = false;
  world.nodeHold = false;
  world.dragging = null;
  world.releaseQueuedAfterPending = false;
  world.pending = true;
  clearSettled("test-commit-positions");
  const nextState = waitForNextSolverState(30_000);
  worker.postMessage({
    type: "commitRuntimeFoldState",
    source: "test-commit-positions",
    positions: flat,
    params,
    runtimeRestParams: params,
  });
  const state = await nextState;
  return {
    positionsLength: flat.length,
    energy: state?.energy ?? null,
    branchId: state?.branchId ?? null,
    converged: state?.success !== false,
  };
}

function formatEnergy(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return Math.abs(number) >= 1000 ? number.toExponential(3) : number.toFixed(3);
}

function formatSignedEnergy(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `${number >= 0 ? "+" : ""}${formatEnergy(number)}`;
}

function lengthUnit() {
  return world.state?.playgroundModel?.units?.length
    || world.pattern?.units?.length
    || "model length";
}

function syncAnalyzeUnitLabels() {
  const unit = lengthUnit();
  if (analyzeScrubLabel) analyzeScrubLabel.title = `reaction coordinate h in ${unit}; energy in uncalibrated model units`;
  if (analyzeBarrierLabel) analyzeBarrierLabel.textContent = "barrier E [model units]";
  if (analyzeWellDeltaLabel) analyzeWellDeltaLabel.textContent = "well ΔE [model units]";
  if (analyzePointLabel) analyzePointLabel.textContent = `point h [${unit}] / E [model units]`;
  if (analyzeCurve) analyzeCurve.title = `E vs arc length; h readouts use ${unit}; E is model energy (0.5*k*residual^2, uncalibrated)`;
}

function analyzeScrubRows(result = world.analyzeResult) {
  const states = result?.states || [];
  const ircRows = result?.summary?.irc?.path_rows || [];
  if (states.length && ircRows.length === states.length) {
    const stateIndexes = new Set(states.map((state, index) => Number(state?.index ?? index)));
    const explicitlyAligned = ircRows.every((row, index) => {
      const stateIndex = Number(row?.state_index ?? row?.index ?? index);
      return Number.isInteger(stateIndex) && stateIndexes.has(stateIndex);
    });
    if (explicitlyAligned) return ircRows;
  }
  return result?.summary?.sweep?.rows || [];
}

function analyzeScrubEntry(index, result = world.analyzeResult) {
  const states = result?.states || [];
  const rows = analyzeScrubRows(result);
  if (!rows.length || !states.length) return null;
  const rowIndex = Math.max(0, Math.min(rows.length - 1, Number(index) || 0));
  const row = rows[rowIndex];
  const explicitStateIndex = Number(row?.state_index);
  const fallbackStateIndex = rows.length === states.length
    ? Number(row?.index ?? rowIndex)
    : rowIndex;
  const stateIndex = Number.isInteger(explicitStateIndex) ? explicitStateIndex : fallbackStateIndex;
  const state = states.find((candidate, candidateIndex) => Number(candidate?.index ?? candidateIndex) === stateIndex);
  return state ? { row, rowIndex, state, stateIndex } : null;
}

function analyzeRuntimeStrainModel(result = world.analyzeResult) {
  const modelHash = result?.summary?.inputs?.model_hash || null;
  const mark = [world.analyzeMarks?.A, world.analyzeMarks?.B]
    .find((candidate) => candidate?.model && (!modelHash || candidate.modelHash === modelHash));
  const payload = mark?.model
    || world.flatFoldDoc
    || world.osLiveFoldPayload
    || world.state?.playgroundModel
    || null;
  const scale = Number(result?.summary?.inputs?.rest_angle_scale);
  return canonicalModelWithRuntimeRestSchedule(payload, Number.isFinite(scale) ? scale : 1);
}

function prepareAnalyzeScrubDiagnostics(result = world.analyzeResult) {
  world.analyzeScrubDiagnostics.clear();
  world.analyzeStrainScale = null;
  const sourceModel = analyzeRuntimeStrainModel(result);
  if (!sourceModel || !world.state) return null;
  let axialPct = 0;
  let residualDeg = 0;
  for (const [fallbackIndex, state] of (result?.states || []).entries()) {
    const stateIndex = Number(state?.index ?? fallbackIndex);
    const positions = flattenAnalyzePositions(state?.positions);
    if (!Number.isInteger(stateIndex) || positions.length !== world.positions.length) continue;
    const diagnostics = stateWithLiveStrainDiagnostics(world.state, positions, sourceModel);
    diagnostics.energyDiagnostics = {
      ...(diagnostics.energyDiagnostics || {}),
      scrubStateIndex: stateIndex,
    };
    world.analyzeScrubDiagnostics.set(stateIndex, diagnostics);
    axialPct = Math.max(axialPct, Number(diagnostics.maxBarStrainPct) || 0);
    residualDeg = Math.max(residualDeg, Number(diagnostics.maxHingeResidualDeg) || 0);
  }
  if (!world.analyzeScrubDiagnostics.size) return null;
  world.analyzeStrainScale = {
    axialPct: Math.max(0.1, Math.min(100, axialPct)),
    barPct: Math.max(0.1, Math.min(100, axialPct)),
    residualDeg: Math.max(1, Math.min(180, residualDeg)),
    stateCount: world.analyzeScrubDiagnostics.size,
    source: "analyze-path-max",
  };
  return world.analyzeStrainScale;
}

function analyzeReactionValue(positions, result = world.analyzeResult) {
  const flat = flattenAnalyzePositions(positions);
  const nodes = result?.summary?.inputs?.reaction_nodes || [];
  const axisName = String(result?.summary?.inputs?.reaction_axis || "z").toLowerCase();
  const axis = axisName === "x" ? 0 : axisName === "y" ? 1 : 2;
  if (!nodes.length || !flat.length) return null;
  const values = nodes
    .map((node) => Number(flat[3 * Number(node) + axis]))
    .filter(Number.isFinite);
  if (values.length !== nodes.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function assertAnalyzeScrubAlignment({ row, rowIndex, stateIndex, positions, displayedEnergy }, result = world.analyzeResult) {
  const expectedH = Number(row?.reaction_h ?? row?.h);
  const actualH = analyzeReactionValue(positions, result);
  const hTolerance = 1.0e-6 * Math.max(1, Math.abs(expectedH));
  if (Number.isFinite(expectedH) && Number.isFinite(actualH) && Math.abs(actualH - expectedH) > hTolerance) {
    console.error(`[analyze scrub] row ${rowIndex} -> state ${stateIndex} reaction mismatch: row ${expectedH}, positions ${actualH}`);
  }
  const expectedEnergy = Number(row?.E);
  const energyTolerance = 1.0e-9 * Math.max(1, Math.abs(expectedEnergy));
  if (Number.isFinite(expectedEnergy) && Number.isFinite(displayedEnergy) && Math.abs(displayedEnergy - expectedEnergy) > energyTolerance) {
    console.error(`[analyze scrub] row ${rowIndex} -> state ${stateIndex} energy mismatch: row ${expectedEnergy}, display ${displayedEnergy}`);
  }
}

function updateAnalyzePointReadout(index = Number(analyzeScrub?.value || 0)) {
  const entry = analyzeScrubEntry(index);
  const row = entry?.row;
  if (!row || !analyzePoint) return;
  const unit = lengthUnit();
  const h = Number(row.reaction_h ?? row.h);
  analyzePoint.textContent = `state #${entry.stateIndex} · E_rel ${formatEnergy(row.E_rel)} · h ${Number.isFinite(h) ? h.toFixed(3) : "—"} ${unit}`;
  if (analyzeScrubLabel) analyzeScrubLabel.textContent = `E(h) ${index} · h [${unit}]`;
  syncAnalyzeUnitLabels();
}

function applyAnalyzeScrubState(index) {
  const result = world.analyzeResult;
  const entry = analyzeScrubEntry(index, result);
  if (!entry || !world.state) throw new Error("No analysis state available for scrub.");
  const { row, rowIndex, state, stateIndex } = entry;
  const positions = flattenAnalyzePositions(state.positions);
  if (positions.length !== world.positions.length) {
    throw new Error(`Scrub state has ${positions.length / 3} nodes, current model has ${world.positions.length / 3}`);
  }
  const scrubDiagnostics = world.analyzeScrubDiagnostics.get(stateIndex)
    || stateWithLiveStrainDiagnostics(world.state, positions, analyzeRuntimeStrainModel(result));
  const nextState = {
    ...scrubDiagnostics,
    positions,
    energy: Number.isFinite(Number(row.E)) ? Number(row.E) : world.state.energy,
    success: true,
  };
  world.state = nextState;
  world.positions = positions;
  world.pending = false;
  world.settled = true;
  world.analyzeScrubActive = true;
  world.analyzeScrubIndex = rowIndex;
  updateStrainScale();
  if (analyzeScrub) analyzeScrub.value = String(rowIndex);
  assertAnalyzeScrubAlignment({ row, rowIndex, stateIndex, positions, displayedEnergy: nextState.energy }, result);
  updateBounds(positions);
  updateSurface(nextState);
  updateLinePositions(world.bars, nextState);
  updateLinePositions(world.hinges, nextState);
  updateNodes(nextState);
  updatePinAxes(nextState);
  updateGuides(nextState);
  applyElementStyles();
  updateReadout(nextState);
  updateAnalyzePointReadout(rowIndex);
  drawAnalyzeCurve();
  requestRender("analyze-scrub");
  publishAgentState();
  return {
    index: rowIndex,
    stateIndex,
    h: row.reaction_h ?? row.h ?? null,
    E_rel: row.E_rel ?? null,
  };
}

function firstAnalyzeOption(options, names) {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(options, name) && options[name] !== undefined) return options[name];
  }
  return undefined;
}

function copyAnalyzeOption(target, options, names, targetName) {
  const value = firstAnalyzeOption(options, names);
  if (value !== undefined) target[targetName] = value;
}

function canonicalAnalyzeRequestOptions(body) {
  const accepted = {};
  const specs = [
    ["saddleMethod", "string"],
    ["minmodeAlphas", "alphas"],
    ["minmodeMaxiter", "number"],
    ["arclengthInitialLoad", "number"],
    ["arclengthMaxIcr", "number"],
    ["chainImages", "number"],
    ["chainIterations", "number"],
    ["chainClimbing", "boolean"],
    ["gaugeMode", "string"],
    ["contact", "string"],
    ["contactD0", "number"],
    ["contactD0Scale", "number"],
    ["contactKc", "number"],
    ["contactKcScale", "number"],
    ["contactRefineMidpoints", "number"],
  ];
  for (const [name, kind] of specs) {
    if (!Object.prototype.hasOwnProperty.call(body, name)) continue;
    const raw = body[name];
    if (kind === "number") accepted[name] = Number(raw);
    else if (kind === "boolean") {
      accepted[name] = typeof raw === "boolean"
        ? raw
        : ["true", "1", "yes", "on"].includes(String(raw).trim().toLowerCase());
    } else if (kind === "alphas") {
      accepted[name] = Array.isArray(raw)
        ? raw.map(Number)
        : String(raw).split(",").map((part) => Number(part.trim()));
    } else accepted[name] = String(raw).trim();
  }
  return accepted;
}

function analyzeOptionsAckError(sentBody, acceptedOptions) {
  const restart = "restart it (webdemo: ./dev_servers.sh --restart)";
  if (!acceptedOptions || typeof acceptedOptions !== "object" || Array.isArray(acceptedOptions)) {
    return `analyze server did not acknowledge options — server is stale, ${restart}`;
  }
  const expected = canonicalAnalyzeRequestOptions(sentBody);
  const keys = new Set([...Object.keys(expected), ...Object.keys(acceptedOptions)]);
  for (const key of keys) {
    if (JSON.stringify(expected[key]) !== JSON.stringify(acceptedOptions[key])) {
      return `analyze server ignored ${key} — server is stale, ${restart}`;
    }
  }
  return null;
}

async function runAnalyzeAB(options = {}) {
  const markA = world.analyzeMarks?.A;
  const markB = world.analyzeMarks?.B;
  if (!markA?.certify?.ok || !markB?.certify?.ok) throw new Error("Mark A and Mark B before Analyze.");
  if (markA.modelHash && markB.modelHash && markA.modelHash !== markB.modelHash) {
    throw new Error("A/B model hashes differ; re-mark both endpoints on the same model.");
  }
  const steps = Math.max(2, Number(options.steps || 21));
  const refine = Math.max(1, Number(options.refine || 25));
  const requestedMaxRuntimeMs = Number(options.maxRuntimeMs ?? options.timeoutMs);
  const maxRuntimeMs = Number.isFinite(requestedMaxRuntimeMs)
    ? Math.max(ANALYZE_MAX_RUNTIME_MS, requestedMaxRuntimeMs)
    : ANALYZE_MAX_RUNTIME_MS;
  const pollIntervalMs = Math.max(250, Number(options.pollIntervalMs || ANALYZE_POLL_INTERVAL_MS));
  const reactionOption = firstAnalyzeOption(options, ["reaction"]);
  const reaction = reactionOption === undefined
    ? (markA.reaction || "top_ring_z")
    : (reactionOption == null ? null : String(reactionOption));
  const requestedSaddleMethodOption = firstAnalyzeOption(options, ["saddleMethod", "saddle_method", "saddle-method"]);
  const requestedSaddleMethod = requestedSaddleMethodOption == null ? "auto" : String(requestedSaddleMethodOption);
  const requestedGaugeModeOption = firstAnalyzeOption(options, ["gaugeMode", "gauge_mode", "gauge-mode"]);
  const requestedGaugeMode = requestedGaugeModeOption == null ? "auto" : String(requestedGaugeModeOption);
  setAnalyzeStatus(`analysis running… (method: ${requestedSaddleMethod}, gauge: ${requestedGaugeMode})`, "busy");
  world.analyzeJob = {
    status: "running",
    requestedMethod: requestedSaddleMethod,
    requestedGaugeMode,
    progress: { phase: "init", frac: 0, message: "queueing analyzer" },
  };
  syncAnalyzeUI();
  const body = {
    model: markA.model,
    stateA: { positions: markA.positions },
    stateB: { positions: markB.positions },
    steps,
    refine,
  };
  if (reaction !== null) body.reaction = reaction;
  copyAnalyzeOption(body, options, ["saddleMethod", "saddle_method", "saddle-method"], "saddleMethod");
  copyAnalyzeOption(body, options, ["minmodeAlphas", "minmode_alphas", "minmode-alphas"], "minmodeAlphas");
  copyAnalyzeOption(body, options, ["minmodeMaxiter", "minmode_maxiter", "minmode-maxiter"], "minmodeMaxiter");
  copyAnalyzeOption(body, options, ["arclengthInitialLoad", "arclength_initial_load", "arclength-initial-load"], "arclengthInitialLoad");
  copyAnalyzeOption(body, options, ["arclengthMaxIcr", "arclength_max_icr", "arclength-max-icr"], "arclengthMaxIcr");
  copyAnalyzeOption(body, options, ["chainImages", "chain_images", "chain-images"], "chainImages");
  copyAnalyzeOption(body, options, ["chainIterations", "chain_iterations", "chain-iterations"], "chainIterations");
  copyAnalyzeOption(body, options, ["chainClimbing", "chain_climbing", "chain-climbing"], "chainClimbing");
  copyAnalyzeOption(body, options, ["gaugeMode", "gauge_mode", "gauge-mode"], "gaugeMode");
  copyAnalyzeOption(body, options, ["contact", "contactMode", "contact_mode", "contact-mode"], "contact");
  copyAnalyzeOption(body, options, ["contactD0", "contact_d0", "contact-d0"], "contactD0");
  copyAnalyzeOption(body, options, ["contactD0Scale", "contact_d0_scale", "contact-d0-scale"], "contactD0Scale");
  copyAnalyzeOption(body, options, ["contactKc", "contact_kc", "contact-kc"], "contactKc");
  copyAnalyzeOption(body, options, ["contactKcScale", "contact_kc_scale", "contact-kc-scale"], "contactKcScale");
  copyAnalyzeOption(body, options, ["contactRefineMidpoints", "contact_refine_midpoints", "contact-refine-midpoints"], "contactRefineMidpoints");
  const queued = await analyzeJson("/analyze", {
    method: "POST",
    body,
  });
  const optionAckError = analyzeOptionsAckError(body, queued.acceptedOptions);
  if (optionAckError) {
    world.analyzeJob = {
      ...analyzeJobFromRecord(queued, requestedSaddleMethod, requestedGaugeMode),
      optionAckError,
      sentOptions: canonicalAnalyzeRequestOptions(body),
    };
    syncAnalyzeUI();
    setAnalyzeStatus(optionAckError, "error");
    throw new Error(optionAckError);
  }
  const started = Date.now();
  let record = queued;
  world.analyzeJob = analyzeJobFromRecord(record, requestedSaddleMethod, requestedGaugeMode);
  syncAnalyzeUI();
  while (record.status === "running") {
    if (Date.now() - started > maxRuntimeMs) {
      throw new Error(`analysis exceeded safety limit after ${maxRuntimeMs} ms`);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, pollIntervalMs));
    record = await analyzeJson(queued.resultUrl || `/result/${encodeURIComponent(queued.jobId)}`);
    world.analyzeJob = analyzeJobFromRecord(record, requestedSaddleMethod, requestedGaugeMode);
    syncAnalyzeUI();
  }
  if (record.status === "error") throw new Error(record.error || "analysis failed");
  if (record.status === "cancelled") {
    world.analyzeJob = analyzeJobFromRecord(record, requestedSaddleMethod, requestedGaugeMode);
    syncAnalyzeUI();
    setAnalyzeStatus("analysis cancelled", "info");
    return null;
  }
  if (record.status !== "done") throw new Error(`analysis ended with status ${record.status || "unknown"}`);
  world.analyzeResult = record.result;
  world.analyzeJob = analyzeJobFromRecord(record, requestedSaddleMethod, requestedGaugeMode);
  world.analyzeScrubActive = false;
  prepareAnalyzeScrubDiagnostics(record.result);
  syncAnalyzeResultReadout();
  syncAnalyzeUI();
  setAnalyzeStatus("analysis complete", "info");
  return record.result;
}

async function cancelAnalyzeJob() {
  const job = world.analyzeJob || null;
  if (!job?.jobId || job.status !== "running") return job;
  world.analyzeJob = { ...job, cancelRequested: true };
  syncAnalyzeUI();
  setAnalyzeStatus("cancelling analysis…", "busy");
  const record = await analyzeJson(`/cancel/${encodeURIComponent(job.jobId)}`, { method: "POST" });
  world.analyzeJob = analyzeJobFromRecord(record);
  syncAnalyzeUI();
  if (record?.status === "cancelled") setAnalyzeStatus("analysis cancelled", "info");
  return world.analyzeJob;
}

function analyzeChainFailureWarning(summary = world.analyzeResult?.summary) {
  const inputs = summary?.inputs || {};
  if (String(inputs.saddle_method || "") !== "chain") return null;
  const chain = summary?.chain || {};
  const asserts = summary?.asserts || {};
  const failed = chain.success === false
    || chain.all_saddles_confirmed_index1 === false
    || asserts.chain_success === false
    || asserts.chain_all_saddles_confirmed_index1 === false;
  return failed
    ? "chain found NO certified path (string did not converge) — try minmode with wide seeds, or re-run chain"
    : null;
}

function syncAnalyzePathWarning(summary = world.analyzeResult?.summary) {
  if (!analyzePathWarning) return;
  const warning = analyzeChainFailureWarning(summary);
  analyzePathWarning.hidden = !warning;
  analyzePathWarning.textContent = warning || "";
}

function syncAnalyzeResultReadout() {
  const summary = world.analyzeResult?.summary;
  if (!summary || !analyzeReadout) {
    if (analyzeReadout) analyzeReadout.hidden = true;
    syncAnalyzePathWarning(summary);
    return;
  }
  syncAnalyzeUnitLabels();
  analyzeReadout.hidden = false;
  const saddle = summary.barrier?.polished_saddle || {};
  if (analyzeBarrier) analyzeBarrier.textContent = formatEnergy(summary.barrier?.forward_A_to_B);
  if (analyzeSaddle) {
    const label = saddle.label || "upper_bound_only";
    analyzeSaddle.textContent = saddle.E_rel == null
      ? label
      : `${formatEnergy(saddle.E_rel)} i${saddle.index ?? "?"} ${label === "confirmed" ? "ok" : "upper"}`;
    analyzeSaddle.className = `value ${label === "confirmed" ? "ok" : "warn"}`;
  }
  if (analyzeWellDelta) analyzeWellDelta.textContent = formatEnergy(summary.certify?.B?.E);
  syncAnalyzePathWarning(summary);
  syncAnalyzeMethodReadout();
  updateAnalyzePointReadout(0);
}

function syncAnalyzeMethodReadout() {
  if (!analyzeMethodUsed) return;
  const summary = world.analyzeResult?.summary;
  const inputs = summary?.inputs;
  if (!inputs) {
    analyzeMethodUsed.textContent = "—";
    analyzeMethodUsed.className = "value";
    analyzeMethodUsed.title = "";
    return;
  }
  const used = String(inputs.saddle_method || "auto");
  const requestedAtRun = String(inputs.saddle_method_requested ?? used);
  const selectedNow = String(analyzeSaddleMethodSelect?.value || "auto");
  const stale = selectedNow !== requestedAtRun;
  const mismatched = requestedAtRun !== "auto" && used !== requestedAtRun;
  const chainFallback = Boolean(inputs.chain_arclength_fallback)
    || (requestedAtRun === "chain" && used === "arclength" && inputs.rigid_shift);
  const chainFailure = Boolean(analyzeChainFailureWarning(summary));
  const minmodeWideFallback = Boolean(inputs.minmode_wide_fallback);
  if (chainFailure) {
    analyzeMethodUsed.textContent = `${used} (NO certified path)`;
  } else if (chainFallback) {
    analyzeMethodUsed.textContent = `${used} (chain unavailable: anchor-free model — set gauge pin_321 or add anchors)`;
  } else if (minmodeWideFallback) {
    analyzeMethodUsed.textContent = `${used} (wide seeds fallback)`;
  } else if (mismatched) {
    analyzeMethodUsed.textContent = `${used} (requested ${requestedAtRun})`;
  } else if (stale) {
    analyzeMethodUsed.textContent = `${used} (stale — re-run Analyze)`;
  } else {
    analyzeMethodUsed.textContent = used;
  }
  analyzeMethodUsed.className = `value ${stale || mismatched || chainFailure ? "warn" : ""}`;
  analyzeMethodUsed.title = chainFailure
    ? "The chain string did not converge to a certified index-1 path. Try minmode; default seeds now expand automatically when needed."
    : chainFallback
      ? "Chain cannot use a rigid projection gauge. Select pin_321 or add physical anchors, then re-run Analyze."
      : minmodeWideFallback
        ? `Default minmode seeds found no certified saddle; retried with ${inputs.minmode_wide_alphas?.join(", ") || "wide"} seeds.`
        : mismatched
          ? `The analyzer returned ${used} after ${requestedAtRun} was requested.`
          : stale
            ? `The selected method is ${selectedNow}; re-run Analyze to update this result.`
            : `Last analysis requested ${requestedAtRun}.`;
}

function drawAnalyzeCurve() {
  if (!analyzeCurve) return;
  const wrap = analyzeCurve.closest(".analyze-curve-wrap") || analyzeCurve.parentElement;
  const rows = analyzeScrubRows();
  // Progressive disclosure (Shuto: グラフ解析前からグラフを出さない). The plot is
  // summoned only once Mark A/B + Analyze have produced a path (≥2 states). The
  // old empty bordered box with a sans-serif "Mark A/B, then Analyze" caption was
  // exactly the premature UI to cut — hide the whole chart until it has data.
  if (wrap) wrap.style.display = rows.length < 2 ? "none" : "";
  if (rows.length < 2) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const rect = analyzeCurve.getBoundingClientRect();
  const width = Math.max(1, Math.round((rect.width || 300) * dpr));
  const height = Math.max(1, Math.round((rect.height || 150) * dpr));
  if (analyzeCurve.width !== width || analyzeCurve.height !== height) {
    analyzeCurve.width = width;
    analyzeCurve.height = height;
  }
  const ctx = analyzeCurve.getContext("2d");
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--panel") || "#22262c";
  ctx.fillRect(0, 0, width, height);
  const pad = 18 * dpr;
  ctx.strokeStyle = "rgba(174,184,190,0.35)";
  ctx.lineWidth = 1 * dpr;
  ctx.strokeRect(pad, pad, width - 2 * pad, height - 2 * pad);
  const es = rows.map((row) => Number(row.E_rel));
  const eMin = Math.min(0, ...es);
  const eMax = Math.max(1.0e-9, ...es);
  const plotW = width - 2 * pad;
  const plotH = height - 2 * pad;
  ctx.save();
  ctx.font = `${9 * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.fillStyle = "rgba(238,242,244,0.72)";
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(`E [model units]`, width - pad - 4 * dpr, pad + 4 * dpr);
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.fillText("arc length", width - pad - 4 * dpr, height - pad - 3 * dpr);
  ctx.restore();
  const xOf = (index) => pad + (index / Math.max(rows.length - 1, 1)) * plotW;
  const yOf = (e) => pad + plotH - ((e - eMin) / Math.max(eMax - eMin, 1.0e-9)) * plotH;
  ctx.beginPath();
  rows.forEach((row, index) => {
    const x = xOf(index);
    const y = yOf(Number(row.E_rel));
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue("--active").trim() || "#48d2b6";
  ctx.lineWidth = 2 * dpr;
  ctx.stroke();
  const selected = Math.max(0, Math.min(rows.length - 1, Number(analyzeScrub?.value || world.analyzeScrubIndex || 0)));
  rows.forEach((row, index) => {
    const x = xOf(index);
    const y = yOf(Number(row.E_rel));
    ctx.beginPath();
    ctx.arc(x, y, (index === selected ? 4 : 2.4) * dpr, 0, Math.PI * 2);
    ctx.fillStyle = index === selected ? "#ffd166" : "#eef2f4";
    ctx.fill();
  });
  const landmarks = rows
    .map((row, index) => ({ row, index, label: String(row?.point || "") }))
    .filter(({ row, label }) => row?.point_type === "saddle" || label === "A" || label === "B");
  ctx.save();
  ctx.font = `${8 * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.lineWidth = 1.5 * dpr;
  for (const { row, index, label } of landmarks) {
    const x = xOf(index);
    const y = yOf(Number(row.E_rel));
    const name = row.point_type === "saddle" ? "saddle" : label;
    const below = y < pad + 16 * dpr;
    ctx.beginPath();
    ctx.arc(x, y, 5.5 * dpr, 0, Math.PI * 2);
    ctx.strokeStyle = row.point_type === "saddle" ? "#ff9f68" : "#7bdff2";
    ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle;
    ctx.textAlign = index > rows.length * 0.72 ? "right" : "left";
    ctx.textBaseline = below ? "top" : "bottom";
    const labelX = x + (ctx.textAlign === "right" ? -6 : 6) * dpr;
    const labelY = y + (below ? 7 : -7) * dpr;
    const landmarkLabel = row.point_type === "saddle" ? name : `${name} well`;
    ctx.fillText(`${landmarkLabel} ${formatSignedEnergy(row.E_rel)}`, labelX, labelY);
  }
  ctx.restore();
}

function scrubIndexFromCurveEvent(event) {
  const rows = analyzeScrubRows();
  if (!rows.length) return 0;
  const rect = analyzeCurve.getBoundingClientRect();
  const padCss = 18;
  const plotLeft = rect.left + padCss;
  const plotWidth = Math.max(1, rect.width - 2 * padCss);
  const u = Math.max(0, Math.min(1, (event.clientX - plotLeft) / plotWidth));
  return Math.max(0, Math.min(rows.length - 1, Math.round(u * (rows.length - 1))));
}

function showAnalyzeCurveTooltip(event) {
  if (!analyzeCurveTooltip) return;
  const entry = analyzeScrubEntry(scrubIndexFromCurveEvent(event));
  if (!entry) {
    analyzeCurveTooltip.hidden = true;
    return;
  }
  const row = entry.row;
  const arc = Number(row.arc_length ?? row.s);
  const h = Number(row.reaction_h ?? row.h);
  analyzeCurveTooltip.textContent = `#${entry.stateIndex} · arc=${Number.isFinite(arc) ? arc.toFixed(3) : "—"} · E_rel=${formatEnergy(row.E_rel)} · h=${Number.isFinite(h) ? h.toFixed(3) : "—"}`;
  const rect = analyzeCurve.getBoundingClientRect();
  analyzeCurveTooltip.hidden = false;
  const tooltipWidth = Math.min(rect.width - 12, analyzeCurveTooltip.offsetWidth || 0);
  const pointerX = event.clientX - rect.left;
  const preferredLeft = pointerX + 8 + tooltipWidth <= rect.width - 6
    ? pointerX + 8
    : pointerX - tooltipWidth - 8;
  const left = Math.max(6, Math.min(rect.width - tooltipWidth - 6, preferredLeft));
  const top = Math.max(6, Math.min(rect.height - 26, event.clientY - rect.top - 24));
  analyzeCurveTooltip.style.left = `${left}px`;
  analyzeCurveTooltip.style.top = `${top}px`;
}

function updateModelHud(state) {
  const model = state.playgroundModel;
  if (!model) {
    modelBadge.textContent = "Miura sheet";
    modelBadge.title = "";
    topologyBadge.textContent = "χ 1";
    topologyBadge.title = "";
    fabricationBadge.hidden = true;
    fabricationBadge.textContent = "";
    fabricationBadge.title = "";
    if (heftBadge) heftBadge.hidden = true;
    return;
  }
  if (heftBadge) {
    const verts = Math.round((state.positions?.length || 0) / 3);
    if (verts > 0) {
      const heavy = verts >= HEAVY_VERT_THRESHOLD;
      heftBadge.hidden = false;
      heftBadge.textContent = heavy ? `${verts} v ⚠` : `${verts} v`;
      heftBadge.dataset.heavy = String(heavy);
      heftBadge.title = heavy
        ? `Heavy model (${verts} vertices) — build and solve are slow; fold/drag may stutter.`
        : `${verts} vertices`;
    } else {
      heftBadge.hidden = true;
    }
  }
  const stiffnessSource = state.params?.stiffnessSource || world.stiffnessSource || "user";
  const stiffnessMismatch = Boolean(state.params?.stiffnessMismatch ?? world.stiffnessMismatch);
  const materialBadge = stiffnessSource === "file" ? "mat:file" : stiffnessMismatch ? "mat:user≠file" : "mat:user";
  modelBadge.textContent = `${model.name || "imported model"} · ${materialBadge}`;
  modelBadge.dataset.materials = stiffnessSource;
  modelBadge.dataset.materialMismatch = String(stiffnessMismatch);
  modelBadge.title = [model.vertex_class || model.description || "", stiffnessMismatch
    ? "Current material controls differ from the JSON declaration. Use 'apply loaded file' to restore reproducibility."
    : `Material source: ${stiffnessSource}`].filter(Boolean).join(" · ");
  const chi = model.topology?.euler_characteristic;
  const welds = model.topology?.weld_pair_count;
  topologyBadge.textContent = Number.isFinite(Number(chi))
    ? `χ ${chi}${Number.isFinite(Number(welds)) && welds > 0 ? ` | welds ${welds}` : ""}`
    : "χ ?";
  topologyBadge.title = model.vertex_class || "";
  const wedge = (model.weld_records || []).find((record) => record.type === "wedge_join");
  fabricationBadge.hidden = !wedge;
  fabricationBadge.textContent = wedge ? weldFabricationNote(wedge) : "";
  fabricationBadge.title = wedge?.fabrication_instruction || "";
}

function energyCurveSignature(state = world.state) {
  if (!state) return "";
  const model = state.playgroundModel;
  const push = model?.interaction_hints?.reference_push_path;
  const snap = model?.interaction_hints?.reference_snap_path;
  return [
    state.modelSource || "sheet",
    model?.name || "sheet",
    state.bars?.length || 0,
    state.hinges?.length || 0,
    push?.target_heights_forward?.length || 0,
    snap?.pins?.length || 0,
  ].join("|");
}

function requestEnergyCurve(force = false) {
  if (!world.state || world.energyCurvePending) return;
  const signature = energyCurveSignature(world.state);
  if (!force && signature && signature === world.energyCurveSignature && world.energyCurve) return;
  world.energyCurvePending = true;
  world.energyCurveSignature = signature;
  world.energyCurveRequestId += 1;
  worker.postMessage({ type: "sampleEnergyCurve", requestId: world.energyCurveRequestId, samples: 50 });
}

function scheduleEnergyCurve(force = false) {
  if (!world.energyMode) return;
  clearTimeout(world.energyCurveTimer);
  world.energyCurveTimer = window.setTimeout(() => requestEnergyCurve(force), 120);
}

function refreshVisuals() {
  if (!world.state) return;
  rebuildLines(world.state);
  updateSurface(world.state);
  updateLinePositions(world.bars, world.state);
  updateLinePositions(world.hinges, world.state);
  updateNodes(world.state);
  applyElementStyles();
}

// ⑰ progressive disclosure: show only the clip input / color-scale legend for
// whichever view (or none) is currently active.
function syncStrainScaleVisibility() {
  residualMaxRow.hidden = world.strainView !== "residual";
  axialClipRow.hidden = world.strainView !== "axial";
  barClipRow.hidden = world.strainView !== "bar";
  residualScale.hidden = world.strainView !== "residual";
  axialScale.hidden = world.strainView !== "axial";
  barScale.hidden = world.strainView !== "bar";
  energyScale.hidden = !world.energyMode;
  autoClipRow.hidden = world.strainView === "off";
}

// Canonical ⑰ entry point: "off" | "axial" | "residual". Also the twin/describe
// surfaced method (playgroundAPI.setStrainView) — see api object below.
function setStrainView(view) {
  const next = view === "axial" || view === "residual" || view === "bar" ? view : "off";
  world.strainView = next;
  world.strainMode = next !== "off";
  if (world.strainMode) world.energyMode = false;
  strainViewSelect.value = next;
  energyToggle.setAttribute("aria-pressed", String(world.energyMode));
  energyToggle.textContent = world.energyMode ? "on" : "off";
  syncStrainScaleVisibility();
  // Re-fit the clip to the newly-active view's distribution when Auto clip is on.
  if (world.autoClip) autoClipFit(world.state);
  refreshVisuals();
  publishAgentState();
}

// Back-compat boolean wrapper: true meant "show the (only, residual) strain
// view" before the ⑰ split. Used by the transient snap-event flash below, which
// wants a quick on/off without deciding axial vs residual.
function setStrainMode(enabled) {
  setStrainView(enabled ? "residual" : "off");
}

function setEnergyMode(enabled) {
  world.energyMode = Boolean(enabled);
  if (world.energyMode) {
    world.strainView = "off";
    world.strainMode = false;
    strainViewSelect.value = "off";
  }
  energyToggle.setAttribute("aria-pressed", String(world.energyMode));
  energyToggle.textContent = world.energyMode ? "on" : "off";
  syncStrainScaleVisibility();
  if (world.energyMode) scheduleEnergyCurve(true);
  refreshVisuals();
  publishAgentState();
}

// Shuto要望 (2026-07-07) / UI↔API parity: playgroundAPI-surfaced entry point for
// the "foldability" toggle, same shape as setStrainView/setEnergyMode above.
function setFoldabilityColoring(enabled) {
  world.foldabilityColoring = Boolean(enabled);
  foldabilityToggle.setAttribute("aria-pressed", String(world.foldabilityColoring));
  drawCreasePattern();
  updateFoldabilityOverlay(world.state);
  requestRender("foldabilityColoring");
  publishAgentState();
}

function getFoldabilityColoring() {
  return world.foldabilityColoring;
}

foldabilityToggle.addEventListener("click", () => setFoldabilityColoring(!world.foldabilityColoring));

// UI↔API parity: same shape as setFoldabilityColoring above. Pre-existing
// kLabelToggle had no playgroundAPI entry point before this pass.
function setKLabels(enabled) {
  world.cpShowK = Boolean(enabled);
  kLabelToggle.setAttribute("aria-pressed", String(world.cpShowK));
  drawCreasePattern();
  publishAgentState();
}

function getKLabels() {
  return world.cpShowK;
}

function playSnapClick() {
  if (world.snapMuted) return;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return;
  const context = world.snapAudioContext || new AudioCtor();
  world.snapAudioContext = context;
  if (context.state === "suspended") context.resume();
  const start = context.currentTime;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = "square";
  oscillator.frequency.setValueAtTime(980, start);
  oscillator.frequency.exponentialRampToValueAtTime(260, start + 0.045);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(0.08, start + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.055);
  oscillator.connect(gain).connect(context.destination);
  oscillator.start(start);
  oscillator.stop(start + 0.06);
}

function handleSnapEvent(event) {
  if (!event || event.type !== "snap" || world.snapIds.has(event.snapId)) return;
  world.snapIds.add(event.snapId);
  world.snapEvents.push({ ...event, receivedAt: new Date().toISOString() });
  if (world.snapEvents.length > 40) world.snapEvents.splice(0, world.snapEvents.length - 40);
  const wasStrainMode = world.strainMode;
  const wasEnergyMode = world.energyMode;
  clearTimeout(world.snapFlashTimer);
  clearTimeout(world.snapKinkTimer);
  document.body.classList.add("snap-flash");
  if (!wasEnergyMode) setStrainMode(true);
  const kink = Math.max(2, Math.min(98, 100 * Number(event.energyAfter || 0) / Math.max(world.energyMax, 1.0e-8)));
  energyBar.style.setProperty("--snap-kink-x", `${kink}%`);
  energyBar.classList.add("snap-kink");
  dragHint.textContent = `snap ${event.flippedCreases?.length || 0} creases`;
  playSnapClick();
  world.snapFlashTimer = window.setTimeout(() => {
    document.body.classList.remove("snap-flash");
    if (!wasEnergyMode && !wasStrainMode) setStrainMode(false);
  }, 300);
  world.snapKinkTimer = window.setTimeout(() => {
    energyBar.classList.remove("snap-kink");
  }, 60000);
  publishAgentState();
}

function mergeSnapConfirmation(event) {
  if (!event || event.type !== "snap" || !world.snapIds.has(event.snapId)) return;
  const index = world.snapEvents.findIndex((row) => row.snapId === event.snapId);
  if (index < 0) return;
  world.snapEvents[index] = {
    ...world.snapEvents[index],
    ...event,
    layers: { ...(world.snapEvents[index].layers || {}), ...(event.layers || {}) },
  };
}

// ====================================================================
// Phase2 mode chip (NobleEuler): intent label + branch-flip surfacing.
// ====================================================================
const modeChip = document.getElementById("modeChip");
const modeNote = document.getElementById("modeNote");
let modeLastBranch = null;
let modeNoteTimer = null;
function flashModeNote(text) {
  if (!modeNote) return;
  modeNote.textContent = text;
  modeNote.classList.add("show");
  if (modeNoteTimer) clearTimeout(modeNoteTimer);
  modeNoteTimer = setTimeout(() => { modeNote.classList.remove("show"); }, 2600);
}
function updateModeChip(state) {
  if (!modeChip || !state) return;
  const converged = state.success !== false;
  const branch = (typeof driveMockBranch === "function" && Array.isArray(state.hinges)) ? driveMockBranch(state) : null;
  if (converged) {
    modeChip.dataset.mode = "reference";
    modeChip.textContent = "Reference · exact";
    // Track the committed branch silently. A branch CHANGE is surfaced by the
    // operator that caused it (node-dynamics release / drive), NOT on every
    // settle — a fold ramp legitimately crosses branches each step and must
    // stay quiet (avoids the per-frame notification flood flagged in review).
    modeLastBranch = branch;
  } else {
    modeChip.dataset.mode = "fast";
    modeChip.textContent = "Fast · live";
  }
}
// Operators (node-dynamics release, drive) call this to announce a genuine
// branch flip — a snap — instead of the chip guessing from a noisy stream.
function announceBranchOutcome(before, after) {
  if (before !== null && after !== null && before !== after) {
    flashModeNote("settled to a new state");
    return true;
  }
  return false;
}

function updateReadout(state) {
  world.energyMax = Math.max(world.energyMax * 0.985, state.energy * 1.25, 1e-8);
  world.energyElementMax = Math.max(world.energyElementMax * 0.985, state.energyDiagnostics?.maxElement || 0, 1e-8);
  energyValue.textContent = state.energy.toExponential(2);
  // Split the old single "strain" readout into crease-fit residual vs facet
  // bending (worker payload maxCreaseResidual / maxFacetBend). Falls back to the
  // legacy maxFaceStrain when an older worker state lacks the split fields.
  const creaseResid = state.maxCreaseResidual ?? state.maxFaceStrain ?? 0;
  const facetBend = state.maxFacetBend ?? 0;
  strainValue.textContent = `${creaseResid.toFixed(1)} / ${facetBend.toFixed(1)} deg`;
  strainValue.title = `crease-fit residual ${creaseResid.toFixed(1)}° · facet bending ${facetBend.toFixed(1)}°`;
  // Cache the last state that actually carries strain arrays, so autoClipFit can fit even
  // when it's later handed a lean frameState (toggle-while-idle).
  if (state?.energyDiagnostics?.bars?.length || state?.nodeAxialStrain?.length || state?.nodeHingeResidualDeg?.length) {
    world.strainDiagState = state;
  }
  autoClipFit(state);
  // Shuto要望 (2026-07-09): keep the Differential readout + auto-fit clip live as the model
  // deforms (Δθ vs the marked reference recomputes each state update).
  if (world.diff?.active) {
    if (world.diff.autoClip) fitDiffClip();
    syncDiffUI();
  }
  if (typeof syncFoldSliderMirror === "function") syncFoldSliderMirror();
  // Phase2 (Shuto): accumulate (fold progress p, strain energy) samples for the Fold energy plot.
  // Keyed by p (slider step 0.01) so revisiting the same p overwrites; cleared on model/preset/reset.
  if (Number.isFinite(state.energy)) {
    // Use the fold progress the state was SOLVED at (worker echoes params), not the live
    // slider value — the solve is async, so the slider may have already moved on.
    const solvedP = state.params?.foldPercent ?? state.params?.foldProgress ?? state.restDepth ?? Number(inputs.fold.value);
    const fp = Math.round(Number(solvedP) * 100) / 100;
    if (Number.isFinite(fp)) {
      world.foldEnergy.set(fp, { p: fp, energy: Math.max(0, state.energy), crease: creaseResid, facet: facetBend });
    }
  }
  const stepMs = state.elapsedMs || 0;
  const overBudget = stepMs > 16;
  perfValue.textContent = `${stepMs ? stepMs.toFixed(1) : "0.0"} ms${state.creaseRepresentation === "compliant" ? " · compliant" : ""}${overBudget ? " ⚠" : ""}`;
  perfValue.title = overBudget ? "Step time exceeds the 16 ms/frame budget — toggle Crease to simple for smoother interaction" : "";
  // Sync the Crease toggle to the worker's chosen representation + availability
  const allowed = state.creaseRepresentationAllowed || [];
  const canCompliant = allowed.includes("compliant");
  creaseRow.hidden = !canCompliant;
  if (canCompliant && state.creaseRepresentation) {
    creaseRepresentationUI = state.creaseRepresentation;
    creaseToggle.textContent = state.creaseRepresentation;
    creaseToggle.setAttribute("aria-pressed", String(state.creaseRepresentation === "compliant"));
  }
  energyFill.style.width = `${Math.max(1, Math.min(100, 100 * state.energy / world.energyMax))}%`;
  energyMaxTick.textContent = `${formatEnergyTick(energyScaleMax(state))} E`;
  const moving = (state.selectedNodes || []).length > 1 ? `move ${state.selectedNodes.length}` : (state.selectedNode !== null ? `drag node ${state.selectedNode}` : "relax");
  const selection = selectedCanonicalNodes();
  const selectionLabel = selection.length ? ` · sel ${selection.length}` : "";
  const release = state.releaseRelaxation;
  const releaseLabel = release && release.passes > 1
    ? ` · release ${release.passes}x${release.converged ? "" : " not converged"}`
    : "";
  // Phase2 §7: middot separators (matches readout titles + cp-status) instead of a raw pipe debug string
  statusEl.textContent = `${moving}${selectionLabel} · pins ${pinSummary(state)} · ${state.iterations} iter · grad ${state.gradientNorm.toExponential(1)} · bars ${state.integrity.max_bar_strain.toExponential(1)}${releaseLabel}`;
  updateModelHud(state);
  updateFoldabilityBadge();
  if (state.snapEvent) handleSnapEvent(state.snapEvent);
  if (state.lastSnapEvent) mergeSnapConfirmation(state.lastSnapEvent);
  updateModeChip(state);
  updateNodeDynUI(state);
  publishAgentState();
}

function applyFoldFrame(frame) {
  if (!world.state || world.foldWeldActive || !frame?.positions) return;
  const positions = ArrayBuffer.isView(frame.positions) ? frame.positions : Array.from(frame.positions);
  if (!world.positions || positions.length !== world.positions.length) return;
  const frameState = { ...world.state, positions };
  world.positions = positions;
  updateBounds(positions);
  updateSurface(frameState);
  updateLinePositions(world.bars, frameState);
  updateLinePositions(world.hinges, frameState);
  updateNodes(frameState);
  updatePinAxes(frameState);
  updateGuides(frameState);
  if (world.foldWeldDeclaration) syncWeldDeclarationUI();
  requestRender("fold-frame");
}

function applyState(state) {
  world.pending = false;
  world.liveFoldCommitPending = false;
  if (state.type === "error") {
    clearSettled("error");
    statusEl.textContent = state.message;
    world.releaseQueuedAfterPending = false;
    resolveSolverStateWaiters(state);
    // A rejected editEdge (e.g. "only crease simulation edges are editable") must not
    // strand the rest of a queued pattern-continuation batch — this branch returns
    // before the normal post-step drain further down, so drain here too, and surface
    // the failure per-edge instead of leaving the earlier optimistic weld-status text.
    if (world.queuedSeamPatternEdits?.length) {
      if (typeof setFoldWeldStatus === "function") {
        setFoldWeldStatus(`edit rejected: ${state.message}`, "error");
      }
      drainQueuedSeamPatternEdits();
    }
    return;
  }
  const releaseState = Boolean(state.releaseRelaxation);
  const queuedReleaseStillPending = Boolean(world.releaseQueuedAfterPending && !releaseState);
  if (releaseState) world.releaseQueuedAfterPending = false;
  // offload/import-centric (NobleEuler): a real model state has landed — dismiss the
  // "import a model to begin" boot overlay. Use style.display (not .hidden) because the
  // overlay sets inline display:flex, which would outrank the [hidden] UA rule.
  if (importPrompt && importPrompt.style.display !== "none" && state.positions) importPrompt.style.display = "none";
	      // Phase2 (NobleEuler): the model build finished — tear down the build overlay.
	      if (world.loading && state.positions) endLoad();
	      if (state.positions) world.loadingStalled = false;
  // W2-3→MVP (RainyTuring): while the fold→weld→close view owns the render,
  // swallow any in-flight relax-step state (a step queued before the gate took
  // effect) so it cannot overwrite the fold-weld coordinates. User-initiated
  // model loads clear world.foldWeldActive first, so their state is NOT swallowed.
  if (world.foldWeldActive) return;
  // Analyze scrub owns the same static preview lane. postStep() prevents new
  // relax work, but a reply already in flight when scrub began can still land
  // here; swallowing it keeps the explicitly keyed row/state coordinates visible.
  // Deliberate model/solver actions clear analyzeScrubActive before posting work.
  if (world.analyzeScrubActive) return;
  world.analyzeScrubActive = false;
  const previousPositions = world.positions;
  if ((state.anchorVersion || 0) < world.anchorRequestId && world.userAnchors !== undefined) {
    const nodeCount = state.positions.length / 3;
    const anchorInfo = effectiveAnchors(state.defaultAnchors, world.userAnchors, nodeCount);
    state = {
      ...state,
      anchors: anchorInfo.anchors,
      anchorMode: anchorInfo.mode,
      anchorVersion: world.anchorRequestId,
      userAnchors: world.userAnchors === null ? null : cloneAnchors(world.userAnchors),
    };
  }
  const nextAnchorSignature = `${state.anchorMode || "default"}:${anchorSignature(state.anchors)}`;
  const nextGuideSignature = guideSignature(state);
  const nextRenderTopologyKey = renderTopologyKey(state);
  const topologyChanged = !world.state
    || world.modelSource !== (state.modelSource || "sheet")
    || world.renderTopologyKey !== nextRenderTopologyKey
    || world.anchorSignature !== nextAnchorSignature;
  if (state.importedDevelopableFold == null && world.osLiveFoldPayloadEligible === true) {
    state = {
      ...state,
      importedDevelopableFold: true,
      osLiveFoldEligibility: world.osLiveFoldEligibility ? JSON.parse(JSON.stringify(world.osLiveFoldEligibility)) : null,
    };
  }
  world.state = state;
  // Exact imports (ledger rows, export/import checkpoints, CP history) already
  // carry the authoritative normalized fold state. Reflect it into both DOM
  // controls without dispatching input/change: dispatch would rebuild/step and
  // mutate the checkpoint we have just restored.
  if (state.checkpointRestored === true) syncFoldControlsFromCheckpoint(state);
  world.modelSource = state.modelSource || "sheet";
  world.renderTopologyKey = nextRenderTopologyKey;
  world.anchorSignature = nextAnchorSignature;
  world.userAnchors = state.userAnchors === null ? null : cloneAnchors(state.userAnchors);
  world.positions = state.positions;
  world.pattern = patternFromState(state);
  const weldedClosedForDiagnostics = Boolean(state.playgroundModel?.interaction_hints?.welded_closed);
  world.vertexDiagnostics = computeVertexDiagnostics(
    weldedClosedForDiagnostics ? patternWithFlatDevForDiagnostics(world.pattern) : world.pattern,
  );
  // Update facetToggle disabled state based on whether this model has facet edges.
  // Shuto実機フィードバック (2026-07-07): this used to check ONLY pattern.edges'
  // role==="facet" — but parametric/sheet-generated models (e.g. the default Miura
  // sheet) never tag their solver-added triangulation diagonals with role "facet"
  // at the pattern level, even though those same diagonals exist as real
  // kind==="facet_bend" hinges and DO render in the 3D view (see lineBatchStyleForHinge).
  // The button was disabled — "not working" — for exactly the models whose 3D view
  // most needed a diagonal toggle. Checking state.hinges too fixes that.
  {
    const hasFacets = (world.pattern?.edges || []).some((e) => e.role === "facet")
      || (state.hinges || []).some((h) => h.kind === "facet_bend");
    facetToggle.disabled = !hasFacets;
    facetToggle.title = hasFacets ? "Show/hide diagonal hinge edges" : "No diagonal edges in this model";
    if (!hasFacets && world.cpShowFacet) {
      world.cpShowFacet = false;
      facetToggle.setAttribute("aria-pressed", "false");
    }
  }
  updateFoldWeldExplicitVisibility(state.playgroundModel);
  world.energyElementMax = Math.max(world.energyElementMax * 0.985, state.energyDiagnostics?.maxElement || 0, 1e-8);
  pruneSelection();
  syncEdgeMenu();
  syncOpenPinMenu(state);
  updateBounds(state.positions);
  if (topologyChanged) {
    // Seed untouched sessions from THIS model's median bar length. Once the
    // user/API/a restored View has authored a size, model topology and raw-unit
    // changes must preserve it (the geometry radius is baked in at construction).
    if (!world.markerSizeExplicit) world.markerBaseSize = autoMarkerBaseSize(state);
    if (markerSizeSlider) markerSizeSlider.value = String(world.markerBaseSize);
    rebuildLines(state);
    rebuildNodes(state);
    rebuildPinAxes(state);
    // Node dynamics: a new model/reset invalidates any in-flight hold.
    world.nodeHold = false;
    world.nodeAwaitSettle = false;
    // Reset cp view zoom/pan on model change
    world.cpZoom = 1;
    world.cpTx = 0;
    world.cpTy = 0;
  }
  if (world.guideSignature !== nextGuideSignature) {
    world.guideSignature = nextGuideSignature;
    rebuildGuides(state);
  }
  updateSurface(state);
  updateLinePositions(world.bars, state);
  updateLinePositions(world.hinges, state);
  updateNodes(state);
  updatePinAxes(state);
  updateGuides(state);
  applyElementStyles();
  updateReadout(state);
  if (world.cpEditAppliedNotice) {
    statusEl.textContent = world.cpEditAppliedNotice;
    world.cpEditAppliedNotice = null;
  }
  updateHingeResidualBadge(); // msg 4361: live per-crease (θ−rest) observation chip
  updateSettledFromState(state, previousPositions);
  if (state.checkpointRestored === true) {
    // An Apply-history snapshot is already the exact quiescent state selected by
    // the user. Do not let animate() immediately post a relax step and mutate it
    // after the no-advance worker restore.
    world.settled = true;
    world.settleStableFrames = SETTLE_STABLE_FRAMES;
    world.settleLastMaxDelta = 0;
    world.settleLastGradient = Number(state.gradientNorm) || 0;
    world.settleLastReason = "cp-history-restored";
  }
  // PLAN_self_intersection_contact P3: the actual settle-edge fire lives in animate()
  // (polls world.settled every frame, catching bypass paths like applyOsOracleFrame /
  // applyAnalyzeScrubState that set world.settled=true without going through applyState
  // at all — see world.selfIntersections's comment). Here we only handle the
  // model-load case: drop the previous model's stale count/highlight immediately so
  // the badge doesn't show an old model's warning while the new one is still relaxing
  // toward settle, and re-arm the edge detector so the new model's eventual settle
  // fires a fresh check even if it happens to already read settled===true this tick.
  if (topologyChanged) {
    world.selfIntersections = null;
    world.selfIntersectionsSettledPrev = false;
    if (typeof clearSelfIntersectionHighlight === "function") clearSelfIntersectionHighlight();
    if (typeof updateSelfIntersectionBadge === "function") updateSelfIntersectionBadge();
  }
  scheduleEnergyCurve(false);
  // W2-3 (RainyTuring): surface the drive result, then fire any queued drive
  // (a click that landed while a relax step was in flight).
  if (world.pendingDrive && typeof renderDriveResult === "function") {
    renderDriveResult(state, world.pendingDrive);
    world.pendingDrive = null;
  }
  if (world.queuedDrive && !world.pending && !world.pendingDrive && typeof driveEdge === "function") {
    const queued = world.queuedDrive;
    world.queuedDrive = null;
    driveEdge(queued.edgeId, queued.targetDeg);
  }
  if (world.queuedWeldPairFlips?.length && !world.pending && !world.foldWeldActive) {
    drainQueuedWeldPairFlips();
  }
  // Drain the next queued seam edit, OR — when the queue just emptied but a batch total
  // is still set — call drain once more so it hits its completion branch (announce "done"
  // + fill the progress bar to 100%). Without the seamPatternTotal term the last edit's
  // completion would never be surfaced (queue is already empty by then).
  if ((world.queuedSeamPatternEdits?.length || world.seamPatternTotal) && !world.pending && !world.pendingDrive) {
    drainQueuedSeamPatternEdits();
  }
  if (world.queuedSoftSpringTension != null && !world.pending) {
    const queuedTension = world.queuedSoftSpringTension;
    world.queuedSoftSpringTension = null;
    setSoftSpringTension(queuedTension);
  }
  if (world.queuedSoftSpringContraction != null && !world.pending) {
    const queuedContraction = world.queuedSoftSpringContraction;
    world.queuedSoftSpringContraction = null;
    setSoftSpringContraction(queuedContraction);
  }
  // Snap test (RainyTuring): keep the push/snap readout in sync with the live state.
  if (typeof updateSnapReadout === "function") updateSnapReadout(state);
  if (world.foldWeldDeclaration || world.foldWeldExplicitPairs?.length) {
    renderDeclaredWeldGuide();
    requestFoldWeldGapPreview();
  }
  // msg 4352: the state that just landed is the reset's own reply (resetToInitialState
  // set this flag right before posting {type:"reset",...} and world.foldWeldExplicitPairs
  // is no longer cleared there) — redraw the preserved pairs and, if a seam M/V propose
  // had been applied before the reset, redo it now that the fresh (but topologically
  // identical) model is in place. One-shot: cleared immediately so a later unrelated
  // state landing doesn't re-trigger it.
  if (world.reapplyWeldAfterReset) {
    world.reapplyWeldAfterReset = false;
    renderExplicitWeldPairs();
    syncWeldDeclarationUI();
    if (world.seamProposalApplied) applySeamPatternContinuation();
  }
	      syncSoftSpringUI();
	      rebuildSoftSpringGuides();
	      if (world.detachSoftSpringAfterWeldLoad) {
	        world.detachSoftSpringAfterWeldLoad = false;
	        if (world.state?.softSpring?.attached) {
	          detachSoftSprings({ status: "soft spring auto-detached after weld" });
	        } else {
	          setSoftSpringStatus("soft spring detached after weld", "info");
	        }
	      }
	      if (queuedReleaseStillPending) {
    world.pending = true;
    clearSettled("queued-release");
  }
  updateAnalyzeSafeReleaseState(state);
  if (!queuedReleaseStillPending) resolveSolverStateWaiters(state);
}

function pointerNdc(event) {
  const rect = canvas.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
}

function nearestNodeFromEvent(event, maxPixels = 30) {
  const projected = new THREE.Vector3();
  let bestNode = null;
  let bestDistance = maxPixels;
  if (world.nodeBatch) {
    const rect = canvas.getBoundingClientRect();
    const nodeIds = world.nodeBatch.userData.nodeIds || [];
    const anchoredFlags = world.nodeBatch.userData.anchored || [];
    root.updateWorldMatrix(true, false);
    for (let instance = 0; instance < nodeIds.length; instance += 1) {
      const node = nodeIds[instance];
      const anchored = Boolean(anchoredFlags[instance]);
      if (anchored ? !world.pinVisible : !world.sphereVisible) continue;
      const lift = anchored ? 0.14 / Math.max(world.scale, 1.0e-6) : 0;
      projected.set(
        world.positions[3 * node],
        world.positions[3 * node + 1],
        world.positions[3 * node + 2] + lift
      );
      projected.applyMatrix4(root.matrixWorld).project(camera);
      const x = (projected.x * 0.5 + 0.5) * canvas.clientWidth + rect.left;
      const y = (-projected.y * 0.5 + 0.5) * canvas.clientHeight + rect.top;
      const distance = Math.hypot(event.clientX - x, event.clientY - y);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestNode = node;
      }
    }
    return bestNode;
  }
  for (const marker of world.nodes) {
    marker.getWorldPosition(projected);
    projected.project(camera);
    const x = (projected.x * 0.5 + 0.5) * canvas.clientWidth + canvas.getBoundingClientRect().left;
    const y = (-projected.y * 0.5 + 0.5) * canvas.clientHeight + canvas.getBoundingClientRect().top;
    const distance = Math.hypot(event.clientX - x, event.clientY - y);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestNode = marker.userData.node;
    }
  }
  return bestNode;
}

function referencePathForNode(node) {
  const path = activeReferenceSnapPath();
  return path?.node === node && Array.isArray(path.pins) && path.pins.length > 1 ? path.pins : null;
}

function nearestPathProgress(pins, position) {
  let bestIndex = 0;
  let bestDistance = Infinity;
  for (let index = 0; index < pins.length; index += 1) {
    const pin = pins[index];
    const distance = Math.hypot(pin[0] - position[0], pin[1] - position[1], pin[2] - position[2]);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  return bestIndex / Math.max(pins.length - 1, 1);
}

function pathPointAt(pins, progress) {
  const scaled = Math.max(0, Math.min(1, progress)) * (pins.length - 1);
  const left = Math.floor(scaled);
  const right = Math.min(pins.length - 1, left + 1);
  const u = scaled - left;
  return [0, 1, 2].map((axis) => pins[left][axis] * (1 - u) + pins[right][axis] * u);
}

function nodePosition(node) {
  return [
    world.positions[3 * node],
    world.positions[3 * node + 1],
    world.positions[3 * node + 2],
  ];
}

function currentSolverSeedPositions() {
  if (!world.osLiveFoldHold || !world.osLiveFoldPayloadEligible) return null;
  if (!world.positions || !world.positions.length) return null;
  return Array.from(world.positions);
}

function currentRuntimeRestParams() {
  const stateParams = world.state?.params && typeof world.state.params === "object" ? world.state.params : null;
  const lastFrameProgress = Number(world.osLiveFoldLastFrame?.foldProgress);
  const diagnosticsProgress = Number(world.osLiveFoldDiagnostics?.realizedProgress);
  const stateProgress = Number(
    stateParams?.foldProgress
      ?? stateParams?.foldPercent
      ?? stateParams?.restDepth,
  );
  const progress = Number.isFinite(lastFrameProgress) ? lastFrameProgress
    : Number.isFinite(diagnosticsProgress) ? diagnosticsProgress
    : Number.isFinite(stateProgress) ? stateProgress
    : null;
  const params = {
    ...readParams(),
    ...(stateParams || {}),
  };
  if (progress == null) return params;
  const foldProgress = normalizeFoldProgress(progress);
  return {
    ...params,
    foldPercent: foldProgress,
    foldProgress,
    foldDepth: foldPercentToFoldDepth(foldProgress),
    restDepth: foldProgress,
    restAngleDeg: foldPercentToRestAngleDeg(foldProgress),
    restAngleScale: foldProgress,
  };
}

function messageWithCurrentSolverSeed(message) {
  // Calls through this helper are deliberate model mutations (mechanics rebuild,
  // drive, drag, release, anchors, seam edits, soft springs). Their replies must
  // be allowed through applyState; only work already in flight when scrub began
  // is stale.
  exitAnalyzeScrubPreview(message?.type || "solver-action");
  const seedPositions = currentSolverSeedPositions();
  return seedPositions
    ? { ...message, seedPositions, seedReason: "os-live-held", runtimeRestParams: message.runtimeRestParams || currentRuntimeRestParams() }
    : message;
}

function axisConstraintMask(axis) {
  const index = Math.max(0, Math.min(2, Math.floor(Number(axis) || 0)));
  const axes = [0, 0, 0];
  axes[index] = 1;
  return axes;
}

const DRIVE_AXIS_NAMES = ["x", "y", "z"];

function dominantCoordinateAxis(vector) {
  if (!Array.isArray(vector) || vector.length !== 3) return null;
  let axis = 0;
  for (let candidate = 1; candidate < 3; candidate += 1) {
    if (Math.abs(vector[candidate]) > Math.abs(vector[axis])) axis = candidate;
  }
  return Number.isFinite(vector[axis]) ? axis : null;
}

function modelNameLooksKresling(state = world.state) {
  const names = [
    state?.playgroundModel?.name,
    world.flatFoldDoc?.name,
    world.osLiveFoldPayload?.name,
  ].filter(Boolean).join(" ");
  return /kresling/i.test(names);
}

function constraintsForAxisMove(nodes, axis, delta) {
  const push = nodes.some((node) => referencePushForNode(node)) ? activeReferencePushPath() : null;
  const moveNodes = push ? push.pushNodes : nodes;
  return moveNodes.map((node) => {
    const position = nodePosition(node);
    position[axis] += delta;
    return { node, position, axes: axisConstraintMask(axis) };
  });
}

function sendMoveStep(sign = 1, retry = 0) {
  if (!world.state) return false;
  if (world.pending) {
    if (retry >= 40) {
      dragHint.textContent = "move skipped: solver is still busy";
      return false;
    }
    if (retry === 0) dragHint.textContent = "waiting for solver before move...";
    setTimeout(() => sendMoveStep(sign, retry + 1), 75);
    return true;
  }
  const nodes = selectedCanonicalNodes();
  if (nodes.length === 0) return false;
  const step = Math.max(0, Number(moveStepInput.value) || 0);
  const delta = sign * step;
  if (Math.abs(delta) <= 1.0e-12) return false;
  world.nodeHold = true;
  world.pending = true;
  const axis = Number.isInteger(Number(world.nodeAxis)) ? Number(world.nodeAxis) : world.moveAxis;
  const constraints = constraintsForAxisMove(nodes, axis, delta);
  worker.postMessage(messageWithCurrentSolverSeed({ type: "drag", constraints, iterations: Number(inputs.iter.value), fastDrag: true }));
  const axisName = ["x", "y", "z"][axis];
  dragHint.textContent = `move ${nodes.length} vertex${nodes.length === 1 ? "" : "es"} ${axisName} ${delta.toFixed(2)} mm`;
  return true;
}

function normalizeSelectionDriveAxis(axis = "z") {
  const normalized = typeof axis === "string" ? DRIVE_AXIS_NAMES.indexOf(axis.toLowerCase()) : Number(axis);
  if (!Number.isInteger(normalized) || normalized < 0 || normalized > 2) {
    throw new Error("driveSelection axis must be 'x', 'y', 'z', 0, 1, or 2");
  }
  return normalized;
}

function normalizeSelectionDriveAxes(axes, axis) {
  if (axes == null) return axisConstraintMask(axis);
  if (!Array.isArray(axes) || axes.length !== 3) {
    throw new Error("driveSelection axes must be a 3-entry [x,y,z] mask");
  }
  const normalized = axes.map((value) => (Number(value) === 0 ? 0 : (Number(value) === 1 ? 1 : NaN)));
  if (normalized.some((value) => !Number.isFinite(value))) {
    throw new Error("driveSelection axes entries must be 0 or 1");
  }
  if (normalized[axis] !== 1) {
    throw new Error(`driveSelection axes must constrain the driven ${DRIVE_AXIS_NAMES[axis]} axis`);
  }
  return normalized;
}

function normalizeSelectionDriveNodes(nodes) {
  const requested = nodes === undefined ? selectedCanonicalNodes() : nodes;
  if (!Array.isArray(requested)) throw new Error("driveSelection nodes must be an array of node indices");
  const nodeCount = Math.floor((world.positions?.length || 0) / 3);
  const normalized = Array.from(new Set(requested.map(Number))).sort((a, b) => a - b);
  if (normalized.length === 0) {
    throw new Error("driveSelection requires at least one node; select nodes first or pass options.nodes");
  }
  for (const node of normalized) {
    if (!Number.isInteger(node) || node < 0 || node >= nodeCount) {
      throw new Error(`driveSelection node ${node} is outside the current 0..${Math.max(0, nodeCount - 1)} range`);
    }
  }
  return normalized;
}

function groupCentroid(nodes, positions = world.positions) {
  if (!Array.isArray(nodes) || nodes.length === 0) return null;
  const value = [0, 0, 0];
  for (const node of nodes) {
    for (let axis = 0; axis < 3; axis += 1) value[axis] += Number(positions[3 * node + axis]) || 0;
  }
  return value.map((entry) => entry / nodes.length);
}

function selectionGroupObservation(nodes, positions = world.positions, referenceAxisVector = null) {
  const nodeCount = Math.floor((positions?.length || 0) / 3);
  const selected = Array.from(new Set(nodes || [])).filter((node) => Number.isInteger(node) && node >= 0 && node < nodeCount);
  const selectedSet = new Set(selected);
  const complement = Array.from({ length: nodeCount }, (_, node) => node).filter((node) => !selectedSet.has(node));
  // A ring-vs-ring height is only well-defined here when the driven selection
  // and its complement are equal, non-trivial halves of the current model.
  if (selected.length < 3 || selected.length !== complement.length) {
    return { ok: false, reason: "ring partition unavailable: selection and complement must be equal groups of at least 3 nodes" };
  }
  const driven = groupCentroid(selected, positions);
  const rest = groupCentroid(complement, positions);
  const delta = driven.map((value, axis) => value - rest[axis]);
  const norm = Math.hypot(...delta);
  if (!(norm > 1.0e-9)) return { ok: false, reason: "axis undetermined: selected and complementary centroids coincide" };
  const axisVector = Array.isArray(referenceAxisVector) && referenceAxisVector.length === 3
    ? [...referenceAxisVector]
    : delta.map((value) => value / norm);
  const axisNorm = Math.hypot(...axisVector);
  if (!(axisNorm > 1.0e-9)) return { ok: false, reason: "axis undetermined: reference axis has zero length" };
  for (let axis = 0; axis < 3; axis += 1) axisVector[axis] *= 1 / axisNorm;
  return {
    ok: true,
    selected,
    complement,
    drivenCentroid: driven,
    restCentroid: rest,
    axisVector,
    axisIndex: dominantCoordinateAxis(axisVector),
    height: Math.abs(delta.reduce((sum, value, axis) => sum + value * axisVector[axis], 0)),
  };
}

function selectionGroupSeparation(nodes, positions = world.positions, referenceAxisVector = null) {
  const observation = selectionGroupObservation(nodes, positions, referenceAxisVector);
  return observation.ok ? observation.height : NaN;
}

function selectionDriveSnapshot() {
  const drive = world.selectionDrive;
  if (!drive) {
    return {
      active: false,
      phase: "idle",
      pending: Boolean(world.pending),
      nodes: [],
      axis: null,
      axes: null,
      requestedDirection: null,
      usedDirection: null,
      directionApproximated: false,
      approximationReason: null,
      mode: null,
      delta: null,
      distance: null,
      target: null,
      iterations: null,
      source: null,
      targets: [],
      referenceHeight: null,
      referenceAxis: null,
      referenceAxisVector: null,
      startedAt: null,
      releasedAt: null,
    };
  }
  const active = Boolean(world.nodeHold && drive.active);
  return {
    ...drive,
    active,
    phase: active ? "holding" : (world.pending && drive.releasedAt ? "releasing" : "idle"),
    pending: Boolean(world.pending),
    nodes: [...drive.nodes],
    axes: Array.isArray(drive.axes) ? [...drive.axes] : null,
    requestedDirection: Array.isArray(drive.requestedDirection) ? [...drive.requestedDirection] : null,
    usedDirection: Array.isArray(drive.usedDirection) ? [...drive.usedDirection] : null,
    referenceAxisVector: Array.isArray(drive.referenceAxisVector) ? [...drive.referenceAxisVector] : null,
    targets: drive.targets.map((row) => ({ node: row.node, position: [...row.position] })),
  };
}

function driveSelection(options = {}, source = "driveSelection") {
  if (!world.state || !world.positions?.length) throw new Error("driveSelection requires a loaded model");
  if (options == null || typeof options !== "object" || Array.isArray(options)) {
    throw new Error("driveSelection expects an options object");
  }
  const nodes = normalizeSelectionDriveNodes(options.nodes);
  const hasDirection = Object.prototype.hasOwnProperty.call(options, "direction");
  const hasDistance = Object.prototype.hasOwnProperty.call(options, "distance");
  const hasDelta = Object.prototype.hasOwnProperty.call(options, "delta");
  const hasTarget = Object.prototype.hasOwnProperty.call(options, "target");
  const directionMode = hasDirection || hasDistance;
  if (directionMode && (hasDelta || hasTarget)) {
    throw new Error("driveSelection direction/distance cannot be mixed with axis delta/target");
  }
  if (directionMode && !hasDistance) throw new Error("driveSelection direction requires options.distance");
  if (!directionMode && hasDelta === hasTarget) {
    throw new Error("driveSelection requires direction+distance, or exactly one of options.delta/options.target");
  }
  const requestedDirection = directionMode
    ? normalizeDirectionVector(options.direction ?? axisConstraintMask(normalizeSelectionDriveAxis(options.axis ?? "z")), "driveSelection direction")
    : axisConstraintMask(normalizeSelectionDriveAxis(options.axis ?? "z"));
  const axis = directionMode ? dominantCoordinateAxis(requestedDirection) : normalizeSelectionDriveAxis(options.axis ?? "z");
  const usedDirection = requestedDirection.slice();
  const directionApproximated = false;
  const axes = directionMode ? null : normalizeSelectionDriveAxes(options.axes, axis);
  const requested = Number(directionMode ? options.distance : (hasDelta ? options.delta : options.target));
  if (!Number.isFinite(requested)) {
    throw new Error(`driveSelection ${directionMode ? "distance" : hasDelta ? "delta" : "target"} must be finite`);
  }
  if (directionMode && Math.abs(requested) <= 1.0e-12) {
    return {
      ...selectionDriveSnapshot(),
      noOp: true,
      requestedDirection,
      usedDirection,
      directionApproximated,
      distance: 0,
    };
  }
  // A relative move must be based on the state that actually receives it. An
  // absolute target is safe to queue behind an in-flight worker message (the
  // legacy snap slider and driveNodeZ paths rely on that behaviour).
  if (world.pending && (directionMode || hasDelta)) {
    throw new Error("driveSelection cannot apply a relative delta while the solver is pending; wait and retry");
  }
  // A generic drive takes ownership from the legacy snap helper. Otherwise a
  // prior snapPush hold would leave snapActive gating postStep even after the
  // generic release. The snap wrapper passes its source explicitly and keeps
  // the legacy readout lifecycle active.
  if (source !== "snapPush") world.snapActive = false;
  exitAnalyzeScrubPreview(source);
  const targetRows = [];
  const constraints = nodes.map((node) => {
    const referencePosition = nodePosition(node);
    if (directionMode) {
      const position = referencePosition.map((value, coordinate) => value + requested * usedDirection[coordinate]);
      targetRows.push({ node, position });
      // Let the worker resolve distance from its own current position after any
      // solver seed is applied. Sending this UI-side reference position leaks a
      // display/payload translation into the constraint: the legacy Kresling
      // entered here at bottom/top 12/47 while its worker anchors lived at 0/35,
      // so a nominal -2 mm push targeted projection 45 and stretched the tube.
      return { node, direction: [...usedDirection], distance: requested };
    }
    const position = referencePosition.slice();
    position[axis] = hasDelta ? position[axis] + requested : requested;
    targetRows.push({ node, position });
    return { node, position, axes: [...axes] };
  });
  const iterations = Math.max(1, Math.floor(Number(options.iterations) || 80));
  const startedAt = new Date().toISOString();
  const priorDrive = world.selectionDrive;
  const sameUsedDirection = directionMode
    && priorDrive?.mode === "direction-distance"
    && Array.isArray(priorDrive.usedDirection)
    && priorDrive.usedDirection.every((value, index) => Math.abs(value - usedDirection[index]) <= 1.0e-12);
  const sameSnapPushGroup = source === "snapPush"
    && priorDrive?.source === "snapPush"
    && JSON.stringify(priorDrive.nodes) === JSON.stringify(nodes);
  const sameDrivenGroup = priorDrive
    && JSON.stringify(priorDrive.nodes) === JSON.stringify(nodes)
    && (sameSnapPushGroup || sameUsedDirection || (!directionMode && priorDrive.axis === DRIVE_AXIS_NAMES[axis]));
  const measuredGroup = sameDrivenGroup && Number.isFinite(priorDrive.referenceHeight)
    ? null
    : selectionGroupObservation(nodes);
  const measuredReferenceHeight = sameDrivenGroup && Number.isFinite(priorDrive.referenceHeight)
    ? priorDrive.referenceHeight
    : (measuredGroup?.ok ? measuredGroup.height : NaN);
  const referenceAxisVector = sameDrivenGroup && Array.isArray(priorDrive.referenceAxisVector)
    ? [...priorDrive.referenceAxisVector]
    : (measuredGroup?.ok ? [...measuredGroup.axisVector] : null);
  world.nodeHold = true;
  world.selectionDrive = {
    active: true,
    nodes,
    axis: DRIVE_AXIS_NAMES[axis],
    axes,
    requestedDirection,
    usedDirection,
    directionApproximated,
    approximationReason: null,
    mode: directionMode ? "direction-distance" : hasDelta ? "delta" : "target",
    delta: hasDelta ? requested : null,
    distance: directionMode ? requested : null,
    target: hasTarget ? requested : null,
    iterations,
    source,
    targets: targetRows.map(({ node, position }) => ({ node, position: [...position] })),
    referenceHeight: Number.isFinite(measuredReferenceHeight) ? measuredReferenceHeight : null,
    referenceAxis: referenceAxisVector ? DRIVE_AXIS_NAMES[dominantCoordinateAxis(referenceAxisVector)] : null,
    referenceAxisVector,
    startedAt,
    releasedAt: null,
  };
  world.pending = true;
  worker.postMessage(messageWithCurrentSolverSeed({ type: "drag", constraints, iterations }));
  const directionLabel = directionMode
    ? `[${usedDirection.map((value) => value.toFixed(3)).join(", ")}] × ${requested.toFixed(2)}`
    : DRIVE_AXIS_NAMES[axis].toUpperCase();
  dragHint.textContent = `driving ${nodes.length} vertex${nodes.length === 1 ? "" : "es"} on ${directionLabel}`;
  publishAgentState();
  return selectionDriveSnapshot();
}

function releaseSelection(options = {}, source = "releaseSelection") {
  const resolved = typeof options === "number" ? { iterations: options } : (options || {});
  if (typeof resolved !== "object" || Array.isArray(resolved)) {
    throw new Error("releaseSelection expects an options object or iteration count");
  }
  if (!world.nodeHold || !world.selectionDrive?.active) return false;
  const releaseIterations = Math.max(1, Math.floor(Number(resolved.iterations) || 400));
  const wasPending = Boolean(world.pending);
  world.snapActive = false;
  world.nodeHold = false;
  world.selectionDrive = {
    ...world.selectionDrive,
    active: false,
    releasedAt: new Date().toISOString(),
    releaseIterations,
  };
  world.pending = true;
  world.releaseQueuedAfterPending = wasPending;
  noteAnalyzeSafeRelease(releaseIterations, source);
  worker.postMessage(messageWithCurrentSolverSeed({ type: "release", iterations: releaseIterations }));
  dragHint.textContent = `released ${world.selectionDrive.nodes.length} vertex${world.selectionDrive.nodes.length === 1 ? "" : "es"}`;
  publishAgentState();
  return true;
}

function driveNodeZWithRetry(node, targetZ, iterations = 80) {
  try {
    driveSelection({ nodes: [Number(node)], axis: "z", target: Number(targetZ), iterations }, "driveNodeZ");
    return true;
  } catch (error) {
    dragHint.textContent = error?.message || String(error);
    return false;
  }
}

function toggleAnchor(node) {
  if (!world.state) return;
  const base = userAnchorEditBase();
  const index = base.findIndex((anchor) => anchor.node === node);
  if (index >= 0) {
    base.splice(index, 1);
    dragHint.textContent = `node ${node} unpinned`;
  } else if (world.userAnchors === null && anchorByNode(world.state.anchors).has(node)) {
    dragHint.textContent = `node ${node} unpinned`;
  } else {
    const anchor = { node, axes: [1, 1, 1] };
    base.push(anchor);
    dragHint.textContent = `node ${node} pinned ${pinAxesLabel(anchor.axes)}`;
  }
  setAnchors(base);
}

canvas.addEventListener("pointerdown", (event) => {
  if (event.button === 2) return;
  hidePinMenu();
  if (!world.nodes.length) return;
  pointerNdc(event);
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(world.nodes, false);
  const lineHits = hits.length ? [] : raycaster.intersectObjects([...world.hinges, ...world.bars], false);
  if (!hits.length && lineHits.length) {
    const id = lineHitElementId(lineHits[0]);
    if (id) selectElement(id, "3d", { toggle: isMultiSelectEvent(event) });
    return;
  }
  if (!hits.length && !lineHits.length) {
    const surfaceHits = raycaster.intersectObject(surfaceMesh, false);
    if (surfaceHits.length) {
      const id = world.pattern?.faceIdByIndex.get(surfaceHits[0].faceIndex) || canonicalFaceId(surfaceHits[0].faceIndex);
      if (id) selectElement(id, "3d", { toggle: isMultiSelectEvent(event) });
      return;
    }
  }
  const node = hits.length ? nodeHitNode(hits[0]) : (event.shiftKey ? nearestNodeFromEvent(event) : null);
  if (node === null) {
    // Click on empty space: defer deselect to pointerup so that a pan/orbit drag
    // (which starts with a click on empty space) doesn't immediately clear highlights.
    if (!isMultiSelectEvent(event)) {
      world.pendingEmptyClick = { x: event.clientX, y: event.clientY };
    }
    return;
  }
  const isMulti = isMultiSelectEvent(event);
  // A plain (non-toggle, non-shift) click on a node that is ALREADY part of a
  // multi-selection must PRESERVE the selection, otherwise selectElement here
  // collapses it to a single node and the multi-drag branch below becomes
  // unreachable (drags only the last node). Only replace selection when the
  // click lands outside the current multi-selection.
  const priorSelectedNodes = selectedCanonicalNodes();
  const preserveForMultiDrag = !isMulti && !event.shiftKey
    && priorSelectedNodes.length > 1 && priorSelectedNodes.includes(node);
  if (!preserveForMultiDrag) {
    const nodeId = selectionIdForRuntimeNode(node);
    if (nodeId) selectElement(nodeId, "3d", { toggle: isMulti });
  }
  if (isMulti) return;
  if (event.shiftKey) {
    toggleAnchor(node);
    return;
  }
  const offset = 3 * node;
  const selectedNodes = selectedCanonicalNodes();
  if (selectedNodes.length > 1 && selectedNodes.includes(node)) {
    world.dragging = {
      nodes: selectedNodes,
      axis: world.moveAxis,
      startY: event.clientY,
      moved: false,
      starts: new Map(selectedNodes.map((selectedNode) => [selectedNode, nodePosition(selectedNode)])),
    };
    controls.enabled = false;
    canvas.classList.add("dragging");
    canvas.setPointerCapture(event.pointerId);
    dragHint.textContent = `move ${selectedNodes.length} vertices · ${DRIVE_AXIS_NAMES[world.moveAxis].toUpperCase()} axis`;
    return;
  }
  world.dragging = {
    node,
    axis: world.moveAxis,
    startY: event.clientY,
    moved: false,
    start: [
      world.positions[offset],
      world.positions[offset + 1],
      world.positions[offset + 2],
    ],
  };
  const guidePins = referencePathForNode(node);
  const push = guidePins ? null : referencePushForNode(node);
  if (guidePins) {
    world.dragging.guidePins = guidePins;
    world.dragging.guideStart = nearestPathProgress(guidePins, world.dragging.start);
  } else if (push) {
    world.dragging.pushNodes = push.pushNodes;
    world.dragging.axis = push.axisIndex;
    world.dragging.starts = new Map(push.pushNodes.map((pushNode) => [pushNode, nodePosition(pushNode)]));
  }
  if (BROWSER_STORE_MODE && !push) world.dragging.runtimeActuationId = runtimeCommandId("mouse_drag");
  controls.enabled = false;
  canvas.classList.add("dragging");
  canvas.setPointerCapture(event.pointerId);
  dragHint.textContent = guidePins ? `node ${node} on snap path` : (push ? `push ${push.pushNodes.length} nodes` : `node ${node} constrained`);
});

canvas.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  if (!world.nodes.length) return;
  pointerNdc(event);
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObjects(world.nodes, false);
  const node = hits.length ? nodeHitNode(hits[0]) : nearestNodeFromEvent(event);
  if (node === null) {
    hidePinMenu();
    return;
  }
  const nodeId = selectionIdForRuntimeNode(node);
  if (nodeId) selectElement(nodeId, "3d");
  if (!showPinMenu(event, node)) hidePinMenu();
});

canvas.addEventListener("pointermove", (event) => {
  // If user dragged (pan/orbit), cancel the pending empty-space deselect.
  if (world.pendingEmptyClick) {
    const dx = event.clientX - world.pendingEmptyClick.x;
    const dy = event.clientY - world.pendingEmptyClick.y;
    if (dx * dx + dy * dy > 16) world.pendingEmptyClick = null;
  }
  if (!world.dragging) {
    pointerNdc(event);
    raycaster.setFromCamera(pointer, camera);
    const lineHits = raycaster.intersectObjects([...world.hinges, ...world.bars], false);
    setHover(lineHits.length ? lineHitElementId(lineHits[0]) : null);
  }
  if (!world.dragging || world.pending) return;
  const rect = canvas.getBoundingClientRect();
  if (!world.dragging.moved && Math.abs(event.clientY - world.dragging.startY) < 3) return;
  const dy = (world.dragging.startY - event.clientY) / Math.max(rect.height, 1);
  world.dragging.moved = true;
  if (world.dragging.nodes) {
    const span = world.modelSource === "json" ? world.span : Math.max(Number(inputs.rows.value), Number(inputs.cols.value), 1);
    const delta = dy * span * 0.8;
    const constraints = world.dragging.nodes.map((node) => {
      const position = world.dragging.starts.get(node).slice();
      position[world.dragging.axis] += delta;
      return { node, position, axes: axisConstraintMask(world.dragging.axis) };
    });
    world.pending = true;
    worker.postMessage(messageWithCurrentSolverSeed({ type: "drag", constraints, iterations: Number(inputs.iter.value) }));
    return;
  }
  let target = world.dragging.start.slice();
  if (world.dragging.guidePins) {
    target = pathPointAt(world.dragging.guidePins, (world.dragging.guideStart || 0) + dy * 1.45);
  } else if (world.dragging.pushNodes) {
    const span = world.modelSource === "json" ? world.span : Math.max(Number(inputs.rows.value), Number(inputs.cols.value), 1);
    const delta = dy * span * 0.8;
    const constraints = world.dragging.pushNodes.map((node) => {
      const position = world.dragging.starts.get(node).slice();
      position[world.dragging.axis] += delta;
      return { node, position, axes: axisConstraintMask(world.dragging.axis) };
    });
    world.pending = true;
    worker.postMessage(messageWithCurrentSolverSeed({ type: "drag", constraints, iterations: Number(inputs.iter.value) }));
    return;
  } else {
    const span = world.modelSource === "json" ? world.span : Math.max(Number(inputs.rows.value), Number(inputs.cols.value), 1);
    target[world.dragging.axis] = world.dragging.start[world.dragging.axis] + dy * span * 0.8;
  }
  world.pending = true;
  if (BROWSER_STORE_MODE && world.dragging.runtimeActuationId) {
    const current = nodePosition(world.dragging.node);
    const delta = target.map((value, axis) => value - current[axis]);
    const magnitude = Math.hypot(...delta);
    if (!(magnitude > 1.0e-12)) {
      world.pending = false;
      return;
    }
    applyNodeForceThroughStore({
      nodeId: selectionIdForRuntimeNode(world.dragging.node),
      direction: delta,
      magnitude,
      mode: "hold",
      termination: { kind: "explicit-release" },
      actuationId: world.dragging.runtimeActuationId,
      iterations: Number(inputs.iter.value),
    }).catch((error) => recordStoreDenial("mouseDrag", error.code || "runtime_force_failed", error));
    return;
  }
  worker.postMessage(messageWithCurrentSolverSeed({
    type: "drag",
    constraints: [{ node: world.dragging.node, position: target, axes: axisConstraintMask(world.dragging.axis) }],
    iterations: Number(inputs.iter.value),
  }));
});

function endDrag(event) {
  // Settle a deferred empty-space click: only deselect if no pan/orbit drag occurred.
  if (world.pendingEmptyClick) {
    world.pendingEmptyClick = null;
    deselectAll();
  }
  if (!world.dragging) return;
  const moved = Boolean(world.dragging.moved);
  const runtimeActuationId = world.dragging.runtimeActuationId || null;
  world.dragging = null;
  controls.enabled = true;
  canvas.classList.remove("dragging");
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  if (!moved) {
    dragHint.textContent = "selected";
    return;
  }
  dragHint.textContent = "released";
  const releaseIterations = Math.max(ANALYZE_MARK_SETTLE_MIN_ITERATIONS, Number(inputs.iter.value) * 2);
  if (BROWSER_STORE_MODE && runtimeActuationId) {
    world.releaseQueuedAfterPending = Boolean(world.pending);
    noteAnalyzeSafeRelease(releaseIterations, "canvas-drag-release");
    releaseNodeForceThroughStore({ actuationId: runtimeActuationId, iterations: releaseIterations })
      .catch((error) => recordStoreDenial("mouseDragRelease", error.code || "runtime_release_failed", error));
    return;
  }
  if (!world.pending) {
    world.pending = true;
    world.releaseQueuedAfterPending = false;
    noteAnalyzeSafeRelease(releaseIterations, "canvas-drag-release");
    worker.postMessage(messageWithCurrentSolverSeed({ type: "release", iterations: releaseIterations }));
  } else {
    world.releaseQueuedAfterPending = true;
    noteAnalyzeSafeRelease(releaseIterations, "canvas-drag-release");
    worker.postMessage(messageWithCurrentSolverSeed({ type: "release", iterations: releaseIterations }));
  }
}

canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);
canvas.addEventListener("pointerleave", () => {
  if (!world.dragging) setHover(null);
});

// CP edit v1: the browser owns only interaction/overlay state. All dev-space
// line operations and validation live in playground_cp_edit.js; Apply delegates
// topology rebuilding to the existing SVG converter.
function ensureCpEditState() {
  if (!world.pattern) throw new Error("CP edit requires a loaded crease pattern");
  if (isWeldedClosedCp()) {
    throw new CpEditError(
      WELDED_CP_READ_ONLY_REASON,
      "Welded closed crease patterns are read-only; edit the pre-weld model instead.",
    );
  }
  if (!world.cpEditState) {
    world.cpEditState = createCpEditState(world.pattern, { sourceModel: world.pattern.name });
  }
  return world.cpEditState;
}

function syncCpEditControls() {
  cpEditToggle?.setAttribute("aria-pressed", String(world.cpEditMode));
  if (cpEditToolbar) cpEditToolbar.hidden = !world.cpEditMode;
  if (cpEditorSection) {
    cpEditorSection.hidden = !world.cpEditMode;
    cpEditorSection.style.display = world.cpEditMode ? "" : "none";
  }
  cpPanel?.classList.toggle("cp-editing", world.cpEditMode);
  for (const button of cpEditPenButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.cpPen === world.cpEditAssignment));
  }
  for (const button of cpEditToolButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.cpTool === world.cpEditTool));
  }
  syncCpSnapControls();
}

function getCpSnapOptions() {
  return { ...world.cpSnapOptions };
}

function syncCpSnapControls() {
  const options = world.cpSnapOptions;
  const toggles = [
    [cpSnapVerticesToggle, "vertices"],
    [cpSnapIntersectionsToggle, "intersections"],
    [cpSnapEdgesToggle, "edges"],
    [cpSnapNormalsToggle, "normals"],
  ];
  for (const [button, key] of toggles) {
    if (!button) continue;
    button.setAttribute("aria-pressed", String(Boolean(options[key])));
    button.textContent = options[key] ? "on" : "off";
  }
  if (cpSnapAxisSelect && document.activeElement !== cpSnapAxisSelect) cpSnapAxisSelect.value = options.axis;
  if (cpSnapRadiusSlider && document.activeElement !== cpSnapRadiusSlider) cpSnapRadiusSlider.value = String(options.radiusPx);
  if (cpSnapRadiusLabel) cpSnapRadiusLabel.textContent = `${Number(options.radiusPx).toFixed(0)} px`;
}

function setCpSnapOptions(patch = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new Error("setCpSnapOptions expects an options object");
  }
  const allowed = new Set(["vertices", "intersections", "edges", "normals", "axis", "radiusPx"]);
  const unknown = Object.keys(patch).filter((key) => !allowed.has(key));
  if (unknown.length) throw new Error(`unknown CP snap option(s): ${unknown.join(", ")}`);
  for (const key of ["vertices", "intersections", "edges", "normals"]) {
    if (key in patch && typeof patch[key] !== "boolean") throw new Error(`${key} must be boolean`);
  }
  if ("axis" in patch && !["off", "X", "Y", "x", "y"].includes(String(patch.axis))) {
    throw new Error("axis must be off, X, or Y");
  }
  if ("radiusPx" in patch && !Number.isFinite(Number(patch.radiusPx))) {
    throw new Error("radiusPx must be finite");
  }
  world.cpSnapOptions = normalizeCpSnapOptions({ ...world.cpSnapOptions, ...patch });
  syncCpSnapControls();
  if (world.cpEditMode) drawCreasePattern();
  return getCpSnapOptions();
}

function resetCpEditSession({ preserveHistory = false } = {}) {
  world.cpEditMode = false;
  world.cpEditState = null;
  world.cpEditAnchor = null;
  world.cpEditGhost = null;
  if (!preserveHistory) {
    world.cpEditApplyUndoStack = [];
    world.cpEditApplyRedoStack = [];
  }
  syncCpEditControls();
}

function setCpEditMode(enabled) {
  const on = Boolean(enabled);
  if (on) ensureCpEditState();
  world.cpEditMode = on;
  world.cpEditAnchor = null;
  world.cpEditGhost = null;
  syncCpEditControls();
  drawCreasePattern();
  return world.cpEditMode;
}

function getCpEditMode() {
  return Boolean(world.cpEditMode);
}

function cpLineCanonicalId(line) {
  const fromLine = [line?.id, line?.sourceId]
    .map((value) => String(value ?? ""))
    .find((value) => value.startsWith("canonical-edge:"));
  if (fromLine) return fromLine;
  const canonical = (line?.vertexIds || []).map((value) => {
    const match = /^canonical-node:(\d+)$/.exec(String(value));
    return match ? Number(match[1]) : null;
  });
  return canonical.length === 2 && canonical.every(Number.isInteger)
    ? canonicalEdgeId(canonical)
    : null;
}

function cpLiveFlipView(deadbandDeg) {
  const live = computeLiveCreaseStates(deadbandDeg);
  const byEdgeId = new Map();
  for (const row of live.rows) {
    for (const id of [row.patternEdgeId, canonicalEdgeId(row.canonical)]) {
      if (id) byEdgeId.set(String(id), row);
    }
  }
  return {
    live,
    byEdgeId,
    summary: {
      available: live.available,
      reason: live.reason,
      measurementSource: live.source,
      deadbandDeg: live.deadbandDeg,
      creaseCount: live.rows.length,
      flippedCount: live.rows.filter((row) => row.flipped).length,
    },
  };
}

function cpLineWithLiveFlip(line, flipView, extra = {}) {
  const canonicalId = cpLineCanonicalId(line);
  const row = [line?.id, line?.sourceId, canonicalId]
    .map((value) => value == null ? null : flipView.byEdgeId.get(String(value)))
    .find(Boolean) || null;
  const isCrease = String(line?.role || "") === "crease";
  const flipAvailable = isCrease && Boolean(row);
  const designAssignment = line?.assignment == null ? null : String(line.assignment);
  return {
    ...line,
    vertexIds: line.vertexIds.slice(),
    ...extra,
    // `assignment` remains the current scheduled M/V used by the CP and 3D
    // renderers. Name the same value explicitly so callers cannot confuse it
    // with the measured sign below; liveAssignment is always xyz-derived.
    designAssignment,
    assignmentSource: extra.assignmentSource || "current-pattern",
    flipped: flipAvailable ? Boolean(row.flipped) : false,
    liveThetaDeg: flipAvailable ? row.thetaDeg : null,
    liveAssignment: flipAvailable ? row.liveAssignment : null,
    flipAvailable,
    flipMeasurementSource: flipAvailable ? row.measurementSource : null,
    flipReason: !isCrease
      ? "not-a-crease"
      : !flipView.live.available
        ? flipView.live.reason
        : !row
          ? "live hinge unavailable for CP line"
          : null,
    flipDeadbandDeg: flipView.live.deadbandDeg,
  };
}

function getCpLines() {
  const readModel = currentCpReadModel();
  const selectable = cpSelectableGeometry(readModel.pattern);
  const flipView = cpLiveFlipView();
  if (readModel.readOnly) {
    let state = null;
    let unavailableReason = readModel.unavailableReason;
    if (readModel.pattern) {
      try {
        state = createCpEditState(readModel.pattern, { sourceModel: readModel.pattern.name });
      } catch (_) {
        unavailableReason = "pre_weld_cp_invalid";
      }
    }
    const seamIds = new Set(readModel.seamEdgeIds);
    return {
      mode: false,
      dirty: false,
      readOnly: true,
      readOnlyReason: readModel.readOnlyReason,
      unavailableReason,
      liveFlip: flipView.summary,
      seamEdgeIds: readModel.seamEdgeIds.slice(),
      tool: world.cpEditTool,
      assignment: world.cpEditAssignment,
      snapOptions: getCpSnapOptions(),
      operations: [],
      history: {
        limit: CP_EDIT_HISTORY_LIMIT,
        editUndoDepth: 0,
        editRedoDepth: 0,
        applyUndoDepth: world.cpEditApplyUndoStack.length,
        applyRedoDepth: world.cpEditApplyRedoStack.length,
      },
      preview: null,
      vertices: selectable.vertices,
      faces: selectable.faces,
      lines: (state?.lines || []).map((line) => cpLineWithLiveFlip(line, flipView, {
        seam: seamIds.has(line.id),
        assignmentSource: "captured-pre-weld-pattern",
      })),
    };
  }
  // Outside CP-edit mode the renderer reads world.pattern, which is rebuilt
  // from every authoritative worker state. Reusing the lazily cached
  // world.cpEditState here made getCpLines() report the pre-edit assignment
  // after editEdge/setEdgesAssignment had already changed both the worker and
  // the visible CP/3D labels. Only staged CP-edit mode owns the cached line set.
  const state = world.cpEditMode
    ? ensureCpEditState()
    : createCpEditState(readModel.pattern, { sourceModel: readModel.pattern?.name });
  const assignmentSource = world.cpEditMode ? "cp-edit-staged" : "current-pattern";
  return {
    mode: Boolean(world.cpEditMode),
    dirty: state.operations.length > 0,
    readOnly: false,
    readOnlyReason: null,
    unavailableReason: null,
    liveFlip: flipView.summary,
    seamEdgeIds: [],
    tool: world.cpEditTool,
    assignment: world.cpEditAssignment,
    snapOptions: getCpSnapOptions(),
    operations: state.operations.map((row) => ({ ...row })),
    history: {
      limit: CP_EDIT_HISTORY_LIMIT,
      editUndoDepth: state.undoStack.length,
      editRedoDepth: state.redoStack.length,
      applyUndoDepth: world.cpEditApplyUndoStack.length,
      applyRedoDepth: world.cpEditApplyRedoStack.length,
    },
    preview: world.cpEditGhost ? JSON.parse(JSON.stringify(world.cpEditGhost)) : null,
    vertices: selectable.vertices,
    faces: selectable.faces,
    lines: state.lines.map((line) => cpLineWithLiveFlip(line, flipView, { assignmentSource })),
  };
}

function cpEditSnapRadiusDev() {
  if (!world.cpView) return 0;
  const rect = cpCanvas.getBoundingClientRect();
  const dpr = cpCanvas.width / Math.max(rect.width, 1);
  return (world.cpSnapOptions.radiusPx * dpr) / Math.max(world.cpView.scale * world.cpZoom, 1.0e-9);
}

function cpEditDevPoint(event) {
  const [x, y] = cpCanvasPoint(event);
  return cpCanvasToDev(x, y);
}

function surfaceCpEditError(error) {
  const message = String(error?.message || error);
  statusEl.textContent = `CP edit rejected — ${message}`;
  cpStatus.textContent = `⚠ ${message}`;
  cpStatus.classList.add("cp-warn");
  return error;
}

function cloneCpHistoryValue(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function pushCpApplyHistory(stack, snapshot) {
  stack.push(snapshot);
  if (stack.length > CP_EDIT_HISTORY_LIMIT) stack.splice(0, stack.length - CP_EDIT_HISTORY_LIMIT);
}

function clearCpApplyRedoHistory() {
  world.cpEditApplyRedoStack = [];
}

function cpHistoryResult(changed, kind) {
  const state = ensureCpEditState();
  return {
    changed: Boolean(changed),
    kind,
    editUndoDepth: state.undoStack.length,
    editRedoDepth: state.redoStack.length,
    applyUndoDepth: world.cpEditApplyUndoStack.length,
    applyRedoDepth: world.cpEditApplyRedoStack.length,
  };
}

async function captureCpApplySnapshot() {
  const payload = await exportCurrentJson({ download: false, clipboard: false });
  const params = readParams();
  const foldProgress = Number(world.state?.params?.foldProgress ?? world.state?.params?.foldPercent ?? params.foldProgress ?? params.foldPercent);
  return {
    payload: cloneCpHistoryValue(payload),
    params: cloneCpHistoryValue(params),
    foldProgress: Number.isFinite(foldProgress) ? foldProgress : null,
    cpEditState: cloneCpEditState(ensureCpEditState()),
    cpEditMode: Boolean(world.cpEditMode),
    cpEditTool: world.cpEditTool,
    cpEditAssignment: world.cpEditAssignment,
    cpSnapOptions: cloneCpHistoryValue(world.cpSnapOptions),
    softSpring: cloneCpHistoryValue(world.state?.softSpring || null),
    softSpringLinesVisible: world.softSpringLinesVisible !== false,
    sourceLabel: world.pattern?.name || payload?.name || "CP history",
  };
}

async function waitForCpHistoryIdle(timeoutMs = 30_000) {
  const deadline = performance.now() + timeoutMs;
  while (world.pending && performance.now() < deadline) {
    await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 25));
  }
  if (world.pending) throw new Error("CP history restore timed out waiting for model load");
}

async function restoreCpApplySnapshot(snapshot) {
  loadPlaygroundPayload(cloneCpHistoryValue(snapshot.payload), snapshot.sourceLabel, {
    preserveCpHistory: true,
    restoreExactState: true,
  });
  await waitForCpHistoryIdle();
  world.cpEditState = cloneCpEditState(snapshot.cpEditState);
  world.cpEditTool = snapshot.cpEditTool || "add";
  world.cpEditAssignment = snapshot.cpEditAssignment || "M";
  world.cpSnapOptions = normalizeCpSnapOptions(snapshot.cpSnapOptions || {});
  setCpEditMode(snapshot.cpEditMode);
  setSoftSpringLinesVisible(snapshot.softSpringLinesVisible !== false);
  const spring = snapshot.softSpring;
  if (spring?.attached && Array.isArray(spring.pairs) && spring.pairs.length) {
    const attached = attachSoftSprings(spring.pairs, { tension: Number(spring.params?.tension ?? 1) });
    if (!attached) throw new Error("CP history restore could not reattach the saved soft spring");
    await waitForCpHistoryIdle();
    const contraction = Number(spring.params?.contraction ?? 0);
    if (Number.isFinite(contraction) && contraction !== 0) {
      if (!setSoftSpringContraction(contraction)) throw new Error("CP history restore could not restore spring contraction");
      await waitForCpHistoryIdle();
    }
  }
  drawCreasePattern();
}

async function restoreCpApplySnapshotAtomic(target, rollback) {
  try {
    await restoreCpApplySnapshot(target);
  } catch (error) {
    try {
      await restoreCpApplySnapshot(rollback);
    } catch (rollbackError) {
      error.rollbackError = String(rollbackError?.message || rollbackError);
    }
    throw error;
  }
}

async function undoCpEditHistory() {
  const state = ensureCpEditState();
  if (undoCpEditInState(state)) {
    drawCreasePattern();
    statusEl.textContent = "CP edit undone";
    return cpHistoryResult(true, "edit");
  }
  const target = world.cpEditApplyUndoStack.at(-1);
  if (!target) return cpHistoryResult(false, "none");
  const current = await captureCpApplySnapshot();
  await restoreCpApplySnapshotAtomic(target, current);
  world.cpEditApplyUndoStack.pop();
  pushCpApplyHistory(world.cpEditApplyRedoStack, current);
  statusEl.textContent = "CP Apply undone — prior model state restored";
  return cpHistoryResult(true, "apply");
}

async function redoCpEditHistory() {
  const state = ensureCpEditState();
  if (redoCpEditInState(state)) {
    drawCreasePattern();
    statusEl.textContent = "CP edit redone";
    return cpHistoryResult(true, "edit");
  }
  const target = world.cpEditApplyRedoStack.at(-1);
  if (!target) return cpHistoryResult(false, "none");
  const current = await captureCpApplySnapshot();
  await restoreCpApplySnapshotAtomic(target, current);
  world.cpEditApplyRedoStack.pop();
  pushCpApplyHistory(world.cpEditApplyUndoStack, current);
  statusEl.textContent = "CP Apply redone";
  return cpHistoryResult(true, "apply");
}

function addCreaseLine(x1, y1, x2, y2, assign = world.cpEditAssignment) {
  const result = addCpCreaseLine(ensureCpEditState(), x1, y1, x2, y2, assign, {
    snapRadius: cpEditSnapRadiusDev(),
    snapOptions: world.cpSnapOptions,
  });
  clearCpApplyRedoHistory();
  drawCreasePattern();
  return {
    id: result.line.id,
    x1: result.line.x1, y1: result.line.y1,
    x2: result.line.x2, y2: result.line.y2,
    assignment: result.line.assignment,
    snaps: result.snaps.map((row) => ({ type: row.type, point: row.point.slice(), id: row.id })),
  };
}

function deleteCreaseLines(edgeIds) {
  const removed = deleteCpLines(ensureCpEditState(), edgeIds);
  clearCpApplyRedoHistory();
  drawCreasePattern();
  return removed.map((line) => line.id);
}

function moveCpVertex(vertexId, x, y) {
  const result = moveCpVertexInState(ensureCpEditState(), vertexId, x, y, {
    snapRadius: cpEditSnapRadiusDev(),
    snapOptions: world.cpSnapOptions,
  });
  clearCpApplyRedoHistory();
  drawCreasePattern();
  return result;
}

function revertCpEdits() {
  const result = revertCpEditState(ensureCpEditState());
  clearCpApplyRedoHistory();
  world.cpEditAnchor = null;
  world.cpEditGhost = null;
  drawCreasePattern();
  return result;
}

async function applyCpEdits() {
  const state = ensureCpEditState();
  const beforeApply = await captureCpApplySnapshot();
  if (state.operations.length === 0) {
    // Apply with no edits is an identity operation. Recompiling the CP would at
    // best reorder derived topology and at worst change it, so do not cross the
    // converter or create a fake undo boundary.
    setCpEditMode(false);
    world.cpEditAppliedNotice = "no CP edits to apply";
    statusEl.textContent = world.cpEditAppliedNotice;
    return {
      appliedOps: 0,
      identity: true,
      sourceModel: state.sourceModel,
      nodeCount: Number(beforeApply.payload?.model?.node_count ?? beforeApply.payload?.nodes?.length ?? 0),
      triangleCount: Number(beforeApply.payload?.model?.triangles?.length ?? 0),
      payload: cloneCpHistoryValue(beforeApply.payload),
    };
  }
  const svg = composeCpSvg(state.lines, { name: state.sourceModel, supportLines: state.supportLines });
  const vertTol = cpEditVertexTolerance(state.lines);
  const response = await fetch(`/convert?kind=svg&name=${encodeURIComponent(`${state.sourceModel}.svg`)}&vertTol=${encodeURIComponent(vertTol)}`, {
    method: "POST",
    headers: { "Content-Type": "image/svg+xml; charset=utf-8" },
    body: svg,
  });
  const text = await response.text();
  let converted = null;
  try { converted = JSON.parse(text); } catch (_) { /* loud below */ }
  if (!response.ok || !converted) {
    const detail = converted?.detail ? ` — ${String(converted.detail).split("\n").at(-1)}` : "";
    throw new Error(`${converted?.error || `CP SVG convert failed (${response.status})`}${detail}`);
  }
  const payload = decorateCpEditPayload(converted, state);
  const appliedOps = state.operations.length;
  const sourceModel = state.sourceModel;
  world.cpEditAppliedNotice = "edits applied — Undo restores the prior model state";
  pushCpApplyHistory(world.cpEditApplyUndoStack, beforeApply);
  clearCpApplyRedoHistory();
  try {
    loadPlaygroundPayload(payload, sourceModel, { preserveCpHistory: true, materials: "keep" });
  } catch (error) {
    world.cpEditApplyUndoStack.pop();
    throw error;
  }
  world.cpEditState = createCpEditState(patternFromPayload(payload), { sourceModel });
  setCpEditMode(false);
  statusEl.textContent = world.cpEditAppliedNotice;
  return {
    appliedOps,
    identity: false,
    sourceModel,
    nodeCount: Number(payload.model?.node_count ?? payload.nodes?.length ?? 0),
    triangleCount: Number(payload.model?.triangles?.length ?? 0),
    payload,
  };
}

function drawCpEditOverlay(ctx) {
  if (!world.cpEditMode || !world.cpEditState || !world.cpView) return;
  const state = world.cpEditState;
  const color = { M: cssColor("--mountain"), V: cssColor("--valley"), B: document.documentElement.dataset.theme === "light" ? "#172026" : "#d5dde1" };
  const liveById = new Map(state.lines.flatMap((line) => [line.id, line.sourceId]
    .filter(Boolean).map((id) => [String(id), line])));
  const changedFromBase = (base, live) => !live
    || base.assignment !== live.assignment
    || Math.hypot(base.x1 - live.x1, base.y1 - live.y1) > 1.0e-8
    || Math.hypot(base.x2 - live.x2, base.y2 - live.y2) > 1.0e-8;
  ctx.save();
  ctx.lineCap = "round";
  // Original geometry is context only: draw changed/deleted source lines first,
  // thin and translucent. Current lineSet below is the visual authority.
  for (const line of state.baseLines) {
    const live = liveById.get(String(line.id)) || liveById.get(String(line.sourceId));
    if (!changedFromBase(line, live)) continue;
    const a = cpPoint({ dev: [line.x1, line.y1] });
    const b = cpPoint({ dev: [line.x2, line.y2] });
    ctx.globalAlpha = 0.28;
    ctx.strokeStyle = color[line.assignment] || color.B;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    if (!live) {
      const mx = (a[0] + b[0]) / 2; const my = (a[1] + b[1]) / 2;
      ctx.globalAlpha = 0.58;
      ctx.strokeStyle = "#ff5a54";
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(mx - 5, my - 5); ctx.lineTo(mx + 5, my + 5); ctx.moveTo(mx + 5, my - 5); ctx.lineTo(mx - 5, my + 5); ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  for (const line of state.lines) {
    const a = cpPoint({ dev: [line.x1, line.y1] });
    const b = cpPoint({ dev: [line.x2, line.y2] });
    ctx.strokeStyle = "rgba(5, 12, 14, 0.72)";
    ctx.lineWidth = line.added ? 7 : 5;
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    ctx.strokeStyle = color[line.assignment] || color.B;
    ctx.lineWidth = line.added ? 3.2 : 2.5;
    if (line.assignment === "V") ctx.setLineDash([8, 6]);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    ctx.setLineDash([]);
  }
  const ghost = world.cpEditGhost;
  if (ghost?.from && ghost?.to) {
    const a = cpPoint({ dev: ghost.from });
    const b = cpPoint({ dev: ghost.to });
    ctx.strokeStyle = color[ghost.assignment] || "#48d2b6";
    ctx.globalAlpha = 0.58;
    ctx.lineWidth = 2.4;
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(b[0], b[1], 4, 0, Math.PI * 2); ctx.fillStyle = ctx.strokeStyle; ctx.fill();
  }
  ctx.restore();
  cpStatus.textContent = `${cpStatus.textContent} | edit ${state.operations.length} ops · ${world.cpEditTool} ${world.cpEditAssignment}`;
}

cpEditToggle?.addEventListener("click", () => {
  try { setCpEditMode(!world.cpEditMode); } catch (error) { surfaceCpEditError(error); }
});
for (const button of cpEditPenButtons) {
  button.addEventListener("click", () => {
    world.cpEditAssignment = button.dataset.cpPen;
    syncCpEditControls();
    drawCreasePattern();
  });
}
for (const button of cpEditToolButtons) {
  button.addEventListener("click", () => {
    world.cpEditTool = button.dataset.cpTool;
    world.cpEditAnchor = null;
    world.cpEditGhost = null;
    syncCpEditControls();
    drawCreasePattern();
  });
}
cpEditApply?.addEventListener("click", async () => {
  cpEditApply.disabled = true;
  try { await applyCpEdits(); } catch (error) { surfaceCpEditError(error); }
  finally { cpEditApply.disabled = false; }
});
cpEditRevert?.addEventListener("click", () => {
  try { revertCpEdits(); } catch (error) { surfaceCpEditError(error); }
});
for (const [button, key] of [
  [cpSnapVerticesToggle, "vertices"],
  [cpSnapIntersectionsToggle, "intersections"],
  [cpSnapEdgesToggle, "edges"],
  [cpSnapNormalsToggle, "normals"],
]) {
  button?.addEventListener("click", () => {
    try { setCpSnapOptions({ [key]: !world.cpSnapOptions[key] }); }
    catch (error) { surfaceCpEditError(error); }
  });
}
cpSnapAxisSelect?.addEventListener("change", () => {
  try { setCpSnapOptions({ axis: cpSnapAxisSelect.value }); }
  catch (error) { surfaceCpEditError(error); }
});
cpSnapRadiusSlider?.addEventListener("input", () => {
  try { setCpSnapOptions({ radiusPx: Number(cpSnapRadiusSlider.value) }); }
  catch (error) { surfaceCpEditError(error); }
});

// cp view zoom / pan state
let cpPanAnchor = null; // { clientX, clientY, tx, ty }
let cpDidPan = false;
// Shuto設計 (2026-07-07, msg 4250): shift-drag = box-select (rubber band), plain
// drag stays pan (unchanged). Shift already means "add to selection" at click
// time elsewhere in this file, so this is the same modifier doing the same job
// for a drag instead of a click.
let cpBoxSelectAnchor = null; // { x, y } canvas px (dpr-scaled)
let cpDidBoxSelect = false;
// Shuto設計 (2026-07-07, live): alt-drag = "declare mode" — drag from one
// boundary edge's CP midpoint to another's to declare that weld pair directly
// (manual fallback, replacing select-A/select-B/click-add-pair with one drag).
let cpConnectAnchor = null; // { edgeId, x, y } canvas px — x,y is the edge midpoint
let cpDidConnect = false;
let cpEditDrag = null;
let cpEditDidDrag = false;

function cpCanvasPoint(event) {
  const rect = cpCanvas.getBoundingClientRect();
  const dpr = cpCanvas.width / Math.max(rect.width, 1);
  return [(event.clientX - rect.left) * dpr, (event.clientY - rect.top) * dpr];
}

function cpResetZoom() {
  world.cpZoom = 1;
  world.cpTx = 0;
  world.cpTy = 0;
  cpDidPan = false;
  drawCreasePattern();
}

cpCanvas.addEventListener("wheel", (event) => {
  if (!world.cpView) return;
  event.preventDefault();
  const rect = cpCanvas.getBoundingClientRect();
  const dpr = cpCanvas.width / Math.max(rect.width, 1);
  const cx = (event.clientX - rect.left) * dpr;
  const cy = (event.clientY - rect.top) * dpr;
  const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
  const oldZoom = world.cpZoom;
  const oldTx = world.cpTx;
  const oldTy = world.cpTy;
  world.cpZoom = Math.max(0.1, Math.min(30, oldZoom * factor));
  world.cpTx = cx - (cx - oldTx) * world.cpZoom / oldZoom;
  world.cpTy = cy - (cy - oldTy) * world.cpZoom / oldZoom;
  drawCreasePattern();
}, { passive: false });

cpCanvas.addEventListener("pointerdown", (event) => {
  if (!world.cpView) return;
  if (world.cpEditMode) {
    event.preventDefault();
    const dev = cpEditDevPoint(event);
    if (!dev) return;
    if (world.cpEditTool === "move") {
      const hit = hitCpVertex(ensureCpEditState().lines, dev[0], dev[1], cpEditSnapRadiusDev());
      if (hit) {
        cpEditDrag = { vertexId: hit.vertexId, start: hit.point.slice() };
        cpEditDidDrag = false;
        cpCanvas.setPointerCapture(event.pointerId);
      }
    }
    return;
  }
  if (event.altKey) {
    const hit = cpHit(event);
    const edge = hit?.type === "edge" ? selectionEdge(hit.id) : null;
    if (!edge || edge.role !== "boundary") return; // not on a boundary edge — fall through to nothing (no pan either, alt is a deliberate gesture)
    const [mx, my] = cpPoint({ dev: edgeDevMidpoint({ id: hit.id }) });
    cpConnectAnchor = { edgeId: hit.id, x: mx, y: my };
    cpDidConnect = false;
    const [px, py] = cpCanvasPoint(event);
    world.cpConnectLine = { x0: mx, y0: my, x1: px, y1: py };
    cpCanvas.setPointerCapture(event.pointerId);
    drawCreasePattern();
    return;
  }
  if (event.shiftKey) {
    const [x, y] = cpCanvasPoint(event);
    cpBoxSelectAnchor = { x, y };
    cpDidBoxSelect = false;
    world.cpBoxSelectRect = { x0: x, y0: y, x1: x, y1: y };
    cpCanvas.setPointerCapture(event.pointerId);
    return;
  }
  cpPanAnchor = { clientX: event.clientX, clientY: event.clientY, tx: world.cpTx, ty: world.cpTy };
  cpDidPan = false;
  cpCanvas.setPointerCapture(event.pointerId);
});

cpCanvas.addEventListener("pointermove", (event) => {
  if (world.cpEditMode) {
    const dev = cpEditDevPoint(event);
    if (!dev) return;
    const state = ensureCpEditState();
    if (cpEditDrag) {
      const rawSnap = snapCpPoint(state.lines, dev[0], dev[1], cpEditSnapRadiusDev(), {
        ...world.cpSnapOptions,
        excludeVertexId: cpEditDrag.vertexId,
      });
      const constrained = constrainCpAxisPoint(cpEditDrag.start, rawSnap.point, world.cpSnapOptions.axis);
      const snapped = world.cpSnapOptions.axis === "off"
        ? rawSnap
        : { ...rawSnap, point: constrained, type: "axis", axis: world.cpSnapOptions.axis };
      cpEditDidDrag = cpEditDidDrag || Math.hypot(snapped.point[0] - cpEditDrag.start[0], snapped.point[1] - cpEditDrag.start[1]) > cpEditSnapRadiusDev() * 0.15;
      world.cpEditGhost = { from: cpEditDrag.start.slice(), to: snapped.point.slice(), assignment: "B", kind: "move" };
    } else if (world.cpEditTool === "add" && world.cpEditAnchor) {
      const snapped = constrainCpLineEndpoint(
        state.lines,
        world.cpEditAnchor,
        dev[0], dev[1],
        cpEditSnapRadiusDev(),
        world.cpSnapOptions,
      );
      world.cpEditGhost = { from: world.cpEditAnchor.slice(), to: snapped.point.slice(), assignment: world.cpEditAssignment, kind: "add" };
    }
    drawCreasePattern();
    return;
  }
  if (cpConnectAnchor) {
    const [x, y] = cpCanvasPoint(event);
    if (Math.abs(x - cpConnectAnchor.x) > 3 || Math.abs(y - cpConnectAnchor.y) > 3) cpDidConnect = true;
    world.cpConnectLine = { x0: cpConnectAnchor.x, y0: cpConnectAnchor.y, x1: x, y1: y };
    const hit = cpHit(event);
    setHover(hit ? hit.id : null);
    drawCreasePattern();
    return;
  }
  if (cpBoxSelectAnchor) {
    const [x, y] = cpCanvasPoint(event);
    if (Math.abs(x - cpBoxSelectAnchor.x) > 3 || Math.abs(y - cpBoxSelectAnchor.y) > 3) cpDidBoxSelect = true;
    world.cpBoxSelectRect = { x0: cpBoxSelectAnchor.x, y0: cpBoxSelectAnchor.y, x1: x, y1: y };
    drawCreasePattern();
    return;
  }
  if (cpPanAnchor) {
    const dx = event.clientX - cpPanAnchor.clientX;
    const dy = event.clientY - cpPanAnchor.clientY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      cpDidPan = true;
      const rect = cpCanvas.getBoundingClientRect();
      const dpr = cpCanvas.width / Math.max(rect.width, 1);
      world.cpTx = cpPanAnchor.tx + dx * dpr;
      world.cpTy = cpPanAnchor.ty + dy * dpr;
      drawCreasePattern();
    }
    return;
  }
  const hit = cpHit(event);
  setHover(hit ? hit.id : null);
});

cpCanvas.addEventListener("pointerup", (event) => {
  if (world.cpEditMode) {
    if (cpEditDrag) {
      const drag = cpEditDrag;
      const dev = cpEditDevPoint(event);
      cpEditDrag = null;
      world.cpEditGhost = null;
      try { cpCanvas.releasePointerCapture(event.pointerId); } catch (_) {}
      if (dev && cpEditDidDrag) {
        try { moveCpVertex(drag.vertexId, dev[0], dev[1]); }
        catch (error) { surfaceCpEditError(error); }
      }
      drawCreasePattern();
    }
    return;
  }
  if (cpConnectAnchor) {
    const fromEdgeId = cpConnectAnchor.edgeId;
    cpConnectAnchor = null;
    world.cpConnectLine = null;
    try { cpCanvas.releasePointerCapture(event.pointerId); } catch (_) {}
    const hit = cpHit(event);
    if (hit?.type === "edge" && hit.id !== fromEdgeId) addExplicitWeldPairEdgeIds(fromEdgeId, hit.id);
    drawCreasePattern();
    return;
  }
  if (cpBoxSelectAnchor) {
    const rect = world.cpBoxSelectRect;
    cpBoxSelectAnchor = null;
    world.cpBoxSelectRect = null;
    try { cpCanvas.releasePointerCapture(event.pointerId); } catch (_) {}
    if (rect && (Math.abs(rect.x1 - rect.x0) > 3 || Math.abs(rect.y1 - rect.y0) > 3)) {
      const devA = cpCanvasToDev(rect.x0, rect.y0);
      const devB = cpCanvasToDev(rect.x1, rect.y1);
      if (devA && devB) selectEdgesInDevRect(devA[0], devA[1], devB[0], devB[1], { add: true });
    }
    drawCreasePattern();
    return;
  }
  cpPanAnchor = null;
  try { cpCanvas.releasePointerCapture(event.pointerId); } catch (_) {}
});

cpCanvas.addEventListener("pointercancel", (event) => {
  cpEditDrag = null;
  cpEditDidDrag = false;
  world.cpEditGhost = null;
  cpPanAnchor = null;
  cpBoxSelectAnchor = null;
  cpDidBoxSelect = false;
  world.cpBoxSelectRect = null;
  cpConnectAnchor = null;
  cpDidConnect = false;
  world.cpConnectLine = null;
});

cpCanvas.addEventListener("pointerleave", () => {
  if (!cpPanAnchor) setHover(null);
});

cpCanvas.addEventListener("dblclick", (event) => {
  cpResetZoom();
});

cpCanvas.addEventListener("click", (event) => {
  if (world.cpEditMode) {
    if (cpEditDidDrag) { cpEditDidDrag = false; return; }
    const dev = cpEditDevPoint(event);
    if (!dev) return;
    try {
      if (world.cpEditTool === "add") {
        const snapped = snapCpPoint(
          ensureCpEditState().lines,
          dev[0], dev[1],
          cpEditSnapRadiusDev(),
          world.cpSnapOptions,
        );
        if (!world.cpEditAnchor) {
          world.cpEditAnchor = snapped.point.slice();
          world.cpEditGhost = { from: snapped.point.slice(), to: snapped.point.slice(), assignment: world.cpEditAssignment, kind: "add" };
        } else {
          const from = world.cpEditAnchor;
          world.cpEditAnchor = null;
          world.cpEditGhost = null;
          addCreaseLine(from[0], from[1], dev[0], dev[1], world.cpEditAssignment);
        }
      } else if (world.cpEditTool === "delete") {
        const hit = hitCpLine(ensureCpEditState().lines, dev[0], dev[1], cpEditSnapRadiusDev());
        if (!hit) throw new Error("select a crease line to delete");
        deleteCreaseLines([hit.id]);
      }
    } catch (error) {
      surfaceCpEditError(error);
    }
    drawCreasePattern();
    return;
  }
  if (cpDidPan) { cpDidPan = false; return; }
  if (cpDidBoxSelect) { cpDidBoxSelect = false; return; }
  if (cpDidConnect) { cpDidConnect = false; return; }
  // Faces mode (area weld): click picks a whole ORIGINAL polygon (from
  // world.areaWeldFaces), not the triangulated canonical face cpHit() would
  // resolve — CP-click/AI parity with playgroundAPI.selectAreaWeldFaces().
  if (world.areaWeldMode === "faces" && world.areaWeldFaces.length) {
    const dev = cpEditDevPoint(event);
    const face = dev ? areaWeldFaceAtDevPoint(dev[0], dev[1]) : null;
    if (face) { assignAreaWeldFaceClick(face.faceId); return; }
  }
  hidePinMenu();
  const hit = cpHit(event);
  if (hit) selectElement(hit.id, "2d", { toggle: isMultiSelectEvent(event), add: event.shiftKey && !isMultiSelectEvent(event) });
});

document.addEventListener("pointerdown", (event) => {
  if (pinMenu.hidden || pinMenu.contains(event.target)) return;
  hidePinMenu();
}, true);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (world.cpEditMode && (world.cpEditAnchor || world.cpEditGhost)) {
      world.cpEditAnchor = null;
      world.cpEditGhost = null;
      cpEditDrag = null;
      drawCreasePattern();
      return;
    }
    hidePinMenu();
    deselectAll();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    const cpApplyHistoryAvailable = event.shiftKey
      ? world.cpEditApplyRedoStack.length > 0
      : world.cpEditApplyUndoStack.length > 0;
    if (world.cpEditMode || cpApplyHistoryAvailable) {
      const operation = event.shiftKey ? redoCpEditHistory() : undoCpEditHistory();
      void operation.catch(surfaceCpEditError);
      return;
    }
    sendHistoryEdit(event.shiftKey ? "redoEdit" : "undoEdit");
  }
});

for (const input of pinAxisChecks) {
  input.addEventListener("change", () => {
    if (world.pinMenuNode === null) return;
    const axes = [0, 1, 2].map((axis) => (pinAxisChecks[axis].checked ? 1 : 0));
    const updated = setAnchorAxes(world.pinMenuNode, axes);
    if (updated) syncPinMenu(updated);
  });
}

for (const button of moveAxisButtons) {
  button.addEventListener("click", () => setMoveAxis(Number(button.dataset.moveAxis)));
}

moveMinus.addEventListener("click", () => sendMoveStep(-1));
movePlus.addEventListener("click", () => sendMoveStep(1));
moveRelease.addEventListener("click", () => {
  if (world.pending) return;
  world.nodeHold = false;
  world.pending = true;
  worker.postMessage(messageWithCurrentSolverSeed({ type: "release", iterations: Number(inputs.iter.value) * 2 }));
  dragHint.textContent = "selection released";
});

// ====================================================================
// Generic Node dynamics (NobleEuler): the model-agnostic successor to the
// special Kresling snap-test panel. Select any vertices, push along an axis,
// release to relax. A branch flip on release IS a snap — surfaced generically
// via announceBranchOutcome (no model-specific heights/basins/copy). Reuses the
// same drag/release worker protocol + the nodeHold gate added to postStep().
// ====================================================================
const ndSel = document.getElementById("ndSel");
const ndAxisButtons = [document.getElementById("ndAxisX"), document.getElementById("ndAxisY"), document.getElementById("ndAxisZ")];
const ndMagSlider = document.getElementById("ndMagSlider");
const ndMagInput = document.getElementById("ndMagInput");
const ndMagLabel = document.getElementById("ndMagLabel");
const ndDrive = document.getElementById("ndDrive");
const ndRelease = document.getElementById("ndRelease");
const ndReadout = document.getElementById("ndReadout");
const ndRealised = document.getElementById("ndRealised");
const ndResult = document.getElementById("ndResult");
const ndConverged = document.getElementById("ndConverged");
const ndStatus = document.getElementById("ndStatus");
world.nodeAxis = 2; // default z, matching the axis pills' initial aria-pressed

function setNdStatus(text) { if (ndStatus) ndStatus.textContent = text || ""; }
function ndAxisName() { return ["x", "y", "z"][world.nodeAxis]; }
function setNodeAxis(axis) {
  const normalized = Math.max(0, Math.min(2, Math.floor(Number(axis) || 0)));
  world.nodeAxis = normalized;
  setMoveAxis(normalized);
  for (const button of ndAxisButtons) {
    if (button) button.setAttribute("aria-pressed", String(Number(button.dataset.ndAxis) === normalized));
  }
  return normalized;
}
function updateNdMagLabel() {
  if (ndMagLabel) ndMagLabel.textContent = `Displacement ${Number(ndMagInput.value || 0).toFixed(1)} mm`;
}
for (const b of ndAxisButtons) {
  if (!b) continue;
  b.addEventListener("click", () => setNodeAxis(b.dataset.ndAxis));
}
setNodeAxis(world.nodeAxis);
if (ndMagSlider) ndMagSlider.addEventListener("input", () => { if (ndMagInput) ndMagInput.value = ndMagSlider.value; updateNdMagLabel(); });
if (ndMagInput) ndMagInput.addEventListener("input", () => {
  if (ndMagSlider) {
    const v = Math.max(Number(ndMagSlider.min), Math.min(Number(ndMagSlider.max), Number(ndMagInput.value) || 0));
    ndMagSlider.value = String(v);
  }
  updateNdMagLabel();
});

function ndDriveDisplacement() {
  if (!world.state || world.pending) return;
  const nodes = selectedCanonicalNodes();
  if (!nodes.length) { setNdStatus("select 1+ vertices first"); return; }
  const mag = Number(ndMagInput.value) || 0;
  if (Math.abs(mag) < 1.0e-9) { setNdStatus("set a non-zero displacement"); return; }
  // Snapshot the branch we are leaving (current settled state) so release can tell
  // whether we crossed into a different one.
  world.nodeBranchBefore = (world.state && Array.isArray(world.state.hinges)) ? driveMockBranch(world.state) : null;
  world.nodeHold = true;
  const axis = world.nodeAxis;
  const constraints = nodes.map((n) => {
    const p = nodePosition(n);
    p[axis] += mag;
    const axes = [0, 0, 0]; axes[axis] = 1; // hold only along the driven axis — let the rest relax (find the buckled config)
    return { node: n, position: p, axes };
  });
  world.pending = true;
  worker.postMessage(messageWithCurrentSolverSeed({ type: "drag", constraints, iterations: Number(inputs.iter.value) * 2 }));
  if (ndReadout) ndReadout.hidden = false;
  if (ndRealised) ndRealised.textContent = `${mag.toFixed(1)} mm ${ndAxisName()}`;
  if (ndResult) ndResult.textContent = "holding…";
  if (ndConverged) ndConverged.textContent = "—";
  setNdStatus(`holding ${nodes.length} vertex${nodes.length === 1 ? "" : "es"} at ${mag.toFixed(1)} mm ${ndAxisName()} — release to let it settle`);
}

function ndReleaseHold() {
  if (!world.nodeHold) { setNdStatus("drive a displacement first, then release"); return; }
  world.nodeHold = false;
  world.nodeAwaitSettle = true; // compare branch once it settles (in updateNodeDynUI)
  world.pending = true;
  worker.postMessage(messageWithCurrentSolverSeed({ type: "release", iterations: Number(inputs.iter.value) * 8 }));
  if (ndResult) ndResult.textContent = "settling…";
  setNdStatus("released — relaxing to the nearest state…");
}

if (ndDrive) ndDrive.addEventListener("click", ndDriveDisplacement);
if (ndRelease) ndRelease.addEventListener("click", ndReleaseHold);

// Per-frame UI sync (called from updateReadout): selection label, enablement,
// and the post-release branch comparison.
function updateNodeDynUI(state) {
  if (!ndSel) return;
  const nodes = selectedCanonicalNodes();
  syncNodeDynamicsSelectionSummary(nodes);
  if (ndDrive) ndDrive.disabled = !(nodes.length > 0 && !!world.state && !world.pending);
  if (ndRelease) ndRelease.disabled = !world.nodeHold;
  if (world.nodeAwaitSettle && !world.pending && state && state.success !== false) {
    world.nodeAwaitSettle = false;
    const after = (state && Array.isArray(state.hinges)) ? driveMockBranch(state) : null;
    const changed = announceBranchOutcome(world.nodeBranchBefore, after);
    if (ndResult) ndResult.textContent = changed ? "settled to a new state" : "same state";
    if (ndConverged) ndConverged.textContent = "✓ settled";
    setNdStatus(changed
      ? "snapped — the structure settled into a different branch."
      : "released — settled back to the same branch.");
  }
}
updateNdMagLabel();

edgeFlip.addEventListener("click", () => sendEdgeEdit("flip"));
edgeAngleApply.addEventListener("click", () => sendEdgeEdit("setTargetAngle", Number(edgeAngleInput.value)));
document.getElementById("bulkSetM")?.addEventListener("click", () => setEdgesAssignment("M"));
document.getElementById("bulkSetV")?.addEventListener("click", () => setEdgesAssignment("V"));
document.getElementById("bulkNeutral")?.addEventListener("click", () => setEdgesAssignment("neutral"));
document.getElementById("bulkFlipMv")?.addEventListener("click", () => setEdgesAssignment("flip"));
document.getElementById("bulkSetMWeld")?.addEventListener("click", () => setEdgesAssignment("M"));
document.getElementById("bulkSetVWeld")?.addEventListener("click", () => setEdgesAssignment("V"));
document.getElementById("bulkNeutralWeld")?.addEventListener("click", () => setEdgesAssignment("neutral"));
document.getElementById("bulkFlipMvWeld")?.addEventListener("click", () => setEdgesAssignment("flip"));
edgeAngleInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") sendEdgeEdit("setTargetAngle", Number(edgeAngleInput.value));
});
edgeUndo.addEventListener("click", () => sendHistoryEdit("undoEdit"));
edgeRedo.addEventListener("click", () => sendHistoryEdit("redoEdit"));

let splitDrag = null;

// Specimen §14 splitter behaviour: drag 1:1 into a snap zone below the working
// min; release below the snap threshold → animated snap-collapse (full-screen the
// neighbour); double-click → animated reset to the default ratio. No collapse
// button — collapse is drag-to-edge, re-expand is double-click on the seam.
const CP_SNAP_PX = 160;
const ASIDE_SNAP_PX = 170;
function animateSplit(fn) {
  document.body.classList.add("split-animating");
  fn();
  setTimeout(() => document.body.classList.remove("split-animating"), 260);
}
// Loose setters used only mid-drag: allow shrinking past the working min down to a
// small floor so the snap zone is reachable (the hard min is re-applied on release).
function setCpWidthDrag(width) {
  if (narrowLayout()) return;
  const rect = workbench.getBoundingClientRect();
  const max = Math.max(60, rect.width - 40); // let 3D shrink to the snap zone mid-drag
  world.cpWidth = Math.max(60, Math.min(max, Number(width) || 60));
  document.documentElement.style.setProperty("--cp-width", `${world.cpWidth}px`);
  resize();
}
// Collapse the 3D pane by letting the CP fill the workbench (transient view state —
// not persisted, so a reload restores a sane split; double-click the seam to reset).
function collapse3dView() {
  const wbW = workbench.getBoundingClientRect().width;
  world.cpWidth = Math.max(60, wbW - 2);
  document.documentElement.style.setProperty("--cp-width", `${world.cpWidth}px`);
  resize();
}
function setAsideWidthDrag(width) {
  if (narrowLayout()) return;
  const max = Math.max(80, window.innerWidth * 0.6);
  world.asideWidth = Math.max(80, Math.min(max, Number(width) || 80));
  document.documentElement.style.setProperty("--aside-width", `${world.asideWidth}px`);
  resize();
}

cpSplitter.addEventListener("pointerdown", (event) => {
  if (event.target === cpCollapse || world.cpCollapsed) return;
  if (narrowLayout()) {
    splitDrag = {
      pointerId: event.pointerId,
      mode: "vertical",
      startY: event.clientY,
      startHeight: cpPanel.getBoundingClientRect().height,
      moved: false,
    };
  } else {
    splitDrag = {
      pointerId: event.pointerId,
      mode: "horizontal",
      startX: event.clientX,
      startWidth: cpPanel.getBoundingClientRect().width,
      moved: false,
    };
  }
  cpSplitter.classList.add("dragging");
  cpSplitter.setPointerCapture(event.pointerId);
  event.preventDefault();
});

cpSplitter.addEventListener("pointermove", (event) => {
  if (!splitDrag || splitDrag.pointerId !== event.pointerId) return;
  if (splitDrag.mode === "vertical") {
    splitDrag.moved = splitDrag.moved || splitterDragMoved(splitDrag.startY, event.clientY);
    if (splitDrag.moved) setCpHeight(splitDrag.startHeight + splitDrag.startY - event.clientY, false);
  } else {
    splitDrag.moved = splitDrag.moved || splitterDragMoved(splitDrag.startX, event.clientX);
    if (splitDrag.moved) setCpWidthDrag(splitDrag.startWidth + splitDrag.startX - event.clientX);
  }
});

function endSplitDrag(event) {
  if (!splitDrag || splitDrag.pointerId !== event.pointerId) return;
  const drag = splitDrag;
  const mode = drag.mode;
  splitDrag = null;
  cpSplitter.classList.remove("dragging");
  if (cpSplitter.hasPointerCapture(event.pointerId)) cpSplitter.releasePointerCapture(event.pointerId);
  if (mode === "vertical") {
    if (drag.moved && world.cpHeight) setCpHeight(world.cpHeight, true);
    return;
  }
  const decision = splitterReleaseDecision({
    moved: drag.moved,
    size: world.cpWidth,
    neighborSize: workbench.getBoundingClientRect().width - Number(world.cpWidth),
    snapPx: CP_SNAP_PX,
    allowNeighborCollapse: true,
  });
  if (decision === "identity") return;
  if (decision === "collapse-self") {
    animateSplit(() => setCpCollapsed(true)); // CP dragged shut → collapse CP
  } else if (decision === "collapse-neighbor") {
    animateSplit(collapse3dView); // 3D dragged shut → CP fills, 3D view collapses
  } else if (decision === "persist") {
    setCpWidth(world.cpWidth, true); // re-apply the working min + persist
  }
}

cpSplitter.addEventListener("pointerup", endSplitDrag);
cpSplitter.addEventListener("pointercancel", endSplitDrag);
// Double-click the seam → animated reset to the default ratio (re-expands if collapsed).
cpSplitter.addEventListener("dblclick", () => {
  if (narrowLayout()) return;
  const rect = workbench.getBoundingClientRect();
  animateSplit(() => {
    if (world.cpCollapsed) setCpCollapsed(false);
    setCpWidth(rect.width * 0.3, true);
  });
});

cpCollapse.addEventListener("click", () => setCpCollapsed(!world.cpCollapsed));

// Control panel (aside) splitter — horizontal-only (no narrow/vertical mode:
// the splitter itself is display:none under 900px, see media query above).
let asideSplitDrag = null;

asideSplitter.addEventListener("pointerdown", (event) => {
  if (event.target === asideCollapse || world.asideCollapsed || narrowLayout()) return;
  asideSplitDrag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startWidth: asideEl.getBoundingClientRect().width,
    moved: false,
  };
  asideSplitter.classList.add("dragging");
  asideSplitter.setPointerCapture(event.pointerId);
  event.preventDefault();
});

asideSplitter.addEventListener("pointermove", (event) => {
  if (!asideSplitDrag || asideSplitDrag.pointerId !== event.pointerId) return;
  asideSplitDrag.moved = asideSplitDrag.moved || splitterDragMoved(asideSplitDrag.startX, event.clientX);
  if (asideSplitDrag.moved) setAsideWidthDrag(asideSplitDrag.startWidth + asideSplitDrag.startX - event.clientX);
});

function endAsideSplitDrag(event) {
  if (!asideSplitDrag || asideSplitDrag.pointerId !== event.pointerId) return;
  const drag = asideSplitDrag;
  asideSplitDrag = null;
  asideSplitter.classList.remove("dragging");
  if (asideSplitter.hasPointerCapture(event.pointerId)) asideSplitter.releasePointerCapture(event.pointerId);
  const decision = splitterReleaseDecision({
    moved: drag.moved,
    size: world.asideWidth,
    snapPx: ASIDE_SNAP_PX,
  });
  if (decision === "collapse-self") animateSplit(() => setAsideCollapsed(true));
  else if (decision === "persist") setAsideWidth(world.asideWidth, true);
}

asideSplitter.addEventListener("pointerup", endAsideSplitDrag);
asideSplitter.addEventListener("pointercancel", endAsideSplitDrag);
asideSplitter.addEventListener("dblclick", () => {
  if (narrowLayout()) return;
  animateSplit(() => {
    if (world.asideCollapsed) setAsideCollapsed(false);
    setAsideWidth(340, true);
  });
});

asideCollapse.addEventListener("click", () => setAsideCollapsed(!world.asideCollapsed));

modelPreset.addEventListener("change", async () => {
  world.foldEnergy.clear();
  try {
    await loadPreset(modelPreset.value, { materials: "prompt" });
  } catch (error) {
    statusEl.textContent = error.message;
  }
});

// (BraveGuericke) Auto-fit view toggle. OFF freezes the fitted scale so the model
// shrinks on screen as it folds (compact fold vs blown-up crumple become visible).
const autoFitToggle = document.getElementById("autoFitToggle");
if (autoFitToggle) {
  autoFitToggle.addEventListener("change", () => {
    setAutoFitView({ autoFit: autoFitToggle.checked });
  });
}
const autoFitSizeSlider = document.getElementById("autoFitSizeSlider");
const autoFitSizeInput = document.getElementById("autoFitSizeInput");
autoFitSizeSlider?.addEventListener("input", () => {
  setAutoFitView({ autoFitFillPercent: autoFitSizeSlider.value });
});
autoFitSizeInput?.addEventListener("change", () => {
  setAutoFitView({ autoFitFillPercent: autoFitSizeInput.value });
});
syncAutoFitControls();

modelFile.addEventListener("change", async () => {
  world.foldEnergy.clear();
  try {
    await importModelFile(modelFile.files?.[0]);
    modelFile.value = "";
  } catch (error) {
    statusEl.textContent = error.message;
  }
});

exportJson.addEventListener("click", async () => {
  try {
    await exportCurrentJson({ download: true, clipboard: true });
  } catch (error) {
    statusEl.textContent = error.message;
  }
});

printCp.addEventListener("click", () => {
  try {
    printCurrentCreasePattern({ open: true, download: false });
  } catch (error) {
    statusEl.textContent = error.message;
  }
});

modelDrop.addEventListener("dragover", (event) => {
  event.preventDefault();
  modelDrop.classList.add("dragging");
});

modelDrop.addEventListener("dragleave", () => {
  modelDrop.classList.remove("dragging");
});

modelDrop.addEventListener("drop", async (event) => {
  event.preventDefault();
  modelDrop.classList.remove("dragging");
  try {
    await importModelFile(event.dataTransfer?.files?.[0]);
  } catch (error) {
    statusEl.textContent = error.message;
  }
});

themeToggle.addEventListener("click", () => {
  setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  drawCreasePattern();
  requestRender("theme");
});

uiScaleSlider?.addEventListener("input", () => setUiScale(uiScaleSlider.value));

kLabelToggle.addEventListener("click", () => setKLabels(!world.cpShowK));

facetToggle.addEventListener("click", () => {
  if (facetToggle.disabled) return;
  world.cpShowFacet = !world.cpShowFacet;
  facetToggle.setAttribute("aria-pressed", String(world.cpShowFacet));
  drawCreasePattern();
  syncFacetBatchVisibility();
  requestRender("facetToggle");
});

document.getElementById("mvHighlightToggle")?.addEventListener("click", () => {
  setMvHighlight({ visible: !(world.mvHighlight?.visible !== false) });
});
document.getElementById("mvWidthSlider")?.addEventListener("input", (event) => {
  setMvHighlight({ width: event.target.value });
});
document.getElementById("mvOpacitySlider")?.addEventListener("input", (event) => {
  setMvHighlight({ opacity: event.target.value });
});

document.getElementById("faceFlatToggle")?.addEventListener("click", () => {
  setFaceAppearance({ flat: !(world.faceAppearance?.flat) });
});
document.getElementById("faceOpacitySlider")?.addEventListener("input", (event) => {
  setFaceAppearance({ opacity: event.target.value });
});
document.getElementById("faceColorInput")?.addEventListener("input", (event) => {
  // Picking a flat colour implies you want flat faces — otherwise the swatch silently
  // does nothing while the height/strain colormap is still on (Shuto, 2026-07-09).
  setFaceAppearance({ color: event.target.value, flat: true });
});
document.getElementById("glassTransmissionSlider")?.addEventListener("input", (event) => {
  setGlassAppearance({ transmission: event.target.value });
});
document.getElementById("glassReflectionSlider")?.addEventListener("input", (event) => {
  setGlassAppearance({ reflection: event.target.value });
});
document.getElementById("glassRoughnessSlider")?.addEventListener("input", (event) => {
  setGlassAppearance({ roughness: event.target.value });
});
document.getElementById("glassColorInput")?.addEventListener("input", (event) => {
  setGlassAppearance({ color: event.target.value });
});

document.getElementById("nodeOpacitySlider")?.addEventListener("input", (event) => {
  setNodeAppearance({ opacity: event.target.value });
});
document.getElementById("nodeColorInput")?.addEventListener("input", (event) => {
  setNodeAppearance({ color: event.target.value });
});

document.getElementById("flipHighlightToggle")?.addEventListener("click", () => {
  setFlipHighlight({ visible: !(world.flipHighlight?.visible) });
});
document.getElementById("flipDeadbandSlider")?.addEventListener("input", (event) => {
  setFlipHighlight({ deadbandDeg: event.target.value });
});

document.getElementById("diffMarkBtn")?.addEventListener("click", () => markDiffReference());
document.getElementById("diffClearBtn")?.addEventListener("click", () => clearDiffReference());
document.getElementById("diffAutoClipToggle")?.addEventListener("click", () => setDiffClip({ autoClip: !(world.diff?.autoClip) }));
document.getElementById("diffClipSlider")?.addEventListener("input", (event) => setDiffClip({ clipDeg: event.target.value }));

// ── View preference persistence (Shuto 2026-07-14): "save the current control-panel
// look as the boot default". Captures the VISUAL settings (not model/solver state) to
// localStorage so the playground boots with the user's tuned appearance. Theme has its
// own key (setTheme) so it's excluded here to avoid a double source of truth. ──
const VIEW_PREFS_KEY = "origami-playground-view-prefs-v1";
let FACTORY_VIEW_PREFS = null; // captured at boot before any saved prefs override

function collectViewPrefs() {
  const fa = world.faceAppearance || {};
  return {
    face: { opacity: fa.opacity, flat: Boolean(fa.flat), color: fa.color, washi: fa.washi !== false },
    glass: { ...(fa.glass || {}) },
    node: { ...(world.nodeAppearance || {}) },
    markerSize: world.markerBaseSize,
    nodesVisible: world.sphereVisible !== false,
    pinsVisible: world.pinVisible !== false,
    autoFit: { enabled: Boolean(world.autoFit), fillPercent: normalizeAutoFitFillPercent(world.autoFitFillPercent) },
    mv: { ...(world.mvHighlight || {}) },
    flip: { visible: world.flipHighlight?.visible !== false, deadbandDeg: world.flipHighlight?.deadbandDeg },
  };
}

function applyViewPrefs(p) {
  if (!p || typeof p !== "object") return;
  try {
    if (p.face) {
      if (p.face.washi !== undefined && world.faceAppearance) world.faceAppearance.washi = p.face.washi !== false;
      setFaceAppearance({ opacity: p.face.opacity, flat: p.face.flat, color: p.face.color });
    }
    if (p.glass) setGlassAppearance(p.glass);
    if (p.node) setNodeAppearance({ opacity: p.node.opacity, color: p.node.color });
    if (Number.isFinite(Number(p.markerSize))) { try { setMarkerSize(Number(p.markerSize)); } catch {} }
    if (p.nodesVisible !== undefined) setNodesVisible(p.nodesVisible);
    if (p.pinsVisible !== undefined) setPinsVisible(p.pinsVisible);
    if (p.autoFit && typeof p.autoFit === "object") {
      setAutoFitView({ autoFit: p.autoFit.enabled, autoFitFillPercent: p.autoFit.fillPercent });
    }
    if (p.mv) setMvHighlight({ visible: p.mv.visible, width: p.mv.width, opacity: p.mv.opacity });
    if (p.flip) setFlipHighlight({ visible: p.flip.visible, deadbandDeg: p.flip.deadbandDeg });
    if (world.state) updateSurface(world.state);
  } catch { /* tolerate partial / legacy-shaped prefs */ }
}

// ── View sidecar (2026-07-17, Shuto: 「復元時に restore view の option があるのは
// いいね」). How a scene is being looked at travels WITH a design but is not part
// of WHAT the design is: the same sheet seen through glass, through a strain map,
// or from another camera is one design, not three. So this rides beside the
// payload and is stripped before the content hash (ledger_store.canonicalLedgerPayload),
// exactly like provenance timestamps. If it ever entered identity, one design
// would mint a new ledger row per camera nudge and dedup would collapse.
//
// It reuses collectViewPrefs()/applyViewPrefs() — the existing localStorage view
// preferences — rather than inventing a second description of "the look", and
// adds the three scene settings those prefs do not carry.
export const VIEW_SIDECAR_SCHEMA = "origami_playground_view_v1";

function collectViewSnapshot() {
  let camera = null;
  try {
    const live = playgroundAPI.getCamera();
    camera = {
      target: Array.isArray(live?.target) ? [...live.target] : null,
      distance: Number(live?.distance),
      azimuthDeg: Number(live?.azimuthDeg),
      elevationDeg: Number(live?.elevationDeg),
    };
    if (!Number.isFinite(camera.distance)) camera = null;
  } catch { camera = null; }
  return {
    schema: VIEW_SIDECAR_SCHEMA,
    prefs: collectViewPrefs(),
    strainView: world.strainView || "off",
    foldabilityColoring: world.foldabilityColoring !== false,
    camera,
  };
}

function applyViewSnapshot(view) {
  if (!view || typeof view !== "object" || Array.isArray(view)) return false;
  if (view.schema && view.schema !== VIEW_SIDECAR_SCHEMA) return false;
  if (view.prefs) applyViewPrefs(view.prefs);
  if (typeof view.strainView === "string") { try { setStrainView(view.strainView); } catch {} }
  if (typeof view.foldabilityColoring === "boolean") { try { setFoldabilityColoring(view.foldabilityColoring); } catch {} }
  if (view.camera && Number.isFinite(Number(view.camera.distance))) {
    try {
      playgroundAPI.setCamera({
        target: view.camera.target || undefined,
        distance: view.camera.distance,
        azimuthDeg: view.camera.azimuthDeg,
        elevationDeg: view.camera.elevationDeg,
      });
    } catch { /* a camera that will not take is not a reason to drop the rest */ }
  }
  return true;
}

function saveViewPrefs() {
  try { localStorage.setItem(VIEW_PREFS_KEY, JSON.stringify(collectViewPrefs())); return true; }
  catch { return false; }
}
function loadViewPrefs() {
  try { const raw = localStorage.getItem(VIEW_PREFS_KEY); return raw ? JSON.parse(raw) : null; }
  catch { return null; }
}
function resetViewPrefs() {
  try { localStorage.removeItem(VIEW_PREFS_KEY); } catch {}
  if (FACTORY_VIEW_PREFS) applyViewPrefs(FACTORY_VIEW_PREFS); // revert the live look now
}

// ── Global panel preferences (Shuto 2026-07-14): "save the whole control panel as the
// boot default" — bundles the View look + solver material (ka/kc/kb, iter/step) + section
// order/collapse. Reset reverts everything to the factory captured at boot. ka/kc/kb
// precedence over a loaded model file stays governed by the existing mat:file≠user
// mismatch UI (Shuto: "違う場合は質問される"), so here we only seed the input values. ──
const PANEL_PREFS_KEY = "origami-playground-panel-prefs-v1";
let FACTORY_PANEL_PREFS = null;

function collectSolverPrefs() {
  return { ka: Number(inputs.ka.value), kc: Number(inputs.kc.value), kb: Number(inputs.kb.value), iter: Number(inputs.iter.value) };
}
function applySolverPrefs(s) {
  if (!s) return;
  const partial = {};
  if (Number.isFinite(Number(s.ka))) partial.axialStiffness = Number(s.ka);
  if (Number.isFinite(Number(s.kc))) partial.creaseStiffness = Number(s.kc);
  if (Number.isFinite(Number(s.kb))) partial.facetStiffness = Number(s.kb);
  if (Object.keys(partial).length) setStiffnessInputs(partial);
  if (Number.isFinite(Number(s.iter)) && inputs.iter) inputs.iter.value = String(Math.max(1, Math.round(Number(s.iter))));
  // Only re-solve if a model is already live; at boot the seeded inputs are read on the
  // first parametric build / model load (where file stiffness may override + flag mismatch).
  if (world.state && stiffnessInputsReady()) { try { rebuildMechanicsFromControl(); } catch {} }
}

function factoryLayoutFromDom() {
  // Sections reorder via CSS `order` only — DOM child order never changes — so the authored
  // data-section order IS the factory order, readable any time (used by Reset).
  const secs = [...document.querySelectorAll("aside section[data-section]")];
  const collapsed = {};
  for (const s of secs) collapsed[s.dataset.section] = s.dataset.sectionDefault === "collapsed";
  return { order: secs.map((s) => s.dataset.section), collapsed };
}
function getLayoutPrefs() {
  try { return typeof window.playgroundGetLayout === "function" ? window.playgroundGetLayout() : null; } catch { return null; }
}
function applyLayoutPrefs(layout) {
  if (!layout) return;
  try { if (typeof window.playgroundSetLayout === "function") window.playgroundSetLayout(layout); }
  catch { /* section-id set drifted from the saved snapshot — skip rather than break boot */ }
}

function collectPanelPrefs() {
  return { view: collectViewPrefs(), solver: collectSolverPrefs(), layout: getLayoutPrefs() };
}
function applyPanelPrefs(p) {
  if (!p || typeof p !== "object") return;
  if (p.view) applyViewPrefs(p.view);
  if (p.solver) applySolverPrefs(p.solver);
  if (p.layout) applyLayoutPrefs(p.layout);
}
function savePanelPrefs() {
  try { localStorage.setItem(PANEL_PREFS_KEY, JSON.stringify(collectPanelPrefs())); return true; } catch { return false; }
}
function loadPanelPrefs() {
  try { const raw = localStorage.getItem(PANEL_PREFS_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
function resetPanelPrefs() {
  try { localStorage.removeItem(PANEL_PREFS_KEY); } catch {}
  try { localStorage.removeItem(VIEW_PREFS_KEY); } catch {}                 // legacy view-only key
  try { if (typeof window.playgroundResetLayout === "function") window.playgroundResetLayout(); } catch {}
  if (FACTORY_PANEL_PREFS) applyPanelPrefs({ view: FACTORY_PANEL_PREFS.view, solver: FACTORY_PANEL_PREFS.solver, layout: factoryLayoutFromDom() });
}

// Apply the (Shuto-tuned) default View appearance at boot: face opacity onto the surface
// material, and sync the M/V + face + node control widgets to the world defaults.
// applyMvHighlight / applyNodeAppearance / updateSurface run on the first model load,
// which read these same defaults.
applyFaceOpacity();
syncFaceAppearanceUI();
syncGlassUI();
syncMvHighlightUI();
syncNodeAppearanceUI();
syncFlipHighlightUI();
syncDiffUI();
// strainView defaults to "off" now — make the clip rows / colour-scale legends match at
// boot (they don't all start hidden in the HTML).
syncStrainScaleVisibility();

// Capture the factory look (the code defaults now in world.* / stiffness inputs) BEFORE any
// saved prefs override it, so "Reset" can revert exactly. Layout factory is read from the DOM
// on demand (factoryLayoutFromDom). Applying the SAVED bundle is deferred to
// bootApplyPanelPrefs() — it must run after the panel manager initialises (it owns section
// order), so it's called near the end of boot. At boot there's no model yet, so material /
// stiffness settle into world.*/inputs and take effect on the first model load.
FACTORY_VIEW_PREFS = collectViewPrefs();
FACTORY_PANEL_PREFS = { view: collectViewPrefs(), solver: collectSolverPrefs(), layout: null };

function bootApplyPanelPrefs() {
  const saved = loadPanelPrefs();
  if (saved) { applyPanelPrefs(saved); return; }
  const legacyView = loadViewPrefs(); // migrate the earlier view-only default, if any
  if (legacyView) applyViewPrefs(legacyView);
}

// "Save current as default" / "Reset" — persist the whole control-panel look to this browser.
function flashButton(btn, msg, ms = 1200) {
  if (!btn) return;
  const prev = btn.dataset.label || btn.textContent;
  btn.dataset.label = prev;
  btn.textContent = msg;
  setTimeout(() => { btn.textContent = btn.dataset.label; }, ms);
}
document.getElementById("savePanelDefaultsBtn")?.addEventListener("click", () => {
  flashButton(document.getElementById("savePanelDefaultsBtn"), savePanelPrefs() ? "Saved ✓" : "Failed");
});
document.getElementById("resetPanelDefaultsBtn")?.addEventListener("click", () => {
  resetPanelPrefs();
  flashButton(document.getElementById("resetPanelDefaultsBtn"), "Reset ✓");
});
document.getElementById("pingTabBtn")?.addEventListener("click", async () => {
  const btn = document.getElementById("pingTabBtn");
  const r = await window.playgroundAPI.pingTab();
  flashButton(btn, r?.ok ? "Pinged ✓" : "Twin offline");
});

cpZoomReset.addEventListener("click", () => cpResetZoom());

layerToggle.addEventListener("click", () => {
  world.cpLayerView = !world.cpLayerView;
  layerToggle.setAttribute("aria-pressed", String(world.cpLayerView));
  layerToggle.textContent = world.cpLayerView ? "on" : "off";
  drawCreasePattern();
});

startInput.addEventListener("change", resetToInitialState);
resetButton.addEventListener("click", resetToInitialState);

pinReset.addEventListener("click", () => {
  hidePinMenu();
  setAnchors([]);
  dragHint.textContent = "pins cleared";
});

// ⑲ (id 4143): pulled out of the click handlers so playgroundAPI.setNodesVisible/
// setPinsVisible can drive the same state (UI<->API parity — these toggles had
// no API seam before).
function setNodesVisible(visible) {
  world.sphereVisible = Boolean(visible);
  if (world.nodeBatch && world.state) updateNodes(world.state);
  else world.nodes.forEach(m => { if (!m.userData.anchored) m.visible = world.sphereVisible; });
  nodeVisToggle.setAttribute("aria-pressed", String(world.sphereVisible));
  nodeVisToggle.textContent = world.sphereVisible ? "on" : "off";
  requestRender("node-toggle");
  return world.sphereVisible;
}

function setPinsVisible(visible) {
  world.pinVisible = Boolean(visible);
  if (world.nodeBatch && world.state) updateNodes(world.state);
  else world.nodes.forEach(m => { if (m.userData.anchored) m.visible = world.pinVisible; });
  pinVisToggle.setAttribute("aria-pressed", String(world.pinVisible));
  pinVisToggle.textContent = world.pinVisible ? "on" : "off";
  requestRender("pin-toggle");
  return world.pinVisible;
}

function setMarkerSize(size) {
  if (typeof size !== "number" || !Number.isFinite(size)) {
    throw new Error("marker size must be a finite number");
  }
  const min = Number(markerSizeSlider?.min ?? 0.01);
  const max = Number(markerSizeSlider?.max ?? 0.20);
  if (size < min || size > max) {
    throw new Error(`marker size must be within ${min}..${max}`);
  }
  // Even selecting the already-displayed value is an explicit View decision;
  // later topology rebuilds must not silently replace it with an auto value.
  world.markerSizeExplicit = true;
  const changed = Math.abs(Number(world.markerBaseSize) - size) > 1.0e-12;
  if (!changed) {
    if (markerSizeSlider) markerSizeSlider.value = String(size);
    return { size: Number(world.markerBaseSize), changed: false };
  }
  world.markerBaseSize = size;
  if (markerSizeSlider) markerSizeSlider.value = String(size);
  if (world.state) rebuildNodes(world.state);
  requestRender("marker-size");
  return { size: world.markerBaseSize, changed: true };
}

nodeVisToggle.addEventListener("click", () => setNodesVisible(!world.sphereVisible));
pinVisToggle.addEventListener("click", () => setPinsVisible(!world.pinVisible));

markerSizeSlider.addEventListener("input", () => {
  setMarkerSize(Number(markerSizeSlider.value));
});

strainViewSelect.addEventListener("change", () => {
  setStrainView(strainViewSelect.value);
});

creaseToggle.addEventListener("click", () => {
  // Toggle finite-width compliant strip vs zero-width simple model and reload.
  // reset reuses the worker's loaded payload, so it re-chooses the representation
  // from the new readParams() without a re-fetch.
  creaseRepresentationUI = creaseRepresentationUI === "compliant" ? "simple" : "compliant";
  creaseToggle.textContent = creaseRepresentationUI;
  creaseToggle.setAttribute("aria-pressed", String(creaseRepresentationUI === "compliant"));
  if (world.modelSource === "json") {
    exitAnalyzeScrubPreview("crease-representation");
    worker.postMessage({ type: "reset", params: readParams(), iterations: Number(inputs.iter.value) });
  }
});

energyToggle.addEventListener("click", () => {
  setEnergyMode(!world.energyMode);
});

foldEnergyToggle.addEventListener("click", () => {
  world.foldEnergyMode = !world.foldEnergyMode;
  foldEnergyToggle.setAttribute("aria-pressed", String(world.foldEnergyMode));
  foldEnergyToggle.textContent = world.foldEnergyMode ? "on" : "off";
  refreshVisuals();
  publishAgentState();
});

snapSoundToggle.addEventListener("click", () => {
  world.snapMuted = !world.snapMuted;
  snapSoundToggle.setAttribute("aria-pressed", String(!world.snapMuted));
  snapSoundToggle.textContent = world.snapMuted ? "muted" : "on";
  publishAgentState();
});

snapReplay.addEventListener("click", () => {
  replayReferenceSnapPath();
});

// Editing any clip by hand is an explicit override — turn Auto clip off so the manual
// value sticks instead of being overwritten on the next frame.
inputs.strainMax.addEventListener("change", () => {
  if (world.autoClip) setAutoClip(false);
  updateStrainScale();
  if (world.state) {
    rebuildLines(world.state);
    applyState(world.state);
  }
});

inputs.axialClip.addEventListener("change", () => {
  if (world.autoClip) setAutoClip(false);
  updateStrainScale();
  if (world.state) {
    rebuildLines(world.state);
    applyState(world.state);
  }
});

inputs.barClip.addEventListener("change", () => {
  if (world.autoClip) setAutoClip(false);
  updateStrainScale();
  applyElementStyles();
});

document.getElementById("autoClipToggle")?.addEventListener("click", () => setAutoClip(!world.autoClip));

inputs.fold.addEventListener("pointerdown", (event) => {
  try { inputs.fold.setPointerCapture(event.pointerId); } catch (_) { /* capture is best-effort */ }
  if (shouldUseOsLiveFoldPreview("progress")) startLiveFoldPreview();
});

inputs.fold.addEventListener("pointerup", () => {
  releaseLiveFoldPreview();
});

inputs.fold.addEventListener("pointercancel", () => {
  releaseLiveFoldPreview();
});

inputs.fold.addEventListener("lostpointercapture", () => {
  releaseLiveFoldPreview();
});

// Shuto要望 (2026-07-09): a second fold slider lives under the 3D view (#foldSliderView).
// Both drive the SAME logic through these named handlers; inputs.fold stays the single
// source of truth for the value, and syncFoldSliderMirror() keeps the viewport copy in
// step (including programmatic changes: reset/load/live-fold).
const foldSliderMirror = document.getElementById("foldSliderView");
const foldSliderMirrorVal = document.getElementById("foldSliderViewVal");
function syncFoldSliderMirror() {
  if (foldSliderMirror && document.activeElement !== foldSliderMirror) foldSliderMirror.value = inputs.fold.value;
  if (foldSliderMirrorVal) foldSliderMirrorVal.textContent = `${Math.round(Number(inputs.fold.value) * 100)}%`;
}
function syncFoldControlsFromCheckpoint(state) {
  const progress = Number(
    state?.params?.foldProgress
      ?? state?.params?.foldPercent
      ?? state?.params?.restDepth
      ?? state?.restDepth,
  );
  if (!Number.isFinite(progress)) return false;
  inputs.fold.value = String(normalizeFoldProgress(progress));
  syncFoldDepthFromSlider();
  syncFoldSliderMirror();
  return true;
}
function handleFoldSliderInput() {
  inputs.fold.value = String(normalizeFoldProgress(inputs.fold.value));
  syncFoldDepthFromSlider();
  if (!updateLiveFoldTarget()) rebuild(true, "auto", "progress");
  syncFoldSliderMirror();
}
function handleFoldSliderChange() {
  inputs.fold.value = String(normalizeFoldProgress(inputs.fold.value));
  syncFoldDepthFromSlider();
  if (!releaseLiveFoldPreview()) {
    if (updateLiveFoldTarget()) releaseLiveFoldPreview();
    else rebuild(true, "auto", "progress");
  }
  syncFoldSliderMirror();
}

inputs.fold.addEventListener("input", handleFoldSliderInput);
inputs.fold.addEventListener("change", handleFoldSliderChange);

// Mirror slider under the 3D view: forward its value to inputs.fold and run the same
// handlers, plus start/stop the OS live-fold preview like the panel slider's pointer path.
if (foldSliderMirror) {
  foldSliderMirror.addEventListener("pointerdown", () => {
    if (shouldUseOsLiveFoldPreview("progress")) startLiveFoldPreview();
  });
  foldSliderMirror.addEventListener("pointerup", () => releaseLiveFoldPreview());
  foldSliderMirror.addEventListener("pointercancel", () => releaseLiveFoldPreview());
  foldSliderMirror.addEventListener("input", () => {
    inputs.fold.value = foldSliderMirror.value;
    handleFoldSliderInput();
  });
  foldSliderMirror.addEventListener("change", () => {
    inputs.fold.value = foldSliderMirror.value;
    handleFoldSliderChange();
  });
}

for (const input of [inputs.rows, inputs.cols, inputs.angle, inputs.disc]) {
  input.addEventListener("change", () => rebuild(true, "auto", "sheet"));
}

function mechanicsControlSource() {
  return world.modelSource === "json" ? "mechanics" : "sheet";
}

function stiffnessInputsReady() {
  return [inputs.ka, inputs.kc, inputs.kb].every((input) => {
    const value = Number(input.value);
    return Number.isFinite(value) && value > 0;
  });
}

function rebuildMechanicsFromControl() {
  if (!stiffnessInputsReady()) return;
  markUserStiffnessSource();
  rebuild(true, "auto", mechanicsControlSource());
}

for (const input of [inputs.ka, inputs.kc, inputs.kb]) {
  input.addEventListener("input", rebuildMechanicsFromControl);
  input.addEventListener("change", rebuildMechanicsFromControl);
}

// One implementation of "return to the file's declaration", shared by the
// Advanced button and the inline material choice — two copies of a physics
// mutation would be two chances to diverge.
function applyLoadedFileMaterials() {
  if (!world.stiffnessFile) {
    dragHint.textContent = "This model has no file material settings";
    return false;
  }
  setStiffnessInputs(world.stiffnessFile);
  world.materialFoldAngleScale = world.stiffnessFile.foldAngleScale;
  world.stiffnessSource = "file";
  world.stiffnessMismatch = false;
  rebuild(true, "auto", mechanicsControlSource());
  setPendingMaterialChoice(null);
  return true;
}

document.getElementById("materialApplyFile")?.addEventListener("click", () => {
  if (applyLoadedFileMaterials()) dragHint.textContent = "File materials applied · mat:file";
});
document.getElementById("viewOfferRestore")?.addEventListener("click", () => {
  if (!pendingViewOffer) return;
  const applied = applyViewSnapshot(pendingViewOffer.view);
  dragHint.textContent = applied ? "Saved view restored" : "This file's saved view could not be applied";
  if (applied) setPendingViewOffer(null);
});
document.getElementById("viewOfferDismiss")?.addEventListener("click", () => {
  setPendingViewOffer(null);
  dragHint.textContent = "Kept the current view";
});
document.getElementById("materialKeepCurrent")?.addEventListener("click", () => {
  // Already the live state; answering only dismisses the question. The mismatch
  // stays visible on the header badge, so "kept" never becomes invisible.
  setPendingMaterialChoice(null);
  dragHint.textContent = "Current materials kept · mat:user≠file";
});

const stiffnessResetButton = document.getElementById("stiffnessResetButton");
stiffnessResetButton?.addEventListener("click", () => {
  if (!applyLoadedFileMaterials()) return;
  dragHint.textContent = "Loaded file material settings applied";
});
inputs.iter.addEventListener("change", () => {
  rebuild(true, "auto", mechanicsControlSource());
});

worker.onmessage = (event) => {
  if (BROWSER_STORE_MODE && world.workerAuthorityIdentity
      && !sameWorkerIdentity(event.data?.authority, world.workerAuthorityIdentity)) {
    return;
  }
  if (BROWSER_STORE_MODE && event.data?.type === "error" && event.data?.code) {
    const runtimePending = world.runtimeCommandRequests.get(event.data.runtimeRequestId);
    if (runtimePending) {
      world.runtimeCommandRequests.delete(event.data.runtimeRequestId);
      const error = new Error(event.data.message || event.data.code);
      error.code = event.data.code;
      runtimePending.reject(error);
    }
    recordStoreWorkerDenial(event.data);
    applyState(event.data);
    return;
  }
  if (event.data?.runtimeRequestId) {
    const runtimePending = world.runtimeCommandRequests.get(event.data.runtimeRequestId);
    if (runtimePending) {
      world.runtimeCommandRequests.delete(event.data.runtimeRequestId);
      runtimePending.resolve({
        receipt: event.data.runtimeReceipt,
        runtime: event.data.runtimeActuation,
      });
    }
  }
  if (event.data?.type === "snap") {
    handleSnapEvent(event.data);
    return;
  }
  if (event.data?.type === "exportDocument") {
    const pending = world.exportRequests.get(event.data.requestId);
    if (pending) {
      world.exportRequests.delete(event.data.requestId);
      pending.resolve(event.data);
    }
    return;
  }
  if (event.data?.type === "selfIntersections") {
    // Stale-reply guard: only the latest request's answer is kept (mirrors the
    // energyCurve handler just below) — a settle-edge fired while an earlier check
    // was still in flight must not let the old (now-outdated) count win.
    if (event.data.requestId === world.selfIntersectionsRequestId) {
      world.selfIntersections = { count: event.data.count, pairs: event.data.pairs };
      if (typeof updateSelfIntersectionBadge === "function") updateSelfIntersectionBadge();
    }
    return;
  }
  if (event.data?.type === "energyCurve") {
    if (!event.data.requestId || event.data.requestId === world.energyCurveRequestId) {
      world.energyCurve = event.data;
      world.energyCurvePending = false;
      drawCreasePattern();
    }
    return;
  }
  if (event.data?.type === "foldFrame") {
    if (event.data.requestId && event.data.requestId !== world.liveFoldLatestRequestId) return;
    applyFoldFrame(event.data);
    return;
  }
  if (event.data?.type === "liveFoldStepDone") {
    const pending = world.liveFoldRequests.get(event.data.requestId);
    if (pending) {
      world.liveFoldRequests.delete(event.data.requestId);
      world.liveFoldPending = false;
      const diagnostics = event.data.diagnostics || {};
      if (event.data.ok) {
        pending.resolve({
          diagnostics,
          realizedFraction: diagnostics.realizedProgress,
          foldProgress: diagnostics.realizedProgress,
        });
      } else {
        pending.reject(new Error(diagnostics.reason || "liveFoldStep rejected"));
      }
    }
    return;
  }
  if (event.data?.type === "liveFoldPreviewDone") {
    const pending = world.liveFoldRequests.get(event.data.requestId);
    if (pending) {
      world.liveFoldRequests.delete(event.data.requestId);
      world.liveFoldPending = false;
      const diagnostics = event.data.diagnostics || {};
      if (event.data.ok) {
        pending.resolve({
          diagnostics,
          realizedFraction: diagnostics.realizedProgress,
          foldProgress: diagnostics.realizedProgress,
        });
      } else {
        pending.reject(new Error(diagnostics.reason || "liveFoldPreview rejected"));
      }
      return;
    }
    if (!event.data.ok) {
      setOsLiveFoldError(new Error(event.data.diagnostics?.reason || "liveFoldPreview rejected"), "worker-liveFoldPreviewDone");
      return;
    }
    world.liveFoldPreviewSettled = true;
    world.settleLastReason = "gpu-live-preview";
    publishAgentState();
    return;
  }
  if (event.data?.type === "foldWeldGapPreview") {
    handleFoldWeldGapPreview(event.data);
    return;
  }
  // === W2-3→MVP fold→weld→close routing (RainyTuring) ===
  // The worker's foldWeldClose:stageA/stageB/error messages are slim payloads
  // (not full playground states) — route them to the fold-weld handler instead
  // of applyState. No-op until the handler is defined (defensive ordering).
  if (typeof handleFoldWeldMessage === "function"
      && typeof event.data?.type === "string"
      && event.data.type.startsWith("foldWeldClose")) {
    handleFoldWeldMessage(event.data);
    return;
  }
  applyState(event.data);
};

// Phase2 (NobleEuler): worker recreation for a TRUE build abort. The worker builds a
// model synchronously, so a long build (large tessellations) can't be interrupted by a
// flag — terminate + recreate is the only hard cancel. We re-attach the same message
// handler; the shared worker file (playground_worker.js) is untouched.
const _workerMessageHandler = worker.onmessage;
function recreateWorker() {
  try { worker.terminate(); } catch (_) { /* already gone */ }
  cancelLiveFoldPreview("worker-recreate");
  for (const pending of world.liveFoldRequests.values()) pending.reject(new Error("worker recreated"));
  world.liveFoldRequests.clear();
  world.liveFoldPending = false;
  world.liveFoldLatestRequestId = null;
  rejectRuntimeCommandRequests(
    "runtime_worker_recreated",
    "worker recreated; runtime actuation cleaned up",
  );
  worker = createPlaygroundWorker();
  worker.onmessage = _workerMessageHandler;
}

// ====================================================================
// Phase2 build overlay lifecycle (NobleEuler): a model build runs in the
// worker (large tessellations take seconds). Show progress + elapsed after a
// short delay (so fast loads don't flash), with a hard Cancel that terminates
// and recreates the worker. endLoad() is called when the model state lands.
// ====================================================================
const buildOverlay = document.getElementById("buildOverlay");
const buildPhase = document.getElementById("buildPhase");
const buildElapsed = document.getElementById("buildElapsed");
const buildCancel = document.getElementById("buildCancel");
	    let buildShowTimer = null, buildTickTimer = null, buildStartMs = 0, buildWatchdog = null;
	    const BUILD_WATCHDOG_MS = 15000; // some converted geometries stall the solver — don't hang forever
	    function beginLoad(label) {
	      world.loadingHadPriorModel = Boolean(world.state && world.positions && world.positions.length);
	      world.loading = true;
	      world.loadingLabel = label || "Model";
  // (BraveGuericke) New model: allow one auto-fit on its first frame even if the user
  // has auto-fit OFF, so a freshly loaded model is framed sensibly before locking scale.
  world.hasFitted = false;
  buildStartMs = performance.now();
  if (buildPhase) buildPhase.textContent = label ? `Building ${label}…` : "Building model…";
  // Watchdog: if the model never lands (solver stalls on degenerate geometry), auto-abort
  // and tell the user — a frozen build is a silent failure otherwise.
	      if (buildWatchdog) clearTimeout(buildWatchdog);
	      buildWatchdog = setTimeout(() => {
	        if (!world.loading) return;
	        const lbl = world.loadingLabel;
	        if (world.loadingHadPriorModel) {
	          stallLoadWithoutDestroyingModel(lbl);
	          return;
	        }
	        cancelLoad();
	        if (statusEl) statusEl.textContent = `${lbl} didn't converge — the solver stalled on this geometry. Try another model (or fold it via the CLI).`;
	      }, BUILD_WATCHDOG_MS);
  if (buildShowTimer) clearTimeout(buildShowTimer);
  buildShowTimer = setTimeout(() => {
    if (!world.loading || !buildOverlay) return;
    if (importPrompt) importPrompt.style.display = "none";
    buildOverlay.style.display = "flex";
    if (buildTickTimer) clearInterval(buildTickTimer);
    buildTickTimer = setInterval(() => {
      if (buildElapsed) buildElapsed.textContent = `${((performance.now() - buildStartMs) / 1000).toFixed(1)} s`;
    }, 100);
  }, 250);
}
	    function endLoad() {
	      world.loading = false;
	      world.loadingHadPriorModel = false;
	      if (buildShowTimer) { clearTimeout(buildShowTimer); buildShowTimer = null; }
	      if (buildTickTimer) { clearInterval(buildTickTimer); buildTickTimer = null; }
	      if (buildWatchdog) { clearTimeout(buildWatchdog); buildWatchdog = null; }
	      if (buildOverlay) buildOverlay.style.display = "none";
	    }
	    function stallLoadWithoutDestroyingModel(label) {
	      if (buildShowTimer) { clearTimeout(buildShowTimer); buildShowTimer = null; }
	      if (buildTickTimer) { clearInterval(buildTickTimer); buildTickTimer = null; }
	      if (buildWatchdog) { clearTimeout(buildWatchdog); buildWatchdog = null; }
	      world.loading = false;
	      world.loadingHadPriorModel = false;
	      world.loadingStalled = true;
	      if (buildOverlay) buildOverlay.style.display = "none";
	      if (importPrompt) importPrompt.style.display = "none";
	      if (statusEl) statusEl.textContent = `${label || "Model"} is still solving — keeping the current model visible.`;
	      if (dragHint) dragHint.textContent = "build still solving; current model preserved";
	    }
	    function cancelLoad() {
	      if (!world.loading) return;
	      if (world.loadingHadPriorModel) {
	        stallLoadWithoutDestroyingModel(world.loadingLabel);
	        return;
	      }
	      recreateWorker(); // hard abort — the in-flight synchronous build can't be flagged off
  endLoad();
  world.pending = false;
  world.state = null;
  world.foldWeldActive = false;
  if (typeof deselectAll === "function") deselectAll();
  if (modelBadge) modelBadge.textContent = "no model";
  if (heftBadge) heftBadge.hidden = true;
  if (importPrompt) importPrompt.style.display = "flex";
  if (statusEl) statusEl.textContent = "Build cancelled — import a model to begin.";
}
if (buildCancel) buildCancel.addEventListener("click", cancelLoad);

// ====================================================================
// Phase2 model library / gallery (NobleEuler): searchable category browser
// over os_model_manifest.json. Ready models active; unsupported disabled with
// their reason; each card badges source / vertex count / heavy. The lazy
// conversion endpoint is pending (SwiftTesla) — ready cards surface the exact
// CLI to convert, and the one pre-converted demo loads end-to-end.
// ====================================================================
const galleryOverlay = document.getElementById("galleryOverlay");
const gallerySearch = document.getElementById("gallerySearch");
const galleryCats = document.getElementById("galleryCats");
const galleryGrid = document.getElementById("galleryGrid");
const galleryFoot = document.getElementById("galleryFoot");
const openGalleryBtn = document.getElementById("openGallery");
const galleryClose = document.getElementById("galleryClose");
const GALLERY_MANIFEST_URL = "./data/os_model_manifest.json";
const GALLERY_DEMO_FILE = "./data/converted/miura-ori.json";
let galleryManifest = null;
let galleryLibraryModels = [];
let galleryCat = "All";

function prettyModelName(name) {
  const spaced = String(name || "")
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase() : name;
}

async function ensureManifest() {
  if (galleryManifest) return galleryManifest;
  const res = await fetch(GALLERY_MANIFEST_URL, { cache: "no-store" });
  if (!res.ok) throw new Error(`manifest ${res.status}`);
  galleryManifest = await res.json();
  // Optional local overlay: ./data/local_models.json holds private/local-only
  // models (excluded from OSS sync — see scripts/oss_sync_manifest.json) and
  // survives build_os_manifest.py regeneration. Absent file is fine (404).
  try {
    const lr = await fetch("./data/local_models.json", { cache: "no-store" });
    if (lr.ok) {
      const local = await lr.json();
      const extra = Array.isArray(local.models)
        ? local.models.map((model) => ({ ...model, library_origin: "local" }))
        : [];
      if (extra.length) {
        galleryManifest = { ...galleryManifest, models: [...extra, ...(galleryManifest.models || [])] };
      }
    }
  } catch (_) { /* no local overlay */ }
  return galleryManifest;
}

async function libraryModelsSnapshot() {
  const manifest = await ensureManifest();
  const presetModels = presetLibraryModels(Array.from(modelPreset.options).map((option) => ({
    path: option.value,
    label: option.textContent.trim(),
  })));
  const models = buildModelLibrary({
    manifestModels: manifest.models || [],
    presetModels,
    extraModels: [{
      name: "miura_svg_demo",
      source: "playground",
      status: "ready",
      vert_count: null,
      heavy: false,
      category: "Demo",
      load_path: GALLERY_DEMO_FILE,
      origin: "gallery-demo",
    }],
  });
  return models.map((model) => ({ ...model, origins: [...model.origins] }));
}

function galleryManifestLoadPath(model) {
  if (model.load_path) return String(model.load_path);
  const baked = model.baked_file || (model.prebaked ? `${model.name}.json` : null);
  return baked ? `./data/converted/${baked}` : null;
}

function galleryLibraryEntry(model) {
  const loadPath = galleryManifestLoadPath(model);
  return galleryLibraryModels.find((entry) => entry.load_path === loadPath)
    || galleryLibraryModels.find((entry) => entry.display_name === model.name && entry.source === model.source)
    || null;
}

async function loadLibraryModelByName(name, options = { materials: "prompt" }) {
  const entry = findLibraryModel(await libraryModelsSnapshot(), name);
  closeGallery();
  if (entry.parametric) {
    await loadPreset("sheet", options);
  } else {
    const response = await fetch(entry.load_path, { cache: "no-store" });
    if (!response.ok) throw new Error(`Failed to load library model ${entry.name} (${response.status})`);
    const payload = await response.json();
    payload.default_progress = 0;
    if (BROWSER_STORE_MODE) await loadPlaygroundPayloadThroughStore(payload, prettyModelName(entry.name), options);
    else loadPlaygroundPayload(payload, prettyModelName(entry.name), options);
  }
  return {
    loaded: true,
    name: entry.name,
    source: entry.source,
    special: entry.special,
    reason: entry.reason,
    load_path: entry.load_path,
  };
}

function renderGalleryCats() {
  const cats = ["All", ...Array.from(new Set((galleryManifest.models || []).map((m) => m.category))).sort()];
  galleryCats.innerHTML = "";
  for (const c of cats) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "gallery-cat"; b.textContent = c;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(c === galleryCat));
    b.addEventListener("click", () => { galleryCat = c; renderGalleryCats(); renderGalleryGrid(); });
    galleryCats.appendChild(b);
  }
}

function renderGalleryGrid() {
  const q = (gallerySearch.value || "").trim().toLowerCase();
  const models = (galleryManifest.models || []).filter((m) => {
    if (galleryCat !== "All" && m.category !== galleryCat) return false;
    if (q && !`${m.name} ${m.category} ${m.source}`.toLowerCase().includes(q)) return false;
    return true;
  });
  galleryGrid.innerHTML = "";
  if (!models.length) {
    const e = document.createElement("div"); e.className = "gallery-empty"; e.textContent = "No models match.";
    galleryGrid.appendChild(e); return;
  }
  for (const m of models) {
    const ready = m.status === "ready";
    const libraryEntry = galleryLibraryEntry(m);
    const loadable = libraryEntry?.loadable === true;
    const card = document.createElement("button");
    card.type = "button";
    card.className = "gallery-card" + (loadable ? "" : " is-unsupported");
    card.disabled = !loadable;
    card.dataset.modelName = libraryEntry?.name || m.name;
    card.dataset.libraryLoadPath = libraryEntry?.load_path || "";
    card.dataset.libraryLoadable = String(loadable);
    card.title = loadable
      ? `${m.vert_count} vertices · ${m.source}${m.heavy ? " · heavy (slow to fold)" : ""}`
      : (ready ? "CLI conversion required before this model can be loaded" : (m.reason || "not yet importable"));
    const name = document.createElement("div"); name.className = "gallery-card-name"; name.textContent = prettyModelName(m.name);
    const meta = document.createElement("div"); meta.className = "gallery-card-meta";
    meta.innerHTML =
      `<span class="gallery-tag src-${String(m.source || "").toLowerCase()}">${m.source}</span>` +
      `<span class="gallery-tag">${m.vert_count} v</span>` +
      (m.heavy ? `<span class="gallery-tag heavy">heavy</span>` : "") +
      (loadable ? "" : `<span class="gallery-tag unsupported">${ready ? "CLI only" : "unsupported"}</span>`);
    card.appendChild(name); card.appendChild(meta);
    if (loadable) card.addEventListener("click", () => loadGalleryModel(m));
    galleryGrid.appendChild(card);
  }
}

function renderGalleryFoot() {
  const s = galleryManifest.summary || {};
  galleryFoot.innerHTML = "";
  const stat = document.createElement("span");
  stat.textContent = `${s.ready ?? "—"} ready · ${s.unsupported ?? "—"} unsupported · ${s.total ?? "—"} total`;
  const demo = document.createElement("button");
  demo.type = "button"; demo.textContent = "Load Miura demo (SVG path)";
  demo.title = "The one pre-converted model — loads end-to-end now. Converter endpoint pending for the rest.";
  demo.addEventListener("click", async () => {
    try {
      await loadLibraryModelByName("miura_svg_demo");
    } catch (e) { statusEl.textContent = `Demo load failed: ${e.message}`; }
  });
  galleryFoot.appendChild(stat); galleryFoot.appendChild(demo);
}

async function loadGalleryModel(m) {
  closeGallery();
  const cliHint = () => {
    const cli = m.source === "FOLD" ? "fold_to_playground.py" : "svg_to_playground.py";
    statusEl.textContent = `${prettyModelName(m.name)}${m.heavy ? " (heavy — not pre-baked)" : ""}: run  python3 scripts/${cli} ${m.file} out.json  then Import the JSON.`;
  };
  // Ready & non-heavy models are pre-baked by scripts/build_os_manifest.py into
  // ./data/converted/<baked_file> — fetch and load directly (same path as the demo).
  // Heavy/unbaked fall back to the CLI hint (repo/Syncthing bloat guard).
  try {
    const entry = galleryLibraryEntry(m);
    if (!entry) throw new Error(`no API registry entry for ${m.name}`);
    await loadLibraryModelByName(entry.name);
  } catch (e) {
    statusEl.textContent = `${prettyModelName(m.name)}: library load failed (${e.message}). `;
    cliHint();
  }
}

async function openGallery() {
  try { await ensureManifest(); }
  catch (e) { if (statusEl) statusEl.textContent = `Could not load model manifest: ${e.message}`; return; }
  galleryLibraryModels = await libraryModelsSnapshot();
  renderGalleryCats(); renderGalleryGrid(); renderGalleryFoot();
  galleryOverlay.style.display = "flex";
  if (gallerySearch) gallerySearch.focus();
}
function closeGallery() { if (galleryOverlay) galleryOverlay.style.display = "none"; }

if (openGalleryBtn) openGalleryBtn.addEventListener("click", openGallery);
if (galleryClose) galleryClose.addEventListener("click", closeGallery);
if (gallerySearch) gallerySearch.addEventListener("input", renderGalleryGrid);
if (galleryOverlay) galleryOverlay.addEventListener("click", (e) => { if (e.target === galleryOverlay) closeGallery(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && galleryOverlay && galleryOverlay.style.display === "flex") closeGallery(); });

function applyParams(partial = {}) {
  const specifiesCompleteFoldTarget = ["foldProgress", "foldPercent", "restDepth"]
    .some((key) => partial[key] != null);
  if (partial.rows != null) inputs.rows.value = partial.rows;
  if (partial.cols != null) inputs.cols.value = partial.cols;
  if (partial.angleDeg != null) inputs.angle.value = partial.angleDeg;
  if (partial.fanAngle != null) inputs.angle.value = partial.fanAngle;
  if (partial.foldPercent != null) inputs.fold.value = partial.foldPercent;
  if (partial.foldProgress != null) inputs.fold.value = partial.foldProgress;
  if (partial.restDepth != null) inputs.fold.value = partial.restDepth;
  if (partial.axialStiffness != null) inputs.ka.value = partial.axialStiffness;
  if (partial.creaseStiffness != null) inputs.kc.value = partial.creaseStiffness;
  if (partial.facetStiffness != null) inputs.kb.value = partial.facetStiffness;
  if (partial.discretization != null) inputs.disc.value = partial.discretization;
  if (partial.iterationsPerStep != null) inputs.iter.value = partial.iterationsPerStep;
  if (["axialStiffness", "creaseStiffness", "facetStiffness"].some((key) => partial[key] != null)) {
    markUserStiffnessSource();
  }
  syncFoldDepthFromSlider();
  const geometryKeys = ["rows", "cols", "angleDeg", "fanAngle", "discretization"];
  const mechanicsKeys = ["axialStiffness", "creaseStiffness", "facetStiffness", "iterationsPerStep"];
  const source = geometryKeys.some((key) => partial[key] != null)
    ? "sheet"
    : mechanicsKeys.some((key) => partial[key] != null)
      ? (world.modelSource === "json" ? "mechanics" : "sheet")
      : "progress";
  const osGate = osLiveGateDecision(source, "applyParams");
  osLiveLog("gate", osGate);
  if (osGate.decision) {
    // applyParams is a complete API gesture, not a pointer-drag preview. The UI
    // slider releases on pointerup; without the same lifecycle edge here an
    // OS-eligible document pumps preview frames forever and never reports settled.
    if (specifiesCompleteFoldTarget) world.osLiveFoldFreshCommitPending = true;
    if (updateLiveFoldTarget("applyParams")) {
      releaseLiveFoldPreview();
    } else if (specifiesCompleteFoldTarget) {
      world.osLiveFoldFreshCommitPending = false;
    }
    return readParams();
  }
  rebuild(true, "auto", source);
  return readParams();
}

// === W2-3 drive edge UI (RainyTuring) BEGIN ===
// Consumes ONLY the per-edge drive seam (SEAM_W2_drive_api_contract): pick an
// e_* crease, give it a target dihedral, relax, and surface
// realised/residual/branchId/converged with converged:false flagged loud.
//
// Backend (world.driveBackend):
//   "api"  — W2-2/PinkTuring's worker "drive" operation; the worker echoes an
//            authoritative state.driveResult that we read verbatim.
//   "mock" — DEFAULT until W2-2 lands. Uses the EXISTING real-relaxation worker
//            op "setTargetAngle" (real coordinates, no schematic — satisfies the
//            vision gate) and synthesises the drive-result fields from the
//            resulting live hinge diagnostics. The render is always real coords.
// Auto-promotes to "api" the first time a response carries state.driveResult.
const driveEdgeSelect = document.getElementById("driveEdgeSelect");
const driveEdgeCurrent = document.getElementById("driveEdgeCurrent");
const driveEdgeSearch = document.getElementById("driveEdgeSearch");
const driveEdgeSearchPick = document.getElementById("driveEdgeSearchPick");
const driveEdgeHistory = document.getElementById("driveEdgeHistory");
const driveTargetSlider = document.getElementById("driveTargetSlider");
const driveTargetInput = document.getElementById("driveTargetInput");
const driveTargetLabel = document.getElementById("driveTargetLabel");
const driveButton = document.getElementById("driveButton");
const driveReadout = document.getElementById("driveReadout");
const driveRequested = document.getElementById("driveRequested");
const driveRealised = document.getElementById("driveRealised");
const driveResidual = document.getElementById("driveResidual");
const driveBranch = document.getElementById("driveBranch");
const driveConverged = document.getElementById("driveConverged");
const driveStatus = document.getElementById("driveStatus");
const DRIVE_RESIDUAL_TOL_DEG = 2.0; // mock convergence/stall threshold on |residual|
const DRIVE_SIGN_EPS_DEG = 5.0;     // mock branch sign-set deadband around flat
let driveTargetSyncState = { edgeId: "", authoredTarget: null };

if (!world.driveBackend) world.driveBackend = "mock";

function driveCanonicalKey(pair) {
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const a = Number(pair[0]);
  const b = Number(pair[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return a < b ? `${a},${b}` : `${b},${a}`;
}

function fmtDeg(value) {
  return Number.isFinite(value) ? `${value.toFixed(1)}°` : "—";
}

// msg 4361/4363 (CoralOstwald, weld-collapse investigation): live per-crease (θ−rest)
// residual observation. Confirmed field names/shape (msg 4363, JauntyBell): the WELDED
// PAYLOAD itself (weldedPayloadFromClosedModel's output, which becomes
// state.playgroundModel once loaded) carries top-level `hingeResiduals` (array of
// {edge_key, thetaDeg, restDeg, residualDeg}, edge_key = modelEdgeKey's normalized
// "a,b" string) and `totalEnergy` — measured at the weld's own actual relaxed state, the
// SAME numbers the stage-B force-neutrality acceptance check (AshLovelace) relies on.
// That's a snapshot baked in at weld-close time, not a per-relax-step live field, so it's
// the priority source (byte-identical, single source of truth) whenever present; for
// ongoing live observation during fold/relax on any model (welded or not, before or
// between welds), fall back to reshaping state.hinges — thetaDeg/restDeg are already
// there per-hinge on every step, so this is a reshape/rewrap, not an independent
// recompute (wrappedDegDiff is the same wrap function stateWithLiveHingeDiagnostics
// already uses for the OS-live path; driveCanonicalKey produces the identical "a,b"
// normalized form as the worker's own modelEdgeKey).
function getHingeResiduals() {
  const state = world.state;
  if (!state) return null;
  const shipped = state.playgroundModel;
  let rows;
  let energy;
  if (Array.isArray(shipped?.hingeResiduals)) {
    rows = shipped.hingeResiduals.map((row) => ({ ...row }));
    energy = Number(shipped.totalEnergy);
  } else {
    rows = (state.hinges || [])
      .filter((hinge) => hinge.kind !== "facet_bend")
      .map((hinge) => {
        const thetaDeg = Number(hinge.thetaDeg);
        const restDeg = Number(hinge.restDeg);
        return {
          edge_key: driveCanonicalKey(hinge.edge),
          thetaDeg,
          restDeg,
          residualDeg: wrappedDegDiff(thetaDeg, restDeg),
        };
      });
    energy = Number(state.energy);
  }
  const magnitudes = rows.map((row) => Math.abs(Number(row.residualDeg))).filter(Number.isFinite);
  const maxResidualDeg = magnitudes.length ? Math.max(...magnitudes) : 0;
  const meanResidualDeg = magnitudes.length ? magnitudes.reduce((sum, value) => sum + value, 0) / magnitudes.length : 0;
  return { rows, maxResidualDeg, meanResidualDeg, energy: Number.isFinite(energy) ? energy : 0 };
}

// PLAN_self_intersection_contact P3: pair indices are into state.triangles, the SAME
// array attachPatternFaces() uses for canonical-face:<index> — no re-lookup needed.
function highlightSelfIntersectingFaces() {
  const pairs = world.selfIntersections?.pairs;
  if (!pairs || !pairs.length) return;
  const faceIndices = new Set();
  for (const [i, j] of pairs) { faceIndices.add(i); faceIndices.add(j); }
  const ids = Array.from(faceIndices).map((index) => canonicalFaceId(index));
  world.selfIntersectHighlightIds = ids.slice();
  setHighlights(ids, { color: "#dc2626", label: `self-intersecting ×${pairs.length}` });
}

// Bug fix (Shuto実使用, 2026-07-09): resolving the intersection (count -> 0) or
// loading a new model previously hid the badge but left the red face highlight + its
// on-model label chip behind. Only removes the ids THIS feature added (tracked in
// world.selfIntersectHighlightIds) — an unrelated highlight() call the user/AI made
// separately is left untouched.
function clearSelfIntersectionHighlight() {
  const ids = world.selfIntersectHighlightIds;
  if (!ids || !ids.length) return;
  for (const id of ids) world.highlights.delete(id);
  world.highlightGroups = world.highlightGroups.filter((group) => group.ids !== ids && !ids.every((id) => group.ids.includes(id)));
  world.selfIntersectHighlightIds = [];
  applyElementStyles();
}

function updateSelfIntersectionBadge() {
  if (!selfIntersectBadge) return;
  const info = world.selfIntersections;
  const count = info?.pairs?.length ?? 0;
  const wasVisible = !selfIntersectBadge.hidden;
  selfIntersectBadge.hidden = count === 0;
  if (count === 0) {
    selfIntersectBadge.textContent = "";
    selfIntersectBadge.classList.remove("pulse");
    if (wasVisible) clearSelfIntersectionHighlight();
    return;
  }
  // toLocaleString: a dense imported mesh (e.g. huffmanExtrudedBoxes fully folded)
  // can genuinely have thousands of intersecting pairs — "×9259" reads fine but
  // "×9259123" wouldn't; thousands separators keep the badge legible either way.
  selfIntersectBadge.textContent = `⚠ self-intersecting ×${count.toLocaleString()}`;
  if (!wasVisible) {
    // One-shot attention pulse on the clean->intersecting transition only (removing
    // then re-adding the class restarts the CSS animation even if it's already
    // present from a rapid re-trigger).
    selfIntersectBadge.classList.remove("pulse");
    void selfIntersectBadge.offsetWidth; // force reflow so the re-add is observed
    selfIntersectBadge.classList.add("pulse");
  }
}

if (selfIntersectBadge) {
  selfIntersectBadge.addEventListener("click", () => highlightSelfIntersectingFaces());
}

function updateHingeResidualBadge() {
  if (!hingeResidualBadge) return;
  const summary = getHingeResiduals();
  if (!summary || !summary.rows.length) {
    hingeResidualBadge.textContent = "θ−rest n/a";
    hingeResidualBadge.classList.remove("warn", "bad");
    return;
  }
  hingeResidualBadge.textContent = `θ−rest ${summary.maxResidualDeg.toFixed(1)}°`;
  // Loud past ~2x a designed fold's typical settle residual; a genuine seam-overfold
  // spike (the bug this chip exists to catch) reads in the tens of degrees.
  hingeResidualBadge.classList.toggle("bad", summary.maxResidualDeg > 20);
  hingeResidualBadge.classList.toggle("warn", summary.maxResidualDeg > 5 && summary.maxResidualDeg <= 20);
}

// wrap to (-180,180] — identical to headless_session.mjs wrapDeg, so the
// browser-assembled residual matches HeadlessSession.editEdge("drive") exactly.
function driveWrapDeg(value) {
  const angle = Number(value);
  if (!Number.isFinite(angle)) return NaN;
  return Math.atan2(Math.sin(angle * Math.PI / 180), Math.cos(angle * Math.PI / 180)) * 180 / Math.PI;
}

function setDriveStatus(text, kind = "info") {
  if (!driveStatus) return;
  driveStatus.textContent = text || "";
  driveStatus.classList.toggle("error", kind === "error");
  driveStatus.classList.toggle("busy", kind === "busy");
}

function setDriveTarget(value, source = "api") {
  let n = Number(value);
  if (!Number.isFinite(n)) n = 0;
  n = Math.max(-180, Math.min(180, n));
  if (source !== "slider") driveTargetSlider.value = String(n);
  if (source !== "input") driveTargetInput.value = String(n);
  driveTargetLabel.textContent = `Target ∠ ${n.toFixed(0)}°`;
  return n;
}

// Editable creases in the live model — source ids and canonical selection ids
// stay paired here (role crease + a real simulation hinge). Mirrors
// editableSelectedEdge()'s gate, list form.
function listDriveEdges() {
  const edges = world.pattern?.edges || [];
  return edges.filter((edge) => {
    const role = edge.role || edgeRole(edge.assignment || "U");
    return isSeamCreaseEditable(role, edge.id, edge.selectionId || edge.id, edge.is_simulation_hinge);
  });
}

function driveEdgeSelectionId(edge) {
  return String(edge?.selectionId || canonicalEdgeId(edge?.canonical) || edge?.id || "");
}

function driveEdgeOptionLabel(edge) {
  const target = Number(edge.target_fold_angle_deg ?? edge.targetFoldAngleDeg);
  return `${edge.assignment || "U"} ${displayId(driveEdgeSelectionId(edge))}${Number.isFinite(target) ? ` ${target.toFixed(0)}deg` : ""}`;
}

// R (Shuto実機フィードバック): same canonicalGazeLabel() the 3D chip uses (short
// display id · M/V · live signed angle · consistency badge), plus the design
// target angle. Reads world.state.hinges fresh each call — see driveEdgeGazeInfo.
function driveEdgeInfoLabel(edgeId) {
  const edge = selectionEdge(edgeId);
  if (!edge) return "click a crease in CP or 3D";
  const gaze = canonicalGazeLabel(driveEdgeGazeInfo(edgeId));
  const target = Number(edge.target_fold_angle_deg ?? edge.targetFoldAngleDeg);
  const targetText = Number.isFinite(target) ? ` · target ${target.toFixed(0)}°` : "";
  return `${gaze}${targetText}`;
}

function rememberDriveEdge(edgeId) {
  const cleanId = String(edgeId || "");
  if (!cleanId) return;
  const history = [cleanId, ...(world.driveEdgeHistory || []).filter((id) => id !== cleanId)].slice(0, 5);
  world.driveEdgeHistory = history;
  renderDriveEdgeHistory();
}

function renderDriveEdgeHistory() {
  if (!driveEdgeHistory) return;
  driveEdgeHistory.innerHTML = "";
  for (const id of world.driveEdgeHistory || []) {
    if (!isDriveEdgeId(id)) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "drive-edge-item";
    button.dataset.edgeId = id;
    button.textContent = displayId(id);
    button.title = driveEdgeInfoLabel(id);
    button.addEventListener("pointerenter", () => setHover(id));
    button.addEventListener("pointerleave", () => {
      if (world.hoverId === id) setHover(null);
    });
    button.addEventListener("focus", () => setHover(id));
    button.addEventListener("blur", () => {
      if (world.hoverId === id) setHover(null);
    });
    button.addEventListener("click", () => selectDriveEdgeFromUi(id, "drive-history"));
    driveEdgeHistory.appendChild(button);
  }
}

function syncDriveEdgeListState() {
  const active = activeDriveEdgeId();
  if (driveEdgeCurrent) {
    driveEdgeCurrent.textContent = active ? driveEdgeInfoLabel(active) : "click a crease in CP or 3D";
    driveEdgeCurrent.title = active ? `${driveEdgeInfoLabel(active)}; highlighted in CP and 3D` : "Click a crease in the CP panel or 3D view";
  }
  for (const button of document.querySelectorAll("#driveEdgeHistory [data-edge-id]")) {
    const id = String(button.dataset.edgeId || "");
    const isActive = id === active;
    const isHovered = id === world.hoverId;
    button.classList.toggle("is-active", isActive);
    button.classList.toggle("is-hovered", isHovered);
    button.setAttribute("aria-selected", String(isActive));
  }
}

function selectDriveEdgeFromUi(id, source = "drive-list") {
  const cleanId = String(id || "");
  if (!cleanId || !isDriveEdgeId(cleanId)) return false;
  selectElement(cleanId, source);
  const edge = selectionEdge(cleanId);
  const target = Number(edge?.target_fold_angle_deg ?? edge?.targetFoldAngleDeg);
  if (Number.isFinite(target)) setDriveTarget(target);
  syncDriveEdgeListState();
  return true;
}

function driveHingeForCanonical(state, canonical) {
  const key = driveCanonicalKey(canonical);
  if (!key) return null;
  for (const hinge of state?.hinges || []) {
    if (driveCanonicalKey(hinge.edge) === key) return hinge;
  }
  return null;
}

// Branch sign-set over simulation-hinge dihedral signs (5° flat deadband).
// Byte-for-byte identical to headless_session.mjs branchIdFromHinges, so this is
// the SAME branchId W2-2's drive returns — not a placeholder. (A future shared
// determinator from StormyMendel can replace both call sites in lockstep.)
function driveMockBranch(state) {
  const signs = (state?.hinges || [])
    .filter((hinge) => Array.isArray(hinge.edge) && hinge.kind !== "facet_bend")
    .map((hinge) => {
      const theta = Number(hinge.thetaDeg) || 0;
      return Math.abs(theta) < DRIVE_SIGN_EPS_DEG ? "0" : (theta > 0 ? "+" : "-");
    });
  return signs.length ? signs.join("") : null;
}

function syncDrivePanel() {
  if (!driveEdgeSelect) return;
  const edges = listDriveEdges();
  // Keep the compatibility <select> tiny: the panel is selection-driven, so large
  // tessellations must not create one DOM option per crease.
  const sig = edges.map((edge) => driveEdgeSelectionId(edge)).join("|");
  if (sig !== world.driveEdgeSig) {
    world.driveEdgeSig = sig;
    const validIds = new Set(edges.map((edge) => driveEdgeSelectionId(edge)));
    world.driveEdgeHistory = (world.driveEdgeHistory || []).filter((id) => validIds.has(id)).slice(0, 5);
    renderDriveEdgeHistory();
  }
  // Reflect a canvas / edge-menu selection into the picker, without overriding an
  // explicit picker interaction or in-flight target editing.
  const selEdge = editableSelectedEdge();
  const selectedPatternEdge = selEdge?.id ? selectionEdge(selEdge.id) : null;
  const validActive = selectedPatternEdge && edges.includes(selectedPatternEdge) ? selectedPatternEdge : null;
  const currentId = driveEdgeSelectionId(validActive);
  driveEdgeSelect.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = edges.length ? "— current crease —" : "— load a doc with creases —";
  driveEdgeSelect.appendChild(placeholder);
  if (currentId) {
    const option = document.createElement("option");
    option.value = currentId;
    option.textContent = driveEdgeOptionLabel(validActive);
    driveEdgeSelect.appendChild(option);
  }
  driveEdgeSelect.value = currentId;
  const authoredTargetValue = Number(validActive?.target_fold_angle_deg ?? validActive?.targetFoldAngleDeg);
  const authoredTarget = Number.isFinite(authoredTargetValue) ? authoredTargetValue : null;
  const selectionChanged = currentId !== driveTargetSyncState.edgeId;
  const authoredTargetChanged = currentId !== "" && authoredTarget !== driveTargetSyncState.authoredTarget;
  if (!currentId) {
    driveTargetSyncState = { edgeId: "", authoredTarget: null };
  } else if ((selectionChanged || authoredTargetChanged) && document.activeElement !== driveEdgeSelect) {
    const focusInControls = document.activeElement === driveTargetInput || document.activeElement === driveTargetSlider;
    if (!focusInControls && !world.pendingDrive) {
      // Synchronize once when the crease or its authored design target changes.
      // Repeated physics commits must preserve a staged user target after blur.
      driveTargetSyncState = { edgeId: currentId, authoredTarget };
    }
    if (authoredTarget !== null && !focusInControls && !world.pendingDrive) {
      setDriveTarget(authoredTarget);
    }
  }
  syncDriveEdgeListState();
  if (!world.pending && !world.pendingDrive) driveButton.disabled = !driveEdgeSelect.value;
}

function driveEdge(edgeId, targetDeg) {
  const idStr = String(edgeId || "");
  const edge = idStr ? selectionEdge(idStr) : null;
  if (!edge) { setDriveStatus("pick a crease first (no edge selected)", "error"); return false; }
  const selectedId = driveEdgeSelectionId(edge) || idStr;
  const role = edge.role || edgeRole(edge.assignment || "U");
  if (!isSeamCreaseEditable(role, edge.id, edge.selectionId || edge.id, edge.is_simulation_hinge)) {
    setDriveStatus(`${idStr} is not an editable crease`, "error");
    return false;
  }
  const target = Number(targetDeg);
  if (!Number.isFinite(target)) { setDriveStatus("target angle is not a number", "error"); return false; }
  // The playground relaxes continuously, so a step may be in flight on click.
  // Queue the drive and fire it the moment that step returns (applyState),
  // instead of silently dropping the click.
  if (world.pending) {
    world.queuedDrive = { edgeId: selectedId, targetDeg: target };
    setDriveStatus(`queued ${displayId(selectedId)} → ${target.toFixed(0)}° (relaxing…)`, "busy");
    return true;
  }
  // Highlight the driven edge so the relaxation is visibly tied to the pick.
  world.selectedIds = new Set([selectedId]);
  world.selectedId = selectedId;
  world.pending = true;
  world.pendingDrive = {
    edgeId: selectedId,
    canonical: Array.isArray(edge.canonical) ? edge.canonical.slice() : null,
    requestedDeg: target,
  };
  applyElementStyles();
  syncEdgeMenu();
  rememberDriveEdge(selectedId);
  driveButton.disabled = true;
  // W2-2 (PinkTuring) implements "drive" as a Node-side wrapper over the worker's
  // setTargetAngle op (general relax) + browser/Node assembly of driveResult. The
  // worker has no "drive" op, so we send setTargetAngle here too and assemble the
  // SAME driveResult browser-side (parity with HeadlessSession.editEdge("drive")).
  // If a future worker emits state.driveResult, renderDriveResult prefers it.
  worker.postMessage(messageWithCurrentSolverSeed({
    type: "editEdge",
    operation: "setTargetAngle",
    edge: { id: edge.id, canonical: edge.canonical },
    targetFoldAngleDeg: target,
    iterations: Number(inputs.iter.value),
    // JadeFranklin msg 4285: role==="boundary" edges have no hinge yet — the worker
    // requires this flag (or existing weld_records seam membership) to accept
    // setTargetAngle on one. isSeamCreaseEditable() above already vetted `role`.
    ...(role === "boundary" ? { allowBoundarySeamEdit: true } : {}),
  }));
  setDriveStatus(`driving ${displayId(selectedId)} → ${target.toFixed(0)}° …`, "busy");
  return true;
}

function renderDriveResult(state, request) {
  if (state.driveResult && world.driveBackend !== "api") world.driveBackend = "api";
  const result = state.driveResult || null;
  let realised;
  let residual;
  let branch;
  let converged;
  let source;
  if (result) {
    realised = Number(result.realisedDeg);
    residual = Number(result.residualDeg);
    branch = result.branchId ?? null;
    converged = typeof result.converged === "boolean" ? result.converged : null;
    source = "api";
  } else {
    // Browser-side assembly — the SAME formula as headless_session.mjs
    // _driveResult, so this UI and the Node session agree on every field for the
    // shared setTargetAngle relax. converged = the SOLVER settled (worker
    // state.success), NOT residual ≈ 0: a coupled vertex is ~1-DOF, so a per-edge
    // target is usually unreachable and realised differs from requested by a real
    // compliance residual even when the relax fully converged. Reserve "STALL"
    // for a genuine non-converging solve (success:false / the 132° case).
    const hinge = driveHingeForCanonical(state, request.canonical);
    realised = hinge ? Number(hinge.thetaDeg) : NaN;
    residual = (Number.isFinite(realised) && Number.isFinite(request.requestedDeg))
      ? driveWrapDeg(realised - request.requestedDeg) : NaN;
    converged = state.success !== false;
    branch = driveMockBranch(state); // == headless_session branchIdFromHinges (sign-set, 5° flat)
    source = "client";
  }
  const offTarget = Number.isFinite(residual) && Math.abs(residual) > DRIVE_RESIDUAL_TOL_DEG;
  driveReadout.hidden = false;
  driveRequested.textContent = fmtDeg(request.requestedDeg);
  driveRealised.textContent = fmtDeg(realised);
  driveResidual.textContent = fmtDeg(residual);
  driveBranch.textContent = branch == null ? "—" : String(branch);
  driveConverged.textContent = converged == null ? "—" : (converged ? "yes" : "STALL");
  driveConverged.classList.toggle("stall", converged === false);
  driveConverged.classList.toggle("ok", converged === true);
  // residual: red only on a true stall; amber "off-target" when settled but the
  // 1-DOF vertex couldn't reach the per-edge target (compliance, informational).
  driveResidual.classList.toggle("stall", converged === false && offTarget);
  driveResidual.classList.toggle("offtarget", converged !== false && offTarget);
  world.lastDriveResult = {
    edgeId: request.edgeId,
    requestedDeg: request.requestedDeg,
    realisedDeg: Number.isFinite(realised) ? realised : null,
    residualDeg: Number.isFinite(residual) ? residual : null,
    branchId: branch ?? null,
    converged,
    offTarget,
    source,
  };
  if (converged === false) {
    setDriveStatus(`⚠ ${request.edgeId} did NOT converge (stall — solver success:false)`, "error");
  } else if (offTarget) {
    setDriveStatus(`${request.edgeId} relaxed (converged) · realised ${fmtDeg(realised)} · off-target ${fmtDeg(residual)} (1-DOF compliance) · ${source}`, "info");
  } else {
    setDriveStatus(`${request.edgeId} relaxed · realised ${fmtDeg(realised)} · ${source}`, "info");
  }
  driveButton.disabled = !driveEdgeSelect.value;
}

driveEdgeSelect.addEventListener("change", () => {
  const id = driveEdgeSelect.value;
  driveButton.disabled = !id;
  if (!id) return;
  selectDriveEdgeFromUi(id, "drive-select");
});
function driveSearchValue() {
  return String(driveEdgeSearch?.value || "").trim();
}
function updateDriveSearchHover() {
  const id = driveSearchValue();
  setHover(id && isDriveEdgeId(id) ? id : null);
}
driveEdgeSearch?.addEventListener("input", updateDriveSearchHover);
driveEdgeSearch?.addEventListener("focus", updateDriveSearchHover);
driveEdgeSearch?.addEventListener("blur", () => {
  const id = driveSearchValue();
  if (world.hoverId === id) setHover(null);
});
driveEdgeSearch?.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  selectDriveEdgeFromUi(driveSearchValue(), "drive-search");
});
driveEdgeSearchPick?.addEventListener("click", () => {
  selectDriveEdgeFromUi(driveSearchValue(), "drive-search");
});
driveTargetSlider.addEventListener("input", () => setDriveTarget(driveTargetSlider.value, "slider"));
driveTargetInput.addEventListener("input", () => setDriveTarget(driveTargetInput.value, "input"));
driveButton.addEventListener("click", () => driveEdge(driveEdgeSelect.value, Number(driveTargetInput.value)));

syncDrivePanel();
// === W2-3 drive edge UI (RainyTuring) END ===

// === W2-3→MVP fold→weld→close UI (RainyTuring) BEGIN ===
// Drives the worker's `foldWeldClose` command (worker-owned, RedRamanujan;
// landed GREEN) for the MVP fixture (3 squares → triangular prism) and renders
// the REAL relaxed coordinates of both stages: stage A = open folded "C"
// (unwelded), stage B = welded-closed prism. No mock/schematic — positions,
// triangles and hinges come straight from the worker's relax. Loud red on:
// stage A/B error, Kabsch parity break (stage B), seam that never closes
// (stage A), or non-convergence. FROZEN contract (parent msg2790):
//   UI→worker: { type:"foldWeldClose", fixture, seamPairs, seedFrac,
//                embedding:"folded", hingeRest:"embedding" }
//   worker→UI: foldWeldClose:stageA { positions, seamMaxGap, energy, maxBarStrain }
//              foldWeldClose:stageB { positions, energy, maxBarStrain, kabschRelVsStatic }
//              foldWeldClose:error  { stage, message }
//   positions = flat 3N plain number array (same shape as getState().positions).
const foldWeldSel = document.getElementById("foldWeldSel");
const foldWeldButton = document.getElementById("foldWeldButton");
const foldWeldDeclarePair = document.getElementById("foldWeldDeclarePair");
const foldWeldClearDeclaration = document.getElementById("foldWeldClearDeclaration");
const foldWeldProposePattern = document.getElementById("foldWeldProposePattern");
const foldWeldAddPair = document.getElementById("foldWeldAddPair");
const foldWeldPairOrder = document.getElementById("foldWeldPairOrder");
const foldWeldPairClicks = document.getElementById("foldWeldPairClicks");
const foldWeldProposePairs = document.getElementById("foldWeldProposePairs");
const foldWeldUndoPair = document.getElementById("foldWeldUndoPair");
const foldWeldClearPairs = document.getElementById("foldWeldClearPairs");
const foldWeldExplicitButton = document.getElementById("foldWeldExplicitButton");
const foldWeldExplicitRow = document.getElementById("foldWeldExplicitRow");
const foldWeldPairList = document.getElementById("foldWeldPairList");
const fwDeclaredPair = document.getElementById("fwDeclaredPair");
const fwLiveGap = document.getElementById("fwLiveGap");
const fwGapLimit = document.getElementById("fwGapLimit");
const fwWeldable = document.getElementById("fwWeldable");
const foldWeldExit = document.getElementById("foldWeldExit");
const foldWeldViewA = document.getElementById("foldWeldViewA");
const foldWeldViewB = document.getElementById("foldWeldViewB");
const foldWeldReadout = document.getElementById("foldWeldReadout");
const foldWeldReadoutB = document.getElementById("foldWeldReadoutB");
const fwSeamGap = document.getElementById("fwSeamGap");
const fwEnergyA = document.getElementById("fwEnergyA");
const fwStrainA = document.getElementById("fwStrainA");
const fwConvergedA = document.getElementById("fwConvergedA");
const fwEnergyB = document.getElementById("fwEnergyB");
const fwStrainB = document.getElementById("fwStrainB");
const fwKabsch = document.getElementById("fwKabsch");
const fwConvergedB = document.getElementById("fwConvergedB");
const foldWeldStatus = document.getElementById("foldWeldStatus");

// Faces mode (area weld — exact node identification over whole original
// material polygons; webdemo/area_weld.mjs owns the pure lowering, this file
// only picks faces/dispatches). UI↔API parity: playgroundAPI.getMaterialFaces /
// selectAreaWeldFaces / getAreaWelds / addAreaWeld / removeAreaWeld below are
// the same entry points this panel calls.
const foldWeldModeEdges = document.getElementById("foldWeldModeEdges");
const foldWeldModeFaces = document.getElementById("foldWeldModeFaces");
const foldWeldEdgesBody = document.getElementById("foldWeldEdgesBody");
const foldWeldFacesBody = document.getElementById("foldWeldFacesBody");
const areaWeldFaceASelect = document.getElementById("areaWeldFaceASelect");
const areaWeldFaceBSelect = document.getElementById("areaWeldFaceBSelect");
const areaWeldMapping = document.getElementById("areaWeldMapping");
const areaWeldAddButton = document.getElementById("areaWeldAddButton");
const areaWeldBondCount = document.getElementById("areaWeldBondCount");
const areaWeldBondList = document.getElementById("areaWeldBondList");

// msg 4297 INTEGRATION.md — soft spring pre-weld gap-closing panel.
const softSpringAttach = document.getElementById("softSpringAttach");
const softSpringDetach = document.getElementById("softSpringDetach");
const softSpringNudge = document.getElementById("softSpringNudge");
const softSpringTension = document.getElementById("softSpringTension");
const softSpringTensionLabel = document.getElementById("softSpringTensionLabel");
const softSpringContraction = document.getElementById("softSpringContraction");
const softSpringContractionLabel = document.getElementById("softSpringContractionLabel");
const softSpringShowLines = document.getElementById("softSpringShowLines");
const softSpringStatus = document.getElementById("softSpringStatus");
const ssPairCount = document.getElementById("ssPairCount");
const ssLength = document.getElementById("ssLength");
const ssRestLength = document.getElementById("ssRestLength");
const ssAttachStatus = document.getElementById("ssAttachStatus");
const ssAttachPreview = document.getElementById("ssAttachPreview");
const ssMaxGap = document.getElementById("ssMaxGap");
const ssMeanGap = document.getElementById("ssMeanGap");
const softSpringPairList = document.getElementById("softSpringPairList");
const softSpringWarnings = document.getElementById("softSpringWarnings");

// green/amber/red thresholds (SwiftArrhenius msg2789): the rigid 1-DOF prism
// gives Kabsch ~1e-9 and a seam gap that closes to a few % of bar length.
const FOLDWELD_SEAM_GREEN = 0.05;     // seam max gap / median bar length
const FOLDWELD_SEAM_RED = 0.30;
const FOLDWELD_KABSCH_GREEN = 1.0e-6; // relative — rigid isometric models settle to ~1e-8
// Red = genuine parity break. Loosest approved per-model tol is 1e-3 (Kresling: an
// isometric fold whose ~6% seam-gap residual carries into stageB → ~2.8e-4, approved
// by SwiftArrhenius msg2848). rigid strips hit green (~1e-8); 1e-6…1e-3 shows amber.
const FOLDWELD_KABSCH_RED = 1.0e-3;

function fwFmt(value, digits = 4) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "—";
}
function fwFmtSci(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toExponential(2) : "—";
}
function fwPartSpan(positions) {
  // Characteristic part size = bounding-box diagonal of the stage node positions.
  // Stable seam-gap reference across models: bar-relative is skewed small by the
  // many short triangulation diagonals (e.g. Kresling → false >100% readings), so
  // we measure the gap against the whole part instead.
  if (!Array.isArray(positions) || positions.length < 6) return 1;
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let k = 0; k < 3; k += 1) {
      const v = positions[i + k];
      if (v < mn[k]) mn[k] = v;
      if (v > mx[k]) mx[k] = v;
    }
  }
  const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
  return diag > 1e-9 ? diag : 1;
}
function setFoldWeldStatus(text, kind = "info") {
  if (!foldWeldStatus) return;
  foldWeldStatus.textContent = text || "";
  foldWeldStatus.classList.toggle("error", kind === "error");
  foldWeldStatus.classList.toggle("busy", kind === "busy");
}

// === Faces mode (area weld) BEGIN ===
// Snapshot the live document the same way exportJson() does, minus its
// download/clipboard side effects — this is the "document" argument every
// area_weld.mjs pure helper expects (origami_design_playground_v1, with the
// x_flat_development / x_origami_design_face_ids / model.original_positions /
// weld_records provenance the library annotates supported fixtures with).
async function currentAreaWeldDocument() {
  const base = await storeSafeDocumentBase();
  return serializePlaygroundExport(base, world.state, {
    exportedFrom: exportSourceLabel(),
    exportedAt: new Date().toISOString(),
    view: collectViewSnapshot(),
  });
}

function areaWeldRuntimeSnapshotFromDocument(doc) {
  const cs = doc?.current_state || {};
  return {
    materialPositions: Array.isArray(cs.positions) ? cs.positions.map((row) => Array.from(row, Number)) : [],
    foldProgress: Number.isFinite(Number(cs.fold_progress)) ? Number(cs.fold_progress) : undefined,
    restAngleScale: Number.isFinite(Number(cs.rest_angle_scale)) ? Number(cs.rest_angle_scale) : undefined,
    anchors: cs.anchors,
    defaultAnchors: cs.defaultAnchors,
    userAnchors: cs.userAnchors,
    anchorMode: cs.anchorMode,
  };
}

// The pure core never reads sourceIdentity (only the durable reducer does, to
// reject a stale head) — outside store mode there is no committed head to be
// stale against, so a local/synthetic identity is fine here.
function areaWeldSourceIdentityFor(doc) {
  if (BROWSER_STORE_MODE && world.workerAuthorityIdentity) {
    return {
      docId: world.workerAuthorityIdentity.docId,
      documentHash: world.workerAuthorityIdentity.documentHash,
    };
  }
  return { docId: String(doc?.name || "local"), documentHash: null };
}

function areaWeldFaceLabel(face) {
  if (!face) return "";
  const side = String(face.side || "").toUpperCase();
  return side ? `${side} · ${face.faceId}` : String(face.faceId);
}

function areaWeldErrorMessage(error) {
  if (error instanceof AreaWeldError) return `${error.code}: ${error.message}`;
  if (error?.code) return `${error.code}: ${error.message || error.code}`;
  return error?.message || String(error);
}

let areaWeldPreviewRequestId = 0;

function populateAreaWeldFaceSelect(select, faces, selectedFaceId, excludeFaceId) {
  if (!select) return;
  const previousValue = selectedFaceId || "";
  select.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = faces.length ? "select a face…" : "no original-polygon faces on this model";
  select.appendChild(placeholder);
  for (const face of faces) {
    if (excludeFaceId && face.faceId === excludeFaceId) continue;
    const option = document.createElement("option");
    option.value = face.faceId;
    option.textContent = areaWeldFaceLabel(face);
    select.appendChild(option);
  }
  select.value = previousValue;
  select.disabled = faces.length === 0;
}

function renderAreaWeldFacesPanel() {
  if (!foldWeldFacesBody) return;
  populateAreaWeldFaceSelect(areaWeldFaceASelect, world.areaWeldFaces, world.areaWeldFaceA, world.areaWeldFaceB);
  populateAreaWeldFaceSelect(areaWeldFaceBSelect, world.areaWeldFaces, world.areaWeldFaceB, world.areaWeldFaceA);
  if (areaWeldMapping) {
    const preview = world.areaWeldPreview;
    areaWeldMapping.classList.remove("ok", "bad");
    if (!world.areaWeldFaceA || !world.areaWeldFaceB) {
      areaWeldMapping.textContent = "select two faces to preview vertex correspondence";
    } else if (!preview) {
      areaWeldMapping.textContent = "previewing…";
    } else if (preview.canApply) {
      const pairs = preview.record?.vertexPairs || [];
      areaWeldMapping.textContent = pairs.map(([a, b]) => `✓ ${a} ↔ ${b}`).join("   ") || "0 vertex pairs";
      areaWeldMapping.classList.add("ok");
    } else {
      areaWeldMapping.textContent = `cannot weld: ${preview.reason || preview.detail || "not coincident"}`;
      areaWeldMapping.classList.add("bad");
    }
  }
  if (areaWeldAddButton) {
    areaWeldAddButton.disabled = world.areaWeldPending || !(world.areaWeldPreview && world.areaWeldPreview.canApply);
  }
  if (areaWeldBondCount) areaWeldBondCount.textContent = String(world.areaWeldBonds.length);
  if (areaWeldBondList) {
    areaWeldBondList.innerHTML = "";
    if (!world.areaWeldBonds.length) {
      areaWeldBondList.textContent = "no area bonds";
    } else {
      for (const bond of world.areaWeldBonds) {
        const row = document.createElement("div");
        row.className = "fw-pair-row";
        row.classList.toggle("selected", bond.bondId === world.areaWeldSelectedBondId);
        row.title = "click to select/highlight this bond's faces";
        row.addEventListener("click", (event) => {
          if (event.target === remove) return;
          selectAreaWeldBondRow(bond.bondId === world.areaWeldSelectedBondId ? null : bond.bondId);
        });
        const label = document.createElement("span");
        label.className = "fw-pair-row-label";
        label.textContent = `${bond.label || bond.bondId} · ${bond.faceA} × ${bond.faceB}`;
        row.appendChild(label);
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "fw-pair-action fw-pair-remove";
        remove.textContent = "unweld";
        remove.disabled = world.areaWeldPending;
        remove.addEventListener("click", (event) => {
          event.stopPropagation();
          onAreaWeldRemoveClick(bond.bondId);
        });
        row.appendChild(remove);
        areaWeldBondList.appendChild(row);
      }
    }
  }
}

async function refreshAreaWeldFaces() {
  try {
    const doc = await currentAreaWeldDocument();
    world.areaWeldFaces = listAreaWeldFacesCore(doc);
    world.areaWeldBonds = listAreaWeldsCore(doc);
    if (world.areaWeldFaceA && !world.areaWeldFaces.some((face) => face.faceId === world.areaWeldFaceA)) world.areaWeldFaceA = null;
    if (world.areaWeldFaceB && !world.areaWeldFaces.some((face) => face.faceId === world.areaWeldFaceB)) world.areaWeldFaceB = null;
    renderAreaWeldFacesPanel();
    await previewAreaWeldSelection();
    setFoldWeldStatus(`area weld: ${world.areaWeldFaces.length} original faces, ${world.areaWeldBonds.length} active bonds`, "info");
  } catch (error) {
    world.areaWeldFaces = [];
    world.areaWeldBonds = [];
    renderAreaWeldFacesPanel();
    setFoldWeldStatus(`area weld unavailable on this model — ${areaWeldErrorMessage(error)}`, "error");
  }
}

// Face A/B picks are candidates, not confirmed physics — ghost/accent colors
// (teal A, orange B), never the gold reserved for an ACTIVE bond (§2 "gold is
// the color of confirmed physics" — DESIGN_playground_ui.md). Selecting a
// candidate face supersedes any bond-row highlight (attention moved to
// building a new pair) — LoyalEdison review msg 4337: CP click worked, but
// nothing marked A/B visibly.
function updateAreaWeldFaceSelectionHighlights() {
  clearHighlights();
  world.areaWeldSelectedBondId = null;
  if (world.areaWeldFaceA) {
    setHighlights(areaWeldFaceSelectionIds(world.areaWeldFaceA), { color: "#48d2b6", label: `face A · ${world.areaWeldFaceA}` });
  }
  if (world.areaWeldFaceB) {
    setHighlights(areaWeldFaceSelectionIds(world.areaWeldFaceB), { color: "#e08a4e", label: `face B · ${world.areaWeldFaceB}` });
  }
}

async function previewAreaWeldSelection() {
  updateAreaWeldFaceSelectionHighlights();
  if (!world.areaWeldFaceA || !world.areaWeldFaceB) {
    world.areaWeldPreview = null;
    renderAreaWeldFacesPanel();
    return null;
  }
  const requestId = (areaWeldPreviewRequestId += 1);
  try {
    const doc = await currentAreaWeldDocument();
    const preview = previewAreaWeldCore(doc, { faceA: world.areaWeldFaceA, faceB: world.areaWeldFaceB });
    if (requestId !== areaWeldPreviewRequestId) return null; // stale — a newer selection has since been made
    world.areaWeldPreview = preview;
    renderAreaWeldFacesPanel();
    return preview;
  } catch (error) {
    if (requestId !== areaWeldPreviewRequestId) return null;
    world.areaWeldPreview = { canApply: false, reason: "preview_failed", detail: areaWeldErrorMessage(error), record: null };
    renderAreaWeldFacesPanel();
    return world.areaWeldPreview;
  }
}

// A transient interaction (drag/push/edges-fold-weld preview/in-flight solver
// step) holds state that a document-level snapshot+reload would silently drop.
// Refuse the operation instead of racing it (LoyalEdison review msg 4325).
function assertAreaWeldSnapshotSafe() {
  if (world.foldWeldActive) throw new Error("area weld: exit the Edges fold-weld preview before switching to a Faces operation");
  if (world.dragging) throw new Error("area weld: release the active vertex drag first");
  // world.runtimeCommandRequests only tracks the request round-trip — an
  // acked hold (nodeHold: sustained node force, e.g. driveSelection) outlives
  // that map entry, so it needs its own check (LoyalEdison review msg 4328).
  if (world.nodeHold) throw new Error("area weld: release the held node force/push first");
  if (world.activeNodeForceActuations && world.activeNodeForceActuations.size > 0) {
    throw new Error(`area weld: release the held node-force actuation(s) first (${Array.from(world.activeNodeForceActuations.keys()).join(", ")})`);
  }
  if (world.runtimeCommandRequests && world.runtimeCommandRequests.size > 0) throw new Error("area weld: an actuation/push command is still in flight");
  if (world.pendingDrive) throw new Error("area weld: wait for the in-flight crease-drive commit first");
  if (world.snapActive) throw new Error("area weld: exit the snap-push interaction first");
  if (world.liveFoldPending || world.liveFoldCommitPending) throw new Error("area weld: wait for the in-flight fold commit first");
  if (world.state?.softSpring?.attached) throw new Error("area weld: detach the soft spring before an area weld operation");
}

function waitForWorldSettled({ timeoutMs = 15000, intervalMs = 30 } = {}) {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const tick = () => {
      if (!world.loading && !world.pending) { resolve(true); return; }
      if (performance.now() - start > timeoutMs) { reject(new Error("timed out waiting for the reloaded model to settle")); return; }
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

// Public core: throws on any failure (validation, staleness, non-coincidence,
// solver integrity) rather than returning a bare false that would read as a
// silently-successful no-op (LoyalEdison review msg 4325). Only resolves once
// loadPlaygroundPayload's reload has actually settled — areaWeldPending stays
// true for the whole snapshot→commit→reload span, not just the dispatch.
async function applyAreaWeldAction(action, extra = {}) {
  if (world.areaWeldPending) throw new Error("an area weld operation is already in progress");
  assertAreaWeldSnapshotSafe();
  world.areaWeldPending = true;
  renderAreaWeldFacesPanel();
  // Store mode gets stale-source rejection for free from the document hash
  // (sourceIdentity.documentHash vs the committed head). Outside store mode
  // there is no head to check against, so capture the load generation before
  // the async snapshot and refuse to clobber a model that changed underneath
  // us (loadLibraryModel/import racing this call) instead of silently
  // overwriting it (LoyalEdison review msg 4329).
  const generationAtStart = world.modelLoadGeneration;
  const assertNotStale = () => {
    if (world.modelLoadGeneration !== generationAtStart) {
      throw new Error("area weld: aborted — a different model was loaded while snapshotting; retry");
    }
  };
  try {
    const doc = await currentAreaWeldDocument();
    assertNotStale();
    const payload = {
      action,
      sourceIdentity: areaWeldSourceIdentityFor(doc),
      runtime: areaWeldRuntimeSnapshotFromDocument(doc),
      ...extra,
    };
    let resultDocument;
    let record;
    let removedRecord;
    if (BROWSER_STORE_MODE) {
      const facade = await ensureBrowserDocumentFacade();
      const committed = await facade.dispatch("org.origami.topology.areaWeld.apply", { payload });
      assertNotStale();
      activateWorkerCommittedProjection(committed.projection);
      resultDocument = committed.projection.document;
      // The store's public receipt exposes the reducer's non-document return
      // value under durableResult (document_store.mjs normalizePublicReceipt),
      // not "result" — confirmed live after an incorrect first guess
      // (AgileTuring msg 4342/4343, cross-checked independently here).
      record = committed.receipt?.durableResult?.record ?? null;
      removedRecord = committed.receipt?.durableResult?.removedRecord ?? null;
    } else {
      const applied = applyAreaWeldCore(doc, payload);
      resultDocument = applied.document;
      record = applied.record ?? null;
      removedRecord = applied.removedRecord ?? null;
    }
    assertNotStale();
    const restoreFold = Number(resultDocument?.current_state?.fold_progress);
    const payloadToLoad = Number.isFinite(restoreFold) ? payloadWithFoldProgress(resultDocument, restoreFold) : resultDocument;
    // loadPlaygroundPayload's reload re-renders the panel and resets its
    // scroll to the top (Input section), knocking the Weld/seam panel the
    // user had scrolled to out of view (LoyalEdison review msg 4340: view-only
    // restore, applied after the reloaded checkpoint settles — panel
    // open/collapsed state already survives via getPanelLayout's localStorage,
    // only the raw scroll position doesn't).
    const asideEl = document.querySelector("aside");
    const scrollTop = asideEl?.scrollTop;
    loadPlaygroundPayload(payloadToLoad, resultDocument.name || "area weld", { compiledProjection: BROWSER_STORE_MODE });
    await waitForWorldSettled();
    if (asideEl && Number.isFinite(scrollTop)) asideEl.scrollTop = scrollTop;
    return { document: resultDocument, record, removedRecord };
  } finally {
    world.areaWeldPending = false;
  }
}

// Throws (AreaWeldError code/message, or the guard's plain Error) — callers
// that render UI status (the button click handler, below) must catch it
// themselves; playgroundAPI.addAreaWeld deliberately does not swallow it.
async function addAreaWeldFaces(faceA, faceB, options = {}) {
  const a = String(faceA || "");
  const b = String(faceB || "");
  if (!a || !b || a === b) throw new Error("area weld: pick two distinct faces first");
  const result = await applyAreaWeldAction("add", {
    bond: { faceA: a, faceB: b, ...(options.coincidenceTolerance != null ? { coincidenceTolerance: Number(options.coincidenceTolerance) } : {}) },
  });
  world.areaWeldFaceA = null;
  world.areaWeldFaceB = null;
  world.areaWeldPreview = null;
  await refreshAreaWeldFaces();
  return result;
}

async function removeAreaWeldBond(bondId) {
  const id = String(bondId || "");
  if (!id) throw new Error("area weld: bondId is required");
  const result = await applyAreaWeldAction("remove", { bondId: id });
  await refreshAreaWeldFaces();
  return result;
}

// UI-only wrappers: catch + render status (fail-loud stays in the functions
// above; only the click handlers translate a throw into panel text).
async function onAreaWeldAddClick(faceA, faceB) {
  const a = String(faceA || "");
  const b = String(faceB || "");
  try {
    setFoldWeldStatus(`welding ${a} × ${b}…`, "busy");
    await addAreaWeldFaces(a, b);
    setFoldWeldStatus(`welded ${a} × ${b} ✓`, "info");
    return true;
  } catch (error) {
    setFoldWeldStatus(`weld faces failed — ${areaWeldErrorMessage(error)}`, "error");
    return false;
  }
}

async function onAreaWeldRemoveClick(bondId) {
  const id = String(bondId || "");
  try {
    setFoldWeldStatus(`removing area bond ${id}…`, "busy");
    await removeAreaWeldBond(id);
    setFoldWeldStatus(`removed area bond ${id} ✓ — pins preserved`, "info");
    return true;
  } catch (error) {
    setFoldWeldStatus(`unweld ${id} failed — ${areaWeldErrorMessage(error)}`, "error");
    return false;
  }
}

// CP-click hit-test against ORIGINAL material polygons (world.areaWeldFaces),
// not the triangulated canonical faces cpHit() resolves.
function areaWeldFaceAtDevPoint(devX, devY) {
  if (!world.areaWeldFaces.length) return null;
  const cp = getCpLines();
  const byId = new Map((cp.vertices || []).map((v) => [String(v.sourceId), v.dev]));
  for (const face of world.areaWeldFaces) {
    const poly = (face.sourceNodeIds || []).map((id) => byId.get(String(id))).filter(Boolean);
    if (poly.length < 3) continue;
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      const intersect = ((yi > devY) !== (yj > devY)) && (devX < ((xj - xi) * (devY - yi)) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    if (inside) return face;
  }
  return null;
}

// CP-click parity for playgroundAPI.selectAreaWeldFaces(): first click fills
// Face A, second (distinct) click fills Face B; clicking with both already
// filled starts a fresh pair (mirrors the two-slot mock, B_raw.png).
function assignAreaWeldFaceClick(faceId) {
  if (faceId === world.areaWeldFaceA || faceId === world.areaWeldFaceB) return;
  if (!world.areaWeldFaceA) {
    world.areaWeldFaceA = faceId;
  } else if (!world.areaWeldFaceB) {
    world.areaWeldFaceB = faceId;
  } else {
    world.areaWeldFaceA = faceId;
    world.areaWeldFaceB = null;
  }
  renderAreaWeldFacesPanel();
  previewAreaWeldSelection();
}

// sourceNodeIds are original-material pattern vertex ids (e.g. "v_0"), not
// canonical indices — resolvePatternVertexSelectionId() is the same lookup
// playgroundAPI.selectByPatternVertex() uses to translate them.
function areaWeldFaceSelectionIds(faceId) {
  const face = world.areaWeldFaces.find((item) => item.faceId === faceId);
  return (face?.sourceNodeIds || []).map((id) => resolvePatternVertexSelectionId(id)).filter(Boolean);
}

function selectAreaWeldBondRow(bondId) {
  world.areaWeldSelectedBondId = bondId || null;
  // A bond-row pick supersedes any in-progress A/B candidate — one attention
  // state at a time (mirrors updateAreaWeldFaceSelectionHighlights() clearing
  // the bond selection when a candidate face is picked instead).
  world.areaWeldFaceA = null;
  world.areaWeldFaceB = null;
  world.areaWeldPreview = null;
  const bond = world.areaWeldBonds.find((item) => item.bondId === bondId);
  clearHighlights();
  if (bond) {
    // A confirmed bond IS the gold-confirm case (§2): welded, joined physics.
    const ids = [...areaWeldFaceSelectionIds(bond.faceA), ...areaWeldFaceSelectionIds(bond.faceB)];
    setHighlights(ids, { color: "#d8c690", label: `area bond ${bondId}` });
  }
  renderAreaWeldFacesPanel();
}

function setAreaWeldMode(mode) {
  const next = mode === "faces" ? "faces" : "edges";
  world.areaWeldMode = next;
  if (foldWeldModeEdges) foldWeldModeEdges.setAttribute("aria-pressed", String(next === "edges"));
  if (foldWeldModeFaces) foldWeldModeFaces.setAttribute("aria-pressed", String(next === "faces"));
  if (foldWeldEdgesBody) foldWeldEdgesBody.hidden = next !== "edges";
  if (foldWeldFacesBody) foldWeldFacesBody.hidden = next !== "faces";
  if (next === "faces") refreshAreaWeldFaces();
}

foldWeldModeEdges?.addEventListener("click", () => setAreaWeldMode("edges"));
foldWeldModeFaces?.addEventListener("click", () => setAreaWeldMode("faces"));
areaWeldFaceASelect?.addEventListener("change", () => {
  world.areaWeldFaceA = areaWeldFaceASelect.value || null;
  previewAreaWeldSelection();
});
areaWeldFaceBSelect?.addEventListener("change", () => {
  world.areaWeldFaceB = areaWeldFaceBSelect.value || null;
  previewAreaWeldSelection();
});
areaWeldAddButton?.addEventListener("click", () => onAreaWeldAddClick(world.areaWeldFaceA, world.areaWeldFaceB));
// === Faces mode (area weld) END ===

function fwApplyValueClass(el, kind) {
  if (!el) return;
  el.classList.toggle("bad", kind === "bad");
  el.classList.toggle("warn", kind === "warn");
  el.classList.toggle("ok", kind === "ok");
}

function foldWeldEdgeDisplayId(edge) {
  return String(edge?.edgeId ?? edge?.id ?? "");
}

function foldWeldEdgeNode(edgeInfo, endpointIndex) {
  const edge = selectionEdge(edgeInfo?.id) || selectionEdge(edgeInfo?.edgeId);
  const vertexId = edge?.vertices?.[endpointIndex];
  return vertexId ? world.pattern?.nodeById.get(String(vertexId)) : null;
}

function foldWeldEdgeDevVector(edgeInfo) {
  const a = foldWeldEdgeNode(edgeInfo, 0);
  const b = foldWeldEdgeNode(edgeInfo, 1);
  if (!a || !b || !Array.isArray(a.dev) || !Array.isArray(b.dev)) return null;
  return [Number(b.dev[0]) - Number(a.dev[0]), Number(b.dev[1]) - Number(a.dev[1])];
}

function foldWeldEdgeDevLength(edgeInfo) {
  const v = foldWeldEdgeDevVector(edgeInfo);
  return v ? Math.hypot(v[0], v[1]) : NaN;
}

function validateWeldDeclarationEdges(picked) {
  if (!Array.isArray(picked) || picked.length !== 2) {
    return { valid: false, message: "select exactly 2 boundary edges before declaring a weld pair" };
  }
  const [a, b] = picked;
  const idsA = new Set((a.vertices || []).map(String));
  const idsB = new Set((b.vertices || []).map(String));
  const sharedIds = [...idsA].filter((id) => idsB.has(id));
  if (sharedIds.length >= 2) {
    return { valid: false, message: "both endpoints are shared — that is the same edge, not a weldable pair" };
  }
  const lenA = foldWeldEdgeDevLength(a);
  const lenB = foldWeldEdgeDevLength(b);
  const maxLen = Math.max(lenA, lenB, 1.0e-9);
  const lengthRelDiff = Math.abs(lenA - lenB) / maxLen;
  if (!Number.isFinite(lengthRelDiff) || lengthRelDiff > 0.02) {
    return {
      valid: false,
      message: `edge length mismatch (${fwFmt(lenA, 3)} vs ${fwFmt(lenB, 3)})`,
      lengthRelDiff,
    };
  }
  const va = foldWeldEdgeDevVector(a);
  const vb = foldWeldEdgeDevVector(b);
  const na = va ? Math.hypot(va[0], va[1]) : 0;
  const nb = vb ? Math.hypot(vb[0], vb[1]) : 0;
  if (na <= 1.0e-9 || nb <= 1.0e-9) {
    return { valid: false, message: "selected edge has degenerate CP length" };
  }
  const dot = (va[0] * vb[0] + va[1] * vb[1]) / (na * nb);
  const angleDeg = Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
  if (sharedIds.length === 1) {
    // Pinch weld (slit closure): the edges hinge at the shared vertex and only
    // the free endpoints get identified. The CP angle between them is the cut
    // wedge being closed — a feature (locally non-developable lock), not an
    // orientation mismatch — so no parallelism gate applies.
    return {
      valid: true,
      message: `pinch weld (shared vertex): closes a ${fwFmt(Math.min(angleDeg, 180 - angleDeg), 1)} deg slit, length diff ${(lengthRelDiff * 100).toFixed(2)}%`,
      angleDeg,
      lengthRelDiff,
    };
  }
  const parallelDeltaDeg = Math.min(angleDeg, 180 - angleDeg);
  if (parallelDeltaDeg > 25) {
    return {
      valid: false,
      message: `edge orientation mismatch (CP angle ${fwFmt(angleDeg, 1)} deg)`,
      angleDeg,
      lengthRelDiff,
    };
  }
  return {
    valid: true,
    message: `valid pair: length diff ${(lengthRelDiff * 100).toFixed(2)}%, orientation ${fwFmt(angleDeg, 1)} deg`,
    angleDeg,
    lengthRelDiff,
  };
}

function resetFoldWeldGapPreview() {
  world.foldWeldGapPreview = null;
  world.foldWeldGapPreviewPending = false;
  world.foldWeldGapPreviewDirty = false;
  world.foldWeldGapPreviewPendingRequestId = null;
  world.foldWeldGapPreviewRequestedPositions = null;
  world.foldWeldGapPreviewInputSignature = null;
  world.foldWeldGapPreviewRequestId += 1;
}

function foldWeldOriginalPoint(originalIndex) {
  const original = Number(originalIndex);
  const node = (world.pattern?.nodes || []).find((row) => Number(row.original_index) === original);
  const canonical = Number(node?.canonical_index);
  if (!Number.isInteger(canonical) || canonical < 0 || !world.positions || 3 * canonical + 2 >= world.positions.length) return null;
  return new THREE.Vector3(
    world.positions[3 * canonical],
    world.positions[3 * canonical + 1],
    world.positions[3 * canonical + 2],
  );
}

function liveWeldGapRows() {
  const preview = world.foldWeldGapPreview;
  if (!preview?.ok) return null;
  const pairs = Array.isArray(preview.weldPairs) && preview.weldPairs.length
    ? preview.weldPairs
    : (preview.seamGaps || []).map((row) => row?.pair).filter((pair) => Array.isArray(pair));
  if (!pairs.length) return null;
  const seamGaps = [];
  let seamMaxGap = 0;
  for (const pair of pairs) {
    const a = foldWeldOriginalPoint(pair[0]);
    const b = foldWeldOriginalPoint(pair[1]);
    if (!a || !b) continue;
    const gap = a.distanceTo(b);
    seamMaxGap = Math.max(seamMaxGap, gap);
    seamGaps.push({ pair: pair.slice(), gap, a, b });
  }
  if (!seamGaps.length) return null;
  const limit = Number(preview.limit);
  return {
    seamMaxGap,
    seamGaps,
    limit,
    weldable: Number.isFinite(limit) && seamMaxGap <= limit,
  };
}

function makeWeldGapSprite(text, subtext, color) {
  const labelCanvas = document.createElement("canvas");
  labelCanvas.width = 512;
  labelCanvas.height = 150;
  const ctx = labelCanvas.getContext("2d");
  ctx.clearRect(0, 0, labelCanvas.width, labelCanvas.height);
  // Shuto要望 (2026-07-09): drop the rounded panel box — it obscured the mesh behind it.
  // Keep just the text, with a dark outline so it stays legible over the busy surface.
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(5, 10, 12, 0.92)";
  ctx.fillStyle = "#eef7f6";
  ctx.font = "700 36px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.lineWidth = 7;
  ctx.strokeText(text, 256, 58);
  ctx.fillText(text, 256, 58);
  ctx.font = "600 24px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = color;
  ctx.lineWidth = 6;
  ctx.strokeText(subtext, 256, 102);
  ctx.fillText(subtext, 256, 102);
  const texture = new THREE.CanvasTexture(labelCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.renderOrder = 32;
  return sprite;
}

function renderDeclaredWeldGuide() {
  clearGroup(weldGuideGroup);
  const declaration = world.foldWeldDeclaration;
  // Shuto要望 (2026-07-07, msg 4267): a multi-pair declare (box-select ->
  // auto-pair -> foldWeldExplicitPairs, no single declaration active) gets the
  // SAME 3D gap-line guide as a single declareWeldPair() — one dashed line +
  // "gap N" chip per seam, live.seamGaps already covers every pair the preview
  // returned regardless of which path requested it.
  const hasMultiDeclared = !declaration && Array.isArray(world.foldWeldExplicitPairs) && world.foldWeldExplicitPairs.length > 0;
  const preview = world.foldWeldGapPreview;
  const live = liveWeldGapRows();
  if ((!declaration?.valid && !hasMultiDeclared) || !preview?.ok || !live?.seamGaps?.length) {
    requestRender("weld-guide-clear");
    return;
  }
  // §2: pending weld — seam (silver) when ready to close, txt-2 when the gap isn't
  // closeable yet. Never gold/green (that's reserved for the confirmed weld).
  const color = live.weldable ? 0xc8d8e8 : 0x9aacbe;
  const colorCss = live.weldable ? "#c8d8e8" : "#9aacbe";
  let maxRow = null;
  for (const row of live.seamGaps) {
    const { a, b } = row;
    const geometry = new THREE.BufferGeometry().setFromPoints([a, b]);
    const material = new THREE.LineDashedMaterial({
      color,
      dashSize: 0.09 / Math.max(world.scale, 1.0e-6),
      gapSize: 0.06 / Math.max(world.scale, 1.0e-6),
      transparent: true,
      opacity: 0.96,
      depthTest: false,
      depthWrite: false,
    });
    const line = new THREE.Line(geometry, material);
    line.computeLineDistances();
    line.renderOrder = 30;
    weldGuideGroup.add(line);
    if (!maxRow || Number(row.gap) > Number(maxRow.gap)) maxRow = { ...row, a, b };
  }
  if (maxRow) {
    const gap = Number(live.seamMaxGap);
    const limit = Number(live.limit);
    const sprite = makeWeldGapSprite(
      `gap ${fwFmt(gap, 3)}`,
      live.weldable ? "weldable now" : `limit ${fwFmt(limit, 3)}`,
      colorCss,
    );
    sprite.position.copy(maxRow.a).add(maxRow.b).multiplyScalar(0.5);
    sprite.position.z += 0.36 / Math.max(world.scale, 1.0e-6);
    sprite.scale.set(1.22 / Math.max(world.scale, 1.0e-6), 0.36 / Math.max(world.scale, 1.0e-6), 1);
    weldGuideGroup.add(sprite);
  }
  requestRender("weld-guide");
}

// === Soft spring (INTEGRATION.md, msg 4297) BEGIN ===
// Pre-weld gap-closing authoring tool: attach a spring across the reviewed weld
// pair(s), ramp tension, optionally curl-nudge to break symmetry first, then weld
// once the seam is near-coincident (replacing "fold to 0.97, weld, stretch the seam
// bar" with a strain-free contraction). Worker owns the physics (playground_soft_spring.js,
// JauntyBell); this file only builds pair requests, mirrors world.state.softSpring into
// the UI, and draws the 3D guide lines.

function canonicalWorldVector(canonicalIndex) {
  const idx = Number(canonicalIndex);
  if (!Number.isInteger(idx) || idx < 0 || !world.positions || 3 * idx + 2 >= world.positions.length) return null;
  return new THREE.Vector3(world.positions[3 * idx], world.positions[3 * idx + 1], world.positions[3 * idx + 2]);
}

function edgeMidpointWorldVector(edge) {
  if (!Array.isArray(edge) || edge.length < 2) return null;
  const a = canonicalWorldVector(edge[0]);
  const b = canonicalWorldVector(edge[1]);
  if (!a || !b) return null;
  return a.add(b).multiplyScalar(0.5);
}

function softSpringEndpointWorldVectors(pair) {
  if (Array.isArray(pair?.nodes) && pair.nodes.length >= 2) {
    const a = canonicalWorldVector(pair.nodes[0]);
    const b = canonicalWorldVector(pair.nodes[1]);
    return a && b ? [a, b] : [null, null];
  }
  const a = edgeMidpointWorldVector(pair?.edges?.[0]);
  const b = edgeMidpointWorldVector(pair?.edges?.[1]);
  return [a, b];
}

function setSoftSpringStatus(text, kind = "info") {
  if (!softSpringStatus) return;
  softSpringStatus.textContent = text || "";
  softSpringStatus.classList.toggle("error", kind === "error");
  softSpringStatus.classList.toggle("busy", kind === "busy");
}

function buildSoftSpringPairsFromEdgeIds(idA, idB, options = {}) {
  const edgeA = selectionEdge(String(idA));
  const edgeB = selectionEdge(String(idB));
  if (!edgeA || !edgeB || !Array.isArray(edgeA.canonical) || !Array.isArray(edgeB.canonical)) return null;
  const pair = makeExplicitWeldPair(edgeA, edgeB, { flipped: options.flipped ?? "auto" });
  const endpointRows = explicitWeldPairEndpointRows(pair);
  if (endpointRows.length < 2) return null;
  return endpointRows
    // Pinch pairs share a vertex: the shared↔shared endpoint needs no thread
    // (distance is identically 0) — only the free↔free endpoint gets a spring.
    .filter((row) => Number(row.canonicalA) !== Number(row.canonicalB))
    .map((row) => ({
      id: `${edgeA.id}<->${edgeB.id}#${row.endpointIndex}`,
      edgeIds: [edgeA.id, edgeB.id],
      edges: [edgeA.canonical.slice(), edgeB.canonical.slice()],
      nodes: [row.canonicalA, row.canonicalB],
      flipped: pair.flipped,
      endpointIndex: row.endpointIndex,
      targetLength: 0,
      stiffness: 1,
      maxForce: 200,
    }));
}

function buildSoftSpringPairsFromExplicitPair(pair) {
  const normalized = normalizeExplicitWeldPair(pair);
  return buildSoftSpringPairsFromEdgeIds(normalized.edges[0], normalized.edges[1], { flipped: normalized.flipped }) || [];
}

// INTEGRATION.md priority order for what a bare attachSoftSprings() call attaches to.
function resolveSoftSpringDefaultPairs() {
  const explicitPairs = Array.isArray(world.foldWeldExplicitPairs) ? world.foldWeldExplicitPairs : [];
  if (explicitPairs.length) {
    return explicitPairs.flatMap((pair) => buildSoftSpringPairsFromExplicitPair(pair)).filter(Boolean);
  }
  const declaration = world.foldWeldDeclaration;
  if (Array.isArray(declaration?.edgeIds) && declaration.edgeIds.length === 2) {
    return buildSoftSpringPairsFromEdgeIds(declaration.edgeIds[0], declaration.edgeIds[1]) || [];
  }
  const selected = selectedWeldEdges();
  if (selected.length === 2) {
    return buildSoftSpringPairsFromEdgeIds(selected[0].id, selected[1].id) || [];
  }
  return [];
}

// msg 4309/4315 (Shuto要件: "fold しながらリールインでweld面を寄せる" needs attach to
// survive a fold-progress change): exhaustively traced every state-construction path
// (worker snapshot() — unconditional for rebuild/step/commitRuntimeFoldState/edit; the
// browser's applyOsOracleFrame()/stateWithLiveHingeDiagnostics() OS-live-fold path —
// both spread `...state`/`...world.state` first, so an already-attached softSpring
// survives them too) and found no path that drops or resets it server-side. The one
// real gap: attachSoftSprings()/setSoftSpringTension()/setSoftSpringContraction() are
// fire-and-forget (worker.postMessage then return) — between that call and the async
// reply landing in applyState(), world.state.softSpring still reflects the OLD value.
// If a fold-progress change (applyOsOracleFrame, which spreads whatever world.state
// currently holds) lands inside that window, it would carry the STALE pre-attach
// value forward, and getSpringState() reads that stale copy. Patch world.state.softSpring
// optimistically, synchronously, the instant each action is requested, so there is no
// window where a fold-progress change (or any other read) can observe stale spring
// state — the eventual worker reply is authoritative and simply overwrites this with
// the same (or corrected) values once it lands.
function patchLocalSoftSpringState(patch) {
  if (!world.state) return;
  const current = world.state.softSpring || {
    attached: false,
    params: { tension: 0, stiffness: 1, targetLength: 0, contraction: 0, maxForce: 200 },
    pairs: [],
  };
  world.state = {
    ...world.state,
    softSpring: {
      ...current,
      ...patch,
      params: { ...current.params, ...(patch.params || {}) },
    },
  };
}

function attachSoftSprings(pairs = null, options = {}) {
  const resolvedPairs = Array.isArray(pairs) && pairs.length ? pairs : resolveSoftSpringDefaultPairs();
  if (!resolvedPairs.length) {
    setSoftSpringStatus("no weld pair to attach to — box-select/declare or select exactly 2 boundary edges first", "error");
    return false;
  }
  if (world.pending) {
    setSoftSpringStatus("busy — try again in a moment", "busy");
    return false;
  }
  // msg 4305: attach only matters if the step loop actually keeps running afterward —
  // clearSettled() un-latches world.settled so postStep()/animate() resume stepping
  // the instant the response lands, instead of waiting on some unrelated event.
  clearSettled("soft-spring-attach");
  world.pending = true;
  // Shuto直接要望 (msg 4311): Contraction (reel-in) is now the primary control, but the
  // force is physically gated on tension>0 (playground_soft_spring.js computeSoftSpringForces
  // — contraction alone at tension=0 produces zero force). Default tension to "fully firm"
  // (1) on attach so moving ONLY the Contraction slider visibly works, unless the user has
  // already dialed in a custom tension via the Advanced disclosure this session
  // (world.softSpringPreferredTension, set by the tension slider's own change handler below).
  const optTension = Number(options.tension);
  const tension = Number.isFinite(optTension) ? optTension : Number(world.softSpringPreferredTension ?? 1);
  patchLocalSoftSpringState({
    attached: true,
    params: { tension },
    pairs: resolvedPairs.map((pair) => ({ ...pair, attached: true })),
  });
  world.softSpringWarningSample = null;
  world.softSpringHoverPairIndex = null;
  world.softSpringPreviewVisible = false;
  syncSoftSpringUI();
  rebuildSoftSpringGuides();
  worker.postMessage(messageWithCurrentSolverSeed({
    type: "softSpringAttach",
    pairs: resolvedPairs,
    tension,
    iterations: Number(inputs.iter.value),
  }));
  setSoftSpringStatus(`attaching thread to ${resolvedPairs.length} pair(s)…`, "info");
  return true;
}

function detachSoftSprings(options = {}) {
  exitAnalyzeScrubPreview("soft-spring-detach");
  patchLocalSoftSpringState({
    attached: false,
    pairs: (world.state?.softSpring?.pairs || []).map((pair) => ({ ...pair, attached: false })),
  });
  world.softSpringWarningSample = null;
  world.softSpringHoverPairIndex = null;
  syncSoftSpringUI();
  rebuildSoftSpringGuides();
  worker.postMessage({ type: "softSpringDetach" });
  setSoftSpringStatus(options.status || "soft spring detached", "info");
  return true;
}

function setSoftSpringTension(tension) {
  const clamped = Math.max(0, Math.min(1, Number(tension)));
  if (!Number.isFinite(clamped)) return false;
  if (world.pending) {
    world.queuedSoftSpringTension = clamped;
    return true;
  }
  clearSettled("soft-spring-tension"); // msg 4305: same un-latch as attach, every tension change
  patchLocalSoftSpringState({ params: { tension: clamped } });
  world.pending = true;
  worker.postMessage(messageWithCurrentSolverSeed({
    type: "softSpringSetTension",
    tension: clamped,
    iterations: Number(inputs.iter.value),
  }));
  return true;
}

// Shuto直接要望 (msg 4311): the primary "reel the thread in" control — shortens the
// pair's effective rest length from today's gap (0) toward fully closed (1). Mirrors
// setSoftSpringTension()'s structure exactly (same queue-while-pending pattern, same
// clearSettled un-latch so msg 4305's continuous-solver fix covers contraction too).
function setSoftSpringContraction(contraction) {
  const clamped = Math.max(0, Math.min(1, Number(contraction)));
  if (!Number.isFinite(clamped)) return false;
  if (world.pending) {
    world.queuedSoftSpringContraction = clamped;
    return true;
  }
  clearSettled("soft-spring-contraction");
  patchLocalSoftSpringState({ params: { contraction: clamped } });
  world.pending = true;
  worker.postMessage(messageWithCurrentSolverSeed({
    type: "softSpringSetContraction",
    contraction: clamped,
    iterations: Number(inputs.iter.value),
  }));
  return true;
}

function nudgeSoftSpring(options = {}) {
  if (world.pending) {
    setSoftSpringStatus("busy — try again in a moment", "busy");
    return false;
  }
  const opts = {
    axis: options.axis ?? "z",
    gradientAxis: options.gradientAxis ?? options.centerAxis ?? "x",
    magnitude: Number.isFinite(Number(options.magnitude)) ? Number(options.magnitude) : 80,
    profile: options.profile || "sine",
  };
  exitAnalyzeScrubPreview("soft-spring-nudge");
  clearSettled("soft-spring-nudge"); // msg 4305: nudge perturbs positions directly, must not sit idle after
  world.pending = true;
  worker.postMessage({ type: "softSpringNudge", options: opts });
  setSoftSpringStatus(`curl nudge (axis ${opts.axis}, magnitude ${opts.magnitude})`, "info");
  return true;
}

function softSpringWarningRows(spring = world.state?.softSpring) {
  if (!spring?.attached) {
    world.softSpringWarningSample = null;
    world.softSpringWarnings = [];
    return [];
  }
  const contraction = Number(spring.params?.contraction);
  const maxGap = Number(spring.maxGap);
  const maxBarStrainPct = Number.isFinite(Number(world.state?.maxBarStrainPct))
    ? Number(world.state.maxBarStrainPct)
    : Number(world.state?.maxBarStrain) * 100;
  const previous = world.softSpringWarningSample;
  let stalled = Boolean(previous?.stalled);
  if (previous && Number.isFinite(contraction) && Number.isFinite(maxGap)) {
    if (contraction >= previous.contraction + 0.025) {
      // The control advanced by a visible amount but the bottleneck barely moved.
      stalled = maxGap >= previous.maxGap * 0.98;
    } else if (stalled && maxGap < previous.maxGap * 0.98) {
      // A real gap reduction clears the warning; do not leave a stale red chip behind.
      stalled = false;
    }
  }
  world.softSpringWarningSample = {
    contraction: Number.isFinite(contraction) ? contraction : 0,
    maxGap: Number.isFinite(maxGap) ? maxGap : Infinity,
    stalled,
  };
  const warnings = [];
  if (stalled) warnings.push("thread stalled — gap not tracking contraction");
  if (Number.isFinite(maxBarStrainPct) && maxBarStrainPct > 10) warnings.push("sheet crumpling under thread load");
  world.softSpringWarnings = warnings;
  return warnings;
}

// Discipline #10 (live hinge ㉖と同型): the OS-live-fold path (applyOsOracleFrame)
// moves world.positions WITHOUT a worker snapshot, so the worker-computed
// pair.currentLength / maxGap in world.state.softSpring go stale the moment an
// imported model's fold slider moves — the 2026-07-11 earwig session showed gaps
// frozen at their last worker values across fp 0.15–0.5 while the real distances
// (recomputed from positions) kept changing. Recompute per-pair lengths from the
// LIVE positions whenever they're readable; the worker value is only a fallback.
function softSpringLivePatchedPairs(spring) {
  if (!Array.isArray(spring?.pairs) || !world.positions) return spring?.pairs || [];
  return spring.pairs.map((pair) => {
    const [a, b] = softSpringEndpointWorldVectors(pair);
    return a && b ? { ...pair, currentLength: a.distanceTo(b) } : pair;
  });
}

function refreshSoftSpringLiveLengths() {
  const spring = world.state?.softSpring;
  if (!spring?.attached || !Array.isArray(spring.pairs) || !spring.pairs.length) return;
  const pairs = softSpringLivePatchedPairs(spring);
  const activeGaps = pairs
    .filter((pair) => pair.attached !== false && Number.isFinite(pair.currentLength))
    .map((pair) => pair.currentLength);
  world.state = {
    ...world.state,
    softSpring: {
      ...spring,
      pairs,
      maxGap: activeGaps.length ? Math.max(...activeGaps) : spring.maxGap ?? null,
      meanGap: activeGaps.length ? activeGaps.reduce((s, v) => s + v, 0) / activeGaps.length : spring.meanGap ?? null,
    },
  };
}

function getSoftSpringState() {
  const spring = world.state?.softSpring;
  if (!spring) return null;
  refreshSoftSpringLiveLengths();
  const fresh = world.state?.softSpring || spring;
  return { ...JSON.parse(JSON.stringify(fresh)), warnings: softSpringWarningRows(fresh) };
}

function setSoftSpringLinesVisible(visible) {
  world.softSpringLinesVisible = Boolean(visible);
  if (softSpringShowLines) {
    softSpringShowLines.setAttribute("aria-pressed", String(world.softSpringLinesVisible));
    softSpringShowLines.textContent = world.softSpringLinesVisible ? "on" : "off";
  }
  rebuildSoftSpringGuides();
  return world.softSpringLinesVisible;
}

// Prefer the worker's own currentLength (softSpringObservabilityState, JauntyBell) —
// it's computed from the SAME positions the physics ran on, so it can't drift from
// whatever edgeMidpointWorldVector's independent recompute happens to see. Falls back
// to the browser-side geometry recompute only if the worker didn't send one (older
// worker build / mid-transition).
	    function softSpringPairLenRows(pairs) {
	      return (pairs || []).map((pair, pairIndex) => {
	        const rest = Number(pair.restLength);
	        let len = Number(pair.currentLength);
	        if (!Number.isFinite(len)) {
	          const [a, b] = softSpringEndpointWorldVectors(pair);
	          len = a && b ? a.distanceTo(b) : NaN;
	        }
	        return { pair, pairIndex, len, rest };
	      });
}

function softSpringPairDisplay(pair) {
  const nodes = Array.isArray(pair?.nodes) ? pair.nodes : [];
  return nodes.length >= 2
    ? `${displayId(`canonical-node:${nodes[0]}`)} ↔ ${displayId(`canonical-node:${nodes[1]}`)}`
    : "unresolved endpoints";
}

function setSoftSpringHoverPairIndex(index) {
  const next = Number.isInteger(index) ? index : null;
  if (world.softSpringHoverPairIndex === next) return next;
  world.softSpringHoverPairIndex = next;
  if (softSpringPairList) {
    for (const row of softSpringPairList.querySelectorAll(".ss-pair-row")) {
      row.classList.toggle("hovered", Number(row.dataset.pairIndex) === next);
    }
  }
  rebuildSoftSpringGuides();
  return next;
}

function setSoftSpringPreviewVisible(visible) {
  world.softSpringPreviewVisible = Boolean(visible) && !Boolean(world.state?.softSpring?.attached);
  rebuildSoftSpringGuides();
  return world.softSpringPreviewVisible;
}

function renderSoftSpringPairs(rows, attached) {
  if (!softSpringPairList) return;
  softSpringPairList.innerHTML = "";
  if (!attached || !rows.length) {
    softSpringPairList.textContent = attached ? "thread endpoints unavailable" : "no thread pairs";
    return;
  }
  // Highest remaining physical distance first: the first row is the bottleneck users
  // should inspect, while #N remains the worker's stable pair identity for automation.
  const sorted = rows.slice().sort((a, b) => {
    const aGap = Number.isFinite(a.len) ? a.len : -Infinity;
    const bGap = Number.isFinite(b.len) ? b.len : -Infinity;
    return bGap - aGap || a.pairIndex - b.pairIndex;
  });
  for (const rowData of sorted) {
    const row = document.createElement("div");
    row.className = "ss-pair-row";
    row.dataset.pairIndex = String(rowData.pairIndex);
    const closePct = Number.isFinite(rowData.len) && Number.isFinite(rowData.rest) && rowData.rest > 1.0e-9
      ? Math.max(0, Math.min(100, (1 - rowData.len / rowData.rest) * 100)) : NaN;
    const label = document.createElement("span");
    label.className = "ss-pair-row-label";
    label.textContent = `#${rowData.pairIndex} ${softSpringPairDisplay(rowData.pair)} · ${fwFmt(rowData.len, 1)} / ${fwFmt(rowData.rest, 1)} (${Number.isFinite(closePct) ? closePct.toFixed(0) : "—"}%)`;
    row.addEventListener("pointerenter", () => setSoftSpringHoverPairIndex(rowData.pairIndex));
    row.addEventListener("pointerleave", () => setSoftSpringHoverPairIndex(null));
    row.appendChild(label);
    softSpringPairList.appendChild(row);
  }
}

function syncSoftSpringUI() {
  const spring = world.state?.softSpring;
  const attached = Boolean(spring?.attached);
  const pairs = Array.isArray(spring?.pairs) ? spring.pairs : [];
  const previewPairs = attached ? [] : resolveSoftSpringDefaultPairs();
  if (softSpringAttach) softSpringAttach.disabled = attached || Boolean(world.pending);
  if (softSpringDetach) softSpringDetach.disabled = !attached || Boolean(world.pending);
  if (softSpringNudge) softSpringNudge.disabled = !attached || Boolean(world.pending);
  if (softSpringTension) {
    softSpringTension.disabled = !attached;
    if (document.activeElement !== softSpringTension) {
      softSpringTension.value = String(spring?.params?.tension ?? 0);
    }
  }
  if (softSpringTensionLabel) softSpringTensionLabel.textContent = Number(spring?.params?.tension ?? 0).toFixed(2);
  if (softSpringContraction) {
    softSpringContraction.disabled = !attached;
    if (document.activeElement !== softSpringContraction) {
      softSpringContraction.value = String(spring?.params?.contraction ?? 0);
    }
  }
  if (softSpringContractionLabel) softSpringContractionLabel.textContent = Number(spring?.params?.contraction ?? 0).toFixed(2);
  // msg 4319 (Shuto実機フィードバック): single unmissable attach/detach status line.
  if (ssAttachStatus) {
    ssAttachStatus.textContent = attached ? `thread ON · ${pairs.length} pair${pairs.length === 1 ? "" : "s"}` : "no thread";
    fwApplyValueClass(ssAttachStatus, attached ? "ok" : null);
  }
  if (ssMaxGap) {
    // spring.maxGap is explicitly null (not just falsy) when detached — Number(null)
    // coerces to 0, so guard on == null first or a detached thread would misleadingly
    // read "0.000" instead of "—" (caught via headless_session.mjs sanity, msg 4319).
    const maxGap = spring?.maxGap == null ? NaN : Number(spring.maxGap);
    ssMaxGap.textContent = Number.isFinite(maxGap) ? fwFmt(maxGap, 3) : "—";
  }
  if (ssMeanGap) {
    const meanGap = spring?.meanGap == null ? NaN : Number(spring.meanGap);
    ssMeanGap.textContent = Number.isFinite(meanGap) ? fwFmt(meanGap, 3) : "—";
  }
  if (ssPairCount) ssPairCount.textContent = pairs.length ? String(pairs.length) : "—";
  if (ssAttachPreview) {
    ssAttachPreview.textContent = attached
      ? "thread attached"
      : previewPairs.length ? `will attach: ${previewPairs.length} pair${previewPairs.length === 1 ? "" : "s"} (from weld review)`
        : "select a weld pair to preview";
  }
  const rows = softSpringPairLenRows(pairs);
  renderSoftSpringPairs(rows, attached);
  const warnings = softSpringWarningRows(spring);
  if (softSpringWarnings) softSpringWarnings.textContent = warnings.join(" · ");
  if (ssLength || ssRestLength) {
    let maxLen = NaN;
    let maxRest = NaN;
    // Only report a live length while the thread is actually attached. A
    // detached weld still carries per-pair currentLength in getSpringState()
    // (a passive geometry readout that keeps ticking as the model settles),
    // so without this gate the panel's length kept updating after weld/detach
    // and read as "spring still active" (Shuto, 2026-07-09). Mirror the
    // maxGap/meanGap "—" behaviour so all thread readouts agree.
    if (attached) {
      for (const pair of softSpringPairLenRows(pairs)) {
        if (Number.isFinite(pair.len)) maxLen = Number.isFinite(maxLen) ? Math.max(maxLen, pair.len) : pair.len;
        if (Number.isFinite(pair.rest)) maxRest = Number.isFinite(maxRest) ? Math.max(maxRest, pair.rest) : pair.rest;
      }
    }
    if (ssLength) ssLength.textContent = Number.isFinite(maxLen) ? fwFmt(maxLen, 3) : "—";
    if (ssRestLength) ssRestLength.textContent = Number.isFinite(maxRest) ? fwFmt(maxRest, 3) : "—";
  }
}

// Shuto直接要望 (msg 4311): make the thread ITSELF read as "reeling in" — a solid line
// (not the old tension-only dashed hint) that goes from amber (still far from
// coincident) to green (nearly closed) as each pair's currentLength shrinks toward 0,
// plus one small "N.NN" label on the pair with the most remaining distance to go (the
// bottleneck seam) so a user watching Contraction can see the number actually falling.
const SOFT_SPRING_FAR_COLOR = new THREE.Color(0xffd166);
const SOFT_SPRING_NEAR_COLOR = new THREE.Color(0x35d48a);

function rebuildSoftSpringGuides() {
  clearGroup(softSpringGuideGroup);
  const spring = world.state?.softSpring;
  const visible = world.softSpringLinesVisible !== false;
  const attached = Boolean(spring?.attached);
  const previewPairs = !attached && world.softSpringPreviewVisible ? resolveSoftSpringDefaultPairs() : [];
  const guidePairs = attached && Array.isArray(spring?.pairs) ? spring.pairs : previewPairs;
  if (!visible || !guidePairs.length) {
    requestRender("soft-spring-guide-clear");
    return;
  }
  const rows = softSpringPairLenRows(guidePairs);
  let worst = null;
  let hoveredRow = null;
  for (const row of rows) {
    const [a, b] = softSpringEndpointWorldVectors(row.pair);
    if (!a || !b) continue;
    // reeledIn: 0 = still at the original gap, 1 = fully coincident. Falls back to a
    // neutral mid-tone if restLength is degenerate (e.g. a same-point pair).
    const reeledIn = Number.isFinite(row.len) && Number.isFinite(row.rest) && row.rest > 1.0e-9
      ? Math.max(0, Math.min(1, 1 - row.len / row.rest))
      : 0.5;
    const color = SOFT_SPRING_FAR_COLOR.clone().lerp(SOFT_SPRING_NEAR_COLOR, reeledIn);
    const hovered = attached && row.pairIndex === world.softSpringHoverPairIndex;
    if (hovered) hoveredRow = { ...row, a, b, colorHex: `#${color.getHexString()}` };
    const material = attached ? new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: world.softSpringHoverPairIndex == null || hovered ? 0.96 : 0.20,
      linewidth: 2,
      depthTest: false,
      depthWrite: false,
    }) : new THREE.LineDashedMaterial({
      color: SOFT_SPRING_FAR_COLOR,
      dashSize: 0.09 / Math.max(world.scale, 1.0e-6),
      gapSize: 0.06 / Math.max(world.scale, 1.0e-6),
      transparent: true,
      opacity: 0.46,
      depthTest: false,
      depthWrite: false,
    });
    const geometry = new THREE.BufferGeometry().setFromPoints([a, b]);
    const line = new THREE.Line(geometry, material);
    if (!attached) line.computeLineDistances();
    line.renderOrder = 29;
    softSpringGuideGroup.add(line);
    const endpointMarkers = [];
    if (attached) {
      const markerScale = 0.024 / Math.max(world.scale, 1.0e-6);
      const markerGeometry = new THREE.SphereGeometry(markerScale, 12, 8);
      const markerMaterial = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: hovered ? 1 : 0.82, depthTest: false, depthWrite: false });
      for (const endpoint of [a, b]) {
        const marker = new THREE.Mesh(markerGeometry, markerMaterial.clone());
        marker.position.copy(endpoint);
        marker.renderOrder = 29;
        softSpringGuideGroup.add(marker);
        endpointMarkers.push(marker);
      }
    }
    if (Number.isFinite(row.len) && (!worst || row.len > worst.len)) worst = { ...row, a, b, endpointMarkers, colorHex: `#${color.getHexString()}` };
  }
  if (attached && worst) {
    const pulse = 1 + 0.14 * Math.sin(performance.now() / 220);
    for (const marker of worst.endpointMarkers || []) marker.scale.setScalar(pulse);
    const sprite = makeWeldGapSprite(
      fwFmt(worst.len, 3),
      Number.isFinite(worst.rest) ? `of ${fwFmt(worst.rest, 3)}` : "gap",
      worst.colorHex,
    );
    sprite.position.copy(worst.a).add(worst.b).multiplyScalar(0.5);
    sprite.position.z += 0.3 / Math.max(world.scale, 1.0e-6);
    sprite.scale.set(1.0 / Math.max(world.scale, 1.0e-6), 0.3 / Math.max(world.scale, 1.0e-6), 1);
    softSpringGuideGroup.add(sprite);
  }
  // Labels only appear for the pair the user is inspecting; permanent endpoint IDs
  // would cover the folded object and make the guide less useful than the geometry.
  if (attached && hoveredRow) {
    for (const [endpointIndex, endpoint] of [hoveredRow.a, hoveredRow.b].entries()) {
      const node = hoveredRow.pair?.nodes?.[endpointIndex];
      if (!Number.isInteger(Number(node))) continue;
      const label = makeWeldGapSprite(displayId(`canonical-node:${node}`), "thread endpoint", hoveredRow.colorHex);
      label.position.copy(endpoint);
      label.position.z += 0.18 / Math.max(world.scale, 1.0e-6);
      label.scale.set(0.65 / Math.max(world.scale, 1.0e-6), 0.20 / Math.max(world.scale, 1.0e-6), 1);
      softSpringGuideGroup.add(label);
    }
  }
  requestRender("soft-spring-guide");
}

softSpringAttach?.addEventListener("click", () => attachSoftSprings());
softSpringAttach?.addEventListener("pointerenter", () => setSoftSpringPreviewVisible(true));
softSpringAttach?.addEventListener("pointerleave", () => setSoftSpringPreviewVisible(false));
softSpringDetach?.addEventListener("click", () => detachSoftSprings());
softSpringNudge?.addEventListener("click", () => nudgeSoftSpring());
softSpringTension?.addEventListener("input", () => {
  if (softSpringTensionLabel) softSpringTensionLabel.textContent = Number(softSpringTension.value).toFixed(2);
});
softSpringTension?.addEventListener("change", () => {
  const value = Number(softSpringTension.value);
  // msg 4311: remember an explicit tension choice so the next attachSoftSprings()
  // (e.g. after detach/reattach) keeps it instead of resetting to the "fully firm" default.
  world.softSpringPreferredTension = value;
  setSoftSpringTension(value);
});
softSpringContraction?.addEventListener("input", () => {
  if (softSpringContractionLabel) softSpringContractionLabel.textContent = Number(softSpringContraction.value).toFixed(2);
});
softSpringContraction?.addEventListener("change", () => setSoftSpringContraction(Number(softSpringContraction.value)));
softSpringShowLines?.addEventListener("click", () => setSoftSpringLinesVisible(!(world.softSpringLinesVisible !== false)));
// === Soft spring (INTEGRATION.md, msg 4297 / 4311) END ===

// Shuto要望 (2026-07-07, msg 4267): the box-select->auto-pair->declare flow
// (world.foldWeldExplicitPairs) had no gap-preview UX at all — only the
// single-pair declareWeldPair() flow (world.foldWeldDeclaration) fed this
// panel. Treat "N explicit pairs declared, no single declaration active" as an
// alternative declared state for the SAME gap/weldable chip (fwLiveGap/
// fwGapLimit/fwWeldable) — same aggregate seamMaxGap/weldable the worker
// already returns for a multi-pair gap preview (requestFoldWeldGapPreview
// below sends seamPairs instead of weldEdges). The single-pair-specific
// foldWeldSel/foldWeldButton text stays declaration-only (multi-pair has its
// own "weld explicit pairs" action button, wired elsewhere).
function syncWeldDeclarationUI() {
  const declaration = world.foldWeldDeclaration;
  const explicitPairs = Array.isArray(world.foldWeldExplicitPairs) ? world.foldWeldExplicitPairs : [];
  const hasMultiDeclared = !declaration && explicitPairs.length > 0;
  const preview = world.foldWeldGapPreview;
  const live = liveWeldGapRows();
  const displayGap = live ?? preview;
  const previewError = preview?.ok === false ? (preview.message || "gap preview failed") : null;
  const previewErrorShort = previewError
    ? previewError.replace(/^foldWeld(?:Close|GapPreview)?\s*/i, "").slice(0, 96)
    : null;
  if (foldWeldClearDeclaration) foldWeldClearDeclaration.disabled = !declaration || Boolean(world.foldWeldActive);
  if (foldWeldProposePattern) {
    foldWeldProposePattern.disabled = !(declaration || hasMultiDeclared) || Boolean(world.pending) || Boolean(world.foldWeldActive);
  }
  if (fwDeclaredPair) {
    fwDeclaredPair.textContent = declaration
      ? declaration.edgeIds.join(" ↔ ")
      : hasMultiDeclared ? `${explicitPairs.length} explicit pairs` : "—";
  }
  if (fwLiveGap) {
    fwLiveGap.textContent = displayGap?.ok === false
      ? `error: ${previewErrorShort}`
      : displayGap?.seamMaxGap != null
        ? fwFmt(displayGap.seamMaxGap, 4)
        : previewErrorShort ? `error: ${previewErrorShort}` : "—";
    fwLiveGap.title = live && preview?.ok ? `Live mesh gap. Gate preview gap: ${fwFmt(preview.seamMaxGap, 4)}` : "";
    fwApplyValueClass(fwLiveGap, displayGap?.seamMaxGap != null ? (displayGap.weldable ? "ok" : "warn") : previewErrorShort ? "bad" : null);
  }
  if (fwGapLimit) {
    fwGapLimit.textContent = preview?.ok ? fwFmt(preview.limit, 4) : "—";
    fwApplyValueClass(fwGapLimit, preview?.ok ? "ok" : null);
  }
  if (fwWeldable) {
    const text = declaration
      ? (declaration.valid === false ? "invalid"
        : preview?.ok === false ? "preview error"
        : preview?.ok ? ((live ?? preview).weldable ? "weldable now" : "fold further")
        : world.foldWeldGapPreviewPending ? "measuring" : "pending")
      : hasMultiDeclared
        ? (preview?.ok === false ? "preview error"
          : preview?.ok ? ((live ?? preview).weldable ? "weldable now" : "fold further")
          : world.foldWeldGapPreviewPending ? "measuring" : "pending")
        : "—";
    fwWeldable.textContent = text;
    fwApplyValueClass(fwWeldable, text === "weldable now" ? "ok" : text === "fold further" || text === "measuring" ? "warn" : text === "invalid" || text === "preview error" ? "bad" : null);
  }
  if (!declaration) {
    foldWeldButton?.classList.remove("weldable");
    if (foldWeldButton) foldWeldButton.textContent = "weld selected edges";
    renderDeclaredWeldGuide();
    return;
  }
  const invalid = declaration.valid === false || preview?.ok === false;
  const weldable = Boolean(declaration.valid && preview?.ok && (live ?? preview).weldable);
  if (foldWeldSel) {
    const label = invalid
      ? `declared pair invalid: ${preview?.message || declaration.message}`
      : weldable
        ? `declared pair weldable now: gap ${fwFmt((live ?? preview).seamMaxGap, 3)}`
        : `declared ${declaration.edgeIds.join(" ↔ ")}${world.foldWeldGapPreviewPending ? " · measuring gap" : " · fold further"}`;
    foldWeldSel.textContent = label;
    foldWeldSel.classList.toggle("ready", false);
    foldWeldSel.classList.toggle("invalid", invalid);
    foldWeldSel.classList.toggle("weldable", weldable);
  }
  if (foldWeldButton) {
    foldWeldButton.disabled = !weldable || Boolean(world.pending) || Boolean(world.foldWeldActive);
    foldWeldButton.textContent = weldable ? "weldable now" : "weld declared pair";
    foldWeldButton.classList.toggle("weldable", weldable);
  }
  renderDeclaredWeldGuide();
}

// Shuto要望 (2026-07-07, msg 4267): also drive the gap preview from
// world.foldWeldExplicitPairs (box-select -> auto-pair -> declare) — same
// pending/reentry guard and live-positions payload as the single-declare path,
// just sending seamPairs (already-paired) instead of weldEdges (auto-group).
// The worker's loadedFoldWeldGapPreview aggregates seamMaxGap/weldable across
// ALL seams either way, so syncWeldDeclarationUI()'s chip works unchanged.
const FOLD_WELD_GAP_PREVIEW_POSITION_REL_DELTA = 0.01;
const FOLD_WELD_GAP_PREVIEW_GAP_REL_DELTA = 0.02;
const FOLD_WELD_GAP_PREVIEW_MIN_DELTA = 1.0e-4;

function foldWeldGapPreviewInputSignature() {
  const previewParams = readParams();
  return JSON.stringify([
    previewParams.foldProgress ?? previewParams.foldPercent ?? null,
    previewParams.rows ?? null,
    previewParams.cols ?? null,
    previewParams.a ?? null,
    previewParams.b ?? null,
    previewParams.angleDeg ?? null,
    previewParams.axialStiffness ?? null,
    previewParams.creaseStiffness ?? null,
    previewParams.facetStiffness ?? null,
    previewParams.discretization ?? null,
  ]);
}

function foldWeldGapPreviewInputsChanged(livePositions, inputSignature) {
  if (inputSignature !== world.foldWeldGapPreviewInputSignature) return true;
  const previous = world.foldWeldGapPreviewRequestedPositions;
  if (!previous || !livePositions || previous.length !== livePositions.length) return true;
  const spanThreshold = Math.max(FOLD_WELD_GAP_PREVIEW_MIN_DELTA,
    Math.abs(Number(world.span) || 0) * FOLD_WELD_GAP_PREVIEW_POSITION_REL_DELTA);
  const previewGap = Math.abs(Number(world.foldWeldGapPreview?.seamMaxGap));
  const gapThreshold = Number.isFinite(previewGap)
    ? Math.max(FOLD_WELD_GAP_PREVIEW_MIN_DELTA, previewGap * FOLD_WELD_GAP_PREVIEW_GAP_REL_DELTA)
    : spanThreshold;
  const threshold = Math.min(spanThreshold, gapThreshold);
  for (let index = 0; index < livePositions.length; index += 1) {
    if (Math.abs(Number(livePositions[index]) - Number(previous[index])) >= threshold) return true;
  }
  return false;
}

function requestFoldWeldGapPreview() {
  const declaration = world.foldWeldDeclaration;
  const explicitPairs = Array.isArray(world.foldWeldExplicitPairs) ? world.foldWeldExplicitPairs : [];
  const hasSingle = Boolean(declaration?.valid);
  const hasMulti = !hasSingle && explicitPairs.length > 0;
  if ((!hasSingle && !hasMulti) || !world.state || world.foldWeldActive) {
    syncWeldDeclarationUI();
    return;
  }
  const liveFoldedPositions = world.positions ? Array.from(world.positions) : null;
  const inputSignature = foldWeldGapPreviewInputSignature();
  if (!foldWeldGapPreviewInputsChanged(liveFoldedPositions, inputSignature)) {
    syncWeldDeclarationUI();
    return;
  }
  if (world.foldWeldGapPreviewPending) {
    world.foldWeldGapPreviewDirty = true;
    return;
  }
  world.foldWeldGapPreviewPending = true;
  world.foldWeldGapPreviewDirty = false;
  const requestId = (world.foldWeldGapPreviewRequestId += 1);
  world.foldWeldGapPreviewPendingRequestId = requestId;
  world.foldWeldGapPreviewRequestedPositions = liveFoldedPositions;
  world.foldWeldGapPreviewInputSignature = inputSignature;
  worker.postMessage({
    type: "foldWeldGapPreview",
    requestId,
    params: readParams(),
	        ...(hasSingle ? { weldEdges: declaration.edgeIds.slice() } : { seamPairs: explicitPairs.map((pair) => explicitWeldPairForWorker(pair)) }),
    ...(liveFoldedPositions ? { liveFoldedPositions } : {}),
  });
  syncWeldDeclarationUI();
}

function handleFoldWeldGapPreview(msg) {
  const msgRequestId = Number(msg?.requestId);
  const pendingRequestId = Number(world.foldWeldGapPreviewPendingRequestId);
  const hasMsgRequestId = Number.isFinite(msgRequestId);
  const hasPendingRequestId = Number.isFinite(pendingRequestId);
  const isPendingResponse = !hasMsgRequestId || !hasPendingRequestId || msgRequestId === pendingRequestId;
  if (!isPendingResponse) return;
  world.foldWeldGapPreviewPending = false;
  world.foldWeldGapPreviewPendingRequestId = null;
  const isCurrentResponse = !hasMsgRequestId || msgRequestId === world.foldWeldGapPreviewRequestId;
  if (isCurrentResponse) {
    world.foldWeldGapPreview = msg?.ok ? msg : { ok: false, message: msg?.message || "gap preview failed" };
  }
  syncWeldDeclarationUI();
  if (world.foldWeldGapPreviewDirty) requestFoldWeldGapPreview();
}

function declareWeldPairFromSelection() {
  const picked = selectedWeldEdges();
  const validity = validateWeldDeclarationEdges(picked);
  const edgeIds = picked.map(foldWeldEdgeDisplayId);
  const selectionIds = picked.map((edge) => String(edge.id));
  resetFoldWeldGapPreview();
  world.foldWeldDeclaration = {
    edgeIds,
    selectionIds,
    valid: validity.valid,
    message: validity.message,
    lengthRelDiff: validity.lengthRelDiff ?? null,
    angleDeg: validity.angleDeg ?? null,
  };
  applyElementStyles();
  drawCreasePattern();
  if (!validity.valid) {
    setFoldWeldStatus(validity.message, "error");
    syncWeldDeclarationUI();
    return false;
  }
  setFoldWeldStatus(`declared ${edgeIds.join(" ↔ ")} — ${validity.message}`, "info");
  requestFoldWeldGapPreview();
  return true;
}

function clearWeldDeclaration(options = {}) {
  world.foldWeldDeclaration = null;
  resetFoldWeldGapPreview();
  clearGroup(weldGuideGroup);
  if (options.clearSelection !== false) deselectAll();
  foldWeldButton?.classList.remove("weldable");
  if (!options.silent) setFoldWeldStatus("", "info");
  applyElementStyles();
  drawCreasePattern();
  syncFoldWeldSelection();
  requestRender("weld-guide-clear");
  return true;
}

// Build a slim state and feed it to the EXISTING low-level real-coords render
// helpers (NOT applyState, which requires the full playground state schema).
// With energy/strain modes off, updateSurface needs only positions+triangles,
// and rebuildLines needs bars+hinges — all carried by the stage message.
// Auto-frame the weld result at a readable 3/4 view (good elevation + current
// zoom). updateBounds() centres the model at the world origin via `root`, so we
// orbit controls.target = origin. Called once per weld (world.foldWeldNeedFrame),
// NOT on every A/B toggle, so a user's manual orbit is preserved after the first look.
function frameFoldWeldResult() {
  const theta = 35 * Math.PI / 180;   // azimuth
  const phi = 66 * Math.PI / 180;     // polar from +Y (≈24° above horizontal)
  const r = Math.max(camera.position.distanceTo(controls.target), 0.5);
  controls.target.set(0, 0, 0);
  camera.position.set(
    r * Math.sin(phi) * Math.cos(theta),
    r * Math.cos(phi),
    r * Math.sin(phi) * Math.sin(theta),
  );
  camera.lookAt(controls.target);
  controls.update();
}

function renderFoldWeldStage(stage) {
  if (!stage || !Array.isArray(stage.positions)) return;
  const st = {
    positions: stage.positions,
    triangles: stage.triangles || [],
    bars: stage.bars || [],
    hinges: stage.hinges || [],
    faceStrain: [],
    selectedNodes: [],
    anchors: [],
  };
  world.foldWeldActive = true;
  world.energyMode = false;
  world.strainMode = false;
  // Do NOT clobber world.state / world.pattern: animate() calls resize() →
  // drawCreasePattern() EVERY frame, which reads world.pattern/world.state. A
  // null pattern or slim state makes it throw, which silently kills the animate
  // rAF chain (frozen canvas). We only need `st` as an argument to the low-level
  // render helpers below — the loaded model's state/pattern stay valid (the CP
  // panel keeps showing the loaded model; the 3D view shows the fold-weld stage).
  clearGroup(nodeGroup);
  world.nodes = [];
  world.nodeBatch = null;
  // Also clear the loaded model's guide markers / pin-axis glyphs (separate
  // scene groups, NOT updated by the helpers below) so they don't linger over
  // the fold-weld geometry. guideGroup lives on `scene` (outside root); the rest
  // live under `root`. Without this the old model's anchor rings stay visible.
  clearGroup(guideGroup);
  clearGroup(pinAxisGroup);
  updateBounds(st.positions);
  rebuildLines(st);
  updateSurface(st);
  updateLinePositions(world.bars, st);
  updateLinePositions(world.hinges, st);
  if (world.foldWeldNeedFrame) {
    world.foldWeldNeedFrame = false;
    frameFoldWeldResult();   // good 3/4 view on the first result, once per weld
  }
  requestRender("fold-weld-stage");
}

function setFoldWeldView(view) {
  if (!world.foldWeld) return;
  const stage = view === "B" ? world.foldWeld.stageB : world.foldWeld.stageA;
  if (!stage) return;
  world.foldWeldView = view;
  foldWeldViewA?.setAttribute("aria-pressed", String(view === "A"));
  foldWeldViewB?.setAttribute("aria-pressed", String(view === "B"));
  renderFoldWeldStage(stage);
}

function updateFoldWeldReadout() {
  const fw = world.foldWeld || {};
  const a = fw.stageA;
  const b = fw.stageB;
  if (a) {
    foldWeldReadout.hidden = false;
    // Seam gap vs part size (bounding diagonal — stable across models). Color caps
    // at amber: a seam that welded should never read red. Genuine weld failure is
    // shown red via stage-B kabsch / converged / status, not by this diagnostic.
    const span = fwPartSpan(a.positions);
    const rel = Number(a.seamMaxGap) / (span || 1);
    const gapKind = Number.isFinite(rel) && rel <= FOLDWELD_SEAM_GREEN ? "ok" : "warn";
    fwSeamGap.textContent = `${fwFmt(a.seamMaxGap)} (${Number.isFinite(rel) ? (rel * 100).toFixed(1) : "—"}% size)`;
    fwApplyValueClass(fwSeamGap, gapKind);
    fwEnergyA.textContent = fwFmtSci(a.energy);
    fwStrainA.textContent = fwFmt(a.maxBarStrain, 5);
    const convA = a.converged !== false;
    fwConvergedA.textContent = convA ? "yes" : "STALL";
    fwApplyValueClass(fwConvergedA, convA ? "ok" : "bad");
  }
  if (b) {
    foldWeldReadoutB.hidden = false;
    fwEnergyB.textContent = fwFmtSci(b.energy);
    fwStrainB.textContent = fwFmt(b.maxBarStrain, 5);
    const k = Number(b.kabschRelVsStatic);
    const kKind = !Number.isFinite(k) ? "bad"
      : k <= FOLDWELD_KABSCH_GREEN ? "ok"
      : k <= FOLDWELD_KABSCH_RED ? "warn" : "bad";
    fwKabsch.textContent = fwFmtSci(k);
    fwApplyValueClass(fwKabsch, kKind);
    const convB = b.converged !== false;
    fwConvergedB.textContent = convB ? "yes" : "STALL";
    fwApplyValueClass(fwConvergedB, convB ? "ok" : "bad");
  }
}

function handleFoldWeldMessage(msg) {
  if (!msg) return;
  if (msg.type === "foldWeldClose:error") {
    foldWeldButton.disabled = false;
    world.foldWeldActive = false; // nothing rendered this run; let relax resume
    setFoldWeldStatus(`STAGE ${msg.stage || "?"} ERROR: ${msg.message || "foldWeldClose failed"}`, "error");
    return;
  }
  if (msg.type === "foldWeldClose:stageA") {
    world.foldWeld = world.foldWeld || {};
    world.foldWeld.stageA = msg;
    foldWeldViewA.disabled = false;
    setFoldWeldView("A");              // show the open "C" first
    updateFoldWeldReadout();
    setFoldWeldStatus("stage A (open fold) ready — welding…", "busy");
    return;
  }
  if (msg.type === "foldWeldClose:stageB") {
    world.foldWeld = world.foldWeld || {};
    world.foldWeld.stageB = msg;
    foldWeldButton.disabled = false;
    foldWeldViewB.disabled = false;
    updateFoldWeldReadout();
    const k = Number(msg.kabschRelVsStatic);
    const explicitTopology = Boolean(msg.explicitTopology);
    // Promote acceptance (2026-07-11, aligned with the worker's material-rest
    // stage-B gate): geometric integrity is judged by BAR STRAIN — the worker
    // already refuses >5% (real stretch). Hinge residual is the maxFaceStrain
    // class of number (crease vs schedule, e.g. a welded cone pulling creases
    // off a 20%-fold schedule reads ~10° while the material is fine at 1%
    // strain) and strict gradTol convergence is a solver nicety — neither is
    // damage, and the promoted model keeps relaxing live after load.
    const residualOk = Number(msg.maxBarStrain ?? Infinity) <= 0.05;
    const parityBad = !explicitTopology && !(k <= FOLDWELD_KABSCH_RED) && !residualOk;
    const convBad = msg.converged === false && !residualOk;
    if (convBad) {
      setFoldWeldStatus("stage B did NOT converge — STALL", "error");
    } else if (parityBad) {
      setFoldWeldStatus(`stage B Kabsch parity ${fwFmtSci(k)} > ${fwFmtSci(FOLDWELD_KABSCH_RED)} — FAIL`, "error");
	        } else if (BROWSER_STORE_MODE && msg.weldProposal) {
      setFoldWeldStatus("stage B accepted — committing stable weld pairs through the document reducer…", "busy");
      commitTopologyWeldThroughStore(msg.weldProposal, msg).catch((error) => {
        console.error("[origami-store] topology weld commit failed", error);
        setFoldWeldStatus(`weld commit failed: ${error?.message || error}`, "error");
        setFoldWeldView("B");
      });
	        } else if (msg.weldedPayload) {
	          clearWeldDeclaration({ silent: true });
	          markSoftSpringDetachAfterWeldLoad();
	          // weld-view fix (NobleEuler, parent ruling msg2951 案A): the worker emits a
      // loadable welded model payload (seam nodes merged via weldPairs, with
      // x_folded_embedding). AUTO-PROMOTE it to a live editable model so the user
      // can keep selecting vertices/edges and setting anchors ON the welded closed
      // structure (Shuto's intent). This leaves the special fold-weld preview mode
      // (foldWeldActive) — which had cleared world.nodes and kept a stale flat
      // pattern, killing 3D picking (symptom 1) — and renders the welded model the
      // normal way (no flat-state fallback in 3D, symptom 2).
      const residualNote = msg.converged === false
        ? `low residual, strict convergence not reached; max residual ${fwFmt(Number(msg.maxResidualDeg), 2)}°`
        : `Kabsch vs static = ${fwFmtSci(k)}`;
      setFoldWeldStatus(`closed ✓  ${residualNote} — welded model is now editable (pick vertices/edges, set anchors). Re-weld or load a model to change it.`, "info");
      promoteWeldedModel(msg.weldedPayload);
	        } else {
	          clearWeldDeclaration({ silent: true });
	          if (world.state?.softSpring?.attached) {
	            detachSoftSprings({ status: "soft spring auto-detached after weld" });
	          }
	          // Back-compat (until the worker weldedPayload emit lands): show the welded
      // (closed) preview. The open (A) view is the PRE-weld state and shows the seam
      // gap, which reads like a defect — especially on compliant models (Kresling
      // stage-A gap ~6% looks open) (parent msg2857). On failure we stay on A (red)
      // so the unclosed seam is visible for diagnosis.
      setFoldWeldStatus(`closed ✓  Kabsch vs static = ${fwFmtSci(k)} — toggle open/closed to inspect`, "info");
      setFoldWeldView("B");
    }
    return;
  }
}

// weld-view fix (NobleEuler): promote a welded closed result to a normal, live,
// EDITABLE model. The worker's msg.weldedPayload is an origami_design_playground_v1
// payload with the seam nodes already merged (UnionFind on weldPairs) and an
// x_folded_embedding (so it loads in the closed pose). Consuming it through the
// EXISTING loadPlaygroundPayload() path means:
//   - world.foldWeldActive is cleared (loadPlaygroundPayload L~1592) → the special
//     fold-weld render/gate path ends; postStep + picking resume normally.
//   - the worker rebuilds world.state/world.pattern/world.nodes for the welded
//     topology → 3D vertex/edge/face picking and anchor toggling work again.
// The fold-weld panel buttons reset; exitFoldWeld()/reloading a preset remains the
// "discard welded, go back" path.
function promoteWeldedModel(payload, options = {}) {
  if (!payload || payload.schema !== "origami_design_playground_v1" || !payload.model) {
    // Defensive: a malformed payload must not strand the UI in the preview mode.
    setFoldWeldStatus("welded payload was malformed — staying on closed preview", "error");
    setFoldWeldView("B");
    return;
  }
  world.foldWeld = null;
  world.foldWeldView = null;
  world.foldWeldNeedFrame = false;
  clearWeldDeclaration({ silent: true });
  foldWeldViewA.disabled = true;
  foldWeldViewB.disabled = true;
  foldWeldViewA.setAttribute("aria-pressed", "false");
  foldWeldViewB.setAttribute("aria-pressed", "false");
  // loadPlaygroundPayload clears foldWeldActive and drives the worker load; the
  // resulting applyState() repopulates nodes/pattern so picking/anchors come back.
  const restoreFold = Number(world.foldWeldRestoreFoldProgress);
  const payloadToLoad = Number.isFinite(restoreFold) ? payloadWithFoldProgress(payload, restoreFold) : payload;
  loadPlaygroundPayload(payloadToLoad, payload.name || "welded model", options);
}

// FROZEN v2: the user picks the weld edges by clicking the crease pattern. UI
// restriction (parent ruling msg2810): role==="boundary" (free ends), exactly 2.
// We send only the 2 edges' canonical node-pairs; the worker derives the node
// correspondence via folded proximity (seam_derive.mjs) — UI does not pair endpoints.
function selectedWeldEdges() {
  return selectedEdgesInfo().filter((e) =>
    e && e.role === "boundary" && Array.isArray(e.canonical) && e.canonical.length === 2);
}

// Shuto設計 (2026-07-07, msg 4250): box-select — the headless/API-testable half
// of the CP shift-drag rubber-band gesture below. Operates in dev-space (stable
// across zoom/pan) rather than screen px, so it works the same from
// playgroundAPI/twin as from the mouse. Selects every edge whose CP midpoint
// falls inside the rect (any role — callers who want boundary-only for weld
// pairing get that for free via selectedWeldEdges() on the result).
function selectEdgesInDevRect(devX0, devY0, devX1, devY1, options = {}) {
  const minX = Math.min(devX0, devX1);
  const maxX = Math.max(devX0, devX1);
  const minY = Math.min(devY0, devY1);
  const maxY = Math.max(devY0, devY1);
  const matched = [];
  for (const edge of world.pattern?.edges || []) {
    const id = edge.selectionId || edge.id;
    const mid = edgeDevMidpoint({ id });
    if (mid[0] >= minX && mid[0] <= maxX && mid[1] >= minY && mid[1] <= maxY) matched.push(id);
  }
  if (!matched.length) return [];
  const add = options.add !== false;
  const nextIds = add ? new Set([...world.selectedIds, ...matched]) : new Set(matched);
  world.selectedIds = nextIds;
  world.selectedId = matched[matched.length - 1];
  syncMoveMenu();
  syncEdgeMenu();
  world.selectionLog.push({ id: world.selectedId, source: "box-select", selection: Array.from(world.selectedIds), ts: new Date().toISOString() });
  if (world.selectionLog.length > 200) world.selectionLog.splice(0, world.selectionLog.length - 200);
  applyElementStyles();
  if (typeof syncDriveEdgeListState === "function") syncDriveEdgeListState();
  publishAgentState();
  dragHint.textContent = `box-select: ${matched.length} edge${matched.length === 1 ? "" : "s"}`;
  updateFoldabilityBadge();
  return matched;
}

function explicitPairEdgeId(edge) {
  if (typeof edge === "string") return edge;
  return String(edge?.edgeId ?? edge?.id ?? "");
}

function explicitWeldPairEdges(pair) {
  if (Array.isArray(pair)) {
    return [explicitPairEdgeId(pair[0]) || String(pair[0]), explicitPairEdgeId(pair[1]) || String(pair[1])];
  }
  if (pair && typeof pair === "object") {
    const edges = pair.edges || pair.edgeIds || [pair.edgeA, pair.edgeB];
    if (Array.isArray(edges) && edges.length >= 2) return [String(edges[0]), String(edges[1])];
  }
  return ["", ""];
}

function normalizeExplicitWeldPair(pair) {
  const edges = explicitWeldPairEdges(pair);
  const meta = Array.isArray(pair) ? pair[2] : pair;
  return {
    edges,
    flipped: Boolean(meta?.flipped),
    orientationSource: meta?.orientationSource || "manual",
  };
}

function explicitWeldPairForWorker(pair) {
  const { edges } = normalizeExplicitWeldPair(pair);
  return edges.slice(0, 2);
}

function edgeEndpointRows(edgeId) {
  const edge = selectionEdge(edgeId);
  const vertices = Array.isArray(edge?.vertices) ? edge.vertices.map(String) : [];
  if (!edge || vertices.length < 2) return null;
  const nodes = vertices.map((id) => world.pattern?.nodeById.get(String(id)));
  if (!nodes[0] || !nodes[1]) return null;
  const canonical = Array.isArray(edge.canonical) && edge.canonical.length >= 2
    ? edge.canonical.map((value) => Number(value))
    : nodes.map((node) => Number(node.canonical_index ?? node.original_index));
  if (!canonical.every((value) => Number.isInteger(value) && value >= 0)) return null;
  return { edge, vertices, nodes, canonical };
}

function signedArea2(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function devSegmentsCross(a, b, c, d) {
  const abC = signedArea2(a, b, c);
  const abD = signedArea2(a, b, d);
  const cdA = signedArea2(c, d, a);
  const cdB = signedArea2(c, d, b);
  return (abC * abD < 0) && (cdA * cdB < 0);
}

function weldPairFlipScore(edgeAId, edgeBId, flipped) {
  const a = edgeEndpointRows(edgeAId);
  const b = edgeEndpointRows(edgeBId);
  if (!a || !b) return { crosses: true, length: Infinity };
  const ad = a.nodes.map((node) => node.dev);
  const bd = b.nodes.map((node) => node.dev);
  const map = flipped ? [[0, 1], [1, 0]] : [[0, 0], [1, 1]];
  const length = map.reduce((sum, [ai, bi]) => {
    const pa = ad[ai];
    const pb = bd[bi];
    return sum + Math.hypot(Number(pb[0]) - Number(pa[0]), Number(pb[1]) - Number(pa[1]));
  }, 0);
  return {
    crosses: devSegmentsCross(ad[map[0][0]], bd[map[0][1]], ad[map[1][0]], bd[map[1][1]]),
    length,
  };
}

function autoWeldPairFlipped(edgeAId, edgeBId) {
  const direct = weldPairFlipScore(edgeAId, edgeBId, false);
  const flipped = weldPairFlipScore(edgeAId, edgeBId, true);
  if (direct.crosses !== flipped.crosses) return !flipped.crosses;
  return flipped.length + 1.0e-9 < direct.length;
}

// Decide endpoint correspondence from LIVE 3D coordinates, not the flat/dev
// layout. A tube seam's two edges sit on opposite flat sides, so a flat
// crossing/length test mispredicts which endpoints physically meet once the
// sheet is folded/gap-closed — that flat auto-flip is exactly what twisted
// the waterbomb seam into a crumple (regression 2026-07-08). Here we pick
// direct (A0-B0, A1-B1) vs flipped (A0-B1, A1-B0) by minimum 3D endpoint
// distance in world.positions (post gap-close), matching what the worker's
// 3D nearest-node merge does implicitly. Returns true=flip / false=direct,
// or null when 3D coords aren't resolvable (caller falls back to direct).
function weldPairEndpointFlip3D(edgeAId, edgeBId) {
  const a = edgeEndpointRows(edgeAId);
  const b = edgeEndpointRows(edgeBId);
  const pos = world.positions;
  if (!a || !b || !pos || pos.length < 3) return null;
  const p3 = (idx) => {
    const o = 3 * idx;
    if (!Number.isInteger(idx) || idx < 0 || o + 2 >= pos.length) return null;
    return [Number(pos[o]) || 0, Number(pos[o + 1]) || 0, Number(pos[o + 2]) || 0];
  };
  const A = a.canonical.map(p3);
  const B = b.canonical.map(p3);
  if (A.some((pt) => !pt) || B.some((pt) => !pt)) return null;
  const dist = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
  const direct = dist(A[0], B[0]) + dist(A[1], B[1]);
  const flip = dist(A[0], B[1]) + dist(A[1], B[0]);
  return flip + 1.0e-9 < direct;
}

function makeExplicitWeldPair(edgeA, edgeB, options = {}) {
  const cleanA = explicitPairEdgeId(edgeA);
  const cleanB = explicitPairEdgeId(edgeB);
  // "auto" => resolve endpoint correspondence from live 3D proximity (see
  // weldPairEndpointFlip3D). Any other value is an explicit manual boolean.
  let flipped;
  let orientationSource = "manual";
  if (options.flipped === "auto") {
    const auto = weldPairEndpointFlip3D(cleanA, cleanB);
    flipped = Boolean(auto);
    orientationSource = auto === null ? "manual" : "auto3d";
  } else {
    flipped = Boolean(options.flipped);
  }
  return {
    edges: [cleanA, cleanB],
    flipped,
    orientationSource,
  };
}

function explicitWeldPairEndpointRows(pair) {
  const normalized = normalizeExplicitWeldPair(pair);
  const edgeA = edgeEndpointRows(normalized.edges[0]);
  const edgeB = edgeEndpointRows(normalized.edges[1]);
  if (!edgeA || !edgeB) return [];
  let map = normalized.flipped ? [[0, 1], [1, 0]] : [[0, 0], [1, 1]];
  // Pinch pair (edges share one vertex): the correspondence is topologically
  // forced — shared↔shared, free↔free — regardless of flip state. Guessing it
  // from listing order anchored the soft springs to each edge's OWN endpoints
  // (rest ≈ edge length = "contract the blade edge onto itself") on the
  // 2026-07-11 earwig slit session; only the slit whose shared vertex happened
  // to be listed first on both edges got a working thread.
  const shared = [];
  for (let ai = 0; ai < 2; ai += 1) {
    for (let bi = 0; bi < 2; bi += 1) {
      if (Number(edgeA.canonical[ai]) === Number(edgeB.canonical[bi])) shared.push([ai, bi]);
    }
  }
  if (shared.length === 1) {
    const [sa, sb] = shared[0];
    map = [[sa, sb], [1 - sa, 1 - sb]];
  }
  return map.map(([ai, bi], endpointIndex) => ({
    endpointIndex,
    aIndex: ai,
    bIndex: bi,
    nodeA: edgeA.vertices[ai],
    nodeB: edgeB.vertices[bi],
    canonicalA: edgeA.canonical[ai],
    canonicalB: edgeB.canonical[bi],
    devA: edgeA.nodes[ai].dev,
    devB: edgeB.nodes[bi].dev,
  }));
}

function explicitWeldPairDetails(pair, index = null) {
  const normalized = normalizeExplicitWeldPair(pair);
  const validity = explicitWeldPairValidity(normalized.edges);
  const endpoints = explicitWeldPairEndpointRows(normalized);
  return {
    index,
    edges: normalized.edges.slice(),
    flipped: normalized.flipped,
    orientationSource: normalized.orientationSource,
    valid: validity.valid,
    message: validity.message,
    angleDeg: validity.angleDeg ?? null,
    lengthRelDiff: validity.lengthRelDiff ?? null,
    endpointPairs: endpoints.map((row) => [row.nodeA, row.nodeB]),
    canonicalEndpointPairs: endpoints.map((row) => [row.canonicalA, row.canonicalB]),
  };
}

function explicitWeldPairDetailsList() {
  return (world.foldWeldExplicitPairs || []).map((pair, index) => explicitWeldPairDetails(pair, index));
}

function edgeDevMidpoint(edgeInfo) {
  const edge = selectionEdge(edgeInfo?.id) || selectionEdge(edgeInfo?.edgeId);
  const ids = Array.isArray(edge?.vertices) ? edge.vertices : [];
  const a = ids.length > 0 ? world.pattern?.nodeById.get(ids[0]) : null;
  const b = ids.length > 1 ? world.pattern?.nodeById.get(ids[1]) : null;
  const ad = Array.isArray(a?.dev) ? a.dev : [0, 0];
  const bd = Array.isArray(b?.dev) ? b.dev : [0, 0];
  return [(Number(ad[0]) + Number(bd[0])) * 0.5, (Number(ad[1]) + Number(bd[1])) * 0.5];
}

function sortEdgeGroupInPatternOrder(group) {
  const rows = group.map((edge) => ({ edge, mid: edgeDevMidpoint(edge) }));
  const xs = rows.map((row) => row.mid[0]);
  const ys = rows.map((row) => row.mid[1]);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  const axis = spanX >= spanY ? 0 : 1;
  rows.sort((left, right) => {
    const delta = left.mid[axis] - right.mid[axis];
    if (Math.abs(delta) > 1.0e-9) return delta;
    return explicitPairEdgeId(left.edge).localeCompare(explicitPairEdgeId(right.edge));
  });
  return rows.map((row) => row.edge);
}

// Estimate how many independent seams a loaded model declares, from the
// interaction_hints.fold_weld_close metadata shipped in its JSON (see e.g.
// data/playground_tri_prism_3x2.json: expected_edge_pairs has one entry per
// seam). Returns null when the model doesn't carry this metadata (unknown —
// callers should treat that as "show the tool", not "hide it").
function estimatedSeamCount(model) {
  const hints = model?.interaction_hints?.fold_weld_close;
  if (!hints) return null;
  if (Array.isArray(hints.expected_edge_pairs) && hints.expected_edge_pairs.length > 0) {
    return hints.expected_edge_pairs.length;
  }
  if (Array.isArray(hints.default_seam_pairs) && hints.default_seam_pairs.length > 0) {
    return hints.default_seam_pairs.length;
  }
  if (Array.isArray(hints.default_weld_edges) && hints.default_weld_edges.length > 0) {
    return 1;
  }
  return null;
}

// The multi-pair "Explicit" batch tool only earns its keep on 2+-seam models —
// a single declare/weld cycle covers everything else. Unknown models (no
// fold_weld_close hints) default to shown, so this never hides functionality
// on a model we can't positively classify.
function updateFoldWeldExplicitVisibility(model) {
  if (!foldWeldExplicitRow) return;
  const seams = estimatedSeamCount(model);
  foldWeldExplicitRow.hidden = seams !== null && seams < 2;
}

// Shuto設計 (2026-07-07, msg 4250): recomputed fresh from current CP geometry
// rather than stored at propose-time, so the validity shown always matches the
// pair's CURRENT edges (no stale cache to fall out of sync after an undo/edit).
function explicitWeldPairValidity(pair) {
  const [edgeAId, edgeBId] = explicitWeldPairEdges(pair);
  const edgeA = selectionEdge(edgeAId);
  const edgeB = selectionEdge(edgeBId);
  if (!edgeA || !edgeB) return { valid: false, message: "edge not found" };
  return validateWeldDeclarationEdges([edgeA, edgeB]);
}

// Shuto実機dogfood (msg 4382): the old textContent blob had no way to remove a single
// targeted pair (undo=pop last, clear=wipe all) and wasn't interactive at all. Each
// pair is now a real DOM row (data-pair-index) with its own ✕ button, and hovering a
// row sets world.foldWeldHoverPairIndex so drawCreasePatternBody's explicit-pair
// overlay (below) can highlight that pair's two edges + connector and dim the rest.
function renderExplicitWeldPairs() {
  const pairs = Array.isArray(world.foldWeldExplicitPairs) ? world.foldWeldExplicitPairs : [];
  const canEditPairs = pairs.length > 0 && !world.pending && !world.foldWeldActive;
  if (foldWeldPairList) {
    foldWeldPairList.innerHTML = "";
    if (!pairs.length) {
      foldWeldPairList.textContent = "no explicit pairs";
    } else {
      for (const [index, pair] of pairs.entries()) {
        const normalized = normalizeExplicitWeldPair(pair);
        const validity = explicitWeldPairValidity(pair);
        const row = document.createElement("div");
        row.className = "fw-pair-row";
        row.dataset.pairIndex = String(index);
        row.classList.toggle("invalid", !validity.valid);
        const label = document.createElement("span");
        label.className = "fw-pair-row-label";
        label.textContent = `${index + 1}. ${displayId(normalized.edges[0])} -> ${displayId(normalized.edges[1])}${normalized.flipped ? " · flip" : ""} ${validity.valid ? "✓" : "⚠"}`;
        if (!validity.valid) label.title = validity.message || "mismatch, review";
        const flip = document.createElement("button");
        flip.type = "button";
        flip.className = "fw-pair-action fw-pair-flip";
        flip.textContent = "flip";
        flip.title = `Flip endpoint pairing for pair ${index + 1}`;
        flip.setAttribute("aria-label", `Flip endpoint pairing for pair ${index + 1}: ${displayId(normalized.edges[0])} -> ${displayId(normalized.edges[1])}`);
        flip.setAttribute("aria-pressed", String(normalized.flipped));
        // Pair orientation is declaration metadata, not solver state. During a
        // relax step both the human button and API enqueue the same flip and the
        // next applyState drains it in the pending=false synchronization window.
        flip.disabled = Boolean(world.foldWeldActive);
        flip.addEventListener("click", (event) => {
          event.stopPropagation();
          flipWeldPair(index);
        });
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "fw-pair-action fw-pair-remove";
        remove.textContent = "✕";
        remove.title = `Remove pair ${index + 1}`;
        remove.setAttribute("aria-label", `Remove pair ${index + 1}: ${displayId(normalized.edges[0])} -> ${displayId(normalized.edges[1])}`);
        remove.disabled = Boolean(world.pending) || Boolean(world.foldWeldActive);
        remove.addEventListener("click", (event) => {
          event.stopPropagation();
          removeExplicitWeldPair(index);
        });
        row.addEventListener("pointerenter", () => setFoldWeldHoverPairIndex(index));
        row.addEventListener("pointerleave", () => setFoldWeldHoverPairIndex(null));
        row.append(label, flip, remove);
        foldWeldPairList.appendChild(row);
      }
    }
  }
  const picked = selectedWeldEdges();
  const canAdd = picked.length === 2 && !world.pending && !world.foldWeldActive;
  const canPairInOrder = picked.length >= 2 && picked.length % 2 === 0 && !world.pending && !world.foldWeldActive;
  const canPropose = canPairInOrder;
  if (foldWeldAddPair) foldWeldAddPair.disabled = !canAdd;
  if (foldWeldPairOrder) foldWeldPairOrder.disabled = !canPairInOrder;
  if (foldWeldPairClicks) foldWeldPairClicks.disabled = !canPairInOrder;
  if (foldWeldProposePairs) foldWeldProposePairs.disabled = !canPropose;
  if (foldWeldUndoPair) foldWeldUndoPair.disabled = !canEditPairs;
  if (foldWeldClearPairs) foldWeldClearPairs.disabled = !canEditPairs;
  if (foldWeldExplicitButton) foldWeldExplicitButton.disabled = !canEditPairs;
  drawCreasePattern();
}

// msg 4382: single source of truth for the hover<->CP link — row hover (above) and,
// if a matching CP edge is later wired to reverse-highlight, both funnel through here
// so drawCreasePatternBody only ever reads world.foldWeldHoverPairIndex.
function setFoldWeldHoverPairIndex(index) {
  const next = Number.isInteger(index) ? index : null;
  if (world.foldWeldHoverPairIndex === next) return;
  world.foldWeldHoverPairIndex = next;
  if (foldWeldPairList) {
    for (const row of foldWeldPairList.querySelectorAll(".fw-pair-row")) {
      row.classList.toggle("hovered", Number(row.dataset.pairIndex) === next);
    }
  }
  drawCreasePattern();
}

// msg 4382: index-targeted removal (undoExplicitWeldPair only pops the last one).
// Mirrors undoExplicitWeldPair's/clearExplicitWeldPairs' post-mutation housekeeping
// exactly (reset gap preview, re-render, re-request preview or fall back to
// syncWeldDeclarationUI, drop seamProposalApplied once the list is empty — msg 4352).
function removeExplicitWeldPair(index) {
  const pairs = Array.isArray(world.foldWeldExplicitPairs) ? world.foldWeldExplicitPairs : [];
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= pairs.length) {
    setFoldWeldStatus(`no pair at index ${index}`, "error");
    return false;
  }
  if (world.pending || world.foldWeldActive) {
    setFoldWeldStatus("busy or in fold-weld view — try again in a moment", "busy");
    return false;
  }
  const [removedA, removedB] = explicitWeldPairEdges(pairs[i]);
  world.foldWeldExplicitPairs = [...pairs.slice(0, i), ...pairs.slice(i + 1)];
  if (world.foldWeldExplicitPairs.length === 0) world.seamProposalApplied = false; // msg 4352
  if (world.foldWeldHoverPairIndex === i) world.foldWeldHoverPairIndex = null;
  resetFoldWeldGapPreview();
  renderExplicitWeldPairs();
  if (world.foldWeldExplicitPairs.length > 0) requestFoldWeldGapPreview();
  else syncWeldDeclarationUI();
  setFoldWeldStatus(`removed pair ${i + 1}: ${displayId(removedA)} -> ${displayId(removedB)}`, "info");
  return true;
}

function commitWeldPairFlip(index) {
  const pairs = Array.isArray(world.foldWeldExplicitPairs) ? world.foldWeldExplicitPairs : [];
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= pairs.length) {
    setFoldWeldStatus(`no pair at index ${index}`, "error");
    return null;
  }
  const normalized = normalizeExplicitWeldPair(pairs[i]);
  const next = {
    ...normalized,
    flipped: !normalized.flipped,
    orientationSource: "manual",
  };
  world.foldWeldExplicitPairs = pairs.map((pair, pairIndex) => (pairIndex === i ? next : pair));
  resetFoldWeldGapPreview();
  renderExplicitWeldPairs();
  requestFoldWeldGapPreview();
  const details = explicitWeldPairDetails(next, i);
  setFoldWeldStatus(`pair ${i + 1} endpoint pairing ${next.flipped ? "flipped" : "direct"}`, "info");
  return details;
}

function drainQueuedWeldPairFlips() {
  const queue = Array.isArray(world.queuedWeldPairFlips) ? world.queuedWeldPairFlips.splice(0) : [];
  for (const queued of queue) {
    try {
      queued.resolve(world.foldWeldActive ? null : commitWeldPairFlip(queued.index));
    } catch (error) {
      queued.reject(error);
    }
  }
}

async function flipWeldPair(index) {
  const pairs = Array.isArray(world.foldWeldExplicitPairs) ? world.foldWeldExplicitPairs : [];
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= pairs.length) {
    setFoldWeldStatus(`no pair at index ${index}`, "error");
    return null;
  }
  if (world.foldWeldActive) {
    setFoldWeldStatus("exit fold-weld preview before editing pair orientation", "busy");
    return null;
  }
  if (!world.pending) return commitWeldPairFlip(i);
  setFoldWeldStatus("queued pair flip (relaxing…)", "busy");
  return new Promise((resolve, reject) => {
    if (!Array.isArray(world.queuedWeldPairFlips)) world.queuedWeldPairFlips = [];
    world.queuedWeldPairFlips.push({ index: i, resolve, reject });
  });
}

function addExplicitWeldPairFromSelection() {
  const picked = selectedWeldEdges();
  if (picked.length !== 2) {
    setFoldWeldStatus("select exactly 2 boundary edges, then add selected pair", "error");
    return false;
  }
  const pair = makeExplicitWeldPair(picked[0], picked[1], { flipped: "auto" });
  world.foldWeldExplicitPairs.push(pair);
  resetFoldWeldGapPreview();
  renderExplicitWeldPairs();
  requestFoldWeldGapPreview();
  setFoldWeldStatus(`added explicit pair ${pair.edges[0]} -> ${pair.edges[1]}${pair.flipped ? " (flipped)" : ""}`, "info");
  return true;
}

// Shuto設計 (2026-07-07, live): "declare mode" — draw a line from one boundary
// edge's CP midpoint directly to another's to declare that pair, instead of
// select-edge-A, select-edge-B, click "add selected pair". Same underlying
// state (foldWeldExplicitPairs) as addExplicitWeldPairFromSelection, just a
// more direct manual authoring gesture for the "候補が違う" fallback path.
function addExplicitWeldPairEdgeIds(idA, idB) {
  const edgeA = selectionEdge(idA);
  const edgeB = selectionEdge(idB);
  if (!edgeA || !edgeB || edgeA.role !== "boundary" || edgeB.role !== "boundary") {
    setFoldWeldStatus("connect two boundary edges to declare a pair", "error");
    return false;
  }
  const cleanA = explicitPairEdgeId(edgeA);
  const cleanB = explicitPairEdgeId(edgeB);
  if (cleanA === cleanB) {
    setFoldWeldStatus("can't pair an edge with itself", "error");
    return false;
  }
  const pair = makeExplicitWeldPair(cleanA, cleanB, { flipped: "auto" });
  world.foldWeldExplicitPairs.push(pair);
  resetFoldWeldGapPreview();
  renderExplicitWeldPairs();
  requestFoldWeldGapPreview();
  const validity = explicitWeldPairValidity(pair);
  setFoldWeldStatus(`declared pair ${cleanA} -> ${cleanB}${pair.flipped ? " (flipped)" : ""}${validity.valid ? "" : " — mismatch, review"}`, validity.valid ? "info" : "error");
  return true;
}

function pairSelectedWeldEdgesInOrder() {
  const picked = selectedWeldEdges();
  if (picked.length < 2 || picked.length % 2 !== 0) {
    setFoldWeldStatus("select two equal boundary-edge groups, then pair selection in order", "error");
    return false;
  }
  const half = picked.length / 2;
  const groupA = sortEdgeGroupInPatternOrder(picked.slice(0, half));
  const groupB = sortEdgeGroupInPatternOrder(picked.slice(half));
  world.foldWeldExplicitPairs = groupA.map((edge, index) => makeExplicitWeldPair(edge, groupB[index], { flipped: "auto" }));
  world.foldWeldExplicitPairsIndependent = false;
  resetFoldWeldGapPreview();
  renderExplicitWeldPairs();
  requestFoldWeldGapPreview();
  setFoldWeldStatus(`paired ${world.foldWeldExplicitPairs.length} explicit edge pairs in order`, "info");
  return true;
}

// Shuto要望 (2026-07-11): pair the selection by CLICK order — 1st↔2nd, 3rd↔4th, …
// pairSelectedWeldEdgesInOrder above means "select all of side A, then all of
// side B" (two halves of one straight seam); this one is the natural gesture for
// many INDEPENDENT small seams — e.g. the earwig diffuser's 13 cut slits, where
// each pair is two adjacent boundary edges sharing the hub vertex (pinch weld).
// Click order is authoritative (world.selectedIds is insertion-ordered; the CP
// shows #n chips). The pairs are marked independent so weldExplicitPairs() sends
// them as seamPairs (per-pair folded-proximity derivation, pinch-aware) instead
// of the chain-based explicitEdgePairs resolver, which requires one contiguous
// boundary chain and would refuse disjoint slits.
function pairSelectedWeldEdgesConsecutive() {
  const picked = selectedWeldEdges();
  if (picked.length < 2 || picked.length % 2 !== 0) {
    setFoldWeldStatus("select an even number (2+) of boundary edges, then pair clicks (1-2, 3-4, …)", "error");
    return false;
  }
  const pairs = [];
  for (let i = 0; i + 1 < picked.length; i += 2) pairs.push(makeExplicitWeldPair(picked[i], picked[i + 1], { flipped: "auto" }));
  world.foldWeldExplicitPairs = pairs;
  world.foldWeldExplicitPairsIndependent = true;
  resetFoldWeldGapPreview();
  renderExplicitWeldPairs();
  requestFoldWeldGapPreview();
  setFoldWeldStatus(`paired ${pairs.length} pair${pairs.length === 1 ? "" : "s"} by click order (1-2, 3-4, …) — each welds as an independent seam`, "info");
  return true;
}

// CoralOstwald修正 (2026-07-07, msg 4259/4261), ground-truthed against Shuto's
// manual waterbomb weld (7 seams: e_517..e_523 <-> e_494..e_488, reversed order).
// Two earlier attempts failed:
//  - local edge-to-edge angle "runs": waterbomb's TOP/BOTTOM rim edges (the ones
//    that must NOT be welded — they're the open tube mouths) individually zigzag,
//    fragmenting into spurious tiny runs.
//  - a bare distance floor on the per-edge greedy matcher: found the correct 7
//    left<->right pairs but ALSO found 7 more valid-looking top<->bottom pairs
//    (a rectangular tessellation's top and bottom rims can be mirror images of
//    each other too — far apart, antiparallel, equal length — so "far + parallel
//    + equal length" alone doesn't distinguish a real seam from a coincidentally
//    symmetric opposite rim).
// The actual distinguishing feature (confirmed against the raw file): waterbomb's
// LEFT seam edges (e_517-523) are ALL at x=-221.668 EXACTLY — a single straight
// line — same for the right seam at x=5328.44. The top/bottom RIMS are NOT
// collinear (each rim's edges zigzag through the tessellation's teeth) even
// though their overall/aggregate direction reads as "roughly horizontal". So:
// cluster boundary edges by the LINE each one lies on — (direction angle mod
// 180°, perpendicular offset from origin) — before ever comparing edge-to-edge.
// A real seam is a genuinely straight boundary run and clusters into one tight
// group regardless of what the OTHER sides are doing; a zigzag rim can't fake
// that (its own edges land in many different offset buckets, not one).
function edgeLineSignature(edge) {
  const v = foldWeldEdgeDevVector({ id: explicitPairEdgeId(edge) });
  if (!v) return null;
  let angle = (Math.atan2(v[1], v[0]) * 180) / Math.PI;
  angle = ((angle % 180) + 180) % 180; // orientation only, not direction sense
  const mid = edgeDevMidpoint({ id: explicitPairEdgeId(edge) });
  const rad = (angle * Math.PI) / 180;
  const nx = -Math.sin(rad);
  const ny = Math.cos(rad);
  return { angle, offset: mid[0] * nx + mid[1] * ny };
}

function clusterCollinearBoundaryEdges(edges, diagonal, angleTolDeg = 4) {
  const offsetTol = Math.max(diagonal * 0.01, 1e-6);
  const groups = []; // { angle, offset, edges: [] }
  for (const edge of edges) {
    const sig = edgeLineSignature(edge);
    if (!sig) continue;
    const group = groups.find((g) => {
      const angleDelta = Math.min(Math.abs(sig.angle - g.angle), 180 - Math.abs(sig.angle - g.angle));
      return angleDelta <= angleTolDeg && Math.abs(sig.offset - g.offset) <= offsetTol;
    });
    if (group) group.edges.push(edge);
    else groups.push({ angle: sig.angle, offset: sig.offset, edges: [edge] });
  }
  return groups.map((g) => g.edges);
}

function boundaryGroupScore(groupA, groupB) {
  const lenA = groupA.reduce((sum, e) => sum + foldWeldEdgeDevLength({ id: explicitPairEdgeId(e) }), 0);
  const lenB = groupB.reduce((sum, e) => sum + foldWeldEdgeDevLength({ id: explicitPairEdgeId(e) }), 0);
  const lengthRelDiff = Math.abs(lenA - lenB) / Math.max(lenA, lenB, 1e-9);
  const midA = groupA.reduce((acc, e) => { const m = edgeDevMidpoint({ id: explicitPairEdgeId(e) }); return [acc[0] + m[0], acc[1] + m[1]]; }, [0, 0]).map((v) => v / groupA.length);
  const midB = groupB.reduce((acc, e) => { const m = edgeDevMidpoint({ id: explicitPairEdgeId(e) }); return [acc[0] + m[0], acc[1] + m[1]]; }, [0, 0]).map((v) => v / groupB.length);
  const distance = Math.hypot(midB[0] - midA[0], midB[1] - midA[1]);
  return { lengthRelDiff, distance, sameCount: groupA.length === groupB.length, score: lengthRelDiff };
}

function proposeWeldPairsFromSelection() {
  const picked = selectedWeldEdges();
  if (picked.length < 2 || picked.length % 2 !== 0) {
    setFoldWeldStatus("select an even number (2+) of boundary edges to propose pairs", "error");
    return [];
  }
  const mids = picked.map((edge) => edgeDevMidpoint({ id: explicitPairEdgeId(edge) }));
  const xs = mids.map((m) => m[0]);
  const ys = mids.map((m) => m[1]);
  const diagonal = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const minDistance = diagonal * 0.25;
  let groups = clusterCollinearBoundaryEdges(picked, diagonal);
  const proposals = [];
  // Shuto ground truth (msg 4261): waterbomb's rectangular boundary has FOUR
  // genuinely straight sides (bottom/top rims AND left/right seam are all
  // individually collinear) — left<->right (7 pairs) is the real seam, but
  // top<->bottom is EQUALLY "valid" by every boundary-shape criterion (equal
  // count, equal length, antiparallel, far apart). Boundary shape alone can't
  // tell "this is the seam you meant" from "this happens to be a symmetric
  // opposite rim" here. Break the tie by TOTAL SEAM LENGTH, shortest-first: once
  // one seam is accepted, reject any further candidate whose total length is
  // more than 2x the first-accepted one's (a real second independent seam on a
  // different part of the model, like tri_prism_3x2's second seam, is
  // comparable scale to the first; a same-model alternate-axis "fake" seam
  // tends to be dramatically longer/shorter — waterbomb's rejected top<->bottom
  // candidate is ~2.2x its accepted left<->right seam's length).
  let acceptedSeamLength = null;
  while (groups.length >= 2) {
    let best = null;
    for (let i = 0; i < groups.length; i += 1) {
      for (let j = i + 1; j < groups.length; j += 1) {
        if (!groups[i].length || !groups[j].length || groups[i].length !== groups[j].length) continue;
        const scored = boundaryGroupScore(groups[i], groups[j]);
        if (scored.lengthRelDiff > 0.05 || scored.distance < minDistance) continue;
        const seamLength = groups[i].reduce((sum, e) => sum + foldWeldEdgeDevLength({ id: explicitPairEdgeId(e) }), 0);
        const better = !best || seamLength < best.seamLength - 1e-6;
        if (better) best = { i, j, scored, seamLength };
      }
    }
    if (!best) break;
    if (acceptedSeamLength !== null && best.seamLength > acceptedSeamLength * 2) break;
    acceptedSeamLength = acceptedSeamLength === null ? best.seamLength : acceptedSeamLength;
    const groupA = sortEdgeGroupInPatternOrder(groups[best.i]);
    const groupB = sortEdgeGroupInPatternOrder(groups[best.j]);
    groupA.forEach((edgeA, index) => {
      const edgeB = groupB[index];
      const pair = makeExplicitWeldPair(edgeA, edgeB, { flipped: "auto" });
      const validity = validateWeldDeclarationEdges([edgeA, edgeB]);
      proposals.push({ pair: pair.edges.slice(), flipped: pair.flipped, orientationSource: pair.orientationSource, valid: validity.valid, message: validity.message });
    });
    groups = groups.filter((_, index) => index !== best.i && index !== best.j);
  }
  const usedEdgeIds = new Set(proposals.flatMap((row) => row.pair));
  const leftoverCount = picked.filter((edge) => !usedEdgeIds.has(explicitPairEdgeId(edge))).length;
  world.foldWeldExplicitPairs = proposals.map((row) => ({
    edges: row.pair.slice(),
    flipped: Boolean(row.flipped),
    orientationSource: row.orientationSource || "manual",
  }));
  world.foldWeldExplicitPairsIndependent = false;
  resetFoldWeldGapPreview();
  renderExplicitWeldPairs();
  requestFoldWeldGapPreview();
  const invalidCount = proposals.filter((row) => !row.valid).length;
  const leftoverNote = leftoverCount ? ` (${leftoverCount} selected edges aren't part of a matched straight seam — left out, not forced into a pair)` : "";
  setFoldWeldStatus(
    (invalidCount
      ? `proposed ${proposals.length} pairs — ${invalidCount} look mismatched, review before welding`
      : `proposed ${proposals.length} pairs, all look compatible`) + leftoverNote,
    invalidCount ? "error" : "info",
  );
  return proposals;
}

function declaredWeldBoundaryEdgeIds() {
  const declaration = world.foldWeldDeclaration;
  if (declaration) return declaration.edgeIds.slice();
  return Array.from(new Set((world.foldWeldExplicitPairs || []).flatMap((pair) => explicitWeldPairEdges(pair))));
}

function internalCreaseDevRows() {
  const edges = world.pattern?.edges || [];
  const rows = [];
  for (const edge of edges) {
    const role = edge.role || edgeRole(edge.assignment || "U");
    if (role !== "crease") continue;
    if (edge.assignment !== "M" && edge.assignment !== "V") continue;
    const target = Number(edge.target_fold_angle_deg || 0);
    if (!Number.isFinite(target) || Math.abs(target) <= 1.0e-6) continue;
    const dir = foldWeldEdgeDevVector({ id: edge.id });
    if (!dir) continue;
    const len = Math.hypot(dir[0], dir[1]);
    if (len <= 1.0e-9) continue;
    rows.push({ edge, dir: [dir[0] / len, dir[1] / len], target, mid: edgeDevMidpoint({ id: edge.id }) });
  }
  return rows;
}

// Match one boundary edge to the single NEAREST parallel internal M/V crease (the crease it
// continues), by dev-space midpoint distance among |cos|>=0.94 parallels. Returns that crease's
// row + distance, or null.
function nearestParallelInternalCrease(boundaryEdgeId, internalRows) {
  const dir = foldWeldEdgeDevVector({ id: boundaryEdgeId });
  const len = dir ? Math.hypot(dir[0], dir[1]) : 0;
  if (!dir || len <= 1.0e-9) return null;
  const unit = [dir[0] / len, dir[1] / len];
  const mid = edgeDevMidpoint({ id: boundaryEdgeId });
  let best = null;
  for (const row of internalRows) {
    const cos = Math.abs(unit[0] * row.dir[0] + unit[1] * row.dir[1]);
    if (cos < 0.94) continue; // must be parallel
    const dist = Math.hypot(row.mid[0] - mid[0], row.mid[1] - mid[1]);
    if (!best || dist < best.dist) best = { row, dist, cos };
  }
  return best;
}

// Shuto要望 (2026-07-09, root-cause fix of "propose seam M/V が かなり間違っている"):
// the OLD version took the MAJORITY M/V among ALL parallel internal creases. On a Miura the
// parallel creases ALTERNATE M/V, so the majority is meaningless and every seam edge collapsed
// to one assignment. NEW: each boundary edge inherits the M/V of the single NEAREST parallel
// internal crease — the crease it continues — so an alternating pattern proposes alternating
// seams. And we assign only ONE side per weld pair (the closer-matched edge): the weld merges
// the pair into one crease, so one assignment suffices and this avoids the both-sides tie in
// the worker's directCpSeamTargetFromEdges (verified 2026-07-09: it majority-votes across a
// pair's edges, so a single assigned side wins cleanly while two conflicting sides are a
// non-deterministic 1-1 tie). ⚠ PHASE: this inherits the nearest crease's M/V DIRECTLY (same,
// not alternated). If a real seam wants the opposite phase, the manual Set M/V tool overrides
// per-edge; the direct-inherit choice is the single line to flip below if verification shows
// the seam should be the opposite of its nearest neighbour.
function proposeSeamPatternContinuation(edgeIds = null) {
  const pattern = world.pattern;
  if (!pattern) throw new Error("proposeSeamPatternContinuation requires a loaded crease pattern");
  const explicitPairs = Array.isArray(world.foldWeldExplicitPairs) ? world.foldWeldExplicitPairs : [];
  if (!explicitPairs.length) {
    throw new Error(
      "proposeSeamPatternContinuation: no boundary edges are declared in the explicit topology weld list; "
      + "call addExplicitWeldPair() first (declareWeldPair() only starts the live 3D gap preview)",
    );
  }
  const internalRows = internalCreaseDevRows();
  const filterSet = edgeIds && edgeIds.length ? new Set(edgeIds.map(String)) : null;
  const proposals = [];
  const unresolved = [];
  let matchedPairs = 0;
  for (const pair of explicitPairs) {
    const pairEdgeIds = explicitWeldPairEdges(pair).map(String).filter(Boolean);
    if (filterSet && !pairEdgeIds.some((id) => filterSet.has(id))) continue;
    matchedPairs += 1;
    const cands = [];
    for (const eid of pairEdgeIds) {
      const be = pattern.edgeById?.get(eid) || (pattern.edges || []).find((edge) => edge.id === eid);
      if (!be || (be.role || edgeRole(be.assignment || "U")) !== "boundary") continue;
      const match = nearestParallelInternalCrease(eid, internalRows);
      if (match) cands.push({ edgeId: eid, be, ...match });
    }
    if (!cands.length) { unresolved.push({ pair: pairEdgeIds, reason: "no parallel internal crease" }); continue; }
    // Assign only the closer-matched side (its continuation is the more certain one).
    cands.sort((a, b) => a.dist - b.dist);
    const best = cands[0];
    const assignment = best.row.edge.assignment; // PHASE: direct inherit (flip here to alternate)
    const absTarget = Math.abs(Number(best.row.target));
    const targetDeg = assignment === "M" ? -Math.min(180, absTarget) : Math.min(180, absTarget);
    proposals.push({
      edgeId: best.edgeId,
      selectionId: best.be.selectionId || best.be.id,
      assignment,
      targetDeg,
      nearestDist: best.dist,
      nearestCreaseId: best.row.edge.id,
      source: "nearest_parallel_internal_crease",
    });
  }
  if (filterSet && matchedPairs === 0) {
    throw new Error(
      "proposeSeamPatternContinuation: none of edgeIds belong to the explicit topology weld list; "
      + "call addExplicitWeldPair() first or pass ids returned by getExplicitWeldPairs()",
    );
  }
  return { proposals, unresolved };
}

// Shuto要望 (2026-07-09): the seam M/V propose is a sequential per-edge batch (one worker
// solve per boundary edge), so surface a progress bar + k/N count and a completion tick.
function updateSeamPatternProgress(done, total) {
  const wrap = document.getElementById("seamProgress");
  const fill = document.getElementById("seamProgressFill");
  const label = document.getElementById("seamProgressLabel");
  if (!wrap) return;
  if (!total) { wrap.hidden = true; return; }
  const pct = Math.max(0, Math.min(100, Math.round((done / total) * 100)));
  if (fill) fill.style.width = `${pct}%`;
  const complete = done >= total;
  if (label) label.textContent = complete ? `${total}/${total} ✓` : `${done}/${total}`;
  wrap.hidden = false;
  clearTimeout(world.seamProgressHideTimer);
  if (complete) world.seamProgressHideTimer = setTimeout(() => { wrap.hidden = true; }, 1500);
}

function drainQueuedSeamPatternEdits() {
  if (world.pending) return;
  const label = world.editBatchLabel || "seam M/V";
  const queue = world.queuedSeamPatternEdits;
  if (!queue || !queue.length) {
    // Batch drained — announce completion once (only if one was actually running).
    if (world.seamPatternTotal) {
      const total = world.seamPatternTotal;
      setFoldWeldStatus(`${label}: ${total}/${total} ✓ done`, "info");
      updateSeamPatternProgress(total, total);
      world.seamPatternTotal = 0;
    }
    return;
  }
  const total = world.seamPatternTotal || queue.length;
  const doneBefore = total - queue.length;   // edits committed before this one
  const next = queue.shift();
  world.pending = true;
  worker.postMessage(messageWithCurrentSolverSeed({
    type: "editEdge",
    operation: "setTargetAngle",
    edge: { id: next.edgeId, canonical: next.canonical },
    targetFoldAngleDeg: next.targetDeg,
    // Shuto要望 (2026-07-09): bulk "Neutral" carries an explicit assignment ("B") so the
    // worker sets the crease flat/neutral instead of keeping its old M/V at a zero angle.
    ...(next.assignment ? { assignment: next.assignment } : {}),
    iterations: Number(inputs.iter.value),
    // JadeFranklin msg 4285: a pre-weld role==="boundary" edge needs this flag for the
    // worker to accept setTargetAngle on an edge with no hinge yet. Seam-propose only ever
    // queues boundary edges; bulk Set M/V may include real creases too (harmless flag there).
    allowBoundarySeamEdit: true,
  }));
  const mvLabel = next.assignment === "B" ? "neutral" : next.targetDeg < 0 ? "M" : "V";
  setFoldWeldStatus(
    `${label}: ${doneBefore + 1}/${total} — ${next.edgeId} → ${mvLabel} ${next.targetDeg.toFixed(0)}°`,
    "info",
  );
  updateSeamPatternProgress(doneBefore, total);
}

function applySeamPatternContinuation(edgeIds = null) {
  const { proposals, unresolved } = proposeSeamPatternContinuation(edgeIds);
  if (!proposals.length) {
    setFoldWeldStatus(
      unresolved.length
        ? `pattern continuation: no parallel internal crease found for ${unresolved.length} boundary edge(s)`
        : "pattern continuation: no declared boundary edges to propose for",
      "error",
    );
    return { proposals, unresolved };
  }
  world.queuedSeamPatternEdits = [
    ...(world.queuedSeamPatternEdits || []),
    ...proposals.map((proposal) => ({
      edgeId: proposal.edgeId,
      canonical: (world.pattern.edgeById?.get(proposal.edgeId) || {}).canonical || null,
      targetDeg: proposal.targetDeg,
    })),
  ];
  // Total for the progress bar = everything now queued (covers appending mid-batch).
  world.seamPatternTotal = world.queuedSeamPatternEdits.length;
  updateSeamPatternProgress(0, world.seamPatternTotal);
  setFoldWeldStatus(
    `pattern continuation: proposing ${proposals.length} edge(s)` + (unresolved.length ? `, ${unresolved.length} unresolved` : ""),
    "info",
  );
  // msg 4352: remember that a seam propose was applied, so a later reset (topology
  // unchanged) can deterministically redo it instead of leaving the boundary edges at
  // their un-proposed "B"/0 state.
  world.seamProposalApplied = true;
  world.editBatchLabel = "seam M/V";
  drainQueuedSeamPatternEdits();
  return { proposals, unresolved };
}

// Shuto要望 (2026-07-09): the seam auto-M/V propose is unreliable for a Miura (its parallel
// internal creases ALTERNATE M/V, so the majority-vote match collapses them all to one
// assignment). Manual fix needs to be efficient: box-select creases, then set the whole
// selection to M or V (or flip). Reuses the same sequential editEdge queue + progress bar as
// the seam propose. "Set M" only touches creases not already M, etc., so it's idempotent.
function selectedCreaseEdgesForMv() {
  const ids = world.selectedIds ? Array.from(world.selectedIds) : [];
  const edges = [];
  const seen = new Set();
  for (const id of ids) {
    const edge = world.pattern?.edgeById?.get(id)
      || (world.pattern?.edges || []).find((e) => e.id === id || e.selectionId === id);
    if (!edge) continue;
    const role = edge.role || edgeRole(edge.assignment || "U");
    if (!isSeamCreaseEditable(role, edge.id, edge.selectionId || edge.id, edge.is_simulation_hinge)) continue;
    const key = edge.id || edge.selectionId;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push(edge);
  }
  return edges;
}

// Fold-angle magnitude to use when setting M/V on an edge that has none yet (a raw seam
// boundary edge): the median |target| of the model's real internal creases, so a set seam
// edge folds to the same depth as the sheet's creases instead of an arbitrary angle.
function medianInternalCreaseTargetDeg() {
  const mags = (world.pattern?.edges || [])
    .filter((e) => (e.role || edgeRole(e.assignment || "U")) === "crease"
      && (e.assignment === "M" || e.assignment === "V"))
    .map((e) => Math.abs(Number(e.target_fold_angle_deg ?? e.targetFoldAngleDeg ?? 0)))
    .filter((m) => m > 1.0e-6)
    .sort((a, b) => a - b);
  if (!mags.length) return 180;
  return mags[Math.floor(mags.length / 2)];
}

// action: "M" | "V" | "neutral" | "flip". Queues one setTargetAngle per selected crease that
// actually changes. Negative target = mountain, positive = valley (worker convention);
// "neutral" sends target 0 + assignment "B" (flat, non-folding — renders white like a border).
function setEdgesAssignment(action, edgeIds = null) {
  if (!["M", "V", "neutral", "flip"].includes(action)) {
    throw new Error("setEdgesAssignment action must be 'M', 'V', 'neutral', or 'flip'");
  }
  const explicitIds = edgeIds && edgeIds.length ? edgeIds.map(String) : null;
  const edges = explicitIds
    ? explicitIds.map((id) => {
        const edge = world.pattern?.edgeById?.get(id)
          || (world.pattern?.edges || []).find((row) => row.id === id || row.selectionId === id);
        if (!edge) throw new Error(`setEdgesAssignment: unknown edge ${id}`);
        const role = edge.role || edgeRole(edge.assignment || "U");
        if (!isSeamCreaseEditable(role, edge.id, edge.selectionId || edge.id, edge.is_simulation_hinge)) {
          throw new Error(
            `setEdgesAssignment: ${id} is not an editable crease`
            + (role === "boundary" ? " (declare it as a weld seam first)" : ""),
          );
        }
        return edge;
      })
    : selectedCreaseEdgesForMv();
  if (!edges.length) {
    setFoldWeldStatus("select creases first (shift-drag to box-select), then Set M/V", "error");
    return { queued: 0 };
  }
  const fallbackMag = medianInternalCreaseTargetDeg();
  const queued = [];
  for (const edge of edges) {
    const cur = edge.assignment;
    if (action === "neutral") {
      if (cur === "B") continue; // already neutral
      queued.push({ edgeId: edge.id, canonical: edge.canonical || null, targetDeg: 0, assignment: "B" });
      continue;
    }
    let sign;
    if (action === "M") { if (cur === "M") continue; sign = -1; }
    else if (action === "V") { if (cur === "V") continue; sign = 1; }
    else { if (cur !== "M" && cur !== "V") continue; sign = cur === "M" ? 1 : -1; }
    let mag = Math.abs(Number(edge.target_fold_angle_deg ?? edge.targetFoldAngleDeg ?? 0));
    if (mag <= 1.0e-6) mag = fallbackMag;
    queued.push({ edgeId: edge.id, canonical: edge.canonical || null, targetDeg: sign * mag });
  }
  if (!queued.length) {
    const already = action === "flip" ? "nothing to flip (no M/V creases selected)"
      : action === "neutral" ? "all selected creases already neutral"
      : `all selected creases already ${action}`;
    setFoldWeldStatus(already, "info");
    return { queued: 0 };
  }
  if (world.cpEditMode && world.cpEditState) {
    setCpLineAssignments(world.cpEditState, queued.map((row) => row.edgeId), action);
    clearCpApplyRedoHistory();
    drawCreasePattern();
  }
  world.editBatchLabel = action === "neutral" ? "set neutral" : "set M/V";
  world.queuedSeamPatternEdits = [...(world.queuedSeamPatternEdits || []), ...queued];
  world.seamPatternTotal = world.queuedSeamPatternEdits.length;
  updateSeamPatternProgress(0, world.seamPatternTotal);
  drainQueuedSeamPatternEdits();
  return { queued: queued.length };
}

function clearExplicitWeldPairs() {
  world.foldWeldExplicitPairs = [];
  world.foldWeldExplicitPairsIndependent = false;
  world.seamProposalApplied = false; // msg 4352: nothing left to reapply after a full clear
  resetFoldWeldGapPreview();
  renderExplicitWeldPairs();
  syncWeldDeclarationUI();
  setFoldWeldStatus("", "info");
  return true;
}

function undoExplicitWeldPair() {
  if (world.foldWeldExplicitPairs.length > 0) world.foldWeldExplicitPairs.pop();
  if (world.foldWeldExplicitPairs.length === 0) world.seamProposalApplied = false; // msg 4352
  resetFoldWeldGapPreview();
  renderExplicitWeldPairs();
  if (world.foldWeldExplicitPairs.length > 0) requestFoldWeldGapPreview();
  else syncWeldDeclarationUI();
  return true;
}

// Keep the selection indicator + weld-button enablement in sync with the user's
// crease-pattern selection. Hooked from syncEdgeMenu() (the selection sync point).
function syncFoldWeldSelection() {
  if (world.foldWeldActive) return;   // selection UI is for the pre-weld phase only
  const picked = selectedWeldEdges();
  const n = picked.length;
  const evenOk = n >= 2 && n % 2 === 0;   // each seam binds 2 edges (interim: consecutive pairs)
  const canDeclarePair = n === 2 && !world.pending && !world.foldWeldActive;
  if (foldWeldSel) {
    if (!world.foldWeldDeclaration) {
      foldWeldSel.textContent = n === 0
        ? "select free-end edges to declare a weld pair"
        : `${n} edge${n === 1 ? "" : "s"} selected`
          + (n === 2 ? "  →  declare pair" : evenOk ? `  →  ${n / 2} seam${n / 2 === 1 ? "" : "s"}  ✓` : "  (need an even count)");
      foldWeldSel.classList.toggle("ready", evenOk);
      foldWeldSel.classList.remove("invalid", "weldable");
    }
  }
  if (foldWeldButton) foldWeldButton.disabled = !evenOk || Boolean(world.pending);
  if (foldWeldDeclarePair) foldWeldDeclarePair.disabled = !canDeclarePair;
  renderExplicitWeldPairs();
  syncWeldDeclarationUI();
}

function weldSelectedEdges() {
  if (world.foldWeldDeclaration) {
    if (world.foldWeldDeclaration.valid === false) {
      setFoldWeldStatus(world.foldWeldDeclaration.message || "declared weld pair is invalid", "error");
      return null;
    }
    if (!world.foldWeldGapPreview?.ok || !world.foldWeldGapPreview.weldable) {
      setFoldWeldStatus("declared pair is not weldable yet; fold until gap is below the limit", "error");
      requestFoldWeldGapPreview();
      return null;
    }
    return runFoldWeldClose({ weldEdges: world.foldWeldDeclaration.edgeIds.slice() });
  }
  const picked = selectedWeldEdges();
  if (picked.length < 2 || picked.length % 2 !== 0) {
    setFoldWeldStatus("select an even number (≥2) of free-end (boundary) edges to weld", "error");
    return null;
  }
  // FROZEN v3 (parent msg2827): send the selected boundary-edge SET (unordered) as
  // `weldEdges`. The worker groups them into seams by folded proximity
  // (seam_derive.mjs / deriveSeamWeldPairsFromEdges) — so selection/click order is
  // irrelevant (no consecutive-pairing order bug). We send `weldEdges` ONLY (no
  // seamPairs), because the worker prefers seamPairs when present; weldEdges-only
  // forces the auto-group path. tri_prism = 2 edges → 1 seam (backward-compatible).
  //
  // Send edge IDs, NOT canonical node-pairs (parent msg2851): on a cylinder two
  // seam edges can share the same welded canonical key (e.g. Kresling e_column_0 /
  // e_column_6 both fold to [0,6]), so canonical can't distinguish them. Edge IDs
  // are unique; the worker resolver accepts them (resolveFoldWeldEdge → lookup.byId)
  // and the derivation works on original vertices regardless.
  const weldEdges = picked.map((e) => e.edgeId ?? e.id);
  return runFoldWeldClose({ weldEdges });
}

function weldExplicitPairs() {
  const pairs = (world.foldWeldExplicitPairs || []).map((pair) => explicitWeldPairForWorker(pair));
  if (!pairs.length) {
    setFoldWeldStatus("add explicit edge pairs first", "error");
    return null;
  }
  if (world.foldWeldExplicitPairsIndependent) {
    // Click-order pairs are independent seams (each its own 2-edge weld, incl.
    // shared-vertex pinch welds). seamPairs derives each pair separately by
    // folded proximity — the same shape the gap preview already sends — instead
    // of the chain-based explicitEdgePairs resolver.
    return runFoldWeldClose({ seamPairs: pairs, seedFrac: 0.9, maxIterations: 80000 });
  }
  return runFoldWeldClose({ explicitEdgePairs: pairs, seedFrac: 0.9, maxIterations: 80000 });
}

function runFoldWeldClose(opts = {}) {
  if (world.pending) {
    setFoldWeldStatus("wait for the current fold solve to finish before welding", "error");
    return null;
  }
  exitAnalyzeScrubPreview("fold-weld-close");
  // CoralOstwald決定的修正 (2026-07-07, msg 4256), root-caused after two failed
  // attempts: a successful weld's handleFoldWeldMessage("foldWeldClose:stageB")
  // calls promoteWeldedModel(msg.weldedPayload) -> loadPlaygroundPayload(payload),
  // which OVERWRITES world.flatFoldDoc/world.osLiveFoldPayload with the WELDED
  // model's own payload (whose dev IS the z-projection — that's the model being
  // promoted). So "the last-loaded payload" is never a reliable pre-weld source
  // once a weld succeeds. Snapshot the CURRENT (still genuinely pre-weld) payload
  // doc by reference NOW, into a field promoteWeldedModel/loadPlaygroundPayload
  // never touches, so ensureCpPreWeldPattern() has something correct to rebuild
  // from even after flatFoldDoc/osLiveFoldPayload get clobbered.
  world.preWeldModelDoc = world.flatFoldDoc || world.osLiveFoldPayload || world.preWeldModelDoc || null;
  world.foldWeldRestoreFoldProgress = currentFoldProgress();
  world.preserveFoldProgressForWeldReset = world.foldWeldRestoreFoldProgress;
  const weldEdges = opts.weldEdges ?? null;   // FROZEN v3: flat boundary-edge set → worker auto-groups
  const seamPairs = opts.seamPairs ?? null;   // v2 pre-paired (debug/manual); worker prefers this if present
  const explicitEdgePairs = opts.explicitEdgePairs ?? null;
  world.foldWeld = { stageA: null, stageB: null, weldEdges, seamPairs, explicitEdgePairs };
  world.foldWeldView = null;
  world.foldWeldNeedFrame = true;    // auto-frame the result once when it first renders
  world.foldWeldActive = true;       // gate the relax loop before the worker replies
  clearGroup(weldGuideGroup);
  requestRender("fold-weld-start");
  foldWeldButton.disabled = true;
  foldWeldViewA.disabled = true;
  foldWeldViewB.disabled = true;
  foldWeldViewA.setAttribute("aria-pressed", "false");
  foldWeldViewB.setAttribute("aria-pressed", "false");
  foldWeldReadout.hidden = true;
  foldWeldReadoutB.hidden = true;
  setFoldWeldStatus("folding the loaded model and welding the selected edges…", "busy");
  const message = {
    type: "foldWeldClose",
    seedFrac: opts.seedFrac ?? 0.1,
    embedding: "folded",
    hingeRest: "embedding",
    requestId: (world.foldWeldReqId = (world.foldWeldReqId || 0) + 1),
  };
  const liveFoldedPositions = world.positions ? Array.from(world.positions) : null;
  if (liveFoldedPositions) message.liveFoldedPositions = liveFoldedPositions;
  if (Number.isFinite(Number(opts.maxIterations))) message.maxIterations = Number(opts.maxIterations);
  // Send weldEdges ONLY (auto-group) unless an explicit seamPairs was requested —
  // never both (the worker prefers seamPairs, which would bypass auto-grouping).
  if (explicitEdgePairs) message.explicitEdgePairs = explicitEdgePairs;
  else if (weldEdges) message.weldEdges = weldEdges;
  else if (seamPairs) message.seamPairs = seamPairs;
  worker.postMessage(message);
  return world.foldWeldReqId;
}

function exitFoldWeld() {
  world.foldWeldActive = false;
  world.foldWeld = null;
  world.foldWeldView = null;
  foldWeldViewA.disabled = true;
  foldWeldViewB.disabled = true;
  foldWeldReadout.hidden = true;
  foldWeldReadoutB.hidden = true;
  setFoldWeldStatus("", "info");
  resetToInitialState();             // worker reset → full state restores normal render
  syncFoldWeldSelection();           // re-enable weld only when 2 boundary edges are picked
}

foldWeldButton?.addEventListener("click", () => weldSelectedEdges());
foldWeldDeclarePair?.addEventListener("click", () => declareWeldPairFromSelection());
foldWeldClearDeclaration?.addEventListener("click", () => clearWeldDeclaration());
foldWeldProposePattern?.addEventListener("click", () => {
  try {
    applySeamPatternContinuation();
  } catch (error) {
    setFoldWeldStatus(error?.message || String(error), "error");
  }
});
foldWeldAddPair?.addEventListener("click", () => addExplicitWeldPairFromSelection());
foldWeldPairOrder?.addEventListener("click", () => pairSelectedWeldEdgesInOrder());
foldWeldPairClicks?.addEventListener("click", () => pairSelectedWeldEdgesConsecutive());
foldWeldProposePairs?.addEventListener("click", () => proposeWeldPairsFromSelection());
foldWeldUndoPair?.addEventListener("click", () => undoExplicitWeldPair());
foldWeldClearPairs?.addEventListener("click", () => clearExplicitWeldPairs());
foldWeldExplicitButton?.addEventListener("click", () => weldExplicitPairs());
foldWeldExit?.addEventListener("click", () => exitFoldWeld());
foldWeldViewA?.addEventListener("click", () => setFoldWeldView("A"));
foldWeldViewB?.addEventListener("click", () => setFoldWeldView("B"));
// === W2-3→MVP fold→weld→close UI (RainyTuring) END ===

// === Snap test (push) UI (RainyTuring) BEGIN ===
// Interactive bistable Kresling snap (FROZEN, parent msg2882): orchestrate the
// EXISTING worker drag/release on the bistable `playground_kresling.json` preset
// (axial=1e6; loads with the bottom ring auto-anchored). Push the top ring down
// (drag, z-only so xy/twist stays free → no false barrier) past the energy barrier,
// then release (free relax) so momentum carries the structure into the folded basin
// — the visible "snap" (a displacement-clamp hold alone only morphs smoothly;
// SwiftArrhenius §3). Worker change ZERO.
const snapPushSlider = document.getElementById("snapPushSlider");
const snapPushLabel = document.getElementById("snapPushLabel");
const snapReleaseBtn = document.getElementById("snapReleaseBtn");
const snapResetBtn = document.getElementById("snapResetBtn");
const snapReadout = document.getElementById("snapReadout");
const snapHeight = document.getElementById("snapHeight");
const snapEnergy = document.getElementById("snapEnergy");
const snapBasin = document.getElementById("snapBasin");
const snapState = document.getElementById("snapState");
const snapStatus = document.getElementById("snapStatus");
const snapForceEl = document.getElementById("snapForce");
const SNAP_FOLDED_RATIO_MAX = 0.65;
const SNAP_DEPLOYED_RATIO_MIN = 0.82;
const SNAP_DEPLOYED_RATIO_MAX = 1.18;

// A coordinate restore/load/reset starts a fresh snap-drive baseline. Event
// history is intentionally separate: a mark restore stays within one model and
// retains prior events, while a model load clears them below.
function resetSnapDriveInteraction() {
  world.snapActive = false;
  world.nodeHold = false;
  world.selectionDrive = null;
  world.releaseQueuedAfterPending = false;
  world.snapH0 = undefined;
  world.snapBaseEvents = undefined;
  world.snapPeakE = 0;
  world.snapCurrentDh = 0;
  world.snapCommitted = false;
  world.snapLastDh = undefined;
  world.snapLastE = undefined;
  world.snapForce = undefined;
  if (snapPushSlider) snapPushSlider.value = "0";
  if (snapPushLabel) snapPushLabel.textContent = "push Δh 0.0 mm";
  if (snapState) {
    snapState.textContent = "no";
    snapState.classList.remove("snapped");
  }
  setSnapStatus("", "info");
}

// Snap events and the committed latch belong to one concrete model instance.
// Carrying them across loadLibraryModel/loadModelPreset made snapPush() return
// early on a newly welded Kresling because an unrelated previous model had
// already set snapCommitted=true. A model load is therefore a hard boundary for
// event identity as well as the transient drive state above.
function resetSnapInteractionForModelLoad() {
  resetModelTransformStateForLoad();
  resetSnapDriveInteraction();
  world.snapEvents.length = 0;
  world.snapIds.clear();
}

function referenceRingNodesFromState(state = world.state, positions = world.positions) {
  const nodeCount = Math.floor((positions?.length || 0) / 3);
  if (!modelNameLooksKresling(state)) {
    return { top: [], bottom: [], ok: false, reason: "ring partition unavailable: model is not identified as Kresling" };
  }
  const explicit = (state?.playgroundModel?.push_candidates || [])
    .map((c) => Number(typeof c === "number" ? c : c.node))
    .filter((n) => Number.isInteger(n) && n >= 0 && n < nodeCount);
  const uniqueExplicit = Array.from(new Set(explicit));
  let top;
  let source;
  let referenceAxisVector = null;
  if (uniqueExplicit.length >= 3 && uniqueExplicit.length * 2 === nodeCount) {
    top = uniqueExplicit;
    source = "explicit-push-candidates";
  } else if (world.selectionDrive?.nodes?.length >= 3 && world.selectionDrive.nodes.length * 2 === nodeCount) {
    top = [...world.selectionDrive.nodes];
    referenceAxisVector = world.selectionDrive.referenceAxisVector;
    source = "driven-selection";
  } else {
    return {
      top: [],
      bottom: [],
      ok: false,
      reason: "ring partition unavailable: pass an equal-half selection or load explicit push candidates",
    };
  }
  const topSet = new Set(top);
  const bottom = Array.from({ length: nodeCount }, (_, node) => node).filter((node) => !topSet.has(node));
  top.sort((a, b) => a - b);
  bottom.sort((a, b) => a - b);
  const observation = selectionGroupObservation(top, positions, referenceAxisVector);
  if (!observation.ok) return { top: [], bottom: [], ...observation };
  const vector = observation.axisVector;
  const axisIndex = dominantCoordinateAxis(vector);
  return {
    ok: true,
    top,
    bottom,
    axis: DRIVE_AXIS_NAMES[axisIndex],
    axisIndex,
    vector,
    height: observation.height,
    topCoordinate: observation.drivenCentroid[axisIndex],
    bottomCoordinate: observation.restCentroid[axisIndex],
    source,
    reason: null,
  };
}

function topRingNodesFromState(state = world.state, positions = world.positions) {
  const rings = referenceRingNodesFromState(state, positions);
  return rings.ok ? rings.top : [];
}

function snapTopNodes() {
  return topRingNodesFromState();
}
function snapMeanTopZ() {
  const rings = referenceRingNodesFromState();
  return rings.ok ? rings.height : NaN;
}

function currentModelLooksKresling() {
  return modelNameLooksKresling(world.state);
}

function genericSelectionSnapHeight() {
  const drive = world.selectionDrive;
  if (!drive) return { ok: false, reason: "reference height unavailable: drive a ring selection first" };
  if (!currentModelLooksKresling()) return { ok: false, reason: "snap basin unavailable: model is not identified as Kresling" };
  if (!Number.isFinite(drive.referenceHeight) || !Array.isArray(drive.referenceAxisVector)) {
    return { ok: false, reason: "reference height unavailable: driven selection is not two equal rings" };
  }
  const observation = selectionGroupObservation(drive.nodes, world.positions, drive.referenceAxisVector);
  if (!observation.ok) return observation;
  return {
    ...observation,
    h0: drive.referenceHeight,
    axis: drive.referenceAxis || DRIVE_AXIS_NAMES[observation.axisIndex],
    source: "selection-ring-axis-separation",
    reason: null,
  };
}

function snapHeightObservation() {
  const generic = genericSelectionSnapHeight();
  if (generic.ok && Number.isFinite(generic.height)) {
    return {
      height: generic.height,
      h0: generic.h0,
      axis: generic.axis,
      axisVector: [...generic.axisVector],
      source: generic.source,
      reason: null,
    };
  }
  const rings = referenceRingNodesFromState();
  if (rings.ok && Number.isFinite(rings.height)) {
    return {
      height: rings.height,
      h0: Number.isFinite(world.snapH0) ? world.snapH0 : null,
      axis: rings.axis,
      axisVector: [...rings.vector],
      source: rings.source,
      reason: Number.isFinite(world.snapH0) ? null : "reference height unavailable: drive a ring selection first",
    };
  }
  return {
    height: null,
    h0: null,
    axis: null,
    axisVector: null,
    source: "unavailable",
    reason: rings.reason || generic.reason || "axis undetermined",
  };
}

function setSnapStatus(text, kind = "info") {
  if (!snapStatus) return;
  snapStatus.textContent = text || "";
  snapStatus.classList.toggle("error", kind === "error");
  snapStatus.classList.toggle("busy", kind === "busy");
}
function snapBasinOf(h, h0) {
  if (!Number.isFinite(h) || !(Number.isFinite(h0) && h0 > 1.0e-9)) return "—";
  const ratio = h / h0;
  if (ratio <= SNAP_FOLDED_RATIO_MAX) return "folded";
  if (ratio >= SNAP_DEPLOYED_RATIO_MIN && ratio <= SNAP_DEPLOYED_RATIO_MAX) return "deployed";
  return "mid";
}

// Push an explicitly identified top half along its selected/complement centroid
// axis. The continuous relax loop is gated so the hold persists; no PCA or
// bounding-box axis guess is allowed here.
function snapPushTo(deltaH) {
  if (world.snapCommitted) { setSnapStatus("snapped — press reset to push again", "info"); return; }
  const rings = referenceRingNodesFromState();
  const topNodes = rings.ok ? rings.top : [];
  if (topNodes.length < 3) { setSnapStatus(rings.reason || "load a Kresling cylinder first", "error"); return; }
  exitAnalyzeScrubPreview("snap-push");
  const deltaStep = Number(deltaH) - (Number(world.snapCurrentDh) || 0);
  if (Math.abs(deltaStep) <= 1.0e-12) return;
  if (!Number.isFinite(world.snapH0)) world.snapH0 = rings.height;   // capture deployed height once
  if (world.snapBaseEvents == null) world.snapBaseEvents = world.snapEvents.length;
  world.snapCurrentDh = Number(deltaH);
  world.snapActive = true;
  // Backward-compatible Kresling helper: node discovery/readout stays here, but
  // actuation is the same generic selected-node path used by driveSelection().
  // Use a signed displacement along the measured ring axis, not an absolute
  // world coordinate: legacy payloads can enter with a translated UI seed while
  // their default anchors still resolve to model-rest coordinates. An absolute
  // top target then stretched 35 -> 45 when the bottom returned 12 -> 0.
  driveSelection({
    nodes: topNodes,
    direction: rings.vector,
    distance: -deltaStep,
    iterations: 80,
  }, "snapPush");
  setSnapStatus(`pushing ${rings.axis.toUpperCase()}… Δh ${Number(deltaH).toFixed(1)} mm — then release to snap`, "busy");
}

function snapRelease() {
  if (!Number.isFinite(world.snapH0)) { setSnapStatus("push the top down first, then release", "error"); return; }
  world.snapActive = false;   // free relax → momentum commits to the nearest well (snap)
  releaseSelection({ iterations: 400 }, "snapRelease");
  setSnapStatus("released — relaxing to the nearest well…", "busy");
}

function snapReset() {
  resetSnapDriveInteraction();
  resetToInitialState();      // back to the deployed rest state
}

function updateSnapReadout(state) {
  if (!snapReadout) return;
  const observation = snapHeightObservation();
  if (!Number.isFinite(observation.height)) { snapReadout.hidden = true; return; }  // only for ring models (Kresling)
  snapReadout.hidden = false;
  const h = observation.height;
  const basin = snapBasinOf(h, observation.h0);
  snapHeight.textContent = Number.isFinite(h) ? `${h.toFixed(2)} mm` : "—";
  snapEnergy.textContent = Number.isFinite(state?.energy) ? Number(state.energy).toExponential(2) : "—";
  // v2 "finger force" ≈ dE/dΔh (BoldFeynman/SwiftArrhenius: UI-side, worker-zero,
  // qualitative). Positive = resisting (push harder); it flips NEGATIVE just past
  // the barrier = "it gives" (snap-through). Energy units are arbitrary ⇒ qualitative.
  if (world.snapActive && Number.isFinite(state?.energy)) {
    const dh = world.snapCurrentDh ?? 0;
    if (world.snapLastDh != null && Math.abs(dh - world.snapLastDh) > 1e-6) {
      world.snapForce = (state.energy - (world.snapLastE ?? 0)) / (dh - world.snapLastDh);
    }
    world.snapLastDh = dh;
    world.snapLastE = state.energy;
  }
  if (snapForceEl) {
    const f = world.snapForce;
    snapForceEl.textContent = Number.isFinite(f) ? `${f >= 0 ? "+" : "−"}${Math.abs(f / 1000).toFixed(1)} k/mm` : "—";
    snapForceEl.classList.toggle("snapped", Number.isFinite(f) && f < 0);   // red when it "gives"
  }
  snapBasin.textContent = basin;
  // v1.1 auto-commit: while holding, once the energy peak is passed (barrier crossed)
  // let go automatically so it self-commits to folded — "push until it gives". The
  // energy is a single barrier peak (monotone up→down), so a peak-passed + Δh guard
  // can't false-trigger near Δh≈0 (SwiftArrhenius §2).
  if (world.snapActive && world.snapAutoCommit !== false && !world.snapCommitted
      && Number.isFinite(state?.energy)) {
    world.snapPeakE = Math.max(world.snapPeakE ?? 0, state.energy);
    const dh = world.snapCurrentDh ?? 0;
    if (dh >= 5 && world.snapPeakE > 50000 && state.energy < world.snapPeakE * 0.96) {
      world.snapCommitted = true;   // block further slider pushes so the release isn't interrupted
      setSnapStatus("barrier crossed — letting go (auto-commit)…", "busy");
      snapRelease();   // free relax → momentum commits to the folded well
      return;
    }
  }
  const ev = state?.lastSnapEvent;
  const wellChanged = ev && ev.wellChange === true && (state.snapEventCount ?? 0) > (world.snapBaseEvents ?? 0);
  // snapped truth = folded basin directly (SwiftArrhenius: wellChange is a release-gated proxy).
  const snapped = (basin === "folded") || wellChanged;
  if (snapped && !world.snapActive) world.snapCommitted = true;   // lock until reset, once it settled free
  snapState.textContent = snapped ? "SNAPPED" : (world.snapActive ? "holding" : "no");
  snapState.classList.toggle("snapped", snapped);
  if (snapped && !world.snapActive) setSnapStatus(`SNAPPED → folded (top height ${h.toFixed(1)} mm)`, "info");
}

const snapAutoCommitEl = document.getElementById("snapAutoCommit");
world.snapAutoCommit = snapAutoCommitEl ? snapAutoCommitEl.checked : true;
snapAutoCommitEl?.addEventListener("change", () => { world.snapAutoCommit = snapAutoCommitEl.checked; });
snapPushSlider?.addEventListener("input", () => {
  const dh = Number(snapPushSlider.value);
  if (snapPushLabel) snapPushLabel.textContent = `push Δh ${dh.toFixed(1)} mm`;
  snapPushTo(dh);
});
snapReleaseBtn?.addEventListener("click", () => snapRelease());
snapResetBtn?.addEventListener("click", () => snapReset());
// === Snap test (push) UI (RainyTuring) END ===

analyzeMarkAButton?.addEventListener("click", () => {
  markAnalyzeEndpoint("A").catch((error) => setAnalyzeStatus(error?.message || String(error), "error"));
});
analyzeMarkBButton?.addEventListener("click", () => {
  markAnalyzeEndpoint("B").catch((error) => setAnalyzeStatus(error?.message || String(error), "error"));
});
analyzeGoAButton?.addEventListener("click", () => {
  goToAnalyzeMark("A").catch((error) => {
    syncAnalyzeUI();
    setAnalyzeStatus(error?.message || String(error), "error");
  });
});
analyzeGoBButton?.addEventListener("click", () => {
  goToAnalyzeMark("B").catch((error) => {
    syncAnalyzeUI();
    setAnalyzeStatus(error?.message || String(error), "error");
  });
});
analyzeAdvancedToggle?.addEventListener("click", () => {
  const expanded = analyzeAdvanced?.hidden !== false;
  if (analyzeAdvanced) analyzeAdvanced.hidden = !expanded;
  analyzeAdvancedToggle.setAttribute("aria-expanded", String(expanded));
});
function syncAnalyzeChainHint() {
  if (!analyzeChainHint) return;
  const chain = analyzeSaddleMethodSelect?.value === "chain";
  analyzeChainHint.hidden = !chain;
  if (!chain) return;
  analyzeChainHint.textContent = analyzeGaugeModeSelect?.value === "auto"
    ? "chain runs minutes-long; Auto gauge submits pin_321 to remove rigid-body drift"
    : "chain runs minutes-long; progress appears in job status";
}
analyzeSaddleMethodSelect?.addEventListener("change", () => {
  syncAnalyzeChainHint();
  syncAnalyzeMethodReadout();
});
analyzeGaugeModeSelect?.addEventListener("change", syncAnalyzeChainHint);
analyzeButton?.addEventListener("click", () => {
  const selectedSaddleMethod = analyzeSaddleMethodSelect?.value || "auto";
  const analyzeOptions = selectedSaddleMethod === "auto" ? {} : { saddleMethod: selectedSaddleMethod };
  const selectedGaugeMode = analyzeGaugeModeSelect?.value || "auto";
  const effectiveGaugeMode = selectedSaddleMethod === "chain" && selectedGaugeMode === "auto"
    ? "pin_321"
    : selectedGaugeMode;
  if (effectiveGaugeMode !== "auto") analyzeOptions.gaugeMode = effectiveGaugeMode;
  runAnalyzeAB(analyzeOptions).catch((error) => {
    if (world.analyzeJob?.status !== "cancelled") world.analyzeJob = null;
    syncAnalyzeUI();
    setAnalyzeStatus(error?.message || String(error), "error");
  });
});
analyzeCancelButton?.addEventListener("click", () => {
  cancelAnalyzeJob().catch((error) => setAnalyzeStatus(error?.message || String(error), "error"));
});
analyzeScrub?.addEventListener("input", () => {
  try {
    applyAnalyzeScrubState(Number(analyzeScrub.value));
  } catch (error) {
    setAnalyzeStatus(error?.message || String(error), "error");
  }
});
let analyzeCurveDragging = false;
function scrubAnalyzeCurveEvent(event) {
  if (!world.analyzeResult?.states?.length) return;
  const index = scrubIndexFromCurveEvent(event);
  if (analyzeScrub) analyzeScrub.value = String(index);
  applyAnalyzeScrubState(index);
}
analyzeCurve?.addEventListener("pointerdown", (event) => {
  analyzeCurveDragging = true;
  analyzeCurve.setPointerCapture?.(event.pointerId);
  scrubAnalyzeCurveEvent(event);
});
analyzeCurve?.addEventListener("pointermove", (event) => {
  showAnalyzeCurveTooltip(event);
  if (analyzeCurveDragging) scrubAnalyzeCurveEvent(event);
});
analyzeCurve?.addEventListener("pointerup", (event) => {
  analyzeCurveDragging = false;
  analyzeCurve.releasePointerCapture?.(event.pointerId);
});
analyzeCurve?.addEventListener("pointerleave", () => {
  analyzeCurveDragging = false;
  if (analyzeCurveTooltip) analyzeCurveTooltip.hidden = true;
});

// === R1 discoverability (NobleEuler): playgroundAPI.describe() machine-readable
// manifest. Lets a zero-context agent drive the app headless from CLAUDE.md/skills
// alone (Shuto requirement R1; spec md/DESIGN_app_discoverability.md). The manifest
// is GENERATED from live introspection (real method set + arity + the live preset
// Map) merged with this authored metadata, so it cannot silently drift from the code:
// describe().drift loudly lists any method missing docs or any doc with no method.
// Adds NO behaviour — pure description. The 7 silent-failure traps (spec §3) live in
// the relevant method's `traps`, and the global ones in describe().notes.
const PLAYGROUND_API_DOC = {
  // ---- state ----
  getTabId: {
    args: [],
    returns: "{tabId, connected, twinUrl}",
    summary: "㉓ This tab's twin-server id (e.g. 'tab-709aae7f') plus whether the twin push loop currently has a live connection. Cross-check against GET /tabs on the digital-twin server to line up 'the tab I'm sending commands to' with 'the tab the human is looking at' when several playground tabs are open in parallel.",
    traps: ["tabId is stable for the lifetime of the browser tab (sessionStorage-backed) but is null/connected:false when twin-server isn't reachable — same tab reloaded keeps the same id, a new tab gets a new one.", "The header chip (twinTabBadge) mirrors connected: it is hidden, not an error state, whenever connected is false — a disconnected twin-server is not a playground failure."],
    example: "playgroundAPI.getTabId() // -> {tabId:'tab-709aae7f', connected:true, twinUrl:'http://127.0.0.1:8740'}",
  },
  pingTab: {
    args: [],
    returns: "{ok, tabId, pingedAt}",
    async: true,
    summary: "㉓ Ping this tab on the twin server (POST /tab/<id>/ping) so an AI/human watching GET /tabs can tell which of several concurrently-open playground tabs you're pointing at — the most-recent pingedAt wins. Mirrors the Settings panel's 'Ping this tab' button (the old canvas header chip was retired per §6).",
    traps: ["ok:false with no pingedAt means the twin-server wasn't reachable (or the tab hasn't pushed a snapshot yet, so the server has no record to ping).", "Pinging is advisory routing only — it does not change model state."],
    example: "await playgroundAPI.pingTab() // -> {ok:true, tabId:'tab-709aae7f', pingedAt:1720000000000}",
  },
  setTwinPush: {
    args: [{ name: "on", type: "boolean", summary: "true to enable twin pushing, false to disable" }],
    returns: "{enabled, ready}",
    summary: "Presentation mode: enable/disable the twin push loop at runtime. When off, the heavy full-page htmlToImage capture never runs, eliminating the periodic ~2 s main-thread stall. Equivalent to loading the page with ?twin=off. Note: the full-page capture is also idle-gated by default (only runs when the main thread is idle, the tab is visible, and there was no recent interaction), so pushing on rarely stalls anyway.",
    traps: ["Disabling stops /page.png, /canvas.png and getState pushes from refreshing on the twin server (AI observers see the last frame as stale). Re-enable before you need a fresh remote view."],
    example: "playgroundAPI.setTwinPush(false) // -> {enabled:false, ready:true}",
  },
  getStoreState: {
    args: [],
    returns: "{storeMode,docId,machineEpoch,documentRevision,documentHash,logSeq,health,lastDeniedCommand}",
    summary: "Read the minimal durable-store identity/health surface and the latest fail-loud denied command. This is observational only and exposes no write capability.",
    traps: ["storeMode:false returns null document fields while the default dormant path is active.", "lastDeniedCommand is session-local observability; it is not a durable audit log."],
    example: "playgroundAPI.getStoreState().lastDeniedCommand // {method:'editEdge',code:'legacy_worker_message_forbidden',ts:'...'}",
  },
  moveVertex: {
    args: ["vertexId", "direction=[dx,dy,dz]", "amount", "options={space:'document',preconditionPosition?,clientRequestId?}"],
    returns: "Promise<{receipt,projection}>; imported documents reject with canonical_geometry_unavailable",
    availability: "parked-until-s2c",
    experimental: true,
    paletteExposure: false,
    summary: "Experimental durable vertex move retained for S2c; current imported playground documents have no typed canonical geometry and fail loudly.",
    traps: ["Unavailable for imported models until the S2c canonical import/compile slice; canonical_geometry_unavailable is intentional and the method is hidden from generated palettes.", "Typed test documents can still exercise the parked reducer."],
    example: "await playgroundAPI.moveVertex('v_4',[0,0,1],2.5,{preconditionPosition:[0,0,0]})",
  },
  vertexMoveGesture: {
    args: ["action ('begin'|'update'|'commit'|'cancel')", "payload={gestureId?,args?,coalesceKey?,reason?,clientRequestId?}"],
    returns: "Promise<gesture snapshot|cancel receipt|commit result> for every action",
    availability: "parked-until-s2c",
    experimental: true,
    paletteExposure: false,
    summary: "Experimental coalesced vertex gesture retained for S2c; commit fails loudly on current imported documents without typed canonical geometry.",
    traps: ["begin assigns gestureId on the browser facade; use the gestureId from the resolved begin Promise—caller-supplied ids are ignored.", "Imported-model commit rejects with canonical_geometry_unavailable until S2c; the method is hidden from generated palettes.", "pointercancel, window blur, timeout, and explicit cancel discard the draft with zero durable commits."],
    example: "const g=await playgroundAPI.vertexMoveGesture('begin',{args:{vertexId:'v_4',direction:[0,0,1],amount:0,space:'document'}}); playgroundAPI.vertexMoveGesture('update',{gestureId:g.gestureId,args:{vertexId:'v_4',direction:[0,0,1],amount:2,space:'document'}}); await playgroundAPI.vertexMoveGesture('commit',{gestureId:g.gestureId});",
  },
  applyNodeForce: {
    args: ["options={nodeId,direction,magnitude,space:'world|local',mode:'impulse|hold',termination,actuationId?,clientRequestId?,iterations?}"],
    returns: "Promise<{receipt,runtime}>",
    summary: "Apply an at-most-once runtime push/pull. It never changes the durable document log.",
    traps: ["Retry an ack-lost call with the same actuationId, clientRequestId, and payload to receive the same receipt without applying twice.", "A hold must be released or given solver-step termination; generation advance and worker recreation clean it automatically."],
    example: "await playgroundAPI.applyNodeForce({nodeId:'v_4',direction:[0,0,-1],magnitude:3,mode:'hold',termination:{kind:'explicit-release'},actuationId:'push_1'})",
  },
  releaseNodeForce: {
    args: ["options={actuationId,clientRequestId?,iterations?}"],
    returns: "Promise<{receipt,runtime}>",
    summary: "Idempotently release a runtime hold by actuationId and relax with zero residual force.",
    traps: ["Releasing an already released handle returns already-released; it does not apply another solver actuation."],
    example: "await playgroundAPI.releaseNodeForce({actuationId:'push_1'})",
  },
  getState: {
    args: [], returns: "full live state (see fields below) incl. branchId/converged/pending/settled/idle/commandChannel/autoFitFillPercent/autoFitEffective/viewFrame/fixedDofs/solverFixedNodes",
    summary: "Snapshot of the relaxed model and its command transport: params, energy, positions, diagnostics, constraints, branch/completion signals, and command-channel health.",
    returnsFields: "params (including stiffnessSource/stiffnessFile/stiffnessMismatch), energy, maxFaceStrain (deprecated, see maxHingeResidualDeg), maxHingeResidualDeg, maxBarStrainPct, strainView, nodeAxialStrain, nodeHingeResidualDeg, branchId, converged, pending, settled, autoFit, autoFitFillPercent, autoFitEffective, viewFrame{evaluated,withinFrame,clipped,pointCount,visiblePointCount,boundsNdc,marginNdc,clippedSides}, idle{lastGradient,stalled,stallReason,relaxDriver}, commandChannel{mode,lastPollAt,lastCommandAt,consecutiveErrors,pendingWait}, positions, modelSource, playgroundModel{hinges[{edge_id,canonical_id,edge,kind,assignment,design_rest_angle_deg,effective_rest_angle_deg,source}],hinges_reason,hinges_source}, anchors, anchorMode, fixedDofs, fixedDofCount, solverFixedNodes, solverFixedDofCount, defaultAnchors, userAnchors, userAnchorSeed, snapEventCount, lastSnapEvent, selfIntersections, analyze, energyDiagnostics, selectedId/Edge/Edges/Faces/Nodes, selection, vertexDiagnostics, pattern, highlights, highlightGroups, annotations, ui",
    traps: ["playgroundModel.hinges is derived inside the worker from the same normalized models the solver uses: design_rest_angle_deg is the full normalized design target and effective_rest_angle_deg is the current fold-schedule target. edge_id is the document edge id joined by the normalized canonical edge (falling back to canonical_id when no document edge exists). It never reads the raw pre-normalization flatFoldDoc.model cache for rest/assignment. hinges_source is 'worker_normalized_model'; if the rows cannot be proved aligned, hinges is empty and hinges_reason explains why instead of fabricating defaults.", "autoFit is the requested mode, not proof that the latest rendered vertices fit. autoFitEffective is true only when autoFit is enabled and viewFrame.withinFrame confirms every model vertex lies inside the camera frustum; viewFrame.clippedSides and boundsNdc expose a failed fit instead of letting the label lie.", "params.stiffnessSource is 'file' when the live material matches the loaded JSON choice and 'user' after materials:'keep' or a control/API edit. stiffnessMismatch=true means a file declaration exists and live ka/kc/kb/fold scale diverge; the header mirrors it as mat:user≠file.", "maxFaceStrain is a crease-fit/facet-bend residual proxy, NOT engineering strain, and (⑰, id 4086) NOT per-face despite the name — it is the same number as maxHingeResidualDeg. Kept only for back-compat; use maxHingeResidualDeg (deg) going forward, and maxBarStrainPct (%, OS-style axial bar strain — did not exist before ⑰) for the other strain family. Clean flat-fold ⇒ maxHingeResidualDeg < ~0.1° for typical rigid-origami folds; a crumpled local min ⇒ ~2.0 or more.", "nodeAxialStrain is a FRACTION (not %) per node — multiply by 100 to match maxBarStrainPct's units; nodeHingeResidualDeg is already in degrees. Both are max-aggregated over each node's incident bars/hinges (see setStrainView() traps for why max, not mean).", "During Analyze scrub, all strain fields are recomputed from the selected state's positions against the analysis job's captured rest schedule; the displayed clip is one shared path-wide max (getAnalyzeState().scrub.strainScale), not a per-state auto-fit.", "branchId is the basin discriminator: a sign-string over simulation-hinge dihedrals (5° flat deadband ⇒ '0'). Same id ⇒ same fold solution branch.", "Background tabs pause the rAF relaxation driver, not just rendering. pending:false therefore does NOT prove completion: inspect idle.lastGradient and idle.stalled. idle.stallReason==='raf-starved:tab-hidden' identifies this pause; use testFoldStep() for bounded hidden-tab progress, where idle.relaxDriver is 'manual'.", "commandChannel.mode is 'longpoll' on the low-latency transport and 'interval' only after an older server fails to advertise long-poll support. pendingWait means an HTTP wait is currently in flight; consecutiveErrors increments on every failed retry and resets only after a successful poll, so a dead loop cannot look healthy. lastPollAt/lastCommandAt are epoch milliseconds.", "ui.{selectedNodes,selectedEdges,selectedFaces} are the CANONICAL-id subset of `selection` (canonical-node:/-edge:/-face:); `selection` itself may also contain non-canonical picks (e_*, weld ids). ui.hover is the same canonical-edge:a,b / canonical-node:i string the CP/3D pointer would show; it is always null in the headless session (no pointer there — A1 parity).", "selfIntersections (PLAN_self_intersection_contact P3) is null until the first worker check lands for the current model — it is recomputed only on the settle rising-edge and on a fresh model load, NOT every relax step, so it can briefly read null/stale-from-the-previous-model immediately after loadModelPayload()/rebuild() while mid-relax. Poll getSelfIntersections() (or getState().selfIntersections) after settled===true if you need the fresh value for THIS state."],
    example: "const s = playgroundAPI.getState(); s.maxFaceStrain; s.branchId; s.settled;",
  },
  getSelfIntersections: {
    args: [],
    returns: "{count, pairs} | null",
    summary: "PLAN_self_intersection_contact P3: non-adjacent-panel Möller tri-tri self-intersection check (webdemo/geometry_contact.js, parity-tested against scripts/geometry_contact.py — see tests/test_playground_selfintersect.mjs). pairs is an array of [faceIndexA, faceIndexB] into state.triangles/getState().pattern.triangles; feed either index through canonicalFaceId()/displayId() (canonical-face:<i> -> F<i>) to reference the offending faces. Same cached value getState().selfIntersections exposes, just as a one-liner.",
    traps: ["null until the first worker check lands for the current model (settle rising-edge or fresh model load only — never every relax step; see requestSelfIntersectionCheck in the source). {count:0, pairs:[]} means genuinely clean, not 'not yet checked' — check for null vs {count:0,...} if that distinction matters.", "Coplanar (flush, 0-gap) facet overlaps are a documented blind spot shared with the Python P1 module — this only catches transversal panel-crossing, not exact coplanar overlap.", "Mirrors the header badge (#selfIntersectBadge) exactly — if the badge is hidden, count is 0."],
    example: "playgroundAPI.getSelfIntersections() // -> {count:5, pairs:[[0,3],[2,9],...]} on an infeasible Kresling C1-like state; {count:0, pairs:[]} on a clean deployed/folded state",
  },
  exportJson: { args: ["options={download?,clipboard?}"], returns: "origami_design_playground_v1 JSON of the current model", summary: "Serialize the current model+state. The exported current_state.positions/anchors make the JSON usable as a session save.", traps: [], example: "playgroundAPI.exportJson()" },
  "ledger.list": {
    args: [],
    returns: "Promise<LedgerEntry[]>",
    async: true,
    summary: "List live model-ledger entries from the single-writer twin-server HTTP store.",
    traps: ["Could hide a durable row by serving stale memory; the host only publishes rows after ledger.jsonl fsync.", "Twin failure throws ledger_host_unreachable; browser-local persistence is never used as a fallback."],
    example: "await playgroundAPI['ledger.list']()",
  },
  "ledger.get": {
    args: ["id"],
    returns: "Promise<{entry,payload}>",
    async: true,
    summary: "Read one ledger entry plus its verified content-addressed playground payload.",
    traps: ["Could return metadata while its blob is missing; the host verifies the CAS digest before returning payload."],
    example: "await playgroundAPI['ledger.get']('ledger_ab12...')",
  },
  "ledger.addCurrent": {
    args: ["label=''"],
    returns: "Promise<{entry,created}>",
    async: true,
    summary: "Export the current workspace and add it to the durable lineage ledger by content identity.",
    traps: ["Could return ok before saving; the host fsyncs the CAS blob and append-only ledger row before success.", "Export provenance time is excluded from identity, so unchanged repeated adds deduplicate."],
    example: "await playgroundAPI['ledger.addCurrent']('baseline')",
  },
  "ledger.fork": {
    args: ["id", "options={label?,ops?,payload?}"],
    returns: "Promise<{entry,created}>",
    async: true,
    summary: "Create a lineage child; without payload edits it is an identity fork that reuses the exact parent payload digest.",
    traps: ["Could claim a no-op while changing bytes; zero-op fork payload_ref must equal the parent payload_ref."],
    example: "await playgroundAPI['ledger.fork'](id,{label:'angle sweep',ops:[]})",
  },
  "ledger.remove": {
    args: ["id"],
    returns: "Promise<{id,removed:true}>",
    async: true,
    summary: "Append a durable removal tombstone for a ledger entry.",
    traps: ["Removal never rewrites ledger.jsonl or deletes a CAS blob immediately; GC roots remain auditable from the append-only history."],
    example: "await playgroundAPI['ledger.remove'](id)",
  },
  "ledger.evaluate": {
    args: ["id", "options={objectives,conditions:{solverLane,ka,kc,kb,foldPath,anchors?,gitSha}}"],
    returns: "Promise<{entry}>",
    async: true,
    summary: "Request host-side deterministic ledger evaluation. The workflow layer verifies evaluated metrics and throws on recorded failure.",
    traps: ["OS warm is rejected. os-fresh is accepted but v0 records failed(os-fresh-runner-unavailable-v0); compliant output is never relabelled as OS.", "foldPath must include the recorded return leg and end at 0; the evaluator never inserts a hidden fold0 step.", "Every result retains lane/ka/kc/kb/foldPath/gitSha. evaluated with empty metrics is converted to failed(empty-metrics)."],
    example: "await playgroundAPI['ledger.evaluate'](id,{objectives:['maxBarStrainPct'],conditions:{solverLane:'compliant',ka:1000,kc:.9,kb:.9,foldPath:[0,.5,0],gitSha:'abc123'}})",
  },
  getSelectionLog: { args: [], returns: "array of {id,source,selection,ts}", summary: "Recent selection events (max 200).", traps: [], example: "playgroundAPI.getSelectionLog()" },
  getDriveResult: { args: [], returns: "last driveEdge result {edgeId,requestedDeg,realisedDeg,residualDeg,branchId,converged,offTarget,source} or null", summary: "Outcome of the most recent driveEdge() — read after the relax settles.", traps: ["A coupled vertex is ~1-DOF, so realisedDeg usually differs from requestedDeg by a real compliance residual even when converged:true. offTarget=true with converged:true is informational, not a failure. converged:false is a true stall."], example: "playgroundAPI.getDriveResult()" },
  getDriveBackend: { args: [], returns: "'mock' | 'api'", summary: "Which drive backend is active. 'mock' uses the real setTargetAngle relax (real coords); auto-promotes to 'api' if the worker ever emits state.driveResult.", traps: [], example: "playgroundAPI.getDriveBackend()" },
  getFoldWeld: { args: [], returns: "{fixture,view,stageA,stageB} or null", summary: "Current fold→weld→close fixture + stage payloads (null when not in fold-weld view).", traps: [], example: "playgroundAPI.getFoldWeld()" },
  getViewSnapshot: {
    args: [],
    returns: "{schema,prefs,strainView,foldabilityColoring,camera} — how the scene is currently being looked at",
    summary: "Read the view sidecar: the scene's appearance (face/glass/node look, nodes+pins visibility, auto-fit, M/V and flip highlights, strain view, foldability colouring, camera).",
    traps: ["This is appearance, never design. exportJson() carries it as payload.view, and the ledger strips it before hashing — two saves differing only by view are ONE design with one id.", "camera is null when the viewport cannot report one; it is not defaulted."],
    example: "playgroundAPI.getViewSnapshot()",
  },
  applyViewSnapshot: {
    args: ["view (a getViewSnapshot()/payload.view object)"],
    returns: "true when applied, false when the argument is not a view snapshot",
    summary: "Restore a saved look: the same thing the ledger row's Restore view action does.",
    traps: ["Changes nothing about the design — no geometry, no materials, no document head; that is why loading a ledger row restores the design and leaves the view to this explicit call.", "A view whose camera will not apply still applies the rest rather than failing whole."],
    example: "playgroundAPI.applyViewSnapshot((await playgroundAPI['ledger.get'](id)).entry.view)",
  },
  getViewOffer: {
    args: [],
    returns: "{label,view,applied:false} while an imported file's saved view is on offer, else null",
    summary: "Read the pending 'Restore view' offer raised by a human file import whose JSON carries a view sidecar.",
    traps: ["Non-null means only that a look is available, never that anything was changed: an import does not touch the camera or colours until the offer is answered.", "Always null on API loads — playgroundAPI load methods take an explicit materials choice and never take the human import path. Apply a view programmatically with applyViewSnapshot() instead."],
    example: "playgroundAPI.getViewOffer()",
  },
  getMaterialChoice: {
    args: [],
    returns: "{label,file,current,applied:'keep',reason} while a human load found differing materials, else null",
    summary: "Read the unanswered material question raised by a Library/Import load whose JSON declares materials that differ from the live controls.",
    traps: ["Non-null does NOT mean the load is blocked: the design is already loaded and running with applied:'keep' (mat:user≠file). This reports an open question, not a halted loader — nothing on the page ever waits for it.", "Always null on API loads: playgroundAPI load methods take an explicit materials choice, which answers the question by definition."],
    example: "playgroundAPI.getMaterialChoice() // -> null after loadModelPayload(p,{materials:'file'})",
  },
  resolveMaterialChoice: {
    args: ["choice ('file' | 'keep')"],
    returns: "true when a pending choice was answered, false when none was open",
    summary: "Answer the pending material question the way the inline UI buttons do: apply the file declaration, or keep the current controls.",
    traps: ["'file' is a real physics change — it applies the declaration and rebuilds, exactly like the Advanced 'apply loaded file' button.", "'keep' only dismisses the question; the live values already are the current ones and the header keeps showing mat:user≠file."],
    example: "playgroundAPI.resolveMaterialChoice('file')",
  },
  getSelectedWeldEdges: { args: [], returns: "array of {id,canonical,role} weldable boundary edges in the current selection", summary: "The boundary edges currently selected that weldSelectedEdges() would join.", traps: [], example: "playgroundAPI.getSelectedWeldEdges()" },
  getMaterialFaces: { args: [], returns: "async array of {faceId,side,sheetIndex,originalPolygonId,sourceNodeIds,centroidDev} — the model's ORIGINAL material polygons (Faces mode of Weld/seam), one entry per whole polygon, not the triangulated canonical faces", summary: "List the whole original-material polygons area-weld can bond — the Faces-mode analog of getSelectedWeldEdges(). side is upper/lower for the first two material sheets, material-N otherwise.", traps: ["Only populated for models the library has annotated with source polygon/face-id provenance (e.g. zero_slit_popup, slit_four_anchors); other models reject with missing_material_source/invalid_material_source — check the thrown error's .code.", "sheetIndex is the stable identity, not the side label."], example: "await playgroundAPI.getMaterialFaces()" },
  selectAreaWeldFaces: { args: ["faceA (faceId or null)", "faceB (faceId or null)"], returns: "async preview — {canApply,reason,record?:{bondId,faceA,faceB,vertexPairs,coincidenceTolerance},maxGap?} or null if either slot is empty", summary: "Set the Faces-mode A/B face picker (mirrors clicking the two face selects in the Weld/seam panel) and preview the resulting vertex correspondence — the CP-click/AI parity entry point for face selection.", traps: ["Does not weld anything — call addAreaWeld() once canApply is true.", "canApply:false carries a stable reason code (e.g. bond_already_active, non_coincident) rather than throwing, so a UI can render it inline."], example: "await playgroundAPI.selectAreaWeldFaces('f_27','f_64')" },
  getAreaWelds: { args: [], returns: "async array of {bondId,faceA,faceB,vertexPairs,coincidenceTolerance,label}", summary: "List the currently active area-weld bonds (the \"AREA BONDS\" ledger in Faces mode) — what removeAreaWeld(bondId) can remove.", traps: [], example: "await playgroundAPI.getAreaWelds()" },
  addAreaWeld: { args: ["faceA (faceId)", "faceB (faceId)", "options={coincidenceTolerance?}"], returns: "async {document,record,removedRecord:null} — throws on failure", summary: "Weld two whole original-material polygons together (exact node identification, not a stiffness law) — the Faces-mode counterpart of weldSelectedEdges(). Snapshots the live pose/pins/fold at call time and reloads the result once settled.", traps: ["THROWS (does not return false) on invalid faces, non-coincidence at the current pose, or an already-active bond — check error.code (AreaWeldError) or error.message.", "Refuses while a drag/push/crease-drive/snap/edges fold-weld preview is in flight, to avoid silently dropping that transient state — retry after it settles.", "In store mode this dispatches org.origami.topology.areaWeld.apply through the document reducer; outside store mode it calls the same pure webdemo/area_weld.mjs core directly and reloads locally — both share one validated core."], example: "await playgroundAPI.addAreaWeld('f_27','f_64')" },
  removeAreaWeld: { args: ["bondId"], returns: "async {document,record:null,removedRecord} — throws on failure", summary: "Remove (unweld) one active area bond by id. Pins are preserved: their canonical node references are remapped to every material incidence the split produces, never cleared.", traps: ["THROWS on an unknown/inactive bondId rather than returning false.", "Same in-flight-interaction guard and store/non-store dual path as addAreaWeld()."], example: "await playgroundAPI.removeAreaWeld('N')" },
  getSnap: { args: [], returns: "{h0,topHeight,heightSource,axis,axisVector,basin,reason,energy,snapActive,snapEventCount,lastSnapEvent,snappedText}", summary: "Kresling snap readout: selected-ring separation along the captured pre-drive centroid direction, height relative to that model instance's deployed reference, basin ('deployed'|'mid'|'folded'), and whether a snap fired.", traps: ["No absolute 35/18.29 mm fixture constants are used: folded/deployed are relative to the same model instance's pre-drive h0.", "Without explicit push candidates or a captured equal-half drive selection, basin is '—', reason explains why, and snappedText is 'unknown'; unobservable is never reported as 'no snap'."], example: "playgroundAPI.getSnap()" },
  getAnchors: { args: [], returns: "{anchorMode,anchors,defaultAnchors,userAnchors,fixedDofs,solverFixedNodes}", summary: "Read current node pin/anchor constraints and solver fixed-DOF bookkeeping.", traps: [], example: "playgroundAPI.getAnchors()" },
  getCamera: { args: [], returns: "{position,target,distance,azimuthDeg,elevationDeg,autoFit,autoFitFillPercent,autoFitEffective,viewFrame}", summary: "Read the current 3D viewport camera, OrbitControls target, auto-fit size, and projected frame-fit status.", traps: ["target is in rendered THREE world coordinates, not raw model units. Auto-fit presents raw point p as approximately (p - modelBBoxCenter) * viewScale, so the fitted model centre is target [0,0,0]. Passing the raw model bbox centre as target looks far away and can make the model disappear."], example: "playgroundAPI.getCamera()" },
  alignModel: { args: ["options={bottomNodes?|bottomFace?|plane?='zx'|axis?,to?='y'}"], returns: "Promise<{changed,active,matrix,translation,angleDeg,appliedAngleDeg,source,lastAngleDeg,energy,maxBarStrainPct}>", async: true, summary: "Rigidly orient the live model without changing its mechanics: make a selected 3+ node plane/face coincide with XY, YZ, or ZX at its zero coordinate, or rotate an explicit vector onto a world axis/vector. The floating XY/YZ/ZX buttons call this same API.", traps: ["angleDeg is the cumulative rotation from the model-load pose; appliedAngleDeg (and compatibility alias lastAngleDeg) is only the rotation performed by this call. An already-aligned identity therefore preserves a nonzero angleDeg but returns changed:false and appliedAngleDeg:0.", "bottomNodes/bottomFace/plane and axis/to are alternative modes.", "Plane orientation chooses the normal pointing toward the model centroid, rotates it to the target plane's positive normal, and translates the chosen plane to coordinate 0; plane defaults to zx for backward-compatible Y=0 bottom behavior.", "This commits exact rotated coordinates to the worker; node anchors keep their node/DOF identity and therefore move with the rigid body.", "Await completion before driving or reading invariants."], example: "await playgroundAPI.alignModel({bottomNodes:[0,2,4],plane:'xy'})" },
  getModelTransform: { args: [], returns: "{active,matrix,translation,angleDeg,source,appliedAt}", summary: "Read the cumulative runtime-only rigid transform applied by alignModel().", traps: ["A model load resets this to identity; the transform is runtime geometry, not a document edit."], example: "playgroundAPI.getModelTransform()" },
  resetModelTransform: { args: [], returns: "Promise<{changed,active,matrix,translation,...}>", async: true, summary: "Apply the inverse cumulative rigid transform to the current (possibly subsequently deformed) geometry and return orientation to the model frame.", traps: ["This removes orientation without restoring an old coordinate checkpoint; deformations made after alignment are preserved in the inverse frame."], example: "await playgroundAPI.resetModelTransform()" },
  getAnalyzeState: { args: [], returns: "{marks,result,job,defaultReaction,saddleMethod,gaugeMode,scrubIndex,scrubActive,scrub:{stateIndex,E_rel,h,arcLength,strainScale}?}; job.progress follows the analyzer progress.json contract while running", summary: "Read the A/B analyzer marks, latest result, advanced method/gauge selections, job status/progress, and keyed scrub state with its path-wide strain scale.", traps: ["saddleMethod/gaugeMode reflect the Analyze panel's ⚙ selects; drive them via #analyzeSaddleMethod/#analyzeGaugeMode (or analyzeAB options). The UI submits gaugeMode=pin_321 when chain + Auto is selected, because an anchor-free rigid projection is not a valid chain gauge."], example: "playgroundAPI.getAnalyzeState()" },
  markA: { args: ["options={reaction?}"], returns: "Promise<{label,modelHash,certify,reaction}>", async: true, summary: "Certify and store the current settled state as endpoint A via the local :8741 analyzer.", traps: ["Rejects if the current model is missing, pending, or a scrub preview. A stuck settle flag no longer blocks marking; the server /certify (drift fail-loud) is the authoritative equilibrium check.", "Default reaction is node:<selectedCanonicalNode>:z when exactly one canonical node is selected, otherwise top_ring_z. Pass options.reaction to override."], example: "await playgroundAPI.markA({reaction:'node:12:z'})" },
  markB: { args: ["options={reaction?}"], returns: "Promise<{label,modelHash,certify,reaction}>", async: true, summary: "Certify and store the current settled state as endpoint B via the local :8741 analyzer.", traps: ["A and B must come from the same model hash before analyzeAB() will run.", "By default B inherits Mark A's reaction coordinate so the endpoints share one sweep axis; pass options.reaction only when intentionally overriding."], example: "await playgroundAPI.markB()" },
  goToMark: { args: ["label ('A'|'B')"], returns: "Promise<{label,modelHash,restoreModelHash,positionsLength,foldProgress,stateType}>", async: true, summary: "Restore the live solver/render state to a previously stored Analyze Mark A/B endpoint.", traps: ["Also restores the mark's foldProgress/solver params and commits the positions into the worker via commitRuntimeFoldState, so the next relax step starts from the restored endpoint rather than the damaged state.", "Rejects if the mark is missing, node counts differ, a solve is pending, or the current model hash differs from the mark's restore hash."], example: "await playgroundAPI.goToMark('A')" },
  goToMarkA: { args: [], returns: "Promise<{label:'A',...}>", async: true, summary: "Restore the current solver/render state to Analyze Mark A.", traps: ["Same behavior and preconditions as goToMark('A')."], example: "await playgroundAPI.goToMarkA()" },
  goToMarkB: { args: [], returns: "Promise<{label:'B',...}>", async: true, summary: "Restore the current solver/render state to Analyze Mark B.", traps: ["Same behavior and preconditions as goToMark('B')."], example: "await playgroundAPI.goToMarkB()" },
  analyzeAB: { args: ["options={steps=21,refine=25,timeoutMs=1800000,reaction?,pollIntervalMs?,saddleMethod?('auto'|'sweep'|'minmode'|'arclength'|'chain'),minmodeAlphas?,minmodeMaxiter?,arclengthInitialLoad?,arclengthMaxIcr?,chainImages?,chainIterations?,chainClimbing?=true,gaugeMode?('auto'|'projection'|'anchors'|'pin_321'|'pin_4corner'),contact?,contactD0?,contactD0Scale?,contactKc?,contactKcScale?,contactRefineMidpoints?}"], returns: "Promise<{summary,states,artifacts}|null>; null means the job was cancelled. Sweep h uses model.units.length, chain mode returns path_chain/rate_limiting_barrier, E/ΔE are uncalibrated model energy units", async: true, summary: "Run the :8741 A/B barrier analyzer for the stored Mark A/B endpoints, polling until done/error/cancelled and displaying E vs arc length/path rows.", traps: ["Runs the CLI-backed static analyzer; polish-confirmed barriers are labeled confirmed, otherwise the sweep peak remains an upper bound. Requires the local analyze server.", "saddleMethod is forwarded to scripts/analyze_ab.py --saddle-method. Use 'sweep' for scalar reaction sweeps, 'arclength' for MGDCM, 'minmode' for min-mode seeds, and 'chain' for reaction-coordinate-free chain-of-states/path_chain analysis.", "Chain uses delayed climbing-image plus energy-weighted redistribution by default; tune chainImages/chainIterations or pass chainClimbing:false for a diagnostic negative control.", "Chain cannot run with anchor-free rigid projection: pass gaugeMode:'pin_321' or add physical anchors. The Analyze panel automatically submits pin_321 for chain + Auto.", "No 120s client deadline: default safety limit is 30 minutes, and progress is visible at getAnalyzeState().job.progress / getState().analyze.job.progress.", "Energy is model energy, approximately 0.5*k*residual^2 with uncalibrated stiffness; do not read it as SI units.", "Uses Mark A's reaction by default; options.reaction can explicitly choose top_ring_z or node:<index>:z. Pass reaction:null to omit --reaction and let the CLI use its auto/chord reaction route."], example: "await playgroundAPI.analyzeAB({steps:21,refine:25,reaction:'node:12:z',saddleMethod:'sweep'}); await playgroundAPI.analyzeAB({saddleMethod:'chain',gaugeMode:'pin_321',chainImages:17,chainIterations:48,chainClimbing:true,timeoutMs:1800000})" },
  cancelAnalyze: { args: [], returns: "Promise<{jobId,status,progress?}|null>", async: true, internal: true, summary: "Cancel the currently running A/B analyzer job via POST /cancel/:jobId.", traps: ["Only active while getAnalyzeState().job.status === 'running'. The server marks the job cancelled immediately and kills the analyzer process group best-effort."], example: "await playgroundAPI.cancelAnalyze()" },
  scrubAnalyze: { args: ["index"], returns: "{index,h,E_rel}; h uses model.units.length, E_rel is model energy", summary: "Display one dumped analysis intermediate state in the 3D view without running the live solver.", traps: ["While a scrub state is shown, normal relax is gated so the solver cannot overwrite the inspected static state."], example: "playgroundAPI.scrubAnalyze(10)" },
  // ---- load ----
  listLibraryModels: { args: [], returns: "Promise<Array<{name,display_name,source,status,vert_count,heavy,category,special,reason,loadable,load_path,origins}>>", async: true, summary: "List the same OS manifest, local overlay, gallery demo, and retained presets that the human model library can load. Every entry is normalized and uniquely addressable by name.", traps: ["miura3x3_beta is a SPECIAL β=15° wedge-defect/snap-lock concept model; the standard plain 3×3 fixture is miura3x3.", "Distinct payloads may share display_name; use the unique name (for example kresling, kresling@svg, kresling@preset) when loading.", "status='ready' is importability, not proof that a fold is physically clean; also inspect special/reason and the normal fold diagnostics."], example: "const models = await playgroundAPI.listLibraryModels(); models.find(m => m.name === 'miura3x3')" },
  loadLibraryModel: { args: ["name", "options={materials:'file'|'keep'}"], returns: "Promise<{loaded:true,name,source,special,reason,load_path}>", async: true, summary: "Load a human-library model directly by the unique name returned by listLibraryModels(); gallery assets open flat, matching a gallery-card click. API default materials='file'.", traps: ["materials:'file' applies the JSON axial/crease/facet/fold_angle_scale declaration and is the default so export/import round trips reproduce mechanics. materials:'keep' preserves the current controls and reports params.stiffnessSource='user' plus stiffnessMismatch when they differ.", "Human gallery/import flows ask only when file/current values differ; API/headless never opens a dialog.", "miura3x3_beta is special; use loadLibraryModel('miura3x3') for the standard plain Miura sheet.", "async — await the load result, then poll getState().pending/settled before trusting relaxed positions or physics.", "Unsupported or unbaked/heavy entries fail loudly instead of silently choosing another model."], example: "await playgroundAPI.loadLibraryModel('miura3x3', {materials:'file'});" },
  loadModelPreset: { args: ["path (preset key or ./data/*.json)", "options={materials:'file'|'keep'}"], returns: "Promise<true>", async: true, summary: "Load one of the retained built-in research presets (see describe().presets). API default materials='file'; prefer listLibraryModels/loadLibraryModel for normal user-facing models.", traps: ["materials:'file' is the default and applies the JSON material declaration. materials:'keep' is observable as params.stiffnessSource='user' and stiffnessMismatch when divergent.", "miura3x3_beta is a special wedge-defect preset, not the standard 3×3; use loadLibraryModel('miura3x3').", "async — await it before reading getState(), or you read the previous model. After it resolves, also poll getState().pending===false for the first relax to settle."], example: "await playgroundAPI.loadModelPreset('kresling', {materials:'file'});" },
  loadModelPayload: { args: ["payload (origami_design_playground_v1 JSON)", "options={materials:'file'|'keep'}"], returns: "true | Promise<true> in store mode", summary: "Load an in-memory payload with API-default materials='file'. If current_state.positions/relaxed_3d and anchors are present, import restores that saved checkpoint exactly instead of advancing the solver.", traps: ["Use materials:'keep' only when intentionally overriding the file declaration; getState().params.stiffnessSource/stiffnessMismatch and the header badge expose the divergence.", "Payloads without current_state still relax fire-and-forget; poll getState().pending===false before trusting energy/strain."], example: "playgroundAPI.loadModelPayload(myJson, {materials:'file'})" },
  previewCandidate: { args: ["payload={id,label,rationale,verdict:('proposed'|'evaluated'|'rejected'),model,scores?}"], returns: "getPreviewState() snapshot", summary: "Show an AI candidate as isolated dashed ghosts in 3D and, when CP edges differ, in the crease-pattern pane; append its rationale and CP-diff status to the design trace without loading or committing the model or changing selection, undo history, or solver state.", traps: ["model uses the same origami_design_playground_v1 payload shape as loadModelPayload, but previewCandidate never passes it to the worker.", "Candidates without nodes/edges, or whose CP matches the committed CP, leave the CP overlay hidden and say 'No CP change' in the trace instead of silently skipping it.", "evaluated candidates are explicitly UNCAL; rejected candidates fade automatically after a short hold. Gold-confirm is never used by this preview layer."], example: "playgroundAPI.previewCandidate({id:'c3',label:'Candidate 3',rationale:'Lower hinge concentration',verdict:'evaluated',model:myJson,scores:{stiffness:0.62}})" },
  clearPreview: { args: [], returns: "true", summary: "Remove the current ghost preview. The bounded rationale history remains available for comparison and does not belong to the main design state.", traps: [], example: "playgroundAPI.clearPreview()" },
  getPreviewState: { args: [], returns: "{current,history,overlay,cpOverlayVisible,diffEdgeCount,cpOverlay,rejectedTimerActive,historyLimit}", summary: "Read the isolated 3D/CP preview layers and bounded rationale stream for invariant tests and twin observers.", traps: ["This is intentionally separate from getState(): previews are observational overlays, not committed design state.", "cpOverlayVisible is false and cpOverlay.message explains why when a candidate has no CP change; diffEdgeCount counts added, changed, flipped, and removed CP edges."], example: "playgroundAPI.getPreviewState().cpOverlay" },
  // ---- fold / params ----
  applyParams: {
    args: ["partial={rows,cols,angleDeg,foldProgress,axialStiffness,creaseStiffness,facetStiffness,discretization,iterationsPerStep}"],
    returns: "the resolved params object (readParams())", async: false,
    summary: "Master fold/geometry lever for the parametric Miura sheet. foldProgress 0→1 sets crease rest angles 0→178°. Rebuilds + relaxes asynchronously.",
    traps: [
      "FIRE-AND-FORGET: applyParams returns the requested params synchronously but the relax runs in the worker. getState() right after still shows the PREVIOUS solved energy/strain. Poll getState() until pending===false && converged===true (and maxFaceStrain stable across 2 polls) before trusting the result.",
      "foldProgress / foldPercent / restDepth are ALIASES that all move the SAME 0–1 fold slider. Pass a fraction in [0,1], NOT a percentage: foldPercent:50 is clamped to 1 (=100%) silently.",
      "RAMP for a clean fold and STOP at ~0.95, do NOT go to 1.0. Verified on a 6×6 Miura: ramp foldProgress 0→0.95 in 0.05 steps (polling settle each step) lands maxFaceStrain≈0.12. foldProgress≥0.97 is the near-flat singularity the continuous relaxer can't cross: it crumples to maxFaceStrain≈2–8. A single 0→1 jump also crumples (≈2.0).",
      "The default sheet IS a Miura (angleDeg=60). Setting angleDeg=0 makes an orthogonal grid that will not fold like a Miura.",
      "MID-RAMP SPIKE: at an intermediate step (observed at fp≈0.85) maxFaceStrain transiently jumps to ≈0.7, then recovers to ≈0.12 by 0.95. Same in browser and headless (path-independent). Don't abort on a transient spike — settle each step and judge by the final (0.95) strain.",
    ],
    example: "playgroundAPI.applyParams({rows:6,cols:6,angleDeg:60}); // then ramp foldProgress 0→0.95 in 0.05 steps, polling settle",
  },
  setStiffness: {
    args: ["{axialStiffness|axial?, creaseStiffness|crease?, facetStiffness|facet?} — both key forms accepted, partial ok"],
    returns: "the resolved params object (readParams())",
    async: false,
    summary: "Update the stiffness inputs and run the existing rebuild/relax path without changing sheet geometry. Works on both the parametric sheet and an imported document.",
    traps: [
      "Fire-and-forget like applyParams: poll getState().pending===false && converged===true before trusting downstream energy/strain.",
      "A stiffness change on an already-folded state requires the solver to re-equilibrate the existing geometry against the new bar/hinge stiffness — it is not a free instantaneous rescale. Expect a transient energy/strain spike immediately after the call that settles over the following relax iterations; do not read geometry mid-settle.",
      "An unrecognized key (anything other than axial/axialStiffness, crease/creaseStiffness, facet/facetStiffness) throws instead of silently no-op'ing — a caller typo must not read as 'stiffness unchanged'.",
    ],
    example: "playgroundAPI.setStiffness({axialStiffness:40, creaseStiffness:1.2, facetStiffness:1.2}) // or {axial:40, crease:1.2, facet:1.2}",
  },
  setNodeAnchor: {
    args: ["nodeId (canonical index or node selection id)", "axes=['x','y','z'] | [1,1,1] | {x,y,z}; [] clears"],
    returns: "the updated anchor {node,axes} or null when cleared/rejected",
    async: false,
    summary: "Set or clear per-axis node pin constraints using the same anchor path as the pin menu. Empty axes clears that node anchor.",
    traps: ["Fire-and-forget: the worker receives setAnchors asynchronously; poll getState().pending===false before judging the settled shape."],
    example: "playgroundAPI.setNodeAnchor('v_0', ['x','y','z']); playgroundAPI.setNodeAnchor(0, [])",
  },
  setCamera: {
    args: ["{azimuthDeg?, elevationDeg?, distance?, target?=[x,y,z], autoFit?, autoFitFillPercent?=50..150}"],
    returns: "{position,target,distance,azimuthDeg,elevationDeg,autoFit,autoFitFillPercent,autoFitEffective,viewFrame}",
    async: false,
    summary: "Set the 3D viewport camera and the same auto-fit mode/size exposed by the Simulate controls.",
    traps: ["Coordinates use the playground's Y-up camera convention. azimuthDeg rotates around +Y; elevationDeg is above the XZ plane.", "target uses rendered THREE world coordinates, NOT raw model/model-bbox coordinates. Under auto-fit, the fitted model centre is render-world [0,0,0]; use target:[0,0,0]. A subsequent auto-fit update re-owns that render origin.", "autoFitFillPercent is a bounding-sphere fit multiplier (50..150), not the measured pixel width/height of a non-square model. Values above 100 intentionally trade the conservative all-orientations margin for a larger current view, so inspect autoFitEffective/viewFrame for clipping."],
    example: "playgroundAPI.setCamera({azimuthDeg:90,elevationDeg:25,distance:6,target:[0,0,0],autoFit:true,autoFitFillPercent:94})",
  },
  testFoldStep: {
    args: ["{fp, maxMs=120, waitMs=16, iterationsPerStep?}"],
    returns: "Promise<{strain, maxFaceStrain, maxFacetBend, maxBarStrain, converged, pending, settled, positionsFinite, elapsedMs, idle{stalled,stallReason,relaxDriver}}>",
    async: true,
    summary: "Test-mode seam: move foldProgress toward fp and advance relax for a bounded wall-clock slice. Calls stay short so Chrome/CDP control returns between settle chunks.",
    traps: ["This is a gate helper, not a user workflow. Call it repeatedly until pending===false and settled/converged; do not run one long JS loop.", "It explicitly steps the worker instead of relying on rAF, so hidden/background tabs still make bounded progress. The returned idle.relaxDriver is 'manual' for this bounded slice."],
    example: "while (true) { const r = await playgroundAPI.testFoldStep({fp:0.92,maxMs:120}); if (!r.pending && r.converged) break; }",
  },
  testDriveOsFold: {
    args: ["fp, options={steps=100}"],
    returns: "Promise<{gateEngaged, gateReason, iframeCreated, iframeCount, osMaxStretch, finite, osLiveFoldError, diagnostics, elapsedMs}>",
    async: true,
    summary: "Test-mode OS lane seam: bypass DOM slider/rAF and directly pump the os_oracle live-fold backend once at fp.",
    traps: ["Only engages for imported developable JSON models. If gateEngaged=false, read gateReason/osLiveFoldEligibility.", "One call is intentionally bounded; call repeatedly from foreground Chrome for more settling."],
    example: "await playgroundAPI.testDriveOsFold(0.5)",
  },
  testCommitPositions: {
    internal: true,
    args: ["positions", "paramsPatch={}"],
    returns: "Promise<{positionsLength,energy,branchId,converged}>",
    async: true,
    summary: "Test seam: commit authoritative runtime positions into the current model via the same worker commit path used by goToMark(), without reloading the model or clearing Analyze marks.",
    traps: ["Positions must match the current model node count. This is for deterministic regression endpoints, not user-facing editing."],
    example: "await playgroundAPI.testCommitPositions(savedPositions)",
  },
  testSetAnalyzeResult: {
    internal: true,
    args: ["result=null"],
    returns: "{statesCount,scrubRowsCount,scrubMax}",
    summary: "Test seam: inject an analyzer response so row/state index mismatches can be regression-tested without rerunning the static solver.",
    traps: ["The payload must have the normal {summary,states,artifacts} response shape. This only updates the Analyze preview UI and never submits a server job."],
    example: "playgroundAPI.testSetAnalyzeResult(savedAnalyzeResponse)",
  },
  testRenderPNG: {
    args: ["options={type:'image/png'|'image/jpeg', quality?}"],
    returns: "data URL string",
    summary: "Test-mode pixel gate: synchronously renderer.render(scene,camera) into the real canvas and return canvas.toDataURL(), avoiding rAF/hidden-tab proxy false PASS.",
    traps: ["Use after a known failure-domain fold state, then inspect the returned pixel image. world.positions alone is not a visual gate."],
    example: "const png = playgroundAPI.testRenderPNG();",
  },
  testElementClientPoint: {
    args: ["id"],
    returns: "{x,y} client coordinates or null",
    summary: "Test-mode helper: project a selectable vertex/edge/face into the 3D canvas so Playwright can issue real mouse events.",
    traps: ["Does not select or mutate state by itself; intended only for interaction gates."],
    example: "const p = playgroundAPI.testElementClientPoint('v_42');",
  },
  testCreasePatternClientPoint: {
    args: ["id"],
    returns: "{x,y} client coordinates or null",
    summary: "Test-mode helper: project a selectable vertex/edge/face into the crease-pattern canvas using the live CP view transform.",
    traps: ["Does not select or mutate state by itself; intended only for interaction gates."],
    example: "const p = playgroundAPI.testCreasePatternClientPoint('e_3');",
  },
  // ---- edge edit / drive ----
  driveEdge: { args: ["id (canonical-edge:a,b or source e_* crease id)", "targetDeg (dihedral deg)"], returns: "true if accepted (queued/fired), false on bad pick", summary: "Drive ONE crease toward a target dihedral via a real relax. The headless/automation seam — prefer this over editEdge for folding a single crease.", traps: ["Result is async: read playgroundAPI.getDriveResult() after the relax settles (poll getState().pending===false). The driven realisedDeg usually won't equal targetDeg exactly (1-DOF compliance) — that is not a failure.", "Prefer the canonical-edge:a,b id returned by CP/3D selection; source e_* aliases are resolved to that same crease. A non-crease/boundary id returns false with a loud status.", "getState().driveTargetEdge, the panel picker, and getDriveResult().edgeId use the canonical id even when a source alias was passed."], example: "playgroundAPI.select(['canonical-edge:5,6']); playgroundAPI.driveEdge('canonical-edge:5,6', 178)" },
  flipSelectedEdge: { args: [], returns: "bool", summary: "Flip the M/V assignment of the currently selected crease.", traps: ["Requires a crease selected first via select() — a role==='crease' edge always qualifies; a role==='boundary' edge only qualifies if it is part of a declared weld pair (single declareWeldPair or foldWeldExplicitPairs) or is an already-welded seam edge (msg 4275: \"seam is just a crease\")."], example: "playgroundAPI.select(['e_3']); playgroundAPI.flipSelectedEdge();" },
  setSelectedEdgeTarget: { args: ["angleDeg"], returns: "bool", summary: "Set the target fold angle of the selected crease (does not drive the relax to it the way driveEdge does).", traps: ["Same selection eligibility as flipSelectedEdge — see its traps.", "Setting a boundary/seam edge still goes through the worker's editEdge — this call surfaces whatever the worker currently allows for that role; use proposeSeamPatternContinuation()/applySeamPatternContinuation() for the higher-level \"match a nearby internal crease\" workflow instead of picking a raw angle by hand."], example: "playgroundAPI.select(['e_3']); playgroundAPI.setSelectedEdgeTarget(-150);" },
  editEdge: {
    args: ["id", "patch={flip?, targetFoldAngleDeg?|angleDeg?}"], returns: "bool (false if selection failed)",
    summary: "Low-level select-then-edit of one crease. For DRIVING a crease use driveEdge() instead.",
    traps: ["Selection-dependent: it selects `id` first; a bad id returns false and does nothing.", "Editing an edge mutates the sheet's edit history and invalidates the parametric fold path (sheetIsUnedited becomes false) — after editEdge, applyParams fold sweeps may no longer behave as on a pristine sheet. Use driveEdge for automation; reload the preset to get a pristine fold path back."],
    example: "playgroundAPI.editEdge('e_3', {targetFoldAngleDeg:-150})",
  },
  setDriveBackend: { args: ["mode ('mock'|'api')"], returns: "the active backend", summary: "Force the drive backend. Normally leave on auto ('mock' until the worker emits driveResult).", traps: [], example: "playgroundAPI.setDriveBackend('mock')" },
  // ---- strain view (⑰, Shuto確定仕様 id 4086) ----
  setStrainView: {
    args: ["view ('off'|'axial'|'residual'|'bar')"], returns: "the view now in effect (invalid input falls back to 'off')",
    summary: "Select the strain color-by view: 'axial' = OS-style per-node bar strain (%, getState().nodeAxialStrain / maxBarStrainPct, per-node MAX-aggregated over incident bars — smooth vertex-color gradient across the surface). 'residual' = per-node hinge-residual (deg, getState().nodeHingeResidualDeg / maxHingeResidualDeg), same aggregation. 'bar' (msg 4262) = per-EDGE bar strain (%) — colors each bar/crease LINE by its OWN length-vs-restLength strain, not aggregated across a node's neighbors, so a single locally-stretched bar (e.g. seam frustration after a weld) shows up even when its neighbors are relaxed and the node-level axial view would average it away.",
    traps: ["axial/residual/bar each measure different quantities (bar strain % per-node-max, hinge residual deg per-node-max, bar strain % per-edge) with independently-set clips (axialClipInput/strainMaxInput/barClipInput) — do not compare their raw numbers across views.", "maxFaceStrain/maxHingeStrain are the pre-⑰ names for the same residual max; maxHingeResidualDeg is now canonical. maxBarStrainPct is the per-node-max axial number; 'bar' view's own per-edge values are NOT surfaced as a getState() array (read them off the rendered line color, or from getState().energyDiagnostics.bars[].length/restLength directly)."],
    example: "playgroundAPI.setStrainView('bar'); playgroundAPI.setStrainClip('bar', 2);",
  },
  getStrainView: { args: [], returns: "'off'|'axial'|'residual'|'bar'", summary: "The strain view currently in effect.", traps: [], example: "playgroundAPI.getStrainView()" },
  setFoldabilityColoring: {
    args: ["enabled (boolean)"], returns: "the coloring state now in effect",
    summary: "Toggle per-vertex local flat-foldability coloring (CP header 'foldability' button + a 3D node halo), driven entirely by computeVertexDiagnostics()'s existing Kawasaki (kawasakiDeltaDeg) and Maekawa (maekawaDelta/maekawaKnown) per-vertex diagnostics — no new geometry math. green = both conditions hold (within a 1deg Kawasaki tolerance); amber = either fails; boundary/weld/odd-degree vertices (kawasakiDeltaDeg === null) are left uncolored, not flagged as violations.",
    traps: ["These are NECESSARY local conditions only — satisfying them at every vertex does not by itself guarantee the whole sheet flat-folds (global layer-ordering/non-crossing constraints are a separate question)."],
    example: "playgroundAPI.setFoldabilityColoring(true)",
  },
  getFoldabilityColoring: { args: [], returns: "boolean", summary: "Whether foldability coloring is currently on.", traps: [], example: "playgroundAPI.getFoldabilityColoring()" },
  setKLabels: {
    args: ["enabled (boolean)"], returns: "the K-label state now in effect",
    summary: "Toggle the CP header 'K' button — full per-vertex Kawasaki-delta numeric labels on every internal vertex. Off by default: with foldabilityColoring on (also default), violation (amber) vertices still get their own small K label automatically even with this off — full mode is only for seeing every vertex's number at once.",
    traps: ["This is UI-only clutter control, not a data gate — computeVertexDiagnostics()/getState().vertexDiagnostics are unaffected either way."],
    example: "playgroundAPI.setKLabels(true)",
  },
  getKLabels: { args: [], returns: "boolean", summary: "Whether full per-vertex K numeric labels are currently on.", traps: [], example: "playgroundAPI.getKLabels()" },
  setStrainClip: {
    args: ["view ('axial'|'residual'|'bar')", "value (% for axial/bar, deg for residual)"], returns: "the clamped clip value now in effect for that view, or null for an unrecognized view",
    summary: "Set the color-scale clip for one strain view (residual clip is deg 1-180, axial/bar clip is % 0.1-100, default bar clip 2%). Closes a UI<->API parity gap (id 4119, extended msg 4262 for 'bar'): before this, the clip inputs were DOM-only, so a script driving purely via playgroundAPI/twin could not tighten a too-loose default clip.",
    traps: ["A clean/near-rest fold has small maxHingeResidualDeg/maxBarStrainPct — with the DEFAULT clip (residual 30deg, axial 5%, bar 2%) the surface/lines render as one uniform color and a canvas.png color-based gate cannot resolve anything. Read getState().maxHingeResidualDeg (residual) or .maxBarStrainPct (axial; bar view has no single getState() aggregate, it's per-edge) and set a clip close to that value BEFORE judging a render by color.", "Setting the clip for a view does not switch to it — call setStrainView() separately if the color view isn't already showing that view."],
    example: "playgroundAPI.setStrainView('residual'); playgroundAPI.setStrainClip('residual', playgroundAPI.getState().maxHingeResidualDeg || 1);",
  },
  getStrainClip: {
    args: ["view? ('axial'|'residual'|'bar', optional)"], returns: "a number if view is given, else {axial, residual, bar}",
    summary: "Read the current clip(s). Omit view to get all three at once.",
    traps: [], example: "playgroundAPI.getStrainClip('bar'); playgroundAPI.getStrainClip() // -> {axial, residual, bar}",
  },
  // ---- node/pin marker visibility (⑲, id 4143) ----
  setNodesVisible: {
    args: ["visible (bool)"], returns: "the visibility now in effect", summary: "Show/hide regular (non-anchored) node markers — the 3D-view 'Nodes' toggle. Untouched sessions seed marker size from the model; use setMarkerSize() or the View slider for an explicit persistent choice.",
    traps: ["Visibility and size are independent. A manual/API/restored-View marker size survives later topology and model-unit changes."],
    example: "playgroundAPI.setNodesVisible(true)",
  },
  getNodesVisible: { args: [], returns: "bool", summary: "Whether regular node markers are shown.", traps: [], example: "playgroundAPI.getNodesVisible()" },
  setPinsVisible: { args: ["visible (bool)"], returns: "the visibility now in effect", summary: "Show/hide anchor (pin) markers — the 3D-view 'Pins' toggle. Pins render larger and axis-colored (blue=z, green=xy, yellow=other) vs. regular nodes' smaller muted gray, so they stay identifiable even with both toggles on.", traps: [], example: "playgroundAPI.setPinsVisible(true)" },
  getPinsVisible: { args: [], returns: "bool", summary: "Whether pin markers are shown.", traps: [], example: "playgroundAPI.getPinsVisible()" },
  // ---- weld (close a tube) ----
  select: { args: ["ids (id | array of ids)"], returns: "array of the selected ids", summary: "Set the selection (edges/faces/nodes). Direct CP/3D clicks use this same state; selecting one editable crease also updates the Crease Drive target.", traps: ["For Crease Drive, select exactly one canonical crease id (or its source alias) with role 'crease' before setSelectedEdgeTarget()/driveEdge if you want the panel and 3D label to follow the same target.", "On compliant meshes, selecting a CP vertex keeps one CP id in selection but getState().selectedNodes expands to the corresponding 3D runtime node bundle."], example: "playgroundAPI.select(['canonical-edge:5,6']); playgroundAPI.driveEdge('canonical-edge:5,6', 178)" },
  selectByPatternVertex: { args: ["patternVertexId (e.g. v_zf_01, canonical-node:0, or numeric original/canonical index)", "options={append?,toggle?}"], returns: "{id,source,selection} or null; getState().selectedNodes contains the 3D runtime node bundle", summary: "Select one CP vertex and expand it to the corresponding 3D node bundle for compliant meshes.", traps: ["Uses compliant_model.old_to_new_nodes when present; pattern-unmapped runtime nodes are reported as 'unmapped N nodes' in the UI/status instead of being silently hidden.", "append:true matches CP shift-click and unions another vertex bundle into the current selection."], example: "playgroundAPI.selectByPatternVertex('v_zf_01'); playgroundAPI.getState().selectedNodes" },
  declareWeldPair: { args: [], returns: "bool", summary: "Store the currently selected two boundary edges as the single-pair live 3D gap-preview declaration.", traps: ["Requires exactly two boundary edges selected in the crease pattern.", "This preview declaration is separate from the explicit topology weld list: it does not feed proposeSeamPatternContinuation(). Call addExplicitWeldPair() as well when you need a seam M/V proposal."], example: "playgroundAPI.select(['e_column_0','e_column_6']); playgroundAPI.declareWeldPair();" },
  getDeclaredWeldPair: { args: [], returns: "{edgeIds,valid,gapPreview} or null", summary: "Return the declared weld pair and latest live gap preview.", traps: [], example: "playgroundAPI.getDeclaredWeldPair()" },
  clearDeclaredWeldPair: { args: [], returns: "true", summary: "Clear the declared weld pair and its 3D gap guide.", traps: [], example: "playgroundAPI.clearDeclaredWeldPair()" },
  weldSelectedEdges: { args: [], returns: "weld result / bool", summary: "Weld (identify) the currently selected boundary edge pair(s) — the step that closes a tube into a seam.", traps: ["Precondition: select() the matching boundary edge pair(s) first; check getSelectedWeldEdges() shows them. Use a preset built for welding (e.g. seam_cylinder, tri_prism_3square, kresling_foldweld).", "A successful weld preserves the current foldProgress instead of resetting to the model's open/default progress. Any attached soft spring is auto-detached after the welded model loads; the closed seam stays closed."], example: "playgroundAPI.select(seamPair); playgroundAPI.weldSelectedEdges();" },
  addExplicitWeldPair: { args: [], returns: "true if exactly two selected boundary edges were stored as an ordered pair", summary: "Append the currently selected A->B boundary-edge pair to the explicit topology weld list consumed by proposeSeamPatternContinuation() and weldExplicitPairs().", traps: ["Requires exactly two boundary edges selected.", "This is distinct from declareWeldPair(), which only owns the single-pair live 3D gap preview."], example: "playgroundAPI.select(['e_588','e_600']); playgroundAPI.addExplicitWeldPair();" },
  addExplicitWeldPairEdges: {
    args: ["idA (edge id or canonical-edge:a,b)", "idB"], returns: "true if stored",
    summary: "Headless equivalent of the CP's alt-drag \"declare mode\" gesture (edge midpoint -> edge midpoint): declare one weld pair directly by id, no prior select() needed. Same target state as addExplicitWeldPair()/proposeWeldPairsFromSelection().",
    traps: ["Both ids must resolve to boundary-role edges and be different edges."],
    example: "playgroundAPI.addExplicitWeldPairEdges('e_left_free_0', 'e_right_free_1');",
  },
  pairSelectedWeldEdgesInOrder: { args: [], returns: "true if selected boundary edges were split in half and paired in order", summary: "Build explicit pairs from two selected edge groups. Select group A then group B; each half is sorted along its boundary direction before pairing.", traps: ["Selection order defines the two groups; pass arrays as [all A edges..., all B edges...] for automation."], example: "playgroundAPI.select([...leftEdges, ...rightEdges]); playgroundAPI.pairSelectedWeldEdgesInOrder();" },
  pairSelectedWeldEdgesConsecutive: { args: [], returns: "true if the selection was paired by click order (1st-2nd, 3rd-4th, …)", summary: "Build explicit pairs by CLICK order — 1st↔2nd, 3rd↔4th, … Each pair welds as its own INDEPENDENT seam (seamPairs path), so disjoint slits and shared-vertex pinch pairs (e.g. the earwig diffuser's cut wedges) all work.", traps: ["Selection insertion order is authoritative — deselecting and reselecting an edge moves it to the end.", "Requires an even number (2+) of selected boundary edges.", "weldExplicitPairs() then sends these as seamPairs (per-pair folded-proximity correspondence), not the one-chain explicitEdgePairs resolver."], example: "playgroundAPI.select(['e_slit1a','e_slit1b','e_slit2a','e_slit2b']); playgroundAPI.pairSelectedWeldEdgesConsecutive(); playgroundAPI.weldExplicitPairs();" },
  // ---- multi-pair weld box-select (Shuto設計, msg 4250) ----
  selectEdgesInDevRect: {
    args: ["devX0", "devY0", "devX1", "devY1", "options={add:true}"], returns: "array of selected edge ids",
    summary: "Headless equivalent of the CP's shift-drag box-select: selects every edge whose crease-pattern midpoint falls inside a dev-space rectangle (the same coordinate space as getState().pattern nodes' `dev` field, not screen px — stable across zoom/pan). Adds to the current selection by default (options.add=false replaces it).",
    traps: ["Any edge role can match, not just boundary — pass through selectedWeldEdges()-style filtering (or just call proposeWeldPairsFromSelection(), which filters internally) if you only want boundary edges for weld pairing."],
    example: "playgroundAPI.selectEdgesInDevRect(-5, -5, 5, 5); playgroundAPI.proposeWeldPairsFromSelection();",
  },
  proposeWeldPairsFromSelection: {
    args: [], returns: "array of {pair:[edgeA,edgeB], flipped, valid, message}",
    summary: "Auto-pair the currently selected boundary edges by greedy nearest-compatible match (length/orientation, via the same check as declareWeldPair) — unlike pairSelectedWeldEdgesInOrder(), the input can be an UNORDERED set (e.g. from a box-select), not two pre-arranged halves. Writes the result into world.foldWeldExplicitPairs (== getExplicitWeldPairs()), the same reviewable multi-pair state the existing undo/clear/weldExplicitPairs tools already operate on — review the proposal (getExplicitWeldPairs(), or look at the CP: teal dashed connector = compatible, red = mismatched) before calling weldExplicitPairs().",
    traps: ["Requires an even number (2+) of selected boundary edges; returns [] otherwise.", "Greedy, not globally optimal — for unusual/ambiguous edge layouts, review the candidates and fix individual pairs with undoExplicitWeldPair()/addExplicitWeldPair() before welding."],
    example: "playgroundAPI.selectEdgesInDevRect(-20,-20,20,20); playgroundAPI.proposeWeldPairsFromSelection(); playgroundAPI.getExplicitWeldPairs();",
  },
  proposeSeamPatternContinuation: {
    args: ["edgeIds? (array filtering the explicit topology weld pairs; default = all getExplicitWeldPairs())"],
    returns: "{proposals: [{edgeId, selectionId, assignment, targetDeg, nearestDist, nearestCreaseId, source}], unresolved: [{pair, reason}]}",
    summary: "Pre-weld CP-stage \"pattern continuation\" (Shuto msg 4275): for each boundary pair registered in the explicit topology weld list, find the nearest parallel internal M/V crease and propose its assignment and target as the seam's design intent — read-only, does not edit anything.",
    traps: ["Requires at least one pair from addExplicitWeldPair()/addExplicitWeldPairEdges()/proposeWeldPairsFromSelection(); declareWeldPair() alone only creates the live 3D gap preview, so this method throws an actionable error instead of returning a silent empty result.", "edgeIds is only a filter over already-registered explicit pairs; if none match it throws. A registered pair with no parallel internal crease lands in `unresolved`, not a guess.", "This is a browser-side mirror of the worker's patternContinuationSeamTarget heuristic — the worker's directCpSeamTargetFromEdges reads whatever assignment/target you actually applied (via applySeamPatternContinuation/setSelectedEdgeTarget), not this preview."],
    example: "playgroundAPI.proposeSeamPatternContinuation()",
  },
  applySeamPatternContinuation: {
    args: ["edgeIds? (array filtering the explicit topology weld pairs; default = all getExplicitWeldPairs())"],
    returns: "{proposals, unresolved} (same shape as proposeSeamPatternContinuation)",
    summary: "Compute the same proposal as proposeSeamPatternContinuation() and actually apply it: sends a setTargetAngle editEdge for each resolved boundary edge (queued one at a time across relax steps), so the edge carries a real M/V + target BEFORE welding. This is what the \"propose seam M/V\" button in the Weld/seam panel calls.",
    traps: ["Same explicit-topology precondition as proposeSeamPatternContinuation(): declareWeldPair() alone is insufficient and fails loudly; call addExplicitWeldPair() first.", "Requires the worker to accept editEdge on a role==='boundary' edge (crease-ifying a declared seam edge) — see setSelectedEdgeTarget's traps.", "Edits are queued and applied one relax step at a time; poll getState().pending===false (or getExplicitWeldPairs()/select the edge and read getState().selectedEdge) to see when all proposals have landed."],
    example: "playgroundAPI.select(['e_517','e_529']); playgroundAPI.addExplicitWeldPair(); playgroundAPI.applySeamPatternContinuation();",
  },
  getExplicitWeldPairs: { args: [], returns: "array of [edgeA, edgeB]", summary: "Legacy-compatible current explicit topology weld pair edge list.", traps: ["Use getExplicitWeldPairDetails() for endpoint orientation/flipped state; this method intentionally preserves its old array shape for existing automation."], example: "playgroundAPI.getExplicitWeldPairs()" },
  getExplicitWeldPairDetails: { args: [], returns: "array of {index,edges,flipped,valid,message,endpointPairs,canonicalEndpointPairs}", summary: "Reviewable weld pair list including the endpoint correspondence that the CP overlay and soft-spring pre-aligner use.", traps: [], example: "playgroundAPI.getExplicitWeldPairDetails()" },
  flipWeldPair: { args: ["index (0-based)"], returns: "Promise<{index,edges,flipped,endpointPairs,...} | null>", async: true, summary: "Flip one explicit weld pair's endpoint correspondence. Same queued operation as the pair-row flip button.", traps: ["If a solver step is in flight, the flip is queued and the Promise resolves from the next applyState synchronization window. null means the index is invalid or the fold-weld preview owns the model."], example: "await playgroundAPI.flipWeldPair(0)" },
  attachSoftSprings: {
    args: ["pairs? (array of {id,edgeIds,edges,nodes,targetLength,stiffness,maxForce}; default = currently reviewed weld pair(s))", "options? ({tension?})"],
    returns: "bool",
    summary: "Pre-weld gap-closing tool (msg 4297): attach endpoint-to-endpoint threads across boundary-edge pair(s) so raising Contraction reels the seam toward coincident before welding — replaces 'fold to 0.97 and weld with a stretched seam bar'. Without pairs, defaults to (in order) foldWeldExplicitPairs, else the single declareWeldPair() declaration, else exactly 2 currently-selected boundary edges. Defaults tension to 'fully firm' (1, or the last value you set via setSoftSpringTension) so setSoftSpringContraction() alone does something visible — see its traps.",
    traps: ["Returns false with a status message if no pair can be resolved, or if a relax step is already in flight.", "For weld pairs, the browser resolves the pair-row endpoint orientation into node-to-node springs (A0->B0/A1->B1, or flipped A0->B1/A1->B0), so flipWeldPair() also flips the spring pre-aligner.", "Physics lives entirely in the worker (playground_soft_spring.js); getSpringState() reflects what the worker actually attached."],
    example: "playgroundAPI.select(['e_523','e_488']); playgroundAPI.declareWeldPair(); playgroundAPI.attachSoftSprings();",
  },
  detachSoftSprings: { args: [], returns: "true", summary: "Detach the soft spring (stops contracting the seam; existing gap does not un-close). Successful welds call this automatically after the welded model loads.", traps: [], example: "playgroundAPI.detachSoftSprings()" },
  setSoftSpringContraction: {
    args: ["contraction (0..1)"], returns: "bool",
    summary: "msg 4311: the PRIMARY reel-in control — shortens each attached pair's effective rest length from today's gap (0) toward fully coincident (1). This is what 'the thread gets shorter' means; ramp gradually (e.g. 0.1 steps) for a stable pull rather than jumping straight to 1.",
    traps: ["Produces zero force at tension=0 — attachSoftSprings() defaults tension to 1 for exactly this reason, but if you've explicitly set tension to 0 via setSoftSpringTension(), contraction alone will visibly do nothing until tension is raised again.", "Coalesced if a relax step is in flight (last value wins) — rapid slider drags don't queue every intermediate value.", "Un-latches world.settled so the continuous relax loop actually keeps stepping while it pulls (msg 4305's fix)."],
    example: "playgroundAPI.attachSoftSprings(); playgroundAPI.setSoftSpringContraction(0.6);",
  },
  setSoftSpringTension: {
    args: ["tension (0..1)"], returns: "bool",
    summary: "Secondary control (msg 4311 demoted this from primary): how firmly the thread is held — the force multiplier. 0 = the thread does nothing regardless of Contraction; attachSoftSprings() defaults this to 1 ('fully firm') unless you've explicitly set it before.",
    traps: ["No-op visually until attachSoftSprings() has run.", "Coalesced if a relax step is in flight (last value wins, applied once pending clears) — rapid slider drags don't queue every intermediate value."],
    example: "playgroundAPI.setSoftSpringTension(0.3)",
  },
  nudgeSoftSpring: {
    args: ["options? ({axis:'x'|'y'|'z'='z', gradientAxis:'x'|'y'|'z'='x', magnitude=80, profile:'sine'|'linear'|'quadratic'|'one-sided'='sine'})"],
    returns: "bool",
    summary: "One-shot symmetry-break: nudge positions out of plane (axis) as a function of position along gradientAxis, so a seam under contraction doesn't stall exactly symmetric — it commits to curling one way. Call once before/while ramping contraction, not continuously.",
    traps: ["Requires the spring to be attached first.", "This perturbs live positions directly (not a spring parameter) — a large magnitude can visibly kink the mesh; start small."],
    example: "playgroundAPI.attachSoftSprings(); playgroundAPI.nudgeSoftSpring({magnitude: 40}); playgroundAPI.setSoftSpringContraction(0.5);",
  },
  getSpringState: {
    args: [], returns: "{attached, params:{tension,stiffness,targetLength,contraction,maxForce}, pairs:[{id,edgeIds,edges,nodes,restLength,currentLength,attached,...}], warnings:[string...]} | null",
    summary: "Current soft-spring state plus browser-side observability warnings: a contraction that fails to reduce maxGap, or live maxBarStrainPct above 10. The warnings are intentionally fail-loud so twin automation can detect a thread whose force is not tracking its visible endpoints.",
    traps: [], example: "playgroundAPI.getSpringState()",
  },
  highlightSpringPair: {
    args: ["index (0-based worker pair index) | null"], returns: "the highlighted index or null",
    summary: "Show the same 3D thread/endpoint emphasis as hovering a Soft spring ledger row. null clears it; use the stable #N shown in that row, not its sorted visual position.",
    traps: ["Requires an attached spring; an out-of-range index simply clears the highlight."], example: "playgroundAPI.highlightSpringPair(0)",
  },
  setSoftSpringPreviewVisible: {
    args: ["visible (bool)"], returns: "bool",
    summary: "Show/hide the dashed ghost threads that the Attach button previews before a spring is attached. This is the same transient preview as pointer-hover, exposed for twin pixel verification.",
    traps: ["Only applies while detached and a reviewed weld pair is available."], example: "playgroundAPI.setSoftSpringPreviewVisible(true)",
  },
  setSoftSpringLinesVisible: { args: ["visible (bool)"], returns: "the visibility now in effect", summary: "Show/hide the 3D dashed spring-pair guide lines (the 'spring lines' toggle in the Soft spring panel).", traps: [], example: "playgroundAPI.setSoftSpringLinesVisible(false)" },
  getSoftSpringLinesVisible: { args: [], returns: "bool", summary: "Whether the 3D spring guide lines are shown.", traps: [], example: "playgroundAPI.getSoftSpringLinesVisible()" },
  setCreaseHighlight: { args: ["patch={visible?,width?,opacity?}"], returns: "{visible,width,opacity} now in effect", summary: "Live-adjust the 3D mountain/valley crease highlight (the View panel's 'Creases (M/V)' control): show/hide, line thickness (width px, clamped 1–12), and opacity (0.1–1). opacity multiplies the per-vertex alpha, so strain/energy fades still show through.", traps: ["width is CSS px on the fat LineMaterial (mountain/valley batches only); other batches (plain bars, facet-bend diagonals) are unaffected.", "opacity is a global dimmer on top of per-vertex alpha — it does not override strain/energy color fades."], example: "playgroundAPI.setCreaseHighlight({visible:true, width:6, opacity:0.7})" },
  getCreaseHighlight: { args: [], returns: "{visible,width,opacity}", summary: "Current 3D M/V crease highlight settings.", traps: [], example: "playgroundAPI.getCreaseHighlight()" },
  setAutoClip: { args: ["enabled (bool)"], returns: "bool now in effect", summary: "Auto-fit the active strain view's clip (bar/axial/residual) to the model's current strain distribution each frame — p98 of the per-element values, so the colormap spans the real range and one outlier can't wash it out. Applies to whichever strain view is active; a no-op while Strain view is off.", traps: ["Editing a clip input by hand turns this off (manual override wins).", "Fits to p98, not max — a lone extreme bar stays saturated but doesn't compress everything else into blue.", "In 'bar' view the fit uses per-EDGE bar strain (energyDiagnostics.bars length/restLength); axial uses per-node nodeAxialStrain×100; residual uses per-hinge nodeHingeResidualDeg."], example: "playgroundAPI.setStrainView('bar'); playgroundAPI.setAutoClip(true)" },
  getAutoClip: { args: [], returns: "bool", summary: "Whether Auto clip (fit strain-view clip to the live distribution) is on.", traps: [], example: "playgroundAPI.getAutoClip()" },
  setFaceAppearance: { args: ["patch={opacity?,flat?,color?}"], returns: "{opacity,flat,color} now in effect", summary: "General face appearance for the 3D surface: opacity (0–1, fade faces so edge/bar colours read through them), flat (bool — replace the glass/height face shading with one mono colour), and color (hex flat colour). Lets you neutralise the surface when focusing on bar strain.", traps: ["opacity is a pure material change; flat/color rebuild the surface vertex colours (updateSurface).", "flat only replaces the base colormap — selection highlight still tints the picked faces so selection stays visible.", "flat mono colour does NOT affect axial/residual PER-FACE strain shading semantics elsewhere; it just overrides what the surface draws.", "With strain view off and flat off, the surface renders as glass — tune it with setGlassAppearance()."], example: "playgroundAPI.setFaceAppearance({flat:true, opacity:0.35, color:'#20262b'})" },
  setGlassAppearance: { args: ["patch={transmission?,reflection?,roughness?,color?}"], returns: "{transmission,reflection,roughness,color} now in effect", summary: "Tune the 3D surface's glass look (only visible with strain view off and Flat faces off): transmission (0–1, see-through), reflection (0–1.5, env-map + clearcoat gloss), roughness (0–1, frost — 0 clear glass, higher frosted/tracing-paper), color (hex tint, applied as surface colour + volumetric attenuation for real tinted-glass depth). Live material tweak, no surface rebuild. Mirrors the View panel's Glass controls.", traps: ["No visible effect while a strain/energy/bar view is active or Flat faces is on — those override the glass surface.", "reflection drives both env-map reflection and clearcoat gloss; lower it if the surface looks too mirror-like.", "color tints via Beer-Lambert absorption over the panel thickness, so its saturation reads stronger the more transmissive/thick the glass is."], example: "playgroundAPI.setGlassAppearance({transmission:1, reflection:0.25, roughness:0.1, color:'#a9d3c8'})" },
  getGlassAppearance: { args: [], returns: "{transmission,reflection,roughness,color}", summary: "Current glass-look parameters for the 3D surface (see setGlassAppearance).", traps: [], example: "playgroundAPI.getGlassAppearance()" },
  saveViewDefaults: { args: [], returns: "{saved, prefs}", summary: "Persist the current View look (face/glass appearance, marker size + colour + visibility, crease M/V + flip highlight) as the boot default in this browser's localStorage. Mirrors the View panel's 'Save current' button. Model geometry / solver params / strain mode are NOT saved — only the visual settings.", traps: ["Per-browser (localStorage) — not synced across machines or profiles.", "Theme persists via its own key and is not part of this bundle.", "saved:false means localStorage was unavailable (private window)."], example: "playgroundAPI.saveViewDefaults()" },
  resetViewDefaults: { args: [], returns: "{reset, prefs}", summary: "Clear the saved View default and revert the live look to the factory defaults captured at boot. Mirrors the View panel's 'Reset' button.", traps: ["Reverts the current session's look immediately AND clears the saved default so the next reload is factory too."], example: "playgroundAPI.resetViewDefaults()" },
  getViewDefaults: { args: [], returns: "{current, saved, factory}", summary: "Inspect View-default state: current live settings, the saved localStorage prefs (or null), and the factory defaults captured at boot.", traps: [], example: "playgroundAPI.getViewDefaults()" },
  savePanelDefaults: { args: [], returns: "{saved, prefs}", summary: "Persist the WHOLE control panel as this browser's boot default: the View look (face/glass/markers/creases), the solver material (ka/kc/kb + iterations/step), and the section order + collapse state. Mirrors the Settings panel's 'Save current' button. Model geometry / strain mode are NOT saved.", traps: ["Per-browser (localStorage key origami-playground-panel-prefs-v1) — not synced across machines.", "Saved ka/kc/kb only seed the inputs; a loaded model file's own material still overrides them and raises the mat:file≠user mismatch flag (by design).", "saved:false means localStorage was unavailable (private window)."], example: "playgroundAPI.savePanelDefaults()" },
  resetPanelDefaults: { args: [], returns: "{reset, prefs}", summary: "Clear the saved panel default and revert the live panel (View + solver + section layout) to the factory defaults captured at boot. Mirrors the Settings panel's 'Reset' button.", traps: ["Reverts section order/collapse to the authored HTML defaults and clears both the panel-prefs and legacy view-prefs keys."], example: "playgroundAPI.resetPanelDefaults()" },
  getPanelDefaults: { args: [], returns: "{current, saved, factory}", summary: "Inspect global panel-default state: current {view,solver,layout}, the saved localStorage bundle (or null), and the factory {view,solver} captured at boot.", traps: [], example: "playgroundAPI.getPanelDefaults()" },
  getFaceAppearance: { args: [], returns: "{opacity,flat,color}", summary: "Current 3D face appearance settings.", traps: [], example: "playgroundAPI.getFaceAppearance()" },
  setNodeAppearance: { args: ["patch={opacity?,color?}"], returns: "{opacity,color} now in effect", summary: "Node marker appearance: opacity (0–1) and a flat colour. Independent of face/line materials (changing those never alters nodes). Uses a flat material colour because per-instance colour doesn't render on this three build; selection/pin nodes stay distinguished by marker SIZE, not hue.", traps: ["color is one flat colour for ALL nodes — the per-node hue (pin axes etc.) is a known non-rendering limitation, so this replaces the near-black default with a visible flat colour.", "opacity is on the node InstancedMesh material only."], example: "playgroundAPI.setNodeAppearance({opacity:0.6, color:'#c8d0d6'})" },
  getNodeAppearance: { args: [], returns: "{opacity,color}", summary: "Current node marker appearance settings.", traps: [], example: "playgroundAPI.getNodeAppearance()" },
  setCpPaneCollapsed: { args: ["collapsed (bool)"], returns: "{collapsed,changed}", summary: "Show or collapse the crease-pattern pane through the same state transition as #cpCollapse; persisted in localStorage.", traps: ["Strict boolean only.", "Setting the current value is an identity with changed=false."], example: "playgroundAPI.setCpPaneCollapsed(true)" },
  getCpPaneCollapsed: { args: [], returns: "bool", summary: "Whether the crease-pattern pane is currently collapsed.", traps: [], example: "playgroundAPI.getCpPaneCollapsed()" },
  setAsideCollapsed: { args: ["collapsed (bool)"], returns: "{collapsed,changed}", summary: "Show or collapse the right control panel through the same state transition as #asideCollapse; persisted in localStorage.", traps: ["Strict boolean only.", "Setting the current value is an identity with changed=false."], example: "playgroundAPI.setAsideCollapsed(true)" },
  setMarkerSize: { args: ["size (number, 0.01..0.20)"], returns: "{size,changed}", summary: "Set the screen-stable 3D node-marker radius through the same path as the Marker size slider; the choice persists across model topology/unit changes.", traps: ["Values must be finite numbers inside the slider's 0.01..0.20 range; out-of-range and coercible non-numbers fail loudly rather than clamping silently.", "Setting the current size returns changed=false and leaves geometry untouched, but still establishes that displayed value as the explicit View choice.", "An explicitly restored View snapshot may intentionally replace the current size."], example: "playgroundAPI.setMarkerSize(0.04)" },
  getMarkerSize: { args: [], returns: "number", summary: "Current screen-stable 3D node-marker radius.", traps: ["Before any explicit UI/API/saved-View choice, the first/new model topology may seed an automatic size from its median bar length."], example: "playgroundAPI.getMarkerSize()" },
  setFlipHighlight: { args: ["patch={visible?,deadbandDeg?}"], returns: "{visible,deadbandDeg} now in effect", summary: "Flipped-crease overlay on the crease pattern (View panel 'Flipped creases'): lemon over each crease whose LIVE fold direction is opposite its scheduled M/V. The inner lemon stroke is solid for live M and dashed for live V, matching the base CP language. Pure CP overlay (no geometry/material change). deadbandDeg (0–90, default 15) ignores near-flat/smoothed creases.", traps: ["'Flipped' is the honest primitive, NOT 'snapped' — a flip only implies a snap for miura+local-non-developable; regular bistability flips too.", "Only creases (kind==='crease') are considered; facet-bend hinges are ignored.", "Live theta is recomputed from current positions and the source hinge model; cached energyDiagnostics.thetaDeg is deliberately not trusted because OS-fold can leave it stale."], example: "playgroundAPI.setFlipHighlight({visible:true, deadbandDeg:15})" },
  getFlipHighlight: { args: [], returns: "{visible,deadbandDeg}", summary: "Current flipped-crease overlay settings.", traps: [], example: "playgroundAPI.getFlipHighlight()" },
  setFlipDeadband: { args: ["deadbandDeg (number, 0..45)"], returns: "{deadbandDeg,changed}", summary: "Set the CP flipped-crease deadband through the same path and range as the Flip deadband slider.", traps: ["Finite numbers only; values outside the UI's 0..45° range fail loudly instead of being silently clamped."], example: "playgroundAPI.setFlipDeadband(12)" },
  getFlippedEdges: { args: ["deadbandDeg? (default world.flipHighlight.deadbandDeg=15)"], returns: "[{edge:[r0,r1],canonical:[c0,c1]|null,patternEdgeId,flipped:true,liveAssignment,thetaDeg,restDeg,residualDeg,assignment,source,measurementSource:'positions-recomputed'}...]", summary: "The flipped creases themselves (same positions-derived detection the overlay draws): creases whose current thetaDeg sign is opposite the static M/V assignment (restDeg sign is only a fallback when assignment is absent). edge = runtime node indices; canonical/patternEdgeId resolve to the CP edge (works welded & unwelded).", traps: ["Independent of the overlay toggle — reads current positions directly.", "An empty array can mean no flip or unavailable live hinge geometry; getCpLines().liveFlip reports availability/reason explicitly.", "canonical/patternEdgeId are null if a runtime→canonical→pattern mapping can't be resolved (shouldn't happen for a normally-built pattern)."], example: "playgroundAPI.getFlippedEdges(15)" },
  setEdgesAssignment: { args: ["action ('M'|'V'|'neutral'|'flip')", "ids? (array of canonical-edge / edge ids; default = current box-selection)"], returns: "{queued:N} — number of edges actually queued for change", summary: "Bulk-set the mountain/valley of many creases at once (the edit/weld panels' 'Set M / Set V / Neutral / Flip' on a box-selection). Only touches creases that actually change ('Set M' skips already-M), keeping magnitude and flipping the fold-angle sign. 'neutral' flattens the crease (target 0, assignment 'B') so it renders white like a border. Efficient fix for a Miura whose auto-proposed seam M/V collapsed to one assignment. Runs as a sequential editEdge batch (same progress bar as seam propose).", traps: ["Negative target = mountain, positive = valley; 'neutral' = flat (assignment B).", "An edge with no fold magnitude yet (a declared seam boundary edge) gets the median internal-crease |angle| so it folds to the sheet's depth. Undeclared boundaries, facets, non-simulation creases, unknown ids, and unknown actions fail loudly before anything is queued.", "Sequential (one solve per edge) — poll pending/converged before trusting the result, like any batch.", "ids accepts canonical-edge:a,b or e_* ids; omit to act on the live box-selection.", "Assigning the already-current value is an identity: {queued:0} and no edit-history append."], example: "playgroundAPI.setEdgesAssignment('neutral', ['canonical-edge:41,42'])" },
  getCpLines: { args: [], returns: "{mode,dirty,readOnly,readOnlyReason,unavailableReason,liveFlip:{available,reason,measurementSource,deadbandDeg,creaseCount,flippedCount},seamEdgeIds,vertices:[...],faces:[...],lines:[{...,assignment,designAssignment,assignmentSource,flipped,liveThetaDeg,liveAssignment,flipAvailable,flipMeasurementSource,flipReason,flipDeadbandDeg}]}", summary: "Read the selectable flat CP geometry plus positions-derived live M/V flip metadata on every line. assignment/designAssignment is the current scheduled value used by CP/3D rendering (including worker edits); liveAssignment is the physical sign recomputed from current xyz. Welded closed models return the captured pre-weld development as readOnly=true; seam copies intentionally share their live canonical edge id and therefore the same live flip state.", traps: ["Outside CP-edit mode, lines are rebuilt from the current authoritative pattern on every call; a cached pre-edit CP snapshot is never returned after setEdgesAssignment/editEdge.", "assignmentSource says current-pattern, cp-edit-staged, or captured-pre-weld-pattern. flipMeasurementSource='positions-recomputed' is the independent physical measurement; do not treat scheduled assignment as measured geometry.", "Faces are individual solver triangles (canonical-face:N), not logical quad panels.", "Facet triangulation edges remain subordinate (fine dotted or hidden); face selection does not make those diagonals visually dominant.", "Coordinates are flat development coordinates, while liveThetaDeg/flipped are recomputed from current folded xyz.", "Boundary/manual lines without a live crease hinge have flipAvailable=false and flipped=false; inspect flipReason instead of treating false as a measurement.", "If an already-welded import has no captured pre-weld payload, selectable arrays are empty and unavailableReason=pre_weld_cp_unavailable; the method still does not throw."], example: "const cp=playgroundAPI.getCpLines(); const flipped=cp.lines.filter((line)=>line.flipped)" },
  setCpEditMode: { args: ["on (bool)"], returns: "bool", summary: "Toggle Edit CP mode; normal CP selection gestures are gated while on.", traps: ["Edits remain browser-local until applyCpEdits().", "Welded closed CP is read-only: enabling edit mode or calling a direct edit API throws code welded_cp_read_only."], example: "playgroundAPI.setCpEditMode(true)" },
  getCpEditMode: { args: [], returns: "bool", summary: "Whether Edit CP mode is active.", traps: [], example: "playgroundAPI.getCpEditMode()" },
  setCpSnapOptions: { args: ["patch={vertices?,intersections?,edges?,normals?,axis?('off'|'X'|'Y'),radiusPx?}"], returns: "{vertices,intersections,edges,normals,axis,radiusPx}", summary: "Configure the CP EDITOR snapping controls used by both UI gestures and addCreaseLine()/moveCpVertex().", traps: ["Vertex/intersection/edge snaps retain that priority; normal-direction snap is opt-in and only applies to a free new-line endpoint.", "Axis X/Y is a hard direction constraint and wins over a positional snap coordinate on the constrained axis.", "Unknown keys and invalid types throw loudly; radiusPx is clamped to 1–40."], example: "playgroundAPI.setCpSnapOptions({normals:true, axis:'off', radiusPx:12})" },
  getCpSnapOptions: { args: [], returns: "{vertices,intersections,edges,normals,axis,radiusPx}", summary: "Read the live CP EDITOR snap/direction settings.", traps: ["Settings persist for the browser session when Edit CP mode is toggled off/on."], example: "playgroundAPI.getCpSnapOptions()" },
  addCreaseLine: { args: ["x1", "y1", "x2", "y2", "assign='M'"], returns: "{id,x1,y1,x2,y2,assignment,snaps}", summary: "Add one dev-space M/V/B line using the same ~8px vertex > intersection > projection > free snapping as the UI.", traps: ["Zero-length, overlapping, duplicate, and outside-sheet lines throw loudly."], example: "playgroundAPI.addCreaseLine(0,0,10,10,'V')" },
  deleteCreaseLines: { args: ["edgeIds"], returns: "removed line ids", summary: "Delete uncommitted crease lines by CP edge id.", traps: ["Sheet boundary deletion is rejected atomically and loudly."], example: "playgroundAPI.deleteCreaseLines(['canonical-edge:0,2'])" },
  moveCpVertex: { args: ["vertexId", "x", "y"], returns: "{vertexId,point,snap,affectedEdges}", summary: "Move one CP vertex in dev space, updating every incident line endpoint.", traps: ["Moves that create zero-length or duplicate/overlapping lines throw and leave the line set unchanged."], example: "playgroundAPI.moveCpVertex('canonical-node:2', 12, 8)" },
  undoCpEdit: { args: [], returns: "Promise<{changed,kind,editUndoDepth,editRedoDepth,applyUndoDepth,applyRedoDepth}>", async: true, summary: "Undo exactly one CP line edit, or cross the latest Apply boundary by reloading the saved pre-Apply payload without recompiling it.", traps: ["An empty history is a no-op with changed=false.", "Apply-boundary undo is asynchronous; await it before reading model/fold/anchor/weld state.", "Cmd/Ctrl+Z calls this same transition while Edit CP mode is active."], example: "await playgroundAPI.undoCpEdit()" },
  redoCpEdit: { args: [], returns: "Promise<{changed,kind,editUndoDepth,editRedoDepth,applyUndoDepth,applyRedoDepth}>", async: true, summary: "Redo exactly one CP edit or Apply-boundary restoration previously undone by undoCpEdit().", traps: ["A new CP edit clears the redo branch.", "Cmd/Ctrl+Shift+Z calls this same transition while Edit CP mode is active."], example: "await playgroundAPI.redoCpEdit()" },
  applyCpEdits: { args: [], returns: "Promise<{appliedOps,identity,sourceModel,nodeCount,triangleCount,payload}>", async: true, summary: "Apply CP edits: zero edits is an exact identity with no /convert call; otherwise compile through POST /convert?kind=svg using a model-scale vertex tolerance, reload flat, and retain the prior payload for undoCpEdit().", traps: ["The edited Apply result starts from converted topology, but undoCpEdit restores the exact pre-Apply exported payload (including fold, anchors, and welded topology) without another /convert call.", "identity=true means zero edits: the live model is untouched and no Apply undo boundary is created."], example: "await playgroundAPI.applyCpEdits()" },
  revertCpEdits: { args: [], returns: "{reverted:N}", summary: "Discard every uncommitted CP line-set edit since the current model load/Apply.", traps: ["Apply is the commit boundary; Revert does not cross it."], example: "playgroundAPI.revertCpEdits()" },
  markDiffReference: { args: [], returns: "{creases:N, refLabel}", summary: "Differential analyzer: snapshot the current per-crease dihedral (thetaDeg, recomputed FROM POSITIONS so it is immune to the OS-fold thetaDeg-cache staleness) as a reference. Afterwards every crease on the CP and 3D is coloured by |Δθ| = |current − reference| (magnitude of change; unchanged = grey, larger = orange→red), live as you deform. Reveals where a snap moved creases; the global axial-dominated residual cancels because it's in the reference too.", traps: ["Colour is |Δθ| MAGNITUDE only — smoothed-vs-deepened direction is not encoded (signed Δθ conflates M/V; a Δ|θ| version is deferred).", "Keyed by canonical edge, so it survives fold/relax/weld remaps.", "Only creases (kind==='crease'); boundary/facet edges are ignored.", "Reference θ is recomputed from world.positions — call after positions are current."], example: "playgroundAPI.markDiffReference(); /* fold/snap */ playgroundAPI.getDiffDistribution()" },
  clearDiffReference: { args: [], returns: "{active:false}", summary: "Clear the differential reference and turn the Δθ colouring off.", traps: [], example: "playgroundAPI.clearDiffReference()" },
  getDiffDistribution: { args: [], returns: "{active, refLabel, clipDeg, count, changed, maxAbsDeg, meanAbsDeg, rows:[{edgeKey, deltaDeg}...]} | null", summary: "The live Δθ distribution vs the marked reference: per-crease change plus summary stats (max/mean |Δθ|, how many creases changed >5°). null if no reference is marked. This is how a twin reads the snap-change field numerically.", traps: ["null before markDiffReference().", "deltaDeg is signed (current − reference); rows are per canonical edge key."], example: "playgroundAPI.getDiffDistribution()" },
  setDiffClip: { args: ["patch={autoClip?,clipDeg?}"], returns: "{clipDeg,autoClip}", summary: "Colour-scale for the differential view: autoClip fits ± range to the live Δθ p98; clipDeg sets it manually (and turns autoClip off).", traps: ["Editing clipDeg turns autoClip off.", "clipDeg is the ± saturation bound in degrees (1–180)."], example: "playgroundAPI.setDiffClip({clipDeg:90})" },
  getVertexFoldabilityLive: { args: ["deadbandDeg? (default 15)"], returns: "[{id, canonicalIndex, liveMountain, liveValley, liveMaekawaAbs, liveMaekawaSatisfied, scheduledMountain, scheduledValley, kawasakiDeltaDeg, flatCreaseCount}...]", summary: "Per internal vertex, M/V counts recomputed from CURRENT POSITIONS (neg=M, pos=V) — unlike world.vertexDiagnostics.maekawaDelta which uses the SCHEDULED assignment (so it can't see the live config). liveMaekawaSatisfied=false marks a vertex sitting off its designed foldable config.", traps: ["NOT an independent snap-vertex detector: for M/V-flip snaps a vertex's live |M-V|≠2 iff it touches a flipped crease — derivative of getFlippedEdges(). Its future value is branch-switch bistability, where signs DON'T flip.", "Only internal vertices are returned.", "Needs current positions plus a matching source hinge model; stale cached hinge theta is not used."], example: "playgroundAPI.getVertexFoldabilityLive()" },
  getPanelLayout: { args: [], returns: "{order:[sectionId...], collapsed:{sectionId:bool}} | null", summary: "The control panel's live section arrangement — drag-reorder order + per-section collapsed state (persisted in localStorage). Use it to read the current layout (e.g. to bake it into the HTML data-section order / data-section-default defaults).", traps: ["Reflects this browser's saved layout (localStorage origami.playground.layout.v1), not the HTML defaults — read it after the user has arranged the panel.", "Returns null if the panel manager hasn't initialised yet."], example: "playgroundAPI.getPanelLayout()" },
  setPanelLayout: { args: ["layout={order?,collapsed?}"], returns: "{order,collapsed,changed}", summary: "Apply and persist the right-panel section order and/or per-section collapse state through the panel manager used by drag-reorder and title clicks.", traps: ["When supplied, order must be an exact permutation of every live section id; unknown, missing, or duplicate ids fail loudly.", "collapsed is a partial patch, but every key must be a live section id and every value a strict boolean.", "An unchanged patch is an identity with changed=false."], example: "const p=playgroundAPI.getPanelLayout(); playgroundAPI.setPanelLayout({order:[...p.order].reverse(),collapsed:{view:false}})" },
  getHingeResiduals: {
    args: [],
    returns: "{rows:[{edge_key, thetaDeg, restDeg, residualDeg}...], maxResidualDeg, meanResidualDeg, energy} | null",
    summary: "msg 4361/4363 (weld-collapse investigation): live per-crease (θ−rest) residual — a seam overfolding into a wrong rest angle shows up here as a residual spike before it's visible anywhere else. Prefers state.playgroundModel.hingeResiduals/totalEnergy (the welded payload's own baked-in snapshot, measured at weld-close time — same numbers the stage-B force-neutrality check relies on, used verbatim); falls back to reshaping state.hinges' existing thetaDeg/restDeg for live observation on any model between/before welds. Neither path independently recomputes the physics.",
    traps: ["null before any model is loaded.", "facet-bend hinges are excluded in the fallback path (crease-fit residual only — see maxFacetBend for facet bending); the welded-payload path's contents are whatever the worker's hingeDiagnostics included.", "The welded-payload branch is a snapshot frozen at weld-close time, not a per-step live value — after further folding/relaxing a welded model, it still reflects the moment of the weld until you weld again. The fallback branch IS live per-step.", "Recomputed fresh from whatever state just landed, never cached — call again after each fold/weld/relax action."],
    example: "playgroundAPI.getHingeResiduals().maxResidualDeg",
  },
  undoExplicitWeldPair: { args: [], returns: "true", summary: "Remove the most recently added explicit weld pair.", traps: [], example: "playgroundAPI.undoExplicitWeldPair()" },
  removeExplicitWeldPair: {
    args: ["index (0-based, matches getExplicitWeldPairs()'s array order and the pair list row's displayed N-1)"],
    returns: "bool",
    summary: "msg 4382: remove exactly ONE declared pair by index — the targeted counterpart to undoExplicitWeldPair() (last-only) and clearExplicitWeldPairs() (all). This is what each pair-list row's ✕ button calls.",
    traps: ["Returns false with a status message for an out-of-range index, or while a relax step is in flight / the fold-weld view is active.", "If the list becomes empty, this also drops seamProposalApplied (msg 4352) so a later reset() won't try to reapply a seam M/V propose against zero pairs."],
    example: "playgroundAPI.removeExplicitWeldPair(1)",
  },
  setFoldWeldHoverPairIndex: {
    args: ["index (0-based) | null"],
    returns: "the hover index now in effect",
    summary: "msg 4382: the same highlight a user hovering a pair-list row gets (that pair's two boundary edges + connector brighten, the rest dim) — set programmatically for scripted/twin pixel verification. null clears the highlight.",
    traps: [], example: "playgroundAPI.setFoldWeldHoverPairIndex(0)",
  },
  clearExplicitWeldPairs: { args: [], returns: "true", summary: "Clear explicit topology weld pairs.", traps: [], example: "playgroundAPI.clearExplicitWeldPairs()" },
  weldExplicitPairs: { args: [], returns: "fold-weld request id / null", summary: "Run foldWeldClose with the explicit pair list, bypassing proximity auto-pairing.", traps: ["Uses the current MVP strip-cylinder closure seed; judge the result visually.", "Preserves the current foldProgress and auto-detaches any soft spring after success."], example: "playgroundAPI.weldExplicitPairs();" },
  runFoldWeldClose: { args: ["opts={}"], returns: "requestId (number; fire-and-forget)", summary: "Start the asynchronous fold→weld→close pipeline on a weld-fixture preset (stageA→stageB→promote).", traps: ["The numeric return is only a request id, not the fold-weld result. Wait for getFoldWeld().stageB, or in store mode for getStoreState().documentRevision to increase by 1, before reading the committed result.", "Operates on the fold-weld fixture; load a *_foldweld / tri_prism preset first. Enters the fold-weld view (postStep relax is gated there) until the welded payload is promoted or exitFoldWeld() is called.", "Preserves the current foldProgress and auto-detaches any soft spring after success."], example: "const before=playgroundAPI.getStoreState().documentRevision; playgroundAPI.runFoldWeldClose(); /* poll until documentRevision===before+1 */" },
  exitFoldWeld: { args: [], returns: "true", summary: "Leave the fold-weld view and resume normal continuous relax.", traps: [], example: "playgroundAPI.exitFoldWeld()" },
  setFoldWeldView: { args: ["view ('A'|'B')"], returns: "the active view or null", summary: "Switch between fold-weld stage A and stage B render.", traps: [], example: "playgroundAPI.setFoldWeldView('B')" },
  // ---- snap ----
  snapPush: { args: ["deltaH (mm, push top ring down by this much)"], returns: "the applied deltaH", summary: "Compatibility wrapper for models with explicit push candidates; it drives that selected half through driveSelection(). RAMP Δh up gradually, then snapRelease().", traps: ["It never guesses a ring by bounding-box/PCA. Without explicit candidates or an existing equal-half drive selection it fails loudly.", "Each ramp step is a signed displacement along the measured ring axis, never an absolute world coordinate; this keeps translated legacy presets in the solver's coordinate frame.", "snapPush(0) is an identity on a freshly loaded model.", "The continuous relax is GATED while pushing (the hold persists) — nothing relaxes until snapRelease().", "A clean snap needs a RAMP: increase Δh in steps, then release — a single large push can jam."], example: "for (const dh of [2,4,6,8]) playgroundAPI.snapPush(dh); playgroundAPI.snapRelease();" },
  driveSelection: { args: ["options={direction:[dx,dy,dz],distance,nodes?,iterations=80} | {axis:'z',delta?|target?,axes?,nodes?,iterations=80}"], returns: "{active,phase,pending,nodes,axis,axes,requestedDirection,usedDirection,directionApproximated:false,approximationReason:null,mode,distance,delta,target,...}", summary: "Drive explicitly supplied nodes or the current selection. direction+distance is the canonical vocabulary and is applied as an exact normalized 1D linear constraint, leaving both orthogonal directions free; axis delta/target remains compatibility sugar.", traps: ["usedDirection is the exact normalized vector sent to the worker; directionApproximated remains false. In direction mode axes is null because this is not a Cartesian world-axis mask.", "direction entries must be actual finite numbers (null/undefined/numeric strings/booleans/arrays are rejected) and the vector must be non-zero. distance:0 is an identity no-op.", "Fixed Cartesian DOFs may project or fully block an individual node's linear constraint; inspect getState().linearConstraintProjections instead of assuming every selected node retained the requested direction.", "An empty current selection fails loudly; it never falls back to a shape-specific ring heuristic or all nodes.", "Fire-and-forget: wait for getSelectionDrive().pending===false before another relative displacement. Absolute axis targets may be queued."], example: "playgroundAPI.select(['canonical-node:6','canonical-node:7']); playgroundAPI.driveSelection({direction:[0.346,0.929,-0.129],distance:-4}); /* wait */ playgroundAPI.releaseSelection();" },
  releaseSelection: { args: ["options={iterations=400} | iterations"], returns: "bool", summary: "Release the active generic selection drive and relax freely; safe to queue immediately behind its in-flight drag, matching pointer-up semantics.", traps: ["Returns false when no generic selection drive is active."], example: "playgroundAPI.releaseSelection({iterations:800})" },
  getSelectionDrive: { args: [], returns: "{active,phase,pending,nodes,axis,axes,requestedDirection,usedDirection,directionApproximated,approximationReason,mode,distance,delta,target,...}", summary: "Read the active/releasing selection drive, exact normalized direction sent to the worker, nodes, and predicted target points. For equal halves, referenceHeight/referenceAxisVector freeze the pre-drive centroid direction for getSnap().", traps: ["active=false with phase='releasing' means the hold has been dropped but release relaxation is still pending.", "usedDirection reports the submitted linear direction; fixed-DOF projection/blocking is per-node worker output in getState().linearConstraintProjections."], example: "playgroundAPI.getSelectionDrive()" },
  driveNodeZ: { args: ["node", "targetZ", "iterations=80"], returns: "bool", summary: "Backward-compatible single-node z wrapper over driveSelection({nodes:[node],axis:'z',target:targetZ}).", traps: ["Fire-and-forget: poll getSelectionDrive().pending===false before the next ramp step.", "Use releaseNodeDrive() or releaseSelection() to drop the hold and let the model relax into a basin."], example: "playgroundAPI.driveNodeZ(6, 25.0); /* wait */ playgroundAPI.releaseNodeDrive();" },
  releaseNodeDrive: { args: ["iterations=400"], returns: "bool", summary: "Backward-compatible wrapper over releaseSelection({iterations}).", traps: ["Returns false when no generic selection drive is active."], example: "playgroundAPI.releaseNodeDrive(800)" },
  snapRelease: { args: [], returns: "true", summary: "Release the pushed top ring (free relax) so momentum carries the structure into the folded basin. Read getSnap().basin after.", traps: ["Push the top down first (snapPush) — releasing with no push does nothing."], example: "playgroundAPI.snapRelease(); playgroundAPI.getSnap().basin;" },
  snapReset: { args: [], returns: "true", summary: "Reset the snap test (clears the hold and committed snap so you can push again).", traps: [], example: "playgroundAPI.snapReset()" },
  replayReferenceSnapPath: { args: [], returns: "bool", summary: "Replay the recorded reference snap trajectory (deterministic demo/regression path).", traps: [], example: "playgroundAPI.replayReferenceSnapPath()" },
  // ---- selection / visual ----
  highlight: { args: ["ids", "options={color?,label?} | color string (legacy)"], returns: "array of the normalized ids highlighted", summary: "⑫ 共同注視: the AI's \"point at this\" seam — glow a set of canonical elements in both the 3D view and the CP, with an optional floating text label (canonicalGazeLabel() format recommended: 'canonical-edge:83,139 · M · 現在 +25.8°'). The overlay is baked into canvas.png/cp.png via the twin push, so a human looking at the same tab sees exactly what the AI is pointing at.", traps: ["ids should be canonical ids (canonical-node:/-edge:/-face:) so they resolve identically to what a human's hover/selection produces — see describe().notes.canonicalAddressing.", "A bare string second arg is still accepted as a shorthand for {color}, for back-compat with existing callers.", "Highlights persist until clearHighlights(); calling highlight() again on the same id replaces its color/label."], example: "playgroundAPI.highlight(['canonical-edge:83,139'], {color:'#ff6b6b', label:'canonical-edge:83,139 · M · 現在 +25.8°'})" },
  clearHighlights: { args: [], returns: "true", summary: "Clear all highlights.", traps: [], example: "playgroundAPI.clearHighlights()" },
  annotate: { args: ["id", "text"], returns: "annotation result", summary: "Attach a text annotation to an element (visual only).", traps: [], example: "playgroundAPI.annotate('e_3','seam')" },
  // ---- history ----
  undo: { args: [], returns: "bool", summary: "Undo the last edge edit.", traps: [], example: "playgroundAPI.undo()" },
  redo: { args: [], returns: "bool", summary: "Redo the last undone edge edit.", traps: [], example: "playgroundAPI.redo()" },
  // ---- session recorder ----
  startRecording: {
    args: ["options={source:'3d'|'ui', fps=30, sampleHz=2, sessionName?, downloadCopy=false, sessionId?}"],
    returns: "Promise<{active,sessionId,source,fps,sampleHz,sessionName,downloadCopy,runDir,videoPath,fullPath}>",
    async: true,
    summary: "Start the built-in UI session recorder. Writes samples/events/positions/canvas/meta/session.webm through twin-server to runs/<timestamp>_ui_rec[_<sessionName>]/; sessionName is optional alphanumeric only.",
    traps: ["source:'3d' records canvas.captureStream only. source:'ui' uses getDisplayMedia for faithful full-UI pixels and requires the browser share picker.", "Data logging sampleHz is independent of video fps.", "downloadCopy also saves the final webm to browser Downloads at stop time; the canonical recording still stays under runs/.", "The twin-server recording upload endpoint must be reachable at the current twinUrl."],
    example: "await playgroundAPI.startRecording({source:'3d', fps:30, sampleHz:2, sessionName:'SnapA'});",
  },
  stopRecording: {
    args: [],
    returns: "Promise<{active:false,sessionId,samples,events,runDir,videoPath,fullPath,downloadedCopy}>",
    async: true,
    summary: "Stop the built-in session recorder, flush JSONL/positions uploads, write session.webm, and return/display the saved destination (videoPath plus fullPath from twin-server when available).",
    traps: ["Returns the run directory and saved video path after pending uploads settle; session.webm is written at stop time.", "The UI status line shows 'Saved to runs/.../session.webm'; clicking it copies the fullPath when twin-server returned one."],
    example: "await playgroundAPI.stopRecording();",
  },
  // ---- print ----
  printCreasePattern: { args: ["options={open?=true,download?=false}"], returns: "print doc / bool", summary: "Generate the 1:1 mm crease-pattern print document for the current model.", traps: [], example: "playgroundAPI.printCreasePattern({download:true})" },
  // ---- internal test/automation seams (not part of the normal driving surface) ----
  __renderDrive: { internal: true, args: ["driveResult", "requestedDeg=0", "edgeId='e_test'"], returns: "world.lastDriveResult", summary: "Test seam: feed an authoritative driveResult to verify the readout render deterministically.", traps: [], example: "" },
  __fwView: { internal: true, args: ["thetaDeg", "phiDeg", "distMul=1"], returns: "{pos,target}", summary: "Vision-gate camera helper: orbit the camera to a reproducible (theta,phi).", traps: [], example: "playgroundAPI.__fwView(35,60)" },
  __simulateBuildWatchdog: { internal: true, args: ["label='watchdog test'"], returns: "{stateStillPresent,importPromptDisplay,modelBadge,status}", summary: "Test seam for the non-destructive loaded-model build watchdog path.", traps: [], example: "" },
  __foldWeld: { internal: true, args: ["stageA", "stageB=null", "view='A'"], returns: "getFoldWeld()", summary: "Test seam: inject authoritative fold-weld stage payloads to verify the readout/render.", traps: [], example: "" },
  __foldWeldError: { internal: true, args: ["stage='A'", "message"], returns: "true", summary: "Test seam: inject a synthetic fold-weld error to verify the loud failure render.", traps: [], example: "" },
};

// Global recipes/notes surfaced in describe() so an agent gets the cross-method
// procedures (not just per-method docs). Each names how to WAIT for completion (trap #3).
const PLAYGROUND_API_NOTES = {
  completion: "The model relaxes continuously in a worker. Mutating calls (applyParams/driveEdge/load*) are fire-and-forget. To wait: poll getState() until pending===false AND converged===true, and (for fold quality) until maxFaceStrain is stable across two consecutive polls.",
  units: "foldProgress/foldPercent/restDepth are aliases of one 0–1 slider. Always pass a fraction in [0,1]; a value like 50 is clamped to 1.",
  branch: "branchId (in getState) is the basin discriminator: a sign-string over simulation-hinge dihedrals with a 5° flat deadband ('0'=flat/smoothing). Two states with the same branchId are the same fold solution.",
  canonicalAddressing: "⑫ 共同注視: ONE address scheme for every surface — canonical-node:<i> / canonical-edge:<a>,<b> (node pair, a<b) / canonical-face:<i>. This is the MACHINE layer: getState().selection/ui.*, exportJson() edges[].canonical_id / current_state.per_edge[].canonical_id / current_state.hinges[].canonical_id, and playgroundAPI id ARGUMENTS all use it verbatim. exportJson also keeps `source: fold_edge:N` per hinge as provenance (solver-internal index), separate from canonical_id. R3: the DISPLAY layer (3D chips, CP tags, right-panel readout) shows a short form instead — canonical-node:139→N139, canonical-edge:83,139→E83,139, canonical-face:42→F42 — via the one reversible pair displayId()/canonicalIdFromDisplay(). playgroundAPI id arguments (select/highlight/...) accept EITHER form; canonicalizeIncomingId() normalizes a typed-in short id back to canonical. See playgroundAPI.highlight() to point at one of these ids in the human's own view.",
  gazeLabelFormat: "canonicalGazeLabel()'s chip text is `<displayId> · <M|V> <signed angle>° <badge>` e.g. 'E83,139 · M -55.8° ✓'. Sign convention (measured, intact region): M ≈ −69°, V ≈ +68°. The trailing consistency badge compares the LIVE dihedral's sign against the assignment: ✓ = matches, smoothed = |angle| below GAZE_SMOOTHED_THRESHOLD_DEG (10°, too small for sign to mean anything), 'flipped ⚠' = sign mismatch above that threshold. The angle is recomputed from world.state.hinges on every relax step (never cached at selection time) — filtered to kind==='crease' only (facet_bend hinges can coincidentally share a canonical edge key and would otherwise silently substitute a near-zero angle).",
  uiDefaultsVsApiDefaults: "Material import is intentionally convergent: playgroundAPI load methods default to materials:'file', while human Library/Import flows ask only when the JSON declaration differs from current controls. Choosing Keep is never silent: getState().params.stiffnessSource='user', stiffnessMismatch=true, and the header shows mat:user≠file. The Advanced 'apply loaded file' button returns to the declaration. Identical values are an identity and do not open a dialog.",
  recipes: {
    miuraCleanFlatFold: "1) playgroundAPI.applyParams({rows:6,cols:6,angleDeg:60,foldProgress:0}); wait settle. 2) RAMP foldProgress 0→0.95 in 0.05 steps: for p in [0.05,0.10,…,0.95] { applyParams({foldProgress:p}); wait until pending===false && converged===true AND maxFaceStrain stable. } STOP at 0.95 — verified maxFaceStrain≈0.12 (deterministic). Do NOT go to 1.0: foldProgress≥0.97 is a near-flat singularity that crumples (maxFaceStrain≈2–8), and a single 0→1 jump crumples to ~2.0.",
    closeTube: "Load a weld fixture preset (await loadModelPreset('seam_cylinder')), select() the matching boundary edge pair (verify via getSelectedWeldEdges()), then weldSelectedEdges(). For the staged pipeline use runFoldWeldClose().",
    snap: "await loadModelPreset('kresling'); RAMP snapPush(Δh) up in steps; snapRelease(); read getSnap().basin === 'folded'.",
    driveOneEdge: "playgroundAPI.driveEdge('canonical-edge:5,6', 178); wait until pending===false; read getDriveResult(). Use driveEdge (NOT editEdge) for automation — editEdge mutates edit history and breaks the parametric fold path.",
  },
};

/* ======================================================================
   Phase2 · Panel manager (NobleEuler): per-section collapse + drag-reorder
   with versioned localStorage persistence. The version guard + "append any
   section not in the saved order" merge means a newly added module is
   ALWAYS shown (a stale layout can never auto-hide a live section) — the
   structural fix for the drag/stale-reference trap flagged in UX review.
   ====================================================================== */
const PM_LAYOUT_KEY = "origami.playground.layout.v1";
// v2 (GoldFermi 2026-07-14): design-loop stage hierarchy — invalidates any v1
// saved layout so the stage-grouped defaults take effect on existing browsers.
const PM_LAYOUT_VERSION = 2;
// The control panel is grouped into the design-loop stages (DESIGN
// md/DESIGN_playground_ui.md §召喚階層 / line 109: import → 意味づけ → fold →
// 解析 → 出力). Each stage carries a divider-rule header; a section always
// renders under its own stage regardless of within-stage drag order, so the IA
// can never be scrambled (cross-stage drag is intentionally inert — the strong
// default beats a manual escape hatch, §113 "デフォルトは強く").
const PM_SECTION_STAGE = {
  model: "INPUT", "cp-editor": "INPUT",
  simulate: "SIMULATE", drive: "SIMULATE", weld: "SIMULATE", "soft-spring": "SIMULATE", node: "SIMULATE",
  analyze: "ANALYZE", differential: "ANALYZE", readout: "ANALYZE",
  // ka/kc/kb + solver are SIMULATE inputs (physics: set ka, then fold), not output.
  material: "SIMULATE",
  view: "VIEW & OUTPUT", recorder: "VIEW & OUTPUT", settings: "VIEW & OUTPUT",
};
const PM_STAGE_ORDER = ["INPUT", "SIMULATE", "ANALYZE", "VIEW & OUTPUT"];
const PM_DEFAULT_ORDER = ["model", "cp-editor", "simulate", "drive", "weld", "soft-spring", "node", "analyze", "differential", "readout", "view", "recorder", "material", "settings"];
// Progressive disclosure (§召喚階層): the panel opens minimal — only the leading
// section of the two primary stages. Everything else is one click away.
const PM_DEFAULT_OPEN = new Set(["model", "simulate"]);
function setupPanelManager() {
  const aside = document.querySelector("aside");
  if (!aside) return;
  const sections = Array.from(aside.querySelectorAll(":scope > section[data-section]"));
  if (!sections.length) return;
  const ids = sections.map((s) => s.dataset.section);

  // Stage headers — one divider-rule caps label per design-loop stage, each with
  // a drag grip so the whole stage block can be reordered (Shuto: 一番上の階層も
  // 並べ替え可能に).
  const stageHeads = {};
  for (const name of PM_STAGE_ORDER) {
    const h = document.createElement("div");
    h.className = "pm-stage-head";
    h.style.gridColumn = "1 / -1";
    h.setAttribute("role", "button");
    h.setAttribute("tabindex", "0");
    const caret = document.createElement("span");
    caret.className = "pm-stage-caret"; caret.textContent = "›"; caret.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "pm-stage-label"; label.textContent = name;
    const rule = document.createElement("span");
    rule.className = "pm-stage-rule"; rule.setAttribute("aria-hidden", "true");
    const grip = document.createElement("span");
    grip.className = "pm-stage-grip"; grip.textContent = "⠇";
    grip.title = "drag the header to reorder this stage";
    h.appendChild(caret); h.appendChild(label); h.appendChild(rule); h.appendChild(grip);
    aside.appendChild(h);
    stageHeads[name] = h;
  }

  let saved = null;
  try {
    const raw = localStorage.getItem(PM_LAYOUT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.version === PM_LAYOUT_VERSION) saved = parsed;
    }
  } catch (_) { saved = null; }

  const savedOrder = (saved && Array.isArray(saved.order)) ? saved.order.filter((id) => ids.includes(id)) : [];
  // Base order follows the design-loop stage sequence (within-stage order); any
  // live id not listed is appended. new-sections-always-shown holds for saved too.
  const baseOrder = PM_DEFAULT_ORDER.filter((id) => ids.includes(id)).concat(ids.filter((id) => !PM_DEFAULT_ORDER.includes(id)));
  const order = savedOrder.concat(baseOrder.filter((id) => !savedOrder.includes(id)));
  const collapsed = {};
  for (const s of sections) {
    const id = s.dataset.section;
    // Default open state is progressive disclosure (PM_DEFAULT_OPEN), not the
    // legacy per-section data-section-default; saved layout still wins.
    const def = !PM_DEFAULT_OPEN.has(id);
    collapsed[id] = (saved && saved.collapsed && (id in saved.collapsed)) ? !!saved.collapsed[id] : def;
  }

  // Stage order is user-reorderable and persisted; any stage not in the saved
  // list is appended in its canonical position.
  const savedStages = (saved && Array.isArray(saved.stageOrder)) ? saved.stageOrder.filter((n) => PM_STAGE_ORDER.includes(n)) : [];
  const stageOrder = savedStages.concat(PM_STAGE_ORDER.filter((n) => !savedStages.includes(n)));

  // Stage collapse: a collapsed stage hides all of its sections (the top level of
  // the accordion). Default: every stage open so its open sections show.
  const stageCollapsed = {};
  for (const name of PM_STAGE_ORDER) {
    stageCollapsed[name] = (saved && saved.stageCollapsed && (name in saved.stageCollapsed)) ? !!saved.stageCollapsed[name] : false;
  }

  function persist() {
    try {
      localStorage.setItem(PM_LAYOUT_KEY, JSON.stringify({ version: PM_LAYOUT_VERSION, order, stageOrder, collapsed, stageCollapsed }));
    } catch (_) { /* private mode / quota — layout just won't persist */ }
  }

  // Stage-group drag-reorder: dragging a stage head moves the whole stage block;
  // its sections follow because apply() renders them under their stage in
  // stageOrder sequence. Section drags and stage drags are disambiguated by the
  // "stage:" payload prefix and the section.pm-dragging / .pm-stage-head.pm-dragging
  // selectors, so the two drag systems never cross-fire.
  for (const name of PM_STAGE_ORDER) {
    const head = stageHeads[name];
    if (!head) continue;
    const clearMarks = () => Object.values(stageHeads).forEach((x) => x.classList.remove("pm-drop-before", "pm-drop-after"));
    // The WHOLE stage head is the drag handle (the far-right grip glyph was jammed
    // against the panel edge and near-impossible to grab — Shuto: 並び替えできない).
    // HTML5 DnD distinguishes a click (toggle collapse) from a drag (reorder): a
    // press-release with no movement fires click; a press-move fires dragstart and
    // suppresses the click. `dragged` guards the rare click that still slips out.
    head.setAttribute("draggable", "true");
    let dragged = false;
    const toggleStage = () => { stageCollapsed[name] = !stageCollapsed[name]; apply(); persist(); };
    // `dragged` suppresses the click that may fire right after a drop; it is reset
    // in dragend (deferred a tick) so the *next* genuine click still toggles.
    head.addEventListener("click", () => { if (dragged) return; toggleStage(); });
    head.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleStage(); } });
    head.addEventListener("dragstart", (e) => {
      dragged = true;
      e.dataTransfer.setData("text/plain", "stage:" + name);
      e.dataTransfer.effectAllowed = "move";
      head.classList.add("pm-dragging");
    });
    head.addEventListener("dragend", () => { head.classList.remove("pm-dragging"); clearMarks(); setTimeout(() => { dragged = false; }, 0); });
    head.addEventListener("dragover", (e) => {
      if (!aside.querySelector(".pm-stage-head.pm-dragging")) return;
      e.preventDefault(); e.dataTransfer.dropEffect = "move";
      const rect = head.getBoundingClientRect();
      const after = (e.clientY - rect.top) > rect.height / 2;
      clearMarks();
      head.classList.add(after ? "pm-drop-after" : "pm-drop-before");
    });
    head.addEventListener("dragleave", (e) => { if (e.target === head) head.classList.remove("pm-drop-before", "pm-drop-after"); });
    head.addEventListener("drop", (e) => {
      const data = e.dataTransfer.getData("text/plain");
      clearMarks();
      if (!data || data.indexOf("stage:") !== 0) return;
      e.preventDefault();
      const srcName = data.slice(6);
      if (srcName === name) return;
      const from = stageOrder.indexOf(srcName);
      if (from === -1) return;
      const rect = head.getBoundingClientRect();
      const after = (e.clientY - rect.top) > rect.height / 2;
      stageOrder.splice(from, 1);
      let to = stageOrder.indexOf(name);
      if (to === -1) to = stageOrder.length;
      if (after) to += 1;
      stageOrder.splice(to, 0, srcName);
      apply(); persist();
    });
  }

  const byId = {};
  for (const s of sections) {
    const id = s.dataset.section;
    byId[id] = s;
    const title = s.querySelector(":scope > .group-title");
    if (!title) continue;
    // Wrap everything after the title into a collapsible body.
    const body = document.createElement("div");
    body.className = "section-body";
    let n = title.nextSibling;
    while (n) { const next = n.nextSibling; body.appendChild(n); n = next; }
    s.appendChild(body);
    // Caret (collapse) + grip (drag).
    const caret = document.createElement("span");
    caret.className = "pm-caret"; caret.textContent = "›"; caret.setAttribute("aria-hidden", "true");
    title.insertBefore(caret, title.firstChild);
    const grip = document.createElement("span");
    grip.className = "pm-grip"; grip.textContent = "⠇"; grip.title = "drag to reorder";
    grip.setAttribute("aria-hidden", "true"); grip.setAttribute("draggable", "true");
    title.appendChild(grip);
    title.setAttribute("role", "button");
    title.setAttribute("tabindex", "0");
    title.setAttribute("aria-expanded", String(!collapsed[id]));

    function toggle() { collapsed[id] = !collapsed[id]; apply(); persist(); }
    title.addEventListener("click", (e) => { if (e.target === grip) return; toggle(); });
    title.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
    });

    grip.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/plain", id);
      e.dataTransfer.effectAllowed = "move";
      s.classList.add("pm-dragging");
    });
    grip.addEventListener("dragend", () => {
      s.classList.remove("pm-dragging");
      sections.forEach((x) => x.classList.remove("pm-drop-before", "pm-drop-after"));
    });
    s.addEventListener("dragover", (e) => {
      if (!aside.querySelector("section.pm-dragging")) return;
      e.preventDefault(); e.dataTransfer.dropEffect = "move";
      const rect = s.getBoundingClientRect();
      const after = (e.clientY - rect.top) > rect.height / 2;
      sections.forEach((x) => x.classList.remove("pm-drop-before", "pm-drop-after"));
      s.classList.add(after ? "pm-drop-after" : "pm-drop-before");
    });
    s.addEventListener("dragleave", (e) => {
      if (e.target === s) s.classList.remove("pm-drop-before", "pm-drop-after");
    });
    s.addEventListener("drop", (e) => {
      e.preventDefault();
      const srcId = e.dataTransfer.getData("text/plain");
      sections.forEach((x) => x.classList.remove("pm-drop-before", "pm-drop-after"));
      if (!srcId || srcId === id) return;
      const rect = s.getBoundingClientRect();
      const after = (e.clientY - rect.top) > rect.height / 2;
      const from = order.indexOf(srcId);
      if (from === -1) return;
      order.splice(from, 1);
      let to = order.indexOf(id);
      if (to === -1) to = order.length;
      if (after) to += 1;
      order.splice(to, 0, srcId);
      apply(); persist();
    });
  }

  function apply() {
    // Emit grid order stage by stage: [stage head][its sections in `order`] …
    // so every section renders beneath its own stage header. Grid `order` is a
    // single integer sequence shared by heads and sections.
    let pos = 0;
    const placed = new Set();
    for (const stage of stageOrder) {
      const head = stageHeads[stage];
      const stageSecs = order.filter((id) => PM_SECTION_STAGE[id] === stage && byId[id]);
      const stageHidden = !!stageCollapsed[stage];
      if (head) {
        head.style.order = String(pos++);
        head.classList.toggle("pm-collapsed", stageHidden);
        head.setAttribute("aria-expanded", String(!stageHidden));
      }
      for (const id of stageSecs) {
        byId[id].style.order = String(pos++);
        // A collapsed stage hides every one of its sections (top-level accordion).
        byId[id].classList.toggle("pm-stage-hidden", stageHidden);
        placed.add(id);
      }
    }
    // Safety: any section without a stage mapping trails at the end.
    for (const id of order) { if (byId[id] && !placed.has(id)) byId[id].style.order = String(pos++); }
    for (const id of Object.keys(byId)) {
      const s = byId[id];
      s.classList.toggle("pm-collapsed", !!collapsed[id]);
      const title = s.querySelector(":scope > .group-title");
      if (title) title.setAttribute("aria-expanded", String(!collapsed[id]));
    }
  }

  apply();
  // Expose a tiny reset for headless/tests and a "restore default layout" affordance.
  window.playgroundResetLayout = function () {
    try { localStorage.removeItem(PM_LAYOUT_KEY); } catch (_) {}
  };
  // Shuto要望 (2026-07-09): read the live section order + collapsed state so the current
  // arrangement can be baked into the HTML defaults (data-section order + section-default).
  window.playgroundGetLayout = function () {
    return { order: order.slice(), collapsed: { ...collapsed } };
  };
  window.playgroundSetLayout = function (layout = {}) {
    if (!layout || typeof layout !== "object" || Array.isArray(layout)) {
      throw new Error("panel layout must be an object");
    }
    const unknownFields = Object.keys(layout).filter((key) => key !== "order" && key !== "collapsed");
    if (unknownFields.length) throw new Error(`unknown panel layout field(s): ${unknownFields.join(", ")}`);
    let nextOrder = order.slice();
    if (layout.order !== undefined) {
      if (!Array.isArray(layout.order) || layout.order.some((id) => typeof id !== "string")) {
        throw new Error("panel layout order must be an array of section ids");
      }
      const unique = new Set(layout.order);
      const unknown = layout.order.filter((id) => !ids.includes(id));
      if (layout.order.length !== ids.length || unique.size !== ids.length || unknown.length) {
        throw new Error(`panel layout order must be an exact permutation of: ${ids.join(", ")}`);
      }
      nextOrder = layout.order.slice();
    }
    const nextCollapsed = { ...collapsed };
    if (layout.collapsed !== undefined) {
      if (!layout.collapsed || typeof layout.collapsed !== "object" || Array.isArray(layout.collapsed)) {
        throw new Error("panel layout collapsed must be an object keyed by section id");
      }
      const unknown = Object.keys(layout.collapsed).filter((id) => !ids.includes(id));
      if (unknown.length) throw new Error(`unknown panel section(s): ${unknown.join(", ")}`);
      for (const [id, value] of Object.entries(layout.collapsed)) {
        if (typeof value !== "boolean") throw new Error(`panel collapsed.${id} must be boolean`);
        nextCollapsed[id] = value;
      }
    }
    const changed = JSON.stringify(nextOrder) !== JSON.stringify(order)
      || ids.some((id) => nextCollapsed[id] !== collapsed[id]);
    if (!changed) return { order: order.slice(), collapsed: { ...collapsed }, changed: false };
    order.splice(0, order.length, ...nextOrder);
    for (const id of ids) collapsed[id] = nextCollapsed[id];
    apply();
    persist();
    return { order: order.slice(), collapsed: { ...collapsed }, changed: true };
  };
}
setupPanelManager();

const playgroundAPI = {
  // R1 (NobleEuler): machine-readable self-description. Generated from the LIVE method
  // set + arity + preset Map, merged with authored metadata, so it cannot silently
  // drift. `drift` is loud: undocumented methods or docs with no method are listed.
  describe() {
    const api = window.playgroundAPI;
    const liveNames = Object.keys(api).filter((k) => typeof api[k] === "function");
    const documented = new Set(Object.keys(PLAYGROUND_API_DOC));
    const methods = liveNames.map((name) => {
      const doc = PLAYGROUND_API_DOC[name] || {};
      return {
        name,
        arity: api[name].length,
        async: doc.async === true,
        internal: doc.internal === true || name.startsWith("__"),
        availability: doc.availability || "available",
        experimental: doc.experimental === true,
        paletteExposure: doc.paletteExposure !== false,
        summary: doc.summary || "(undocumented — see source)",
        args: doc.args || [],
        returns: doc.returns || null,
        returnsFields: doc.returnsFields || undefined,
        preconditions: doc.preconditions || undefined,
        traps: doc.traps || [],
        example: doc.example || "",
      };
    });
    const drift = {
      undocumentedMethods: liveNames.filter((n) => n !== "describe" && !documented.has(n)),
      docsWithoutMethod: Object.keys(PLAYGROUND_API_DOC).filter((n) => !liveNames.includes(n)),
    };
    const presets = Array.from(MODEL_PRESETS.entries()).map(([path, label]) => ({ path, label }));
    return {
      api: "playgroundAPI",
      version: "r1-2026-06-14",
      methodCount: methods.length,
      notes: PLAYGROUND_API_NOTES,
      presets,
      methods,
      drift,
    };
  },
  getTabId() {
    return { tabId: world.twinTabId ?? null, connected: Boolean(world.twinConnected), twinUrl: world.twinUrl ?? null };
  },
  pingTab() {
    // Tell an AI/twin observer "look at THIS tab" (POST /tab/<id>/ping). The header
    // chip was retired from the canvas (§6); ping lives here + the Settings button.
    return typeof world.pingTab === "function"
      ? world.pingTab()
      : Promise.resolve({ ok: false, ready: false, reason: "twin client not initialised yet" });
  },
  setTwinPush(on) {
    // Presentation mode: turn the twin push loop (state/canvas/full-page capture)
    // on or off at runtime. Off === no htmlToImage full-page raster, so zero
    // periodic main-thread stalls. Same effect as loading with ?twin=off.
    const fn = world.setTwinPush;
    if (typeof fn !== "function") return { enabled: world.twinPushEnabled !== false, ready: false };
    return { enabled: fn(on), ready: true };
  },
  getStoreState() {
    const summary = world.storeProjectionSummary;
    return {
      storeMode: BROWSER_STORE_MODE,
      docId: summary?.docId ?? null,
      machineEpoch: summary?.machineEpoch ?? null,
      documentRevision: summary?.documentRevision ?? null,
      documentHash: summary?.documentHash ?? null,
      logSeq: summary?.logSeq ?? null,
      health: summary?.health ? JSON.parse(JSON.stringify(summary.health)) : (BROWSER_STORE_MODE ? null : { status: "dormant" }),
      lastDeniedCommand: world.lastDeniedCommand ? { ...world.lastDeniedCommand } : null,
    };
  },
  moveVertex(vertexId, direction, amount, options = {}) {
    return moveVertexThroughStore(vertexId, direction, amount, options || {});
  },
  vertexMoveGesture(action, payload = {}) {
    return vertexMoveGestureThroughStore(action, payload || {});
  },
  applyNodeForce(options = {}) {
    return applyNodeForceThroughStore(options || {});
  },
  releaseNodeForce(options = {}) {
    return releaseNodeForceThroughStore(options || {});
  },
  getState() {
    const viewFrame = viewFrameSnapshot();
    return {
      params: world.state?.params || readParams(),
      energy: world.state?.energy ?? null,
      // ⑰ (Shuto確定仕様 id 4086): maxFaceStrain kept for back-compat — it is the
      // hinge-residual max under a misleading name (no faces involved). New code
      // should read maxHingeResidualDeg (same value, honest name) and, for the
      // axial view that didn't exist before ⑰, maxBarStrainPct. strainView is the
      // 3-way selector ("off"|"axial"|"residual"); nodeAxialStrain (fraction, NOT
      // %)/nodeHingeResidualDeg (deg) are the per-node arrays the surface color
      // views are built from — see setStrainView()'s describe() entry.
      maxFaceStrain: world.state?.maxFaceStrain ?? null,
      maxHingeResidualDeg: world.state?.maxHingeResidualDeg ?? world.state?.maxFaceStrain ?? null,
      maxBarStrainPct: world.state?.maxBarStrainPct ?? null,
      strainView: world.strainView,
      nodeAxialStrain: world.state?.nodeAxialStrain ? Array.from(world.state.nodeAxialStrain) : null,
      nodeHingeResidualDeg: world.state?.nodeHingeResidualDeg ? Array.from(world.state.nodeHingeResidualDeg) : null,
      // R1 (NobleEuler): basin discriminator + completion signals surfaced so a
      // zero-context agent can tell branches apart and know when a fire-and-forget
      // call has settled. branchId == driveMockBranch (sign-set over hinge dihedrals,
      // 5° flat deadband) — the SAME id the drive seam returns. converged = the worker
      // step's solver settled flag; pending = a worker step is in flight.
      branchId: world.state ? driveMockBranch(world.state) : null,
      converged: world.state ? (world.state.success !== false) : null,
      settled: Boolean(world.settled),
      // PLAN_self_intersection_contact P3: {count, pairs} from the last settle-time /
      // model-load tri-tri check, or null before the first check has landed for this
      // model (e.g. still mid-relax after a fresh load). Not recomputed on every
      // getState() call — read the cached worker result (see requestSelfIntersectionCheck).
      selfIntersections: world.selfIntersections,
      autoFit: Boolean(world.autoFit),
      autoFitFillPercent: normalizeAutoFitFillPercent(world.autoFitFillPercent),
      autoFitEffective: Boolean(world.autoFit && viewFrame.withinFrame),
      viewFrame,
      viewScale: world.scale,
      viewSpan: world.span,
      modelTransform: modelTransformSnapshot(),
      idle: idleLoopStats(),
      commandChannel: twinCommandChannelSnapshot(),
      pending: Boolean(world.pending),
      positions: Array.from(world.positions || []),
      modelSource: world.modelSource,
      importedDevelopableFold: world.state?.importedDevelopableFold ?? null,
      runtimeRestCommit: world.state?.runtimeRestCommit ?? null,
      osLiveFoldEligible: shouldUseOsLiveFoldPreview("progress"),
      osLiveFoldGate: osLiveGateDecision("progress", "getState"),
      osLiveFoldPayloadEligible: Boolean(world.osLiveFoldPayloadEligible),
      osLiveFoldEligibility: world.osLiveFoldEligibility ? JSON.parse(JSON.stringify(world.osLiveFoldEligibility)) : null,
      osLiveFoldDiagnostics: world.osLiveFoldDiagnostics ? JSON.parse(JSON.stringify(world.osLiveFoldDiagnostics)) : null,
      osLiveFoldError: world.osLiveFoldError ? JSON.parse(JSON.stringify(world.osLiveFoldError)) : null,
      osLiveFoldPending: Boolean(world.liveFoldPending || world.liveFoldCommitPending),
      playgroundModel: world.state?.playgroundModel ? JSON.parse(JSON.stringify(world.state.playgroundModel)) : null,
      anchors: cloneAnchors(world.state?.anchors || []),
      anchorMode: world.state?.anchorMode || "default",
      fixedDofs: Array.from(world.state?.fixedDofs || []),
      fixedDofCount: Number(world.state?.fixedDofCount ?? (world.state?.fixedDofs || []).length),
      solverFixedNodes: Array.from(world.state?.solverFixedNodes || []),
      solverFixedDofCount: Number(world.state?.solverFixedDofCount ?? 0),
      defaultAnchors: cloneAnchors(world.state?.defaultAnchors || []),
      userAnchors: world.state?.userAnchors === null ? null : cloneAnchors(world.state?.userAnchors || []),
      userAnchorSeed: cloneAnchors(world.state?.userAnchorSeed || []),
      editHistoryDepth: world.state?.editHistoryDepth || 0,
      editRedoDepth: world.state?.editRedoDepth || 0,
      snapEventCount: world.snapEvents.length,
      lastSnapEvent: world.snapEvents.at(-1) || null,
      snapMuted: world.snapMuted,
      // Shuto摩擦発見 (2026-07-09): the twin had no way to read whether a push/hold is CURRENTLY
      // active vs released — I wrongly inferred "held" from high energy (which is actually normal
      // for a self-holding snap). snapActive = a snap-push/drag is being held; nodeHold = a node
      // is being displaced-and-held; both false = free/released (relaxing or settled).
      snapActive: Boolean(world.snapActive),
      nodeHold: Boolean(world.nodeHold),
      energyMode: world.energyMode,
      energyCurve: world.energyCurve ? JSON.parse(JSON.stringify(world.energyCurve)) : null,
      analyze: window.playgroundAPI?.getAnalyzeState ? window.playgroundAPI.getAnalyzeState() : null,
      energyDiagnostics: world.state?.energyDiagnostics ? JSON.parse(JSON.stringify(world.state.energyDiagnostics)) : null,
      selectedId: world.selectedId,
      selectedElement: selectedElementInfo(),
      selectedEdge: selectedEdgeInfo(),
      selectedElements: selectedElementsInfo(),
      selectedEdges: selectedEdgesInfo(),
      selectedFaces: selectedFacesInfo(),
	          driveTargetEdge: activeDriveEdgeId(),
	          declaredWeldPair: world.foldWeldDeclaration ? JSON.parse(JSON.stringify(world.foldWeldDeclaration)) : null,
	          weldGapPreview: world.foldWeldGapPreview ? JSON.parse(JSON.stringify(world.foldWeldGapPreview)) : null,
	          explicitWeldPairs: explicitWeldPairDetailsList(),
	          vertexDiagnostics: world.vertexDiagnostics.map((row) => ({ ...row })),
      selection: Array.from(world.selectedIds),
      selectedNodes: selectedCanonicalNodes(),
      pattern: world.pattern ? {
        schema: world.pattern.schema,
        schema_version: world.pattern.schema_version,
        name: world.pattern.name,
        nodes: world.pattern.nodes.map((node) => ({ ...node })),
        edges: world.pattern.edges.map((edge) => ({ ...edge })),
        faces: (world.pattern.faces || []).map((face) => ({ ...face })),
        runtimeMapping: world.pattern.runtimeMapping ? JSON.parse(JSON.stringify(world.pattern.runtimeMapping)) : null,
      } : null,
      highlights: Array.from(world.highlights.entries()).map(([id, color]) => ({ id, color })),
      // R2: one label per highlight() CALL (a group of ids), not per id.
      highlightGroups: world.highlightGroups.map((group) => ({ ...group, ids: group.ids.slice() })),
      annotations: Array.from(world.annotations.entries()).map(([id, text]) => ({ id, text })),
      // ⑫ 共同注視 (B): what the HUMAN is pointing at right now, so a headless/twin
      // AI reader can see "what is Shuto looking at" without a screenshot. hover is
      // always null in the headless session (no pointer device there — A1 parity).
      ui: {
        selectedNodes: Array.from(world.selectedIds).filter((id) => id.startsWith("canonical-node:")),
        selectedEdges: Array.from(world.selectedIds).filter((id) => id.startsWith("canonical-edge:")),
        selectedFaces: Array.from(world.selectedIds).filter((id) => id.startsWith("canonical-face:")),
        hover: world.hoverId || null,
      },
    };
  },
  getSelfIntersections() {
    return world.selfIntersections;
  },
  getCpLines() {
    return getCpLines();
  },
  setCpEditMode(on) {
    return setCpEditMode(on);
  },
  getCpEditMode() {
    return getCpEditMode();
  },
  setCpSnapOptions(options = {}) {
    return setCpSnapOptions(options || {});
  },
  getCpSnapOptions() {
    return getCpSnapOptions();
  },
  addCreaseLine(x1, y1, x2, y2, assign = "M") {
    return addCreaseLine(x1, y1, x2, y2, assign);
  },
  deleteCreaseLines(edgeIds) {
    return deleteCreaseLines(edgeIds);
  },
  moveCpVertex(vertexId, x, y) {
    return moveCpVertex(vertexId, x, y);
  },
  undoCpEdit() {
    return undoCpEditHistory();
  },
  redoCpEdit() {
    return redoCpEditHistory();
  },
  applyCpEdits() {
    return applyCpEdits();
  },
  revertCpEdits() {
    return revertCpEdits();
  },
  getSelectionLog() {
    return world.selectionLog.slice();
  },
  getAnchors() {
    return currentAnchorsSnapshot();
  },
  getCamera() {
    return cameraSnapshot();
  },
  alignModel(options = {}) {
    return alignModel(options || {});
  },
  getModelTransform() {
    return modelTransformSnapshot();
  },
  resetModelTransform() {
    return resetModelTransform();
  },
  getAnalyzeState() {
    const markView = (mark) => mark ? {
      label: mark.label,
      modelHash: mark.modelHash,
      restoreModelHash: mark.restoreModelHash ?? null,
      certify: mark.certify,
      reaction: mark.reaction,
      markedAt: mark.markedAt,
      positionsLength: flattenAnalyzePositions(mark.positions).length,
      foldProgress: mark.params ? Number(mark.params.foldProgress ?? mark.params.foldPercent) : null,
    } : null;
    const scrubEntry = world.analyzeScrubIndex == null
      ? null
      : analyzeScrubEntry(world.analyzeScrubIndex);
    return {
      marks: {
        A: markView(world.analyzeMarks?.A),
        B: markView(world.analyzeMarks?.B),
      },
      result: world.analyzeResult ? {
        summary: world.analyzeResult.summary,
        artifacts: world.analyzeResult.artifacts,
        statesCount: world.analyzeResult.states?.length || 0,
      } : null,
      job: world.analyzeJob || null,
      defaultReaction: defaultAnalyzeReaction(),
      saddleMethod: analyzeSaddleMethodSelect?.value || "auto",
      gaugeMode: analyzeGaugeModeSelect?.value || "auto",
      scrubIndex: world.analyzeScrubIndex,
      scrubActive: Boolean(world.analyzeScrubActive),
      scrub: scrubEntry ? {
        index: scrubEntry.rowIndex,
        stateIndex: scrubEntry.stateIndex,
        arcLength: scrubEntry.row.arc_length ?? scrubEntry.row.s ?? null,
        E_rel: scrubEntry.row.E_rel ?? null,
        h: scrubEntry.row.reaction_h ?? scrubEntry.row.h ?? null,
        strainScale: world.analyzeStrainScale ? { ...world.analyzeStrainScale } : null,
      } : null,
    };
  },
  markA(options = {}) {
    return markAnalyzeEndpoint("A", options || {});
  },
  markB(options = {}) {
    return markAnalyzeEndpoint("B", options || {});
  },
  goToMark(label) {
    return goToAnalyzeMark(label);
  },
  goToMarkA() {
    return goToAnalyzeMark("A");
  },
  goToMarkB() {
    return goToAnalyzeMark("B");
  },
  analyzeAB(options = {}) {
    return runAnalyzeAB(options || {});
  },
  cancelAnalyze() {
    return cancelAnalyzeJob();
  },
  scrubAnalyze(index) {
    if (analyzeScrub) analyzeScrub.value = String(Math.max(0, Number(index) || 0));
    return applyAnalyzeScrubState(Number(index));
  },
  select(ids) {
    const normalized = Array.from(new Set(
      normalizeSelectionInput(ids, hasSelectableElement).map((id) => canonicalSelectionId(id))
    ));
    world.selectedIds = new Set(normalized);
    world.selectedId = normalized.at(-1) || null;
    syncMoveMenu();
    syncEdgeMenu();
    world.selectionLog.push({ id: world.selectedId, source: "api", selection: Array.from(world.selectedIds), ts: new Date().toISOString() });
    if (world.selectionLog.length > 200) world.selectionLog.splice(0, world.selectionLog.length - 200);
    applyElementStyles();
    if (typeof syncDriveEdgeListState === "function") syncDriveEdgeListState();
    publishAgentState();
    if (world.selectedId) {
      const selectedNodes = selectedCanonicalNodes();
      dragHint.textContent = `${selectionFeedbackText(world.selectedId)}${selectedNodes.length > 1 ? ` · drag ${DRIVE_AXIS_NAMES[world.moveAxis].toUpperCase()} axis` : ""}`;
    }
    updateFoldabilityBadge();
    return Array.from(world.selectedIds);
  },
  selectByPatternVertex(patternVertexId, options = {}) {
    const selectionId = resolvePatternVertexSelectionId(patternVertexId);
    if (!selectionId) return null;
    return selectElement(selectionId, "api-pattern-vertex", {
      add: options?.append === true || options?.add === true,
      toggle: options?.toggle === true,
    });
  },
  highlight(ids, options = "#48d2b6") {
    return setHighlights(ids, options);
  },
  clearHighlights() {
    clearHighlights();
    return true;
  },
  annotate(id, text) {
    return annotateElement(id, text);
  },
  applyParams(partial) {
    if (BROWSER_STORE_MODE) return applyParamsThroughStore(partial || {});
    return applyParams(partial);
  },
  setStiffness(partial = {}) {
    const normalized = stiffnessPartialFromKeys(partial);
    if (BROWSER_STORE_MODE) return applyParamsThroughStore(normalized);
    return applyParams(normalized);
  },
  setNodeAnchor(nodeId, axes = [1, 1, 1]) {
    return setNodeAnchor(nodeId, axes);
  },
  setCamera(options = {}) {
    return setCameraView(options || {});
  },
  testFoldStep(options = {}) {
    return testFoldStep(options || {});
  },
  testDriveOsFold(fp, options = {}) {
    return testDriveOsFold(fp, options || {});
  },
  testCommitPositions(positions, paramsPatch = {}) {
    return testCommitPositions(positions, paramsPatch || {});
  },
  testSetAnalyzeResult(result = null) {
    world.analyzeResult = result;
    world.analyzeScrubActive = false;
    world.analyzeScrubIndex = null;
    prepareAnalyzeScrubDiagnostics(result);
    updateStrainScale();
    if (analyzeScrub) analyzeScrub.value = "0";
    syncAnalyzeResultReadout();
    syncAnalyzeUI();
    return {
      statesCount: result?.states?.length || 0,
      scrubRowsCount: analyzeScrubRows(result).length,
      scrubMax: Number(analyzeScrub?.max || 0),
    };
  },
  testRenderPNG(options = {}) {
    return testRenderPNG(options || {});
  },
  testElementClientPoint(id) {
    return projectElementClientPoint(id);
  },
  testCreasePatternClientPoint(id) {
    return projectCreasePatternClientPoint(id);
  },
  flipSelectedEdge() {
    return sendEdgeEdit("flip");
  },
  // W2-3 (RainyTuring): per-edge drive seam for headless/automation + vision gate.
  driveEdge(id, targetDeg) {
    return driveEdge(id, Number(targetDeg));
  },
  setDriveBackend(mode) {
    world.driveBackend = mode === "api" ? "api" : "mock";
    return world.driveBackend;
  },
  getDriveBackend() {
    return world.driveBackend || "mock";
  },
  getDriveResult() {
    return world.lastDriveResult ? { ...world.lastDriveResult } : null;
  },
  // Test/automation seam (W2-4 regression): feed an authoritative driveResult —
  // exactly the shape the real W2-2 backend returns — to verify the readout
  // rendering (esp. the loud converged:false STALL) deterministically, without
  // needing the solver to actually stall. Restores the live backend afterwards.
  __renderDrive(driveResult, requestedDeg = 0, edgeId = "e_test") {
    const prev = world.driveBackend;
    renderDriveResult({ driveResult, hinges: [], gradientNorm: 0 }, { edgeId, canonical: null, requestedDeg });
    world.driveBackend = prev;
    return world.lastDriveResult;
  },
  setSelectedEdgeTarget(angleDeg) {
    return sendEdgeEdit("setTargetAngle", Number(angleDeg));
  },
  editEdge(id, patch = {}) {
    const prior = Array.from(world.selectedIds);
    const selected = selectElement(id, "api-edit");
    if (!selected) return false;
    const ok = patch.flip ? sendEdgeEdit("flip") : sendEdgeEdit("setTargetAngle", Number(patch.targetFoldAngleDeg ?? patch.angleDeg));
    if (!ok) {
      world.selectedIds = new Set(prior);
      world.selectedId = prior.at(-1) || null;
      applyElementStyles();
    }
    return ok;
  },
  undo() {
    return sendHistoryEdit("undoEdit");
  },
  redo() {
    return sendHistoryEdit("redoEdit");
  },
  // ⑰ (id 4086): "off" | "axial" | "residual" — twin/describe-parity entry point
  // for the same 3-way selector the View panel's <select id="strainViewSelect">
  // drives. Returns the (validated) view now in effect.
  setStrainView(view) {
    setStrainView(String(view));
    return world.strainView;
  },
  getStrainView() {
    return world.strainView;
  },
  // Shuto要望 (2026-07-07) / UI↔API parity: twin/describe-parity entry point for
  // the "foldability" toggle (CP header + 3D node halo), same shape as
  // setStrainView/getStrainView above.
  setFoldabilityColoring(enabled) {
    setFoldabilityColoring(Boolean(enabled));
    return world.foldabilityColoring;
  },
  getFoldabilityColoring() {
    return world.foldabilityColoring;
  },
  setKLabels(enabled) {
    setKLabels(Boolean(enabled));
    return world.cpShowK;
  },
  getKLabels() {
    return world.cpShowK;
  },
  // ⑰-2 (CoralOstwald, msg 4119): the clip inputs (Residual max / Axial clip)
  // were UI-only — an AI driving purely through playgroundAPI/twin had no way
  // to tighten a too-loose default clip, so a clean fold's small values would
  // render as one uniform color and a canvas.png strain gate couldn't resolve
  // anything. This closes that UI<->API parity gap.
  setStrainClip(view, value) {
    const v = String(view);
    if (v === "axial") inputs.axialClip.value = String(value);
    else if (v === "residual") inputs.strainMax.value = String(value);
    else if (v === "bar") inputs.barClip.value = String(value);
    else return null;
    updateStrainScale();
    if (v === "bar") applyElementStyles();
    else if (world.state) {
      rebuildLines(world.state);
      applyState(world.state);
    }
    return v === "axial" ? axialClipPct() : v === "bar" ? barClipPct() : strainMaxDeg();
  },
  getStrainClip(view) {
    if (view === "axial") return axialClipPct();
    if (view === "residual") return strainMaxDeg();
    if (view === "bar") return barClipPct();
    return { axial: axialClipPct(), residual: strainMaxDeg(), bar: barClipPct() };
  },
  // ⑲ (id 4143): the "Nodes"/"Pins" View-panel toggles had no API seam — UI<->API
  // parity gap closed the same way ⑰-2 closed the strain-clip one.
  setNodesVisible(visible) {
    return setNodesVisible(visible);
  },
  getNodesVisible() {
    return world.sphereVisible;
  },
  setPinsVisible(visible) {
    return setPinsVisible(visible);
  },
  getPinsVisible() {
    return world.pinVisible;
  },
  startRecording(options = {}) {
    return startRecording(options || {});
  },
  stopRecording() {
    return stopRecording();
  },
  replayReferenceSnapPath() {
    return replayReferenceSnapPath();
  },
  async listLibraryModels() {
    return libraryModelsSnapshot();
  },
  async loadLibraryModel(name, options = {}) {
    const materials = normalizeMaterialLoadChoice(options, "file");
    if (materials === "prompt") throw new Error("playgroundAPI load methods accept materials 'file' or 'keep', not 'prompt'");
    return loadLibraryModelByName(name, { ...options, materials });
  },
  async loadModelPreset(path, options = {}) {
    const materials = normalizeMaterialLoadChoice(options, "file");
    if (materials === "prompt") throw new Error("playgroundAPI load methods accept materials 'file' or 'keep', not 'prompt'");
    if (BROWSER_STORE_MODE) {
      const resolvedPath = resolveModelPresetPath(path);
      if (resolvedPath === "sheet") throw new Error("store mode requires a committed playground payload; parametric sheet adoption is not wired yet");
      const response = await fetch(resolvedPath, { cache: "no-store" });
      if (!response.ok) throw new Error(`Failed to load ${resolvedPath}`);
      const payload = await response.json();
      await loadPlaygroundPayloadThroughStore(payload, MODEL_PRESETS.get(resolvedPath) || payload.name || resolvedPath, { ...options, materials });
      return true;
    }
    await loadPreset(path, { ...options, materials });
    return true;
  },
  loadModelPayload(payload, options = {}) {
    const materials = normalizeMaterialLoadChoice(options, "file");
    if (materials === "prompt") throw new Error("playgroundAPI load methods accept materials 'file' or 'keep', not 'prompt'");
    if (BROWSER_STORE_MODE) return loadPlaygroundPayloadThroughStore(payload, payload?.name || "api payload", { ...options, materials });
    loadPlaygroundPayload(payload, payload?.name || "api payload", { ...options, materials });
    return true;
  },
  previewCandidate(payload) {
    return previewCandidateController.previewCandidate(payload);
  },
  clearPreview() {
    return previewCandidateController.clearPreview();
  },
  getPreviewState() {
    return previewCandidateController.getPreviewState();
  },
  exportJson(options = {}) {
    return exportCurrentJson({
      download: options.download === true,
      clipboard: options.clipboard === true,
    });
  },
  "ledger.list"() {
    return ledgerHttpRequest("/ledger").then((result) => result.entries);
  },
  "ledger.get"(id) {
    return ledgerHttpRequest(`/ledger/${encodeURIComponent(String(id))}`);
  },
  async "ledger.addCurrent"(label = "") {
    const payload = await exportCurrentJson({ download: false, clipboard: false });
    return ledgerHttpRequest("/ledger/entries", {
      method: "POST",
      body: { payload, label },
    });
  },
  async "ledger.fork"(id, options = {}) {
    const request = options && typeof options === "object" ? { ...options } : {};
    if (request.payload === undefined) {
      request.payload = await exportCurrentJson({ download: false, clipboard: false });
    }
    return ledgerHttpRequest(`/ledger/${encodeURIComponent(String(id))}/fork`, {
      method: "POST",
      body: request,
    });
  },
  "ledger.remove"(id) {
    return ledgerHttpRequest(`/ledger/${encodeURIComponent(String(id))}/remove`, {
      method: "POST",
      body: {},
    });
  },
  "ledger.evaluate"(id, options = {}) {
    return ledgerHttpRequest(`/ledger/${encodeURIComponent(String(id))}/evaluate`, {
      method: "POST",
      body: options && typeof options === "object" ? options : {},
    });
  },
  printCreasePattern(options = {}) {
    return printCurrentCreasePattern({
      open: options.open !== false,
      download: options.download === true,
    });
  },
  // === W2-3→MVP fold→weld→close (RainyTuring) ===
  runFoldWeldClose(opts = {}) {
    return runFoldWeldClose(opts || {});
  },
  declareWeldPair() {
    return declareWeldPairFromSelection();
  },
  getDeclaredWeldPair() {
    return world.foldWeldDeclaration
      ? {
          ...world.foldWeldDeclaration,
          gapPreview: world.foldWeldGapPreview ? JSON.parse(JSON.stringify(world.foldWeldGapPreview)) : null,
        }
      : null;
  },
  clearDeclaredWeldPair() {
    return clearWeldDeclaration();
  },
  weldSelectedEdges() {
    return weldSelectedEdges();
  },
  getSelectedWeldEdges() {
    return selectedWeldEdges().map((e) => ({ id: e.id, canonical: e.canonical.slice(), role: e.role }));
  },
  async getMaterialFaces() {
    const doc = await currentAreaWeldDocument();
    return listAreaWeldFacesCore(doc);
  },
  selectAreaWeldFaces(faceA = null, faceB = null) {
    world.areaWeldFaceA = faceA === null || faceA === undefined ? null : String(faceA);
    world.areaWeldFaceB = faceB === null || faceB === undefined ? null : String(faceB);
    renderAreaWeldFacesPanel();
    return previewAreaWeldSelection();
  },
  async getAreaWelds() {
    const doc = await currentAreaWeldDocument();
    return listAreaWeldsCore(doc);
  },
  addAreaWeld(faceA, faceB, options = {}) {
    return addAreaWeldFaces(faceA, faceB, options);
  },
  removeAreaWeld(bondId) {
    return removeAreaWeldBond(bondId);
  },
  addExplicitWeldPair() {
    return addExplicitWeldPairFromSelection();
  },
  addExplicitWeldPairEdges(idA, idB) {
    return addExplicitWeldPairEdgeIds(idA, idB);
  },
  pairSelectedWeldEdgesInOrder() {
    return pairSelectedWeldEdgesInOrder();
  },
  pairSelectedWeldEdgesConsecutive() {
    return pairSelectedWeldEdgesConsecutive();
  },
  selectEdgesInDevRect(devX0, devY0, devX1, devY1, options = {}) {
    return selectEdgesInDevRect(Number(devX0), Number(devY0), Number(devX1), Number(devY1), options);
  },
  proposeWeldPairsFromSelection() {
    return proposeWeldPairsFromSelection();
  },
  proposeSeamPatternContinuation(edgeIds = null) {
    return proposeSeamPatternContinuation(Array.isArray(edgeIds) ? edgeIds.map(String) : null);
  },
  applySeamPatternContinuation(edgeIds = null) {
    return applySeamPatternContinuation(Array.isArray(edgeIds) ? edgeIds.map(String) : null);
  },
  getExplicitWeldPairs() {
    return (world.foldWeldExplicitPairs || []).map((pair) => explicitWeldPairForWorker(pair));
  },
  getExplicitWeldPairDetails() {
    return explicitWeldPairDetailsList();
  },
  flipWeldPair(index) {
    return flipWeldPair(Number(index));
  },
  // msg 4297 INTEGRATION.md — soft spring pre-weld gap-closing tool. Method names match
  // playground_soft_spring.js's exports verbatim per the spec's browser/API surface list.
  attachSoftSprings(pairs = null, options = {}) {
    return attachSoftSprings(Array.isArray(pairs) ? pairs : null, options || {});
  },
  detachSoftSprings() {
    return detachSoftSprings();
  },
  setSoftSpringTension(tension) {
    return setSoftSpringTension(tension);
  },
  setSoftSpringContraction(contraction) {
    return setSoftSpringContraction(contraction);
  },
  nudgeSoftSpring(options = {}) {
    return nudgeSoftSpring(options || {});
  },
  getSpringState() {
    return getSoftSpringState();
  },
  highlightSpringPair(index = null) {
    const pairs = world.state?.softSpring?.pairs || [];
    const i = Number(index);
    return setSoftSpringHoverPairIndex(Number.isInteger(i) && i >= 0 && i < pairs.length ? i : null);
  },
  setSoftSpringPreviewVisible(visible) {
    return setSoftSpringPreviewVisible(visible);
  },
  getHingeResiduals() {
    return getHingeResiduals();
  },
  setSoftSpringLinesVisible(visible) {
    return setSoftSpringLinesVisible(visible);
  },
  getSoftSpringLinesVisible() {
    return world.softSpringLinesVisible !== false;
  },
  setCreaseHighlight(patch = {}) {
    return setMvHighlight(patch || {});
  },
  getCreaseHighlight() {
    return { ...(world.mvHighlight || { visible: true, width: 4, opacity: 1 }) };
  },
  setAutoClip(enabled) {
    return setAutoClip(enabled);
  },
  getAutoClip() {
    return Boolean(world.autoClip);
  },
  setFaceAppearance(patch = {}) {
    return setFaceAppearance(patch || {});
  },
  getFaceAppearance() {
    return { ...(world.faceAppearance || { opacity: 1, flat: false, color: "#8a969e" }) };
  },
  setGlassAppearance(patch = {}) {
    return setGlassAppearance(patch || {});
  },
  getGlassAppearance() {
    return { ...(world.faceAppearance?.glass || { transmission: 0.9, reflection: 0.1, roughness: 0.55, color: "#bcd4d6" }) };
  },
  saveViewDefaults() {
    return { saved: saveViewPrefs(), prefs: collectViewPrefs() };
  },
  resetViewDefaults() {
    resetViewPrefs();
    return { reset: true, prefs: collectViewPrefs() };
  },
  getViewDefaults() {
    return { current: collectViewPrefs(), saved: loadViewPrefs(), factory: FACTORY_VIEW_PREFS };
  },
  savePanelDefaults() {
    return { saved: savePanelPrefs(), prefs: collectPanelPrefs() };
  },
  resetPanelDefaults() {
    resetPanelPrefs();
    return { reset: true, prefs: collectPanelPrefs() };
  },
  getPanelDefaults() {
    return { current: collectPanelPrefs(), saved: loadPanelPrefs(), factory: FACTORY_PANEL_PREFS };
  },
  setNodeAppearance(patch = {}) {
    return setNodeAppearance(patch || {});
  },
  getNodeAppearance() {
    return { ...(world.nodeAppearance || { opacity: 1, color: "#8a939a" }) };
  },
  setCpPaneCollapsed(collapsed) {
    return setPaneCollapsed("CP pane", collapsed);
  },
  getCpPaneCollapsed() {
    return Boolean(world.cpCollapsed);
  },
  setAsideCollapsed(collapsed) {
    return setPaneCollapsed("control panel", collapsed);
  },
  setMarkerSize(size) {
    return setMarkerSize(size);
  },
  getMarkerSize() {
    return Number(world.markerBaseSize);
  },
  setFlipHighlight(patch = {}) {
    return setFlipHighlight(patch || {});
  },
  getFlipHighlight() {
    return { ...(world.flipHighlight || { visible: false, deadbandDeg: 15 }) };
  },
  setFlipDeadband(deadbandDeg) {
    return setFlipDeadband(deadbandDeg);
  },
  getFlippedEdges(deadbandDeg) {
    return computeFlippedCreases(deadbandDeg);
  },
  getVertexFoldabilityLive(deadbandDeg) {
    return computeVertexFoldabilityLive(deadbandDeg);
  },
  markDiffReference() {
    return markDiffReference();
  },
  clearDiffReference() {
    return clearDiffReference();
  },
  getDiffDistribution() {
    return computeDiffDistribution();
  },
  setDiffClip(patch = {}) {
    return setDiffClip(patch || {});
  },
  setEdgesAssignment(action, ids = null) {
    return setEdgesAssignment(String(action), Array.isArray(ids) ? ids : null);
  },
  getPanelLayout() {
    return typeof window.playgroundGetLayout === "function" ? window.playgroundGetLayout() : null;
  },
  setPanelLayout(layout = {}) {
    if (typeof window.playgroundSetLayout !== "function") throw new Error("panel manager is unavailable");
    return window.playgroundSetLayout(layout);
  },
  undoExplicitWeldPair() {
    return undoExplicitWeldPair();
  },
  removeExplicitWeldPair(index) {
    return removeExplicitWeldPair(index);
  },
  setFoldWeldHoverPairIndex(index) {
    setFoldWeldHoverPairIndex(index == null ? null : Number(index));
    return world.foldWeldHoverPairIndex;
  },
  clearExplicitWeldPairs() {
    return clearExplicitWeldPairs();
  },
  weldExplicitPairs() {
    return weldExplicitPairs();
  },
  exitFoldWeld() {
    exitFoldWeld();
    return true;
  },
  setFoldWeldView(view) {
    setFoldWeldView(view === "B" ? "B" : "A");
    return world.foldWeldView || null;
  },
  getViewSnapshot() {
    return collectViewSnapshot();
  },
  applyViewSnapshot(view) {
    return applyViewSnapshot(view);
  },
  getViewOffer() {
    return viewOfferState();
  },
  getMaterialChoice() {
    return materialChoiceState();
  },
  resolveMaterialChoice(choice) {
    if (!MATERIAL_LOAD_CHOICES.has(choice) || choice === "prompt") {
      throw new Error("resolveMaterialChoice expects 'file' or 'keep'");
    }
    if (!pendingMaterialChoice) return false;
    if (choice === "file") return applyLoadedFileMaterials();
    setPendingMaterialChoice(null);
    return true;
  },
  getFoldWeld() {
    const fw = world.foldWeld;
    return fw ? { fixture: fw.fixture, view: world.foldWeldView || null, stageA: fw.stageA || null, stageB: fw.stageB || null } : null;
  },
  // Vision-gate camera helper (reproducible framing for Chrome MCP re-gates):
  // orbit the camera to a spherical (theta,phi) around the current target.
	      __fwView(thetaDeg, phiDeg, distMul = 1) {
	        const r = Math.max(camera.position.distanceTo(controls.target) * distMul, 0.5);
    const th = (thetaDeg * Math.PI) / 180;
    const ph = Math.max(0.05, Math.min(Math.PI - 0.05, (phiDeg * Math.PI) / 180));
    camera.position.set(
      controls.target.x + r * Math.sin(ph) * Math.cos(th),
      controls.target.y + r * Math.cos(ph),
      controls.target.z + r * Math.sin(ph) * Math.sin(th),
    );
    camera.lookAt(controls.target);
	        controls.update();
	        return { pos: camera.position.toArray(), target: controls.target.toArray() };
	      },
	      __simulateBuildWatchdog(label = "watchdog test") {
	        beginLoad(label);
	        stallLoadWithoutDestroyingModel(label);
	        return {
	          stateStillPresent: Boolean(world.state),
	          positionsStillPresent: Boolean(world.positions && world.positions.length),
	          importPromptDisplay: importPrompt?.style?.display || "",
	          modelBadge: modelBadge?.textContent || "",
	          status: statusEl?.textContent || "",
	        };
	      },
	      // Test/automation seam (W2-4 regression): feed authoritative stage payloads —
  // exactly the shape the worker emits — to verify the readout/render
  // deterministically, especially the loud red on a Kabsch-parity break or a
  // STALL, without needing the (rigid, always-converging) solver to actually fail.
  __foldWeld(stageA, stageB = null, view = "A") {
    world.foldWeld = { fixture: "tri_prism_3square", stageA: null, stageB: null };
    if (stageA) handleFoldWeldMessage({ ...stageA, type: "foldWeldClose:stageA" });
    if (stageB) handleFoldWeldMessage({ ...stageB, type: "foldWeldClose:stageB" });
    if (view) setFoldWeldView(view);
    return window.playgroundAPI.getFoldWeld();
  },
  __foldWeldError(stage = "A", message = "synthetic foldWeldClose error") {
    handleFoldWeldMessage({ type: "foldWeldClose:error", stage, message });
    return true;
  },
  // === Snap test (push) (RainyTuring) ===
  snapPush(deltaH) {
    if (snapPushSlider) snapPushSlider.value = String(deltaH);
    if (snapPushLabel) snapPushLabel.textContent = `push Δh ${Number(deltaH).toFixed(1)} mm`;
    snapPushTo(Number(deltaH));
    return Number(deltaH);
  },
  driveNodeZ(node, targetZ, iterations = 80) {
    return driveNodeZWithRetry(node, targetZ, iterations);
  },
  driveSelection(options = {}) {
    return driveSelection(options || {}, "driveSelection");
  },
  releaseSelection(options = {}) {
    return releaseSelection(options, "releaseSelection");
  },
  getSelectionDrive() {
    return selectionDriveSnapshot();
  },
  releaseNodeDrive(iterations = 400) {
    return releaseSelection({ iterations }, "api-release-node-drive");
  },
  snapRelease() {
    snapRelease();
    return true;
  },
  snapReset() {
    snapReset();
    return true;
  },
  getSnap() {
    const observation = snapHeightObservation();
    const basin = snapBasinOf(observation.height, observation.h0);
    const reason = basin === "—"
      ? (observation.reason || (!Number.isFinite(observation.h0) ? "reference height unavailable" : "axis undetermined"))
      : null;
    const snappedText = basin === "—"
      ? "unknown"
      : (basin === "folded" || world.snapEvents.at(-1)?.wellChange === true) ? "SNAPPED"
      : world.snapActive ? "holding"
      : "no";
    return {
      h0: observation.h0,
      topHeight: observation.height,
      heightSource: observation.source,
      axis: observation.axis,
      axisVector: observation.axisVector,
      basin,
      reason,
      energy: world.state?.energy ?? null,
      snapActive: Boolean(world.snapActive),
      snapEventCount: world.snapEvents.length,
      lastSnapEvent: world.snapEvents.at(-1) || null,
      snappedText,
    };
  },
};
// Publish only after the workflow layer (including its describe() docs) is
// installed.  playground_workflows.js also supports standalone late install,
// but exposing the core API first left a readiness race for twins that waited
// only for playgroundAPI.describe().
installPlaygroundWorkflows(playgroundAPI);
window.playgroundAPI = playgroundAPI;
if (BROWSER_STORE_MODE) {
  installStoreModeApiDenyGuards({
    api: window.playgroundAPI,
    migration: PLAYGROUND_API_MIGRATION,
    recordDeny: recordStoreDenial,
  });
}

// Model ledger table view (DESIGN_model_ledger v0 stage 2). Built after the API
// is published AND its store-mode guards are installed, so the panel consumes
// the same guarded surface an agent would — a panel wired to the raw object
// would pass while the real API face denies (規律 #14).
// It adds no API of its own: everything a row does is already reachable through
// ledger.get + loadModelPayload, so no capability here is UI-only, and panel
// open/close is the layout-only case the parity rule exempts.
const ledgerPanel = createLedgerPanel({
  api: window.playgroundAPI,
  elements: {
    overlay: document.getElementById("ledgerOverlay"),
    table: document.getElementById("ledgerTable"),
    foot: document.getElementById("ledgerFoot"),
    closeButton: document.getElementById("ledgerClose"),
    saveButton: document.getElementById("ledgerSave"),
    labelInput: document.getElementById("ledgerLabel"),
  },
});
const openLedgerBtn = document.getElementById("openLedger");
if (openLedgerBtn) openLedgerBtn.addEventListener("click", () => { void ledgerPanel.open(); });
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && ledgerPanel.isOpen()) ledgerPanel.close();
});

publishAgentState();

function resize() {
  let sceneChanged = false;
  const nextPixelRatio = cappedPixelRatio();
  if (renderer.getPixelRatio() !== nextPixelRatio) {
    renderer.setPixelRatio(nextPixelRatio);
    axisRenderer.setPixelRatio(nextPixelRatio);
    sceneChanged = true;
  }

  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  if (world.renderWidth !== width || world.renderHeight !== height) {
    world.renderWidth = width;
    world.renderHeight = height;
    renderer.setSize(width, height, false);
    labelRenderer.setSize(width, height);
    // Package B: LineMaterial's linewidth (px) and Line2's raycast are both defined
    // relative to this resolution uniform — stale values after a resize would make
    // fat lines (and their hit area) the wrong screen-space size.
    for (const material of fatLineMaterials) material.resolution.set(width, height);
    camera.aspect = width / Math.max(height, 1);
    camera.updateProjectionMatrix();
    if (world.autoFit && world.positions?.length) {
      updateBounds(world.positions);
      // Marker/pin transforms contain inverse-scale compensation; refresh them after
      // an aspect-driven fit changes root.scale. Guides live outside root and also
      // need their explicit model->scene coordinates recomputed.
      if (world.state) {
        updateNodes(world.state);
        updatePinAxes(world.state);
        updateGuides(world.state);
      }
    }
    sceneChanged = true;
  }

  const axisRect = axisCanvas.getBoundingClientRect();
  const axisWidth = Math.max(1, Math.round(axisRect.width));
  const axisHeight = Math.max(1, Math.round(axisRect.height));
  if (world.axisRenderWidth !== axisWidth || world.axisRenderHeight !== axisHeight) {
    world.axisRenderWidth = axisWidth;
    world.axisRenderHeight = axisHeight;
    axisRenderer.setSize(axisWidth, axisHeight, false);
    sceneChanged = true;
  }

  const cpRect = cpCanvas.getBoundingClientRect();
  const cpWidth = Math.max(1, Math.round(cpRect.width * nextPixelRatio));
  const cpHeight = Math.max(1, Math.round(cpRect.height * nextPixelRatio));
  if (cpCanvas.width !== cpWidth || cpCanvas.height !== cpHeight) drawCreasePattern();

  if (sceneChanged) requestRender("resize");
  return sceneChanged;
}

function renderAxisGizmo() {
  axisGroup.quaternion.copy(camera.quaternion).invert();
  axisRenderer.render(axisScene, axisCamera);
}

function animate(ts = performance.now()) {
  const resized = resize();
  const controlsChanged = Boolean(controls.update());
  const cameraChanged = cameraChangedSinceLastRender();
  if (controlsChanged) requestRender("controls-update");
  if (cameraChanged) requestRender("camera");
  if (!world.dragging) postStep();
  // PLAN_self_intersection_contact P3: settle-edge fire point (see world.selfIntersections's
  // comment in the world object literal for why this lives HERE rather than only in
  // applyState — several code paths set world.settled=true directly, bypassing
  // applyState entirely). This runs every rAF tick, but the boolean edge-check itself
  // is ~free; the expensive O(F^2) worker-side scan only runs when requestSelfIntersectionCheck
  // actually posts a message, which is gated on the rising edge below.
  if (world.state && world.settled && !world.selfIntersectionsSettledPrev) {
    requestSelfIntersectionCheck();
  }
  world.selfIntersectionsSettledPrev = Boolean(world.settled);
  // (BraveGuericke) A held OS frame is static (postStep is gated) — don't treat it as
  // an active solver, or the dirty-render loop would re-render every frame forever and
  // undo the felt-speed idle-render win. During an active OS drive, liveActive still
  // keeps the canvas updating.
  const osHeldStatic = Boolean(world.osLiveFoldHold && world.osLiveFoldPayloadEligible);
  // msg 4305: keep the canvas rendering continuously while a spring is loaded, same
  // continuous-drive treatment as foldWeldActive/snapActive elsewhere in this file —
  // (!world.settled || isSoftSpringForceActive()) so a spring-driven step still marks
  // the frame active even in the instant world.settled had already latched true.
  const solverActive = Boolean(
    world.state && !world.foldWeldActive && !osHeldStatic && (!world.settled || isSoftSpringForceActive()),
  );
  const liveActive = Boolean(world.liveFoldController?.isActive || world.liveFoldPending);
  const interactionActive = Boolean(world.pending || world.dragging || world.snapActive || world.nodeHold || liveActive);
  const shouldRender = Boolean(world.renderDirty || resized || controlsChanged || cameraChanged || solverActive || interactionActive);
  if (shouldRender) {
    renderer.render(scene, camera);
    labelRenderer.render(scene, camera);
    renderAxisGizmo();
    world.renderDirty = false;
    world.renderFrames += 1;
    world.lastRenderTs = ts;
  } else {
    world.skippedRenderFrames += 1;
  }
  if (previewCandidateController.hasActivePreview() && (shouldRender || resized || cameraChanged)) {
    previewCandidateController.render();
  }
  requestAnimationFrame(animate);
}

try {
  setTheme(localStorage.getItem("origami-playground-theme") || "dark");
} catch {
  setTheme("dark");
}
restoreCpLayout();
restoreAsideLayout();
restoreUiScale();
// Apply the saved global panel default (View + solver + section layout) now that the panel
// manager has initialised (it owns section order). No-op if nothing was saved.
bootApplyPanelPrefs();
updateStrainScale();
syncStrainScaleVisibility();
syncFoldDepthFromSlider();
// offload/import-centric (NobleEuler): the app no longer ships special models, so it
// boots to an EMPTY import-first state instead of auto-generating a Miura sheet. The
// #importPrompt overlay invites a FOLD/JSON import; postStep() is gated on world.state
// so the empty solver isn't stepped. resetToInitialState() remains wired to the Reset
// button and re-load paths; it's just not called at boot. (Headless agents/tests still
// call loadModelPreset()/loadSheet() to load the retained .json research assets.)
statusEl.textContent = "Import a FOLD or JSON model to begin.";
modelBadge.textContent = "no model";  // offload: cleared until an import lands
animate();

// ── Twin Client (TwinClientCC 2026-06-25) ────────────────────────────
// Shared by the twin client (state/canvas push) and the ⑬ session recorder
// (recording file uploads) — both talk to the same twin-server.
function resolveTwinUrl() {
  const fallback = "http://127.0.0.1:8740";
  try {
    const raw = new URLSearchParams(location.search).get("twinUrl")
      || localStorage.getItem("origami-twin-url");
    if (!raw) return fallback;
    const parsed = new URL(raw);
    const localHost = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname);
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && localHost) return parsed.origin;
  } catch {}
  return fallback;
}

// Push internal state + real rendered canvas pixels to twin-server(:8740)
// so AI tools / other tabs can observe any playground tab at any time.
// renderer already uses preserveDrawingBuffer:true → option (B): canvas
// .toDataURL() is valid outside animate(), so a plain setInterval suffices.
(function initTwinClient() {
  const TWIN_URL = resolveTwinUrl();
  let tabId;
  try {
    tabId = sessionStorage.getItem("origami-twin-tab-id") || (() => {
      const id = "tab-" + crypto.randomUUID().slice(0, 8);
      sessionStorage.setItem("origami-twin-tab-id", id);
      return id;
    })();
  } catch { tabId = "tab-" + Math.random().toString(36).slice(2, 10); }

  // ㉓ (Shuto直接要望): expose the tab id so the header chip + playgroundAPI.getTabId()
  // can read it, and so a human running several tabs in parallel can point AI tools
  // at "this one" (cross-checked against GET /tabs on the twin server).
  world.twinTabId = tabId;
  world.twinUrl = TWIN_URL;
  world.twinConnected = false;

  const twinTabBadge = document.getElementById("twinTabBadge");
  function shortTabId(id) {
    // displayId() convention: short suffix, click reveals/copies the full id.
    const digits = String(id || "").replace(/^tab-/, "");
    return digits.slice(-8) || String(id || "");
  }
  function updateTwinTabBadge() {
    if (!twinTabBadge) return;
    if (!world.twinConnected) { twinTabBadge.hidden = true; return; }
    twinTabBadge.hidden = false;
    twinTabBadge.textContent = shortTabId(tabId);
  }
  function setTwinConnected(connected) {
    if (world.twinConnected === connected) return;
    world.twinConnected = connected;
    updateTwinTabBadge();
  }

  function currentModel() {
    try { return document.getElementById("modelBadge")?.textContent?.trim() || "unknown"; } catch { return "unknown"; }
  }

  function pushSnapshot(withCanvas) {
    let state = {};
    try { state = window.playgroundAPI?.getState?.() ?? {}; } catch {}
    const body = {
      state,
      canvasPNG: null,
      cpPNG: null,
      frame: world.renderFrames ?? 0,
      ts: Date.now(),
      visibility: document.visibilityState,
      url: location.href,
      model: currentModel(),
    };
    if (withCanvas) {
      try { body.canvasPNG = canvas.toDataURL("image/png"); } catch {}
      try { body.cpPNG    = cpCanvas.toDataURL("image/png"); } catch {}
    }
    fetch(TWIN_URL + "/tab/" + tabId, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((res) => setTwinConnected(res.ok), () => setTwinConnected(false));
  }

  // ㉓: chip click -> POST /tab/:id/ping so an AI watching GET /tabs can tell
  // which of several concurrently-open tabs a human just pointed at (most
  // recent pingedAt wins). Right-click / long-press copies the full id instead
  // (progressive disclosure: the common action — pointing — is the plain click).
  let twinPingFlashTimer = null;
  async function pingTwinTab() {
    if (!twinTabBadge || twinTabBadge.hidden) return;
    try {
      const res = await fetch(TWIN_URL + "/tab/" + tabId + "/ping", { method: "POST" });
      if (!res.ok) return;
      // A pure 400ms color flash was too subtle to notice (Shuto real-mouse
      // feedback, msg 4204) — swap the text like the copy feedback does, so a
      // click has an unmistakable confirmation independent of color perception.
      const original = twinTabBadge.textContent;
      twinTabBadge.textContent = "pinged ✓";
      twinTabBadge.classList.add("twin-tab-pinged");
      clearTimeout(twinPingFlashTimer);
      twinPingFlashTimer = setTimeout(() => {
        twinTabBadge.classList.remove("twin-tab-pinged");
        if (!twinTabBadge.hidden) twinTabBadge.textContent = original;
      }, 700);
    } catch {}
  }
  // Badge-independent ping for the panel button + playgroundAPI. The header chip was
  // retired from the canvas (§6, presentation.css #twinTabBadge display:none), so ping
  // now lives in the panel / API instead of floating over the model (Shuto 2026-07-14).
  world.pingTab = async function () {
    try {
      const res = await fetch(TWIN_URL + "/tab/" + tabId + "/ping", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      return { ok: res.ok, tabId, pingedAt: data.pingedAt ?? null };
    } catch (error) {
      return { ok: false, tabId, pingedAt: null, error: String(error) };
    }
  };
  function copyTwinTabId() {
    // navigator.clipboard.writeText() can hang indefinitely without a genuine
    // user gesture behind it (observed in automated testing) — the visual
    // feedback must not be gated on that promise settling, or a stuck/denied
    // clipboard permission silently kills the only feedback the click gets.
    navigator.clipboard.writeText(tabId).catch(() => {});
    if (!twinTabBadge) return;
    const original = twinTabBadge.textContent;
    twinTabBadge.textContent = "copied";
    setTimeout(() => { if (!twinTabBadge.hidden) twinTabBadge.textContent = original; }, 700);
  }
  if (twinTabBadge) {
    twinTabBadge.addEventListener("click", () => { void pingTwinTab(); });
    twinTabBadge.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      void copyTwinTabId();
    });
    let longPressTimer = null;
    twinTabBadge.addEventListener("pointerdown", () => {
      longPressTimer = setTimeout(() => { void copyTwinTabId(); }, 550);
    });
    const cancelLongPress = () => clearTimeout(longPressTimer);
    twinTabBadge.addEventListener("pointerup", cancelLongPress);
    twinTabBadge.addEventListener("pointerleave", cancelLongPress);
  }

  function twinCommandError(error) {
    if (!error) return "unknown command error";
    if (error instanceof Error) return error.stack || error.message || String(error);
    return String(error);
  }

  function jsonSafe(value) {
    if (value === undefined) return null;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return String(value);
    }
  }

  function allowedTwinCommandMethod(method) {
    const api = window.playgroundAPI;
    return typeof method === "string"
      && method.length > 0
      && !method.startsWith("__")
      && api
      && Object.prototype.hasOwnProperty.call(api, method)
      && typeof api[method] === "function";
  }

  function postCommandResult(cmdId, payload) {
    return fetch(TWIN_URL + "/tab/" + tabId + "/command_result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cmdId, ...payload }),
    }).then((res) => {
      if (!res.ok) throw new Error(`Twin command result POST failed (${res.status})`);
      return res;
    });
  }

  async function executeTwinCommand(command) {
    const cmdId = String(command?.cmdId || "");
    if (!cmdId) return;
    try {
      const method = command?.method;
      if (!allowedTwinCommandMethod(method)) {
        throw new Error(`Twin command rejected: method "${method}" is not an allowed playgroundAPI method`);
      }
      const args = command.args === undefined ? [] : command.args;
      if (!Array.isArray(args)) throw new Error("Twin command rejected: args must be an array");
      const value = window.playgroundAPI[method](...args);
      const result = value && typeof value.then === "function" ? await value : value;
      await postCommandResult(cmdId, { ok: true, result: jsonSafe(result) });
    } catch (error) {
      await postCommandResult(cmdId, { ok: false, error: twinCommandError(error) });
    }
  }

  let commandPollActive = false;
  async function pollTwinCommands() {
    if (commandPollActive) return { skipped: true };
    commandPollActive = true;
    const longpoll = twinCommandChannelState.mode === "longpoll";
    twinCommandChannelState.pendingWait = longpoll;
    try {
      const suffix = longpoll ? "?wait=25" : "";
      const res = await fetch(TWIN_URL + "/tab/" + tabId + "/commands/pending" + suffix, { cache: "no-store" });
      twinCommandChannelState.pendingWait = false;
      twinCommandChannelState.lastPollAt = Date.now();
      if (!res.ok) throw new Error(`Twin command poll failed (${res.status})`);
      if (longpoll && res.headers.get("x-twin-command-mode") !== "longpoll") {
        twinCommandChannelState.mode = "interval";
      }
      const payload = await res.json();
      const commands = Array.isArray(payload?.commands) ? payload.commands : [];
      twinCommandChannelState.consecutiveErrors = 0;
      if (commands.length) twinCommandChannelState.lastCommandAt = Date.now();
      let commandTransportError = null;
      for (const command of commands) {
        try {
          await executeTwinCommand(command);
        } catch (error) {
          // The server already drained this batch. Keep executing later commands
          // so one failed result POST cannot silently discard its siblings, then
          // fail the poll once so commandChannel.consecutiveErrors records it.
          commandTransportError ||= error;
        }
      }
      if (commandTransportError) throw commandTransportError;
      return { commands: commands.length, mode: twinCommandChannelState.mode };
    } catch (error) {
      twinCommandChannelState.consecutiveErrors += 1;
      setTwinConnected(false);
      throw error;
    }
    finally {
      twinCommandChannelState.pendingWait = false;
      commandPollActive = false;
    }
  }
  window.__origamiPollTwinCommands = pollTwinCommands;

  function twinPollDelay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  async function runTwinCommandLoop() {
    let errorBackoffMs = 125;
    for (;;) {
      try {
        await pollTwinCommands();
        setTwinConnected(true);
        errorBackoffMs = 125;
        if (twinCommandChannelState.mode === "interval") await twinPollDelay(1000);
      } catch (error) {
        console.warn("[twin] command poll retry", twinCommandChannelState.consecutiveErrors, twinCommandError(error));
        await twinPollDelay(errorBackoffMs);
        errorBackoffMs = Math.min(8000, errorBackoffMs * 2);
      }
    }
  }

  // fullPagePNG: composited full-page screenshot (DOM chrome + real WebGL canvases).
  // Uses html-to-image (SVG foreignObject, no iframe clone) to capture the DOM,
  // then composites the real WebGL canvas pixels at their correct screen positions.
  let _fpCapturing = false;
  async function pushFullPage() {
    if (_fpCapturing || typeof htmlToImage === "undefined") return;
    _fpCapturing = true;
    try {
      const sceneCanvas = document.getElementById("scene");
      const cpCv        = document.getElementById("creasePattern");
      const analyzeCv   = document.getElementById("analyzeCurve");
      const SCALE = 0.75;
      drawAnalyzeCurve();

      // Capture DOM only, excluding WebGL canvases and iframes.
      const domCanvas = await htmlToImage.toCanvas(document.body, {
        pixelRatio: SCALE,
        filter: (el) => el !== sceneCanvas && el !== cpCv && el !== analyzeCv && el.tagName !== "IFRAME",
        skipFonts: true,   // skip font fetching for speed (text still renders via fallback)
      });

      // Composite real WebGL canvas pixels on top at their screen positions.
      const ctx = domCanvas.getContext("2d");
      for (const src of [sceneCanvas, cpCv, analyzeCv]) {
        if (!src) continue;
        try {
          const r = src.getBoundingClientRect();
          ctx.drawImage(src, r.left * SCALE, r.top * SCALE, r.width * SCALE, r.height * SCALE);
        } catch {}
      }

      const dataUrl = domCanvas.toDataURL("image/png");
      fetch(TWIN_URL + "/tab/" + tabId, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullPagePNG: dataUrl }),
      }).catch(() => {});
    } catch {}
    _fpCapturing = false;
  }

  // ── Push scheduling (2026-07-14: periodic-freeze fix) ─────────────
  // pushFullPage() (htmlToImage full-DOM composite) costs ~2 s of *synchronous*
  // main-thread work. On a blind 3 s setInterval it starved the rAF render loop
  // and froze the whole app (UI + sim together) every few seconds. Fix: never
  // run it on a blind timer — only when the main thread is genuinely idle and
  // the tab is visible, and not right after a user interaction. That confines
  // the capture to quiet moments (nothing animating, imperceptible) while
  // keeping /page.png fresh whenever the app is idle. Hard off-switch for the
  // projector demo: ?twin=off (or playgroundAPI.setTwinPush(false)).
  const isLocalOrigin = ["127.0.0.1", "localhost", "::1", "[::1]", ""].includes(location.hostname);
  const twinExplicitOn = /(?:^|[?&])(?:twin=(?:on|1|true)|twinUrl=)/i.test(location.search);
  const twinDisabledByUrl = /(?:^|[?&])twin=(?:off|0|false)(?:&|$)/i.test(location.search);
  const twinActiveOrigin = isLocalOrigin || twinExplicitOn;
  world.twinPushEnabled = twinActiveOrigin && !twinDisabledByUrl;
  world.setTwinPush = (on) => { world.twinPushEnabled = on !== false; return world.twinPushEnabled; };

  // Track recent user interaction so a heavy capture never starts as the user
  // is about to (or is) manipulating the model.
  let lastInteractTs = 0;
  const bumpInteract = () => { lastInteractTs = Date.now(); };
  for (const ev of ["pointerdown", "pointermove", "wheel", "keydown"]) {
    window.addEventListener(ev, bumpInteract, { passive: true });
  }

  // requestIdleCallback firing already implies the main thread had idle slack
  // last frame — i.e. the sim isn't saturating it. No timeout: if the page is
  // busy indefinitely the capture simply waits (page.png goes stale, which is
  // acceptable and already documented for busy/hidden tabs).
  const scheduleIdle = window.requestIdleCallback
    ? (fn) => window.requestIdleCallback(fn)
    : (fn) => setTimeout(fn, 500);
  const FULLPAGE_MIN_GAP_MS = 4000;
  const INTERACT_QUIET_MS = 1200;
  function scheduleFullPage() {
    scheduleIdle(async () => {
      try {
        if (world.twinPushEnabled
            && document.visibilityState === "visible"
            && (Date.now() - lastInteractTs) > INTERACT_QUIET_MS) {
          await pushFullPage();
        }
      } finally {
        setTimeout(scheduleFullPage, FULLPAGE_MIN_GAP_MS);
      }
    });
  }

  // Lightweight state heartbeat every 1 s (keeps tab alive in server registry).
  setInterval(() => { if (world.twinPushEnabled) pushSnapshot(false); }, 1000);
  // Snapshot with real canvas pixels every 1.5 s (~31 ms; preserveDrawingBuffer
  // makes toDataURL() safe any time). Skip when hidden/disabled.
  setInterval(() => {
    if (world.twinPushEnabled && document.visibilityState === "visible") pushSnapshot(true);
  }, 1500);
  // Initial push shortly after load so the tab appears immediately.
  if (world.twinPushEnabled) {
    setTimeout(() => pushSnapshot(true), 500);
    scheduleFullPage();
  }
  if (twinActiveOrigin && !twinDisabledByUrl) {
    void runTwinCommandLoop();
  }
})();
// ── End Twin Client ──────────────────────────────────────────────────
