// Side panel: paste a message → translation (with voice) → speak or type a reply in their language.
const $ = (id) => document.getElementById(id);
const ask = (msg) =>
  new Promise((resolve) => chrome.runtime.sendMessage(msg, (res) => resolve(res || { ok: false, error: "Please try again." })));

let settings = { myLang: "en", replyLang: "en", rate: 1 };
let me = vtLanguage("en");
let result = { code: "", name: "", translation: "", meaning: "", speech: "" };
let port = null;
let replyText = "";

function speechCodeFor(code) {
  const c = String(code || "").toLowerCase();
  const hit = VT_LANGUAGES.find((l) => l.id === c) || VT_LANGUAGES.find((l) => c.startsWith(l.id));
  return hit ? hit.speech : c || "en-US";
}

function fillReplyLanguages(selected, extra) {
  const sel = $("replyLang");
  sel.replaceChildren();
  if (extra && !VT_LANGUAGES.find((l) => l.id === extra.code)) sel.append(new Option(extra.name, extra.code));
  for (const l of VT_LANGUAGES) sel.append(new Option(l.name, l.id));
  sel.value = selected;
}

async function loadSettings() {
  settings = await chrome.storage.sync.get({ myLang: "en", replyLang: "en", rate: 1, voice: "female" });
  me = vtLanguage(settings.myLang);
  fillReplyLanguages(result.code || settings.replyLang, result.code ? { code: result.code, name: result.name } : null);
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
  const [code, name] = pick("LANG", ["MOOD", "TRANSLATION", "MEANING", "SPEECH"]).split("|").map((x) => (x || "").trim());
  return {
    code: (code || "").toLowerCase(),
    name: name || code || "",
    mood: pick("MOOD", ["TRANSLATION", "MEANING", "SPEECH"]),
    translation: pick("TRANSLATION", ["MEANING", "SPEECH"]),
    meaning: pick("MEANING", ["SPEECH"]),
    speech: pick("SPEECH", []),
  };
}

function setStatus(text, kind = "") {
  const s = $("status");
  s.replaceChildren();
  s.classList.toggle("error", kind === "error");
  if (kind === "spin" || kind === "rec") {
    const span = document.createElement("span");
    span.className = kind === "spin" ? "spin" : "dot";
    s.append(span);
  }
  s.append(text);
}

function translate() {
  const text = $("message").value.trim();
  if (!text) return;
  try {
    port?.disconnect();
  } catch {}
  VT_AUDIO.stop();
  $("resultBox").hidden = false;
  $("listen").disabled = true;
  $("translation").replaceChildren(Object.assign(document.createElement("span"), { className: "spin" }), "Translating…");
  $("meaning").textContent = "";
  let full = "";
  port = chrome.runtime.connect({ name: "vt-translate" });
  port.onMessage.addListener((m) => {
    if (m.type === "meta") {
      $("trLabel").textContent = `Translation (${m.readerName})`;
    } else if (m.type === "delta") {
      full += m.text;
      result = parse(full);
      if (result.name) $("theirLabel").textContent = `Their message (${result.name})${result.mood && result.mood.length < 40 ? `  ·  ${result.mood}` : ""}`;
      if (result.translation) $("translation").textContent = result.translation;
      $("meaning").textContent = result.meaning;
    } else if (m.type === "retry") {
      if (!full) $("translation").textContent = "Google is slow, trying again…";
    } else if (m.type === "done") {
      result = parse(full);
      if (!result.translation) $("translation").textContent = full.trim() || "No translation.";
      $("listen").disabled = false;
      $("listenOrig").hidden = false;
      if (result.code) fillReplyLanguages(result.code, { code: result.code, name: result.name || result.code });
      if (result.translation)
        chrome.storage.local
          .get({ history: [] })
          .then(({ history }) =>
            chrome.storage.local.set({
              history: [{ t: Date.now(), original: text.slice(0, 1000), translation: result.translation.slice(0, 1000), lang: result.name || result.code || "" }, ...history].slice(0, 100),
            }),
          )
          .catch(() => {});
    } else if (m.type === "error") {
      $("translation").replaceChildren(Object.assign(document.createElement("span"), { className: "error", textContent: m.error }));
    }
  });
  port.postMessage({ text });
}

function showReply(text, back) {
  replyText = text;
  $("out").textContent = back ? `${text}\n\n✓ Means: ${back}` : text;
  $("out").hidden = false;
  $("outRow").hidden = false;
  $("copy").textContent = "Copy";
  setStatus("");
}

