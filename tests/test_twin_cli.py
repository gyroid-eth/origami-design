from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("twin_cli_under_test", ROOT / "scripts" / "twin.py")
assert SPEC and SPEC.loader
TWIN = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(TWIN)


def compact_state(*, held: bool = False, stale: bool = False) -> dict:
    return {
        "model": "demo",
        "stale": stale,
        "pending": False,
        "converged": True,
        "energy": 12.5,
        "basin": "deployed",
        "idle": {"lastGradient": 1.0e-6},
        "hold": {"snapActive": held, "nodeHold": False, "released": not held},
        "drive": {"active": held, "phase": "held" if held else "idle"},
    }


def test_submit_returns_command_id_without_polling(monkeypatch, capsys):
    monkeypatch.setattr(TWIN, "_resolve_tab", lambda _arg: "tab-demo")
    monkeypatch.setattr(
        TWIN,
        "_post",
        lambda path, body: {
            "cmdId": "cmd-1",
            "status": "pending",
            "queueLength": 1,
            "expiresTs": 123,
        },
    )
    monkeypatch.setattr(
        TWIN,
        "_get",
        lambda *_args, **_kwargs: pytest.fail("submit must not poll command state"),
    )

    TWIN.cmd_submit(["foldTo", "[0.43]"])

    receipt = json.loads(capsys.readouterr().out)
    assert receipt["accepted"] is True
    assert receipt["tab"] == "tab-demo"
    assert receipt["cmdId"] == "cmd-1"
    assert receipt["method"] == "foldTo"
    assert "job tab-demo cmd-1" in receipt["next"]


def test_running_recovery_forbids_retry_and_release(monkeypatch):
    monkeypatch.setattr(TWIN, "_compact", lambda _tab: compact_state(held=True))
    projection = TWIN._recovery_projection(
        "tab-demo",
        "cmd-2",
        {"cmdId": "cmd-2", "status": "pending", "phase": "dispatched"},
        method="analyzeAB",
    )

    assert projection["assessment"] == {
        "outcome": "running",
        "retrySafe": False,
        "releaseRecommended": False,
        "next": "wait and check this command ID again; do not retry or release it yet",
    }
    assert projection["state"]["held"] is True


def test_dispatched_error_with_residual_hold_is_uncertain(monkeypatch):
    monkeypatch.setattr(TWIN, "_compact", lambda _tab: compact_state(held=True))
    projection = TWIN._recovery_projection(
        "tab-demo",
        "cmd-3",
        {
            "cmdId": "cmd-3",
            "status": "error",
            "phase": "dispatched",
            "error": "command_expired",
        },
    )

    assert projection["assessment"]["outcome"] == "uncertain-after-dispatch"
    assert projection["assessment"]["retrySafe"] is False
    assert projection["assessment"]["releaseRecommended"] is True


def test_queued_expiry_is_the_only_retry_safe_error(monkeypatch):
    monkeypatch.setattr(TWIN, "_compact", lambda _tab: compact_state())
    projection = TWIN._recovery_projection(
        "tab-demo",
        "cmd-4",
        {
            "cmdId": "cmd-4",
            "status": "error",
            "phase": "queued",
            "error": "command_expired",
        },
    )
    assert projection["assessment"]["outcome"] == "failed-before-dispatch"
    assert projection["assessment"]["retrySafe"] is True


def test_cmd_timeout_prints_recoverable_receipt_instead_of_failure(monkeypatch, capsys):
    monkeypatch.setattr(TWIN, "_resolve_tab", lambda _arg: "tab-demo")
    monkeypatch.setattr(TWIN, "_compact", lambda _tab: compact_state())

    def timeout(*_args, **_kwargs):
        raise TWIN.CommandWaitTimeout(
            "tab-demo",
            "foldTo",
            "cmd-timeout",
            {"cmdId": "cmd-timeout", "status": "pending", "phase": "dispatched"},
        )

    monkeypatch.setattr(TWIN, "_run_command", timeout)
    TWIN.cmd_cmd(["foldTo", "[0.7]"])

    projection = json.loads(capsys.readouterr().out)
    assert projection["cmdId"] == "cmd-timeout"
    assert projection["assessment"]["outcome"] == "running"
    assert projection["assessment"]["retrySafe"] is False


def test_large_job_result_is_bounded_by_default():
    result = {"rows": [{"value": index, "payload": "x" * 500} for index in range(30)]}
    projected = TWIN._project_result(result)
    assert projected["truncated"] is True
    assert projected["bytes"] > TWIN.MAX_INLINE_RESULT_BYTES
    assert projected["preview"]["rows"]["length"] == 30
    assert TWIN._project_result(result, full=True) is result


def test_recover_main_path_returns_cleanly(monkeypatch, capsys):
    monkeypatch.setattr(
        TWIN,
        "_command_status",
        lambda _tab, _cmd_id: {
            "cmdId": "cmd-done",
            "status": "done",
            "phase": "dispatched",
            "result": {"ok": True},
        },
    )
    monkeypatch.setattr(TWIN, "_compact", lambda _tab: compact_state())

    assert TWIN.main(["recover", "tab-demo", "cmd-done"]) == 0
    projection = json.loads(capsys.readouterr().out)
    assert projection["assessment"]["outcome"] == "completed"
