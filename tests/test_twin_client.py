from __future__ import annotations

import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT))

from scripts.twin_client import TwinClient, write_ramp_log  # noqa: E402


class FakeTwinState:
    def __init__(self) -> None:
        self.commands: list[dict[str, Any]] = []
        self.status_counts: dict[str, int] = {}
        self.tab_reads = 0
        self.energy = 10.0


def serve_fake_twin(state: FakeTwinState):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_args):  # pragma: no cover - keeps pytest output clean
            return

        def send_json(self, status: int, payload: Any) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def read_json(self) -> Any:
            length = int(self.headers.get("Content-Length", "0"))
            return json.loads(self.rfile.read(length).decode("utf-8")) if length else None

        def do_GET(self):  # noqa: N802
            if self.path == "/tabs":
                self.send_json(200, [{"id": "demo", "stale": False}])
                return
            if self.path == "/tab/demo":
                state.tab_reads += 1
                self.send_json(
                    200,
                    {
                        "id": "demo",
                        "state": {
                            "energy": state.energy,
                            "positions": [0.0, 0.0, 1.0, 0.0, 0.0, 2.0],
                            "pending": state.tab_reads % 2 == 1,
                            "converged": state.tab_reads % 2 == 0,
                            "branchId": f"b{state.tab_reads}",
                        },
                    },
                )
                return
            if self.path.startswith("/tab/demo/command/"):
                cmd_id = self.path.rsplit("/", 1)[-1]
                count = state.status_counts.get(cmd_id, 0)
                state.status_counts[cmd_id] = count + 1
                if count == 0:
                    self.send_json(200, {"cmdId": cmd_id, "status": "pending"})
                    return
                command = next(cmd for cmd in state.commands if cmd["cmdId"] == cmd_id)
                result = {"accepted": True, "method": command["method"], "args": command["args"]}
                self.send_json(200, {"cmdId": cmd_id, "status": "done", "result": result})
                return
            self.send_json(404, {"error": "not_found", "path": self.path})

        def do_POST(self):  # noqa: N802
            if self.path == "/tab/demo/command":
                payload = self.read_json()
                cmd_id = f"cmd-{len(state.commands) + 1}"
                state.commands.append({"cmdId": cmd_id, **payload})
                if payload["method"] == "driveNodeZ":
                    state.energy -= 2.0
                self.send_json(200, {"cmdId": cmd_id, "queued": True, "status": "pending", "queueLength": 1})
                return
            self.send_json(404, {"error": "not_found", "path": self.path})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def test_call_posts_command_and_polls_result():
    state = FakeTwinState()
    server = serve_fake_twin(state)
    try:
        base = f"http://127.0.0.1:{server.server_address[1]}"
        client = TwinClient(base, timeout=2.0, retries=0)
        assert client.list_tabs()[0]["id"] == "demo"
        result = client.call("demo", "applyParams", [{"foldProgress": 0.5}], timeout=2.0, poll=0.01)
        assert result == {"accepted": True, "method": "applyParams", "args": [{"foldProgress": 0.5}]}
        assert state.commands[0]["method"] == "applyParams"
    finally:
        server.shutdown()
        server.server_close()


def test_ramp_node_z_logs_drive_and_release(tmp_path):
    state = FakeTwinState()
    server = serve_fake_twin(state)
    try:
        base = f"http://127.0.0.1:{server.server_address[1]}"
        client = TwinClient(base, timeout=2.0, retries=0)
        rows = client.ramp_node_z(
            "demo",
            0,
            4.0,
            steps=2,
            start_z=1.0,
            drive_iterations=12,
            release=True,
            release_iterations=34,
            command_timeout=2.0,
            settle_timeout=2.0,
            poll=0.01,
            snap_drop=1.0,
        )
        assert [command["method"] for command in state.commands] == ["driveNodeZ", "driveNodeZ", "releaseNodeDrive"]
        assert rows[0]["target_z"] == 1.0
        assert rows[1]["target_z"] == 4.0
        assert rows[1]["snap"] is True
        assert rows[-1]["kind"] == "release"

        out = tmp_path / "ramp.csv"
        write_ramp_log(out, rows)
        text = out.read_text()
        assert "target_z" in text
        assert "releaseNodeDrive" in text
    finally:
        server.shutdown()
        server.server_close()
