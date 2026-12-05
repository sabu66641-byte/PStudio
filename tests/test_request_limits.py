import unittest

import app as pstudio_app


class RequestLimitRegressionTests(unittest.TestCase):
    def setUp(self):
        self.previous_rate_limit_test_mode = pstudio_app.app.config.get(
            "ENFORCE_SOURCE_RATE_LIMITS_IN_TESTS", False
        )
        pstudio_app.app.config.update(
            TESTING=True,
            ENFORCE_SOURCE_RATE_LIMITS_IN_TESTS=True,
        )
        pstudio_app.source_rate_limit_state.clear()
        self.client = pstudio_app.app.test_client()

    def tearDown(self):
        pstudio_app.app.config["ENFORCE_SOURCE_RATE_LIMITS_IN_TESTS"] = (
            self.previous_rate_limit_test_mode
        )
        pstudio_app.source_rate_limit_state.clear()

    def test_compile_rejects_source_above_512_kib(self):
        source = ("ps 1" + chr(10)) * (pstudio_app.MAX_PS_SOURCE_BYTES // 4 + 1)
        response = self.client.post("/compile", json={"code": source})
        self.assertEqual(response.status_code, 413)
        self.assertIn("512KB", response.get_json()["error"])

    def test_run_rejects_source_above_512_kib(self):
        source = ("ps 1" + chr(10)) * (pstudio_app.MAX_PS_SOURCE_BYTES // 4 + 1)
        response = self.client.post("/run", json={"code": source})
        self.assertEqual(response.status_code, 413)
        self.assertIn("512KB", response.get_json()["error"])

    def test_run_rejects_stdin_above_128_kib(self):
        response = self.client.post(
            "/run",
            json={
                "code": 'ps "ok"',
                "stdin": "x" * (pstudio_app.MAX_PS_STDIN_BYTES + 1),
            },
        )
        self.assertEqual(response.status_code, 413)
        self.assertIn("128KB", response.get_json()["error"])

    def test_request_body_above_two_mib_returns_json_413(self):
        response = self.client.post(
            "/compile",
            data=b'{"code":"' + (b"x" * (2 * 1024 * 1024)) + b'"}',
            content_type="application/json",
        )
        self.assertEqual(response.status_code, 413)
        self.assertEqual(response.get_json()["success"], False)

    def test_source_api_rate_limit_is_per_client_and_ignores_spoofed_x_forwarded_for(self):
        original_endpoint_limit = pstudio_app.MAX_SOURCE_REQUESTS_PER_MINUTE
        original_client_limit = pstudio_app.MAX_SOURCE_REQUESTS_PER_CLIENT_PER_MINUTE
        pstudio_app.MAX_SOURCE_REQUESTS_PER_MINUTE = 2
        pstudio_app.MAX_SOURCE_REQUESTS_PER_CLIENT_PER_MINUTE = 4
        try:
            headers = {
                "CF-Connecting-IP": "192.0.2.10",
                "X-Forwarded-For": "198.51.100.99",
            }
            for _ in range(2):
                response = self.client.post("/compile", json={"code": 'ps "ok"'}, headers=headers)
                self.assertEqual(response.status_code, 200)

            limited = self.client.post("/compile", json={"code": 'ps "ok"'}, headers=headers)
            self.assertEqual(limited.status_code, 429)
            self.assertGreaterEqual(int(limited.headers["Retry-After"]), 1)

            other_client = self.client.post(
                "/compile",
                json={"code": 'ps "ok"'},
                headers={"CF-Connecting-IP": "192.0.2.11"},
            )
            self.assertEqual(other_client.status_code, 200)
        finally:
            pstudio_app.MAX_SOURCE_REQUESTS_PER_MINUTE = original_endpoint_limit
            pstudio_app.MAX_SOURCE_REQUESTS_PER_CLIENT_PER_MINUTE = original_client_limit
            pstudio_app.source_rate_limit_state.clear()

    def test_source_api_aggregate_limit_covers_all_source_endpoints(self):
        original_endpoint_limit = pstudio_app.MAX_SOURCE_REQUESTS_PER_MINUTE
        original_client_limit = pstudio_app.MAX_SOURCE_REQUESTS_PER_CLIENT_PER_MINUTE
        pstudio_app.MAX_SOURCE_REQUESTS_PER_MINUTE = 10
        pstudio_app.MAX_SOURCE_REQUESTS_PER_CLIENT_PER_MINUTE = 2
        headers = {"CF-Connecting-IP": "192.0.2.20"}
        routes = (
            ("/compile", {"code": 'ps "ok"'}),
            ("/game/prepare", {"scripts": {"main.ps": 'ps "ok"'}}),
            ("/native/ecs/export", {"scripts": {"main.ps": 'ps "ok"'}}),
        )
        try:
            for path, payload in routes[:2]:
                response = self.client.post(path, json=payload, headers=headers)
                self.assertNotEqual(response.status_code, 429)
            path, payload = routes[2]
            limited = self.client.post(path, json=payload, headers=headers)
            self.assertEqual(limited.status_code, 429)
        finally:
            pstudio_app.MAX_SOURCE_REQUESTS_PER_MINUTE = original_endpoint_limit
            pstudio_app.MAX_SOURCE_REQUESTS_PER_CLIENT_PER_MINUTE = original_client_limit
            pstudio_app.source_rate_limit_state.clear()

    def test_run_returns_503_when_all_execution_slots_are_busy(self):
        acquired = 0
        try:
            for _ in range(pstudio_app.MAX_CONCURRENT_PS_RUNS):
                self.assertTrue(pstudio_app.ps_run_semaphore.acquire(blocking=False))
                acquired += 1
            response = self.client.post("/run", json={"code": 'ps "ok"'})
            self.assertEqual(response.status_code, 503)
            self.assertIn("実行枠", response.get_json()["error"])
        finally:
            for _ in range(acquired):
                pstudio_app.ps_run_semaphore.release()


if __name__ == "__main__":
    unittest.main()