async function makeReply() {
  const said = $("reply").value.trim();
  if (!said) return setStatus("Type or say your reply first.", "error");
  $("makeReply").disabled = true;
  setStatus("Writing your reply…", "spin");
  const sel = $("replyLang");
  const r = await ask({ type: "vt-reply", text: said, to: sel.value, toName: sel.selectedOptions[0]?.textContent || "" });
  $("makeReply").disabled = false;
  if (!r.ok) setStatus(r.error || "Something went wrong.", "error");
  else showReply(r.text, r.back);
}

async function speakReply() {
  const sel = $("replyLang");
  $("speak").disabled = true;
  $("makeReply").disabled = true;
  setStatus("Speak in the small window that opened, then press Stop.", "rec");
  const r = await ask({ type: "vt-record-start", to: sel.value, toName: sel.selectedOptions[0]?.textContent || "" });
  if (!r.ok) {
    $("speak").disabled = false;
    $("makeReply").disabled = false;
    setStatus(r.error || "Could not open the microphone window.", "error");
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg?.forPanel) return;
  $("speak").disabled = false;
  $("makeReply").disabled = false;
  if (msg.type === "vt-recorded") {
    $("reply").value = msg.said || "";
    showReply(msg.text || "", msg.back || "");
  } else if (msg.type === "vt-record-cancel") {
    setStatus(msg.error || "", msg.error ? "error" : "");
  }
});

$("translate").addEventListener("click", translate);
$("message").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || !e.shiftKey)) {
    e.preventDefault();
    translate();
  }
});
$("clear").addEventListener("click", () => {
  $("message").value = "";
  $("resultBox").hidden = true;
  $("listenOrig").hidden = true;
  $("theirLabel").textContent = "Their message";
  $("message").focus();
});
$("listen").addEventListener("click", (e) =>
  VT_AUDIO.speak(ask, result.speech || result.translation, me.speech, settings.rate, e.currentTarget),
);
$("listenOrig").addEventListener("click", (e) =>
  VT_AUDIO.speak(ask, $("message").value.trim(), speechCodeFor(result.code), settings.rate, e.currentTarget),
);
$("makeReply").addEventListener("click", makeReply);
$("speak").addEventListener("click", speakReply);
$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(replyText);
    $("copy").textContent = "Copied ✓";
  } catch {
    $("copy").textContent = "Copy failed";
  }
});
$("listenReply").addEventListener("click", (e) =>
  VT_AUDIO.speak(ask, replyText, speechCodeFor($("replyLang").value), settings.rate, e.currentTarget),
);
$("settings").addEventListener("click", () => chrome.runtime.openOptionsPage());

// Floating round button on every page: on/off right here.
chrome.storage.sync.get({ showFab: true }).then(({ showFab }) => ($("fabToggle").checked = Boolean(showFab)));
$("fabToggle").addEventListener("change", (e) => chrome.storage.sync.set({ showFab: e.currentTarget.checked }));
chrome.storage.onChanged.addListener((_changes, area) => area === "sync" && void loadSettings());

void loadSettings();
$("message").focus();


// ---------- history: last 100 translations (kept only on this computer) ----------
async function renderHistory() {
  const { history = [] } = await chrome.storage.local.get({ history: [] });
  const q = $("historySearch").value.trim().toLowerCase();
  const items = history.filter((h) => !q || `${h.original} ${h.translation}`.toLowerCase().includes(q)).slice(0, 50);
  const list = $("historyList");
  list.replaceChildren();
  if (!items.length) {
    const p = document.createElement("p");
    p.className = "status";
    p.textContent = history.length ? "Nothing found." : "No translations yet.";
    list.append(p);
    return;
  }
  for (const h of items) {
    const item = document.createElement("div");
    item.style.cssText = "padding:8px 0;border-top:1px solid rgba(255,255,255,.08)";
    const meta = document.createElement("p");
    meta.className = "label";
    meta.textContent = `${h.lang || ""} · ${new Date(h.t).toLocaleString()}`;
    const o = document.createElement("p");
    o.style.cssText = "margin:2px 0;color:#cfcbef;white-space:pre-wrap";
    o.textContent = h.original;
    const t = document.createElement("p");
    t.className = "tr";
    t.style.fontSize = "13.5px";
    t.textContent = h.translation;
    item.append(meta, o, t);
    list.append(item);
  }
}
$("historyBox").addEventListener("toggle", () => $("historyBox").open && void renderHistory());
$("historySearch").addEventListener("input", () => void renderHistory());
$("historyClear").addEventListener("click", async () => {
  await chrome.storage.local.set({ history: [] });
  void renderHistory();
});


