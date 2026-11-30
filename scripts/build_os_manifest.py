#!/usr/bin/env python3
"""Build a model manifest for the gallery pull-down from the OrigamiSimulator asset tree.

For every OS example (FOLD + SVG) emit one row:
  {name, source: "FOLD"|"SVG", category, vert_count, status, heavy, has_curves, reason}

status:
  ready        - converts to a non-empty, simple-faced, loadable playground_v1 CP now.
  unsupported  - cannot be represented by our bar-hinge importer (curved creases) or
                 conversion raised. `reason` explains.
heavy: vert_count above HEAVY_THRESHOLD (gallery should lazy-fetch / warn — repo/Syncthing
       bloat guard; do NOT pre-bake huge converted JSON into the repo).

Pre-bake: ready AND non-heavy models also get their converted playground_v1 JSON written to
webdemo/data/converted/<baked_file> so the gallery can fetch+load on click (no in-browser
converter needed). `prebaked: true` + `baked_file` mark those rows. Heavy/unsupported are NOT
baked (bloat guard). webdemo/data/converted/ is excluded from Syncthing (.stignore) and git
(.gitignore) — it is a per-machine build artifact, regenerable by re-running this script.

This drives NobleEuler's pull-down: "only activate rows with status==ready"; heavy rows get a
weight warning. Reuses the real converters (fold_to_playground / svg_to_playground) so the
manifest's verdict == what the app would actually load.

Run: PYTHONPATH="$PWD" python3 scripts/build_os_manifest.py [--assets DIR] [--out FILE] [--force]
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import os
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from scripts.fold_to_playground import fold_to_playground  # noqa: E402
from scripts.fold_to_svg import fold_to_svg  # noqa: E402
from scripts.playground_to_fold import playground_to_fold  # noqa: E402
from scripts.svg_to_playground import svg_to_fold, svg_to_playground  # noqa: E402

DEFAULT_ASSETS = Path.home() / "code/origami-refs/OrigamiSimulator/assets"
LOCAL_ORACLE_ASSETS = PROJECT_ROOT / "webdemo" / "os_oracle" / "assets"
HEAVY_THRESHOLD = 3000  # verts; above this the gallery should warn / lazy-fetch
CONVERTED_DIR = PROJECT_ROOT / "webdemo" / "data" / "converted"  # pre-baked playground JSON (git/sync-ignored)
CACHE_INDEX_PATH = CONVERTED_DIR / ".cache_index.json"
CURATED_KRESLING_PLAYGROUND = PROJECT_ROOT / "webdemo" / "data" / "playground_kresling.json"
CURATED_KRESLING_FOLDWELD = PROJECT_ROOT / "webdemo" / "data" / "playground_kresling_foldweld.json"
CURATED_KRESLING_FOLD = CONVERTED_DIR / "kresling.fold"
CURATED_KRESLING_SVG = CONVERTED_DIR / "kresling.svg"
CURATED_TRI_PRISM_3SQUARE = PROJECT_ROOT / "webdemo" / "data" / "playground_tri_prism_3square.json"
# Plain 3x3 Miura (rows=3,cols=3,angle=60 — no defect). Generated from the app's own
# makeMiuraSheet via exportJson(). The parametric Miura lives only behind params / the
# hidden modelPreset <select>, so it wasn't reachable from the Model library gallery —
# this curated row surfaces it there (same mechanism as the curated Kresling rows). It
# is the neutral snap-test source model. Absent → skipped cleanly (build stays green).
CURATED_MIURA3X3_SNAP = PROJECT_ROOT / "webdemo" / "data" / "playground_miura3x3.json"

# Bump CONVERTER_VERSION whenever svg_to_playground.py, fold_to_playground.py,
# or their BarHingeModel conversion dependency changes.
# This forces a full rebuild on next run, preventing stale cached output from being served.
CONVERTER_VERSION = "4"

# curve commands as PATH-DATA tokens (not letters anywhere in the XML — "style"/"class" etc.
# contain c/s/a). Tokenize each path `d` the same way the parser does, then look for a
# standalone curve-command letter token.
_PATH_TOKEN = re.compile(r"[MmLlHhVvZzCcSsQqTtAa]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?")
_CURVE_LETTERS = set("CcSsQqTtAa")
# directories that are not gallery models (docs, and our own run outputs nested in the refs)
SKIP_DIRS = {"doc", "origami-design"}


# ---------------------------------------------------------------------------
# Cache helpers
# ---------------------------------------------------------------------------

def _src_hash(path: Path) -> str:
    """SHA-256 of CONVERTER_VERSION + file bytes, truncated to 24 hex chars."""
    h = hashlib.sha256(CONVERTER_VERSION.encode())
    h.update(path.read_bytes())
    return h.hexdigest()[:24]


def _src_hash_many(paths: list[Path]) -> str:
    """SHA-256 of CONVERTER_VERSION + several source files, truncated to 24 hex chars."""
    h = hashlib.sha256(CONVERTER_VERSION.encode())
    for path in paths:
        h.update(str(path.relative_to(PROJECT_ROOT)).encode())
        h.update(b"\0")
        h.update(path.read_bytes())
        h.update(b"\0")
    return h.hexdigest()[:24]


def _load_cache_index() -> dict:
    """Load the sidecar cache index, or return empty dict on any error."""
    if CACHE_INDEX_PATH.exists():
        try:
            return json.loads(CACHE_INDEX_PATH.read_text())
        except Exception:  # noqa: BLE001
            return {}
    return {}


def _save_cache_index(index: dict) -> None:
    CONVERTED_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_INDEX_PATH.write_text(json.dumps(index, indent=2) + "\n")


# ---------------------------------------------------------------------------
# Classifiers (unchanged logic — these call the real converters)
# ---------------------------------------------------------------------------

def _svg_has_curves(svg_text: str) -> bool:
    """True iff any <path d=...> uses a curve command (C/S/Q/T/A) as an actual path command."""
    try:
        root = ET.fromstring(svg_text)
    except ET.ParseError:
        return False
    for el in root.iter():
        if el.tag.split("}")[-1] != "path":
            continue
        d = el.get("d", "")
        for tok in _PATH_TOKEN.findall(d):
            if tok in _CURVE_LETTERS:
                return True
    return False


def _category(path: Path, assets: Path) -> str:
    rel = path.relative_to(assets)
    return rel.parts[0] if len(rel.parts) > 1 else "Root"


def _category_from_rel(rel: str) -> str:
    parts = Path(rel).parts
    return parts[0] if len(parts) > 1 else "Root"


def _classify_svg(path: Path) -> dict:
    txt = path.read_text(errors="replace")
    has_curves = _svg_has_curves(txt)
    row = {"source": "SVG", "has_curves": has_curves}
    try:
        fold = svg_to_fold(txt)
        vc = len(fold["vertices_coords"])
        faces = fold["faces_vertices"]
        nonsimple = sum(1 for f in faces if len(set(f)) != len(f))
        row["vert_count"] = vc
        if has_curves:
            # line parser drops curve commands -> geometry is wrong even if it "parses"
            row["status"] = "unsupported"
            row["reason"] = "curved creases (arc/bezier) not representable by bar-hinge importer"
        elif not faces or nonsimple:
            row["status"] = "unsupported"
            row["reason"] = f"face extraction degenerate (faces={len(faces)}, non-simple={nonsimple})"
        else:
            # full build must not raise; keep the payload so build_manifest can pre-bake it
            row["_payload"] = svg_to_playground(txt, name=path.stem)
            row["status"] = "ready"
            row["reason"] = ""
    except Exception as e:  # noqa: BLE001
        row.setdefault("vert_count", 0)
        row["status"] = "unsupported"
        row["reason"] = f"{type(e).__name__}: {str(e).splitlines()[0][:80]}"
    return row


def _classify_fold(path: Path) -> dict:
    row = {"source": "FOLD", "has_curves": False}
    try:
        fold = json.loads(path.read_text())
        vc = len(fold.get("vertices_coords", []))
        row["vert_count"] = vc
        # full build must not raise; keep the payload so build_manifest can pre-bake it
        row["_payload"] = fold_to_playground(fold, name=path.stem)
        row["status"] = "ready"
        row["reason"] = ""
    except Exception as e:  # noqa: BLE001
        row.setdefault("vert_count", 0)
        row["status"] = "unsupported"
        row["reason"] = f"{type(e).__name__}: {str(e).splitlines()[0][:80]}"
    return row


def _safe_name(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", name)


# ---------------------------------------------------------------------------
# Curated models (project-authored, durable across manifest regeneration)
# ---------------------------------------------------------------------------

def _without_vertex_weld_pairs(records: list[dict]) -> list[dict]:
    """Keep seam edge declarations without pre-weld vertex pairs.

    vertex_pairs are correct for a closed/canonical model, but if they are
    embedded into the flat library import, address.mjs treats the document as
    already welded before foldWeldClose runs.  The worker can derive the same
    vertex pairs from weld_edges/edge_pairs after the open strip has folded.
    """
    cleaned: list[dict] = []
    for record in records:
        if not isinstance(record, dict):
            continue
        row = dict(record)
        row.pop("vertex_pairs", None)
        cleaned.append(row)
    return cleaned


def _curated_kresling_payload() -> dict:
    """Return the library Kresling as an open fold-weld strip.

    The closed preset is the canonical bistable target and carries the design
    stiffness used by the snap preset.  The gallery import, however, must start
    as the flat unwelded CP and then run foldWeldClose; the validated open-strip
    payload is therefore the runtime source for the library rows.
    """
    canonical = json.loads(CURATED_KRESLING_PLAYGROUND.read_text())
    payload = json.loads(CURATED_KRESLING_FOLDWELD.read_text())
    payload["name"] = "kresling"
    payload["description"] = "Kresling fold-weld library import generated from the validated open strip."
    payload["default_progress"] = 0.0
    payload["weld_records"] = _without_vertex_weld_pairs(payload.get("weld_records") or [])

    topology = dict(payload.get("topology") or {})
    topology["original_nodes"] = len(payload.get("nodes") or [])
    topology["canonical_nodes"] = int((payload.get("model") or {}).get("node_count", topology["original_nodes"]))
    topology["weld_pair_count"] = 0
    topology["max_preweld_gap"] = 0.0
    payload["topology"] = topology

    provenance = dict(payload.get("provenance") or {})
    provenance.update({
        "canonical_source": str(CURATED_KRESLING_PLAYGROUND.relative_to(PROJECT_ROOT)),
        "fold_weld_source": str(CURATED_KRESLING_FOLDWELD.relative_to(PROJECT_ROOT)),
        "canonical_source_stiffness": canonical.get("stiffness") or {},
        "canonical_source_hinge_rest": (canonical.get("stiffness") or {}).get("hinge_rest"),
        "runtime_stiffness": payload.get("stiffness") or {},
        "roundtrip_note": (
            "Library Kresling loads as an unwelded flat strip.  Closed preset stiffness is "
            "preserved here for provenance; runtime stiffness is the validated open-strip "
            "fold-weld calibration used by webdemo/data/playground_kresling_foldweld.json."
        ),
    })
    payload["provenance"] = provenance
    return payload


def _curated_kresling_rows() -> list[dict]:
    """Build the canonical Kresling through both FOLD and SVG import paths.

    The model library only reads this manifest, so project-authored playground
    presets must be converted here rather than hand-edited into the JSON output.
    The generated .fold/.svg source artifacts live in CONVERTED_DIR beside the
    baked playground payloads so the gallery CLI hint remains runnable.
    """
    payload = _curated_kresling_payload()
    fold = playground_to_fold(payload, name="kresling", coord_source="dev")
    svg_text = fold_to_svg(fold)

    CONVERTED_DIR.mkdir(parents=True, exist_ok=True)
    CURATED_KRESLING_FOLD.write_text(json.dumps(fold, indent=2) + "\n")
    CURATED_KRESLING_SVG.write_text(svg_text)

    source_hash = _src_hash_many([CURATED_KRESLING_PLAYGROUND, CURATED_KRESLING_FOLDWELD])
    fold_payload = fold_to_playground(fold, name="kresling")
    svg_payload = svg_to_playground(svg_text, name="kresling", source_path=str(CURATED_KRESLING_SVG))

    base = {
        "name": "kresling",
        "category": "Bistable",
        "status": "ready",
        "reason": "",
        "heavy": False,
        "has_curves": False,
        "vert_count": len(fold["vertices_coords"]),
        "_src_hash": source_hash,
    }
    noembed_payload = copy.deepcopy(fold_payload)
    noembed_payload["name"] = "kresling_noembed"
    noembed_payload.pop("x_folded_embedding", None)

    return [
        {
            **base,
            "source": "FOLD",
            "file": str(CURATED_KRESLING_FOLD.relative_to(PROJECT_ROOT)),
            "_payload": fold_payload,
        },
        {
            **base,
            "source": "SVG",
            "file": str(CURATED_KRESLING_SVG.relative_to(PROJECT_ROOT)),
            "_payload": svg_payload,
        },
        {
            **base,
            "name": "kresling_noembed",
            "source": "playground",
            "file": str((CONVERTED_DIR / "kresling.json").relative_to(PROJECT_ROOT)),
            "_payload": noembed_payload,
        },
    ]


def _curated_prism_3square_rows() -> list[dict]:
    """Expose the 3-square prism as an embedding A/B pair.

    Both rows are derived from the same validated fold-weld preset during every
    manifest build.  The no-embedding variant therefore cannot drift from its
    control in topology, stiffness, or rest angles.
    """
    if not CURATED_TRI_PRISM_3SQUARE.exists():
        return []

    source_payload = json.loads(CURATED_TRI_PRISM_3SQUARE.read_text())
    embedded_payload = copy.deepcopy(source_payload)
    embedded_payload["name"] = "prism_3square"

    # The retained weld fixture records its authored 120° fold targets on the
    # crease edges, while its model.hinges rest angles are all zero because the
    # historical one-shot weld path reads x_folded_embedding directly.  Library
    # foldProgress drives model.hinges, so materialize those already-authored
    # edge targets into the two crease rests for both A/B variants.
    target_by_edge = {
        tuple(sorted(int(node) for node in edge.get("canonical") or [])):
            math.radians(float(edge["target_fold_angle_deg"]))
        for edge in embedded_payload.get("edges") or []
        if edge.get("target_fold_angle_deg") is not None
    }
    for hinge in (embedded_payload.get("model") or {}).get("hinges") or []:
        if hinge.get("kind") == "facet_bend":
            continue
        key = tuple(sorted(int(node) for node in hinge.get("edge") or []))
        if key not in target_by_edge:
            raise ValueError(f"prism crease {key} has no authored target_fold_angle_deg")
        hinge["rest_angle"] = target_by_edge[key]

    noembed_payload = copy.deepcopy(embedded_payload)
    noembed_payload["name"] = "prism_3square_noembed"
    noembed_payload.pop("x_folded_embedding", None)

    base = {
        "category": "Bistable",
        "source": "playground",
        "status": "ready",
        "reason": "",
        "heavy": False,
        "has_curves": False,
        "vert_count": len(source_payload.get("nodes") or []),
        "file": str(CURATED_TRI_PRISM_3SQUARE.relative_to(PROJECT_ROOT)),
        "_src_hash": _src_hash(CURATED_TRI_PRISM_3SQUARE),
    }
    return [
        {**base, "name": "prism_3square", "_payload": embedded_payload},
        {**base, "name": "prism_3square_noembed", "_payload": noembed_payload},
    ]


def _curated_miura3x3_snap_rows() -> list[dict]:
    """Curated 3x3 Miura snap test model (Shuto-authored playground JSON).

    Loadable from the browser Model library as a bistable snap-test fixture: load
    the flat/deployed 3x3 Miura, push the center vertex to snap it (crease flip),
    mark A/B, run Analyze. The (heavier) A/B analyzer acceptance fixture is derived
    from this same geometry. The model library only reads the manifest, so this is
    registered as a curated row rather than hand-edited into the JSON output.

    Uses the playground JSON directly as the baked payload (no FOLD/SVG round-trip
    — this is a load-and-snap fixture, not an import-path parity test). Skips
    cleanly (returns []) when the source file is not present yet, so the build
    stays green before Shuto drops the file in.
    """
    if not CURATED_MIURA3X3_SNAP.exists():
        return []
    payload = json.loads(CURATED_MIURA3X3_SNAP.read_text())
    nodes = payload.get("nodes") or []
    return [{
        "name": "miura3x3",
        "category": "Tessellations",
        "source": "playground",
        "status": "ready",
        "reason": "",
        "heavy": False,
        "has_curves": False,
        "vert_count": len(nodes),
        "file": str(CURATED_MIURA3X3_SNAP.relative_to(PROJECT_ROOT)),
        "_src_hash": _src_hash(CURATED_MIURA3X3_SNAP),
        "_payload": payload,
    }]


# ---------------------------------------------------------------------------
# Bake (incremental)
# ---------------------------------------------------------------------------

def _bake_converted(rows: list[dict]) -> dict:
    """Write converted playground_v1 JSON for ready & non-heavy rows to CONVERTED_DIR.

    Cache hits (rows with _cache_hit set) skip the write when the baked file already has the
    right name — the existing file on disk is the correct content by definition (same source
    hash).  Returns the new cache index dict to be saved by the caller.
    """
    CONVERTED_DIR.mkdir(parents=True, exist_ok=True)
    seen: set[str] = set()
    baked = 0
    skipped = 0
    new_index: dict = {}
    current_fnames: set[str] = set()

    for r in rows:
        r["prebaked"] = False

        # Row meta that can reconstruct the row without calling classify again
        row_meta = {k: v for k, v in r.items()
                    if k in ("status", "source", "has_curves", "vert_count", "reason")}
        index_entry: dict = {"hash": r.get("_src_hash", ""), "row_meta": row_meta}

        is_ready = r.get("status") == "ready"
        is_heavy = r.get("heavy", False)
        has_payload = "_payload" in r
        cache_hit_fname = r.get("_cache_hit")  # None for non-cache-hits

        if not is_ready or is_heavy or (not has_payload and cache_hit_fname is None):
            # Not baked: unsupported or heavy — still record in index to skip classify next time
            new_index[r["file"]] = index_entry
            continue

        # Determine output filename (same collision logic as before)
        fname = f"{_safe_name(r['name'])}.json"
        if fname in seen:
            fname = f"{_safe_name(r['category'] + '_' + r['name'])}.json"
        seen.add(fname)
        current_fnames.add(fname)

        if cache_hit_fname is not None:
            if cache_hit_fname == fname:
                # Perfect cache hit: file already on disk with correct content
                skipped += 1
            else:
                # fname changed (name-collision order shifted); copy old → new
                old = CONVERTED_DIR / cache_hit_fname
                if old.exists():
                    (CONVERTED_DIR / fname).write_bytes(old.read_bytes())
                baked += 1
        else:
            # Cache miss: write from payload
            (CONVERTED_DIR / fname).write_text(json.dumps(r["_payload"]) + "\n")
            baked += 1

        r["prebaked"] = True
        r["baked_file"] = fname
        index_entry["baked_file"] = fname
        new_index[r["file"]] = index_entry

    # Remove stale baked files (present on disk but no longer in the manifest)
    for stale in CONVERTED_DIR.glob("*.json"):
        if stale.name not in current_fnames:
            stale.unlink()

    print(f"baked {baked} new / {skipped} cached (skipped) -> "
          f"{CONVERTED_DIR.relative_to(PROJECT_ROOT)}")
    return new_index


# ---------------------------------------------------------------------------
# Main build
# ---------------------------------------------------------------------------

def build_manifest(assets: Path, bake: bool = True, force: bool = False) -> list[dict]:
    cache_index = {} if (not bake or force) else _load_cache_index()
    rows: list[dict] = []
    seen_rels: set[str] = set()

    def scan_assets(root_assets: Path) -> None:
        if not root_assets.exists():
            return
        for root, dirs, files in os.walk(root_assets):
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
            for fn in sorted(files):
                p = Path(root) / fn
                ext = p.suffix.lower()
                if ext not in (".svg", ".fold"):
                    continue

                rel = str(p.relative_to(root_assets))
                if rel in seen_rels:
                    continue
                seen_rels.add(rel)

                src_hash = _src_hash(p)
                cached = cache_index.get(rel, {})
                cm = cached.get("row_meta", {})

                # Determine if this is a valid cache hit (skip classify)
                if bake and not force and cached.get("hash") == src_hash:
                    cache_status = cm.get("status", "")
                    cache_heavy = cm.get("vert_count", 0) > HEAVY_THRESHOLD
                    if cache_status != "ready":
                        # Unsupported in cache: no baked file needed
                        cache_hit = True
                        cache_hit_fname = None
                    elif cache_heavy:
                        # Heavy in cache: never baked, no file needed
                        cache_hit = True
                        cache_hit_fname = None
                    else:
                        # Ready + light: baked file must still exist on disk
                        bf = cached.get("baked_file")
                        cache_hit = bool(bf and (CONVERTED_DIR / bf).exists())
                        cache_hit_fname = bf if cache_hit else None
                else:
                    cache_hit = False
                    cache_hit_fname = None

                if cache_hit:
                    row = dict(cm)
                    row["_cache_hit"] = cache_hit_fname
                else:
                    row = _classify_svg(p) if ext == ".svg" else _classify_fold(p)

                row["_src_hash"] = src_hash
                row["name"] = p.stem
                row["file"] = rel
                row["category"] = _category_from_rel(rel)
                row["heavy"] = row.get("vert_count", 0) > HEAVY_THRESHOLD
                rows.append(row)

    scan_assets(assets)
    # Project-local oracle assets preserve curated/generated OS fixtures that are not present in
    # the upstream checkout, notably Tessellations/miura_sharpangle_mini.fold.
    scan_assets(LOCAL_ORACLE_ASSETS)

    rows.extend(_curated_kresling_rows())
    rows.extend(_curated_prism_3square_rows())
    rows.extend(_curated_miura3x3_snap_rows())

    if bake:
        new_index = _bake_converted(rows)
        _save_cache_index(new_index)

    for r in rows:
        r.pop("_payload", None)
        r.pop("_cache_hit", None)
        r.pop("_src_hash", None)
    rows.sort(key=lambda r: (r["category"], r["source"], r["name"]))
    return rows


def main(argv=None) -> int:
    import time
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--assets", type=Path, default=DEFAULT_ASSETS)
    ap.add_argument("--out", type=Path, default=None)
    ap.add_argument("--force", action="store_true",
                    help="Ignore cache; re-convert all models (use after converter logic changes "
                         "or bump CONVERTER_VERSION to have the same effect automatically).")
    a = ap.parse_args(argv)

    t0 = time.perf_counter()
    rows = build_manifest(a.assets, force=a.force)
    elapsed = time.perf_counter() - t0

    from collections import Counter
    by_status = Counter(r["status"] for r in rows)
    by_source = Counter(r["source"] for r in rows)
    ready = [r for r in rows if r["status"] == "ready"]
    heavy = [r for r in rows if r["heavy"]]
    manifest = {
        "schema": "origami_design_model_manifest_v1",
        "generated_by": "scripts/build_os_manifest.py",
        # provenance only (no consumer reads this); keep home-relative so the
        # generated manifest stays free of personal absolute paths (OSS sanitize)
        "assets_root": "~/" + str(Path(a.assets).absolute().relative_to(Path.home())) if str(a.assets).startswith(str(Path.home())) else str(a.assets),
        "heavy_threshold_verts": HEAVY_THRESHOLD,
        "summary": {
            "total": len(rows),
            "ready": by_status.get("ready", 0),
            "unsupported": by_status.get("unsupported", 0),
            "heavy": len(heavy),
            "by_source": dict(by_source),
        },
        "models": rows,
    }
    out = json.dumps(manifest, indent=2) + "\n"
    if a.out:
        a.out.write_text(out)
        print(f"wrote {a.out}")
    # console summary table
    print(f"total {len(rows)}  ready {by_status.get('ready',0)}  "
          f"unsupported {by_status.get('unsupported',0)}  heavy {len(heavy)}  "
          f"({elapsed:.1f}s)")
    cats = sorted({r["category"] for r in rows})
    for c in cats:
        cr = [r for r in rows if r["category"] == c]
        rd = sum(1 for r in cr if r["status"] == "ready")
        print(f"  {c:18} {rd:3}/{len(cr):3} ready  "
              f"(unsupported: {sorted({r['reason'][:30] for r in cr if r['status']!='ready'})})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
