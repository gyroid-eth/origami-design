#!/usr/bin/env python3
"""Sanitize audit gate for the public origami-design OSS repository.

Scans all tracked/public files under a repository root for private paths,
vault references, secrets, launchd plists, and excluded third-party data.
Exits 0 on clean pass, 1 on any violation.
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path

SKIP_DIRS = {
    ".git",
    "__pycache__",
    ".pytest_cache",
    "node_modules",
    ".venv",
    "venv",
    "runs",
    "test-results",
    "mockups",
}

FORBIDDEN_FILENAMES = (
    re.compile(r"\.plist$", re.IGNORECASE),
    re.compile(r"^local_models\.json$", re.IGNORECASE),
    re.compile(r"^dragonfly_wing", re.IGNORECASE),
    re.compile(r"\.source\.(?:dxf|svg|fold|png|jpe?g)$", re.IGNORECASE),
)

FORBIDDEN_CONTENT_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("personal_path", re.compile(r"/Users/[A-Za-z0-9._-]+")),
    ("vault_ref", re.compile(r"Obsidian_for_Xiaomi|Syncthing/")),
    ("tailscale_ip", re.compile(r"\b100\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.\d+\.\d+\b")),
    ("secret_token", re.compile(r"(?:BOT_TOKEN|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY)")),
    ("private_email", re.compile(r"shutoito@", re.IGNORECASE)),
    ("third_party_name", re.compile(r"まえちさき|ちさき|Chisaki-san", re.IGNORECASE)),
]

# Files that legitimately document or enforce the sanitize patterns themselves.
SELF_SKIP_PATHS = {
    "scripts/sanitize_audit.py",
    "scripts/oss_sync_manifest.json",
    "docs/LOCAL_MODELS.md",
}


@dataclass(frozen=True)
class Finding:
    rel: str
    line_no: int
    rule: str
    detail: str


def iter_candidate_files(root: Path) -> list[Path]:
    out: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        base = Path(dirpath)
        for name in sorted(filenames):
            if name == ".DS_Store":
                continue
            out.append(base / name)
    return out


def is_binary_bytes(sample: bytes) -> bool:
    return b"\0" in sample


def audit_repo(root: Path) -> list[Finding]:
    findings: list[Finding] = []
    root = root.resolve()
    for path in iter_candidate_files(root):
        rel = path.relative_to(root).as_posix()
        for pat in FORBIDDEN_FILENAMES:
            if pat.search(path.name):
                findings.append(Finding(rel=rel, line_no=0, rule="forbidden_filename", detail=path.name))
        if rel in SELF_SKIP_PATHS:
            continue
        try:
            raw = path.read_bytes()
        except OSError as exc:
            findings.append(Finding(rel=rel, line_no=0, rule="read_error", detail=str(exc)))
            continue
        if is_binary_bytes(raw[:8192]):
            continue
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            continue
        for line_no, line in enumerate(text.splitlines(), start=1):
            for rule, pat in FORBIDDEN_CONTENT_PATTERNS:
                match = pat.search(line)
                if match:
                    findings.append(
                        Finding(
                            rel=rel,
                            line_no=line_no,
                            rule=rule,
                            detail=f"{match.group(0)!r} :: {line.strip()[:140]}",
                        )
                    )
    return findings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Audit OSS repository for private paths, secrets, and excluded files.")
    parser.add_argument("root", nargs="?", default=".", help="Repository root to audit (default: current directory)")
    parser.add_argument("--limit", type=int, default=100, help="Max findings to print")
    args = parser.parse_args(argv)
    root = Path(args.root).resolve()
    if not root.is_dir():
        print(f"error: not a directory: {root}", file=sys.stderr)
        return 2
    findings = audit_repo(root)
    if not findings:
        print(f"sanitize_audit: PASS ({root})")
        return 0
    print(f"sanitize_audit: FAIL — {len(findings)} finding(s) in {root}")
    for item in findings[: args.limit]:
        loc = f"{item.rel}:{item.line_no}" if item.line_no else item.rel
        print(f"  [{item.rule}] {loc}: {item.detail}")
    if len(findings) > args.limit:
        print(f"  ... {len(findings) - args.limit} more")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
