from __future__ import annotations

import hashlib
import secrets
import sqlite3
from typing import Annotated, Any

from fastapi import APIRouter, Header, HTTPException, status

from .database import connection
from .quiz_api import _get_session, _session_details
from .schemas import AnswerInput, ParticipantJoin

router = APIRouter(prefix="/api", tags=["quiz gameplay and results"])
ParticipantToken = Annotated[
    str | None, Header(alias="X-Participant-Token", max_length=200)
]


def _participant(
    conn: sqlite3.Connection, session_id: int, participant_id: int, token: str | None
) -> sqlite3.Row:
    participant = conn.execute(
        "SELECT * FROM participants WHERE session_id = ? AND id = ?",
        (session_id, participant_id),
    ).fetchone()
    if participant is None:
        raise HTTPException(status_code=404, detail="Участник не найден в этой сессии.")
    if (
        token is None
        or participant["token_hash"] is None
        or not secrets.compare_digest(
            participant["token_hash"], hashlib.sha256(token.encode()).hexdigest()
        )
    ):
        raise HTTPException(status_code=403, detail="Неверный токен участника.")
    return participant


def _next_question(
    conn: sqlite3.Connection, session: sqlite3.Row, participant_id: int
) -> sqlite3.Row | None:
    return conn.execute(
        """SELECT q.* FROM questions q
           WHERE q.quiz_id = ? AND NOT EXISTS (
               SELECT 1 FROM answers a
               WHERE a.session_id = ? AND a.participant_id = ? AND a.question_id = q.id
           )
           ORDER BY q.position LIMIT 1""",
        (session["quiz_id"], session["id"], participant_id),
    ).fetchone()


def _progress(
    conn: sqlite3.Connection, session: sqlite3.Row, participant: sqlite3.Row
) -> dict[str, Any]:
    totals = conn.execute(
        "SELECT COUNT(*) AS total, COALESCE(SUM(points), 0) AS max_score "
        "FROM questions WHERE quiz_id = ?",
        (session["quiz_id"],),
    ).fetchone()
    answers = conn.execute(
        """SELECT COUNT(*) AS answered_count,
                  COALESCE(SUM(awarded_points), 0) AS score,
                  COALESCE(SUM(awarded_points > 0), 0) AS correct_count
           FROM answers WHERE session_id = ? AND participant_id = ?""",
        (session["id"], participant["id"]),
    ).fetchone()
    return {
        "session_id": session["id"],
        "status": session["status"],
        "participant_id": participant["id"],
        "display_name": participant["display_name"],
        "answered_count": answers["answered_count"],
        "correct_count": answers["correct_count"],
        "total_questions": totals["total"],
        "score": answers["score"],
        "max_score": totals["max_score"],
        "completed": totals["total"] > 0 and answers["answered_count"] == totals["total"],
    }


@router.post("/sessions/{session_id}/join", status_code=status.HTTP_201_CREATED)
def join_session(session_id: int, payload: ParticipantJoin) -> dict[str, Any]:
    display_name = payload.display_name.strip()
    if not display_name:
        raise HTTPException(status_code=422, detail="Имя участника не может быть пустым.")
    with connection(write=True) as conn:
        session = _get_session(conn, session_id)
        if session["status"] == "finished":
            raise HTTPException(status_code=409, detail="Игровая сессия завершена.")
        token = secrets.token_urlsafe(32)
        cursor = conn.execute(
            "INSERT INTO participants (session_id, display_name, token_hash) VALUES (?, ?, ?)",
            (session_id, display_name, hashlib.sha256(token.encode()).hexdigest()),
        )
        participant = conn.execute(
            "SELECT * FROM participants WHERE id = ?", (cursor.lastrowid,)
        ).fetchone()
        return {**_progress(conn, session, participant), "participant_token": token}


@router.get("/sessions/{session_id}/participants/{participant_id}/question")
def current_question(
    session_id: int, participant_id: int, token: ParticipantToken = None
) -> dict[str, Any]:
    with connection() as conn:
        session = _get_session(conn, session_id)
        participant = _participant(conn, session_id, participant_id, token)
        result = _progress(conn, session, participant)
        result["question"] = None
        if session["status"] != "active":
            return result
        question = _next_question(conn, session, participant_id)
        if question is not None:
            options = conn.execute(
                "SELECT id, label, position FROM question_options "
                "WHERE question_id = ? ORDER BY position",
                (question["id"],),
            ).fetchall()
            result["question"] = {
                "id": question["id"],
                "prompt": question["prompt"],
                "position": question["position"],
                "points": question["points"],
                "options": [dict(option) for option in options],
            }
        return result


