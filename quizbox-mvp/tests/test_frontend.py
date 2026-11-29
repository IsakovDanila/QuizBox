import unittest

from fastapi.testclient import TestClient

from backend.main import app


class FrontendServingTests(unittest.TestCase):
    def setUp(self):
        self.client = self.enterContext(TestClient(app))

    def test_root_redirects_to_participant_page(self):
        response = self.client.get("/", follow_redirects=False)
        self.assertEqual(response.status_code, 307)
        self.assertEqual(response.headers["location"], "/participant.html")

    def test_participant_page_is_served(self):
        response = self.client.get("/participant.html")
        self.assertEqual(response.status_code, 200)
        self.assertIn("text/html", response.headers["content-type"])
        self.assertIn("Присоединиться к викторине", response.text)

    def test_static_assets_are_served(self):
        for path in ("/css/participant.css", "/js/api.js", "/js/app.js"):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200, path)
            self.assertIn("text/css" if path.endswith(".css") else "javascript", response.headers["content-type"])


if __name__ == "__main__":
    unittest.main()