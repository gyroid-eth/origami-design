# Architecture

`origami-design` is built around a **browser-first physics playground** with optional local Node/Python services for agent observability, content-addressed state storage, and static transition-state analysis.

```
┌──────────────────────────────────────────────────────────────────────┐
│ Browser (webdemo/playground.html)                                    │
│  ├─ 3D Viewport (Three.js) + 2D Crease Pattern Canvas + CP Editor    │
│  ├─ Control Panel + Model Library + Model Ledger UI                  │
│  ├─ Document Store / Command Registry (webdemo/store/)               │
│  ├─ Physics Web Worker (webdemo/playground_worker.js)                │
│  │   ├─ Compliant Bar-and-Hinge Solver (solver.js / dynamics.mjs)    │
│  │   ├─ Edge & Area Weld + Soft-Spring Contraction (area_weld.mjs)   │
│  │   └─ Live Self-Intersection Check (geometry_contact.js)           │
│  ├─ Fast Live-Fold Oracle (webdemo/os_oracle/ — OrigamiSimulator)    │
│  └─ Introspectable API (window.playgroundAPI + describe())           │
└──────────────┬────────────────────────────────┬──────────────────────┘
               │ (optional, localhost only)     │ (optional, localhost)
               ▼                                ▼
┌──────────────────────────────┐  ┌────────────────────────────────────┐
│ Twin Server (:8740)          │  │ Analyze Server (:8741)             │
│ webdemo/twin-server/         │  │ webdemo/analyze-server/            │
│  ├─ Live tab state & PNGs    │  │  └─ Async jobs -> Python CLI       │
│  ├─ Command channel (AI)     │  │     scripts/analyze_ab.py          │
│  └─ Model Ledger store       │  │     scripts/bar_hinge_static.py    │
│     (webdemo/ledger/)        │  │     scripts/geometry_contact.py    │
└──────────────────────────────┘  └────────────────────────────────────┘
```

## 1. Unified Payload Format (`origami_design_playground_v1`)

All models — whether loaded from the curated library, converted from `.fold` / `.svg` / `.dxf` / images, or exported from the typed Python `origami_design` model — compile into a single JSON payload (`origami_design_playground_v1`) carrying:

- Flat development coordinates (`x_flat_development`) and optional 3D embedding (`x_folded_embedding`)
- Triangulated faces, canonical node/edge addressing, and hinge rest angles (mountain/valley/facet-bending)
- Material stiffness (`axial`, `crease`, `facet`)
- Boundary/anchor constraints and edge/area weld declarations

## 2. Dual-Engine Coexistence

Interactive origami design has two conflicting demands: **high-speed folding** on large flat-foldable tessellations, and **exact structural mechanics** on non-flat rest angles, closed welded shells, and bistable snaps.

- **Fast interactive folding (flat-foldable ±180° rest angles)**: Delegated to the vendored OrigamiSimulator WebGL oracle (`webdemo/os_oracle/`), with deterministic `reset()` support and live hinge recomputation from actual 3D positions.
- **General compliant mechanics**: Handled by the bar-and-hinge Web Worker (`solver.js` / `dynamics.mjs`) and mirrored in Python (`scripts/bar_hinge_static.py`) for exact Hessian eigenvalue certification, arc-length continuation (MGDCM), min-mode saddle following, and climbing-image chain-of-states path optimization.

## 3. Content-Addressed Model Ledger (`webdemo/ledger/`)

Design candidates and intermediate fold checkpoints are stored as content-addressed JSON blobs indexed by an append-only `ledger.jsonl`. Display-only sidecar metadata (labels, camera view) is excluded from the content digest so saving the same physical state from different camera angles deduplicates cleanly.

## 4. Headless Parity (`webdemo/headless_session.mjs`)

The exact same worker physics stack runs directly in Node.js via `worker_threads` (`headless_session.mjs`), returning an isomorphic `getState()` payload and identical `branchId` signatures for automated testing and AI agent loops.
