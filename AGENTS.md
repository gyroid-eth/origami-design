# AGENTS.md — Guide for AI Coding Agents

This file is the canonical onboarding guide for AI coding agents working on `origami-design`.

## Repository Layout

| Directory | Purpose |
|---|---|
| `webdemo/` | Browser Playground (`playground.html`), Web Worker physics (`playground_worker.js`, `solver.js`, `dynamics.mjs`), UI (`ui/`), document store (`store/`), content-addressed Model Ledger (`ledger/`), vendored OrigamiSimulator oracle (`os_oracle/`), and optional local servers (`twin-server/`, `analyze-server/`). |
| `origami_design/` | Typed Python `OrigamiDesign` model, seam/compliant operators, FOLD export, and validation CLI. |
| `scripts/` | Python static bar-and-hinge solver (`bar_hinge_static.py`), A↔B transition-state analyzer (`analyze_ab.py`), triangle–triangle contact (`geometry_contact.py`), area weld (`area_weld.py`), format converters (`fold_to_playground.py`, `svg_to_playground.py`, `dxf_to_playground.py`, `img_to_playground.py`), and CI sanitize gate (`sanitize_audit.py`). |
| `tests/` | Curated Node.js (`test_*.mjs`) and Python (`test_*.py`) regression suites. |
| `docs/` | Architecture, transition-state analyzer guide (`ANALYZER.md`), and local model overlay guide (`LOCAL_MODELS.md`). |

## Running Verification

Always close the verification loop before reporting completion:

```bash
npm run test:sanitize    # Must pass with 0 findings
npm run test:webdemo     # Standalone webdemo Node tests
npm run test:node        # Core, store, ledger, weld, and physics Node tests
pytest                   # Python solver, converter, and analyzer tests
```

For headless simulation driving without a browser, use `webdemo/headless_session.mjs`:

```js
import { createSession } from "./webdemo/headless_session.mjs";
```

In a live browser tab, introspect all available controls before reading source code:

```js
window.playgroundAPI.describe()
```

## Non-Negotiable Engineering Invariants

1. **UI ↔ API Parity**: Any UI control that mutates model state (or camera) must be exposed on `window.playgroundAPI` and documented in `playgroundAPI.describe()`. Never add a UI-only state mutation.
2. **No Node Built-ins in Browser Bundle**: `webdemo/ui/playground.js` and everything it imports must remain browser-pure ES modules (`node:*` / `require(` breaks the browser boot even if Node tests pass).
3. **Dual-Engine Solver Routing**:
   - Flat-foldable models with ±180° rest angles use the OrigamiSimulator live-fold oracle (`os_oracle/`) for interactive folding speed.
   - Non-flat rest angles, welded shells, area welds, snap actuation, and deterministic evaluation use the compliant bar-and-hinge solver (`solver.js` / `dynamics.mjs` / `bar_hinge_static.py`).
4. **Do Not Misread Diagnostics**:
   - `maxFaceStrain` is the crease dihedral residual in degrees (`maxHingeResidualDeg`), **not** geometric stretch. Check `maxBarStrainPct` for actual bar elongation (~0% = clean rigid-like fold; >2% = geometric distortion).
   - A clean `maxBarStrainPct` does **not** rule out panel interpenetration — check `geometry_contact` (Möller tri-tri intersection) before claiming a path or folded state is physically feasible.
5. **Convergence & Hidden-Tab Trap**:
   - In browsers, `requestAnimationFrame` is throttled/paused in hidden tabs, which freezes worker stepping while `pending` may appear `false`. Check `idle.lastGradient < 1e-3` rather than relying solely on `pending === false`.
6. **No-Op & Round-Trip Tests**:
   - Every edit/apply operation must assert no-op identity (`0 edits => unchanged`).
   - State serialization/restoration must assert round-trip idempotency (`export -> load -> export` fixed point, excluding timestamps).
7. **Standard Verification Model**:
   - Use plain `miura3x3` (`webdemo/data/playground_miura3x3.json`) as the default minimal real test sheet — do not use the special wedge-defect `miura3x3_beta` fixture as a generic smoke model.
8. **Clean Public Hygiene**:
   - Never commit personal filesystem paths, private keys/tokens, `.plist` files, or unverified third-party crease patterns. Put private models in the git-ignored `webdemo/data/local_models.json` overlay (see `docs/LOCAL_MODELS.md`).
