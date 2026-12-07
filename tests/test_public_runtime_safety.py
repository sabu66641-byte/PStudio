import unittest
from unittest.mock import patch

import app as pstudio_app


class PublicRuntimeSafetyTests(unittest.TestCase):
    def setUp(self):
        pstudio_app.app.config.update(TESTING=True)
        self.client = pstudio_app.app.test_client()

    def test_healthz_returns_only_a_minimal_liveness_status(self):
        response = self.client.get("/healthz")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json(), {"status": "ok"})
        self.assertEqual(response.headers.get("Cache-Control"), "no-store")

    def test_public_run_fails_closed_before_parsing_or_process_creation(self):
        with patch.object(pstudio_app, "tokenize") as tokenize:
            response = self.client.post("/run", json={"code": 'ps "hello"'})

        self.assertEqual(response.status_code, 503)
        body = response.get_json()
        self.assertFalse(body["success"])
        self.assertFalse(body["enabled"])
        self.assertIn("OSレベル", body["error"])
        tokenize.assert_not_called()

    def test_source_processing_routes_reject_requests_when_worker_budget_is_full(self):
        routes = (
            ("/compile", {"code": 'ps "hello"'}),
            ("/game/prepare", {"scripts": {"main.ps": 'ps "hello"'}}),
            ("/native/ecs/export", {"scripts": {"main.ps": 'ps "hello"'}}),
        )
        acquired = 0
        try:
            for _ in range(pstudio_app.MAX_CONCURRENT_SOURCE_REQUESTS):
                self.assertTrue(
                    pstudio_app.source_request_semaphore.acquire(blocking=False)
                )
                acquired += 1

            for path, payload in routes:
                with self.subTest(path=path):
                    response = self.client.post(path, json=payload)
                    self.assertEqual(response.status_code, 503)
                    self.assertEqual(response.headers.get("Retry-After"), "1")
        finally:
            for _ in range(acquired):
                pstudio_app.source_request_semaphore.release()

    def test_discord_routes_are_not_registered(self):
        registered_paths = {rule.rule for rule in pstudio_app.app.url_map.iter_rules()}
        for path in (
            "/discord/status",
            "/discord/start",
            "/discord/stop",
            "/discord/send",
        ):
            with self.subTest(path=path):
                self.assertNotIn(path, registered_paths)

    def test_legacy_discord_builtins_are_rejected_by_ps_validation(self):
        response = self.client.post(
            "/compile",
            json={"code": 'discord_start("token")'},
        )
        self.assertEqual(response.status_code, 400)
        self.assertFalse(response.get_json()["success"])


if __name__ == "__main__":
    unittest.main()
