// Voice Translator — runs on web pages.
// 1) Right-click "Translate & explain" shows a card with the translation, the meaning and speaker buttons.
// 2) A small mic button next to text boxes: speak in your language, it writes the reply in theirs.
// Everything is drawn inside a Shadow DOM so websites can't break its look.

(() => {
  if (window.__voiceTranslatorLoaded) return;
  window.__voiceTranslatorLoaded = true;

  let lastSourceLang = null; // language of the last translated message (the reply default)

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

  // Voices load a moment after the page opens; wait for them (max 1.5 s).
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

  // Raw PCM from Gemini -> a playable WAV file.
  function pcmToWav(base64, mime) {
    const rate = Number((/rate=(\d+)/.exec(mime) || [])[1]) || 24000;
    const pcm = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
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

  /** Reads text aloud: the computer's own voice if it has one for this language, else a Gemini voice. */
  async function speak(text, lang, rate, button) {
    if (!text) return;
    stopSpeaking();
    const voices = await loadVoices();
    const prefix = lang.split("-")[0];
    const same = voices.filter((v) => v.lang === lang || v.lang.toLowerCase().startsWith(prefix));
    if (same.length) {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang;
      u.rate = rate || 1;
      // Google's online voices sound the most natural; prefer them.
      u.voice = same.find((v) => /google/i.test(v.name)) || same[0];
      speechSynthesis.speak(u);
      return;
    }
    const label = button ? button.textContent : "";
    if (button) {
      button.disabled = true;
      button.textContent = "Loading voice…";
    }
    const res = await ask({ type: "vt-tts", text });
    if (button) {
      button.disabled = false;
      button.textContent = label;
    }
    if (!res.ok) {
      if (button) button.title = res.error || "";
      if (button) button.textContent = "No voice ✕";
      return;
    }
    player = new Audio(URL.createObjectURL(pcmToWav(res.audio, res.mime)));
    player.playbackRate = rate || 1;
    void player.play();
  }
  if ("speechSynthesis" in window) speechSynthesis.getVoices(); // loads the voice list early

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
      .card { position: fixed; width: 340px; max-width: calc(100vw - 16px); background: #12102b; color: #e8e6f5;
        border: 1px solid rgba(255,255,255,.14); border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,.45);
        overflow: hidden; font-size: 14px; line-height: 1.45; }
      .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px;
        background: linear-gradient(90deg, #1e1b4b, #5b21b6); font-size: 12px; font-weight: 600; }
      .body { padding: 12px; max-height: 320px; overflow-y: auto; }
      .label { font-size: 11px; text-transform: uppercase; letter-spacing: .4px; color: #a5a1d6; margin: 0 0 4px; }
      .text { margin: 0 0 12px; white-space: pre-wrap; word-wrap: break-word; }
      .meaning { margin: 0; color: #cfcbef; font-size: 13px; }
      .row { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 12px; border-top: 1px solid rgba(255,255,255,.08); }
      button { cursor: pointer; border: 0; border-radius: 8px; padding: 6px 10px; font-size: 12px; font-weight: 600;
        background: rgba(255,255,255,.1); color: #fff; }
      button:hover { background: rgba(255,255,255,.2); }
      button.primary { background: #7c3aed; }
      button.primary:hover { background: #6d28d9; }
      button.x { background: transparent; padding: 2px 6px; font-size: 14px; }
      .error { color: #fca5a5; margin: 0; }
      .spin { display: inline-block; width: 14px; height: 14px; border: 2px solid rgba(255,255,255,.25);
        border-top-color: #fff; border-radius: 50%; animation: s .8s linear infinite; vertical-align: -2px; margin-right: 6px; }
      @keyframes s { to { transform: rotate(360deg); } }
      .mic { position: fixed; width: 30px; height: 30px; border-radius: 50%; display: flex; align-items: center;
        justify-content: center; padding: 0; background: #7c3aed; box-shadow: 0 4px 14px rgba(0,0,0,.35); font-size: 15px; }
      .mic:hover { background: #6d28d9; }
      .rec { position: fixed; width: 300px; max-width: calc(100vw - 16px); }
      .live { min-height: 40px; padding: 8px; border-radius: 8px; background: rgba(255,255,255,.06); margin: 8px 0 0; color: #fff; }
      .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #ef4444; margin-right: 6px;
        animation: p 1s ease-in-out infinite; }
      @keyframes p { 50% { opacity: .3; } }
      select { background: #1f1b45; color: #fff; border: 1px solid rgba(255,255,255,.2); border-radius: 6px; padding: 3px 6px; font-size: 12px; }
    `,
    ),
  );
  document.documentElement.append(host);

  function place(node, rect, width, gap = 8) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = Math.min(Math.max(8, rect.left), vw - width - 8);
    let top = rect.bottom + gap;
    node.style.left = `${left}px`;
    node.style.top = `${top}px`;
    requestAnimationFrame(() => {
      const h = node.offsetHeight;
      if (top + h > vh - 8) top = Math.max(8, rect.top - h - gap);
      node.style.top = `${top}px`;
    });
  }

  // ---------- 1) translation card ----------
  let card = null;
  function closeCard() {
    card?.remove();
    card = null;
    stopSpeaking();
  }

  async function showTranslation(text) {
    closeCard();
    const sel = window.getSelection();
    let rect = { left: window.innerWidth / 2 - 170, top: 80, bottom: 80 };
    if (sel && sel.rangeCount) {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      if (r.width || r.height) rect = r;
    }

    const body = el("div", { class: "body" }, el("p", { class: "text" }, el("span", { class: "spin" }), "Translating…"));
    card = el(
      "div",
      { class: "card", role: "dialog", "aria-label": "Translation" },
      el("div", { class: "head" }, el("span", {}, "Voice Translator"), el("button", { class: "x", title: "Close", onclick: closeCard }, "✕")),
      body,
    );
    root.append(card);
    place(card, rect, 340);

    const res = await ask({ type: "vt-translate", text });
    if (!card) return;
    body.replaceChildren();
    if (!res.ok) {
      body.append(el("p", { class: "error" }, res.error || "Something went wrong."));
      return;
    }
    const d = res.data;
    lastSourceLang = d.sourceCode || null;
    const sourceSpeech = speechCodeFor(d.sourceCode);

    card.querySelector(".head span").textContent = `${d.sourceLanguage || "Text"} → ${d.readerName}`;
    body.append(
      el("p", { class: "label" }, "Translation"),
      el("p", { class: "text" }, d.translation),
      el("p", { class: "label" }, "What it means"),
      el("p", { class: "meaning" }, d.meaning),
    );
    card.append(
      el(
        "div",
        { class: "row" },
        el("button", { class: "primary", onclick: (e) => void speak(d.speech, d.readerSpeech, d.rate, e.currentTarget) }, "🔊 Listen"),
        el("button", { onclick: (e) => void speak(text, sourceSpeech, d.rate, e.currentTarget) }, "🔊 Original"),
        el(
          "button",
          {
            onclick: async (e) => {
              try {
                await navigator.clipboard.writeText(d.translation);
                e.target.textContent = "Copied ✓";
              } catch {
                e.target.textContent = "Copy failed";
              }
            },
          },
          "Copy",
        ),
      ),
    );
    place(card, rect, 340);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "vt-show-translation") void showTranslation(String(msg.text || ""));
  });

  // ---------- 2) mic button on text boxes ----------
  let micBtn = null;
  let micTarget = null;
  let recPanel = null;
  let recognition = null;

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

  function hideMic() {
    micBtn?.remove();
    micBtn = null;
  }

  function showMicFor(target) {
    micTarget = target;
    if (!micBtn) {
      micBtn = el("button", { class: "mic", title: "Speak your reply", "aria-label": "Speak your reply" }, "🎤");
      // Keep the text box focused when the mic is pressed.
      micBtn.addEventListener("mousedown", (e) => e.preventDefault());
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
      const t = e.composedPath ? e.composedPath()[0] : e.target;
      if (!isEditable(t)) return;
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

  function insertText(target, text) {
    target.focus();
    // insertText keeps React/Vue apps (Fiverr, WhatsApp Web…) in sync and supports undo.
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

  function closeRecorder() {
    try {
      recognition?.abort();
    } catch {}
    recognition = null;
    recPanel?.remove();
    recPanel = null;
  }

  async function openRecorder() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const target = micTarget;
    if (!target) return;
    closeRecorder();

    const res = await ask({ type: "vt-settings" });
    const s = res.ok ? res.settings : { myLang: "en", replyLang: "en" };
    const me = vtLanguage(s.myLang);
    const defaultTo = (lastSourceLang && VT_LANGUAGES.find((l) => l.id === lastSourceLang)?.id) || s.replyLang;

    const select = el("select", { "aria-label": "Reply language" });
    for (const l of VT_LANGUAGES) {
      const o = el("option", { value: l.id }, l.name);
      if (l.id === defaultTo) o.selected = true;
      select.append(o);
    }
    const live = el("p", { class: "live" }, "");
    const status = el("p", { class: "label" }, "");
    const stopBtn = el("button", { class: "primary" }, "Done");
    const cancelBtn = el("button", { onclick: closeRecorder }, "Cancel");

    recPanel = el(
      "div",
      { class: "card rec", role: "dialog", "aria-label": "Speak your reply" },
      el("div", { class: "head" }, el("span", {}, `Speak in ${me.name}`), el("button", { class: "x", onclick: closeRecorder }, "✕")),
      el("div", { class: "body" }, el("span", { class: "label" }, "Write it in  "), select, status, live),
      el("div", { class: "row" }, stopBtn, cancelBtn),
    );
    root.append(recPanel);
    place(recPanel, target.getBoundingClientRect(), 300);

    if (!SR) {
      status.textContent = "";
      live.textContent = "Voice typing is not supported in this browser. Please use Chrome.";
      stopBtn.remove();
      return;
    }

    let finalText = "";
    recognition = new SR();
    recognition.lang = me.mic || me.speech;
    recognition.continuous = true;
    recognition.interimResults = true;
    status.replaceChildren(el("span", { class: "dot" }), "Listening…");
    recognition.onresult = (ev) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finalText += r[0].transcript + " ";
        else interim += r[0].transcript;
      }
      live.textContent = (finalText + interim).trim();
    };
    recognition.onerror = (ev) => {
      status.textContent = ev.error === "not-allowed" ? "Microphone blocked. Allow the mic for this site and try again." : "Could not hear you. Try again.";
    };

    stopBtn.addEventListener("click", async () => {
      try {
        recognition?.stop();
      } catch {}
      const spoken = (live.textContent || "").trim();
      if (!spoken) {
        status.textContent = "Nothing heard yet. Speak, then press Done.";
        return;
      }
      stopBtn.disabled = true;
      status.replaceChildren(el("span", { class: "spin" }), "Writing your message…");
      const out = await ask({ type: "vt-reply", text: spoken, to: select.value });
      if (!recPanel) return;
      if (!out.ok) {
        status.textContent = out.error || "Something went wrong.";
        stopBtn.disabled = false;
        return;
      }
      insertText(target, out.text);
      closeRecorder();
    });

    try {
      recognition.start();
    } catch {
      status.textContent = "Could not start the microphone.";
    }
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeCard();
      closeRecorder();
    }
  });
  document.addEventListener("mousedown", (e) => {
    if (card && !e.composedPath().includes(host)) closeCard();
  });
})();
