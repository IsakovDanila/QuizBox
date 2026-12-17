from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import unittest
import xml.etree.ElementTree as ET

from fastapi.testclient import TestClient
import qrcode

from backend import database
from backend.main import app


class OrganizerTests(unittest.TestCase):
    def setUp(self):
        original = database.DB_PATH
        self.addCleanup(database.configure_database, original)
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        database.configure_database(Path(temporary.name) / "organizer.sqlite3")
        self.client = self.enterContext(TestClient(app))
        self.quiz_id = self.client.post("/api/quizzes", json={"title": "Тест"}).json()["id"]
        self.session = self.client.post(f"/api/quizzes/{self.quiz_id}/sessions").json()

    def test_organizer_route_and_local_assets(self):
        redirect = self.client.get("/organizer", follow_redirects=False)
        self.assertEqual(redirect.headers["location"], "/organizer.html")
        html = self.client.get("/organizer.html")
        self.assertEqual(html.status_code, 200)
        self.assertIn("Опубликовать", html.text)
        self.assertIn('id="question-explanation"', html.text)
        for path in ("/css/organizer.css", "/js/organizer.js"):
            self.assertEqual(self.client.get(path).status_code, 200)
        self.assertNotIn("https://", html.text)

    def test_qr_contains_current_code_and_custom_port(self):
        path = f"/api/sessions/{self.session['id']}/qr"
        with patch("backend.organizer_api.qrcode.make", wraps=qrcode.make) as make:
            response = self.client.get(path, params={"base_url": "http://192.168.1.25:8080"})
            self.assertEqual(response.status_code, 200)
            self.assertIn("image/svg+xml", response.headers["content-type"])
            self.assertEqual(ET.fromstring(response.content).tag, "{http://www.w3.org/2000/svg}svg")
            self.assertEqual(make.call_args.args[0],
                             f"http://192.168.1.25:8080/participant.html?code={self.session['join_code']}")
        code = self.client.post(f"/api/sessions/{self.session['id']}/regenerate-code").json()["join_code"]
        with patch("backend.organizer_api.qrcode.make", wraps=qrcode.make) as make:
            self.client.get(path, params={"base_url": "http://localhost:8000"}).raise_for_status()
            self.assertTrue(make.call_args.args[0].endswith("?code=" + code))

    def test_qr_rejects_external_or_invalid_destinations(self):
        path = f"/api/sessions/{self.session['id']}/qr"
        for url in ("https://example.com", "javascript:alert(1)", "file:///tmp/x",
                    "http://192.168.1.1:99999", "http://user:pass@192.168.1.1",
                    "http://192.168.1.1/?code=other", "http://192.168.1.1/bad", "http://"):
            with self.subTest(url=url):
                self.assertEqual(self.client.get(path, params={"base_url": url}).status_code, 422)
        self.assertEqual(self.client.get("/api/sessions/999999/qr",
                                        params={"base_url": "http://localhost:8000"}).status_code, 404)


if __name__ == "__main__":
    unittest.main()
