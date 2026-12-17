(function () {
  'use strict';

  const { api, ApiError } = window.QuizBoxApi;

  const STORAGE_KEY = 'quizbox.participant.v1';
  const WAIT_POLL_MS = 3000;
  const OPTION_LETTERS = ['А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ж', 'З', 'И', 'К'];

  const byId = (id) => document.getElementById(id);

  const el = {
    screens: {
      join: byId('screen-join'),
      reconnect: byId('screen-reconnect'),
      waiting: byId('screen-waiting'),
      question: byId('screen-question'),
      result: byId('screen-result'),
    },
    joinForm: byId('join-form'),
    joinCode: byId('join-code'),
    joinName: byId('join-name'),
    joinError: byId('join-error'),
    joinSubmit: byId('join-submit'),
    reconnectRetry: byId('reconnect-retry'),
    reconnectReset: byId('reconnect-reset'),
    waitingName: byId('waiting-name'),
    waitingQuiz: byId('waiting-quiz'),
    waitingHint: byId('waiting-hint'),
    waitingCount: byId('waiting-count'),
    waitingLeave: byId('waiting-leave'),
    questionProgress: byId('question-progress'),
    questionScore: byId('question-score'),
    questionBar: byId('question-bar'),
    questionPoints: byId('question-points'),
    questionPrompt: byId('question-prompt'),
    questionOptions: byId('question-options'),
    questionFeedback: byId('question-feedback'),
    questionFeedbackMessage: byId('question-feedback-message'),
    questionExplanation: byId('question-explanation'),
    questionError: byId('question-error'),
    questionSubmit: byId('question-submit'),
    questionNext: byId('question-next'),
    resultTitle: byId('result-title'),
    resultSubtitle: byId('result-subtitle'),
    resultScore: byId('result-score'),
    resultMax: byId('result-max'),
    resultDetails: byId('result-details'),
    resultLeave: byId('result-leave'),
  };

  const state = {
    session: null,
    question: null,
    progress: null,
    selectedOptionId: null,
    feedback: null,
    joinBusy: false,
    answerBusy: false,
    nextBusy: false,
    pollTimer: null,
  };

  function plural(count, forms) {
    const absolute = Math.abs(count) % 100;
    const last = absolute % 10;
    if (absolute > 10 && absolute < 20) {
      return forms[2];
    }
    if (last === 1) {
      return forms[0];
    }
    if (last >= 2 && last <= 4) {
      return forms[1];
    }
    return forms[2];
  }

  function pointsLabel(count) {
    return `${count} ${plural(count, ['балл', 'балла', 'баллов'])}`;
  }

  function loadStoredSession() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      return null;
    }
  }

  function storeSession(session) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    } catch (error) {
      /* приватный режим браузера: продолжаем без сохранения */
    }
  }

  function forgetSession() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch (error) {
      /* ignore */
    }
    state.session = null;
    state.question = null;
    state.progress = null;
    state.feedback = null;
    state.selectedOptionId = null;
  }

  function show(name) {
    Object.keys(el.screens).forEach((key) => {
      el.screens[key].hidden = key !== name;
    });
    if (name !== 'waiting') {
      stopWaitPoll();
    }
    window.scrollTo(0, 0);
    const section = el.screens[name];
    if (section) {
      section.focus({ preventScroll: true });
    }
  }

  function showJoin(code, name, message) {
    stopWaitPoll();
    hideJoinError();
    el.joinCode.value = code || '';
    el.joinName.value = name || '';
    if (message) {
      showJoinError(message);
    }
    show('join');
  }

  function showReconnect() {
    stopWaitPoll();
    show('reconnect');
  }

  function showJoinError(message) {
    el.joinError.textContent = message;
    el.joinError.hidden = false;
  }

  function hideJoinError() {
    el.joinError.textContent = '';
    el.joinError.hidden = true;
  }

  function showQuestionError(message) {
    el.questionError.textContent = message;
    el.questionError.hidden = false;
  }

  function hideQuestionError() {
    el.questionError.textContent = '';
    el.questionError.hidden = true;
  }

  function setJoinBusy(busy) {
    state.joinBusy = busy;
    el.joinSubmit.disabled = busy;
    el.joinSubmit.textContent = busy ? 'Входим…' : 'Войти в игру';
  }

  function setAnswerBusy(busy) {
    state.answerBusy = busy;
    el.questionSubmit.disabled = busy || !state.selectedOptionId || Boolean(state.feedback);
    el.questionSubmit.textContent = busy ? 'Отправляем…' : 'Ответить';
  }

  function setNextBusy(busy) {
    state.nextBusy = busy;
    el.questionNext.disabled = busy;
    el.questionNext.textContent = busy ? 'Загружаем…' : 'Далее';
  }

  function applyProgress(progress) {
    state.progress = progress;
    if (progress.status === 'waiting') {
      renderWaiting(progress);
      return;
    }
    if (progress.status === 'finished') {
      renderResult(progress, true);
      return;
    }
    if (progress.question) {
      renderQuestion(progress.question, progress);
      return;
    }
    renderResult(progress, false);
  }

  function renderWaiting(progress) {
    const displayName = (state.session && state.session.displayName) || progress.display_name || '';
    const quizTitle = state.session && state.session.quizTitle ? state.session.quizTitle : '';
    const total = progress.total_questions;

    el.waitingName.textContent = displayName;
    el.waitingQuiz.textContent = quizTitle;
    el.waitingQuiz.hidden = !quizTitle;

    if (total > 0) {
      el.waitingCount.textContent = `В викторине: ${total} ${plural(total, ['вопрос', 'вопроса', 'вопросов'])}`;
      el.waitingHint.textContent = 'Ожидаем, пока организатор начнёт викторину. Экран обновится автоматически.';
    } else {
      el.waitingCount.textContent = 'Вопросов пока нет';
      el.waitingHint.textContent = 'Организатор ещё готовит вопросы. Экран обновится автоматически.';
    }

    show('waiting');
    scheduleWaitPoll();
  }

  function scheduleWaitPoll(delay) {
    stopWaitPoll();
    state.pollTimer = window.setTimeout(async () => {
      state.pollTimer = null;
      if (!state.session) {
        return;
      }
      try {
        const progress = await api.currentQuestion(state.session);
        if (progress.status !== 'waiting') {
          applyProgress(progress);
          return;
        }
        scheduleWaitPoll();
      } catch (error) {
        if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
          const saved = state.session;
          forgetSession();
          showJoin(saved ? saved.joinCode : '', saved ? saved.displayName : '', 'Сессия больше недоступна. Введите код заново.');
          return;
        }
        scheduleWaitPoll();
      }
    }, typeof delay === 'number' ? delay : WAIT_POLL_MS);
  }

  function stopWaitPoll() {
    if (state.pollTimer !== null) {
      window.clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function renderQuestion(question, progress) {
    state.question = question;
    state.selectedOptionId = null;
    state.feedback = null;

    const total = progress.total_questions || 1;
    const index = Math.min(progress.answered_count + 1, total);

    el.questionProgress.textContent = `Вопрос ${index} из ${total}`;
    el.questionScore.textContent = pointsLabel(progress.score);
    el.questionBar.style.width = `${Math.round((progress.answered_count / total) * 100)}%`;
    el.questionPoints.textContent = `За верный ответ: ${pointsLabel(question.points)}`;
    el.questionPrompt.textContent = question.prompt;

    el.questionOptions.replaceChildren();
    question.options.forEach((option, optionIndex) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'option';
      button.dataset.optionId = String(option.id);
      button.setAttribute('aria-pressed', 'false');

      const badge = document.createElement('span');
      badge.className = 'option-badge';
      badge.setAttribute('aria-hidden', 'true');
      badge.textContent = OPTION_LETTERS[optionIndex] || String(optionIndex + 1);

      const label = document.createElement('span');
      label.className = 'option-label';
      label.textContent = option.label;

      button.append(badge, label);
      el.questionOptions.append(button);
    });

    el.questionFeedback.hidden = true;
    el.questionFeedback.className = 'feedback';
    el.questionFeedbackMessage.textContent = '';
    el.questionExplanation.textContent = '';
    el.questionExplanation.hidden = true;
    hideQuestionError();
    el.questionNext.hidden = true;
    setNextBusy(false);
    el.questionSubmit.hidden = false;
    el.questionSubmit.disabled = true;
    el.questionSubmit.textContent = 'Ответить';

    show('question');
  }

  function renderFeedback(result) {
    const chosen = el.questionOptions.querySelector(`.option[data-option-id="${state.selectedOptionId}"]`);

    el.questionOptions.querySelectorAll('.option').forEach((button) => {
      button.disabled = true;
      button.setAttribute('aria-pressed', 'false');
    });

    if (chosen) {
      chosen.classList.remove('is-selected');
      chosen.classList.add(result.isCorrect ? 'is-correct' : 'is-wrong');
    }

    el.questionFeedback.hidden = false;
    el.questionFeedback.className = `feedback ${result.isCorrect ? 'is-correct' : 'is-wrong'}`;
    el.questionFeedbackMessage.textContent = result.isCorrect
      ? `Верно! +${pointsLabel(result.awardedPoints)}`
      : 'Неверно. За этот вопрос баллы не начислены.';
    const explanation = result.isCorrect ? (result.explanation || '').trim() : '';
    el.questionExplanation.textContent = explanation;
    el.questionExplanation.hidden = !explanation;

    if (state.progress) {
      el.questionScore.textContent = pointsLabel(state.progress.score);
      const total = state.progress.total_questions || 1;
      el.questionBar.style.width = `${Math.round((state.progress.answered_count / total) * 100)}%`;
    }

    el.questionSubmit.hidden = true;
    el.questionNext.hidden = false;
    el.questionNext.focus({ preventScroll: true });
  }

  function renderResult(progress, finished) {
    stopWaitPoll();
    state.question = null;
    state.feedback = null;
    state.selectedOptionId = null;

    const total = progress.total_questions;
    const answered = progress.answered_count;
    const max = progress.max_score;
    const completed = Boolean(progress.completed);
    const percent = max > 0 ? Math.round((progress.score / max) * 100) : 0;

    el.resultTitle.textContent = completed ? 'Викторина пройдена!' : 'Игра завершена';
    el.resultSubtitle.textContent = completed
      ? `Вы ответили на все ${total} ${plural(total, ['вопрос', 'вопроса', 'вопросов'])}.`
      : `Организатор завершил игру. Вы успели ответить на ${answered} из ${total}.`;

    el.resultScore.textContent = String(progress.score);
    el.resultMax.textContent = `из ${max} ${plural(max, ['балла', 'баллов', 'баллов'])}`;
    el.resultDetails.textContent = `Верных ответов: ${progress.correct_count} из ${total} · ${percent}%`;

    show('result');
  }

  async function loadCurrent() {
    const progress = await api.currentQuestion(state.session);
    applyProgress(progress);
  }

  function handleSessionError(error, retryMessage) {
    if (error instanceof ApiError && error.status === 0) {
      showReconnect();
      return;
    }
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
      const saved = state.session;
      forgetSession();
      showJoin(saved ? saved.joinCode : '', saved ? saved.displayName : '', 'Не удалось подтвердить участие. Войдите заново.');
      return;
    }
    showQuestionError(retryMessage);
  }

  async function handleJoinSubmit(event) {
    event.preventDefault();
    if (state.joinBusy) {
      return;
    }
    hideJoinError();

    const code = el.joinCode.value.trim().toUpperCase();
    const name = el.joinName.value.trim();

    if (!code) {
      el.joinCode.focus();
      showJoinError('Введите код доступа.');
      return;
    }
    if (!name) {
      el.joinName.focus();
      showJoinError('Введите ваше имя.');
      return;
    }

    setJoinBusy(true);
    try {
      const sessionInfo = await api.findSession(code);
      if (sessionInfo.status === 'finished') {
        showJoinError('Эта игра уже завершена. Попросите организатора создать новую сессию.');
        return;
      }

      const joined = await api.joinSession(sessionInfo.id, name);
      state.session = {
        sessionId: sessionInfo.id,
        participantId: joined.participant_id,
        token: joined.participant_token,
        displayName: joined.display_name,
        joinCode: sessionInfo.join_code,
        quizTitle: sessionInfo.quiz_title,
      };
      storeSession(state.session);

      try {
        await loadCurrent();
      } catch (error) {
        showReconnect();
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        el.joinCode.focus();
        showJoinError('Код не найден. Проверьте код доступа и попробуйте снова.');
      } else if (error instanceof ApiError && error.status === 409) {
        showJoinError(error.message || 'Вход в игру сейчас недоступен.');
      } else if (error instanceof ApiError && error.status === 0) {
        showJoinError('Нет связи с сервером. Проверьте подключение к Wi-Fi организатора.');
      } else if (error instanceof ApiError && error.status === 422) {
        showJoinError('Проверьте имя участника.');
      } else {
        showJoinError((error && error.message) || 'Не удалось войти. Попробуйте ещё раз.');
      }
    } finally {
      setJoinBusy(false);
    }
  }

  function handleOptionClick(event) {
    const button = event.target.closest('.option');
    if (!button || button.disabled || state.feedback || state.answerBusy) {
      return;
    }

    state.selectedOptionId = Number(button.dataset.optionId);
    el.questionOptions.querySelectorAll('.option').forEach((option) => {
      const selected = option === button;
      option.classList.toggle('is-selected', selected);
      option.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
    hideQuestionError();
    setAnswerBusy(false);
  }

  async function handleAnswerSubmit() {
    if (!state.selectedOptionId || !state.question || state.answerBusy || state.feedback) {
      return;
    }

    setAnswerBusy(true);
    hideQuestionError();

    try {
      const result = await api.submitAnswer(state.session, state.question.id, state.selectedOptionId);
      state.progress = result;
      state.feedback = {
        isCorrect: Boolean(result.is_correct),
        awardedPoints: result.awarded_points,
        explanation: result.explanation,
      };
      renderFeedback(state.feedback);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        await refreshCurrent();
      } else if (error instanceof ApiError && error.status === 422) {
        await refreshCurrent();
      } else {
        handleSessionError(error, 'Не удалось отправить ответ. Проверьте соединение и попробуйте снова.');
      }
    } finally {
      setAnswerBusy(false);
    }
  }

  async function refreshCurrent() {
    try {
      await loadCurrent();
    } catch (error) {
      handleSessionError(error, 'Не удалось обновить состояние. Попробуйте ещё раз.');
    }
  }

  async function handleNext() {
    if (state.nextBusy) {
      return;
    }
    setNextBusy(true);
    hideQuestionError();
    try {
      await loadCurrent();
    } catch (error) {
      handleSessionError(error, 'Не удалось загрузить следующий вопрос. Попробуйте ещё раз.');
    } finally {
      setNextBusy(false);
    }
  }

  function leaveGame(message) {
    if (!window.confirm(message)) {
      return;
    }
    forgetSession();
    showJoin();
  }

  function bindEvents() {
    el.joinForm.addEventListener('submit', handleJoinSubmit);
    el.joinCode.addEventListener('input', () => {
      const caret = el.joinCode.selectionStart;
      const next = el.joinCode.value.toUpperCase().replace(/\s+/g, '');
      if (next !== el.joinCode.value) {
        el.joinCode.value = next;
        const position = Math.min(caret === null ? next.length : caret, next.length);
        el.joinCode.setSelectionRange(position, position);
      }
    });

    el.questionOptions.addEventListener('click', handleOptionClick);
    el.questionSubmit.addEventListener('click', handleAnswerSubmit);
    el.questionNext.addEventListener('click', handleNext);

    el.reconnectRetry.addEventListener('click', () => {
      if (!state.session) {
        showJoin();
        return;
      }
      loadCurrent().catch((error) => {
        if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
          const saved = state.session;
          forgetSession();
          showJoin(saved ? saved.joinCode : '', saved ? saved.displayName : '', 'Сессия больше недоступна. Введите код заново.');
          return;
        }
        showReconnect();
      });
    });

    el.reconnectReset.addEventListener('click', () => {
      if (!window.confirm('Отказаться от текущей игры? Сохранённый прогресс будет потерян.')) {
        return;
      }
      forgetSession();
      showJoin();
    });

    el.waitingLeave.addEventListener('click', () => {
      leaveGame('Выйти из игры? Вернуться в неё по этому устройству не получится.');
    });

    el.resultLeave.addEventListener('click', () => {
      forgetSession();
      showJoin();
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.session && !el.screens.waiting.hidden) {
        scheduleWaitPoll(0);
      }
    });
  }

  async function boot() {
    bindEvents();
    const saved = loadStoredSession();
    const inviteCode = new URLSearchParams(window.location.search).get('code') || '';
    if (!saved || !saved.participantId || !saved.token || (inviteCode && inviteCode !== saved.joinCode)) {
      showJoin(inviteCode);
      return;
    }

    state.session = saved;
    try {
      await loadCurrent();
    } catch (error) {
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
        forgetSession();
        showJoin(saved.joinCode || '', saved.displayName || '', 'Сессия больше недоступна. Введите код заново.');
        return;
      }
      showReconnect();
    }
  }

  boot();
})();