// ---------- keyboard shortcuts (⌨ button in the header) ----------
$("keysBtn").addEventListener("click", () => {
  const box = $("keysBox");
  box.hidden = !box.hidden;
  if (!box.hidden) vtRenderHotkeyEditor($("hotkeys"));
});
$("keysClose").addEventListener("click", () => ($("keysBox").hidden = true));


// ---------- tools for the current tab ----------
async function activeTab() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t;
}
function toolStatus(text, kind = "") {
  const s = $("toolStatus");
  s.textContent = text;
  s.className = `status ${kind}`;
}
async function sendToTab(type) {
  const t = await activeTab();
  if (!t?.id) return toolStatus("Open a normal web page first.", "error");
  try {
    await chrome.tabs.sendMessage(t.id, { type }, { frameId: 0 });
    toolStatus("");
  } catch {
    toolStatus("This page can't be used (browser pages, the store, or reload the page with F5).", "error");
  }
}
$("pageTrBtn").addEventListener("click", () => void sendToTab("vt-page-translate"));
$("readBtn").addEventListener("click", () => void sendToTab("vt-read-aloud"));
$("sumBtn").addEventListener("click", () => void sendToTab("vt-summarize-page"));

async function refreshSubBtn() {
  const st = await ask({ type: "vt-sub-status" });
  $("subBtn").textContent = st.ok && st.on ? "⏹ Stop subtitles" : "🎬 Live subtitles";
}
$("subBtn").addEventListener("click", async () => {
  const st = await ask({ type: "vt-sub-status" });
  if (st.ok && st.on) {
    await ask({ type: "vt-sub-stop" });
    toolStatus("Subtitles stopped.");
  } else {
    const t = await activeTab();
    toolStatus("Starting… play the video or call in this tab.");
    // ask for the tab's sound here, right after your click (the browser wants a click for this)
    let streamId = "";
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: t?.id });
    } catch {}
    const r = await ask({ type: "vt-sub-start", tabId: t?.id, streamId });
    toolStatus(r.ok ? "🎬 On. Subtitles appear a few seconds after people speak. Uses your AI limit (about 8 requests a minute)." : r.error || "Could not start.", r.ok ? "" : "error");
  }
  void refreshSubBtn();
});
void refreshSubBtn();

// ---------- learn: simple flashcards (a card comes back later each time you know it) ----------
const STEPS = [0, 10 * 60e3, 24 * 3600e3, 3 * 24 * 3600e3, 7 * 24 * 3600e3, 30 * 24 * 3600e3];
async function renderLearn() {
  const box = $("learnCard");
  const { learn = [] } = await chrome.storage.local.get({ learn: [] });
  const due = learn.filter((w) => w.due <= Date.now());
  box.replaceChildren();
  const p = (txt, cls, style) => Object.assign(document.createElement("p"), { className: cls || "", textContent: txt, style: style || "" });
  if (!learn.length) return box.append(p("Nothing saved yet. In a translation card, press ⭐ Learn on a short message or word.", "status"));
  if (!due.length) return box.append(p(`✓ All done for now. ${learn.length} saved. Come back later.`, "status"));
  const w = due[0];
  const front = p(w.front, "tr");
  const back = p(w.back, "meaning");
  back.hidden = true;
  const row = document.createElement("div");
  row.className = "row";
  const btn = (label, fn, cls) => Object.assign(document.createElement("button"), { textContent: label, className: cls || "", onclick: fn });
  const save = async (knew) => {
    const i = learn.findIndex((x) => x.front === w.front);
    if (i < 0) return;
    learn[i].step = knew ? Math.min(STEPS.length - 1, (learn[i].step || 0) + 1) : 0;
    learn[i].due = Date.now() + STEPS[learn[i].step];
    await chrome.storage.local.set({ learn });
    void renderLearn();
  };
  row.append(
    btn("Show answer", (e) => {
      back.hidden = false;
      e.currentTarget.remove();
      row.prepend(btn("✓ I knew it", () => save(true), "primary"), btn("✗ Again", () => save(false)));
    }, "primary"),
    btn("🗑", async () => {
      await chrome.storage.local.set({ learn: learn.filter((x) => x.front !== w.front) });
      void renderLearn();
    }),
  );
  box.append(p(`${due.length} to review · ${w.lang}`, "label"), front, back, row);
}
$("learnBox").addEventListener("toggle", () => $("learnBox").open && void renderLearn());

// ---------- today's AI use ----------
async function renderUsage() {
  const u = await ask({ type: "vt-usage" });
  if (u.ok) $("usage").textContent = `Today: ${u.gemini} Gemini requests${u.backup ? ` + ${u.backup} backup AI` : ""}`;
}
void renderUsage();
setInterval(renderUsage, 15000);
