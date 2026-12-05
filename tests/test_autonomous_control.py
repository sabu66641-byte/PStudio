import unittest

from scripts.pucm.merge_gate import check_files, check_pr, check_review_coverage
from scripts.pucm.validate_review import validate_review
from scripts.pucm.validate_conflict import allowed_conflict_path, has_conflict_markers


class PucmMergeGateTests(unittest.TestCase):
    def test_accepts_only_matching_paem_pr(self):
        pr = {
            "state": "open",
            "base": {"ref": "main"},
            "head": {
                "ref": "paem/123-1",
                "sha": "abc123",
                "repo": {"full_name": "owner/PStudio"},
            },
            "mergeable": True,
            "mergeable_state": "clean",
        }
        self.assertEqual(check_pr(pr, "owner/PStudio", "abc123"), [])

    def test_rejects_human_pr_and_sha_mismatch(self):
        pr = {
            "state": "open",
            "base": {"ref": "main"},
            "head": {
                "ref": "feature/human",
                "sha": "oldsha",
                "repo": {"full_name": "owner/PStudio"},
            },
            "mergeable": True,
            "mergeable_state": "clean",
        }
        errors = check_pr(pr, "owner/PStudio", "newsha")
        self.assertTrue(any("paem/" in item for item in errors))
        self.assertTrue(any("SHA" in item for item in errors))

    def test_rejects_protected_paths_and_oversized_diff(self):
        files = [
            {"filename": ".github/workflows/ci.yml", "additions": 1, "deletions": 0},
        ]
        self.assertTrue(check_files(files))
        large = [
            {"filename": "static/engine.js", "additions": 1001, "deletions": 0},
        ]
        self.assertTrue(check_files(large))

    def test_rejects_path_outside_allowlist(self):
        files = [
            {"filename": "README.md", "additions": 1, "deletions": 0},
        ]
        self.assertTrue(check_files(files))

    def test_rejects_sensitive_files_even_inside_allowed_roots(self):
        files = [
            {"filename": "docs/deploy-token.txt", "additions": 1, "deletions": 0},
            {"filename": "static/signing.key", "additions": 1, "deletions": 0},
        ]
        self.assertTrue(check_files(files))

    def test_conflict_remediation_is_limited_to_safe_paths(self):
        self.assertTrue(allowed_conflict_path("static/runtime.js"))
        self.assertTrue(allowed_conflict_path("app.py"))
        self.assertFalse(allowed_conflict_path(".github/workflows/ci.yml"))
        self.assertFalse(allowed_conflict_path("scripts/pucm/merge_gate.py"))
        self.assertFalse(allowed_conflict_path("static/private.key"))

    def test_conflict_marker_detection(self):
        self.assertTrue(has_conflict_markers("<<<<<<< HEAD\\nours\\n=======\\ntheirs\\n>>>>>>> main"))
        self.assertFalse(has_conflict_markers("const stable = true;"))

    def test_accepts_small_source_change(self):
        files = [
            {"filename": "static/runtime.js", "additions": 12, "deletions": 3},
            {"filename": "tests/runtime.test.js", "additions": 8, "deletions": 0},
        ]
        self.assertEqual(check_files(files), [])

    def test_review_must_cover_exact_changed_file_set(self):
        files = [
            {"filename": "static/runtime.js"},
            {"filename": "tests/runtime.test.js"},
        ]
        self.assertEqual(
            check_review_coverage(
                {"reviewed_files": ["static/runtime.js", "tests/runtime.test.js"]},
                files,
            ),
            [],
        )
        self.assertTrue(
            check_review_coverage({"reviewed_files": ["static/runtime.js"]}, files)
        )

    def test_review_requires_explicit_clean_approval(self):
        review = {
            "decision": "approve",
            "summary": "Reviewed the complete bounded diff.",
            "critical_findings": [],
            "required_changes": [],
            "reviewed_files": ["static/runtime.js", "tests/runtime.test.js"],
        }
        self.assertEqual(validate_review(review), (True, "approve"))
        review["critical_findings"] = ["Possible data loss"]
        self.assertFalse(validate_review(review)[0])

    def test_review_rejects_empty_or_malformed_file_list(self):
        review = {
            "decision": "approve",
            "summary": "Reviewed.",
            "critical_findings": [],
            "required_changes": [],
            "reviewed_files": [],
        }
        self.assertFalse(validate_review(review)[0])


if __name__ == "__main__":
    unittest.main()
