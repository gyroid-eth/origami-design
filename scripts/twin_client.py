#!/usr/bin/env python3
"""Small stdlib-only client for the origami twin command channel."""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_BASE_URL = os.environ.get("TWIN_URL", "http://127.0.0.1:8740")


class TwinClientError(RuntimeError):
    pass


class TwinHttpError(TwinClientError):
    def __init__(self, status: int, message: str, body: Any = None) -> None:
        super().__init__(f"HTTP {status}: {message}")
        self.status = int(status)
        self.body = body


def _path_part(value: Any) -> str:
    return urllib.parse.quote(str(value), safe="")


def _json_bytes(value: Any) -> bytes:
    return json.dumps(value, separators=(",", ":")).encode("utf-8")


def _read_json(response: Any) -> Any:
    text = response.read().decode("utf-8")
    return json.loads(text) if text.strip() else None


def _state_from_snapshot(snapshot: Any) -> dict[str, Any]:
    if isinstance(snapshot, dict) and isinstance(snapshot.get("state"), dict):
        return snapshot["state"]
    if isinstance(snapshot, dict):
        return snapshot
    raise TwinClientError("tab snapshot is not a JSON object")


def _finite_number(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _select_fields(data: dict[str, Any], fields: str | None) -> dict[str, Any]:
    if not fields:
        return data
    out: dict[str, Any] = {}
    for raw in fields.split(","):
        key = raw.strip()
        if key:
            out[key] = data.get(key)
    return out


def _parse_json_args(raw: str | None) -> list[Any]:
    if raw is None:
        return []
    value = json.loads(raw)
    return value if isinstance(value, list) else [value]


def _node_z(state: dict[str, Any], node: int) -> float:
    positions = state.get("positions") or state.get("canonical_positions")
    if not isinstance(positions, list):
        raise TwinClientError("state does not include positions")
    if positions and isinstance(positions[0], list):
        try:
            return float(positions[node][2])
        except (IndexError, TypeError, ValueError) as exc:
            raise TwinClientError(f"cannot read z for node {node}") from exc
    offset = 3 * int(node) + 2
    try:
        return float(positions[offset])
    except (IndexError, TypeError, ValueError) as exc:
        raise TwinClientError(f"cannot read z for node {node}") from exc


def _linspace(start: float, stop: float, steps: int) -> list[float]:
    count = max(1, int(steps))
    if count == 1:
        return [float(stop)]
    return [float(start) + (float(stop) - float(start)) * i / (count - 1) for i in range(count)]


class TwinClient:
    def __init__(
        self,
        base_url: str = DEFAULT_BASE_URL,
        *,
        timeout: float = 10.0,
        retries: int = 3,
        retry_delay: float = 0.25,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = float(timeout)
        self.retries = max(0, int(retries))
        self.retry_delay = float(retry_delay)

    def request(self, method: str, path: str, body: Any = None) -> Any:
        data = None if body is None else _json_bytes(body)
        headers = {} if body is None else {"Content-Type": "application/json"}
        request = urllib.request.Request(f"{self.base_url}{path}", data=data, headers=headers, method=method)
        last_error: Exception | None = None
        for attempt in range(self.retries + 1):
            try:
                with urllib.request.urlopen(request, timeout=self.timeout) as response:
                    return _read_json(response)
            except urllib.error.HTTPError as exc:
                parsed = None
                text = exc.read().decode("utf-8", errors="replace")
                if text.strip():
                    try:
                        parsed = json.loads(text)
                    except json.JSONDecodeError:
                        parsed = text
                if 500 <= exc.code < 600 and attempt < self.retries:
                    last_error = exc
                    time.sleep(self.retry_delay * (attempt + 1))
                    continue
                raise TwinHttpError(exc.code, text or exc.reason, parsed) from exc
            except (urllib.error.URLError, TimeoutError) as exc:
                last_error = exc
                if attempt < self.retries:
                    time.sleep(self.retry_delay * (attempt + 1))
                    continue
                raise TwinClientError(str(exc)) from exc
        raise TwinClientError(str(last_error) if last_error is not None else "request failed")

    def list_tabs(self) -> Any:
        return self.request("GET", "/tabs")

    def snapshot(self, tab: str) -> dict[str, Any]:
        return self.request("GET", f"/tab/{_path_part(tab)}")

    def state(self, tab: str) -> dict[str, Any]:
        return _state_from_snapshot(self.snapshot(tab))

    def post_command(self, tab: str, method: str, args: list[Any] | None = None) -> dict[str, Any]:
        return self.request(
            "POST",
            f"/tab/{_path_part(tab)}/command",
            {"method": method, "args": [] if args is None else args},
        )

    def command_status(self, tab: str, cmd_id: str) -> dict[str, Any]:
        return self.request("GET", f"/tab/{_path_part(tab)}/command/{_path_part(cmd_id)}")

    def wait_command(
        self,
        tab: str,
        cmd_id: str,
        *,
        timeout: float = 60.0,
        poll: float = 0.25,
    ) -> Any:
        deadline = time.time() + float(timeout)
        last: Any = None
        while time.time() <= deadline:
            last = self.command_status(tab, cmd_id)
            status = last.get("status")
            if status == "done":
                return last.get("result")
            if status == "error":
                raise TwinClientError(f"command {cmd_id} failed: {last.get('error', 'command_error')}")
            time.sleep(float(poll))
        raise TwinClientError(f"timed out waiting for command {cmd_id}; last={json.dumps(last, ensure_ascii=True)}")

    def call(
        self,
        tab: str,
        method: str,
        args: list[Any] | None = None,
        *,
        timeout: float = 60.0,
        poll: float = 0.25,
    ) -> Any:
        queued = self.post_command(tab, method, args)
        cmd_id = queued.get("cmdId")
        if not cmd_id:
            raise TwinClientError(f"command response did not include cmdId: {queued!r}")
        return self.wait_command(tab, str(cmd_id), timeout=timeout, poll=poll)

    def wait_idle(
        self,
        tab: str,
        *,
        timeout: float = 60.0,
        poll: float = 0.25,
        require_converged: bool = False,
    ) -> dict[str, Any]:
        deadline = time.time() + float(timeout)
        last: dict[str, Any] | None = None
        while time.time() <= deadline:
            last = self.state(tab)
            pending = bool(last.get("pending"))
            converged = bool(last.get("converged"))
            if not pending and (converged or not require_converged):
                return last
            time.sleep(float(poll))
        raise TwinClientError(f"timed out waiting for idle state; last={json.dumps(last, ensure_ascii=True)[:2000]}")

    def ramp_node_z(
        self,
        tab: str,
        node: int,
        target_z: float,
        *,
        steps: int,
        start_z: float | None = None,
        drive_iterations: int = 80,
        release: bool = True,
        release_iterations: int = 400,
        command_timeout: float = 60.0,
        settle_timeout: float = 60.0,
        poll: float = 0.25,
        snap_drop: float = 1.0e-6,
    ) -> list[dict[str, Any]]:
        if start_z is None:
            start_z = _node_z(self.state(tab), int(node))
        rows: list[dict[str, Any]] = []
        previous_energy: float | None = None
        for index, z_value in enumerate(_linspace(float(start_z), float(target_z), int(steps))):
            queued = self.post_command(tab, "driveNodeZ", [int(node), float(z_value), int(drive_iterations)])
            cmd_id = str(queued["cmdId"])
            result = self.wait_command(tab, cmd_id, timeout=command_timeout, poll=poll)
            state = self.wait_idle(tab, timeout=settle_timeout, poll=poll)
            energy = _finite_number(state.get("energy"))
            snap = bool(
                energy is not None
                and previous_energy is not None
                and energy < previous_energy - abs(float(snap_drop))
            )
            rows.append(
                {
                    "step": index,
                    "kind": "drive",
                    "node": int(node),
                    "target_z": float(z_value),
                    "cmd_id": cmd_id,
                    "result": result,
                    "energy": energy,
                    "energy_drop": None if energy is None or previous_energy is None else previous_energy - energy,
                    "snap": snap,
                    "pending": bool(state.get("pending")),
                    "converged": bool(state.get("converged")),
                    "branchId": state.get("branchId"),
                }
            )
            if energy is not None:
                previous_energy = energy
        if release:
            queued = self.post_command(tab, "releaseNodeDrive", [int(release_iterations)])
            cmd_id = str(queued["cmdId"])
            result = self.wait_command(tab, cmd_id, timeout=command_timeout, poll=poll)
            state = self.wait_idle(tab, timeout=settle_timeout, poll=poll)
            rows.append(
                {
                    "step": len(rows),
                    "kind": "release",
                    "node": int(node),
                    "target_z": "",
                    "cmd_id": cmd_id,
                    "result": result,
                    "energy": _finite_number(state.get("energy")),
                    "energy_drop": "",
                    "snap": False,
                    "pending": bool(state.get("pending")),
                    "converged": bool(state.get("converged")),
                    "branchId": state.get("branchId"),
                }
            )
        return rows


def write_ramp_log(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fields = [
        "step",
        "kind",
        "node",
        "target_z",
        "cmd_id",
        "energy",
        "energy_drop",
        "snap",
        "pending",
        "converged",
        "branchId",
        "result",
    ]
    with path.open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for row in rows:
            out = dict(row)
            out["result"] = json.dumps(out.get("result"), separators=(",", ":"), ensure_ascii=True)
            writer.writerow({field: out.get(field, "") for field in fields})


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default=DEFAULT_BASE_URL, help="twin base URL")
    parser.add_argument("--timeout", type=float, default=10.0, help="HTTP request timeout seconds")
    parser.add_argument("--retries", type=int, default=3, help="transient request retries")
    parser.add_argument("--poll", type=float, default=0.25, help="command/status poll interval seconds")
    parser.add_argument("--command-timeout", type=float, default=60.0, help="command completion timeout seconds")
    parser.add_argument("--settle-timeout", type=float, default=60.0, help="pending=false timeout seconds")
    parser.add_argument("--tab", default=None, help="tab id for tab-scoped commands")
    parser.add_argument("--list-tabs", action="store_true", help="list live twin tabs and exit")
    sub = parser.add_subparsers(dest="command")

    state = sub.add_parser("state", help="print GET /tab/:id state")
    state.add_argument("--fields", default=None, help="comma-separated state fields to print")

    call = sub.add_parser("call", help="call one playgroundAPI method through the command channel")
    call.add_argument("method")
    call.add_argument("json_args", nargs="?", help="JSON array of args, or one JSON value to wrap as a single arg")

    ramp = sub.add_parser("ramp-node-z", help="ramp driveNodeZ over several target z values")
    ramp.add_argument("node", type=int)
    ramp.add_argument("--to", type=float, required=True, dest="target_z")
    ramp.add_argument("--from-z", type=float, default=None)
    ramp.add_argument("--steps", type=int, default=8)
    ramp.add_argument("--iterations", type=int, default=80)
    ramp.add_argument("--log", type=Path, required=True)
    ramp.add_argument("--snap-drop", type=float, default=1.0e-6)
    ramp.add_argument("--release", dest="release", action="store_true", default=True)
    ramp.add_argument("--no-release", dest="release", action="store_false")
    ramp.add_argument("--release-iterations", type=int, default=400)
    return parser


def require_tab(args: argparse.Namespace) -> str:
    if not args.tab:
        raise TwinClientError("--tab is required for this command")
    return str(args.tab)


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    client = TwinClient(args.base, timeout=args.timeout, retries=args.retries)
    try:
        if args.list_tabs:
            print(json.dumps(client.list_tabs(), indent=2, ensure_ascii=False))
            return 0
        if args.command == "state":
            state = _select_fields(client.state(require_tab(args)), args.fields)
            print(json.dumps(state, indent=2, ensure_ascii=False))
            return 0
        if args.command == "call":
            result = client.call(
                require_tab(args),
                args.method,
                _parse_json_args(args.json_args),
                timeout=args.command_timeout,
                poll=args.poll,
            )
            print(json.dumps(result, indent=2, ensure_ascii=False))
            return 0
        if args.command == "ramp-node-z":
            rows = client.ramp_node_z(
                require_tab(args),
                args.node,
                args.target_z,
                steps=args.steps,
                start_z=args.from_z,
                drive_iterations=args.iterations,
                release=args.release,
                release_iterations=args.release_iterations,
                command_timeout=args.command_timeout,
                settle_timeout=args.settle_timeout,
                poll=args.poll,
                snap_drop=args.snap_drop,
            )
            write_ramp_log(args.log, rows)
            print(json.dumps({"rows": rows, "log": str(args.log)}, indent=2, ensure_ascii=False))
            return 0
        build_parser().print_help()
        return 2
    except TwinClientError as exc:
        print(f"twin_client: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
