#!/usr/bin/env python3
"""twin.py — CLI for the digital-twin observation/command layer (twin-server :8740).

Removes the friction of hand-writing curl+python every time you observe or drive
a live playground tab. Stdlib only (urllib/json) — no deps, runs with any python3.

The twin server (webdemo/twin-server/twin_server.mjs) exposes each open tab's
live state + rendered pixels, and a command channel that runs any window.playgroundAPI
method in the tab (UI↔API parity). See md/OPERATIONS_playground_api.md.

Subcommands
-----------
  tabs                          list open tabs (marks the pinged / visible one)
  state [tab]                   summarize compact decision state (see METRIC NOTE)
  compact [tab]                 dump the compact state/snap/drive projection
  summary [tab] [--verbose]     dump the <15KB dynamic projection (per-edge opt-in)
  wait [tab] [timeout]          long-poll until converged=true and pending=false
                                (timeout is seconds, default 30)
  raw   [tab]                   dump the full state JSON
  cmd   [tab] <method> [args]   run a playgroundAPI method; args = JSON array
  submit [tab] <method> [args]  enqueue and return a command ID immediately
  job [tab] <cmd-id> [wait]     show bounded command progress/result (wait <=30s)
  recover [tab] <cmd-id>        combine command status, hold, and live state;
                                says whether retry/release is safe
  drive-barrier [tab] <dir> <opts>  bounded client-orchestrated barrier search
  png   [tab] [canvas|cp|page] [out]   save a render (default: canvas -> /tmp)
  marks [tab]                   goToMarkA/B and report the A->B motion + which
                                node moves most (reaction-coordinate diagnostic)
  doctor                        verify playground/twin/analyze health + on-disk git state

CP edit v1 recipe (same methods as the Edit CP toolbar):
  python3 scripts/twin.py cmd setCpEditMode '[true]'
  python3 scripts/twin.py cmd getCpLines
  python3 scripts/twin.py cmd addCreaseLine '[0,0,10,10,"M"]'
  python3 scripts/twin.py cmd applyCpEdits

Area weld recipe (Weld / seam > Faces; original material polygons):
  python3 scripts/twin.py cmd getMaterialFaces
  python3 scripts/twin.py cmd getAreaWelds
  python3 scripts/twin.py cmd selectAreaWeldFaces '["f_29","f_66"]'
  python3 scripts/twin.py cmd removeAreaWeldChecked '["bond_N"]'
  python3 scripts/twin.py cmd addAreaWeldChecked '["f_29","f_66"]'
  IDs above belong to Zero slit popup; query the lists for other models.
  Unweld preserves external pins. Inspect the command result before continuing.

[tab] is optional: when omitted, the pinged tab is used (the one a human most
recently clicked the tab-id chip on), else the sole visible non-stale tab.

METRIC NOTE (learned the hard way 2026-07-08):
  * maxBarStrainPct  -> ACTUAL geometric deformation. ~0 = clean rigid fold;
                        tens of % = genuinely crumpled panels. USE THIS to judge
                        whether geometry is broken.
  * maxFaceStrain    -> MISLEADINGLY NAMED. It is the crease-angle residual in
    (== maxHingeResidualDeg)  DEGREES (how far creases sit from their scheduled
                        rest angle), NOT a strain. High values are normal when
                        axial stiffness >> crease stiffness, or for a snapped
                        state (flipped creases). Do NOT read it as "broken".
"""
from __future__ import annotations

import json
import math
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import urllib.request
import urllib.error
import urllib.parse

TWIN = os.environ.get("ORIGAMI_TWIN_URL", "http://127.0.0.1:8740").rstrip("/")
PLAYGROUND = "http://127.0.0.1:8732"
ANALYZE = "http://127.0.0.1:8741"
TIMEOUT = 6.0
TWIN_LAUNCHD_LABEL = "com.shutoito.origami-twin"
DEV_TMUX_SESSION = "origami-dev-servers"
EXPECTED_TWIN_BUILD = "twin-server-v2-2026-07-15"
BOUNDED_BARRIER_FEATURES = {"commandExecutionLease", "boundedBarrierStep"}
COMMAND_TERMINAL_STATUSES = {"done", "error"}
MAX_INLINE_RESULT_BYTES = 2_000
MAX_JOB_WAIT_SECONDS = 30.0


class CommandWaitTimeout(RuntimeError):
    """The browser accepted a command but did not finish inside the CLI wait."""

    def __init__(self, tab: str, method: str, cmd_id: str, last: dict):
        super().__init__(f"command {cmd_id} ({method}) is still {last.get('status', 'unknown')}")
        self.tab = tab
        self.method = method
        self.cmd_id = cmd_id
        self.last = last


def _get(path: str, raw: bool = False, timeout: float = TIMEOUT):
    url = TWIN + path
    with urllib.request.urlopen(url, timeout=timeout) as r:
        data = r.read()
    return data if raw else json.loads(data)


