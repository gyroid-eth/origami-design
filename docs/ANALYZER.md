# The A↔B Transition-State Analyzer (`scripts/analyze_ab.py`)

**English** · [日本語](./ANALYZER.ja.md)

Given a bar-and-hinge origami model and two stable configurations **A** and **B**,
the analyzer finds the **transition state** between them — the index-1 saddle point
of the elastic energy whose height sets the snap barrier — and reports:

- forward (A→saddle) and reverse (B→saddle) **energy barriers**,
- the **path** between the states (as a sequence of full 3D configurations),
- whether the result is **certified** or only an upper bound (see below),
- feasibility: whether every state along the path is free of panel
  self-intersections.

This is the backend behind the playground's **Analyze (A↔B)** panel; it also runs
standalone from the command line.

---

## Requirements & quick start

Python with `numpy`, `scipy`, `matplotlib`. The zero-setup way is
[uv](https://docs.astral.sh/uv/):

```bash
# from the repo root
uv run --with numpy --with scipy --with matplotlib \
  python scripts/analyze_ab.py \
    --model model.json \
    --state-a state_a.json --state-b state_b.json \
    --reaction top_ring_z \
    --saddle-method auto \
    --dump-states --out out/
```

Normally you don't invoke this by hand: run `node analyze-server/analyze_server.mjs`
(the playground's **Analyze** panel talks to it on port 8741) and the server builds
exactly this command line for you, streams progress, and inlines the results.

### Input files

- **`--model`** — a playground export (`origami_design_playground_v1` JSON; the
  **Model → Export → JSON** button in the UI). It carries the canonical
  bar-and-hinge model: node positions, bars (with rest lengths and axial
  stiffness), hinges (creases + facet-triangulation diagonals, each with rest
  angle, stiffness, kind, M/V assignment), triangles, weld pairs, and the current
  fold-progress rest schedule.
- **`--state-a` / `--state-b`** — `{"positions": [[x,y,z], …]}` in the model's
  canonical node order. In the UI these come from **Mark A** / **Mark B**.
- **`--certify-state`** — certify a single state (no saddle search); useful as a
  smoke test.

### Output files (`--out DIR`)

| File | Content |
|---|---|
| `summary.json` | Everything: inputs echo, endpoint certification, barrier block, path rows, method diagnostics, feasibility |
| `states/state_NNNN.json` | Full 3D configuration of every path state (with `--dump-states`) |
| `energy_force_curve.png` | Energy (and dE/ds) along the path |
| `progress.json` | Machine-readable progress contract (phase / step / frac / message) — what the server streams to the UI |

Key `summary.json` fields:

- `certify.A` / `certify.B` — endpoint polish results: absolute energy, residual,
  drift, `branchId` (a sign signature of all hinge dihedrals — a cheap basin
  fingerprint), and per-endpoint self-intersection checks.
- `barrier.forward_A_to_B` / `barrier.reverse_B_to_A` and
  `barrier.polished_saddle` (energy, negative eigenvalues, label — e.g.
  `confirmed_index1_chain` vs `upper_bound_only`).
- `irc.path_rows[]` — one row per path state (`state_index` keys into
  `states/`, plus arc length, relative energy, reaction coordinate value).
- `irc.landed_pair` / `irc.confirmed_connected` — where the descent from the
  saddle actually landed (see *Certification* below).
- `feasibility` — self-intersection scan over endpoints and all path states.
- `inputs.saddle_method_requested` vs `inputs.saddle_method` — what you asked
  for vs what actually ran (with the routing/fallback reason).

---

## How it works

The pipeline has five stages:

**1. Endpoint certification.** Each input state is polished to a strict local
minimum (L-BFGS on the bar-and-hinge energy), and rejected if it drifts to a
different basin (`branchId` change), fails to converge, or self-intersects.
Barrier numbers computed from uncertified endpoints are meaningless, so this
gate is not skippable.

**2. Method routing (`--saddle-method auto`).** The tangent-stiffness spectrum at
both endpoints decides the route: well-conditioned endpoints (a clean scalar
reaction coordinate exists) go to **sweep**; ill-conditioned ones (soft modes,
near-singular Hessian — typical for anchor-free sheets) go to **arclength**.
Explicit method choices are honored, with loud errors instead of silent
substitutions when a method's preconditions aren't met.

**3. Saddle search** — one of four methods:

- **Sweep** — displacement control along a scalar reaction coordinate (a node's
  height, a ring's mean height): fix the coordinate, relax all other DOF, step
  from A to B. Meaningful only when the coordinate matches how the structure is
  physically driven. On anchor-free models an absolute coordinate degenerates
  into a rigid-body mode and the sweep goes flat — a flat profile is a signal of
  a bad coordinate, **not** of a missing barrier.
- **Min-mode** — seeds interpolated on the A–B chord climb uphill along the
  softest Hessian eigenvector (eigenvector following) until they converge on a
  saddle. Excellent for localized transitions (a single vertex popping through).
  If every default seed rolls back into a well, a wider seed spread
  (`0.2 … 0.8`) is retried automatically; `inputs.minmode_wide_fallback` records
  when this happened.
- **Arc length (MGDCM)** — a generalized-displacement-control continuation
  (Yang & Shieh 1990) that traces the equilibrium curve by arc length, rounding
  the limit points (snap-back) where load- or displacement-control stalls.
- **Chain of states** — a string of images pinned at A and B relaxes
  perpendicular to the path toward the minimum-energy path (string method).
  Two refinements keep it honest on strongly tilted landscapes, where plain
  strings slide off the narrow barrier region: a **climbing image** — the
  highest-energy interior image has its force component along the path tangent
  reversed (`F − 2(F·τ̂)τ̂`, upwind tangent per Henkelman et al. 2000), so it
  climbs to the saddle instead of sliding off — and **energy-weighted
  respacing**, which concentrates images in the high-energy region. Deterministic
  by construction (fixed noise seed). Requires a pinned gauge on anchor-free
  models (see *Gauge*).

**4. Saddle polish + certification.** The best candidate is polished to a true
stationary point (RFO), and its Hessian spectrum is checked for **exactly one
negative eigenvalue** (index-1). Then an **IRC descent** (intrinsic reaction
coordinate — steepest descent from the saddle, both directions) determines which
two basins the saddle actually connects.

**5. Feasibility.** Every path state is scanned for non-adjacent panel
interpenetration (Möller triangle–triangle test). The bar-and-hinge energy has no
contact term, so an energetically valid path can thread panels through each other;
such paths are flagged, not silently reported. `--contact penalty` adds a repulsive
penalty term to forbid this during the search itself.

### Gauge (`--gauge-mode`)

An anchor-free model has six zero-energy rigid-body modes that make the Hessian
singular. `projection` shifts them spectrally (analysis only, nothing pinned);
`pin_321` / `pin_4corner` pin 6 DOF physically (3-2-1 style), which is what the
chain method needs (its images live in real coordinates); `anchors` uses the
model's own anchored nodes. `auto` picks per method — chain on an anchor-free
model automatically gets `pin_321`.

### Certification standard

A barrier is reported as **certified** only when all three hold:

1. the polished saddle is **index-1** (exactly one negative Hessian eigenvalue),
2. the IRC descent lands in **both A and B** — not in some third minimum nearby
   (this genuinely happens: a real, confirmed saddle can belong to a different
   basin pair; `irc.landed_pair` tells you),
3. **every path state is self-intersection-free**.

Anything less is labeled an upper bound. Note that even a certified saddle is
the lowest *found*, not provably the lowest *existing* — running a second,
independent method is the practical check. In our tests on a deep Miura snap
state, min-mode and the climbing-image chain converged to the same saddle with
energies agreeing to ~10⁻¹³.

### Choosing a method

The dividing line is whether a scalar reaction coordinate exists that matches how
the structure is physically driven:

| | Anchor-free sheet, localized pop (e.g. Miura) | Anchored shell with a drive coordinate (e.g. Kresling compression) |
|---|---|---|
| First choice | **min-mode** (auto wide-seed fallback) | **sweep** (auto picks it) |
| Path / certification | **chain** (+ auto pin_321) | **arclength** in the snap-back region |
| Must also check | cross-method agreement | localized (symmetry-broken) channels + self-intersection |
| Avoid | sweep (absolute coordinates degenerate) | — |

---

## Option reference

| Option | Default | Meaning |
|---|---|---|
| `--model` | required | playground_v1 model JSON |
| `--state-a`, `--state-b` | — | endpoint states (`positions`) |
| `--certify-state` | — | certify a single state and exit |
| `--reaction` | none | display/sweep coordinate: `top_ring_z` or `node:<i>:z`; omit for reaction-free chain display |
| `--saddle-method` | `auto` | `auto` \| `sweep` \| `minmode` \| `arclength` \| `chain` |
| `--steps`, `--refine` | 21, 25 | sweep resolution / refinement |
| `--minmode-alphas` | `0.075,0.1,0.125,0.15` | chord seed positions (auto-widened on total failure) |
| `--minmode-maxiter` | 80 | per-seed climb iterations |
| `--arclength-initial-load` | — | MGDCM first increment |
| `--arclength-max-icr` | — | MGDCM max increments |
| `--chain-images` | default | number of string images |
| `--chain-iterations` | default | string relaxation iterations |
| `--chain-climbing` / `--no-chain-climbing` | on | climbing image + energy-weighted respacing |
| `--gauge-mode` | `auto` | `projection` \| `anchors` \| `pin_321` \| `pin_4corner` |
| `--contact` | `off` | `penalty` adds a self-contact penalty during the search |
| `--contact-d0[-scale]`, `--contact-kc[-scale]` | 0.05, 100 | contact activation distance / stiffness |
| `--dump-states`, `--out` | — | write path states / output directory |

The analyze server (`analyze-server/`) forwards all of these from the HTTP request
body, echoes back every option it accepted (`acceptedOptions`), and rehydrates
finished jobs from disk on restart.

---

## Files

| File | Role |
|---|---|
| `scripts/analyze_ab.py` | The analyzer: certification, routing, four saddle methods, IRC, feasibility |
| `scripts/bar_hinge_static.py` | Static bar-and-hinge energy/gradient/Hessian core (with weld/seam support) |
| `scripts/geometry_contact.py` | Triangle–triangle self-intersection tests and the contact penalty |

## References

- Liu, K. & Paulino, G.H. (2017). Proc. R. Soc. A, 473(2206) — bar-and-hinge
  formulation (MERLIN).
- Yang, Y.B. & Shieh, M.S. (1990). AIAA Journal, 28(12) — generalized
  displacement control; the sign-flip/limit-point logic derives from MERLIN2's
  public MATLAB reference implementation.
- Henkelman, G., Uberuaga, B.P. & Jónsson, H. (2000). J. Chem. Phys., 113(22) —
  climbing-image NEB, upwind tangent.
- E, W., Ren, W. & Vanden-Eijnden, E. (2002). Phys. Rev. B, 66(5) — string
  method.
