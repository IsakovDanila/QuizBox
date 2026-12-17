from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
import shutil
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from fastapi.testclient import TestClient

from backend import database
from backend.main import app
from backend.migrate import MIGRATIONS_DIRECTORY, migrate


class GameplayTests(unittest.TestCase):
    def setUp(self):
        original_path = database.DB_PATH
        self.addCleanup(database.configure_database, original_path)
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.database = Path(temporary.name) / "quiz.sqlite3"
        database.configure_database(self.database)
        self.client = self.enterContext(TestClient(app))
        quiz = self.client.post("/api/quizzes", json={"title": "Quiz"}).json()
        self.questions = []
        for points in (3, 5):
            response = self.client.post(
                f"/api/quizzes/{quiz['id']}/questions",
                json={
                    "prompt": f"Question worth {points} points",
                    "explanation": f"Explanation for {points} points.",
                    "points": points,
                    "options": [
                        {"label": "Correct", "is_correct": True},
                        {"label": "Wrong", "is_correct": False},
                    ],
                },
            )
            self.assertEqual(response.status_code, 201, response.text)
            self.questions.append(response.json())
        self.session = self.client.post(f"/api/quizzes/{quiz['id']}/sessions").json()
        self.base = f"/api/sessions/{self.session['id']}"
        self.participant = self.join()
        self.headers = {"X-Participant-Token": self.participant["participant_token"]}
        self.participant_base = self.url(self.participant)

    def join(self, name="Alex"):
        response = self.client.post(self.base + "/join", json={"display_name": name})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def url(self, participant):
        return self.base + f"/participants/{participant['participant_id']}"

    def start(self):
        response = self.client.post(self.base + "/start")
        self.assertEqual(response.status_code, 200, response.text)

    def answer(self, index, correct=True, **overrides):
        question = self.questions[index]
        payload = {
            "question_id": question["id"],
            "option_id": question["options"][0 if correct else 1]["id"],
            **overrides,
        }
        return self.client.post(
            self.participant_base + "/answers", json=payload, headers=self.headers
        )

    def test_sequence_scoring_and_resume_after_database_reinitialization(self):
        self.start()
        state = self.client.get(
            self.participant_base + "/question", headers=self.headers
        ).json()
        self.assertEqual(state["question"]["id"], self.questions[0]["id"])
        self.assertNotIn("is_correct", str(state["question"]))
        self.assertNotIn("explanation", state["question"])
        self.assertEqual(self.answer(1).status_code, 409)
        quiz_detail = self.client.get(f"/api/quizzes/{self.session['quiz_id']}").json()
        self.assertEqual(quiz_detail["questions"][0]["explanation"], "Explanation for 3 points.")
        first = self.answer(0).json()
        self.assertEqual((first["score"], first["awarded_points"]), (3, 3))
        self.assertEqual(first["explanation"], "Explanation for 3 points.")
        database.configure_database(self.database)
        with TestClient(app) as reconnected:
            resumed = reconnected.get(
                self.participant_base + "/question", headers=self.headers
            ).json()
            self.assertEqual(resumed["question"]["id"], self.questions[1]["id"])
            self.assertEqual(resumed["score"], 3)
        last = self.answer(1, correct=False).json()
        self.assertEqual((last["score"], last["answered_count"], last["completed"]), (3, 2, True))
        self.assertFalse(last["is_correct"])
        self.assertIsNone(last["explanation"])
        result = self.client.get(
            self.participant_base + "/result", headers=self.headers
        ).json()
        self.assertEqual((result["correct_count"], result["max_score"]), (1, 8))
        self.assertEqual(len(result["answers"]), 2)
        self.assertIsNone(self.client.get(
            self.participant_base + "/question", headers=self.headers
        ).json()["question"])

    def test_duplicate_answer_is_idempotent_and_cannot_be_changed(self):
        self.start()
        first = self.answer(0)
        self.assertEqual(self.answer(0).json(), first.json())
        self.assertEqual(self.answer(0, correct=False).status_code, 409)
        self.assertEqual(self.client.get(
            self.participant_base + "/result", headers=self.headers
        ).json()["score"], 3)

    def test_waiting_and_finished_sessions_reject_new_answers(self):
        self.assertEqual(self.answer(0).status_code, 409)
        waiting = self.client.get(
            self.participant_base + "/question", headers=self.headers
        ).json()
        self.assertIsNone(waiting["question"])
        self.start()
        self.assertEqual(self.answer(0).status_code, 200)
        self.assertEqual(self.client.post(self.base + "/finish").status_code, 200)
        self.assertEqual(self.answer(1).status_code, 409)
        self.assertEqual(self.answer(0).status_code, 200)
        self.assertEqual(self.client.post(self.base + "/join", json={"display_name": "Late"}).status_code, 409)
        self.assertIsNone(self.client.get(
            self.participant_base + "/question", headers=self.headers
        ).json()["question"])

    def test_wrong_option_and_unknown_question_do_not_advance_progress(self):
        self.start()
        self.assertEqual(self.answer(0, option_id=self.questions[1]["options"][0]["id"]).status_code, 422)
        self.assertEqual(self.answer(0, question_id=99999).status_code, 409)
        self.assertEqual(self.answer(0, option_id=True).status_code, 422)
        self.assertEqual(self.answer(0, awarded_points=99999).json()["score"], 3)

    def test_participant_token_and_session_are_checked(self):
        self.start()
        other = self.join()
        self.assertNotEqual(other["participant_id"], self.participant["participant_id"])
        self.assertEqual(self.client.get(
            self.participant_base + "/question"
        ).status_code, 403)
        self.assertEqual(self.client.get(
            self.url(other) + "/question", headers=self.headers
        ).status_code, 403)
        self.assertEqual(self.client.post(
            self.url(other) + "/answers", headers=self.headers,
            json={"question_id": self.questions[0]["id"], "option_id": self.questions[0]["options"][0]["id"]},
        ).status_code, 403)
        self.assertEqual(self.client.get(
            "/api/sessions/99999/results"
        ).status_code, 404)
        self.assertEqual(self.client.get(
            self.base + "/participants/99999/result", headers=self.headers
        ).status_code, 404)
        with database.connection() as conn:
            stored = conn.execute("SELECT token_hash FROM participants WHERE id = ?",
                                  (self.participant["participant_id"],)).fetchone()[0]
            self.assertNotEqual(stored, self.participant["participant_token"])

    def test_leaderboard_includes_zero_scores_and_equal_ranks(self):
        self.start()
        second = self.join("Alex")
        third = self.join("Third")
        self.answer(0)
        other_headers = {"X-Participant-Token": second["participant_token"]}
        question = self.questions[0]
        self.client.post(
            self.url(second) + "/answers", headers=other_headers,
            json={"question_id": question["id"], "option_id": question["options"][0]["id"]},
        ).raise_for_status()
        board = self.client.get(self.base + "/results").json()
        self.assertEqual(board["participant_count"], 3)
        self.assertEqual([row["score"] for row in board["results"]], [3, 3, 0])
        self.assertEqual([row["rank"] for row in board["results"]], [1, 1, 3])
        self.assertEqual(board["results"][2]["participant_id"], third["participant_id"])
        self.assertNotIn("token", str(board))
        other_session = self.client.post(
            f"/api/quizzes/{self.session['quiz_id']}/sessions"
        ).json()
        board = self.client.get(f"/api/sessions/{other_session['id']}/results").json()
        self.assertEqual(board["results"], [])
        self.assertEqual(self.client.get(
            f"/api/sessions/{other_session['id']}/participants/{self.participant['participant_id']}/result",
            headers=self.headers,
        ).status_code, 404)

    def test_six_concurrent_retries_award_points_once(self):
        self.start()
        with ThreadPoolExecutor(max_workers=6) as executor:
            responses = list(executor.map(lambda _: self.answer(0), range(6)))
        self.assertEqual([response.status_code for response in responses], [200] * 6)
        result = self.client.get(
            self.participant_base + "/result", headers=self.headers
        ).json()
        self.assertEqual((result["score"], result["answered_count"]), (3, 1))

    def test_summary_percent_completion_time_and_live_updates(self):
        self.start()
        self.answer(0)
        initial = self.client.get(self.base + "/results").json()
        self.assertEqual(initial["completed_count"], 0)
        self.assertIsNone(initial["results"][0]["elapsed_seconds"])
        self.answer(1, correct=False)
        # Waiting in the lobby must not count towards playing time.
        with database.connection(write=True) as conn:
            conn.execute("UPDATE game_sessions SET started_at = '2026-01-01 12:00:00' WHERE id = ?",
                         (self.session["id"],))
            conn.execute("UPDATE participants SET joined_at = '2026-01-01 11:00:00' WHERE id = ?",
                         (self.participant["participant_id"],))
            conn.execute("UPDATE answers SET submitted_at = '2026-01-01 12:01:15' WHERE participant_id = ?",
                         (self.participant["participant_id"],))
        result = self.client.get(self.base + "/results").json()
        self.assertEqual(result["completed_count"], 1)
        row = result["results"][0]
        self.assertEqual((row["score"], row["correct_percent"], row["elapsed_seconds"]), (3, 50.0, 75))
        # Percent is based on question count, not the differently weighted score.
        self.client.post(self.base + "/finish").raise_for_status()
        self.assertEqual(self.client.get(self.base + "/results").json()["results"], result["results"])
        with database.connection(write=True) as conn:
            conn.execute("UPDATE participants SET joined_at = '2026-01-01 12:01:00' WHERE id = ?",
                         (self.participant["participant_id"],))
        self.assertEqual(self.client.get(self.base + "/results").json()["results"][0]["elapsed_seconds"], 15)
        with database.connection(write=True) as conn:
            conn.execute("UPDATE game_sessions SET started_at = NULL WHERE id = ?", (self.session["id"],))
        self.assertIsNone(self.client.get(self.base + "/results").json()["results"][0]["elapsed_seconds"])

    def test_finished_with_no_answers_does_not_count_as_completed(self):
        self.start()
        self.client.post(self.base + "/finish").raise_for_status()
        result = self.client.get(self.base + "/results").json()
        self.assertEqual(result["completed_count"], 0)
        self.assertEqual(result["results"][0]["correct_percent"], 0)
        self.assertFalse(result["results"][0]["completed"])
        self.assertIsNone(result["results"][0]["elapsed_seconds"])

    def test_completed_zero_score_is_included_and_empty_quiz_has_no_percentage_error(self):
        self.start()
        self.answer(0, correct=False)
        self.answer(1, correct=False)
        result = self.client.get(self.base + "/results").json()
        self.assertEqual(result["completed_count"], 1)
        self.assertEqual(result["results"][0]["score"], 0)
        self.assertEqual(result["results"][0]["correct_percent"], 0)
        self.assertIsNotNone(result["results"][0]["elapsed_seconds"])
        quiz = self.client.post("/api/quizzes", json={"title": "Empty"}).json()
        session = self.client.post(f"/api/quizzes/{quiz['id']}/sessions").json()
        self.client.post(f"/api/sessions/{session['id']}/join", json={"display_name": "Test"}).raise_for_status()
        empty = self.client.get(f"/api/sessions/{session['id']}/results").json()
        self.assertEqual(empty["completed_count"], 0)
        self.assertEqual(empty["results"][0]["correct_percent"], 0)

    def test_six_participants_can_answer_concurrently(self):
        self.start()
        participants = [self.participant] + [self.join(f"Player {i}") for i in range(5)]
        question = self.questions[0]

        def answer(participant):
            return self.client.post(
                self.url(participant) + "/answers",
                headers={"X-Participant-Token": participant["participant_token"]},
                json={"question_id": question["id"], "option_id": question["options"][0]["id"]},
            )

        with ThreadPoolExecutor(max_workers=6) as executor:
            responses = list(executor.map(answer, participants))
        self.assertEqual([response.status_code for response in responses], [200] * 6)
        board = self.client.get(self.base + "/results").json()
        self.assertEqual([row["score"] for row in board["results"]], [3] * 6)

    def test_join_validation_and_late_join(self):
        self.assertEqual(self.client.post(
            self.base + "/join", json={"display_name": "   "}
        ).status_code, 422)
        self.assertEqual(self.client.post(
            self.base + "/join", json={"display_name": "A" * 101}
        ).status_code, 422)
        self.start()
        late = self.join(" Late ")
        state = self.client.get(
            self.url(late) + "/question",
            headers={"X-Participant-Token": late["participant_token"]},
        ).json()
        self.assertEqual(state["question"]["id"], self.questions[0]["id"])
        self.assertEqual(state["display_name"], "Late")

    def test_start_checks_configuration_and_edit_lock_is_preserved(self):
        quiz_id = self.client.post("/api/quizzes", json={"title": "Empty"}).json()["id"]
        session = self.client.post(f"/api/quizzes/{quiz_id}/sessions").json()
        self.assertEqual(self.client.post(f"/api/sessions/{session['id']}/start").status_code, 409)
        question = self.questions[0]
        self.assertEqual(self.client.delete(
            f"/api/quizzes/{self.session['quiz_id']}/questions/{question['id']}"
        ).status_code, 409)
        self.start()
        self.assertEqual(self.client.post(self.base + "/start").status_code, 409)


