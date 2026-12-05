#!/usr/bin/env python3
"""Fail closed when a P.A.E.M. patch exceeds the authorized scope."""

from __future__ import annotations

import subprocess
import sys
from pathlib import PurePosixPath

MAX_FILES = 12
MAX_CHANGED_LINES = 1000
ALLOWED_ROOTS = {
    "static", "tests", "docs", "examples", "templates",
    "pstudio", "native", "src",
}
ALLOWED_ROOT_FILES = {"app.py"}
BLOCKED_PREFIXES = (
    ".github/", ".git/", ".paem-runtime/", "scripts/",
)
BLOCKED_SENSITIVE_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".env")
BLOCKED_SENSITIVE_NAMES = {".npmrc", ".pypirc", "id_rsa", "id_ed25519"}
BLOCKED_ROOT_FILES = {
    "requirements.txt", "pyproject.toml", "package.json", "package-lock.json",
    "Procfile", "Dockerfile", "render.yaml", "CMakeLists.txt",
    ".gitignore", ".dockerignore",
}


def run(*args: str) -> str:
    return subprocess.check_output(args, text=True).strip()


def main() -> int:
    try:
        names = run("git", "diff", "--name-only", "--diff-filter=ACMRD").splitlines()
        stats = run("git", "diff", "--numstat").splitlines()
    except subprocess.CalledProcessError as exc:
        print(f"git inspection failed: {exc}", file=sys.stderr)
        return 2

    if not names:
        print("No source diff to publish.")
        return 0
    if len(names) > MAX_FILES:
        print(f"Rejected: {len(names)} files exceeds {MAX_FILES}.", file=sys.stderr)
        return 1

    changed_lines = 0
    for line in stats:
        fields = line.split("\t")
        if len(fields) != 3 or fields[0] == "-" or fields[1] == "-":
            print("Rejected: binary or malformed diff.", file=sys.stderr)
            return 1
        changed_lines += int(fields[0]) + int(fields[1])
    if changed_lines > MAX_CHANGED_LINES:
        print(f"Rejected: {changed_lines} changed lines exceeds {MAX_CHANGED_LINES}.", file=sys.stderr)
        return 1

    for name in names:
        path = PurePosixPath(name)
        if (name.startswith(BLOCKED_PREFIXES) or name in BLOCKED_ROOT_FILES
                or path.name.lower() in BLOCKED_SENSITIVE_NAMES
                or path.name.lower().endswith(BLOCKED_SENSITIVE_SUFFIXES)
                or any(word in path.name.lower() for word in ("secret", "credential", "token"))):
            print(f"Rejected protected path: {name}", file=sys.stderr)
            return 1
        if path.parts[0] not in ALLOWED_ROOTS and name not in ALLOWED_ROOT_FILES:
            print(f"Rejected path outside authorized roots: {name}", file=sys.stderr)
            return 1
        if any(part in {"node_modules", "dist", "build", "__pycache__"} for part in path.parts):
            print(f"Rejected generated path: {name}", file=sys.stderr)
            return 1
    print(f"Accepted diff: {len(names)} files, {changed_lines} changed lines.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
