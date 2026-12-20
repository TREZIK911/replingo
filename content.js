// Voice Translator — runs on web pages.
// Right-click "Translate & explain" opens a card:
//   their message (with its own voice) on top, your translation (with your voice) below,
//   and a reply box: speak or type in ANY language, get the reply in THEIR language.
// A small mic button next to text boxes does the same reply trick in place.
// Everything is drawn inside a Shadow DOM so websites can't break its look.

(() => {
  if (window.__voiceTranslatorLoaded) return;
  window.__voiceTranslatorLoaded = true;

  let lastSource = null; // { code, name } of the last translated message (default reply language)
  let lastEditable = null; // the last text box the user clicked (to put the reply in)

  // ---------- helpers ----------
  const ask = (msg) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => resolve(res || { ok: false, error: "Extension was updated. Reload the page." }));
      } catch {
        resolve({ ok: false, error: "Extension was updated. Reload the page." });
      }
    });

  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    for (const c of children) if (c != null) node.append(c);
    return node;
  };

  function speechCodeFor(code) {
    const c = String(code || "").toLowerCase();
    const hit = VT_LANGUAGES.find((l) => l.id === c) || VT_LANGUAGES.find((l) => c.startsWith(l.id));
    return hit ? hit.speech : c || "en-US";
  }

  // ---------- reading aloud ----------
  function loadVoices() {
    return new Promise((resolve) => {
      if (!("speechSynthesis" in window)) return resolve([]);
      const now = speechSynthesis.getVoices();
      if (now.length) return resolve(now);
      const done = () => resolve(speechSynthesis.getVoices());
      speechSynthesis.addEventListener("voiceschanged", done, { once: true });
      setTimeout(done, 1500);
    });
  }
  if ("speechSynthesis" in window) speechSynthesis.getVoices();

  // Gemini audio (raw 16-bit PCM) -> WAV. Cuts the noisy tail and fades out, so it ends cleanly.
  function pcmToWav(base64, mime) {
    const rate = Number((/rate=(\d+)/.exec(mime) || [])[1]) || 24000;
    const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
    const samples = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
    let last = samples.length - 1;
    while (last > 0 && Math.abs(samples[last]) < 700) last--;
    const end = Math.min(samples.length, last + Math.round(rate * 0.06));
    const out = samples.slice(0, end);
    const fade = Math.min(out.length, Math.round(rate * 0.05));
    for (let i = 0; i < fade; i++) out[out.length - 1 - i] = Math.round(out[out.length - 1 - i] * (i / fade));
    const pcm = new Uint8Array(out.buffer);
    const buf = new ArrayBuffer(44 + pcm.length);
    const v = new DataView(buf);
    const w = (o, s) => [...s].forEach((ch, k) => v.setUint8(o + k, ch.charCodeAt(0)));
    w(0, "RIFF"); v.setUint32(4, 36 + pcm.length, true); w(8, "WAVE"); w(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, "data"); v.setUint32(40, pcm.length, true);
    new Uint8Array(buf, 44).set(pcm);
    return new Blob([buf], { type: "audio/wav" });
  }

  let player = null;
  function stopSpeaking() {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    if (player) {
      player.pause();
      URL.revokeObjectURL(player.src);
      player = null;
    }
  }

  /** The computer's own voice if it has one for this language (Google voices first), else a Gemini voice. */
  async function speak(text, lang, rate, button) {
    if (!text) return;
    stopSpeaking();
    const voices = await loadVoices();
    const prefix = lang.split("-")[0].toLowerCase();
    const same = voices.filter((v) => v.lang.toLowerCase() === lang.toLowerCase() || v.lang.toLowerCase().startsWith(prefix));
    if (same.length) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang;
      u.rate = rate || 1;
      u.voice = same.find((v) => /google/i.test(v.name)) || same[0];
      speechSynthesis.speak(u);
      return;
    }
    const label = button ? button.textContent : "";
    if (button) {
      button.disabled = true;
      button.textContent = "…";
    }
    const res = await ask({ type: "vt-tts", text });
    if (button) {
      button.disabled = false;
      button.textContent = label;
      button.title = res.ok ? "" : res.error || "";
    }
    if (!res.ok) return;
    player = new Audio(URL.createObjectURL(pcmToWav(res.audio, res.mime)));
    player.playbackRate = rate || 1;
    void player.play();
  }

  // ---------- putting text into the page ----------
  const isEditable = (t) => {
    if (!(t instanceof HTMLElement)) return false;
    if (t.isContentEditable) return true;
    if (t instanceof HTMLTextAreaElement) return !t.readOnly && !t.disabled;
    if (t instanceof HTMLInputElement) {
      const type = (t.type || "text").toLowerCase();
      return ["text", "search", "email", "url", ""].includes(type) && !t.readOnly && !t.disabled;
    }
    return false;
  };

  function insertText(target, text) {
    target.focus();
    // insertText keeps React/Vue apps (Fiverr, Eldorado, WhatsApp Web…) in sync and supports undo.
    if (document.execCommand("insertText", false, text)) return;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      const start = target.selectionStart ?? target.value.length;
      const end = target.selectionEnd ?? target.value.length;
      setter.call(target, target.value.slice(0, start) + text + target.value.slice(end));
      target.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      target.textContent += text;
    }
  }

  // ---------- voice typing (speech to text) ----------
  /** Starts listening. onText(fullText) is called while speaking. Returns stop(). */
  function listen(lang, onText, onStatus) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      onStatus("Voice typing works in Google Chrome.");
      return () => {};
    }
    let finalText = "";
    const rec = new SR();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (ev) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finalText += r[0].transcript + " ";
        else interim += r[0].transcript;
      }
      onText((finalText + interim).trim());
    };
    rec.onerror = (ev) =>
      onStatus(ev.error === "not-allowed" ? "Microphone blocked. Allow the mic for this site." : "Could not hear you. Try again.");
    try {
      rec.start();
      onStatus("listening");
    } catch {
      onStatus("Could not start the microphone.");
    }
    return () => {
      try {
        rec.stop();
      } catch {}
    };
  }

  // ---------- shared shadow root ----------
  const host = el("div", { id: "voice-translator-root" });
  host.style.cssText = "all: initial; position: fixed; inset: 0 auto auto 0; z-index: 2147483647;";
  const root = host.attachShadow({ mode: "open" });
  root.append(
    el(
      "style",
      {},
      `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "Segoe UI", system-ui, sans-serif; }
      .card { position: fixed; width: 360px; max-width: calc(100vw - 16px); background: #12102b; color: #e8e6f5;
        border: 1px solid rgba(255,255,255,.14); border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,.45);
        overflow: hidden; font-size: 14px; line-height: 1.45; }
      .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px;
        background: linear-gradient(90deg, #1e1b4b, #5b21b6); font-size: 12px; font-weight: 600; }
      .body { padding: 10px 12px; max-height: 70vh; overflow-y: auto; }
      .sec { padding: 8px 0; }
      .sec + .sec { border-top: 1px solid rgba(255,255,255,.08); }
      .bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
      .label { font-size: 11px; text-transform: uppercase; letter-spacing: .4px; color: #a5a1d6; margin: 0; }
      .orig { margin: 0; white-space: pre-wrap; word-wrap: break-word; color: #cfcbef; max-height: 96px; overflow-y: auto; }
      .tr { margin: 0; white-space: pre-wrap; word-wrap: break-word; font-size: 15px; font-weight: 600; color: #fff; }
      .meaning { margin: 6px 0 0; color: #b9b4e3; font-size: 12.5px; font-style: italic; }
      button { cursor: pointer; border: 0; border-radius: 8px; padding: 5px 10px; font-size: 12px; font-weight: 600;
        background: rgba(255,255,255,.1); color: #fff; white-space: nowrap; }
      button:hover { background: rgba(255,255,255,.2); }
      button:disabled { opacity: .55; cursor: default; }
      button.primary { background: #7c3aed; }
      button.primary:hover { background: #6d28d9; }
      button.rec { background: #dc2626; }
      button.x { background: transparent; padding: 2px 6px; font-size: 14px; }
      textarea { width: 100%; min-height: 54px; resize: vertical; border-radius: 8px; border: 1px solid rgba(255,255,255,.18);
        background: #1b1840; color: #fff; padding: 8px; font-size: 13px; outline: none; }
      textarea:focus { border-color: #8b5cf6; }
      .row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
      .out { margin-top: 8px; padding: 8px; border-radius: 8px; background: rgba(124,58,237,.18); border: 1px solid rgba(139,92,246,.4);
        white-space: pre-wrap; word-wrap: break-word; color: #fff; }
      .status { font-size: 12px; color: #a5a1d6; margin: 6px 0 0; min-height: 0; }
      .error { color: #fca5a5; }
      .spin { display: inline-block; width: 13px; height: 13px; border: 2px solid rgba(255,255,255,.25);
        border-top-color: #fff; border-radius: 50%; animation: s .8s linear infinite; vertical-align: -2px; margin-right: 6px; }
      @keyframes s { to { transform: rotate(360deg); } }
      .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #ef4444; margin-right: 6px;
        animation: p 1s ease-in-out infinite; }
      @keyframes p { 50% { opacity: .3; } }
      .mic { position: fixed; width: 30px; height: 30px; border-radius: 50%; display: flex; align-items: center;
        justify-content: center; padding: 0; background: #7c3aed; box-shadow: 0 4px 14px rgba(0,0,0,.35); font-size: 15px; }
      .mic:hover { background: #6d28d9; }
      select { background: #1f1b45; color: #fff; border: 1px solid rgba(255,255,255,.2); border-radius: 6px; padding: 3px 6px; font-size: 12px; }
    `,
    ),
  );
  document.documentElement.append(host);

  function place(node, rect, width, gap = 8) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(Math.max(8, rect.left), vw - width - 8);
    let top = rect.bottom + gap;
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
    requestAnimationFrame(() => {
      const h = node.offsetHeight;
      if (top + h > vh - 8) top = Math.max(8, Math.min(rect.top - h - gap, vh - h - 8));
      node.style.top = `${top}px`;
    });
  }

  // ---------- reply box (used in the card and by the text-box mic) ----------
  async function buildReplySection(target, onDone) {
    const res = await ask({ type: "vt-settings" });
    const s = res.ok ? res.settings : { myLang: "en", replyLang: "en" };
    const me = vtLanguage(s.myLang);

    const toSelect = el("select", { "aria-label": "Reply language" });
    const known = lastSource && VT_LANGUAGES.find((l) => l.id === lastSource.code);
    if (lastSource && !known) toSelect.append(el("option", { value: lastSource.code }, lastSource.name));
    for (const l of VT_LANGUAGES) toSelect.append(el("option", { value: l.id }, l.name));
    toSelect.value = lastSource ? lastSource.code : s.replyLang;

    const input = el("textarea", { placeholder: "Type here, or press 🎤 and speak in any language…" });
    const status = el("p", { class: "status" });
    const out = el("div", { class: "out" });
    out.hidden = true;
    const outRow = el("div", { class: "row" });
    outRow.hidden = true;

    let stop = null;
    const micBtn = el("button", { title: `Speak (${me.name})` }, "🎤 Speak");
    const goBtn = el("button", { class: "primary" }, "Translate reply");

    async function translateReply() {
      const said = input.value.trim();
      if (!said) {
        status.textContent = "Type or say your reply first.";
        return;
      }
      goBtn.disabled = true;
      status.replaceChildren(el("span", { class: "spin" }), "Writing your reply…");
      const opt = toSelect.selectedOptions[0];
      const r = await ask({ type: "vt-reply", text: said, to: toSelect.value, toName: opt ? opt.textContent : "" });
      goBtn.disabled = false;
      if (!r.ok) {
        status.textContent = r.error || "Something went wrong.";
        status.classList.add("error");
        return;
      }
      status.textContent = "";
      status.classList.remove("error");
      out.textContent = r.text;
      out.hidden = false;
      outRow.replaceChildren(
        el(
          "button",
          {
            class: "primary",
            onclick: async (e) => {
              try {
                await navigator.clipboard.writeText(r.text);
                e.currentTarget.textContent = "Copied ✓";
              } catch {
                e.currentTarget.textContent = "Copy failed";
              }
            },
          },
          "Copy",
        ),
        target && target.isConnected
          ? el("button", { onclick: () => { insertText(target, r.text); onDone?.(); } }, "Put in reply box")
          : null,
        el("button", { onclick: (e) => void speak(r.text, speechCodeFor(toSelect.value), s.rate, e.currentTarget) }, "🔊"),
      );
      outRow.hidden = false;
    }

    micBtn.addEventListener("click", () => {
      if (stop) {
        stop();
        stop = null;
        micBtn.textContent = "🎤 Speak";
        micBtn.classList.remove("rec");
        void translateReply();
        return;
      }
      input.value = "";
      micBtn.textContent = "■ Stop";
      micBtn.classList.add("rec");
      stop = listen(
        me.mic || me.speech,
        (t) => (input.value = t),
        (st) => {
          if (st === "listening") status.replaceChildren(el("span", { class: "dot" }), `Listening… speak, then press Stop`);
          else status.textContent = st;
        },
      );
    });
    goBtn.addEventListener("click", () => void translateReply());

    const section = el(
      "div",
      { class: "sec" },
      el("div", { class: "bar" }, el("p", { class: "label" }, "Your reply in"), toSelect),
      input,
      el("div", { class: "row" }, micBtn, goBtn),
      status,
      out,
      outRow,
    );
    return { section, stopListening: () => stop && stop() };
  }

  // ---------- 1) translation card ----------
  let card = null;
  let cardCleanup = null;
  let port = null;
  function closeCard() {
    cardCleanup?.();
    cardCleanup = null;
    try {
      port?.disconnect();
    } catch {}
    port = null;
    card?.remove();
    card = null;
    stopSpeaking();
  }

  function parse(full) {
    const pick = (key, stops) => {
      const i = full.indexOf(`${key}:`);
      if (i < 0) return "";
      let rest = full.slice(i + key.length + 1);
      for (const s of stops) {
        const j = rest.indexOf(`\n${s}:`);
        if (j >= 0) rest = rest.slice(0, j);
      }
      return rest.trim();
    };
    const lang = pick("LANG", ["TRANSLATION", "MEANING", "SPEECH"]);
    const [code, name] = lang.split("|").map((x) => (x || "").trim());
    return {
      code: (code || "").toLowerCase(),
      name: name || code || "",
      translation: pick("TRANSLATION", ["MEANING", "SPEECH"]),
      meaning: pick("MEANING", ["SPEECH"]),
      speech: pick("SPEECH", []),
    };
  }

  async function showTranslation(text) {
    closeCard();
    const sel = window.getSelection();
    let rect = { left: window.innerWidth / 2 - 180, top: 80, bottom: 80 };
    if (sel && sel.rangeCount) {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      if (r.width || r.height) rect = r;
    }
    const replyTarget = lastEditable && lastEditable.isConnected ? lastEditable : null;

    let meta = { readerName: "", readerSpeech: "en-US", rate: 1 };
    let result = parse("");

    const title = el("span", {}, "Voice Translator");
    const origLabel = el("p", { class: "label" }, "Their message");
    const origBtn = el("button", { title: "Listen in their language", onclick: (e) => void speak(text, speechCodeFor(result.code), meta.rate, e.currentTarget) }, "🔊");
    const trLabel = el("p", { class: "label" }, "Translation");
    const trText = el("p", { class: "tr" }, el("span", { class: "spin" }), "Translating…");
    const listenBtn = el(
      "button",
      { class: "primary", title: "Listen in your language", onclick: (e) => void speak(result.speech || result.translation, meta.readerSpeech, meta.rate, e.currentTarget) },
      "🔊 Listen",
    );
    listenBtn.disabled = true;
    const meaning = el("p", { class: "meaning" });

    const body = el(
      "div",
      { class: "body" },
      el("div", { class: "sec" }, el("div", { class: "bar" }, origLabel, origBtn), el("p", { class: "orig" }, text)),
      el("div", { class: "sec" }, el("div", { class: "bar" }, trLabel, listenBtn), trText, meaning),
    );
    card = el(
      "div",
      { class: "card", role: "dialog", "aria-label": "Translation" },
      el("div", { class: "head" }, title, el("button", { class: "x", title: "Close", onclick: closeCard }, "✕")),
      body,
    );
    root.append(card);
    place(card, rect, 360);

    // Stream the translation: words appear as soon as they arrive.
    let full = "";
    port = chrome.runtime.connect({ name: "vt-translate" });
    port.onMessage.addListener(async (m) => {
      if (!card) return;
      if (m.type === "meta") {
        meta = m;
        trLabel.textContent = `Translation (${m.readerName})`;
      } else if (m.type === "delta") {
        full += m.text;
        result = parse(full);
        if (result.name) {
          origLabel.textContent = `Their message (${result.name})`;
          title.textContent = `${result.name} → ${meta.readerName}`;
        }
        if (result.translation) trText.textContent = result.translation;
        meaning.textContent = result.meaning;
      } else if (m.type === "done") {
        result = parse(full);
        if (!result.translation) trText.textContent = full.trim() || "No translation.";
        listenBtn.disabled = false;
        if (result.code) lastSource = { code: result.code, name: result.name || result.code };
        const reply = await buildReplySection(replyTarget, closeCard);
        if (!card) return;
        cardCleanup = reply.stopListening;
        body.append(reply.section);
        place(card, rect, 360);
      } else if (m.type === "error") {
        trText.replaceChildren(el("span", { class: "error" }, m.error));
      }
    });
    port.postMessage({ text });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "vt-show-translation") void showTranslation(String(msg.text || ""));
  });

  // ---------- 2) mic button next to text boxes ----------
  let micBtn = null;
  let micTarget = null;
  let recPanel = null;
  let recCleanup = null;

  function hideMic() {
    micBtn?.remove();
    micBtn = null;
  }

  function showMicFor(target) {
    micTarget = target;
    if (!micBtn) {
      micBtn = el("button", { class: "mic", title: "Speak your reply", "aria-label": "Speak your reply" }, "🎤");
      micBtn.addEventListener("mousedown", (e) => e.preventDefault()); // keep the text box focused
      micBtn.addEventListener("click", () => void openRecorder());
      root.append(micBtn);
    }
    const r = target.getBoundingClientRect();
    micBtn.style.left = `${Math.min(window.innerWidth - 38, r.right - 36)}px`;
    micBtn.style.top = `${Math.max(4, Math.min(window.innerHeight - 38, r.bottom - 36))}px`;
  }

  document.addEventListener(
    "focusin",
    async (e) => {
      const path = e.composedPath ? e.composedPath() : [e.target];
      if (path.includes(host)) return; // our own card's text box
      const t = path[0];
      if (!isEditable(t)) return;
      lastEditable = t;
      const res = await ask({ type: "vt-settings" });
      if (!res.ok || !res.settings.showMic) return;
      if (document.activeElement === t || t.contains(document.activeElement)) showMicFor(t);
    },
    true,
  );
  document.addEventListener(
    "focusout",
    () => {
      setTimeout(() => {
        if (!recPanel && !(micTarget && (document.activeElement === micTarget || micTarget.contains(document.activeElement)))) hideMic();
      }, 150);
    },
    true,
  );
  window.addEventListener("scroll", () => micTarget && micBtn && showMicFor(micTarget), true);

  function closeRecorder() {
    recCleanup?.();
    recCleanup = null;
    recPanel?.remove();
    recPanel = null;
  }

  async function openRecorder() {
    const target = micTarget;
    if (!target) return;
    closeRecorder();
    const reply = await buildReplySection(target, closeRecorder);
    recCleanup = reply.stopListening;
    recPanel = el(
      "div",
      { class: "card", role: "dialog", "aria-label": "Your reply" },
      el("div", { class: "head" }, el("span", {}, "Voice Translator — reply"), el("button", { class: "x", onclick: closeRecorder }, "✕")),
      el("div", { class: "body" }, reply.section),
    );
    root.append(recPanel);
    place(recPanel, target.getBoundingClientRect(), 360);
  }

  // ---------- closing ----------
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeCard();
      closeRecorder();
    }
  });
  document.addEventListener("mousedown", (e) => {
    if (e.composedPath().includes(host)) return;
    if (card) closeCard();
  });
})();
