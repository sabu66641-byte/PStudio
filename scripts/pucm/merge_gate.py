#!/usr/bin/env python3
"""Fail-closed merge gate for P.U.C.M.; only P.A.E.M. PRs may pass."""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path, PurePosixPath
from typing import Any

API = "https://api.github.com"
MAX_FILES = 12
MAX_CHANGED_LINES = 1000
BLOCKED_PREFIXES = (".github/", "scripts/", ".git/", ".paem-runtime/")
BLOCKED_FILES = {
    "requirements.txt", "pyproject.toml", "package.json", "package-lock.json",
    "Procfile", "Dockerfile", "render.yaml", "CMakeLists.txt", ".gitignore",
}
ALLOWED_ROOTS = {
    "static", "tests", "docs", "examples", "templates",
    "pstudio", "native", "src",
}
ALLOWED_ROOT_FILES = {"app.py"}
BLOCKED_SENSITIVE_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".env")
BLOCKED_SENSITIVE_NAMES = {".npmrc", ".pypirc", "id_rsa", "id_ed25519"}


def api_get(path: str, token: str) -> Any:
    request = urllib.request.Request(
        API + path,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read().decode("utf-8"))


def api_merge(path: str, token: str, expected_sha: str) -> Any:
    payload = json.dumps({
        "sha": expected_sha,
        "merge_method": "squash",
    }).encode("utf-8")
    request = urllib.request.Request(
        API + path,
        data=payload,
        method="PUT",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": "2022-11-28",
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read().decode("utf-8"))


def check_pr(pr: dict[str, Any], repository: str, expected_sha: str) -> list[str]:
    errors: list[str] = []
    head = pr.get("head") or {}
    base = pr.get("base") or {}
    if pr.get("state") != "open":
        errors.append("PR is not open")
    if base.get("ref") != "main":
        errors.append("base branch is not main")
    if not head.get("ref", "").startswith("paem/"):
        errors.append("head branch is not in the paem/ namespace")
    if (head.get("repo") or {}).get("full_name") != repository:
        errors.append("head repository is not the canonical repository")
    if head.get("sha") != expected_sha:
        errors.append("PR head SHA does not match the successful CI run")
    if pr.get("mergeable") is not True:
        errors.append("GitHub has not confirmed the PR is mergeable")
    if pr.get("mergeable_state") != "clean":
        errors.append("GitHub mergeable_state is not clean")
    return errors


def check_files(files: list[dict[str, Any]]) -> list[str]:
    errors: list[str] = []
    if not files or len(files) > MAX_FILES:
        errors.append(f"changed file count must be between 1 and {MAX_FILES}")
    changed_lines = 0
    for item in files:
        name = item.get("filename", "")
        path = PurePosixPath(name)
        if (name.startswith(BLOCKED_PREFIXES) or name in BLOCKED_FILES
                or path.name.lower() in BLOCKED_SENSITIVE_NAMES
                or path.name.lower().endswith(BLOCKED_SENSITIVE_SUFFIXES)
                or any(word in path.name.lower() for word in ("secret", "credential", "token"))):
            errors.append(f"protected path changed: {name}")
        elif path.parts[0] not in ALLOWED_ROOTS and name not in ALLOWED_ROOT_FILES:
            errors.append(f"path outside authorized roots: {name}")
        if any(part in {"node_modules", "dist", "build", "__pycache__"} for part in path.parts):
            errors.append(f"generated path changed: {name}")
        changed_lines += int(item.get("additions") or 0) + int(item.get("deletions") or 0)
    if changed_lines > MAX_CHANGED_LINES:
        errors.append(f"changed lines exceed {MAX_CHANGED_LINES}")
    return errors


def check_review_coverage(review: dict[str, Any], files: list[dict[str, Any]]) -> list[str]:
    expected = {item.get("filename", "") for item in files}
    actual = set(review.get("reviewed_files") or [])
    if actual != expected:
        return ["independent review did not cover the exact changed-file set"]
    return []


def main() -> int:
    repository = os.environ.get("GITHUB_REPOSITORY", "")
    token = os.environ.get("PAEM_GITHUB_TOKEN", "")
    pr_number = os.environ.get("PR_NUMBER", "")
    expected_sha = os.environ.get("CI_HEAD_SHA", "")
    run_id = os.environ.get("CI_RUN_ID", "")
    review_file = os.environ.get("REVIEW_FILE", "pucm-review.json")
    if not all((repository, token, pr_number, expected_sha, run_id, review_file)):
        print("merge gate missing required environment", file=sys.stderr)
        return 2

    try:
        run = api_get(f"/repos/{repository}/actions/runs/{run_id}", token)
        if (
            run.get("name") != "PStudio checks"
            or run.get("event") != "pull_request"
            or run.get("status") != "completed"
            or run.get("conclusion") != "success"
            or run.get("head_sha") != expected_sha
        ):
            print("reject: triggering CI run is not the successful PStudio checks run", file=sys.stderr)
            return 1

        pr = api_get(f"/repos/{repository}/pulls/{pr_number}", token)
        errors = check_pr(pr, repository, expected_sha)
        files = api_get(f"/repos/{repository}/pulls/{pr_number}/files?per_page=100", token)
        errors.extend(check_files(files))
        review = json.loads(Path(review_file).read_text(encoding="utf-8"))
        errors.extend(check_review_coverage(review, files))
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ValueError) as exc:
        print(f"merge gate API failure: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2

    if errors:
        for error in errors:
            print(f"reject: {error}", file=sys.stderr)
        return 1

    try:
        result = api_merge(
            f"/repos/{repository}/pulls/{pr_number}/merge",
            token,
            expected_sha,
        )
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ValueError) as exc:
        print(f"merge rejected or failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2
    if result.get("merged") is not True:
        print("merge endpoint did not confirm integration", file=sys.stderr)
        return 1
    print(f"merged PR #{pr_number} at verified head {expected_sha}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
