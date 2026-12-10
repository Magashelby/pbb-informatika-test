(function () {
  "use strict";

  const DATA = window.QUIZ_DATA;
  if (!DATA || !Array.isArray(DATA.questions)) {
    document.body.innerHTML =
      '<div style="padding:40px;font-family:sans-serif">Қате: data/questions.js жүктелмеді.</div>';
    return;
  }

  const QUESTIONS = DATA.questions;
  const BLOCKS = DATA.blocks;
  const Q_BY_ID = new Map(QUESTIONS.map((q) => [q.id, q]));
  const BLOCK_BY_ID = new Map(BLOCKS.map((b) => [b.id, b]));
  const STORAGE_KEY = "pbb_informatika_state_v1";
  const OPT_LETTERS = ["A", "B", "C", "D"];

  // =========================================================================
  // Persistent State
  // =========================================================================
  function defaultState() {
    return {
      theme: "light",
      shuffleOptions: false,
      solved: {},       // { [qId]: "correct" | "wrong" }
      mistakes: [],     // number[]
      bookmarks: [],    // number[]
      history: [],      // { title, mode, correct, total, percent, elapsedSec, date }[]
      activeSession: null,
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return Object.assign(defaultState(), parsed);
    } catch {
      return defaultState();
    }
  }

  const state = loadState();
  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
  }

  // Runtime UI state
  let currentView = "home";
  let timerInterval = null;
  let contextCollapsed = false;
  let reviewFilter = "all";
  let bankFilter = "all";
  let bankSearch = "";
  let bankPage = 1;
  const BANK_PAGE_SIZE = 25;

  // =========================================================================
  // DOM Helpers & Safe Rendering
  // =========================================================================
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatInlineText(str) {
    // Safely escape HTML first, then render `inline code` chips
    const escaped = escapeHtml(str);
    return escaped.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
  }

  function renderTableHtml(tbl) {
    if (!tbl || !tbl.headers) return "";
    const ths = tbl.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("");
    const trs = tbl.rows
      .map(
        (r) =>
          `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`
      )
      .join("");
    return `<div class="data-table-wrap"><table class="data-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
  }

  function renderImageHtml(src, alt) {
    return `<div class="media-img-wrap" data-zoom-src="${escapeHtml(src)}" title="Үлкейту үшін басыңыз"><img src="${escapeHtml(src)}" alt="${escapeHtml(alt || "Сұрақ суреті")}" loading="lazy" /><span class="media-img-hint">Үлкейту үшін басыңыз</span></div>`;
  }

  function renderQuestionMediaHtml(q) {
    const parts = [];
    if (q.code) {
      parts.push(`<pre class="code-box"><code>${escapeHtml(q.code)}</code></pre>`);
    }
    if (q.table) {
      parts.push(renderTableHtml(q.table));
    }
    if (q.images && q.images.length) {
      q.images.forEach((src) => {
        parts.push(renderImageHtml(src, `№${q.id} сұраққа сурет`));
      });
    }
    return parts.join("");
  }

  function renderBlockContentHtml(block) {
    return block.content
      .map((item) => {
        if (item.type === "text") {
          return `<p>${formatInlineText(item.text)}</p>`;
        }
        if (item.type === "code") {
          return `<pre class="code-box"><code>${escapeHtml(item.text)}</code></pre>`;
        }
        if (item.type === "image") {
          return renderImageHtml(item.src, block.title);
        }
        return "";
      })
      .join("");
  }

  function renderOptionContentHtml(opt) {
    if (opt.image) {
      return `<span class="option-img-box"><img src="${escapeHtml(opt.image)}" alt="${escapeHtml(opt.key)} нұсқасы" /></span>`;
    }
    if (opt.table) {
      return renderTableHtml(opt.table);
    }
    if (opt.isCode) {
      return `<pre class="option-code">${escapeHtml(opt.text)}</pre>`;
    }
    return `<span>${formatInlineText(opt.text)}</span>`;
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  // =========================================================================
  // Theme & Navigation
  // =========================================================================
  function applyTheme() {
    document.documentElement.setAttribute("data-theme", state.theme);
    const isDark = state.theme === "dark";
    $("themeIconSun").toggleAttribute("hidden", !isDark);
    $("themeIconMoon").toggleAttribute("hidden", isDark);
  }

  function switchView(viewName) {
    currentView = viewName;
    document.querySelectorAll(".view").forEach((el) => {
      el.classList.toggle("is-active", el.id === `view-${viewName}`);
    });
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.view === viewName);
    });
    if (viewName === "home") {
      pauseTimer();
      renderHome();
    } else if (viewName === "quiz") {
      if (state.activeSession) {
        renderActiveSession();
        if (!state.activeSession.finished) resumeTimerIfNeeded();
      }
    } else if (viewName === "bank") {
      pauseTimer();
      renderBank();
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // =========================================================================
  // VIEW 1: HOME RENDERING
  // =========================================================================
  function renderHome() {
    const solvedIds = Object.keys(state.solved);
    const totalSolved = solvedIds.length;
    const correctCount = solvedIds.filter((id) => state.solved[id] === "correct").length;
    const accuracy = totalSolved > 0 ? Math.round((correctCount / totalSolved) * 100) : null;

    $("topbarMasteryText").textContent = `${totalSolved} / ${QUESTIONS.length}`;
    $("statSolvedFrac").textContent = `${totalSolved} / ${QUESTIONS.length}`;
    $("statSolvedBar").style.width = `${((totalSolved / QUESTIONS.length) * 100).toFixed(1)}%`;
    $("statAccuracy").textContent = accuracy === null ? "—" : `${accuracy}%`;
    $("statCorrect").textContent = String(correctCount);
    $("statMistakes").textContent = String(state.mistakes.length);
    $("statBookmarks").textContent = String(state.bookmarks.length);
    $("statExamsCount").textContent = String(state.history.length);

    $("reviewModeMeta").textContent = `${state.mistakes.length} қате · ${state.bookmarks.length} таңдаулы`;
    $("mistakesBtnCount").textContent = String(state.mistakes.length);
    $("bookmarksBtnCount").textContent = String(state.bookmarks.length);
    $("startMistakesBtn").disabled = state.mistakes.length === 0;
    $("startBookmarksBtn").disabled = state.bookmarks.length === 0;
    $("shuffleOptionsToggle").checked = Boolean(state.shuffleOptions);

    // Resume banner & active tab
    const sess = state.activeSession;
    const hasActive = Boolean(sess && !sess.finished);
    $("resumeBanner").hidden = !hasActive;
    $("navQuizTab").hidden = !sess;
    if (hasActive) {
      const answered = Object.keys(sess.answers).length;
      $("resumeTitle").textContent = sess.title;
      $("resumeMeta").textContent = `${answered} / ${sess.questionIds.length} сұраққа жауап берілді`;
    }

    // Recent History
    const histBox = $("examHistoryBox");
    const histList = $("examHistoryList");
    if (state.history.length > 0) {
      histBox.hidden = false;
      histList.innerHTML = state.history
        .slice(0, 6)
        .map(
          (h) => `
          <li>
            <span>${escapeHtml(h.title)}</span>
            <span class="history-score ${h.percent >= 70 ? "text-correct" : "text-wrong"}">${h.correct}/${h.total} (${h.percent}%)</span>
          </li>`
        )
        .join("");
    } else {
      histBox.hidden = true;
    }

    // Part I range pills (1-50, 51-100, ..., 351-404)
    const ranges = [
      [1, 50], [51, 100], [101, 150], [151, 200],
      [201, 250], [251, 300], [301, 350], [351, 404],
    ];
    $("rangePills").innerHTML = ranges
      .map(
        ([a, b]) =>
          `<button class="range-pill" type="button" data-range-from="${a}" data-range-to="${b}">${a}–${b}</button>`
      )
      .join("");

    // Part II 20 Context Blocks Grid
    $("homeBlocksGrid").innerHTML = BLOCKS.map((blk) => {
      const firstQ = blk.questionIds[0];
      const lastQ = blk.questionIds[blk.questionIds.length - 1];
      const solvedInBlk = blk.questionIds.filter((id) => state.solved[id] === "correct").length;
      const shortLabel = blk.shortTitle.length > 68 ? blk.shortTitle.slice(0, 68) + "…" : blk.shortTitle;
      return `
        <button class="block-item" type="button" data-block-id="${blk.id}">
          <div class="block-item-left">
            <span class="block-item-num">Блок ${blk.id}</span>
            <span class="block-item-title">${escapeHtml(shortLabel)}</span>
            <span class="block-item-range">№${firstQ}–${lastQ} · ${blk.questionIds.length} сұрақ</span>
          </div>
          <span class="block-item-badge">${solvedInBlk}/${blk.questionIds.length}</span>
        </button>`;
    }).join("");
  }

  // =========================================================================
  // Session Creation & Timer
  // =========================================================================
  function startSession({ mode, title, questionIds, timeLimitSec = null }) {
    if (!questionIds || !questionIds.length) return;
    const optionOrders = {};
    questionIds.forEach((qid) => {
      const base = [0, 1, 2, 3];
      optionOrders[qid] = state.shuffleOptions ? shuffleArray(base) : base;
    });

    state.activeSession = {
      mode, // "exam" | "practice"
      title,
      questionIds,
      optionOrders,
      currentIndex: 0,
      answers: {},    // { [qId]: originalOptionIndex (0..3) }
      revealed: {},   // { [qId]: true } (for "Жауапты көрсету" in practice)
      flagged: {},    // { [qId]: true }
      timeLimitSec,
      elapsedSec: 0,
      finished: false,
      startedAt: Date.now(),
    };
    contextCollapsed = false;
    reviewFilter = "all";
    saveState();
    $("navQuizTab").hidden = false;
    switchView("quiz");
  }

  function startExamSimulation() {
    // Authentic PBB mix: 2 complete Part II blocks + remaining Part I closed questions = 50 total
    const shuffledBlocks = shuffleArray(BLOCKS);
    const chosenBlocks = shuffledBlocks.slice(0, 2);
    const part2Ids = chosenBlocks.flatMap((b) => b.questionIds);
    const neededPart1 = 50 - part2Ids.length;
    const part1Pool = QUESTIONS.filter((q) => q.part === 1).map((q) => q.id);
    const chosenPart1 = shuffleArray(part1Pool).slice(0, neededPart1);
    const allIds = chosenPart1.concat(part2Ids);

    startSession({
      mode: "exam",
      title: `ПББ емтихан (${allIds.length} сұрақ)`,
      questionIds: allIds,
      timeLimitSec: 70 * 60, // 70 minutes
    });
  }

  function pauseTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function resumeTimerIfNeeded() {
    pauseTimer();
    const sess = state.activeSession;
    if (!sess || sess.finished) return;
    timerInterval = setInterval(() => {
      if (!state.activeSession || state.activeSession.finished || currentView !== "quiz") {
        pauseTimer();
        return;
      }
      state.activeSession.elapsedSec += 1;
      updateTimerDisplay();
      if (state.activeSession.elapsedSec % 5 === 0) {
        saveState();
      }
      if (
        state.activeSession.timeLimitSec &&
        state.activeSession.elapsedSec >= state.activeSession.timeLimitSec
      ) {
        finishCurrentSession(true);
      }
    }, 1000);
  }

  function updateTimerDisplay() {
    const sess = state.activeSession;
    const timerEl = $("sessionTimer");
    if (!sess || sess.finished) {
      timerEl.hidden = true;
      return;
    }
    if (sess.timeLimitSec) {
      const rem = Math.max(0, sess.timeLimitSec - sess.elapsedSec);
      timerEl.hidden = false;
      timerEl.textContent = formatDuration(rem);
      timerEl.classList.toggle("is-urgent", rem <= 300);
    } else {
      timerEl.hidden = false;
      timerEl.textContent = formatDuration(sess.elapsedSec);
      timerEl.classList.remove("is-urgent");
    }
  }

  // =========================================================================
  // VIEW 2: ACTIVE QUIZ RENDERING & INTERACTION
  // =========================================================================
  function renderActiveSession() {
    const sess = state.activeSession;
    if (!sess) {
      switchView("home");
      return;
    }

    if (sess.finished) {
      $("quizWorkspace").hidden = true;
      $("resultsPanel").hidden = false;
      $("finishQuizBtn").hidden = true;
      $("mobilePaletteBtn").hidden = true;
      $("sessionTimer").hidden = true;
      $("sessionModePill").textContent = sess.mode === "exam" ? "Емтихан" : "Жаттығу";
      $("sessionTitle").textContent = sess.title;
      $("sessionCounter").textContent = `${sess.questionIds.length} / ${sess.questionIds.length}`;
      $("sessionMiniFill").style.width = "100%";
      renderResultsPanel();
      return;
    }

    $("quizWorkspace").hidden = false;
    $("resultsPanel").hidden = true;
    $("finishQuizBtn").hidden = false;
    $("mobilePaletteBtn").hidden = false;

    const total = sess.questionIds.length;
    const idx = sess.currentIndex;
    const qid = sess.questionIds[idx];
    const q = Q_BY_ID.get(qid);

    // Subbar
    $("sessionModePill").textContent = sess.mode === "exam" ? "Емтихан" : "Жаттығу";
    $("sessionTitle").textContent = sess.title;
    $("sessionCounter").textContent = `${idx + 1} / ${total}`;
    const answeredCount = Object.keys(sess.answers).length;
    $("mobileAnsweredCount").textContent = `${answeredCount}/${total}`;
    $("sessionMiniFill").style.width = `${(((idx + 1) / total) * 100).toFixed(1)}%`;
    updateTimerDisplay();

    // Context Panel (for Part II)
    const ctxPanel = $("contextPanel");
    if (q.blockId && BLOCK_BY_ID.has(q.blockId)) {
      const blk = BLOCK_BY_ID.get(q.blockId);
      ctxPanel.hidden = false;
      $("contextBadge").textContent = `2-бөлім · Блок ${blk.id} (№${blk.questionIds[0]}–${blk.questionIds[blk.questionIds.length - 1]})`;
      $("contextTitle").textContent = blk.shortTitle;
      $("contextBody").innerHTML = renderBlockContentHtml(blk);
      $("contextBody").hidden = contextCollapsed;
      $("toggleContextBtn").textContent = contextCollapsed ? "Мәтінді ашу" : "Жасыру";
    } else {
      ctxPanel.hidden = true;
    }

    // Question Meta
    $("qNumBadge").textContent = `№${q.id}`;
    $("qPartLabel").textContent =
      q.part === 1
        ? `1-бөлім · Жабық сұрақ · ${q.page}-бет`
        : `2-бөлім · Блок ${q.blockId} · ${q.page}-бет`;

    const isFlagged = Boolean(sess.flagged[qid]);
    const flagBtn = $("flagQuestionBtn");
    flagBtn.classList.toggle("btn-flag-active", isFlagged);
    flagBtn.textContent = isFlagged ? "Белгіленді" : "Белгілеу";

    const isBookmarked = state.bookmarks.includes(qid);
    const bmBtn = $("bookmarkQuestionBtn");
    bmBtn.classList.toggle("btn-flag-active", isBookmarked);
    $("bookmarkStar").textContent = isBookmarked ? "★" : "☆";

    // Question Stem & Media
    const stemParas = q.question.split("\n");
    $("questionStem").innerHTML = stemParas
      .map((line) => `<p>${formatInlineText(line)}</p>`)
      .join("");
    $("questionMedia").innerHTML = renderQuestionMediaHtml(q);

    // Options
    const order = sess.optionOrders[qid] || [0, 1, 2, 3];
    const pickedOrigIdx = sess.answers[qid];
    const hasAnswered = pickedOrigIdx !== undefined;
    const isRevealed =
      sess.mode === "practice" && (hasAnswered || Boolean(sess.revealed[qid]));

    const hasOptImages = q.options.some((o) => Boolean(o.image));
    const optListEl = $("optionsList");
    optListEl.classList.toggle("is-image-grid", hasOptImages);

    optListEl.innerHTML = order
      .map((origIdx, dispIdx) => {
        const opt = q.options[origIdx];
        const dispLetter = OPT_LETTERS[dispIdx];
        const classes = ["option-btn"];
        let statusIcon = "";

        if (isRevealed) {
          if (origIdx === q.correctIndex) {
            classes.push("is-correct");
            statusIcon = "✓";
          } else if (hasAnswered && origIdx === pickedOrigIdx) {
            classes.push("is-wrong");
            statusIcon = "✕";
          }
        } else if (hasAnswered && origIdx === pickedOrigIdx) {
          classes.push("is-selected");
        }

        const disabledAttr = isRevealed ? "disabled" : "";
        return `
          <button
            type="button"
            class="${classes.join(" ")}"
            data-orig-idx="${origIdx}"
            role="radio"
            aria-checked="${hasAnswered && origIdx === pickedOrigIdx ? "true" : "false"}"
            ${disabledAttr}
          >
            <span class="option-key">${dispLetter}</span>
            <span class="option-content">${renderOptionContentHtml(opt)}</span>
            ${statusIcon ? `<span class="option-status-icon" aria-hidden="true">${statusIcon}</span>` : ""}
          </button>`;
      })
      .join("");

    // Feedback bar (practice mode)
    const fb = $("feedbackBar");
    if (isRevealed) {
      fb.hidden = false;
      const correctDispPos = order.indexOf(q.correctIndex);
      const correctLetter = OPT_LETTERS[correctDispPos];
      const noteHtml = q.pdfNote
        ? `<span class="feedback-note">${escapeHtml(q.pdfNote)}</span>`
        : "";

      if (hasAnswered && pickedOrigIdx === q.correctIndex) {
        fb.className = "feedback-bar is-correct";
        fb.innerHTML = `Дұрыс жауап! (${correctLetter} нұсқасы)${noteHtml}`;
      } else if (hasAnswered) {
        fb.className = "feedback-bar is-wrong";
        fb.innerHTML = `Қате. Дұрыс жауап: <strong>${correctLetter}</strong>${noteHtml}`;
      } else {
        fb.className = "feedback-bar is-info";
        fb.innerHTML = `Дұрыс жауап: <strong>${correctLetter}</strong>${noteHtml}`;
      }
    } else {
      fb.hidden = true;
    }

    // Footer controls
    $("prevQuestionBtn").disabled = idx === 0;
    const nextBtn = $("nextQuestionBtn");
    nextBtn.textContent = idx === total - 1 ? "Тестті аяқтау" : "Келесі";

    const revealBtn = $("revealAnswerBtn");
    revealBtn.hidden = !(sess.mode === "practice" && !isRevealed);

    renderPalette();
  }

  function renderPalette() {
    const sess = state.activeSession;
    if (!sess) return;
    const total = sess.questionIds.length;
    const answered = Object.keys(sess.answers).length;
    const flaggedCount = Object.keys(sess.flagged).filter((k) => sess.flagged[k]).length;

    let summaryText = `Жауап берілді: ${answered} / ${total}`;
    if (flaggedCount > 0) summaryText += ` · Белгіленген: ${flaggedCount}`;
    $("paletteSummary").textContent = summaryText;

    const grid = $("paletteGrid");
    grid.innerHTML = sess.questionIds
      .map((qid, i) => {
        const cls = ["pal-btn"];
        if (i === sess.currentIndex) cls.push("is-current");
        if (sess.flagged[qid]) cls.push("is-flagged");
        const ans = sess.answers[qid];
        if (ans !== undefined) {
          if (sess.mode === "practice") {
            const q = Q_BY_ID.get(qid);
            cls.push(ans === q.correctIndex ? "is-correct" : "is-wrong");
          } else {
            cls.push("is-answered");
          }
        }
        return `<button type="button" class="${cls.join(" ")}" data-pal-idx="${i}" title="№${qid} сұрақ">${i + 1}</button>`;
      })
      .join("");

    // Keep current button scrolled into view smoothly inside palette
    const curBtn = grid.querySelector(".is-current");
    if (curBtn) {
      curBtn.scrollIntoView({ block: "nearest" });
    }
  }

  function recordGlobalAttempt(qid, isCorrect) {
    state.solved[qid] = isCorrect ? "correct" : "wrong";
    const mIdx = state.mistakes.indexOf(qid);
    if (isCorrect) {
      if (mIdx !== -1) state.mistakes.splice(mIdx, 1);
    } else {
      if (mIdx === -1) state.mistakes.push(qid);
    }
    $("topbarMasteryText").textContent = `${Object.keys(state.solved).length} / ${QUESTIONS.length}`;
  }

  function selectOption(origIdx) {
    const sess = state.activeSession;
    if (!sess || sess.finished) return;
    const qid = sess.questionIds[sess.currentIndex];
    const q = Q_BY_ID.get(qid);

    // In practice mode, prevent changing after answered/revealed
    if (sess.mode === "practice" && (sess.answers[qid] !== undefined || sess.revealed[qid])) {
      return;
    }

    sess.answers[qid] = origIdx;
    if (sess.mode === "practice") {
      recordGlobalAttempt(qid, origIdx === q.correctIndex);
    }
    saveState();
    renderActiveSession();
  }

  function goToQuestion(newIdx) {
    const sess = state.activeSession;
    if (!sess || sess.finished) return;
    if (newIdx < 0 || newIdx >= sess.questionIds.length) return;
    sess.currentIndex = newIdx;
    saveState();
    renderActiveSession();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function finishCurrentSession(autoFromTimer = false) {
    const sess = state.activeSession;
    if (!sess || sess.finished) return;

    const total = sess.questionIds.length;
    const answered = Object.keys(sess.answers).length;
    if (!autoFromTimer && answered < total) {
      const unanswered = total - answered;
      const ok = window.confirm(
        `Әлі жауап берілмеген ${unanswered} сұрақ бар. Тестті аяқтап, нәтижені көруді қалайсыз ба?`
      );
      if (!ok) return;
    }

    pauseTimer();
    sess.finished = true;

    let correct = 0;
    sess.questionIds.forEach((qid) => {
      const q = Q_BY_ID.get(qid);
      const ans = sess.answers[qid];
      if (ans !== undefined) {
        const isOk = ans === q.correctIndex;
        if (isOk) correct += 1;
        recordGlobalAttempt(qid, isOk);
      }
    });

    const percent = Math.round((correct / total) * 100);
    state.history.unshift({
      title: sess.title,
      mode: sess.mode,
      correct,
      total,
      percent,
      elapsedSec: sess.elapsedSec,
      date: new Date().toLocaleDateString("kk-KZ"),
    });
    if (state.history.length > 20) state.history.length = 20;

    saveState();
    closeMobilePalette();
    renderActiveSession();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  // =========================================================================
  // RESULTS & REVIEW RENDERING
  // =========================================================================
  function renderResultsPanel() {
    const sess = state.activeSession;
    if (!sess) return;

    let correct = 0;
    let wrong = 0;
    let unanswered = 0;
    const wrongIds = [];

    sess.questionIds.forEach((qid) => {
      const q = Q_BY_ID.get(qid);
      const ans = sess.answers[qid];
      if (ans === undefined) {
        unanswered += 1;
      } else if (ans === q.correctIndex) {
        correct += 1;
      } else {
        wrong += 1;
        wrongIds.push(qid);
      }
    });

    const total = sess.questionIds.length;
    const percent = Math.round((correct / total) * 100);

    $("resModePill").textContent = sess.mode === "exam" ? "Емтихан нәтижесі" : "Жаттығу нәтижесі";
    $("resTitle").textContent = sess.title;
    $("resSubtitle").textContent =
      percent >= 80
        ? "Жоғары нәтиже! Дайындық деңгейіңіз өте жақсы."
        : percent >= 60
        ? "Жақсы нәтиже. Қате жіберілген сұрақтарды қайта пысықтап шығыңыз."
        : "Қате сұрақтарды талдап, қайта жаттығып көріңіз.";

    $("resPercent").textContent = `${percent}%`;
    $("resScoreFrac").textContent = `${correct} / ${total} дұрыс`;

    $("resMetrics").innerHTML = `
      <div class="metric-box"><span>Дұрыс</span><strong class="text-correct">${correct}</strong></div>
      <div class="metric-box"><span>Қате</span><strong class="text-wrong">${wrong}</strong></div>
      <div class="metric-box"><span>Жауапсыз</span><strong class="text-flag">${unanswered}</strong></div>
      <div class="metric-box"><span>Уақыт</span><strong>${formatDuration(sess.elapsedSec)}</strong></div>
    `;

    const retryBtn = $("retryWrongFromResBtn");
    retryBtn.hidden = wrongIds.length === 0;
    retryBtn.textContent = `Қате сұрақтарды қайта өту (${wrongIds.length})`;
    retryBtn.onclick = () => {
      startSession({
        mode: "practice",
        title: `Қателермен жұмыс (${wrongIds.length} сұрақ)`,
        questionIds: wrongIds,
      });
    };

    // Filter pills active state
    document.querySelectorAll("#reviewFilterPills .pill").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.rfilter === reviewFilter);
    });

    const items = [];
    sess.questionIds.forEach((qid, idx) => {
      const q = Q_BY_ID.get(qid);
      const ans = sess.answers[qid];
      const status =
        ans === undefined ? "unanswered" : ans === q.correctIndex ? "correct" : "wrong";
      if (reviewFilter !== "all" && status !== reviewFilter) return;

      const order = sess.optionOrders[qid] || [0, 1, 2, 3];
      const badgeMap = {
        correct: '<span class="review-status-badge badge-correct">Дұрыс</span>',
        wrong: '<span class="review-status-badge badge-wrong">Қате</span>',
        unanswered: '<span class="review-status-badge badge-unanswered">Жауапсыз</span>',
      };

      const blk = q.blockId ? BLOCK_BY_ID.get(q.blockId) : null;
      const blkHtml = blk
        ? `<details class="bank-context-details"><summary>Блок ${blk.id}. ${escapeHtml(blk.shortTitle)}</summary><div class="bank-context-inner">${renderBlockContentHtml(blk)}</div></details>`
        : "";

      const optsHtml = order
        .map((origIdx, dispIdx) => {
          const opt = q.options[origIdx];
          const cls = ["review-opt"];
          let mark = "";
          if (origIdx === q.correctIndex) {
            cls.push("is-correct");
            mark = " ✓";
          } else if (ans === origIdx) {
            cls.push("is-wrong-pick");
            mark = " ✕";
          }
          return `<div class="${cls.join(" ")}"><strong>${OPT_LETTERS[dispIdx]})</strong><div class="option-content">${renderOptionContentHtml(opt)}${mark}</div></div>`;
        })
        .join("");

      items.push(`
        <article class="review-item is-${status}">
          <div class="review-item-head">
            <div class="question-meta-left">
              <span class="q-num-badge">#${idx + 1} · №${q.id}</span>
              <span class="q-part-label">${q.part === 1 ? "1-бөлім" : `Блок ${q.blockId}`} · ${q.page}-бет</span>
            </div>
            ${badgeMap[status]}
          </div>
          ${blkHtml}
          <div class="question-stem">${q.question.split("\n").map((l) => `<p>${formatInlineText(l)}</p>`).join("")}</div>
          <div class="question-media">${renderQuestionMediaHtml(q)}</div>
          <div class="review-options">${optsHtml}</div>
        </article>
      `);
    });

    $("reviewList").innerHTML = items.length
      ? items.join("")
      : '<div class="empty-state">Бұл сүзгі бойынша сұрақ жоқ.</div>';
  }

  // =========================================================================
  // VIEW 3: FULL 503 QUESTION BANK
  // =========================================================================
  function getFilteredBankQuestions() {
    const query = bankSearch.trim().toLowerCase();
    return QUESTIONS.filter((q) => {
      if (bankFilter === "part1" && q.part !== 1) return false;
      if (bankFilter === "part2" && q.part !== 2) return false;
      if (
        bankFilter === "images" &&
        !(q.images && q.images.length) &&
        !q.options.some((o) => o.image) &&
        !(q.blockId && BLOCK_BY_ID.get(q.blockId).content.some((c) => c.type === "image"))
      ) {
        return false;
      }
      if (
        bankFilter === "code" &&
        !q.code &&
        !(q.blockId && BLOCK_BY_ID.get(q.blockId).content.some((c) => c.type === "code"))
      ) {
        return false;
      }
      if (bankFilter === "mistakes" && !state.mistakes.includes(q.id)) return false;
      if (bankFilter === "bookmarks" && !state.bookmarks.includes(q.id)) return false;

      if (!query) return true;
      if (String(q.id) === query || `№${q.id}` === query) return true;
      if (q.question.toLowerCase().includes(query)) return true;
      if (q.code && q.code.toLowerCase().includes(query)) return true;
      if (q.options.some((o) => o.text && o.text.toLowerCase().includes(query))) return true;
      if (q.blockId) {
        const blk = BLOCK_BY_ID.get(q.blockId);
        if (blk.title.toLowerCase().includes(query)) return true;
      }
      return false;
    });
  }

  function renderBank() {
    const list = getFilteredBankQuestions();
    const total = list.length;
    const totalPages = Math.max(1, Math.ceil(total / BANK_PAGE_SIZE));
    if (bankPage > totalPages) bankPage = totalPages;

    const start = (bankPage - 1) * BANK_PAGE_SIZE;
    const pageSlice = list.slice(start, start + BANK_PAGE_SIZE);
    const showAnswers = $("bankShowAnswersToggle").checked;

    $("bankResultCount").textContent = `${total} сұрақ табылды (${total ? `${start + 1}–${Math.min(start + BANK_PAGE_SIZE, total)}` : "0"})`;
    $("practiceFilteredBtn").disabled = total === 0;

    // Update filter pills
    document.querySelectorAll("#bankFilterPills .pill").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.bfilter === bankFilter);
    });

    // Pagination HTML
    const pagHtml =
      totalPages > 1
        ? `
          <button class="btn btn-ghost btn-xs" type="button" data-bank-page="${bankPage - 1}" ${bankPage <= 1 ? "disabled" : ""}>Алдыңғы</button>
          <span class="mode-meta">${bankPage} / ${totalPages} бет</span>
          <button class="btn btn-ghost btn-xs" type="button" data-bank-page="${bankPage + 1}" ${bankPage >= totalPages ? "disabled" : ""}>Келесі</button>
        `
        : "";
    $("bankPaginationTop").innerHTML = pagHtml;
    $("bankPaginationBottom").innerHTML = pagHtml;

    if (!pageSlice.length) {
      $("bankList").innerHTML = '<div class="empty-state">Сұраныс бойынша сұрақ табылмады.</div>';
      return;
    }

    $("bankList").innerHTML = pageSlice
      .map((q) => {
        const isBm = state.bookmarks.includes(q.id);
        const blk = q.blockId ? BLOCK_BY_ID.get(q.blockId) : null;
        const blkHtml = blk
          ? `<details class="bank-context-details"><summary>Блок ${blk.id}. ${escapeHtml(blk.shortTitle)}</summary><div class="bank-context-inner">${renderBlockContentHtml(blk)}</div></details>`
          : "";

        const optsHtml = q.options
          .map((opt, idx) => {
            const isCorrect = idx === q.correctIndex;
            const cls = showAnswers && isCorrect ? "review-opt is-correct" : "review-opt";
            const check = showAnswers && isCorrect ? " ✓" : "";
            return `<div class="${cls}"><strong>${opt.key})</strong><div class="option-content">${renderOptionContentHtml(opt)}${check}</div></div>`;
          })
          .join("");

        return `
          <article class="bank-card">
            <div class="review-item-head">
              <div class="question-meta-left">
                <span class="q-num-badge">№${q.id}</span>
                <span class="q-part-label">${q.part === 1 ? "1-бөлім" : `2-бөлім · Блок ${q.blockId}`} · ${q.page}-бет</span>
              </div>
              <button class="btn btn-ghost btn-xs ${isBm ? "btn-flag-active" : ""}" type="button" data-bank-bm="${q.id}">
                ${isBm ? "★ Таңдаулы" : "☆ Сақтау"}
              </button>
            </div>
            ${blkHtml}
            <div class="question-stem">${q.question.split("\n").map((l) => `<p>${formatInlineText(l)}</p>`).join("")}</div>
            <div class="question-media">${renderQuestionMediaHtml(q)}</div>
            <div class="review-options">${optsHtml}</div>
          </article>
        `;
      })
      .join("");
  }

  // =========================================================================
  // Lightbox & Mobile Drawer
  // =========================================================================
  function openLightbox(src) {
    $("lightboxImg").src = src;
    $("imageLightbox").hidden = false;
  }

  function closeLightbox() {
    $("imageLightbox").hidden = true;
    $("lightboxImg").src = "";
  }

  function openMobilePalette() {
    $("paletteSidebar").classList.add("is-open");
    $("drawerBackdrop").hidden = false;
  }

  function closeMobilePalette() {
    $("paletteSidebar").classList.remove("is-open");
    $("drawerBackdrop").hidden = true;
  }

  function toggleBookmark(qid) {
    const idx = state.bookmarks.indexOf(qid);
    if (idx === -1) state.bookmarks.push(qid);
    else state.bookmarks.splice(idx, 1);
    saveState();
  }

  // =========================================================================
  // Event Wiring
  // =========================================================================
  function initEvents() {
    // Topbar navigation
    $("brandHomeBtn").addEventListener("click", () => switchView("home"));
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    // Theme toggle
    $("themeToggleBtn").addEventListener("click", () => {
      state.theme = state.theme === "dark" ? "light" : "dark";
      saveState();
      applyTheme();
    });

    // Shuffle options toggle
    $("shuffleOptionsToggle").addEventListener("change", (e) => {
      state.shuffleOptions = e.target.checked;
      saveState();
    });

    // Home resume / discard
    $("resumeSessionBtn").addEventListener("click", () => switchView("quiz"));
    $("discardSessionBtn").addEventListener("click", () => {
      if (window.confirm("Аяқталмаған тестті жабуды растайсыз ба?")) {
        state.activeSession = null;
        saveState();
        renderHome();
      }
    });

    // Home mode launches
    $("startExamBtn").addEventListener("click", startExamSimulation);
    $("startAllSeqBtn").addEventListener("click", () => {
      startSession({
        mode: "practice",
        title: "Барлық 503 сұрақ (ретімен)",
        questionIds: QUESTIONS.map((q) => q.id),
      });
    });
    $("startAllMixBtn").addEventListener("click", () => {
      startSession({
        mode: "practice",
        title: "Барлық 503 сұрақ (аралас)",
        questionIds: shuffleArray(QUESTIONS.map((q) => q.id)),
      });
    });

    $("rangePills").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-range-from]");
      if (!btn) return;
      const from = Number(btn.dataset.rangeFrom);
      const to = Number(btn.dataset.rangeTo);
      const ids = QUESTIONS.filter((q) => q.id >= from && q.id <= to).map((q) => q.id);
      startSession({
        mode: "practice",
        title: `${from}–${to} сұрақтар`,
        questionIds: ids,
      });
    });

    $("startCustomRangeBtn").addEventListener("click", () => {
      let from = Math.max(1, Math.min(503, Number($("rangeFrom").value) || 1));
      let to = Math.max(1, Math.min(503, Number($("rangeTo").value) || 50));
      if (from > to) [from, to] = [to, from];
      $("rangeFrom").value = from;
      $("rangeTo").value = to;
      const ids = QUESTIONS.filter((q) => q.id >= from && q.id <= to).map((q) => q.id);
      startSession({
        mode: "practice",
        title: `${from}–${to} сұрақтар`,
        questionIds: ids,
      });
    });

    $("startMistakesBtn").addEventListener("click", () => {
      if (!state.mistakes.length) return;
      startSession({
        mode: "practice",
        title: `Қателермен жұмыс (${state.mistakes.length} сұрақ)`,
        questionIds: state.mistakes.slice(),
      });
    });

    $("startBookmarksBtn").addEventListener("click", () => {
      if (!state.bookmarks.length) return;
      startSession({
        mode: "practice",
        title: `Таңдаулы сұрақтар (${state.bookmarks.length} сұрақ)`,
        questionIds: state.bookmarks.slice(),
      });
    });

    $("startAllBlocksBtn").addEventListener("click", () => {
      const ids = BLOCKS.flatMap((b) => b.questionIds);
      startSession({
        mode: "practice",
        title: "2-бөлім: Барлық 20 мәтіндік блок (99 сұрақ)",
        questionIds: ids,
      });
    });

    $("homeBlocksGrid").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-block-id]");
      if (!btn) return;
      const blk = BLOCK_BY_ID.get(Number(btn.dataset.blockId));
      if (!blk) return;
      startSession({
        mode: "practice",
        title: `Блок ${blk.id}: ${blk.shortTitle.slice(0, 42)}`,
        questionIds: blk.questionIds.slice(),
      });
    });

    $("resetProgressBtn").addEventListener("click", () => {
      if (
        window.confirm(
          "Барлық статистика, қателер, таңдаулылар және емтихан тарихы өшіріледі. Жалғастырасыз ба?"
        )
      ) {
        const themeKeep = state.theme;
        Object.assign(state, defaultState(), { theme: themeKeep });
        saveState();
        renderHome();
      }
    });

    // Quiz workspace controls
    $("exitQuizBtn").addEventListener("click", () => switchView("home"));
    $("finishQuizBtn").addEventListener("click", () => finishCurrentSession(false));

    $("toggleContextBtn").addEventListener("click", () => {
      contextCollapsed = !contextCollapsed;
      $("contextBody").hidden = contextCollapsed;
      $("toggleContextBtn").textContent = contextCollapsed ? "Мәтінді ашу" : "Жасыру";
    });

    $("optionsList").addEventListener("click", (e) => {
      const btn = e.target.closest(".option-btn");
      if (!btn || btn.disabled) return;
      selectOption(Number(btn.dataset.origIdx));
    });

    $("flagQuestionBtn").addEventListener("click", () => {
      const sess = state.activeSession;
      if (!sess || sess.finished) return;
      const qid = sess.questionIds[sess.currentIndex];
      sess.flagged[qid] = !sess.flagged[qid];
      saveState();
      renderActiveSession();
    });

    $("bookmarkQuestionBtn").addEventListener("click", () => {
      const sess = state.activeSession;
      if (!sess || sess.finished) return;
      const qid = sess.questionIds[sess.currentIndex];
      toggleBookmark(qid);
      renderActiveSession();
    });

    $("revealAnswerBtn").addEventListener("click", () => {
      const sess = state.activeSession;
      if (!sess || sess.finished || sess.mode !== "practice") return;
      const qid = sess.questionIds[sess.currentIndex];
      sess.revealed[qid] = true;
      saveState();
      renderActiveSession();
    });

    $("prevQuestionBtn").addEventListener("click", () => {
      if (state.activeSession) goToQuestion(state.activeSession.currentIndex - 1);
    });

    $("nextQuestionBtn").addEventListener("click", () => {
      const sess = state.activeSession;
      if (!sess) return;
      if (sess.currentIndex === sess.questionIds.length - 1) {
        finishCurrentSession(false);
      } else {
        goToQuestion(sess.currentIndex + 1);
      }
    });

    $("paletteGrid").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-pal-idx]");
      if (!btn) return;
      goToQuestion(Number(btn.dataset.palIdx));
      closeMobilePalette();
    });

    // Mobile drawer
    $("mobilePaletteBtn").addEventListener("click", openMobilePalette);
    $("closePaletteBtn").addEventListener("click", closeMobilePalette);
    $("drawerBackdrop").addEventListener("click", closeMobilePalette);

    // Results panel controls
    $("reviewFilterPills").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-rfilter]");
      if (!btn) return;
      reviewFilter = btn.dataset.rfilter;
      renderResultsPanel();
    });

    $("restartSameSessionBtn").addEventListener("click", () => {
      const sess = state.activeSession;
      if (!sess) return;
      if (sess.mode === "exam") {
        startExamSimulation();
      } else {
        startSession({
          mode: sess.mode,
          title: sess.title,
          questionIds: sess.questionIds.slice(),
          timeLimitSec: sess.timeLimitSec,
        });
      }
    });

    $("resHomeBtn").addEventListener("click", () => switchView("home"));

    // Bank view controls
    $("bankSearchInput").addEventListener("input", (e) => {
      bankSearch = e.target.value;
      bankPage = 1;
      renderBank();
    });

    $("bankFilterPills").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-bfilter]");
      if (!btn) return;
      bankFilter = btn.dataset.bfilter;
      bankPage = 1;
      renderBank();
    });

    $("bankShowAnswersToggle").addEventListener("change", renderBank);

    $("practiceFilteredBtn").addEventListener("click", () => {
      const ids = getFilteredBankQuestions().map((q) => q.id);
      if (!ids.length) return;
      startSession({
        mode: "practice",
        title: `Іріктелген сұрақтар (${ids.length})`,
        questionIds: ids,
      });
    });

    [$("bankPaginationTop"), $("bankPaginationBottom")].forEach((el) => {
      el.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-bank-page]");
        if (!btn || btn.disabled) return;
        bankPage = Number(btn.dataset.bankPage);
        renderBank();
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });

    $("bankList").addEventListener("click", (e) => {
      const bmBtn = e.target.closest("[data-bank-bm]");
      if (bmBtn) {
        toggleBookmark(Number(bmBtn.dataset.bankBm));
        renderBank();
      }
    });

    // Global image zoom delegation
    document.addEventListener("click", (e) => {
      const zoomWrap = e.target.closest("[data-zoom-src]");
      if (zoomWrap) {
        openLightbox(zoomWrap.dataset.zoomSrc);
      }
    });

    $("lightboxCloseBtn").addEventListener("click", closeLightbox);
    $("imageLightbox").addEventListener("click", (e) => {
      if (e.target === $("imageLightbox")) closeLightbox();
    });

    // Keyboard shortcuts in active quiz
    document.addEventListener("keydown", (e) => {
      if (!$("imageLightbox").hidden) {
        if (e.key === "Escape") closeLightbox();
        return;
      }
      if (currentView !== "quiz") return;
      const sess = state.activeSession;
      if (!sess || sess.finished) return;
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;

      const key = e.key.toLowerCase();
      const qid = sess.questionIds[sess.currentIndex];
      const order = sess.optionOrders[qid] || [0, 1, 2, 3];

      if (key === "1" || key === "a" || key === "ф") {
        selectOption(order[0]);
      } else if (key === "2" || key === "b" || key === "и") {
        selectOption(order[1]);
      } else if (key === "3" || key === "c" || key === "с") {
        selectOption(order[2]);
      } else if (key === "4" || key === "d" || key === "в") {
        selectOption(order[3]);
      } else if (e.key === "ArrowRight") {
        if (sess.currentIndex < sess.questionIds.length - 1) {
          goToQuestion(sess.currentIndex + 1);
        }
      } else if (e.key === "ArrowLeft") {
        if (sess.currentIndex > 0) {
          goToQuestion(sess.currentIndex - 1);
        }
      } else if (key === "f") {
        toggleBookmark(qid);
        renderActiveSession();
      } else if (key === "m") {
        sess.flagged[qid] = !sess.flagged[qid];
        saveState();
        renderActiveSession();
      } else if (e.key === "Escape") {
        closeMobilePalette();
      }
    });
  }

  // Boot
  applyTheme();
  initEvents();
  renderHome();
})();
