import unittest

from scripts.pucm.merge_gate import check_files, check_pr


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

    def test_accepts_small_source_change(self):
        files = [
            {"filename": "static/runtime.js", "additions": 12, "deletions": 3},
            {"filename": "tests/runtime.test.js", "additions": 8, "deletions": 0},
        ]
        self.assertEqual(check_files(files), [])


if __name__ == "__main__":
    unittest.main()