@router.post("/sessions/{session_id}/participants/{participant_id}/answers")
def submit_answer(
    session_id: int,
    participant_id: int,
    payload: AnswerInput,
    token: ParticipantToken = None,
) -> dict[str, Any]:
    with connection(write=True) as conn:
        session = _get_session(conn, session_id)
        participant = _participant(conn, session_id, participant_id, token)
        existing = conn.execute(
            "SELECT * FROM answers WHERE session_id = ? AND participant_id = ? "
            "AND question_id = ?",
            (session_id, participant_id, payload.question_id),
        ).fetchone()
        if existing is not None:
            if existing["option_id"] != payload.option_id:
                raise HTTPException(status_code=409, detail="Ответ уже сохранён и не может быть изменён.")
            # A retry after a lost response returns the accepted answer, even
            # if the organizer has finished the session in the meantime.
            awarded_points = existing["awarded_points"]
        else:
            if session["status"] != "active":
                raise HTTPException(status_code=409, detail="Сессия не принимает новые ответы.")
            question = _next_question(conn, session, participant_id)
            if question is None:
                raise HTTPException(status_code=409, detail="Вы уже ответили на все вопросы.")
            if question["id"] != payload.question_id:
                raise HTTPException(status_code=409, detail="Ответьте на текущий вопрос.")
            option = conn.execute(
                "SELECT is_correct FROM question_options WHERE id = ? AND question_id = ?",
                (payload.option_id, question["id"]),
            ).fetchone()
            if option is None:
                raise HTTPException(status_code=422, detail="Вариант не принадлежит текущему вопросу.")
            awarded_points = question["points"] if option["is_correct"] else 0
            conn.execute(
                """INSERT INTO answers
                   (quiz_id, session_id, participant_id, question_id, option_id, awarded_points)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (
                    session["quiz_id"], session_id, participant_id,
                    question["id"], payload.option_id, awarded_points,
                ),
            )
        explanation = None
        if awarded_points > 0:
            question = conn.execute(
                "SELECT explanation FROM questions WHERE id = ?",
                (payload.question_id,),
            ).fetchone()
            explanation = question["explanation"]
        return {
            **_progress(conn, session, participant),
            "question_id": payload.question_id,
            "option_id": payload.option_id,
            "awarded_points": awarded_points,
            "is_correct": awarded_points > 0,
            "explanation": explanation,
        }


@router.get("/sessions/{session_id}/participants/{participant_id}/result")
def participant_result(
    session_id: int, participant_id: int, token: ParticipantToken = None
) -> dict[str, Any]:
    with connection() as conn:
        session = _get_session(conn, session_id)
        participant = _participant(conn, session_id, participant_id, token)
        result = _progress(conn, session, participant)
        answers = conn.execute(
            """SELECT a.question_id, a.option_id, a.awarded_points, a.submitted_at
               FROM answers a JOIN questions q ON q.id = a.question_id
               WHERE a.session_id = ? AND a.participant_id = ? ORDER BY q.position""",
            (session_id, participant_id),
        ).fetchall()
        result["answers"] = [dict(answer) for answer in answers]
        return result


@router.get("/sessions/{session_id}/results")
def session_results(session_id: int) -> dict[str, Any]:
    with connection() as conn:
        session = _get_session(conn, session_id)
        totals = conn.execute(
            "SELECT COUNT(*) AS total, COALESCE(SUM(points), 0) AS max_score "
            "FROM questions WHERE quiz_id = ?",
            (session["quiz_id"],),
        ).fetchone()
        rows = conn.execute(
            """SELECT p.id AS participant_id, p.display_name,
                      COUNT(a.id) AS answered_count,
                      COALESCE(SUM(a.awarded_points > 0), 0) AS correct_count,
                      COALESCE(SUM(a.awarded_points), 0) AS score,
                      CASE WHEN s.started_at IS NOT NULL THEN
                          MAX(0, CAST(strftime('%s', MAX(a.submitted_at)) AS INTEGER)
                            - CAST(strftime('%s', MAX(p.joined_at, s.started_at)) AS INTEGER))
                      END AS elapsed_seconds
               FROM participants p LEFT JOIN answers a
                 ON a.session_id = p.session_id AND a.participant_id = p.id
               JOIN game_sessions s ON s.id = p.session_id
               WHERE p.session_id = ?
               GROUP BY p.id ORDER BY score DESC, p.id""",
            (session_id,),
        ).fetchall()
        results = []
        previous_score = None
        rank = 0
        for position, row in enumerate(rows, start=1):
            if row["score"] != previous_score:
                rank = position
            previous_score = row["score"]
            results.append({
                **dict(row),
                "rank": rank,
                "correct_percent": round(100 * row["correct_count"] / totals["total"], 1)
                    if totals["total"] else 0,
                "completed": totals["total"] > 0 and row["answered_count"] == totals["total"],
            })
            # Only a final duration is meaningful in the summary table.
            if not results[-1]["completed"]:
                results[-1]["elapsed_seconds"] = None
        return {
            **_session_details(conn, session),
            "total_questions": totals["total"],
            "max_score": totals["max_score"],
            "participant_count": len(results),
            "completed_count": sum(row["completed"] for row in results),
            "results": results,
        }
