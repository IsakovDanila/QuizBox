(function () {
  'use strict';

  class ApiError extends Error {
    constructor(status, message) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
    }
  }

  async function request(path, options) {
    const { method = 'GET', body, token } = options || {};
    const headers = { Accept: 'application/json' };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers['X-Participant-Token'] = token;
    }

    let response;
    try {
      response = await fetch(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (cause) {
      throw new ApiError(0, 'Нет связи с сервером.');
    }

    let data = null;
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      try {
        data = await response.json();
      } catch (cause) {
        data = null;
      }
    }

    if (!response.ok) {
      const detail = data && typeof data.detail === 'string' ? data.detail : 'Ошибка сервера.';
      throw new ApiError(response.status, detail);
    }
    return data;
  }

  const api = {
    findSession(code) {
      return request(`/api/sessions/by-code/${encodeURIComponent(code)}`);
    },

    joinSession(sessionId, displayName) {
      return request(`/api/sessions/${sessionId}/join`, {
        method: 'POST',
        body: { display_name: displayName },
      });
    },

    currentQuestion(session) {
      return request(
        `/api/sessions/${session.sessionId}/participants/${session.participantId}/question`,
        { token: session.token }
      );
    },

    submitAnswer(session, questionId, optionId) {
      return request(
        `/api/sessions/${session.sessionId}/participants/${session.participantId}/answers`,
        {
          method: 'POST',
          token: session.token,
          body: { question_id: questionId, option_id: optionId },
        }
      );
    },
  };

  window.QuizBoxApi = { api, ApiError };
})();