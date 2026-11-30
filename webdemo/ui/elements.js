export const canvas = document.getElementById("scene");
export const axisCanvas = document.getElementById("axisGizmo");
export const workbench = document.getElementById("workbench");
export const cpSplitter = document.getElementById("cpSplitter");
export const cpCollapse = document.getElementById("cpCollapse");
export const asideSplitter = document.getElementById("asideSplitter");
export const asideCollapse = document.getElementById("asideCollapse");
export const asideEl = document.querySelector("aside");
export const cpPanel = document.querySelector(".cp-panel");
export const pinMenu = document.getElementById("pinMenu");
export const pinMenuTitle = document.getElementById("pinMenuTitle");
export const pinAxisChecks = Array.from(document.querySelectorAll("[data-pin-axis]"));
export const moveMenu = document.getElementById("moveMenu");
export const moveMenuTitle = document.getElementById("moveMenuTitle");
export const moveAxisButtons = Array.from(document.querySelectorAll("[data-move-axis]"));
export const moveStepInput = document.getElementById("moveStepInput");
export const moveMinus = document.getElementById("moveMinus");
export const movePlus = document.getElementById("movePlus");
export const moveRelease = document.getElementById("moveRelease");
export const edgeMenu = document.getElementById("edgeMenu");
export const edgeMenuTitle = document.getElementById("edgeMenuTitle");
export const edgeFlip = document.getElementById("edgeFlip");
export const edgeUndo = document.getElementById("edgeUndo");
export const edgeRedo = document.getElementById("edgeRedo");
export const edgeAngleInput = document.getElementById("edgeAngleInput");
export const edgeAngleApply = document.getElementById("edgeAngleApply");
export const cpCanvas = document.getElementById("creasePattern");
export const cpStatus = document.getElementById("cpStatus");
export const cpEditToggle = document.getElementById("cpEditToggle");
export const cpEditToolbar = document.getElementById("cpEditToolbar");
export const cpEditApply = document.getElementById("cpEditApply");
export const cpEditRevert = document.getElementById("cpEditRevert");
export const cpEditPenButtons = Array.from(document.querySelectorAll("[data-cp-pen]"));
export const cpEditToolButtons = Array.from(document.querySelectorAll("[data-cp-tool]"));
export const cpEditorSection = document.getElementById("cpEditorSection");
export const cpSnapVerticesToggle = document.getElementById("cpSnapVerticesToggle");
export const cpSnapIntersectionsToggle = document.getElementById("cpSnapIntersectionsToggle");
export const cpSnapEdgesToggle = document.getElementById("cpSnapEdgesToggle");
export const cpSnapNormalsToggle = document.getElementById("cpSnapNormalsToggle");
export const cpSnapAxisSelect = document.getElementById("cpSnapAxisSelect");
export const cpSnapRadiusSlider = document.getElementById("cpSnapRadiusSlider");
export const cpSnapRadiusLabel = document.getElementById("cpSnapRadiusLabel");
export const modelPreset = document.getElementById("modelPreset");
export const modelFile = document.getElementById("modelFile");
export const exportJson = document.getElementById("exportJson");
export const printCp = document.getElementById("printCp");
export const modelDrop = document.getElementById("modelDrop");
export const importPrompt = document.getElementById("importPrompt"); // offload: import-first boot overlay
export const modelBadge = document.getElementById("modelBadge");
export const topologyBadge = document.getElementById("topologyBadge");
export const foldabilityBadge = document.getElementById("foldabilityBadge");
export const hingeResidualBadge = document.getElementById("hingeResidualBadge");
export const fabricationBadge = document.getElementById("fabricationBadge");
export const selfIntersectBadge = document.getElementById("selfIntersectBadge");
export const relaxStallBadge = document.getElementById("relaxStallBadge");
export const heftBadge = document.getElementById("heftBadge");

export const facetToggle = document.getElementById("facetToggle");
export const foldabilityToggle = document.getElementById("foldabilityToggle");
export const cpZoomReset = document.getElementById("cpZoomReset");
export const kLabelToggle = document.getElementById("kLabelToggle");
export const statusEl = document.getElementById("status");
export const energyValue = document.getElementById("energyValue");
export const strainValue = document.getElementById("strainValue");
export const perfValue = document.getElementById("perfValue");
export const energyBar = document.getElementById("energyBar");
export const energyFill = document.getElementById("energyFill");
export const strainViewSelect = document.getElementById("strainViewSelect");
export const nodeVisToggle = document.getElementById("nodeVisToggle");
export const pinVisToggle = document.getElementById("pinVisToggle");
export const markerSizeSlider = document.getElementById("markerSizeSlider");
export const creaseToggle = document.getElementById("creaseToggle");
export const creaseRow = document.getElementById("creaseRow");

