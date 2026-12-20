// Replingo — runs on web pages.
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
  let siteOff = false; // the user switched Replingo off on this site (right-click menu still works)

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

  // ---------- scam alert (checked on this computer, instantly, no AI needed) ----------
  function scamCheck(text) {
    const t = String(text || "").toLowerCase();
    const found = [];
    if (
      /\b(whats\s?app|telegram|t\.me|discord|skype|signal|wechat|snapchat|instagram|messenger|line id|kik)\b/.test(t) ||
      /\+?\d[\d\s().-]{9,}\d/.test(t) ||
      /[\w.+-]+@[\w-]+\.[a-z]{2,}/.test(t)
    )
      found.push("wants to talk outside the site");
    if (
      /\b(paypal|friends?\s*(and|&|n)\s*family|f&f|crypto|usdt|btc|bitcoin|binance|bank transfer|wire transfer|payoneer|skrill|cash ?app|venmo|zelle|western union)\b/.test(t) ||
      /(outside|off)[\s-]*(of\s+)?(the\s+)?(site|platform|eldorado|g2g|fiverr|marketplace)|pay (you )?direct(ly)?|direct payment|cheaper (outside|if you)/.test(t)
    )
      found.push("talks about paying outside the site");
    if (/(https?:\/\/|www\.)\S+/.test(t)) found.push("has a link (don't log in or download from it)");
    if (/\b(password|passcode|verification code|otp|2fa|login code|security code|recovery code|seed phrase)\b/.test(t))
      found.push("asks for a password or code");
    return found;
  }
  const warnText = (found) => `⚠ Careful: this message ${found.join(", ")}. Never send money, codes or passwords to someone you don't fully trust.`;

  // ---------- reading aloud (shared code in audio.js: same chosen voice for every language) ----------
  const speak = (text, lang, rate, button) => VT_AUDIO.speak(ask, text, lang, rate, button);
  const stopSpeaking = () => VT_AUDIO.stop();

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
    if (target && target.remoteFrame != null) {
      void ask({ type: "vt-insert", frameId: target.remoteFrame, text });
      return;
    }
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

  // ---------- voice replies ----------
  // Recording happens in the extension's own small window (website mic rules don't apply there).
  let onRecordResult = null; // set by the reply box that is waiting for a recording
  chrome.runtime.onMessage.addListener((msg) => {
    if ((msg?.type === "vt-recorded" || msg?.type === "vt-record-cancel") && onRecordResult) {
      const cb = onRecordResult;
      onRecordResult = null;
      cb(msg);
    }
  });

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
      .card { position: fixed; width: 360px; max-width: calc(100vw - 16px); background: #111827; color: #e5e7eb;
        border: 1px solid rgba(255,255,255,.14); border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,.45);
        overflow: hidden; font-size: 14px; line-height: 1.45; }
      .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px;
        background: linear-gradient(90deg, var(--h1), var(--h2)); font-size: 12px; font-weight: 600; }
      .body { padding: 10px 12px; max-height: 70vh; overflow-y: auto; }
      .sec { padding: 8px 0; }
      .sec + .sec { border-top: 1px solid rgba(255,255,255,.08); }
      .bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
      .label { font-size: 11px; text-transform: uppercase; letter-spacing: .4px; color: #94a3b8; margin: 0; }
      .orig { margin: 0; white-space: pre-wrap; word-wrap: break-word; color: #cbd5e1; max-height: 96px; overflow-y: auto; }
      .tr { margin: 0; white-space: pre-wrap; word-wrap: break-word; font-size: 15px; font-weight: 600; color: #fff; }
      .meaning { margin: 6px 0 0; color: #a7b3c4; font-size: 12.5px; font-style: italic; }
      button { cursor: pointer; border: 0; border-radius: 8px; padding: 5px 10px; font-size: 12px; font-weight: 600;
        background: rgba(255,255,255,.1); color: #fff; white-space: nowrap; }
      button:hover { background: rgba(255,255,255,.2); }
      button:disabled { opacity: .55; cursor: default; }
      button.primary { background: var(--a); color: var(--on); }
      button.primary:hover { background: var(--a2); }
      button.rec { background: #dc2626; }
      button.x { background: transparent; padding: 2px 6px; font-size: 14px; }
      textarea { width: 100%; min-height: 54px; resize: vertical; border-radius: 8px; border: 1px solid rgba(255,255,255,.18);
        background: #1f2937; color: #fff; padding: 8px; font-size: 13px; outline: none; }
      textarea:focus { border-color: var(--a); }
      .row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
      .out { margin-top: 8px; padding: 8px; border-radius: 8px; background: color-mix(in srgb, var(--a) 18%, transparent); border: 1px solid color-mix(in srgb, var(--a) 45%, transparent);
        white-space: pre-wrap; word-wrap: break-word; color: #fff; }
      .status { font-size: 12px; color: #94a3b8; margin: 6px 0 0; min-height: 0; }
      .error { color: #fca5a5; }
      .spin { display: inline-block; width: 13px; height: 13px; border: 2px solid rgba(255,255,255,.25);
        border-top-color: #fff; border-radius: 50%; animation: s .8s linear infinite; vertical-align: -2px; margin-right: 6px; }
      @keyframes s { to { transform: rotate(360deg); } }
      .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #ef4444; margin-right: 6px;
        animation: p 1s ease-in-out infinite; }
      @keyframes p { 50% { opacity: .3; } }
      .mic { position: fixed; width: 30px; height: 30px; border-radius: 50%; display: flex; align-items: center;
        justify-content: center; padding: 0; background: var(--a); box-shadow: 0 4px 14px rgba(0,0,0,.35); font-size: 15px; }
      .mic:hover { background: var(--a2); }
      select { background: #1f2937; color: #fff; border: 1px solid rgba(255,255,255,.2); border-radius: 6px; padding: 3px 6px; font-size: 12px; }
      .fab { position: fixed; right: 18px; width: 48px; height: 48px; padding: 0; border-radius: 50%; background: transparent;
        box-shadow: 0 6px 20px rgba(0,0,0,.4); cursor: grab; touch-action: none; }
      .fab:hover { transform: scale(1.06); background: transparent; }
      .warn { margin: 6px 0 0; padding: 7px 9px; border-radius: 8px; background: rgba(220,38,38,.18);
        border: 1px solid rgba(248,113,113,.55); color: #fecaca; font-size: 12.5px; }
      .sugg { padding: 8px; border-radius: 8px; background: rgba(255,255,255,.06); margin-top: 6px; }
      .sugg .theirs { margin: 2px 0 0; color: #fff; white-space: pre-wrap; }
      .chk { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #cbd5e1; margin-top: 8px; cursor: pointer; }
      .chk input { accent-color: var(--a); margin: 0; }

      /* ---- motion: soft and alive ---- */
      @keyframes vtIn { from { opacity: 0; transform: translateY(10px) scale(.97); } to { opacity: 1; transform: none; } }
      @keyframes vtFade { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
      @keyframes vtShift { 0% { background-position: 0% 50%; } 50% { background-position: 100% 50%; } 100% { background-position: 0% 50%; } }
      @keyframes vtGlow { 0% { transform: translate(-30%, -30%); } 50% { transform: translate(10%, 15%); } 100% { transform: translate(-30%, -30%); } }
      @keyframes vtRing { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--a) 55%, transparent); } 70% { box-shadow: 0 0 0 14px transparent; } 100% { box-shadow: 0 0 0 0 transparent; } }
      .card { animation: vtIn .22s cubic-bezier(.2,.8,.2,1); isolation: isolate; }
      .card::before { content: ""; position: absolute; width: 260px; height: 260px; left: 0; top: 0; z-index: -1; pointer-events: none;
        background: radial-gradient(circle, color-mix(in srgb, var(--a) 16%, transparent), transparent 70%); animation: vtGlow 14s ease-in-out infinite; }
      .head { background: linear-gradient(120deg, var(--h1), var(--h2), var(--h1)) !important; background-size: 220% 220% !important; animation: vtShift 9s ease infinite; }
      button { transition: transform .15s ease, background .2s ease, box-shadow .2s ease, filter .2s ease; }
      button:hover:not(:disabled) { transform: translateY(-1px); }
      button:active:not(:disabled) { transform: translateY(0) scale(.97); }
      button.primary:hover:not(:disabled) { box-shadow: 0 6px 18px color-mix(in srgb, var(--a) 45%, transparent); }
      .sec, .sugg, .out, .warn { animation: vtFade .25s ease both; }
      .sugg:nth-child(2) { animation-delay: .05s; } .sugg:nth-child(3) { animation-delay: .1s; }
      textarea, select { transition: border-color .2s ease, box-shadow .2s ease; }
      textarea:focus { box-shadow: 0 0 0 3px color-mix(in srgb, var(--a) 22%, transparent); }
      .fab { animation: vtRing 2.8s ease-out infinite; transition: transform .2s ease; }
      .fab:hover { transform: scale(1.08) rotate(-4deg); }
      @media (prefers-reduced-motion: reduce) { *, *::before { animation: none !important; transition: none !important; } }
      .toast { position: fixed; max-width: 320px; padding: 8px 12px; border-radius: 10px; background: #111827; color: #e5e7eb;
        border: 1px solid color-mix(in srgb, var(--a) 55%, transparent); box-shadow: 0 8px 24px rgba(0,0,0,.4); font-size: 12.5px;
        animation: vtFade .2s ease both; }
      .mood { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; margin-left: 8px;
        background: color-mix(in srgb, var(--a) 18%, transparent); color: #e5e7eb; animation: vtFade .25s ease both; }
      .mt { margin: 6px 0 0; padding: 7px 9px; border-radius: 8px; background: color-mix(in srgb, var(--a) 12%, transparent);
        font-size: 12.5px; display: grid; gap: 2px; animation: vtFade .25s ease both; }
      .mt .attr { font-size: 10.5px; color: #94a3b8; text-decoration: none; }
      .dot-btn { position: fixed; width: 18px; height: 18px; padding: 0; border-radius: 50%; font-size: 10px; font-weight: 800;
        background: var(--a); color: var(--on); box-shadow: 0 2px 8px rgba(0,0,0,.35); animation: vtFade .15s ease both; }
      .subs { position: fixed; left: 50%; bottom: 72px; transform: translateX(-50%); max-width: min(820px, 90vw); display: grid; gap: 4px;
        text-align: center; pointer-events: none; }
      .subs div { background: rgba(0,0,0,.78); color: #fff; font-size: 18px; font-weight: 600; line-height: 1.35; padding: 6px 14px;
        border-radius: 10px; animation: vtFade .25s ease both; text-shadow: 0 1px 2px #000; }
      .fab img { width: 48px; height: 48px; display: block; border-radius: 50%; pointer-events: none; }
    `,
    ),
  );
  // colour theme (changes live when you pick another one in Settings)
  const themeStyle = el("style", {}, `:host { ${vtThemeVars("ocean")} }`);
  root.append(themeStyle);
  let accent = VT_THEMES.ocean.a;
  const applyTheme = (id) => {
    themeStyle.textContent = `:host { ${vtThemeVars(id)} }`;
    accent = (VT_THEMES[id] || VT_THEMES.ocean).a;
  };
  chrome.storage.sync.get({ theme: "ocean" }).then(({ theme }) => applyTheme(theme)).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => area === "sync" && ch.theme && applyTheme(ch.theme.newValue));
  document.documentElement.append(host);

  // Drag a card by its top bar; once moved by hand it stays where you put it.
  function makeDraggable(node) {
    const head = node.querySelector(".head");
    if (!head) return;
    head.style.cursor = "move";
    head.style.touchAction = "none";
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
    head.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button,select,input")) return;
      dragging = true;
      sx = e.clientX;
      sy = e.clientY;
      const r = node.getBoundingClientRect();
      ox = r.left;
      oy = r.top;
      head.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    head.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const x = Math.min(window.innerWidth - 60, Math.max(-node.offsetWidth + 60, ox + e.clientX - sx));
      const y = Math.min(window.innerHeight - 30, Math.max(0, oy + e.clientY - sy));
      node.style.left = `${x}px`;
      node.style.top = `${y}px`;
      node.dataset.dragged = "1";
    });
    head.addEventListener("pointerup", () => (dragging = false));
  }

  function place(node, rect, width, gap = 8) {
    if (node.dataset.dragged) return;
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
  async function buildReplySection(target, onDone, autoInsert = false) {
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

    const toneSelect = el(
      "select",
      { "aria-label": "Tone", title: "How the reply should sound" },
      el("option", { value: "friendly" }, "Friendly"),
      el("option", { value: "professional" }, "Professional"),
      el("option", { value: "short" }, "Short"),
    );
    chrome.storage.sync.get({ tone: "friendly" }).then(({ tone }) => (toneSelect.value = tone)).catch(() => {});
    toneSelect.addEventListener("change", () => chrome.storage.sync.set({ tone: toneSelect.value }).catch(() => {}));

    const micBtn = el("button", { title: "Speak in any language" }, "🎤 Speak");
    const goBtn = el("button", { class: "primary" }, "Translate reply");
    const fixBtn = el("button", { title: "Fix spelling and grammar, same language" }, "✍️ Fix my writing");
    const rewriteSel = el(
      "select",
      { title: "Rewrite what you wrote (same language)" },
      el("option", { value: "" }, "Rewrite…"),
      el("option", { value: "shorter" }, "Shorter"),
      el("option", { value: "longer" }, "Longer"),
      el("option", { value: "polite" }, "More polite"),
      el("option", { value: "formal" }, "More formal"),
      el("option", { value: "emoji" }, "Add emoji"),
    );
    rewriteSel.addEventListener("change", async () => {
      const style = rewriteSel.value;
      rewriteSel.value = "";
      const said = input.value.trim();
      if (!style) return;
      if (!said) return showError("Type something first.");
      status.classList.remove("error");
      status.replaceChildren(el("span", { class: "spin" }), "Rewriting…");
      const r = await ask({ type: "vt-fix", text: said, style });
      if (!r.ok) return showError(r.error);
      input.value = r.text;
      status.textContent = "✓ Done. Now press Translate reply, or copy it as it is.";
    });
    fixBtn.addEventListener("click", async () => {
      const said = input.value.trim();
      if (!said) return showError("Type something first.");
      fixBtn.disabled = true;
      status.classList.remove("error");
      status.replaceChildren(el("span", { class: "spin" }), "Fixing…");
      const r = await ask({ type: "vt-fix", text: said });
      fixBtn.disabled = false;
      if (!r.ok) return showError(r.error);
      input.value = r.text;
      status.textContent = "✓ Fixed. Now press Translate reply, or copy it as it is.";
    });

    const backLine = el("p", { class: "meaning" });
    function showResult(text, back) {
      backLine.textContent = back ? `✓ Means: ${back}` : "";
      remember(text, "me");
      if (autoInsert && target && target.isConnected && text) {
        insertText(target, text);
        status.classList.remove("error");
        status.textContent = "✓ Written in the chat box. Check it and press send.";
        out.textContent = text;
        out.hidden = false;
        setTimeout(() => onDone?.(), back ? 4000 : 1800);
        return;
      }
      status.textContent = "";
      status.classList.remove("error");
      out.textContent = text;
      out.hidden = false;
      outRow.replaceChildren(
        el(
          "button",
          {
            class: "primary",
            onclick: async (e) => {
              try {
                await navigator.clipboard.writeText(text);
                e.currentTarget.textContent = "Copied ✓";
              } catch {
                e.currentTarget.textContent = "Copy failed";
              }
            },
          },
          "Copy",
        ),
        target && target.isConnected
          ? el("button", { onclick: () => { insertText(target, text); onDone?.(); } }, "Put in reply box")
          : null,
        el("button", { title: "Listen", onclick: (e) => void speak(text, speechCodeFor(toSelect.value), s.rate, e.currentTarget) }, "🔊"),
      );
      outRow.hidden = false;
    }

    function showError(message) {
      status.textContent = message || "Something went wrong.";
      status.classList.add("error");
    }

    async function translateReply() {
      const said = input.value.trim();
      if (!said) {
        showError("Type or say your reply first.");
        return;
      }
      goBtn.disabled = true;
      status.classList.remove("error");
      status.replaceChildren(el("span", { class: "spin" }), "Writing your reply…");
      const opt = toSelect.selectedOptions[0];
      const r = await ask({ type: "vt-reply", text: said, to: toSelect.value, toName: opt ? opt.textContent : "", tone: toneSelect.value });
      goBtn.disabled = false;
      if (!r.ok) showError(r.error);
      else showResult(r.text, r.back);
    }

    micBtn.addEventListener("click", async () => {
      const opt = toSelect.selectedOptions[0];
      micBtn.disabled = true;
      goBtn.disabled = true;
      status.classList.remove("error");
      status.replaceChildren(el("span", { class: "dot" }), "Speak in the small window that opened, then press Stop.");
      onRecordResult = (msg) => {
        micBtn.disabled = false;
        goBtn.disabled = false;
        if (msg.type === "vt-recorded") {
          input.value = msg.said || "";
          showResult(msg.text || "", msg.back || "");
        } else if (msg.error) showError(msg.error);
        else status.textContent = "";
      };
      const r = await ask({ type: "vt-record-start", to: toSelect.value, toName: opt ? opt.textContent : "", tone: toneSelect.value });
      if (!r.ok) {
        onRecordResult = null;
        micBtn.disabled = false;
        goBtn.disabled = false;
        showError(r.error);
      }
    });
    goBtn.addEventListener("click", () => void translateReply());

    const section = el(
      "div",
      { class: "sec" },
      el("div", { class: "bar" }, el("p", { class: "label" }, "Your reply in"), el("div", { class: "row", style: "margin:0" }, toneSelect, toSelect)),
      input,
      el("div", { class: "row" }, micBtn, fixBtn, rewriteSel, goBtn),
      status,
      out,
      backLine,
      outRow,
    );
    return { section, stopListening: () => {} };
  }

  const DEFAULT_QUICK = [
    "Thank you so much!",
    "Please give me a few minutes.",
    "Sure, no problem.",
    "Can you send me more details please?",
    "Sorry, I can't do that.",
  ];

  async function saveHistory(original, r) {
    if (!r.translation) return;
    try {
      const { history = [] } = await chrome.storage.local.get({ history: [] });
      history.unshift({ t: Date.now(), original: original.slice(0, 1000), translation: r.translation.slice(0, 1000), lang: r.name || r.code || "" });
      await chrome.storage.local.set({ history: history.slice(0, 100) });
    } catch {}
  }

  // Inside an iframe (Eldorado's chat is one), cards are opened in the main page so they can move anywhere.
  function openCardFor(text, near) {
    if (window.top !== window) {
      void ask({ type: "vt-open-top", text });
      return;
    }
    const rc = near ? near.getBoundingClientRect() : null;
    void showTranslation(text, rc ? { left: rc.left, top: rc.top, bottom: rc.bottom } : null);
  }

  // Alt+T: translate the selected text, or open the paste box if nothing is selected.
  let lastCardAt = 0;
  function onShortcut() {
    const sel = String(window.getSelection() || "").trim();
    if (sel) return openCardFor(sel);
    if (window.top !== window) return;
    const before = lastCardAt;
    setTimeout(() => {
      if (lastCardAt === before && fab !== undefined) openPasteBox();
    }, 250);
  }

  // Recent messages of this chat (theirs and yours), so suggested replies fit the conversation.
  async function remember(text, who) {
    if (!text) return;
    try {
      const key = `chat:${siteKey}`;
      const got = await chrome.storage.local.get({ [key]: [] });
      const list = got[key].filter((m) => Date.now() - m.t < 6 * 3600e3); // forget after 6 hours
      if (list.length && list[list.length - 1].text === text) return;
      list.push({ t: Date.now(), who, text: text.slice(0, 500) });
      await chrome.storage.local.set({ [key]: list.slice(-12), lastSource: lastSource || null });
    } catch {}
  }
  async function recentChat(exclude) {
    try {
      const key = `chat:${siteKey}`;
      const got = await chrome.storage.local.get({ [key]: [] });
      return got[key]
        .filter((m) => Date.now() - m.t < 6 * 3600e3 && m.text !== exclude)
        .slice(-8)
        .map((m) => `${m.who === "me" ? "Me" : "Them"}: ${m.text}`);
    } catch {
      return [];
    }
  }

  // ---- 4) free backup: Chrome's own on-device translator (no key, no daily limit) ----
  async function localTranslate(text, myLang) {
    try {
      if (!("Translator" in self) || !("LanguageDetector" in self)) return null;
      const detector = await LanguageDetector.create();
      const [best] = await detector.detect(text);
      const from = best && best.confidence > 0.4 ? best.detectedLanguage : "en";
      // Chrome has no Roman Urdu: Roman-Urdu readers get English (easy to read)
      const to = myLang === "ur-Latn" ? "en" : String(myLang || "en").split("-")[0];
      if (from === to) return { translation: text, from, same: true };
      const ok = await Translator.availability({ sourceLanguage: from, targetLanguage: to });
      if (ok === "unavailable") return null;
      const tr = await Translator.create({ sourceLanguage: from, targetLanguage: to });
      return { translation: await tr.translate(text), from };
    } catch {
      return null;
    }
  }

  // ---------- money and time in a message -> your currency and your clock ----------
  const SYM = { "$": "USD", "US$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "₹": "INR", "₨": "PKR", "Rs": "PKR", "Rs.": "PKR", "₺": "TRY", "₽": "RUB", "₩": "KRW", "₱": "PHP", "R$": "BRL", "₫": "VND", "฿": "THB", "₦": "NGN", "₴": "UAH", "zł": "PLN", "dollars": "USD", "dollar": "USD", "bucks": "USD", "euros": "EUR", "euro": "EUR", "pounds": "GBP", "rupees": "PKR", "dirhams": "AED", "riyals": "SAR" };
  const LANG_CUR = { ur: "PKR", "ur-Latn": "PKR", hi: "INR", bn: "BDT", ar: "SAR", tr: "TRY", ru: "RUB", es: "EUR", pt: "BRL", fr: "EUR", de: "EUR", it: "EUR", nl: "EUR", pl: "PLN", uk: "UAH", fa: "IRR", id: "IDR", vi: "VND", th: "THB", fil: "PHP", zh: "CNY", ja: "JPY", ko: "KRW" };
  const TZ = { EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, GMT: 0, UTC: 0, BST: 1, CET: 1, CEST: 2, EET: 2, EEST: 3, MSK: 3, GST: 4, PKT: 5, IST: 5.5, ICT: 7, WIB: 7, SGT: 8, PHT: 8, JST: 9, KST: 9, AEST: 10, AEDT: 11, NZST: 12 };
  const numOf = (s) => parseFloat(String(s).replace(/,/g, ""));

  function findMoney(text) {
    const out = [];
    const syms = Object.keys(SYM).sort((a, b) => b.length - a.length).map((s) => s.replace(/[.$]/g, "\\$&")).join("|");
    const re1 = new RegExp(`(${syms})\\s?(\\d[\\d,]*(?:\\.\\d+)?)`, "gi");
    const re2 = new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s?(${syms}|[A-Z]{3})\\b`, "g");
    const re3 = /\b([A-Z]{3})\s?(\d[\d,]*(?:\.\d+)?)/g;
    let m;
    while ((m = re1.exec(text))) out.push({ cur: SYM[m[1]] || SYM[m[1].toLowerCase()], amount: numOf(m[2]) });
    while ((m = re2.exec(text))) out.push({ cur: SYM[m[2]] || SYM[m[2].toLowerCase()] || m[2], amount: numOf(m[1]) });
    while ((m = re3.exec(text))) out.push({ cur: m[1], amount: numOf(m[2]) });
    const seen = new Set();
    return out.filter((x) => x.cur && !TZ[String(x.cur).toUpperCase()] && x.amount > 0 && !seen.has(x.cur + x.amount) && seen.add(x.cur + x.amount)).slice(0, 4);
  }

  function findTimes(text) {
    const re = /\b(\d{1,2})(?::(\d{2}))?\s?(am|pm)?\s?(EST|EDT|CST|CDT|MST|MDT|PST|PDT|GMT|UTC|BST|CET|CEST|EET|EEST|MSK|GST|PKT|IST|ICT|WIB|SGT|PHT|JST|KST|AEST|AEDT|NZST)\b/gi;
    const out = [];
    let m;
    while ((m = re.exec(text)) && out.length < 3) {
      let h = Number(m[1]);
      const min = Number(m[2] || 0);
      const ap = (m[3] || "").toLowerCase();
      if (ap === "pm" && h < 12) h += 12;
      if (ap === "am" && h === 12) h = 0;
      if (h > 23 || min > 59) continue;
      const d = new Date();
      const utc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, min) - TZ[m[4].toUpperCase()] * 3600e3;
      out.push({ said: m[0], local: new Date(utc).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) });
    }
    return out;
  }

  async function moneyTimeLine(text) {
    const money = findMoney(text);
    const times = findTimes(text);
    if (!money.length && !times.length) return null;
    const parts = [];
    if (money.length) {
      const g = await chrome.storage.sync.get({ homeCurrency: "", myLang: "en" }).catch(() => ({}));
      const home = (g.homeCurrency || LANG_CUR[g.myLang] || "USD").toUpperCase();
      const r = await ask({ type: "vt-rates", base: home });
      if (r.ok) {
        for (const x of money) {
          const rate = r.rates[x.cur.toUpperCase()];
          if (!rate || x.cur.toUpperCase() === home) continue;
          const v = x.amount / rate;
          parts.push(`💱 ${x.amount.toLocaleString()} ${x.cur.toUpperCase()} ≈ ${v.toLocaleString(undefined, { maximumFractionDigits: v < 10 ? 2 : 0 })} ${home}`);
        }
      }
    }
    for (const t of times) parts.push(`🕐 ${t.said} = ${t.local} your time`);
    if (!parts.length) return null;
    return el(
      "div",
      { class: "mt" },
      ...parts.map((p) => el("div", {}, p)),
      money.length ? el("a", { href: "https://www.exchangerate-api.com", target: "_blank", rel: "noopener", class: "attr" }, "Rates by Exchange Rate API (daily)") : null,
    );
  }

  // ---------- a simple result card (summaries, explanations) ----------
  async function showInfoCard(title, work) {
    closeCard();
    const body = el("p", { class: "tr", style: "font-weight:500;white-space:pre-wrap" }, el("span", { class: "spin" }), "Working…");
    const row = el("div", { class: "row" });
    card = el(
      "div",
      { class: "card", role: "dialog", "aria-label": title },
      el("div", { class: "head" }, el("span", {}, title), el("button", { class: "x", title: "Close", onclick: closeCard }, "✕")),
      el("div", { class: "body" }, el("div", { class: "sec" }, body, row)),
    );
    root.append(card);
    lastCardAt = Date.now();
    makeDraggable(card);
    place(card, { left: window.innerWidth / 2 - 190, top: 70, bottom: 70 }, 380);
    const r = await work();
    if (!card) return;
    if (!r.ok) return body.replaceChildren(el("span", { class: "error" }, r.error));
    body.textContent = r.text;
    const s = await ask({ type: "vt-settings" });
    row.append(
      el("button", { class: "primary", onclick: async (e) => { try { await navigator.clipboard.writeText(r.text); e.currentTarget.textContent = "Copied ✓"; } catch {} } }, "Copy"),
      el("button", { onclick: (e) => void speak(r.text, vtLanguage(s.ok ? s.settings.myLang : "en").speech, s.ok ? s.settings.rate : 1, e.currentTarget) }, "🔊 Listen"),
    );
  }

  // ---------- ready replies (3 suggestions) ----------
  function buildSuggestions(text, result, meta, target) {
    const list = el("div");
    const status = el("p", { class: "status" });
    const kinds = { answer: "Answer", deal: "Make a deal", no: "Polite no", ask: "Ask more", next: "Next step", warm: "Warm", fun: "Friendly", short: "Short" };
    const btn = el("button", {}, "💡 Suggest 3 replies");
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      status.classList.remove("error");
      status.replaceChildren(el("span", { class: "spin" }), "Thinking of replies…");
      const r = await ask({ type: "vt-suggest", text, from: result.code, fromName: result.name, context: await recentChat(text) });
      btn.disabled = false;
      if (!r.ok) {
        status.textContent = r.error;
        status.classList.add("error");
        return;
      }
      status.textContent = "";
      list.replaceChildren(
        ...r.replies.map((s) =>
          el(
            "div",
            { class: "sugg" },
            el("p", { class: "label" }, s.label || kinds[s.kind] || s.kind),
            el("p", { class: "theirs" }, s.theirs),
            el("p", { class: "meaning" }, `Means: ${s.mine}`),
            el(
              "div",
              { class: "row" },
              el(
                "button",
                {
                  class: "primary",
                  onclick: async (e) => {
                    try {
                      await navigator.clipboard.writeText(s.theirs);
                      e.currentTarget.textContent = "Copied ✓";
                    } catch {
                      e.currentTarget.textContent = "Copy failed";
                    }
                  },
                },
                "Copy",
              ),
              target && target.isConnected ? el("button", { onclick: () => { insertText(target, s.theirs); closeCard(); } }, "Put in reply box") : null,
              el("button", { title: "Listen in your language", onclick: (e) => void speak(s.mine, meta.readerSpeech, meta.rate, e.currentTarget) }, "🔊"),
            ),
          ),
        ),
      );
    });
    const quickBtn = el("button", {}, "⚡ Quick replies");
    quickBtn.addEventListener("click", async () => {
      const { quickReplies = DEFAULT_QUICK } = await chrome.storage.sync.get({ quickReplies: DEFAULT_QUICK });
      status.textContent = "";
      list.replaceChildren(
        el("p", { class: "status" }, "Click one: it is written in their language."),
        ...quickReplies.map((q) =>
          el(
            "button",
            {
              style: "display:block;width:100%;text-align:left;white-space:normal;margin-top:6px;font-weight:500",
              onclick: async (e) => {
                const b = e.currentTarget;
                b.disabled = true;
                b.textContent = "…";
                const r = await ask({ type: "vt-reply", text: q, to: result.code, toName: result.name });
                b.disabled = false;
                b.textContent = q;
                if (!r.ok) {
                  status.textContent = r.error;
                  status.classList.add("error");
                  return;
                }
                list.replaceChildren(
                  el(
                    "div",
                    { class: "sugg" },
                    el("p", { class: "label" }, "Quick reply"),
                    el("p", { class: "theirs" }, r.text),
                    el("p", { class: "meaning" }, `Means: ${q}`),
                    el(
                      "div",
                      { class: "row" },
                      el("button", { class: "primary", onclick: async (ev) => { try { await navigator.clipboard.writeText(r.text); ev.currentTarget.textContent = "Copied ✓"; } catch { ev.currentTarget.textContent = "Copy failed"; } } }, "Copy"),
                      target && target.isConnected ? el("button", { onclick: () => { insertText(target, r.text); closeCard(); } }, "Put in reply box") : null,
                      el("button", { onclick: () => quickBtn.click() }, "← Back"),
                    ),
                  ),
                );
              },
            },
            q,
          ),
        ),
      );
    });
    return el("div", { class: "sec" }, el("div", { class: "row", style: "margin:0" }, btn, quickBtn), status, list);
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
    const lang = pick("LANG", ["MOOD", "TRANSLATION", "MEANING", "SPEECH"]);
    const [code, name] = lang.split("|").map((x) => (x || "").trim());
    return {
      code: (code || "").toLowerCase(),
      name: name || code || "",
      mood: pick("MOOD", ["TRANSLATION", "MEANING", "SPEECH"]),
      translation: pick("TRANSLATION", ["MEANING", "SPEECH"]),
      meaning: pick("MEANING", ["SPEECH"]),
      speech: pick("SPEECH", []),
    };
  }

  async function showTranslation(text, anchor, sourceFrame = 0) {
    closeCard();
    let rect = anchor || { left: window.innerWidth / 2 - 180, top: 80, bottom: 80 };
    const sel = window.getSelection();
    if (!anchor && sel && sel.rangeCount) {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      if (r.width || r.height) rect = r;
    }
    const replyTarget =
      sourceFrame && window.top === window
        ? { remoteFrame: sourceFrame, isConnected: true } // the chat box lives in that iframe
        : lastEditable && lastEditable.isConnected
          ? lastEditable
          : null;

    let meta = { readerName: "", readerSpeech: "en-US", rate: 1 };
    let result = parse("");

    const title = el("span", {}, "Replingo");
    const origLabel = el("p", { class: "label" }, "Their message");
    const moodChip = el("span", { class: "mood" });
    moodChip.hidden = true;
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
      el(
        "div",
        { class: "sec" },
        el("div", { class: "bar" }, el("div", { class: "row", style: "margin:0;align-items:center" }, origLabel, moodChip), origBtn),
        el("p", { class: "orig" }, text),
        scamCheck(text).length ? el("p", { class: "warn" }, warnText(scamCheck(text))) : null,
      ),
      el("div", { class: "sec" }, el("div", { class: "bar" }, trLabel, listenBtn), trText, meaning),
    );
    card = el(
      "div",
      { class: "card", role: "dialog", "aria-label": "Translation" },
      el("div", { class: "head" }, title, el("button", { class: "x", title: "Close", onclick: closeCard }, "✕")),
      body,
    );
    root.append(card);
    lastCardAt = Date.now();
    makeDraggable(card);
    place(card, rect, 360);

    // Stream the translation: words appear as soon as they arrive.
    let full = "";
    let finished = false;
    try {
      port = chrome.runtime.connect({ name: "vt-translate" });
    } catch {
      trText.replaceChildren(el("span", { class: "error" }, "Extension was updated. Press F5 to reload this page."));
      return;
    }
    port.onDisconnect.addListener(() => {
      if (!finished && card) trText.replaceChildren(el("span", { class: "error" }, "Extension was updated. Press F5 to reload this page."));
    });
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
        if (result.mood && result.mood.length < 40) {
          moodChip.textContent = result.mood;
          moodChip.hidden = false;
        }
        if (result.translation) trText.textContent = result.translation;
        meaning.textContent = result.meaning;
      } else if (m.type === "done") {
        finished = true;
        result = parse(full);
        if (!result.translation) trText.textContent = full.trim() || "No translation.";
        listenBtn.disabled = false;
        if (result.code) lastSource = { code: result.code, name: result.name || result.code };
        saveHistory(text, result);
        remember(text, "them");
        if (text.length <= 80 && result.translation) {
          const star = el("button", { title: "Save to your Learn list (side panel)" }, "⭐ Learn");
          star.addEventListener("click", async () => {
            const { learn = [] } = await chrome.storage.local.get({ learn: [] });
            if (!learn.some((w) => w.front === text))
              learn.unshift({ front: text, back: result.translation, lang: result.name || result.code || "", due: Date.now(), step: 0 });
            await chrome.storage.local.set({ learn: learn.slice(0, 500) });
            star.textContent = "⭐ Saved";
            star.disabled = true;
          });
          listenBtn.after(star);
          star.style.marginLeft = "6px";
        }
        const mt = await moneyTimeLine(text);
        if (!card) return;
        if (mt) body.insertBefore(mt, body.children[2] || null);
        if (text.length > 280)
          body.insertBefore(
            el("div", { class: "row", style: "margin:4px 0 0" }, el("button", { onclick: () => void showInfoCard("Summary", () => ask({ type: "vt-explain", text })) }, "📝 Summarize")),
            body.children[2] || null,
          );
        body.append(buildSuggestions(text, result, meta, replyTarget));
        const reply = await buildReplySection(replyTarget, closeCard);
        if (!card) return;
        cardCleanup = reply.stopListening;
        body.append(reply.section);
        place(card, rect, 360);
      } else if (m.type === "retry") {
        if (!full) trText.replaceChildren(el("span", { class: "spin" }), "Google is slow, trying again…");
      } else if (m.type === "error") {
        finished = true;
        trText.replaceChildren(el("span", { class: "spin" }), "Google is busy, using Chrome's built-in translator…");
        const s = await ask({ type: "vt-settings" });
        const local = await localTranslate(text, s.ok ? s.settings.myLang : "en");
        if (!card) return;
        if (local) {
          trText.textContent = local.translation;
          meaning.textContent = `(Translated by Chrome on this computer. Google said: ${m.error})`;
          listenBtn.disabled = false;
          result = { ...result, code: local.from, name: local.from, translation: local.translation };
          lastSource = { code: local.from, name: local.from };
        } else trText.replaceChildren(el("span", { class: "error" }, m.error));
      }
    });
    port.postMessage({ text });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "vt-show-translation") void showTranslation(String(msg.text || ""), null, Number(msg.sourceFrame) || 0);
    if (msg?.type === "vt-do-insert" && lastEditable && lastEditable.isConnected) insertText(lastEditable, String(msg.text || ""));
    if (msg?.type === "vt-shortcut") onShortcut();
    if (msg?.type === "vt-paste" && window.top === window) openPasteBox();
    if (msg?.type === "vt-show-explain") void showInfoCard("Explained simply", () => ask({ type: "vt-explain", text: String(msg.text || "") }));
    if (msg?.type === "vt-summarize-page")
      void showInfoCard("Page summary", () => ask({ type: "vt-explain", kind: "page", text: (document.body?.innerText || "").slice(0, 12000) }));
    if (msg?.type === "vt-grab-audio") void grabAudio(String(msg.src || ""));
    if (msg?.type === "vt-page-translate" && window.top === window) pageTranslate();
    if (msg?.type === "vt-read-aloud" && window.top === window) readAloud(String(msg.text || ""));
    if (msg?.type === "vt-read-stop" && "speechSynthesis" in window) speechSynthesis.cancel();
    if (msg?.type === "vt-subtitle") showSubtitle(String(msg.text || ""), Boolean(msg.end));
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
      if (!res.ok || !res.settings.showMic || siteOff) return;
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
    const reply = await buildReplySection(target, closeRecorder, true);
    recCleanup = reply.stopListening;
    recPanel = el(
      "div",
      { class: "card", role: "dialog", "aria-label": "Your reply" },
      el("div", { class: "head" }, el("span", {}, "Replingo — reply"), el("button", { class: "x", onclick: closeRecorder }, "✕")),
      el("div", { class: "body" }, reply.section),
    );
    root.append(recPanel);
    makeDraggable(recPanel);
    place(recPanel, target.getBoundingClientRect(), 360);
  }

  // ---------- 3) floating button: paste a message and translate (no right-click needed) ----------
  let fab = null;
  let fabBottom = 96;

  const fabBox = () => (fab ? fab.getBoundingClientRect() : { left: window.innerWidth - 66, right: window.innerWidth - 18, top: window.innerHeight - 140, bottom: window.innerHeight - 92 });
  function fabRect() {
    const r = fabBox();
    // open the card to the left of the button
    return { left: r.left - 320, top: r.top, bottom: r.top - 8, right: r.right };
  }

  function openPasteBox() {
    closeCard();
    const selected = String(window.getSelection() || "").trim();
    const box = el("textarea", { placeholder: "Paste or type their message… (you can also paste a screenshot)" });
    box.value = selected;
    const shot = el("div", { class: "status" });
    const audioPick = el("input", { type: "file", accept: "audio/*,video/*,application/pdf,.pdf,.txt", style: "display:none" });
    audioPick.addEventListener("change", async () => {
      const f = audioPick.files?.[0];
      if (!f) return;
      if (/pdf|text\/plain/.test(f.type) || /\.(pdf|txt)$/i.test(f.name)) {
        if (f.size > 15e6) return showToast(fab || document.body, [el("span", { class: "error" }, "This file is too big (max 15 MB).")], 5000);
        const data = await blobToBase64(f);
        return void showInfoCard(`Translated: ${f.name}`, () => ask({ type: "vt-doc", data, mime: f.type || "application/pdf" }));
      }
      void audioFileToCard(f, fab || document.body);
    });
    let image = null;
    box.addEventListener("paste", (e) => {
      const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
      if (!item) return;
      e.preventDefault();
      const file = item.getAsFile();
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result);
        image = { mime: file.type, data: url.split(",")[1] };
        shot.replaceChildren(
          el("img", { src: url, alt: "Screenshot", style: "max-width:100%;max-height:140px;border-radius:8px;display:block" }),
          "Screenshot ready. Press Translate.",
        );
      };
      reader.readAsDataURL(file);
    });
    const go = async () => {
      if (image) {
        shot.replaceChildren(el("span", { class: "spin" }), "Reading the text in the picture…");
        const r = await ask({ type: "vt-ocr", data: image.data, mime: image.mime });
        if (!r.ok) {
          shot.textContent = r.error;
          shot.classList.add("error");
          return;
        }
        void showTranslation(r.text, fabRect());
        return;
      }
      const text = box.value.trim();
      if (text) void showTranslation(text, fabRect());
    };
    box.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        go();
      }
    });
    card = el(
      "div",
      { class: "card", role: "dialog", "aria-label": "Translate a message" },
      el("div", { class: "head" }, el("span", {}, "Replingo"), el("button", { class: "x", title: "Close", onclick: closeCard }, "✕")),
      el(
        "div",
        { class: "body" },
        box,
        shot,
        el(
          "div",
          { class: "row" },
          el("button", { class: "primary", onclick: go }, "Translate"),
          el("button", { title: "Translate a voice note, audio file or PDF", onclick: () => audioPick.click() }, "📎 Audio / PDF"),
        ),
        autoToggle(),
      ),
    );
    root.append(card);
    makeDraggable(card);
    const r = fabBox();
    card.style.left = `${Math.max(8, r.left - 368)}px`;
    card.style.top = `${Math.max(8, r.bottom - 170)}px`;
    box.focus();
  }

  function showFab() {
    if (fab) return;
    fab = el("button", { class: "fab", title: "Replingo — translate a message", "aria-label": "Replingo" });
    fab.append(el("img", { src: chrome.runtime.getURL("icons/icon128.png"), alt: "" }));
    fab.style.bottom = `${fabBottom}px`;
    // Drag up/down to move it; a short click opens the paste box.
    let startY = 0;
    let startBottom = 0;
    let moved = false;
    fab.addEventListener("pointerdown", (e) => {
      startY = e.clientY;
      startBottom = fabBottom;
      moved = false;
      fab.setPointerCapture(e.pointerId);
    });
    fab.addEventListener("pointermove", (e) => {
      if (!fab.hasPointerCapture(e.pointerId)) return;
      const dy = startY - e.clientY;
      if (Math.abs(dy) > 4) moved = true;
      if (!moved) return;
      fabBottom = Math.min(window.innerHeight - 60, Math.max(8, startBottom + dy));
      fab.style.bottom = `${fabBottom}px`;
    });
    fab.addEventListener("pointerup", () => {
      if (moved) chrome.storage.local.set({ fabBottom }).catch(() => {});
    });
    fab.addEventListener("click", () => {
      if (moved) return;
      if (card) closeCard();
      else openPasteBox();
    });
    root.append(fab);
  }

  function hideFab() {
    fab?.remove();
    fab = null;
  }

  async function applyFabSetting() {
    const res = await ask({ type: "vt-settings" });
    const { fabBottom: saved } = await chrome.storage.local.get({ fabBottom: 96 }).catch(() => ({ fabBottom: 96 }));
    fabBottom = Number(saved) || 96;
    if (res.ok && res.settings.showFab && !siteOff) showFab();
    else hideFab();
  }
  if (window.top === window) void applyFabSetting();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes.showFab && window.top === window) void applyFabSetting();
  });

  // ---------- 4) auto-translate new chat messages (only on sites you switch it on for) ----------
  const siteKey = (() => {
    try {
      const a = location.ancestorOrigins; // chats are often inside an iframe: use the main site's name
      if (a && a.length) return new URL(a[a.length - 1]).hostname;
    } catch {}
    return location.hostname;
  })();

  function autoToggle() {
    const all = el("input", { type: "checkbox" });
    chrome.storage.sync.get({ autoAll: false }).then(({ autoAll }) => (all.checked = Boolean(autoAll))).catch(() => {});
    all.addEventListener("change", () => chrome.storage.sync.set({ autoAll: all.checked }).catch(() => {}));
    const off = el("input", { type: "checkbox" });
    off.addEventListener("change", async () => {
      if (!off.checked) return;
      const { offSites = [] } = await chrome.storage.sync.get({ offSites: [] });
      await chrome.storage.sync.set({ offSites: [...new Set([...offSites, siteKey])] });
      closeCard();
    });
    return el(
      "div",
      {},
      siteToggle(),
      el("label", { class: "chk" }, all, "Auto-translate on ALL websites (WhatsApp, Fiverr, Discord…)"),
      el("label", { class: "chk" }, off, `Turn Replingo off on ${siteKey} (turn it back on in Settings)`),
    );
  }

  function siteToggle() {
    const input = el("input", { type: "checkbox" });
    chrome.storage.sync.get({ autoSites: [] }).then(({ autoSites }) => (input.checked = autoSites.includes(siteKey))).catch(() => {});
    input.addEventListener("change", async () => {
      const { autoSites = [] } = await chrome.storage.sync.get({ autoSites: [] });
      const set = new Set(autoSites);
      if (input.checked) set.add(siteKey);
      else set.delete(siteKey);
      await chrome.storage.sync.set({ autoSites: [...set] });
    });
    return el("label", { class: "chk" }, input, `Auto-translate chat messages on ${siteKey}`);
  }

  const COMMON_EN = new Set(
    "the a an and or but is are was were be been i you he she we they it this that to of in on for with my your our me us him her them do does did not no yes ok okay please thanks thank hi hello hey can could will would should what when where why how which who have has had just get got send sent order price account delivery done sure good fine bro sir there here now time".split(" "),
  );
  function looksEnglish(text) {
    if (/[^\x00-\x7F’‘“”…]/.test(text)) return false;
    const words = text.toLowerCase().match(/[a-z']+/g) || [];
    if (!words.length) return true;
    if (words.length <= 2) return true; // labels, names, "ok bro": not worth a request
    return words.filter((w) => COMMON_EN.has(w)).length / words.length >= 0.25;
  }

  const SKIP = "script,style,noscript,textarea,input,select,button,code,pre,svg,nav,header,footer,[contenteditable=''],[contenteditable='true'],[data-vt-tr]";
  const done = new WeakSet();
  const doneText = new Set();
  let autoOn = false;
  let knowEnglish = true;
  let observer = null;
  let queue = [];
  let timer = null;

  function blockOf(textNode) {
    let e = textNode.parentElement;
    for (let i = 0; e && i < 4 && getComputedStyle(e).display.startsWith("inline"); i++) e = e.parentElement;
    return e;
  }

  function consider(e) {
    if (!e || done.has(e) || e === host || e === document.body || e === document.documentElement) return;
    if (e.closest(SKIP)) return;
    const text = (e.innerText || "").trim();
    if (text.length < 2 || text.length > 600 || !/\p{L}{2,}/u.test(text)) return;
    if (e.children.length > 6) return; // a big container, not one message
    if (doneText.has(text)) return;
    if (knowEnglish && looksEnglish(text)) return;
    done.add(e);
    doneText.add(text);
    queue.push({ e, text });
    clearTimeout(timer);
    timer = setTimeout(flush, 600);
  }

  async function flush() {
    const batch = queue.splice(0, 12);
    if (!batch.length) return;
    let r = await ask({ type: "vt-batch", texts: batch.map((b) => b.text) });
    if (!r.ok || !r.items?.length) {
      const s = await ask({ type: "vt-settings" });
      const items = [];
      for (const b of batch) items.push((await localTranslate(b.text, s.ok ? s.settings.myLang : "en")) || {});
      r = { ok: true, items };
    }
    if (r.ok) {
      batch.forEach((b, i) => {
        const it = r.items[i];
        if (!it || it.same || !it.translation || !b.e.isConnected) return;
        void remember(b.text, "them");
        const risk = scamCheck(b.text);
        const line = document.createElement("div");
        line.setAttribute("data-vt-tr", "");
        line.title = "Replingo — click for replies";
        line.style.cssText =
          "display:block;margin:3px 0 0;padding:2px 0 0 6px;border-left:2px solid " +
          (risk.length ? "#ef4444" : accent) +
          ";font:italic 12.5px/1.4 'Segoe UI',system-ui,sans-serif;color:" +
          (risk.length ? "#ef4444" : accent) +
          ";cursor:pointer;white-space:pre-wrap;";
        line.textContent = (risk.length ? "⚠ " : "🌐 ") + it.translation;
        line.addEventListener("click", (ev) => {
          ev.stopPropagation();
          openCardFor(b.text, line);
        });
        b.e.append(line);
      });
    }
    if (queue.length) timer = setTimeout(flush, 300);
  }

  function scan(node) {
    if (node.nodeType === 3) return consider(blockOf(node));
    if (node.nodeType !== 1 || node === host || node.closest?.(SKIP)) return;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let t;
    let n = 0;
    while ((t = walker.nextNode()) && n++ < 200) if (t.nodeValue.trim()) consider(blockOf(t));
  }

  async function applyAuto() {
    const { autoSites = [], autoAll = false, knowEnglish: ke = true } = await chrome.storage.sync
      .get({ autoSites: [], autoAll: false, knowEnglish: true })
      .catch(() => ({}));
    knowEnglish = ke !== false;
    const on = !siteOff && (Boolean(autoAll) || autoSites.includes(siteKey));
    if (on === autoOn) return;
    autoOn = on;
    if (on) {
      observer = new MutationObserver((muts) => {
        for (const m of muts) for (const node of m.addedNodes) scan(node);
      });
      observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
    } else {
      observer?.disconnect();
      observer = null;
      document.querySelectorAll("[data-vt-tr]").forEach((x) => x.remove());
    }
  }
  // Switched off on this site? (Settings → "Turned off on these sites", or the switch in the round button's box)
  async function applySiteOff() {
    const { offSites = [] } = await chrome.storage.sync.get({ offSites: [] }).catch(() => ({}));
    siteOff = offSites.includes(siteKey);
    if (window.top === window) void applyFabSetting();
    if (siteOff) hideMic();
    void applyAuto();
  }
  chrome.storage.onChanged.addListener((ch, area) => area === "sync" && ch.offSites && void applySiteOff());
  void applySiteOff();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && (changes.autoSites || changes.autoAll || changes.knowEnglish)) void applyAuto();
  });

  // ---------- 7) voice notes / audio: right-click -> text -> translation card ----------
  async function blobToBase64(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(",")[1] || "");
      r.onerror = rej;
      r.readAsDataURL(blob);
    });
  }
  async function audioFileToCard(blob, near) {
    const box = near || document.body;
    if (blob.size > 19e6) return showToast(box, [el("span", { class: "error" }, "This audio is too big (max about 15 minutes).")], 5000);
    showToast(box, [el("span", { class: "spin" }), "Listening to the audio…"]);
    const r = await ask({ type: "vt-audio-translate", data: await blobToBase64(blob), mime: blob.type || "audio/webm" });
    if (!r.ok) return showToast(box, [el("span", { class: "error" }, r.error)], 6000);
    toast.hidden = true;
    openCardFor(r.text);
  }
  async function grabAudio(src) {
    try {
      const res = await fetch(src);
      await audioFileToCard(await res.blob());
    } catch {
      showToast(document.body, [el("span", { class: "error" }, "This site does not let extensions read the audio. Download it and drop it in the round button's box.")], 7000);
    }
  }

  // ---------- 9) translate the whole page, only the parts you scroll to (saves your free limit) ----------
  let pageObs = null;
  let pageQueue = [];
  let pageTimer = null;
  function pageTranslate(force) {
    if (pageObs && force !== true) {
      pageObs.disconnect();
      pageObs = null;
      document.querySelectorAll("[data-vt-pg]").forEach((x) => x.remove());
      return showToast(document.body, ["Page translation OFF"], 2000);
    }
    const blocks = [...document.querySelectorAll("p, li, h1, h2, h3, h4, blockquote, td, dd, figcaption")].filter((b) => {
      const t = (b.innerText || "").trim();
      return t.length >= 15 && t.length <= 2500 && !b.closest("nav, footer, code, pre, [data-vt-pg], [contenteditable]") && !b.querySelector("p, li");
    });
    if (!blocks.length) return showToast(document.body, ["No text found to translate on this page."], 3000);
    pageObs = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          pageObs.unobserve(en.target);
          pageQueue.push(en.target);
        }
        clearTimeout(pageTimer);
        pageTimer = setTimeout(flushPage, 400);
      },
      { rootMargin: "200px" },
    );
    blocks.forEach((b) => pageObs.observe(b));
    showToast(document.body, ["🌐 Page translation ON: parts appear as you scroll. Right-click again to turn off."], 4000);
  }
  async function flushPage() {
    const batch = pageQueue.splice(0, 12);
    if (!batch.length || !pageObs) return;
    const texts = batch.map((b) => (b.innerText || "").trim().slice(0, 2500));
    let r = await ask({ type: "vt-batch", texts });
    if (!r.ok || !r.items?.length) {
      const s = await ask({ type: "vt-settings" });
      const items = [];
      for (const t of texts) items.push((await localTranslate(t, s.ok ? s.settings.myLang : "en")) || {});
      r = { ok: true, items };
    }
    batch.forEach((b, i) => {
      const it = r.items[i];
      if (!pageObs || !it || it.same || !it.translation || !b.isConnected) return;
      const d = document.createElement("div");
      d.setAttribute("data-vt-pg", "");
      d.style.cssText = `display:block;margin:4px 0 6px;padding-left:8px;border-left:3px solid ${accent};color:inherit;opacity:.85;font-style:italic;font-size:.95em;white-space:pre-wrap;`;
      d.textContent = it.translation;
      b.append(d);
    });
    if (pageQueue.length) pageTimer = setTimeout(flushPage, 300);
  }

  // ---------- 10) read aloud (selection or the main text of the page), with the computer's voice: no limit ----------
  function readAloud(text) {
    if (!("speechSynthesis" in window)) return;
    speechSynthesis.cancel();
    const main = document.querySelector("article, main") || document.body;
    const all = (text || main.innerText || "").replace(/\s+\n/g, "\n").trim().slice(0, 30000);
    if (!all) return;
    const parts = all.match(/[^.!?。\n]{1,220}[.!?。]?/g) || [all];
    const lang = document.documentElement.lang || navigator.language;
    for (const p of parts) {
      const u = new SpeechSynthesisUtterance(p.trim());
      u.lang = lang;
      speechSynthesis.speak(u);
    }
    showToast(document.body, ["🔊 Reading aloud… ", el("button", { onclick: () => { speechSynthesis.cancel(); toast.hidden = true; } }, "■ Stop")]);
  }

  // ---------- 11) live subtitles overlay (text comes from the background) ----------
  let subBox = null;
  let subHide = null;
  function showSubtitle(text, end) {
    if (window.top !== window) return;
    if (!subBox) {
      subBox = el("div", { class: "subs" });
      root.append(subBox);
    }
    if (end && !text) {
      subBox.remove();
      subBox = null;
      return;
    }
    const line = el("div", {}, text);
    subBox.append(line);
    while (subBox.children.length > 2) subBox.firstChild.remove();
    clearTimeout(subHide);
    subHide = setTimeout(() => subBox && subBox.replaceChildren(), end ? 5000 : 12000);
  }

  // ---------- 8) dictionary on double-click: only a small dot, never a popup ----------
  let dictOn = false;
  let dot = null;
  chrome.storage.sync.get({ dblWord: false }).then((g) => (dictOn = Boolean(g.dblWord))).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => area === "sync" && ch.dblWord && (dictOn = Boolean(ch.dblWord.newValue)));
  const hideDot = () => {
    dot?.remove();
    dot = null;
  };
  document.addEventListener("dblclick", (e) => {
    if (!dictOn || siteOff || e.composedPath().includes(host) || isEditable(e.target) || e.target.closest?.("input,textarea,[contenteditable]")) return;
    const sel = window.getSelection();
    const word = String(sel || "").trim();
    if (!word || word.length > 40 || /\s/.test(word) || !/\p{L}{2,}/u.test(word) || !sel.rangeCount) return;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    hideDot();
    dot = el("button", { class: "dot-btn", title: `Replingo: meaning of "${word}"` }, "R");
    dot.style.left = `${Math.min(window.innerWidth - 24, r.right + 2)}px`;
    dot.style.top = `${Math.max(2, r.top - 18)}px`;
    dot.addEventListener("click", (ev) => {
      ev.stopPropagation();
      hideDot();
      openCardFor(word, null);
    });
    root.append(dot);
    setTimeout(() => dot && hideDot(), 4000);
  });
  window.addEventListener("scroll", hideDot, true);
  document.addEventListener("keydown", hideDot, true);
  document.addEventListener("mousedown", (e) => !e.composedPath().includes(host) && hideDot(), true);

  // ---------- 6) user-chosen keyboard shortcuts ----------
  let hotkeys = vtDefaultHotkeys();
  chrome.storage.sync.get({ hotkeys: hotkeys }).then((g) => (hotkeys = Object.assign(vtDefaultHotkeys(), g.hotkeys || {}))).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === "sync" && ch.hotkeys) hotkeys = Object.assign(vtDefaultHotkeys(), ch.hotkeys.newValue || {});
  });
  document.addEventListener(
    "keydown",
    async (e) => {
      const combo = vtComboFromEvent(e);
      if (siteOff || !combo || combo === hotkeys.replyBox) return;
      const action = Object.keys(hotkeys).find((k) => hotkeys[k] === combo);
      if (!action) return;
      const path = e.composedPath ? e.composedPath() : [e.target];
      if (path.includes(host)) return; // typing inside our own card
      e.preventDefault();
      e.stopPropagation();
      if (action === "translate") onShortcut();
      else if (action === "dictate") {
        const box = path[0];
        if (!isEditable(box)) return;
        lastEditable = box;
        showToast(box, [el("span", { class: "dot" }), "Speak in the small window, then press Stop. Your words will be typed here."]);
        onRecordResult = (msg) => {
          if (msg.type === "vt-recorded" && msg.said) {
            insertText(box, msg.said);
            showToast(box, ["✓ Typed"], 1500);
          } else if (msg.error) showToast(box, [el("span", { class: "error" }, msg.error)], 5000);
          else toast.hidden = true;
        };
        const r = await ask({ type: "vt-record-start", dictate: true });
        if (!r.ok) {
          onRecordResult = null;
          showToast(box, [el("span", { class: "error" }, r.error)], 5000);
        }
      } else if (action === "fix") {
        const box = path[0];
        if (!isEditable(box)) return;
        const said = (box.value ?? box.innerText ?? "").trim();
        if (!said) return;
        showToast(box, [el("span", { class: "spin" }), "Fixing your writing…"]);
        const r = await ask({ type: "vt-fix", text: said });
        if (!r.ok) return showToast(box, [el("span", { class: "error" }, r.error)], 5000);
        box.focus();
        if (box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement) box.select();
        else document.execCommand("selectAll");
        insertText(box, r.text);
        showToast(box, ["✓ Fixed"], 2500);
      }
      else if (action === "paste") {
        if (window.top === window) openPasteBox();
        else void ask({ type: "vt-open-paste" });
      } else if (action === "mic") {
        const box = path[0];
        if (isEditable(box)) {
          lastEditable = box;
          showMicFor(box);
          void openRecorder();
        }
      } else if (action === "auto") {
        const { autoSites = [] } = await chrome.storage.sync.get({ autoSites: [] });
        const set = new Set(autoSites);
        const on = !set.has(siteKey);
        if (on) set.add(siteKey);
        else set.delete(siteKey);
        await chrome.storage.sync.set({ autoSites: [...set] });
        const t = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body;
        showToast(t, [`Auto-translate ${on ? "ON" : "OFF"} on ${siteKey}`], 2500);
      }
    },
    true,
  );

  // ---------- 5) Ctrl+Enter in a chat box: your text -> their language, right there ----------
  const toast = el("div", { class: "toast" });
  toast.hidden = true;
  root.append(toast);
  function showToast(box, html, ms) {
    toast.replaceChildren(...html);
    toast.hidden = false;
    const r = box.getBoundingClientRect();
    toast.style.left = `${Math.max(8, Math.min(window.innerWidth - 328, r.left))}px`;
    toast.style.top = `${Math.max(8, r.top - 48)}px`;
    clearTimeout(showToast.t);
    if (ms) showToast.t = setTimeout(() => (toast.hidden = true), ms);
  }
  document.addEventListener(
    "keydown",
    async (e) => {
      if (siteOff || !hotkeys.replyBox || vtComboFromEvent(e) !== hotkeys.replyBox) return;
      const path = e.composedPath ? e.composedPath() : [e.target];
      if (path.includes(host)) return;
      const box = path[0];
      if (!isEditable(box)) return;
      const said = (box.value ?? box.innerText ?? "").trim();
      if (!said) return;
      e.preventDefault();
      e.stopPropagation();
      const saved = await chrome.storage.local.get({ lastSource: null }).catch(() => ({}));
      const src = lastSource || saved.lastSource;
      const s = await ask({ type: "vt-settings" });
      const to = src?.code || (s.ok ? s.settings.replyLang : "en");
      const toName = src?.name || to;
      showToast(box, [el("span", { class: "spin" }), `Writing it in ${toName}…`]);
      const r = await ask({ type: "vt-reply", text: said, to, toName });
      if (!r.ok) return showToast(box, [el("span", { class: "error" }, r.error)], 5000);
      box.focus();
      if (box instanceof HTMLInputElement || box instanceof HTMLTextAreaElement) box.select();
      else document.execCommand("selectAll");
      insertText(box, r.text);
      void remember(r.text, "me");
      showToast(box, [`✓ ${toName}. `, el("span", { class: "meaning", style: "margin:0;display:inline" }, r.back ? `Means: ${r.back}` : "")], 6000);
    },
    true,
  );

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
