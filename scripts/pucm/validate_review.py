#!/usr/bin/env python3
"""Validate the independent P.U.C.M. review output."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any


def validate_review(review: Any) -> tuple[bool, str]:
    required = {
        "decision", "summary", "critical_findings",
        "required_changes", "reviewed_files",
    }
    if not isinstance(review, dict) or set(review) != required:
        return False, "review schema mismatch"
    if review["decision"] != "approve":
        return False, "independent review rejected the change"
    if not isinstance(review["summary"], str) or not review["summary"].strip():
        return False, "missing review summary"
    if not isinstance(review["critical_findings"], list) or review["critical_findings"]:
        return False, "critical findings exist"
    if not isinstance(review["required_changes"], list) or review["required_changes"]:
        return False, "required changes remain"
    if not isinstance(review["reviewed_files"], list) or not review["reviewed_files"]:
        return False, "no reviewed files recorded"
    if not all(isinstance(item, str) and item.strip() for item in review["reviewed_files"]):
        return False, "reviewed file list contains invalid entries"
    return True, "approve"


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: validate_review.py REVIEW.json", file=sys.stderr)
        return 2
    try:
        review = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"invalid review output: {exc}", file=sys.stderr)
        return 2
    accepted, reason = validate_review(review)
    print(reason)
    return 0 if accepted else 1


if __name__ == "__main__":
    raise SystemExit(main())
