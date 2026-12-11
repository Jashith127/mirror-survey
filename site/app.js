/* Mirror similarity survey: one call clip, four replies, rate each and pick the most alike.
   Answers are queued in localStorage and sent to the relay one by one until it confirms each,
   so a dropped connection or a closed tab never loses one. Nothing here holds any credential. */
(() => {
  "use strict";
  const CFG = window.SURVEY_CONFIG || {};
  const RELAY = (new URLSearchParams(location.search).get("relay") || CFG.relay || "").replace(/\/$/, "");
  // ?qs=<questions_version> opens an earlier question set, kept as survey-<version>.json, so someone
  // who was moved to a new set can finish the one they started. Only that link restores progress.
  const QS = /^[0-9a-f]{12}$/.test(new URLSearchParams(location.search).get("qs") || "")
    ? new URLSearchParams(location.search).get("qs") : null;
  const STATE_KEY = QS ? `mirror-survey/state/v1/${QS}` : "mirror-survey/state/v1";
  const QUEUE_KEY = "mirror-survey/queue/v1";
  const PID_KEY = "mirror-survey/participant";
  const NAME_KEY = "mirror-survey/name";
  const RATINGS = [["same", "Same movement"], ["somewhat", "Somewhat alike"], ["different", "Different"]];
  const WHY = [["path", "Path"], ["body_part", "Body part"], ["energy", "Speed or energy"],
               ["timing", "Timing"], ["whole_body", "Whole body"]];
  const LETTERS = "ABCD";
  const app = document.getElementById("app");
  let survey = null, state = null, q = null;

  // ---------- small helpers ----------
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "class") el.className = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(kid));
    return el;
  };
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() :
    "10000000-1000-4000-8000-100000000000".replace(/[018]/g, c =>
      (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)));
  // Which Mirror built the questions, written on every saved answer so answers from a page opened
  // before the switch (or an old ?qs= set) can be told apart: the survey-tuned Mirror's survey.json
  // lists its mirror_features; the earlier one scored three readings instead.
  const algorithmOf = s => (s.algo_version && s.algo_version.mirror_features ? "survey_tuned" : "three_readings");
  const shuffle = a => {
    const r = a.slice();
    for (let i = r.length - 1; i > 0; i--) {
      const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
      [r[i], r[j]] = [r[j], r[i]];
    }
    return r;
  };
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
  const device = () => (innerWidth < 700 || matchMedia("(pointer: coarse)").matches ? "phone" : "laptop");
  const clipUrl = name => `clips/${encodeURIComponent(name)}.mp4`;

  function video(name, label) {
    const v = h("video", { src: clipUrl(name), poster: `posters/${encodeURIComponent(name)}.jpg`, muted: true, loop: true, autoplay: true, playsinline: true,
                            preload: "auto", "aria-label": label, disablepictureinpicture: true });
    v.muted = true;                       // the attribute alone is not enough for autoplay on some phones
    v.addEventListener("loadeddata", () => v.play().catch(() => {}), { once: true });
    return v;
  }

  // ---------- the send queue ----------
  let flushing = false, backoff = 4000, timer = null;
  function enqueue(payload) {
    const queue = load(QUEUE_KEY, []);
    if (!queue.some(p => p.answer_id === payload.answer_id)) queue.push(payload);
    save(QUEUE_KEY, queue);
    flush();
  }
  async function flush() {
    if (flushing || !RELAY) return renderSaveState();
    flushing = true;
    let queue = load(QUEUE_KEY, []);
    while (queue.length) {
      const p = queue[0];
      let ok = false;
      try {
        const r = await fetch(`${RELAY}/answer`, { method: "POST", headers: { "Content-Type": "application/json" },
                                                   body: JSON.stringify(p) });
        ok = r.ok;                             // 200 saved, or 200 {duplicate:true}: already saved
        if (!ok && r.status === 400) {         // the relay refused the shape: keep it, but stop retrying it
          console.warn("relay refused", p.answer_id, await r.text());
          const rest = load(QUEUE_KEY, []).filter(x => x.answer_id !== p.answer_id);
          save("mirror-survey/refused/v1", [...load("mirror-survey/refused/v1", []), p]);
          save(QUEUE_KEY, rest); queue = rest; continue;
        }
      } catch { ok = false; }
      if (!ok) break;
      queue = load(QUEUE_KEY, []).filter(x => x.answer_id !== p.answer_id);
      save(QUEUE_KEY, queue);
      backoff = 4000;
    }
    flushing = false;
    if (queue.length) { clearTimeout(timer); timer = setTimeout(flush, backoff); backoff = Math.min(backoff * 2, 60000); }
    renderSaveState();
  }
  addEventListener("online", flush);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) flush(); });

  function renderSaveState() {
    const el = document.getElementById("save-state");
    if (!el) return;
    const n = load(QUEUE_KEY, []).length;
    el.textContent = !RELAY ? `Saving is not set up on this copy of the survey (${n} kept in this browser).`
      : n ? `Saving ${n} answer${n > 1 ? "s" : ""}. Please keep this page open for a moment.`
      : "All your answers are saved.";
    el.dataset.state = n ? "pending" : "done";
  }

  // ---------- session ----------
  async function assignBlock() {
    if (RELAY) {
      try {
        const ctl = new AbortController();
        setTimeout(() => ctl.abort(), 4000);
        const r = await fetch(`${RELAY}/assign`, { signal: ctl.signal });
        const { block } = await r.json();
        if (Number.isInteger(block) && block >= 0 && block < survey.blocks) return { block, by: "relay" };
      } catch { /* fall back to random */ }
    }
    return { block: crypto.getRandomValues(new Uint32Array(1))[0] % survey.blocks, by: "random" };
  }

  // Calls this device ID or this name already answered in the ?qs= question set, from the relay
  // (null if it cannot say, or on the normal link, which always asks every question).
  async function answeredBefore(name) {
    if (!RELAY || !QS) return null;
    try {
      const ctl = new AbortController();
      setTimeout(() => ctl.abort(), 6000);
      const qs = new URLSearchParams({ pid: load(PID_KEY, "") || "", name: name || "", qv: QS });
      const r = await fetch(`${RELAY}/progress?${qs}`, { signal: ctl.signal });
      if (!r.ok) return null;
      const { answered } = await r.json();
      return Array.isArray(answered) ? new Set(answered) : null;
    } catch { return null; }
  }

  // skip: calls to leave out (already answered); "Do another set" passes none, so it asks everything again
  async function newSession(skip = null) {
    let pid = load(PID_KEY, null);
    if (!pid) { pid = uuid(); save(PID_KEY, pid); }
    const { block, by } = await assignBlock();
    const ids = shuffle(survey.questions.filter(x => x.block === block && !(skip && skip.has(x.call))).map(x => x.id));
    const order = ids.map(id => ({ id, repeat_of: null }));
    const at = Math.min(CFG.repeatAt ?? 9, order.length);
    if (ids.length >= 2) order.splice(at, 0, { id: ids[1], repeat_of: 1 });     // the 2nd question comes back near the end
    const shown = order.map(o => ({ ...o, display: shuffle([0, 1, 2, 3]) }));
    // the repeat must not show the replies in the same places as the first time
    const first = shown.find(o => o.repeat_of == null && o.id === ids[1]), again = shown.find(o => o.repeat_of != null);
    if (first && again && again.display.join() === first.display.join()) again.display.push(again.display.shift());
    state = { pid, session: uuid().slice(0, 13), block, assigned_by: by, order: shown, qi: 0, finished: false,
      questions_version: survey.questions_version, started_at: new Date().toISOString() };
    save(STATE_KEY, state);
  }

  // ---------- set length, from survey.json: a block's questions plus the repeat ----------
  const setLength = n => n + (n >= 2 ? 1 : 0);
  const setSizes = () => {
    const per = Array.from({ length: survey.blocks }, (_, b) => survey.questions.filter(x => x.block === b).length);
    const sizes = per.filter(n => n > 0).map(setLength);
    return { lo: Math.min(...sizes), hi: Math.max(...sizes) };
  };
  const minutes = n => Math.max(1, Math.round(n * 55 / 60));      // about 55 s a question
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  function lengthText() {
    const { lo, hi } = setSizes();
    return lo === hi ? `${plural(lo, "short question")}, about ${plural(minutes(lo), "minute")}`
                     : `${lo} to ${hi} short questions, about ${minutes(lo)} to ${minutes(hi)} minutes`;
  }

  // ---------- screens ----------
  function screen(...kids) {
    document.querySelectorAll("video").forEach(v => { v.pause(); v.removeAttribute("src"); v.load(); });
    app.replaceChildren(...kids);
    scrollTo(0, 0);
  }

  // drop questions still ahead that were answered in another session; keep the repeat check
  function dropAnswered(skip) {
    if (!skip || !state) return;
    state.order = [...state.order.slice(0, state.qi),
      ...state.order.slice(state.qi).filter(o => o.repeat_of != null ||
        !skip.has(survey.questions.find(x => x.id === o.id)?.call))];
    save(STATE_KEY, state);
  }

  function intro() {
    const resuming = state && !state.finished && state.qi > 0;
    // show the true number left before Continue is pressed: look up what was answered elsewhere
    if (resuming && !intro.checked) {
      intro.checked = true;
      answeredBefore(load(NAME_KEY, "")).then(skip => {
        const before = state.order.length;
        dropAnswered(skip);
        if (state.order.length !== before && document.getElementById("name")) intro();
      });
    }
    const nameInput = h("input", { id: "name", type: "text", autocomplete: "name", maxlength: 80, required: true,
                                   value: load(NAME_KEY, "") || "", oninput: () => syncStart() });
    const startBtn = h("button", { class: "primary", onclick: async e => {
      const name = nameInput.value.trim();
      if (!name) return nameInput.focus();
      save(NAME_KEY, name);
      e.currentTarget.disabled = true;
      const skip = await answeredBefore(name);
      if (!resuming) await newSession(skip);
      else dropAnswered(skip);
      state.name = name; save(STATE_KEY, state);
      if (state.qi >= state.order.length) {      // nothing left: everything was answered before
        state.finished = true; save(STATE_KEY, state);
        return done();
      }
      question();
    } }, resuming ? `Continue from question ${state.qi + 1}` : "Start");
    const syncStart = () => { startBtn.disabled = !nameInput.value.trim(); };
    const sample = survey.questions[0].call;      // any real clip: shows what the survey looks like
    screen(h("div", { class: "intro-wrap" },
      h("div", { class: "clip sample" }, video(sample, "An example clip from the survey")),
      h("section", { class: "intro" },
      h("h1", {}, "Which moves look alike?"),
      h("p", { class: "lead" }, "You'll see a short dance clip at the top and four other clips under it. Pick the one that " +
        "moves most like the top clip, then say how alike it is. Judge the movement only, " +
        "not who is dancing or what they wear. There are no right answers."),
      h("ul", { class: "facts" },
        h("li", {}, resuming
          ? `${plural(state.order.length - state.qi, "question")} left of ${state.order.length}, ` +
            `about ${plural(minutes(state.order.length - state.qi), "minute")}`
          : lengthText()),
        h("li", {}, "Clips loop on their own, with no sound"),
        h("li", {}, "Each answer is saved as you go: stop any time and continue later on this device")),
      h("div", { class: "field" },
        h("label", { for: "name" }, "Your name"),
        nameInput),
      startBtn)));
    syncStart();
  }

  function question() {
    const slot = state.order[state.qi];
    const src = survey.questions.find(x => x.id === slot.id);
    const shown = slot.display.map((k, pos) => ({ ...src.shown[k], display_pos: pos, letter: LETTERS[pos] }));
    q = { slot, src, shown, ratings: {}, choice: null, why: new Set(), replays: [], t0: performance.now() };
    const total = state.order.length;

    const callVid = video(src.call, "Top clip");
    const replyVids = [];
    const restartWith = (v, clip) => {
      for (const x of [callVid, v]) { x.currentTime = 0; x.play().catch(() => {}); }
      q.replays.push(clip);
    };

    const nextBtn = h("button", { class: "primary", disabled: true, onclick: next }, total === state.qi + 1 ? "Finish" : "Next");
    const hint = h("p", { class: "hint", id: "next-hint" });
    nextBtn.setAttribute("aria-describedby", "next-hint");
    const whyBox = h("div", { class: "why", hidden: true });
    const note = h("textarea", { id: "q-note", maxlength: 1000, rows: 3 });

    const refresh = () => {
      const ready = q.choice && q.ratings[q.choice];
      nextBtn.disabled = !ready;
      hint.textContent = ready ? "" : !q.choice ? "Pick the clip that is most alike."
        : "Now say how alike it is.";
      // the rating is shown, and can be answered, only on the clip picked as most alike
      document.querySelectorAll(".reply").forEach(c => { c.querySelector(".rating").hidden = c.dataset.clip !== q.choice; });
      cards.forEach(c => c.classList.toggle("chosen", c.dataset.clip === q.choice));
      whyBox.hidden = !q.choice;
      if (q.choice) whyBox.querySelector("h2").textContent =
        `What made ${shown.find(s => s.clip === q.choice).letter} look alike? (optional)`;
    };

    const cards = shown.map(s => {
      const v = video(s.clip, `Clip ${s.letter}`);
      replyVids.push(v);
      const name = `rate-${s.letter}`;
      const radios = RATINGS.map(([val, label]) => h("label", { class: "seg" },
        h("input", { type: "radio", name, value: val, onchange: () => { q.ratings[s.clip] = val; refresh(); } }),
        h("span", {}, label)));
      const pick = h("button", { class: "pick", type: "button", "aria-pressed": "false", onclick: () => {
        if (q.choice !== s.clip) {                     // a new pick: its rating starts empty
          q.ratings = {};
          document.querySelectorAll(".rating input").forEach(i => { i.checked = false; });
        }
        q.choice = s.clip;
        document.querySelectorAll(".pick").forEach(b => b.setAttribute("aria-pressed", String(b === pick)));
        refresh();
      } }, "Most alike");
      return h("article", { class: "reply", "data-clip": s.clip },
        h("button", { class: "clip", type: "button", "aria-label": `Play clip ${s.letter} and the top clip together from the start`,
                      onclick: () => restartWith(v, s.clip) }, v, h("span", { class: "letter" }, s.letter)),
        pick,
        h("fieldset", { class: "rating", hidden: true }, h("legend", {}, `How alike is ${s.letter} to the top clip?`),
          h("div", { class: "segs" }, radios)));
    });

    whyBox.append(h("h2", {}),
      h("div", { class: "chips" }, WHY.map(([val, label]) => h("button", { class: "chip", type: "button", "aria-pressed": "false",
        onclick: e => { const b = e.currentTarget; q.why.has(val) ? q.why.delete(val) : q.why.add(val);
                        b.setAttribute("aria-pressed", String(q.why.has(val))); } }, label))));

    function next() {
      const ms = Math.round(performance.now() - q.t0);
      const control = shown.find(s => s.slot_kind === "control");
      const flags = [];
      if (ms < (CFG.tooFastMs ?? 8000)) flags.push("too_fast");
      if (control && q.choice === control.clip) flags.push("control_picked");
      if (control && q.ratings[control.clip] === "same") flags.push("control_rated_same");
      enqueue({
        kind: "answer", answer_id: `${state.session}-${String(state.qi).padStart(2, "0")}`,
        name: state.name || load(NAME_KEY, ""),
        participant_id: state.pid, session_id: state.session, block: state.block, assigned_by: state.assigned_by,
        q_index: state.qi, total_questions: total, is_repeat: slot.repeat_of != null, repeat_of: slot.repeat_of,
        call: src.call, shown: shown.map(({ letter, ...rest }) => rest), choice: q.choice, ratings: q.ratings,
        why_chips: [...q.why], note: note.value.trim().slice(0, 1000), ms_on_question: ms,
        synced_replays: q.replays, flags, algorithm: algorithmOf(survey), algo_version: survey.algo_version,
        questions_version: survey.questions_version, device: device(), client_time: new Date().toISOString(),
      });
      state.qi += 1;
      save(STATE_KEY, state);
      state.qi >= total ? finalNote() : question();
    }

    screen(
      h("header", { class: "top" },
        h("p", { class: "count" }, `Question ${state.qi + 1} of ${total}`),
        h("div", { class: "bar", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": total, "aria-valuenow": state.qi + 1,
                   "aria-label": "Progress" }, h("span", { style: `width:${(100 * (state.qi + 1) / total).toFixed(1)}%` }))),
      h("div", { class: "layout" },
        h("section", { class: "call" },
          h("h1", {}, "Which clip moves most like the top one?"),
          h("div", { class: "clip" }, callVid, h("span", { class: "letter" }, "Top")),
          h("p", { class: "tip" }, "Tap any clip to play it from the start together with this one.")),
        h("section", { class: "replies", "aria-label": "The four clips to compare" }, cards),
        h("section", { class: "finish" },
          whyBox,
          h("details", { class: "note" }, h("summary", {}, "Add a note (optional)"),
            h("label", { for: "q-note", class: "sr" }, "Note about this question"), note),
          ),
        // always on screen: a bar fixed to the bottom of the window
        h("div", { class: "actions" }, h("div", { class: "actions-in" }, h("div", { class: "actions-col" }, hint, nextBtn)))));
    refresh();
  }

  function finalNote() {
    const note = h("textarea", { id: "final-note", maxlength: 2000, rows: 5 });
    screen(h("section", { class: "intro" },
      h("h1", {}, "Anything else?"),
      h("p", { class: "lead" }, "Optional: anything about how you judged the clips, or about the survey itself."),
      h("label", { for: "final-note", class: "sr" }, "Final note"), note,
      h("button", { class: "primary", onclick: () => {
        const text = note.value.trim().slice(0, 2000);
        if (text) enqueue({ kind: "final_note", answer_id: `${state.session}-final`,
          name: state.name || load(NAME_KEY, ""), participant_id: state.pid,
          session_id: state.session, block: state.block, note: text, algorithm: algorithmOf(survey), algo_version: survey.algo_version,
          questions_version: survey.questions_version, device: device(), client_time: new Date().toISOString() });
        state.finished = true; save(STATE_KEY, state);
        done();
      } }, "Send")));
  }

  function done() {
    screen(h("section", { class: "intro" },
      h("h1", {}, "Thank you"),
      h("p", { class: "lead" }, "Your answers help the app learn which movements people see as alike."),
      h("p", { id: "save-state", class: "save" }),
      h("button", { class: "secondary", onclick: async () => {
        await newSession(); state.name = load(NAME_KEY, ""); save(STATE_KEY, state); question(); } }, (() => { const { lo, hi } = setSizes();
          return `Do another set (${lo === hi ? lo : `${lo} to ${hi}`} questions)`; })())));
    flush();
  }

  // ---------- start ----------
  fetch(QS ? `survey-${QS}.json` : "survey.json", { cache: "no-cache" }).then(r => r.json()).then(data => {
    survey = data;
    state = load(STATE_KEY, null);
    // a new questions file (algorithm changed) starts a fresh session; the participant ID is kept
    if (state && state.questions_version !== survey.questions_version) state = null;
    state && state.finished ? done() : intro();
    // answers the relay once refused (it stopped at question 31 until 2026-12-10) go back in the queue
    const refused = load("mirror-survey/refused/v1", []);
    if (refused.length) {
      const queue = load(QUEUE_KEY, []);
      save(QUEUE_KEY, [...queue, ...refused.filter(p => !queue.some(q => q.answer_id === p.answer_id))]);
      save("mirror-survey/refused/v1", []);
    }
    flush();
  }).catch(() => screen(h("section", { class: "intro" }, h("h1", {}, "The survey could not load"),
    h("p", { class: "lead" }, "Check your connection and reload the page."))));
})();
