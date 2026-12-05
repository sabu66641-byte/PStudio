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

    def test_public_discord_send_cannot_use_a_shared_bot(self):
        response = self.client.post(
            "/discord/send",
            json={"channel_id": "123", "content": "test"},
        )
        self.assertEqual(response.status_code, 503)
        self.assertFalse(response.get_json()["enabled"])


if __name__ == "__main__":
    unittest.main()
