# Origami Design Playground

**English** · [日本語](./README.ja.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

A browser-based environment for **designing origami & kirigami structures and analyzing their mechanics** — built so humans and AI agents can co-design folding mechanisms: import or edit a crease pattern, fold it live, close open sheets into shells with edge or face welds, snap between bistable states, and **certify the energy landscape** governing that snap.

Core folding, crease-pattern editing, welding, self-intersection checking, and snapping run **100% locally in the browser** (Web Worker physics — zero build step, zero backend required). Two optional local servers add AI tab observation / Model Ledger persistence and Python transition-state analysis.

> **Live Demo (GitHub Pages)**: Once GitHub Pages is enabled for this repository, the browser Playground is served directly at `https://gyroid-eth.github.io/origami-design/` with zero installation.

![Origami Design Playground: a waterbomb tessellation folded to 75% with live 2D crease pattern and control panel](./docs/img/hero.png)

---

## Quick Start

### 1. Run Locally (Node.js >= 20, zero `npm install`)

```bash
git clone https://github.com/gyroid-eth/origami-design.git
cd origami-design
./run-demo.sh
```

Open the printed URL (default <http://localhost:8790/playground.html>).
`./run-demo.sh` starts the zero-dependency static server (`webdemo/serve.mjs`) and the local `twin-server` (`:8740`) so the **Model Ledger** works out of the box.

For static serving only:

```bash
npm start
# -> http://localhost:8732/playground.html
```

### 2. Optional Python Analyzer & Importers

Install Python dependencies to enable on-the-fly `.fold` / `.svg` / `.dxf` / image import (`POST /convert`) and the A↔B transition-state analyzer (`scripts/analyze_ab.py`):

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
```

> **Note (Windows / custom Python)**: `webdemo/serve.mjs` calls `python3` by default. If `python3` is not your intended interpreter (for example on Windows where it may be the Microsoft Store stub), set `ORIGAMI_CONVERT_PYTHON`, e.g. `ORIGAMI_CONVERT_PYTHON=C:/Python312/python.exe ./run-demo.sh`.

Run all three dev servers (static + twin + analyzer) with auto-reload under tmux:

```bash
./webdemo/dev_servers.sh
```

---

## What It Does

- **Multi-source Crease Patterns & In-App CP Editor**: Load curated models from the **Model Library**, drop `.json` / `.fold` / `.svg` / `.dxf` / image crease patterns, or edit crease lines directly in the 2D crease-pattern pane (snap-aware add/move/delete, M/V/B assignment, undo/redo, A4 print export).
- **Dual-Engine Live Folding**: Combines a fast OrigamiSimulator WebGL oracle (`webdemo/os_oracle/`) for large flat-foldable tessellations with a general compliant **bar-and-hinge** Web Worker solver (`solver.js` / `dynamics.mjs`) for non-flat rest angles, closed shells, and deterministic evaluation.
- **Edge Welds, Area Welds & Soft-Spring Closure**: Join boundary edges into closed tubes/cylinders (e.g. Kresling) using a one-sided soft-spring reel-in, or bond upper/lower faces across multi-sheet kirigami structures (`area_weld.mjs`) while preserving non-manifold material hinges.
- **Bistability & Transition-State Analyzer (`A ↔ B`)**: Mark two stable states, run sweep / min-mode / MGDCM arc-length / climbing-image chain-of-states analysis (`scripts/analyze_ab.py`), scrub the 3D shape and strain colormap along the energy profile, and certify index-1 saddle points. See [docs/ANALYZER.md](./docs/ANALYZER.md).
- **Live Self-Intersection Detection**: Every settled state runs an exact Möller triangle–triangle check across non-adjacent faces (`geometry_contact.js` / `geometry_contact.py`) and highlights penetrating panels so non-physical pass-throughs are never mistaken for valid states.
- **Content-Addressed Model Ledger**: Save design states and checkpoints under a content hash (with view sidecars excluded from deduplication) to compare candidates and jump back to any prior configuration.
- **Built for Human + AI Co-Design**: Full UI↔API parity via `window.playgroundAPI` (180+ introspectable methods via `playgroundAPI.describe()`), isomorphic Node headless runner (`webdemo/headless_session.mjs`), and live tab state/pixel streaming via `twin-server`.

| Model Library | Model Ledger |
|---|---|
| ![Model library](./docs/img/library.png) | ![Model ledger](./docs/img/ledger.png) |

---

## Architecture & Repository Layout

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the full diagram and solver routing details.

| Path | Description |
|---|---|
| `webdemo/` | Browser Playground (`playground.html`), Web Worker physics, document store (`store/`), Model Ledger (`ledger/`), OrigamiSimulator oracle (`os_oracle/`), curated `data/`, and optional servers (`twin-server/`, `analyze-server/`). |
| `origami_design/` | Typed Python `OrigamiDesign` model, seam/compliant operators, FOLD export, and validation CLI. |
| `scripts/` | Python transition-state analyzer (`analyze_ab.py`), static bar-and-hinge solver (`bar_hinge_static.py`), contact check (`geometry_contact.py`), area weld (`area_weld.py`), format converters, and CI sanitize gate (`sanitize_audit.py`). |
| `tests/` | Curated Node.js and Python (`pytest`) regression suites. |
| `docs/` | Architecture, analyzer guide ([EN](./docs/ANALYZER.md) / [JA](./docs/ANALYZER.ja.md)), and local/private model overlay instructions ([LOCAL_MODELS.md](./docs/LOCAL_MODELS.md)). |

---

## Testing & Verification

```bash
npm run test:sanitize   # Checks for personal paths, secrets, and excluded files
npm run test:webdemo    # Standalone webdemo Node tests
npm run test:node       # Physics, store, ledger, and weld Node tests
pytest                  # Python solver, converter, and analyzer tests
```

---

## Roadmap & Contributing

We actively welcome PRs and issues from both humans and AI coding agents:

- **Sequential folding / fold-order authoring**: Partial crease actuation and state branching beyond a single global fold slider.
- **Contact-aware live folding**: Repulsive contact potentials and layer ordering for real-paper feasibility.
- **Interactive multi-objective optimization**: Coupling the Model Ledger with adaptive optimizers for stiffness, folded footprint, and snap barriers.
- **Importer & CP editor polish**: Richer `.fold` / `.svg` / `.dxf` fidelity and open geometric crease patterns.

Start with [CONTRIBUTING.md](./CONTRIBUTING.md) (for humans) and [AGENTS.md](./AGENTS.md) (for AI coding agents).
Want to keep private models alongside the public repo? See [docs/LOCAL_MODELS.md](./docs/LOCAL_MODELS.md).

---

## License & Credits

Released under the **MIT License** — see [LICENSE](./LICENSE) and [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
The vendored live-fold oracle in `webdemo/os_oracle/` is based on **Origami Simulator** by Amanda Ghassaei, Erik Demaine, and Neil Gershenfeld (MIT License).