class UpgradeTests(unittest.TestCase):
    def test_version_one_upgrade_preserves_existing_answers_and_participants(self):
        with TemporaryDirectory() as directory:
            folder = Path(directory)
            initial = folder / "initial"
            initial.mkdir()
            shutil.copy(MIGRATIONS_DIRECTORY / "001_initial.sql", initial)
            path = folder / "existing.sqlite3"
            migrate(path, initial)
            with closing(sqlite3.connect(path)) as conn:
                conn.executescript(
                    """INSERT INTO quizzes (id, title) VALUES (1, 'Legacy');
                       INSERT INTO questions (id, quiz_id, prompt, position) VALUES (1, 1, 'Q', 1);
                       INSERT INTO question_options (id, question_id, label, position, is_correct)
                           VALUES (1, 1, 'A', 1, 1);
                       INSERT INTO game_sessions (id, quiz_id, join_code) VALUES (1, 1, 'LEGACY');
                       INSERT INTO participants (id, session_id, display_name) VALUES (1, 1, 'Old');
                       INSERT INTO answers
                           (quiz_id, session_id, participant_id, question_id, option_id, awarded_points)
                           VALUES (1, 1, 1, 1, 1, 1);"""
                )
            self.assertEqual(migrate(path), 4)
            self.assertEqual(migrate(path), 4)
            with closing(sqlite3.connect(path)) as conn:
                self.assertEqual(conn.execute("SELECT awarded_points FROM answers").fetchall(), [(1,)])
                self.assertEqual(conn.execute("SELECT display_name, token_hash FROM participants").fetchall(),
                                 [("Old", None)])
                self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
                self.assertEqual(conn.execute("SELECT started_at FROM game_sessions").fetchall(), [(None,)])
                self.assertEqual(conn.execute("SELECT explanation FROM questions").fetchall(), [("",)])


if __name__ == "__main__":
    unittest.main()
