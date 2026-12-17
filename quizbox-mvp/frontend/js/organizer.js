(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const state = {
    quiz: null,
    quizzes: [],
    sessions: [],
    editingId: null,
    busy: false,
    questionDirty: false,
    titleDirty: false,
    session: null,
    pollTimer: null,
    polling: false,
    sessionEpoch: 0,
  };
  const statuses = {
    waiting: "Ожидание участников",
    active: "Игра идёт",
    finished: "Игра завершена",
  };

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }
  function button(text, action, className = "text-button") {
    const element = node("button", className, text);
    element.type = "button";
    element.addEventListener("click", action);
    return element;
  }
  function notice(text, error = false) {
    $("notice").textContent = text;
    $("notice").className = error ? "error" : "";
    $("notice").hidden = false;
  }
  async function api(path, method = "GET", body) {
    let response;
    try {
      response = await fetch("/api" + path, {
        method,
        headers:
          body === undefined ? {} : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new Error(
        "Нет связи с сервером. Проверьте подключение и повторите действие.",
      );
    }
    const data = await response.json();
    if (!response.ok) {
      throw new Error(
        typeof data.detail === "string"
          ? data.detail
          : "Проверьте заполнение полей.",
      );
    }
    return data;
  }
  async function perform(target, action) {
    if (state.busy) return;
    state.busy = true;
    const disabled = target.disabled;
    target.disabled = true;
    $("notice").hidden = true;
    $("session-error").hidden = true;
    $("create-error").hidden = true;
    try {
      await action();
    } catch (error) {
      if ($("session-dialog").open) {
        $("session-error").textContent = error.message;
        $("session-error").hidden = false;
      } else if ($("create-dialog").open) {
        $("create-error").textContent = error.message;
        $("create-error").hidden = false;
      } else notice(error.message, true);
    } finally {
      state.busy = false;
      target.disabled = disabled;
      updateReadiness();
    }
  }
  function mayLeave() {
    return (
      !(state.questionDirty || state.titleDirty) ||
      window.confirm("Есть несохранённые изменения. Отменить их?")
    );
  }
  function renderNavigation() {
    $("quiz-list").replaceChildren();
    if (!state.quizzes.length)
      $("quiz-list").append(
        node("p", "muted small", "Здесь появятся ваши викторины."),
      );
    state.quizzes.forEach((quiz) => {
      const item = button(
        "",
        () => {
          if (state.busy || !mayLeave()) return;
          perform(item, () => selectQuiz(quiz.id));
        },
        "quiz-nav" + (state.quiz?.id === quiz.id ? " active" : ""),
      );
      item.append(
        node("span", "", quiz.title),
        node(
          "small",
          "",
          `${quiz.question_count} вопросов · ${quiz.session_count ? "Опубликована" : "Черновик"}`,
        ),
      );
      $("quiz-list").append(item);
    });
  }
  async function refreshLists() {
    const [quizzes, sessions] = await Promise.all([
      api("/quizzes"),
      api("/sessions"),
    ]);
    state.quizzes = quizzes.quizzes;
    state.sessions = sessions.sessions;
    renderNavigation();
    renderSessions();
  }
  async function selectQuiz(id) {
    const quiz = await api(`/quizzes/${id}`);
    state.quiz = quiz;
    state.questionDirty = false;
    state.titleDirty = false;
    $("question-form").hidden = true;
    $("welcome").hidden = true;
    $("editor").hidden = false;
    const url = new URL(window.location);
    url.searchParams.set("quiz", id);
    history.replaceState(null, "", url);
    renderQuiz();
  }
  function renderQuiz() {
    const quiz = state.quiz;
    if (!quiz) return;
    $("quiz-heading").textContent = quiz.title;
    $("quiz-title").value = quiz.title;
    $("quiz-meta").textContent =
      `${quiz.session_count ? "Опубликована" : "Черновик"} · Сохранено на этом устройстве`;
    $("question-count").textContent = quiz.questions.length;
    $("locked-notice").hidden = !quiz.session_count;
    $("add-question").disabled = !!quiz.session_count;
    $("questions").replaceChildren();
    if (!quiz.questions.length)
      $("questions").append(
        node(
          "div",
          "empty",
          "Первый вопрос — начало хорошей игры. Нажмите «Добавить вопрос».",
        ),
      );
    quiz.questions.forEach((question, index) => {
      const card = node("article", "card question-card");
      const top = node("div", "question-top");
      top.append(
        node("span", "question-number", String(index + 1).padStart(2, "0")),
        node("strong", "", question.prompt),
        node("span", "muted", `${question.points} б.`),
      );
      const options = node("div", "question-options");
      question.options.forEach((option) =>
        options.append(
          node(
            "div",
            "answer-preview" + (option.is_correct ? " correct" : ""),
            `${option.is_correct ? "✓ " : "○ "}${option.label}`,
          ),
        ),
      );
      card.append(top, options);
      if (question.explanation) {
        card.append(node("p", "muted small", `Пояснение: ${question.explanation}`));
      }
      if (!quiz.session_count) {
        const actions = node("div", "question-actions");
        actions.append(
          button("Редактировать", () => {
            if (!state.busy && mayLeave()) openQuestion(question);
          }),
        );
        const remove = button("Удалить", () => {
          if (!mayLeave() || !window.confirm("Удалить этот вопрос?")) return;
          perform(remove, async () => {
            await api(`/quizzes/${quiz.id}/questions/${question.id}`, "DELETE");
            await selectQuiz(quiz.id);
            await refreshLists();
            notice("Вопрос удалён.");
          });
        });
        actions.append(remove);
        card.append(actions);
      }
      $("questions").append(card);
    });
    renderNavigation();
    renderSessions();
    updateReadiness();
  }
  function updateReadiness() {
    if (!state.quiz) return;
    const questions = state.quiz.questions;
    const ready =
      questions.length > 0 &&
      questions.every(
        (q) =>
          q.options.length >= 2 &&
          q.options.filter((o) => o.is_correct).length === 1,
      );
    $("check-questions").textContent = questions.length ? "✓" : "○";
    $("check-options").textContent = ready ? "✓" : "○";
    $("summary-count").textContent = questions.length;
    $("summary-points").textContent = questions.reduce(
      (total, q) => total + q.points,
      0,
    );
    $("publish").disabled = state.busy || !ready;
    $("add-option").disabled = $("option-fields").children.length >= 10;
  }
  function addOption(label = "", correct = false) {
    const row = node("div", "option-row");
    const radio = node("input");
    radio.type = "radio";
    radio.name = "correct-option";
    radio.required = true;
    radio.checked = correct;
    const input = node("input");
    input.type = "text";
    input.required = true;
    input.maxLength = 300;
    input.placeholder = "Текст варианта ответа";
    input.value = label;
    const remove = button(
      "×",
      () => {
        if ($("option-fields").children.length <= 2) {
          notice("Оставьте минимум два варианта.", true);
          return;
        }
        row.remove();
        state.questionDirty = true;
        labelOptions();
        updateReadiness();
      },
      "icon-button",
    );
    row.append(radio, input, remove);
    $("option-fields").append(row);
    labelOptions();
    updateReadiness();
  }
  function labelOptions() {
    [...$("option-fields").children].forEach((row, index) => {
      row
        .querySelector("input[type=radio]")
        .setAttribute("aria-label", `Вариант ${index + 1} правильный`);
      row
        .querySelector("input[type=text]")
        .setAttribute("aria-label", `Вариант ответа ${index + 1}`);
      row
        .querySelector("button")
        .setAttribute("aria-label", `Удалить вариант ${index + 1}`);
    });
  }
  function openQuestion(question = null) {
    state.editingId = question?.id ?? null;
    state.questionDirty = false;
    state.titleDirty = false;
    $("quiz-title").value = state.quiz.title;
    $("question-form-title").textContent = question
      ? "Редактирование вопроса"
      : "Новый вопрос";
    $("question-prompt").value = question?.prompt ?? "";
    $("question-explanation").value = question?.explanation ?? "";
    $("question-points").value = question?.points ?? 1;
    $("option-fields").replaceChildren();
    (
      question?.options ??
      Array.from({ length: 4 }, () => ({ label: "", is_correct: false }))
    ).forEach((option) => addOption(option.label, !!option.is_correct));
    $("question-form").hidden = false;
    $("question-form").scrollIntoView({ behavior: "smooth", block: "center" });
    $("question-prompt").focus({ preventScroll: true });
  }
  function renderSessions() {
    if (!state.quiz) return;
    $("sessions").replaceChildren();
    const sessions = state.sessions.filter(
      (session) => session.quiz_id === state.quiz.id,
    );
    if (!sessions.length)
      $("sessions").append(
        node(
          "p",
          "muted small",
          "После публикации здесь появится игровая сессия.",
        ),
      );
    sessions.forEach((session) => {
      const row = node("div", "session-row");
      const info = node("div");
      info.append(
        node("strong", "", `Код ${session.join_code}`),
        node("small", "", statuses[session.status]),
      );
      const open = button("Открыть →", () =>
        perform(open, () => openSession(session)),
      );
      row.append(info, open);
      $("sessions").append(row);
    });
  }
  function inviteLink() {
    if (!state.session) return "";
    const url = new URL(
      "/participant.html",
      $("server-address").value || window.location.origin,
    );
    url.searchParams.set("code", state.session.join_code);
    return url.href;
  }
  function updateInvite() {
    if (!state.session) return;
    const base = $("server-address").value || window.location.origin;
    $("join-code").textContent = state.session.join_code;
    $("join-link").textContent = inviteLink();
    $("join-link").href = inviteLink();
    $("session-qr").src =
      `/api/sessions/${state.session.id}/qr?base_url=${encodeURIComponent(base)}`;
    const localOnly = ["localhost", "127.0.0.1", "[::1]"].includes(
      new URL(base).hostname,
    );
    $("session-warning").textContent =
      "Выбран адрес этого ноутбука. Для подключения телефонов настройте LAN-IP сервера и перезапустите его с QUIZBOX_HOST_IP.";
    $("session-warning").hidden = !localOnly;
  }
  function renderSession() {
    const session = state.session;
    $("session-status").textContent = statuses[session.status];
    $("session-title").textContent = session.quiz_title;
    $("regenerate-code").hidden = session.status !== "waiting";
    $("start-session").hidden = session.status !== "waiting";
    $("finish-session").hidden = session.status !== "active";
  }
  function renderResults(result) {
    $("results-summary").textContent =
      `Завершили — ${result.completed_count} из ${result.participant_count}`;
    const body = $("results-body");
    body.replaceChildren();
    const rows = [...result.results].sort(
      (a, b) => Number(b.completed) - Number(a.completed) || b.score - a.score || a.participant_id - b.participant_id,
    );
    let rank = 0;
    let previousScore = null;
    rows.forEach((participant, index) => {
      if (participant.completed && participant.score !== previousScore) rank = index + 1;
      if (participant.completed) previousScore = participant.score;
      const row = node("tr", participant.completed ? "completed" : "");
      const seconds = participant.elapsed_seconds;
      const duration = seconds == null ? "—" :
        `${Math.floor(seconds / 3600).toString().padStart(2, "0")}:${Math.floor(seconds / 60 % 60).toString().padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`;
      const status = participant.completed ? "Завершил" :
        result.status === "finished" ? "Не завершил" :
        result.status === "waiting" ? "Ожидает старта" : "Проходит";
      [participant.completed ? rank : "—", participant.display_name,
        `${participant.score} / ${result.max_score}`,
        `${participant.correct_percent.toLocaleString("ru-RU")} % (${participant.correct_count}/${result.total_questions})`,
        duration, status].forEach((value) => row.append(node("td", "", value)));
      body.append(row);
    });
    $("results-empty").hidden = rows.length > 0;
    $("results-empty").textContent = "Пока никто не подключился. Здесь появятся результаты участников.";
  }
  async function pollSession() {
    if (!$("session-dialog").open || state.polling) return;
    const id = state.session.id;
    const epoch = state.sessionEpoch;
    state.polling = true;
    try {
      const result = await api(`/sessions/${id}/results`);
      if (
        !state.session ||
        state.session.id !== id ||
        epoch !== state.sessionEpoch ||
        !$("session-dialog").open
      )
        return;
      state.session = result;
      $("participant-count").textContent =
        `Участников — ${result.participant_count}`;
      $("lobby-status").textContent = "Обновляется автоматически";
      renderSession();
      renderResults(result);
    } catch (error) {
      if (epoch === state.sessionEpoch && $("session-dialog").open)
        $("lobby-status").textContent = error.message + " Повторим автоматически через 3 секунды.";
    } finally {
      state.polling = false;
    }
  }
  async function openSession(session) {
    state.session = session;
    state.sessionEpoch += 1;
    $("copy-link").textContent = "Копировать ссылку";
    $("session-error").hidden = true;
    $("participant-count").textContent = "Загружаем участников…";
    $("results-body").replaceChildren();
    $("results-summary").textContent = "";
    $("lobby-status").textContent = "";
    $("results-empty").hidden = false;
    $("results-empty").textContent = "Загружаем результаты…";
    renderSession();
    updateInvite();
    if (!$("session-dialog").open) $("session-dialog").showModal();
    clearInterval(state.pollTimer);
    await pollSession();
    state.pollTimer = setInterval(() => {
      if (!document.hidden) pollSession();
    }, 3000);
  }
  function openCreate() {
    if (state.busy || !mayLeave()) return;
    $("new-title").value = "";
    $("create-error").hidden = true;
    $("create-dialog").showModal();
  }
  $("new-quiz").addEventListener("click", openCreate);
  $("welcome-create").addEventListener("click", openCreate);
  $("close-create").addEventListener("click", () => $("create-dialog").close());
  $("create-form").addEventListener("submit", (event) => {
    event.preventDefault();
    perform(event.submitter, async () => {
      const title = $("new-title").value.trim();
      if (!title) throw new Error("Введите название викторины.");
      const quiz = await api("/quizzes", "POST", { title });
      $("create-dialog").close();
      await refreshLists();
      await selectQuiz(quiz.id);
      notice("Викторина создана. Добавьте первый вопрос.");
      openQuestion();
    });
  });
  $("quiz-title").addEventListener("input", () => {
    state.titleDirty = true;
  });
  $("title-form").addEventListener("submit", (event) => {
    event.preventDefault();
    perform(event.submitter, async () => {
      const title = $("quiz-title").value.trim();
      if (!title) throw new Error("Введите название викторины.");
      const quiz = await api(`/quizzes/${state.quiz.id}`, "PATCH", { title });
      state.quiz.title = quiz.title;
      state.titleDirty = false;
      $("quiz-heading").textContent = quiz.title;
      await refreshLists();
      notice("Название сохранено.");
    });
  });
  $("add-question").addEventListener("click", () => {
    if (!state.busy && mayLeave()) openQuestion();
  });
  $("cancel-question").addEventListener("click", () => {
    if (state.questionDirty && !window.confirm("Отменить изменения вопроса?"))
      return;
    $("question-form").hidden = true;
    state.questionDirty = false;
  });
  $("add-option").addEventListener("click", () => {
    if ($("option-fields").children.length < 10) {
      addOption();
      state.questionDirty = true;
    }
  });
  $("question-form").addEventListener("input", () => {
    state.questionDirty = true;
  });
  $("question-form").addEventListener("submit", (event) => {
    event.preventDefault();
    perform(event.submitter, async () => {
      if (state.titleDirty)
        throw new Error("Сначала сохраните изменённое название викторины.");
      const options = [...$("option-fields").children].map((row) => ({
        label: row.querySelector("input[type=text]").value.trim(),
        is_correct: row.querySelector("input[type=radio]").checked,
      }));
      const prompt = $("question-prompt").value.trim();
      if (!prompt || options.some((o) => !o.label))
        throw new Error("Заполните вопрос и все варианты ответа.");
      if (options.filter((o) => o.is_correct).length !== 1)
        throw new Error("Отметьте один правильный ответ.");
      const path =
        `/quizzes/${state.quiz.id}/questions` +
        (state.editingId ? `/${state.editingId}` : "");
      await api(path, state.editingId ? "PUT" : "POST", {
        prompt,
        explanation: $("question-explanation").value.trim(),
        points: Number($("question-points").value),
        options,
      });
      await selectQuiz(state.quiz.id);
      await refreshLists();
      notice("Вопрос сохранён.");
    });
  });
  $("publish").addEventListener("click", () =>
    perform($("publish"), async () => {
      if (state.titleDirty || !$("question-form").hidden)
        throw new Error(
          "Сохраните название и открытый вопрос или отмените редактирование.",
        );
      const session = await api(`/quizzes/${state.quiz.id}/sessions`, "POST");
      await selectQuiz(state.quiz.id);
      await refreshLists();
      await openSession(session);
    }),
  );
  $("refresh-sessions").addEventListener("click", () =>
    perform($("refresh-sessions"), refreshLists),
  );
  $("close-session").addEventListener("click", () =>
    $("session-dialog").close(),
  );
  $("session-dialog").addEventListener("close", () => {
    clearInterval(state.pollTimer);
    state.sessionEpoch += 1;
  });
  $("refresh-results").addEventListener("click", pollSession);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) pollSession();
  });
  $("server-address").addEventListener("change", updateInvite);
  $("session-qr").addEventListener("error", () => {
    $("session-error").textContent =
      "Не удалось загрузить QR-код. Используйте адрес и код подключения.";
    $("session-error").hidden = false;
  });
  $("copy-link").addEventListener("click", () =>
    perform($("copy-link"), async () => {
      try {
        await navigator.clipboard.writeText(inviteLink());
        $("copy-link").textContent = "Ссылка скопирована ✓";
      } catch {
        throw new Error(
          "Скопируйте адрес подключения вручную — он показан над кнопкой.",
        );
      }
    }),
  );
  ["regenerate-code", "start-session", "finish-session"].forEach((id) =>
    $(id).addEventListener("click", () =>
      perform($(id), async () => {
        if (
          id === "finish-session" &&
          !window.confirm("Завершить игру? Новые ответы больше не принимаются.")
        )
          return;
        state.sessionEpoch += 1;
        const action = {
          "regenerate-code": "regenerate-code",
          "start-session": "start",
          "finish-session": "finish",
        }[id];
        await api(`/sessions/${state.session.id}/${action}`, "POST");
        state.session = await api(`/sessions/${state.session.id}`);
        $("copy-link").textContent = "Копировать ссылку";
        renderSession();
        updateInvite();
        await refreshLists();
        await pollSession();
      }),
    ),
  );
  window.addEventListener("beforeunload", (event) => {
    if (state.questionDirty || state.titleDirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  async function boot() {
    try {
      const network = await api("/network");
      const urls = network.addresses.map(
        (address) =>
          `${window.location.protocol}//${address}:${window.location.port || (window.location.protocol === "https:" ? "443" : "80")}`,
      );
      if (!urls.includes(window.location.origin))
        urls.push(window.location.origin);
      urls.forEach((url) => {
        const option = node("option", "", url);
        option.value = url;
        $("server-address").append(option);
      });
      $("network-status").textContent = network.addresses.length
        ? "Доступен в вашей сети"
        : "LAN-IP не настроен";
      await refreshLists();
      const wanted = Number(
        new URLSearchParams(window.location.search).get("quiz"),
      );
      const quiz =
        state.quizzes.find((item) => item.id === wanted) || state.quizzes[0];
      if (quiz) await selectQuiz(quiz.id);
      else $("welcome").hidden = false;
    } catch (error) {
      $("welcome").hidden = false;
      notice(
        error.message + " Обновите страницу для повторного подключения.",
        true,
      );
    }
  }
  boot();
})();
