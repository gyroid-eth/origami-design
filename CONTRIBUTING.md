# Contributing to `origami-design`

Thank you for your interest in contributing to **Origami Physics Playground (`origami-design`)**!
This project welcomes contributions from **origami researchers, structural engineers, web/graphics developers, and AI coding agents** alike.

## Quick Setup

### Core Browser Playground (Node.js only — zero npm dependencies)

```bash
node --version   # Node.js >= 20
./run-demo.sh    # Starts static server (:8790) + optional twin server (:8740)
```

Or run the static server directly:

```bash
npm start        # http://localhost:8732/playground.html
```

### Python Physics Analyzer & Converters (optional)

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
```

With [uv](https://docs.astral.sh/uv/):

```bash
uv run --with numpy --with scipy --with matplotlib --with pytest pytest
```

## Running Tests

Every pull request must pass the three CI gates:

```bash
# 1. Sanitize audit (no private paths, tokens, or excluded files)
npm run test:sanitize

# 2. Node.js unit & physics tests
npm run test:webdemo
npm run test:node

# 3. Python solver, converter & analyzer tests
pytest
```

## Core Engineering Principles

1. **UI ↔ API Parity**: Every UI control that mutates model state or camera view must expose a corresponding method on `window.playgroundAPI` and appear in `playgroundAPI.describe()`.
2. **Fail Loudly**: Never silently fall back to a different solver or return empty results without a machine-readable `reason`.
3. **Physical Honesty**:
   - Do not equate `maxFaceStrain` (crease residual in degrees) with geometric distortion — check `maxBarStrainPct` for actual bar stretch.
   - Do not claim a transition path is physically feasible without non-adjacent triangle–triangle self-intersection checks (`geometry_contact.py` / `geometry_contact.js`).
   - Always test no-op identity (`Apply(0 edits) === identity`) and round-trip idempotency (`export -> load -> export`) when touching state/export code.
4. **Verify What You Ship**: Changes to rendering or UI layout must be visually verified in a live foreground browser tab (hidden browser tabs throttle `requestAnimationFrame`).

## Good Areas to Contribute

- **Sequential folding / fold-order UI**: Moving beyond single-slider simultaneous folding to step-by-step partial crease actuation and state branching.
- **Contact & self-intersection handling**: Repulsive contact potentials or layer-ordering checks during live folding and kirigami deployment.
- **Importers & exporters**: Extending `.fold`, `.svg`, `.dxf`, and image crease-pattern converters; improving CP editor snapping and round-trip fidelity.
- **Multi-objective optimization & design loops**: Connecting the content-addressed Model Ledger with optimizers (e.g. Optuna) to optimize stiffness, compact footprint, and snap barriers.
- **Curated open crease patterns**: Submitting clean, permissively licensed (MIT / CC0 / public domain) origami and kirigami models with clear provenance.

## Using AI Coding Agents

If you are contributing with an AI coding agent (Claude Code, Codex, Gemini, Cursor, etc.), point it at [`AGENTS.md`](./AGENTS.md) first — it documents the architecture, headless verification harness (`webdemo/headless_session.mjs`), and physics invariants needed to work safely in this repository.