export const energyToggle = document.getElementById("energyToggle");
export const layerToggle = document.getElementById("layerToggle");
export const foldEnergyToggle = document.getElementById("foldEnergyToggle");
export const residualMaxRow = document.getElementById("residualMaxRow");
export const axialClipRow = document.getElementById("axialClipRow");
export const residualScale = document.getElementById("residualScale");
export const axialScale = document.getElementById("axialScale");
export const barScale = document.getElementById("barScale");
export const barClipRow = document.getElementById("barClipRow");
export const autoClipRow = document.getElementById("autoClipRow");
export const energyScale = document.getElementById("energyScale");
export const strainMidTick = document.getElementById("strainMidTick");
export const strainMaxTick = document.getElementById("strainMaxTick");
export const axialMidTick = document.getElementById("axialMidTick");
export const axialMaxTick = document.getElementById("axialMaxTick");
export const barMidTick = document.getElementById("barMidTick");
export const barMaxTick = document.getElementById("barMaxTick");
export const energyMaxTick = document.getElementById("energyMaxTick");
export const themeToggle = document.getElementById("themeToggle");
export const uiScaleSlider = document.getElementById("uiScaleSlider");
export const uiScaleLabel = document.getElementById("uiScaleLabel");
export const snapSoundToggle = document.getElementById("snapSoundToggle");
export const snapReplay = document.getElementById("snapReplay");
export const analyzeMarkAButton = document.getElementById("analyzeMarkA");
export const analyzeMarkBButton = document.getElementById("analyzeMarkB");
export const analyzeGoAButton = document.getElementById("analyzeGoA");
export const analyzeGoBButton = document.getElementById("analyzeGoB");
export const analyzeButton = document.getElementById("analyzeButton");
export const analyzeAdvancedToggle = document.getElementById("analyzeAdvancedToggle");
export const analyzeAdvanced = document.getElementById("analyzeAdvanced");
export const analyzeSaddleMethodSelect = document.getElementById("analyzeSaddleMethod");
export const analyzeGaugeModeSelect = document.getElementById("analyzeGaugeMode");
export const analyzeChainHint = document.getElementById("analyzeChainHint");
export const analyzeMethodUsed = document.getElementById("analyzeMethodUsed");
export const analyzeCancelButton = document.getElementById("analyzeCancel");
export const analyzeProgress = document.getElementById("analyzeProgress");
export const analyzeProgressBar = document.getElementById("analyzeProgressBar");
export const analyzeProgressFill = document.getElementById("analyzeProgressFill");
export const analyzeProgressText = document.getElementById("analyzeProgressText");
export const analyzePathWarning = document.getElementById("analyzePathWarning");
export const analyzeCurve = document.getElementById("analyzeCurve");
export const analyzeCurveTooltip = document.getElementById("analyzeCurveTooltip");
export const analyzeScrub = document.getElementById("analyzeScrub");
export const analyzeScrubLabel = document.getElementById("analyzeScrubLabel");
export const analyzeStatus = document.getElementById("analyzeStatus");
export const analyzeReadout = document.getElementById("analyzeReadout");
export const analyzeMarkAState = document.getElementById("analyzeMarkAState");
export const analyzeMarkBState = document.getElementById("analyzeMarkBState");
export const analyzeBarrierLabel = document.getElementById("analyzeBarrierLabel");
export const analyzeWellDeltaLabel = document.getElementById("analyzeWellDeltaLabel");
export const analyzePointLabel = document.getElementById("analyzePointLabel");
export const analyzeBarrier = document.getElementById("analyzeBarrier");
export const analyzeSaddle = document.getElementById("analyzeSaddle");
export const analyzeWellDelta = document.getElementById("analyzeWellDelta");
export const analyzePoint = document.getElementById("analyzePoint");
export const startInput = document.getElementById("startInput");
export const resetButton = document.getElementById("resetButton");
export const foldLabel = document.getElementById("foldLabel");
export const foldMarker = document.getElementById("foldMarker");
export const pinReset = document.getElementById("pinReset");
export const dragHint = document.getElementById("dragHint");
export const recToggle = document.getElementById("recToggle");
export const recOptionsToggle = document.getElementById("recOptionsToggle");
export const recOptions = document.getElementById("recOptions");
export const recSettingsChip = document.getElementById("recSettingsChip");
export const recSourceButtons = Array.from(document.querySelectorAll("[data-rec-source]"));
export const recFps = document.getElementById("recFps");
export const recSampleHz = document.getElementById("recSampleHz");
export const recSessionName = document.getElementById("recSessionName");
export const recDownloadCopy = document.getElementById("recDownloadCopy");
export const recElapsedRow = document.getElementById("recElapsedRow");
export const recElapsed = document.getElementById("recElapsed");
export const recStatus = document.getElementById("recStatus");
export const agentStateEl = document.getElementById("playgroundAgentState");

export const inputs = {
  rows: document.getElementById("rowsInput"),
  cols: document.getElementById("colsInput"),
  angle: document.getElementById("angleInput"),
  disc: document.getElementById("discInput"),
  ka: document.getElementById("kaInput"),
  kc: document.getElementById("kcInput"),
  kb: document.getElementById("kbInput"),
  iter: document.getElementById("iterInput"),
  fold: document.getElementById("foldSlider"),
  strainMax: document.getElementById("strainMaxInput"),
  axialClip: document.getElementById("axialClipInput"),
  barClip: document.getElementById("barClipInput"),
};