def _post(path: str, body: dict) -> dict:
    req = urllib.request.Request(
        TWIN + path,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
        return json.loads(r.read())


def _tabs() -> list:
    return _get("/tabs")


def _resolve_tab(arg: str | None) -> str:
    """Pick a tab id: explicit arg, else pinged, else sole visible non-stale."""
    if arg and arg.startswith("tab-"):
        return arg
    tabs = _tabs()
    pinged = [t for t in tabs if t.get("pingedAt")]
    if pinged:
        return max(pinged, key=lambda t: t["pingedAt"])["id"]
    live_vis = [t for t in tabs if t.get("visibility") == "visible" and not t.get("stale")]
    if len(live_vis) == 1:
        return live_vis[0]["id"]
    ids = ", ".join(f"{t['id']}({t.get('model')})" for t in tabs)
    raise SystemExit(f"cannot auto-pick a tab (pinged=0, visible-live={len(live_vis)}). "
                     f"pass one explicitly. tabs: {ids}")


def _state(tab: str) -> dict:
    return _get(f"/tab/{tab}").get("state", {})


def _compact(tab: str) -> dict:
    return _get(f"/tab/{urllib.parse.quote(tab, safe='')}/compact")


def cmd_tabs(_args):
    tabs = _tabs()
    if not tabs:
        print("(no tabs registered — is a playground tab open with the twin client?)")
        return
    for t in tabs:
        mark = "PINGED" if t.get("pingedAt") else ""
        vis = t.get("visibility", "?")
        stale = "stale" if t.get("stale") else "live"
        print(f"{t['id']}  {t.get('model','?'):24s} {vis:8s} {stale:5s} {mark:6s} {t.get('url','')}")


def _hold_line(s: dict) -> str:
    # Shuto摩擦発見 (2026-07-09): read held-vs-released DIRECTLY, don't infer from energy.
    # snapActive/nodeHold live at the top level (new) AND inside `idle` (already published) —
    # prefer whichever is present so this works even before a reload.
    idle = s.get("idle") or {}
    hold = s.get("hold") or {}
    sa = hold.get("snapActive", s.get("snapActive", idle.get("snapActive")))
    nh = hold.get("nodeHold", s.get("nodeHold", idle.get("nodeHold")))
    verd = "RELEASED/free" if not (sa or nh) else "HELD (a push/drag is active)"
    return f"hold: snapActive={sa} nodeHold={nh}  -> {verd}   (a self-holding snap is high-E even when released — do NOT infer held from energy)"


def _relax_line(s: dict) -> str:
    # The `settled` flag false-negatives once the model goes idle (needs consecutive small-delta
    # frames that stop arriving). The reliable "relaxation done" signal is the GRADIENT ≈ 0 (force
    # balance), exposed in idle.lastGradient. Trust that over `settled`.
    idle = s.get("idle") or {}
    grad = idle.get("lastGradient")
    hold = s.get("hold") or {}
    sa = hold.get("snapActive", s.get("snapActive", idle.get("snapActive")))
    nh = hold.get("nodeHold", s.get("nodeHold", idle.get("nodeHold")))
    done = (not s.get("pending")) and (not sa) and (not nh) and isinstance(grad, (int, float)) and abs(grad) < 1e-4
    gtxt = f"{grad:.2e}" if isinstance(grad, (int, float)) else str(grad)
    verd = "RELAXED (force-balanced, done)" if done else "still relaxing / not force-balanced"
    return f"relax: gradient={gtxt} settledFlag={s.get('settled')}  -> {verd}   (trust gradient≈0, NOT settledFlag)"


def _fmt_metrics(s: dict) -> str:
    p = s.get("params", {}) or {}
    strain = s.get("strain") or {}
    bar = strain.get("maxBarStrainPct", s.get("maxBarStrainPct"))
    crease = strain.get("maxHingeResidualDeg", s.get("maxFaceStrain"))
    verdict = ""
    if isinstance(bar, (int, float)):
        verdict = "clean rigid fold" if bar < 2 else ("some stretch" if bar < 10 else "CRUMPLED")
    lines = [
        f"fold%={p.get('foldPercent')}  energy={_round(s.get('energy'))}  "
        f"converged={s.get('converged')} pending={s.get('pending')} settled={s.get('settled')}",
        _hold_line(s),
        _relax_line(s),
        f"maxBarStrainPct={_round(bar,3)}%  -> {verdict}   (this = real deformation)",
        f"maxFaceStrain={_round(crease,1)}deg  (= crease-vs-schedule residual, NOT deformation)",
        f"stiffness: axial={p.get('axialStiffness')} crease={p.get('creaseStiffness')} facet={p.get('facetStiffness')}",
    ]
    an = s.get("anchors")
    if an is not None:
        lines.append(f"anchors: {[a.get('node') for a in an]}  fixedDofCount={s.get('fixedDofCount')}")
    marks = (s.get("analyze") or {}).get("marks") or {}
    for lab in ("A", "B"):
        m = marks.get(lab)
        if m:
            c = m.get("certify", {}) or {}
            lines.append(f"mark {lab}: reaction={m.get('reaction')} E_abs={_round(c.get('E_abs'),2)} "
                         f"certify_ok={c.get('ok')} foldProgress={m.get('foldProgress')}")
        else:
            lines.append(f"mark {lab}: none")
    res = (s.get("analyze") or {}).get("result")
    if res:
        summ = res.get("summary", {})
        aps = summ.get("sweep", {}).get("arclength_path_status", {})
        b = summ.get("barrier", {})
        lines.append(f"analyze result: saddle={ (b.get('polished_saddle') or {}).get('label') } "
                     f"forward_A_to_B={_round(b.get('forward_A_to_B'),1)} reverse_B_to_A={_round(b.get('reverse_B_to_A'),1)}")
        if aps:
            lines.append(f"  path: stop={aps.get('stop_reason')} B_branch_reached={aps.get('B_branch_reached')} "
                         f"peak_E_rel={_round(aps.get('peak_E_rel'),1)} accepted_steps={aps.get('accepted_steps')}/{aps.get('max_icr')}")
    return "\n".join(lines)


def _round(v, n=2):
    try:
        return round(float(v), n)
    except (TypeError, ValueError):
        return v


def cmd_state(args):
    tab = _resolve_tab(args[0] if args else None)
    print(f"# {tab}")
    print(_fmt_metrics(_compact(tab)))


def cmd_compact(args):
    if len(args) > 1:
        raise SystemExit("usage: twin.py compact [tab]")
    tab = _resolve_tab(args[0] if args else None)
    print(json.dumps(_compact(tab), indent=2, ensure_ascii=False))


def cmd_raw(args):
    tab = _resolve_tab(args[0] if args else None)
    print(json.dumps(_state(tab), indent=2, ensure_ascii=False))


def cmd_summary(args):
    verbose = "--verbose" in args
    positional = [arg for arg in args if arg != "--verbose"]
    if len(positional) > 1:
        raise SystemExit("usage: twin.py summary [tab] [--verbose]")
    tab = _resolve_tab(positional[0] if positional else None)
    query = "?verbose=1" if verbose else ""
    summary = _get(f"/tab/{urllib.parse.quote(tab, safe='')}/summary{query}")
    print(json.dumps(summary, indent=2, ensure_ascii=False))


def cmd_wait(args):
    verbose = "--verbose" in args
    compact = "--compact" in args
    positional = [arg for arg in args if arg not in ("--verbose", "--compact")]
    tab_arg = positional.pop(0) if positional and positional[0].startswith("tab-") else None
    if len(positional) > 1:
        raise SystemExit("usage: twin.py wait [tab] [timeout-seconds] [--verbose|--compact]")
    if verbose and compact:
        raise SystemExit("wait accepts only one of --verbose or --compact")
    try:
        timeout = float(positional[0]) if positional else 30.0
    except ValueError as error:
        raise SystemExit("timeout must be a non-negative number of seconds") from error
    if timeout < 0:
        raise SystemExit("timeout must be a non-negative number of seconds")
    tab = _resolve_tab(tab_arg)
    query = urllib.parse.urlencode({"timeout": timeout, "verbose": 1 if verbose else 0, "view": "compact" if compact else "summary"})
    summary = _get(
        f"/tab/{urllib.parse.quote(tab, safe='')}/waitSettle?{query}",
        timeout=min(timeout, 120.0) + 5.0,
    )
    print(json.dumps(summary, indent=2, ensure_ascii=False))


def _parse_command_call(args: list[str], usage: str) -> tuple[str, str, list]:
    if not args:
        raise SystemExit(usage)
    if args[0].startswith("tab-"):
        if len(args) < 2:
            raise SystemExit(usage)
        tab, method, rest = args[0], args[1], args[2:]
    else:
        tab, method, rest = _resolve_tab(None), args[0], args[1:]
    if method == "driveUntilBarrier":
        raise SystemExit(
            "driveUntilBarrier is intentionally blocked in the CLI because one browser command can hide "
            "interrupts. Use twin.py drive-barrier for bounded one-step orchestration."
        )
    try:
        command_args = json.loads(rest[0]) if rest else []
    except json.JSONDecodeError as error:
        raise SystemExit(f"json-args must be valid JSON: {error}") from error
    if len(rest) > 1 or not isinstance(command_args, list):
        raise SystemExit("json-args must be one array, e.g. '[10]' or '[\"A\"]'")
    return tab, method, command_args


def _enqueue_command(tab: str, method: str, cmd_args: list) -> dict:
    resp = _post(f"/tab/{tab}/command", {"method": method, "args": cmd_args})
    cmd_id = resp.get("cmdId")
    if not cmd_id:
        raise SystemExit(f"enqueue failed: {resp}")
    return resp


def _command_status(tab: str, cmd_id: str) -> dict:
    return _get(
        f"/tab/{urllib.parse.quote(tab, safe='')}/command/"
        f"{urllib.parse.quote(cmd_id, safe='')}"
    )


def _wait_command(tab: str, method: str, cmd_id: str, wait: float) -> dict:
    last = {"cmdId": cmd_id, "status": "pending", "phase": "queued"}
    if wait <= 0:
        return _command_status(tab, cmd_id)
    deadline = time.monotonic() + wait
    while time.monotonic() < deadline:
        time.sleep(min(0.05, max(0.0, deadline - time.monotonic())))
        last = _command_status(tab, cmd_id)
        if last.get("status") in COMMAND_TERMINAL_STATUSES:
            return last
    raise CommandWaitTimeout(tab, method, cmd_id, last)


def _run_command(tab: str, method: str, cmd_args: list, wait: float = 10.0) -> dict:
    resp = _enqueue_command(tab, method, cmd_args)
    cmd_id = str(resp["cmdId"])
    return _wait_command(tab, method, cmd_id, wait)


def _bounded_shape(value, depth: int = 0):
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return value if len(value) <= 240 else value[:237] + "..."
    if depth >= 2:
        if isinstance(value, dict):
            return {"type": "object", "keys": list(value)[:12], "keyCount": len(value)}
        if isinstance(value, list):
            return {"type": "array", "length": len(value)}
        return str(type(value).__name__)
    if isinstance(value, dict):
        keys = list(value)
        return {
            str(key): _bounded_shape(value[key], depth + 1)
            for key in keys[:12]
        } | ({"_omittedKeys": len(keys) - 12} if len(keys) > 12 else {})
    if isinstance(value, list):
        return {
            "type": "array",
            "length": len(value),
            "sample": [_bounded_shape(item, depth + 1) for item in value[:3]],
        }
    return str(value)


def _project_result(result, *, full: bool = False):
    if full:
        return result
    try:
        encoded = json.dumps(result, ensure_ascii=False).encode("utf-8")
    except (TypeError, ValueError):
        encoded = b""
    if len(encoded) <= MAX_INLINE_RESULT_BYTES:
        return result
    return {
        "truncated": True,
        "bytes": len(encoded),
        "preview": _bounded_shape(result),
        "hint": "use `twin.py job <cmd-id> --full` only when the full result is required",
    }


def _active_hold(compact: dict) -> bool:
    hold = compact.get("hold") or {}
    drive = compact.get("drive") or {}
    return bool(hold.get("snapActive") or hold.get("nodeHold") or drive.get("active"))


def _recovery_projection(
    tab: str,
    cmd_id: str,
    record: dict,
    *,
    method: str | None = None,
    full_result: bool = False,
) -> dict:
    compact = _compact(tab)
    status = str(record.get("status") or "unknown")
    phase = str(record.get("phase") or "unknown")
    held = _active_hold(compact)
    gradient = (compact.get("idle") or {}).get("lastGradient")
    force_balanced = (
        isinstance(gradient, (int, float))
        and math.isfinite(float(gradient))
        and abs(float(gradient)) < 1.0e-3
    )
    relaxed = bool(
        status in COMMAND_TERMINAL_STATUSES
        and not compact.get("pending")
        and not held
        and force_balanced
    )
    if status == "pending":
        outcome = "running" if phase == "dispatched" else "queued"
        retry_safe = False
        release_recommended = False
        next_action = "wait and check this command ID again; do not retry or release it yet"
    elif status == "done":
        outcome = "completed"
        retry_safe = False
        release_recommended = held
        next_action = (
            "the command completed but a hold remains; inspect it, then release before another actuation"
            if held else
            "use the result/state; do not repeat the command"
        )
    elif status == "error" and phase == "queued":
        outcome = "failed-before-dispatch"
        retry_safe = True
        release_recommended = False
        next_action = "the browser did not take the command; retry is safe after checking tab liveness"
    elif status == "error":
        outcome = "uncertain-after-dispatch"
        retry_safe = False
        release_recommended = held
        next_action = (
            "the command was dispatched; do not retry automatically. Release the remaining hold first"
            if held else
            "the command was dispatched; inspect live state before deciding whether to retry"
        )
    else:
        outcome = "unknown"
        retry_safe = False
        release_recommended = held
        next_action = "command history is incomplete; inspect live state and do not retry automatically"

    result = {
        "schema": "origami-twin-command-recovery-v1",
        "tab": tab,
        "cmdId": cmd_id,
        "method": method,
        "command": {
            key: record.get(key)
            for key in ("status", "phase", "error", "createdTs", "dispatchedTs", "updatedTs", "expiresTs")
            if record.get(key) is not None
        },
        "state": {
            "model": compact.get("model"),
            "stale": compact.get("stale"),
            "pending": compact.get("pending"),
            "converged": compact.get("converged"),
            "gradient": gradient,
            "forceBalanced": force_balanced,
            "relaxed": relaxed,
            "held": held,
            "hold": compact.get("hold"),
            "drive": compact.get("drive"),
            "energy": compact.get("energy"),
            "basin": compact.get("basin"),
        },
        "assessment": {
            "outcome": outcome,
            "retrySafe": retry_safe,
            "releaseRecommended": release_recommended,
            "next": next_action,
        },
    }
    if status == "done":
        result["result"] = _project_result(record.get("result"), full=full_result)
    return result


def _print_json(value) -> None:
    print(json.dumps(value, indent=2, ensure_ascii=False))


def cmd_submit(args):
    tab, method, command_args = _parse_command_call(
        args,
        "usage: twin.py submit [tab] <method> [json-args-array]",
    )
    resp = _enqueue_command(tab, method, command_args)
    cmd_id = str(resp["cmdId"])
    _print_json({
        "schema": "origami-twin-command-receipt-v1",
        "accepted": True,
        "tab": tab,
        "cmdId": cmd_id,
        "method": method,
        "status": resp.get("status", "pending"),
        "phase": "queued",
        "queueLength": resp.get("queueLength"),
        "expiresTs": resp.get("expiresTs"),
        "next": f"python3 scripts/twin.py job {tab} {cmd_id}",
    })


def _parse_job_args(args: list[str], usage: str) -> tuple[str, str, float, bool]:
    full = "--full" in args
    positional = [arg for arg in args if arg != "--full"]
    tab_arg = positional.pop(0) if positional and positional[0].startswith("tab-") else None
    if not positional or len(positional) > 2:
        raise SystemExit(usage)
    cmd_id = positional[0]
    try:
        wait = float(positional[1]) if len(positional) == 2 else 0.0
    except ValueError as error:
        raise SystemExit("job wait must be a number of seconds") from error
    if not math.isfinite(wait) or wait < 0 or wait > MAX_JOB_WAIT_SECONDS:
        raise SystemExit(f"job wait must be between 0 and {MAX_JOB_WAIT_SECONDS:g} seconds")
    return _resolve_tab(tab_arg), cmd_id, wait, full


def cmd_job(args):
    tab, cmd_id, wait, full = _parse_job_args(
        args,
        "usage: twin.py job [tab] <cmd-id> [wait-seconds<=30] [--full]",
    )
    try:
        record = _wait_command(tab, "detached", cmd_id, wait)
    except CommandWaitTimeout as timeout:
        record = timeout.last
    _print_json(_recovery_projection(tab, cmd_id, record, full_result=full))


def cmd_recover(args):
    tab, cmd_id, wait, full = _parse_job_args(
        args,
        "usage: twin.py recover [tab] <cmd-id> [--full]",
    )
    if wait:
        raise SystemExit("recover is an immediate check; use job <cmd-id> <wait-seconds> to wait")
    record = _command_status(tab, cmd_id)
    _print_json(_recovery_projection(tab, cmd_id, record, full_result=full))


def cmd_cmd(args):
    tab, method, cmd_args = _parse_command_call(
        args,
        "usage: twin.py cmd [tab] <method> [json-args-array]",
    )
    try:
        rec = _run_command(tab, method, cmd_args)
    except CommandWaitTimeout as timeout:
        # A CLI deadline is not a browser failure. Preserve the command ID and
        # live hold state so a voice loop cannot accidentally double-submit.
        _print_json(_recovery_projection(
            tab,
            timeout.cmd_id,
            timeout.last,
            method=method,
        ))
        return
    print(f"# {tab} {method}({json.dumps(cmd_args)}) -> {rec.get('status')}")
    if rec.get("status") == "done":
        print(json.dumps(rec.get("result"), indent=2, ensure_ascii=False))
    else:
        print("ERROR:", rec.get("error"))


def cmd_drive_barrier(args):
    if args and args[0].startswith("tab-"):
        tab, rest = args[0], args[1:]
    else:
        tab, rest = _resolve_tab(None), args
    if len(rest) != 2:
        raise SystemExit("usage: twin.py drive-barrier [tab] '<direction-json>' '<options-json>'")
    try:
        direction = json.loads(rest[0])
        options = json.loads(rest[1])
    except json.JSONDecodeError as error:
        raise SystemExit(f"direction/options must be JSON: {error}") from error
    if not isinstance(direction, list) or len(direction) != 3 or not isinstance(options, dict):
        raise SystemExit("direction must be a 3-number JSON array and options must be a JSON object")
    health = _get("/health")
    features = set(health.get("features") or [])
    missing = sorted(BOUNDED_BARRIER_FEATURES - features)
    if health.get("build") != EXPECTED_TWIN_BUILD or missing:
        raise SystemExit(
            f"stale/incompatible twin server build={health.get('build')!r} "
            f"expected={EXPECTED_TWIN_BUILD!r} missingFeatures={missing}; restart twin before actuation"
        )
    try:
        raw_direction = [float(value) for value in direction]
        norm = math.sqrt(sum(value * value for value in raw_direction))
        signed_step = float(options["step"])
        max_distance = float(options["maxDistance"])
    except (KeyError, TypeError, ValueError) as error:
        raise SystemExit("options require finite numeric step and maxDistance") from error
    if not all(math.isfinite(value) for value in raw_direction) or not math.isfinite(norm) or norm <= 1.0e-12:
        raise SystemExit("direction must be finite and non-zero")
    if not math.isfinite(signed_step) or abs(signed_step) <= 1.0e-12:
        raise SystemExit("options.step must be finite and non-zero")
    if not math.isfinite(max_distance) or max_distance <= 0:
        raise SystemExit("options.maxDistance must be finite and positive")
    used_direction = [value / norm for value in raw_direction]
    step_count = math.ceil(max_distance / abs(signed_step))
    if step_count > 128:
        raise SystemExit(f"barrier search would require {step_count} commands; increase step or reduce maxDistance")
    step_timeout_ms = max(2_000, min(20_000, int(options.get("stepTimeoutMs", 12_000))))
    solver_timeout_ms = max(1_000, min(step_timeout_ms, int(options.get("timeoutMs", step_timeout_ms))))
    min_rise = max(1, int(options.get("minRiseSamples", 2)))
    min_fall = max(1, int(options.get("minFallSamples", 2)))
    abs_tolerance = max(0.0, float(options.get("energyAbsTolerance", 1.0e-9)))
    rel_tolerance = max(0.0, float(options.get("energyRelTolerance", 1.0e-6)))
    iterations = max(1, int(options.get("iterations", 120)))

    def checked(method: str, command_args: list, wait: float) -> dict:
        record = _run_command(tab, method, command_args, wait=wait)
        if record.get("status") != "done":
            raise RuntimeError(
                f"{method} failed error={record.get('error')} phase={record.get('phase')} "
                f"elapsedMs={record.get('updatedTs', 0) - record.get('createdTs', 0)}"
            )
        return record.get("result")

    if options.get("stiffness") is not None:
        if not isinstance(options["stiffness"], dict):
            raise SystemExit("options.stiffness must be an object")
        checked("setStiffness", [options["stiffness"]], step_timeout_ms / 1000.0)
    initial = _compact(tab)
    initial_energy = float(initial.get("energy"))
    if not math.isfinite(initial_energy):
        raise SystemExit("compact state has no finite initial energy")
    if (initial.get("drive") or {}).get("active"):
        raise SystemExit("an active selection drive already exists; release it before drive-barrier")
    nodes = options.get("nodes")
    samples = [{
        "distance": 0.0,
        "energy": initial_energy,
        "branchId": initial.get("branchId"),
        "basin": initial.get("basin"),
        "elapsedMs": 0.0,
    }]
    peak = {"distance": 0.0, "energy": initial_energy, "sample": 0}
    rise_samples = 0
    fall_samples = 0
    travelled = 0.0
    crossed = False
    started = time.monotonic()

    def release_hold(*, force: bool = False) -> dict | None:
        if not force and options.get("release", True) is False:
            return None
        return checked(
            "release",
            [{"iterations": options.get("releaseIterations"), "timeoutMs": solver_timeout_ms}],
            step_timeout_ms / 1000.0,
        )

    try:
        for index in range(step_count):
            magnitude = min(abs(signed_step), max_distance - travelled)
            step_value = math.copysign(magnitude, signed_step)
            step_options = {
                "step": step_value,
                "iterations": iterations,
                "continue": index > 0,
                "timeoutMs": solver_timeout_ms,
            }
            if nodes is not None:
                step_options["nodes"] = nodes
            step_started = time.monotonic()
            result = checked(
                "driveBarrierStep",
                [used_direction, step_options],
                step_timeout_ms / 1000.0,
            )
            nodes = result.get("nodes")
            after = result.get("after") or {}
            energy = float(after.get("energy"))
            if not math.isfinite(energy):
                raise RuntimeError("driveBarrierStep returned non-finite energy")
            travelled += magnitude
            sample = {
                "distance": math.copysign(travelled, signed_step),
                "energy": energy,
                "branchId": after.get("branchId"),
                "basin": after.get("basin"),
                "elapsedMs": (time.monotonic() - step_started) * 1000.0,
            }
            samples.append(sample)
            tolerance = max(abs_tolerance, rel_tolerance * max(1.0, abs(peak["energy"]), abs(energy)))
            if energy > peak["energy"] + tolerance:
                peak = {"distance": sample["distance"], "energy": energy, "sample": len(samples) - 1}
                rise_samples += 1
                fall_samples = 0
            elif rise_samples >= min_rise and energy < peak["energy"] - tolerance:
                fall_samples += 1
                if fall_samples >= min_fall:
                    crossed = True
                    break
            elif abs(energy - peak["energy"]) <= tolerance:
                fall_samples = 0
        if not crossed:
            if options.get("releaseOnFailure", True) is not False:
                release_hold(force=True)
            raise RuntimeError(f"no robust energy peak crossed within {max_distance}; peak={peak}")
        released = release_hold()
    except KeyboardInterrupt:
        try:
            release_hold(force=True)
        except Exception:
            pass
        raise
    except RuntimeError as error:
        raise SystemExit(f"bounded drive-barrier failed: {error}") from error
    final = _compact(tab)
    print(json.dumps({
        "crossed": True,
        "orchestration": "bounded-client-steps",
        "commandCount": len(samples) - 1,
        "nodes": nodes,
        "direction": used_direction,
        "signedStep": signed_step,
        "signedDistance": math.copysign(travelled, signed_step),
        "peak": peak,
        "riseSamples": rise_samples,
        "fallSamples": fall_samples,
        "released": released,
        "samples": samples,
        "totalElapsedMs": (time.monotonic() - started) * 1000.0,
        "final": final,
    }, indent=2, ensure_ascii=False))


def cmd_png(args):
    tab = _resolve_tab(args[0] if args and args[0].startswith("tab-") else None)
    rest = [a for a in args if not a.startswith("tab-")]
    which = rest[0] if rest else "canvas"
    endpoint = {"canvas": "canvas.png", "cp": "cp.png", "page": "page.png"}.get(which)
    if not endpoint:
        raise SystemExit("which must be canvas | cp | page")
    out = rest[1] if len(rest) > 1 else f"/tmp/twin_{tab}_{which}.png"
    data = _get(f"/tab/{tab}/{endpoint}", raw=True)
    with open(out, "wb") as f:
        f.write(data)
    print(out)


def cmd_marks(args):
    """Capture A and B via goToMark and report the A->B motion + dominant node.

    Automates today's reaction-coordinate diagnostic: which node moves most, and
    is that motion (near-)pure along one axis? A good node:<id>:z reaction
    coordinate wants the dominant node moving mostly in z. NOTE: this mutates the
    tab's displayed state (it drives goToMarkA then goToMarkB).
    """
    import math
    tab = _resolve_tab(args[0] if args else None)
    _run_command(tab, "goToMarkA", [])
    time.sleep(1.2)
    pa = _state(tab).get("positions")
    _run_command(tab, "goToMarkB", [])
    time.sleep(1.2)
    pb = _state(tab).get("positions")
    if not pa or not pb or len(pa) != len(pb):
        raise SystemExit("could not read both mark positions (are A and B both marked?)")
    n = len(pa) // 3
    maxd, arg = 0.0, -1
    sumsq = 0.0
    for i in range(n):
        d = math.dist(pa[3*i:3*i+3], pb[3*i:3*i+3])
        sumsq += d * d
        if d > maxd:
            maxd, arg = d, i
    dv = [pb[3*arg+k] - pa[3*arg+k] for k in range(3)]
    mag = math.sqrt(sum(x*x for x in dv)) or 1e-9
    print(f"# {tab} A->B motion")
    print(f"max-moving node: {arg}  displacement={maxd:.3f}  (dx,dy,dz)=({dv[0]:.2f},{dv[1]:.2f},{dv[2]:.2f})")
    print(f"  |dz|/|d|={abs(dv[2])/mag:.3f}  |dx|/|d|={abs(dv[0])/mag:.3f}  |dy|/|d|={abs(dv[1])/mag:.3f}")
    print(f"rms per-node displacement: {math.sqrt(sumsq/n):.3f}")
    axis = "z" if abs(dv[2]) == max(abs(x) for x in dv) else ("x" if abs(dv[0]) == max(abs(x) for x in dv) else "y")
    print(f"=> suggested reaction coordinate: node:{arg}:{axis}")


def _doctor_probe(name: str, base: str, expected_build: str, required_features: set[str]) -> bool:
    url = base + "/health"
    try:
        with urllib.request.urlopen(url, timeout=2.0) as response:
            raw = response.read()
        health = json.loads(raw)
    except (urllib.error.URLError, urllib.error.HTTPError, json.JSONDecodeError, UnicodeDecodeError) as error:
        port = int(base.rsplit(":", 1)[1])
        occupied = False
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                occupied = True
        except OSError:
            pass
        diagnosis = "port occupied by a stale/wrong service" if occupied else "not started"
        print(f"FAIL {name:10s} {url} — {diagnosis}: {error}")
        return False
    features = set(health.get("features") or [])
    missing = sorted(required_features - features)
    build = health.get("build")
    if health.get("status") != "ok" or build != expected_build or missing:
        detail = []
        if health.get("status") != "ok":
            detail.append(f"status={health.get('status')!r}")
        if build != expected_build:
            detail.append(f"stale build={build!r}, expected={expected_build!r}")
        if missing:
            detail.append(f"missing features={','.join(missing)}")
        print(f"FAIL {name:10s} {url} — {'; '.join(detail)}")
        return False
    print(f"OK   {name:10s} build={build} features={','.join(sorted(required_features))}")
    return True


def _twin_manager() -> tuple[str, str]:
    launchd_service = f"gui/{os.getuid()}/{TWIN_LAUNCHD_LABEL}"
    launchd = subprocess.run(
        ["launchctl", "print", launchd_service],
        text=True,
        capture_output=True,
        check=False,
    )
    if launchd.returncode == 0:
        return "launchd", f"launchctl kickstart -k {launchd_service}"
    tmux = subprocess.run(
        ["tmux", "list-windows", "-t", DEV_TMUX_SESSION, "-F", "#{window_name}"],
        text=True,
        capture_output=True,
        check=False,
    )
    if tmux.returncode == 0 and "twin" in {row.strip() for row in tmux.stdout.splitlines()}:
        return "tmux", "webdemo/dev_servers.sh --restart"
    return "direct", "webdemo/dev_servers.sh --restart"


def cmd_doctor(_args):
    checks = [
        ("playground", PLAYGROUND, "playground-static-v1", {"noStoreStatic"}),
        ("twin", TWIN, EXPECTED_TWIN_BUILD, {"commandQueue", "commandExecutionLease", "boundedBarrierStep", "summaryProjection", "compactProjection", "waitSettle", "freshCommandSummary", "staticEtags", "snapshotVisibility", "freshPixelSnapshots"}),
        ("analyze", ANALYZE, "analyze-chain-ci-v4", {"acceptedAnalyzeOptions", "persistentJobs"}),
    ]
    healthy = [_doctor_probe(*check) for check in checks]
    twin_manager, twin_remediation = _twin_manager()
    print(f"twin manager: {twin_manager}")
    try:
        twin_health = _get("/health")
        store_state = twin_health.get("documentStore", "unknown")
        uptime = twin_health.get("uptime")
        uptime_text = f"{float(uptime):.1f}s" if isinstance(uptime, (int, float)) else "unknown"
        print(f"twin store mode: {store_state} (manager={twin_manager}, uptime={uptime_text})")
    except (urllib.error.URLError, urllib.error.HTTPError, OSError, ValueError, TypeError) as error:
        print(f"twin store mode: unreachable (manager={twin_manager}, error={error})")
    root = Path(__file__).resolve().parents[1]
    git = subprocess.run(
        ["git", "status", "--short", "--", "webdemo", "scripts/twin.py", "md/OPERATIONS_playground_api.md"],
        cwd=root,
        text=True,
        capture_output=True,
        check=False,
    )
    if git.returncode != 0:
        print(f"WARN disk git state unavailable: {git.stderr.strip() or 'git status failed'}")
    else:
        rows = [line for line in git.stdout.splitlines() if line.strip()]
        print(f"disk git state: {'clean' if not rows else f'{len(rows)} changed path(s)'}")
        for row in rows[:12]:
            print(f"  {row}")
    if not all(healthy):
        if not healthy[1]:
            print(f"twin remediation ({twin_manager}): {twin_remediation}")
        if not healthy[0] or not healthy[2]:
            print("dev-server remediation: webdemo/dev_servers.sh --restart")
        raise SystemExit(1)


COMMANDS = {
    "tabs": cmd_tabs, "state": cmd_state, "compact": cmd_compact, "summary": cmd_summary, "wait": cmd_wait, "raw": cmd_raw,
    "cmd": cmd_cmd, "submit": cmd_submit, "job": cmd_job, "recover": cmd_recover,
    "drive-barrier": cmd_drive_barrier, "png": cmd_png, "marks": cmd_marks, "doctor": cmd_doctor,
}


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(__doc__)
        return 0
    sub = argv[0]
    fn = COMMANDS.get(sub)
    if not fn:
        print(f"unknown subcommand '{sub}'. one of: {', '.join(COMMANDS)}", file=sys.stderr)
        return 2
    try:
        fn(argv[1:])
    except urllib.error.URLError as e:
        raise SystemExit(f"twin server unreachable at {TWIN} ({e}). is twin-server running?")
    return 0


if __name__ == "__main__":
    sys.exit(main())
