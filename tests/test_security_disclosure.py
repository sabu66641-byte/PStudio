import unittest

import app as pstudio_app


class SecurityDisclosureTests(unittest.TestCase):
    def setUp(self):
        pstudio_app.app.config.update(TESTING=True)
        self.client = pstudio_app.app.test_client()

    def test_security_txt_exposes_private_contact_and_validity_metadata(self):
        response = self.client.get("/.well-known/security.txt")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.mimetype, "text/plain")
        self.assertIn("Contact: mailto:PStudio.support.jp@gmail.com", response.get_data(as_text=True))
        self.assertIn("Preferred-Languages: ja, en", response.get_data(as_text=True))
        self.assertIn("Expires: 2027-12-09T00:00:00Z", response.get_data(as_text=True))
        self.assertEqual(response.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(response.headers.get("Cache-Control"), "public, max-age=3600")


if __name__ == "__main__":
    unittest.main()
