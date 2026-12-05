#!/usr/bin/env python3
"""Validate a P.U.C.M. conflict resolution before staging and pushing."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path, PurePosixPath

ALLOWED_ROOTS = {
    "static", "tests", "docs", "examples", "templates",
    "pstudio", "native", "src",
}
ALLOWED_ROOT_FILES = {"app.py"}
BLOCKED_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".env")


def git_names(*args: str) -> set[str]:
    output = subprocess.check_output(["git", *args], text=True)
    return {line for line in output.splitlines() if line}


def allowed_conflict_path(name: str) -> bool:
    path = PurePosixPath(name)
    return (
        bool(path.parts)
        and (path.parts[0] in ALLOWED_ROOTS or name in ALLOWED_ROOT_FILES)
        and not path.name.lower().endswith(BLOCKED_SUFFIXES)
    )


def has_conflict_markers(content: str) -> bool:
    return any(marker in content for marker in ("<<<<<<<", "=======", ">>>>>>>"))


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: validate_conflict.py CONFLICT_PATHS_FILE", file=sys.stderr)
        return 2
    try:
        expected = {
            line.strip()
            for line in Path(sys.argv[1]).read_text(encoding="utf-8").splitlines()
            if line.strip()
        }
    except OSError as exc:
        print(f"cannot read conflict path list: {exc}", file=sys.stderr)
        return 2
    if not expected:
        print("no conflict paths were recorded", file=sys.stderr)
        return 1

    changed = git_names("diff", "--name-only")
    if not changed.issubset(expected):
        unexpected = sorted(changed - expected)
        print(f"reject: remediation modified non-conflict paths: {unexpected}", file=sys.stderr)
        return 1

    unresolved = git_names("diff", "--name-only", "--diff-filter=U")
    if not unresolved.issubset(expected):
        print("reject: unexpected unmerged paths remain", file=sys.stderr)
        return 1

    for name in expected:
        path = PurePosixPath(name)
        if not allowed_conflict_path(name):
            print(f"reject: sensitive conflict path: {name}", file=sys.stderr)
            return 1
        file_path = Path(name)
        if not file_path.is_file():
            print(f"reject: conflicted file is missing or not a regular file: {name}", file=sys.stderr)
            return 1
        try:
            content = file_path.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            print(f"reject: binary or unreadable conflict file: {name}", file=sys.stderr)
            return 1
        if has_conflict_markers(content):
            print(f"reject: conflict markers remain in {name}", file=sys.stderr)
            return 1

    subprocess.check_call(["git", "diff", "--check"])
    print(f"validated {len(expected)} conflict path(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
