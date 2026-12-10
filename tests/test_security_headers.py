import unittest

import app as pstudio_app


class DefaultSecurityHeadersTests(unittest.TestCase):
    def setUp(self):
        pstudio_app.app.config.update(TESTING=True)
        self.client = pstudio_app.app.test_client()

    def assert_default_security_headers(self, response):
        self.assertEqual(response.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(
            response.headers.get("Referrer-Policy"),
            "strict-origin-when-cross-origin",
        )
        self.assertEqual(response.headers.get("X-Frame-Options"), "SAMEORIGIN")
        self.assertEqual(
            response.headers.get("Permissions-Policy"),
            "camera=(), microphone=(), geolocation=()",
        )

    def test_public_page_receives_default_security_headers(self):
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assert_default_security_headers(response)

    def test_health_and_security_disclosure_endpoints_receive_default_headers(self):
        for path in ("/healthz", "/.well-known/security.txt"):
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 200)
                self.assert_default_security_headers(response)

    def test_nonexistent_route_receives_default_security_headers(self):
        response = self.client.get("/__pstudio-test-not-found__")
        self.assertEqual(response.status_code, 404)
        self.assert_default_security_headers(response)


if __name__ == "__main__":
    unittest.main()
