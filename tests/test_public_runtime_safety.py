import unittest
from unittest.mock import patch

import app as pstudio_app


class PublicRuntimeSafetyTests(unittest.TestCase):
    def setUp(self):
        pstudio_app.app.config.update(TESTING=True)
        self.client = pstudio_app.app.test_client()

    def test_public_run_fails_closed_before_parsing_or_process_creation(self):
        with patch.object(pstudio_app, "tokenize") as tokenize:
            response = self.client.post("/run", json={"code": 'ps "hello"'})

        self.assertEqual(response.status_code, 503)
        body = response.get_json()
        self.assertFalse(body["success"])
        self.assertFalse(body["enabled"])
        self.assertIn("OSレベル", body["error"])
        tokenize.assert_not_called()

    def test_public_discord_status_is_disabled(self):
        response = self.client.get("/discord/status")
        self.assertEqual(response.status_code, 503)
        self.assertFalse(response.get_json()["enabled"])

    def test_public_discord_start_does_not_read_or_start_a_shared_bot(self):
        with patch.object(pstudio_app, "DiscordBot") as bot_factory:
            response = self.client.post(
                "/discord/start",
                json={"token": "must-not-be-consumed"},
            )

        self.assertEqual(response.status_code, 503)
        self.assertFalse(response.get_json()["enabled"])
        bot_factory.assert_not_called()

    def test_public_discord_stop_cannot_stop_another_users_bot(self):
        response = self.client.post("/discord/stop")
        self.assertEqual(response.status_code, 503)
        self.assertFalse(response.get_json()["enabled"])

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

    def test_public_discord_send_cannot_use_a_shared_bot(self):
        response = self.client.post(
            "/discord/send",
            json={"channel_id": "123", "content": "test"},
        )
        self.assertEqual(response.status_code, 503)
        self.assertFalse(response.get_json()["enabled"])


if __name__ == "__main__":
    unittest.main()
