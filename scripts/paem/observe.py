#!/usr/bin/env python3
"""Collect a bounded, credential-free GitHub snapshot for P.A.E.M."""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

API = "https://api.github.com"


def api_get(path: str, token: str | None) -> Any:
    request = urllib.request.Request(
        API + path,
        headers={
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            **({"Authorization": f"Bearer {token}"} if token else {}),
        },
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read().decode("utf-8"))


def compact_pr(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "number": item.get("number"),
        "title": item.get("title", "")[:240],
        "state": item.get("state"),
        "draft": bool(item.get("draft")),
        "head": (item.get("head") or {}).get("ref"),
        "head_sha": (item.get("head") or {}).get("sha"),
        "base": (item.get("base") or {}).get("ref"),
        "updated_at": item.get("updated_at"),
        "labels": [x.get("name", "") for x in item.get("labels", [])][:20],
    }


def compact_issue(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "number": item.get("number"),
        "title": item.get("title", "")[:240],
        "state": item.get("state"),
        "updated_at": item.get("updated_at"),
        "labels": [x.get("name", "") for x in item.get("labels", [])][:20],
    }


def compact_run(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": item.get("id"),
        "name": item.get("name"),
        "event": item.get("event"),
        "status": item.get("status"),
        "conclusion": item.get("conclusion"),
        "head_branch": item.get("head_branch"),
        "head_sha": item.get("head_sha"),
        "created_at": item.get("created_at"),
        "html_url": item.get("html_url"),
    }


def main() -> int:
    repository = os.environ.get("GITHUB_REPOSITORY", "").strip()
    token = os.environ.get("PAEM_GITHUB_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if not repository or "/" not in repository:
        print("GITHUB_REPOSITORY is required", file=sys.stderr)
        return 2

    try:
        prs = api_get(f"/repos/{repository}/pulls?state=all&per_page=100", token)
        issues = api_get(f"/repos/{repository}/issues?state=open&per_page=100", token)
        runs = api_get(f"/repos/{repository}/actions/runs?per_page=30", token)
        main_ref = api_get(f"/repos/{repository}/git/ref/heads/main", token)
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ValueError) as exc:
        print(f"GitHub observation failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1

    issue_only = [x for x in issues if "pull_request" not in x]
    snapshot = {
        "schema_version": 1,
        "observed_at": datetime.now(timezone.utc).isoformat(),
        "repository": repository,
        "main_sha": (main_ref.get("object") or {}).get("sha"),
        "pull_requests": [compact_pr(x) for x in prs],
        "open_pull_requests": [compact_pr(x) for x in prs if x.get("state") == "open"],
        "open_issues": [compact_issue(x) for x in issue_only],
        "recent_workflow_runs": [compact_run(x) for x in (runs.get("workflow_runs") or [])],
        "policy": {
            "one_task_per_cycle": True,
            "max_changed_files": 12,
            "max_changed_lines": 1000,
            "agent_pr_prefix": "paem/",
            "default_merge_authority": "P.U.C.M. only",
        },
    }
    target = Path(".paem-runtime/observe.json")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    exclude = Path(".git/info/exclude")
    exclude.parent.mkdir(parents=True, exist_ok=True)
    with exclude.open("a", encoding="utf-8") as stream:
        stream.write("\n/.paem-runtime/\n/paem-result.md\n/codex-final.md\n")
    print(
        f"Observed main={snapshot['main_sha']}, "
        f"open_prs={len(prs)}, open_issues={len(issue_only)}, "
        f"workflow_runs={len(snapshot['recent_workflow_runs'])}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
