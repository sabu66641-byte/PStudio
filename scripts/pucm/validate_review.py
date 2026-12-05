#!/usr/bin/env python3
"""Validate the independent P.U.C.M. review output."""

from __future__ import annotations

import json
import sys
from pathlib import Path


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: validate_review.py REVIEW.json", file=sys.stderr)
        return 2
    try:
        review = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"invalid review output: {exc}", file=sys.stderr)
        return 2

    required = {
        "decision", "summary", "critical_findings",
        "required_changes", "reviewed_files",
    }
    if not isinstance(review, dict) or set(review) != required:
        print("reject: review schema mismatch")
        return 1
    if review["decision"] != "approve":
        print("reject: independent review rejected the change")
        return 1
    if not isinstance(review["summary"], str) or not review["summary"].strip():
        print("reject: missing review summary")
        return 1
    if not isinstance(review["critical_findings"], list) or review["critical_findings"]:
        print("reject: critical findings exist")
        return 1
    if not isinstance(review["required_changes"], list) or review["required_changes"]:
        print("reject: required changes remain")
        return 1
    if not isinstance(review["reviewed_files"], list) or not review["reviewed_files"]:
        print("reject: no reviewed files recorded")
        return 1
    print("approve")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
