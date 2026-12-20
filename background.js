// Replingo — background service worker.
// Right-click menu + calls to Google Gemini with the user's OWN free API key. Nothing goes to any other server.

importScripts("languages.js");

const API = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_MODEL = "gemini-3.5-flash-lite";

chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.create({ id: "vt-translate", title: "Replingo: Translate & reply", contexts: ["selection"] });
  chrome.contextMenus.create({ id: "vt-explain", title: "Replingo: Summarize / explain simply", contexts: ["selection"] });
  chrome.contextMenus.create({ id: "vt-audio", title: "Replingo: Transcribe & translate this audio", contexts: ["audio", "video"] });
  chrome.contextMenus.create({ id: "vt-page", title: "Replingo: Summarize this page", contexts: ["page"] });
  // First install: open the settings page so the user can choose a language and add their key.
  if (details.reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
});

// Clicking the extension icon opens the side panel (paste a message, translate, reply).
chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === "vt-explain" && info.selectionText) {
    chrome.tabs.sendMessage(tab.id, { type: "vt-show-explain", text: info.selectionText }, { frameId: 0 }).catch(() => {});
    return;
  }
  if (info.menuItemId === "vt-page") {
    chrome.tabs.sendMessage(tab.id, { type: "vt-summarize-page" }, { frameId: 0 }).catch(() => {});
    return;
  }
  if (info.menuItemId === "vt-audio" && info.srcUrl) {
    // the page frame fetches the audio (it may be a private blob: address only that page can read)
    chrome.tabs.sendMessage(tab.id, { type: "vt-grab-audio", src: info.srcUrl }, { frameId: info.frameId || 0 }).catch(() => {});
    return;
  }
  if (info.menuItemId !== "vt-translate" || !info.selectionText) return;
  // only the frame where the text was selected (chats are often inside an iframe)
  chrome.tabs.sendMessage(tab.id, { type: "vt-show-translation", text: info.selectionText, sourceFrame: info.frameId || 0 }, { frameId: 0 }).catch(() => {});
});

chrome.commands?.onCommand.addListener(async (command, tab) => {
  if (command !== "translate-selection") return;
  const t = tab?.id ? tab : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (t?.id) chrome.tabs.sendMessage(t.id, { type: "vt-shortcut" }).catch(() => {});
});

// Words the user never wants translated (game terms, names...), kept up to date.
let KEEP = "";
async function loadKeep() {
  const { keepWords = "" } = await chrome.storage.sync.get({ keepWords: "" });
  const words = String(keepWords).split(/[\n,]/).map((w) => w.trim()).filter(Boolean).slice(0, 200);
  KEEP = words.length ? `\nNever translate these words, keep them exactly as written: ${words.join(", ")}.` : "";
}
void loadKeep();
chrome.storage.onChanged.addListener((c, area) => area === "sync" && c.keepWords && void loadKeep());

async function getSettings() {
  const sync = await chrome.storage.sync.get({ myLang: "en", replyLang: "en", rate: 1, showMic: true, showFab: true, voice: "female", tone: "friendly" });
  const local = await chrome.storage.local.get({ apiKey: "", model: "", groqKey: "" });
  return { ...sync, ...local };
}

class FriendlyError extends Error {}

// ---------- Gemini requests ----------
// Newer models "think" before answering (slow); translation does not need it.
// Remembered per model, so a model that refuses the setting is never asked twice.
let noThinkingRefused = null; // Set of model names (loaded from storage)
async function refusedSet() {
  if (!noThinkingRefused) {
    const { noThinkingRefused: list = [] } = await chrome.storage.local.get({ noThinkingRefused: [] });
    noThinkingRefused = new Set(list);
  }
  return noThinkingRefused;
}

function thinkingConfig(model) {
  return /gemini-2\./.test(model) ? { thinkingBudget: 0 } : { thinkingLevel: "minimal" };
}

async function postModel(apiKey, model, prompt, { stream = false, json = false, signal } = {}) {
  const url = `${API}/models/${encodeURIComponent(model)}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`;
  const send = (noThinking) =>
    fetch(url, {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: typeof prompt === "string" ? [{ text: prompt }] : prompt }],
        generationConfig: {
          temperature: 0.2,
          ...(json ? { responseMimeType: "application/json" } : {}),
          ...(noThinking ? { thinkingConfig: thinkingConfig(model) } : {}),
        },
      }),
    });
  const refused = await refusedSet();
  const tryNoThinking = !refused.has(model);
  let res = await send(tryNoThinking);
  if (tryNoThinking && res.status === 400) {
    const reason = await res.clone().text().catch(() => "");
    if (/thinking/i.test(reason)) {
      refused.add(model);
      await chrome.storage.local.set({ noThinkingRefused: [...refused] });
      res = await send(false);
    }
  }
  return res;
}

// Current "flash" text models, newest first (used when a model is retired or busy).
async function listModels(apiKey) {
  const res = await fetch(`${API}/models?pageSize=200`, { headers: { "x-goog-api-key": apiKey } });
  if (!res.ok) return [];
  const data = await res.json();
  const version = (name) => parseFloat((/gemini-(\d+(?:\.\d+)?)/.exec(name) || [])[1] || "0");
  return (data.models || [])
    .filter(
      (m) =>
        (m.supportedGenerationMethods || []).includes("generateContent") &&
        /flash/i.test(m.name) &&
        !/(image|tts|audio|live|embedding|thinking|exp)/i.test(m.name),
    )
    .map((m) => m.name.replace(/^models\//, ""))
    // Fast "lite" models first (translation needs speed), then newest, stable before preview.
    .sort(
      (a, b) =>
        Number(/lite/i.test(b)) - Number(/lite/i.test(a)) ||
        version(b) - version(a) ||
        Number(/preview/i.test(a)) - Number(/preview/i.test(b)),
    );
}

async function throwFor(res) {
  let reason = "";
  try {
    reason = (await res.clone().json())?.error?.message || "";
  } catch {}
  if (res.status === 401 || res.status === 403 || (res.status === 400 && /api key/i.test(reason))) {
    throw new FriendlyError("Your Gemini API key was not accepted. Check it in the extension settings.");
  }
  if (res.status === 429) throw new FriendlyError("Free limit reached for now. Please try again in a minute.");
  throw new FriendlyError(`Google could not answer (error ${res.status}${reason ? `: ${reason.slice(0, 140)}` : ""}).`);
}

/** Sends a prompt; if the saved model is retired or busy, tries other current models. Returns an OK Response. */
// ---------- backup AI: Groq (free key, OpenAI-style API). Text only. ----------
const GROQ = "https://api.groq.com/openai/v1";
let groqModel = null;
let lastVia = "gemini";
async function groqAsk(key, prompt, json) {
  if (!groqModel) {
    const r = await fetch(`${GROQ}/models`, { headers: { Authorization: `Bearer ${key}` } });
    const list = r.ok ? ((await r.json()).data || []).map((m) => m.id) : [];
    groqModel =
      list.find((m) => /llama-3\.3-70b-versatile/.test(m)) ||
      list.find((m) => /70b|versatile/i.test(m) && !/whisper|guard|tts/i.test(m)) ||
      list.find((m) => !/whisper|guard|tts/i.test(m)) ||
      "llama-3.3-70b-versatile";
  }
  const res = await fetch(`${GROQ}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: groqModel,
      temperature: 0.2,
      messages: [{ role: "user", content: prompt }],
      ...(json ? { response_format: { type: "json_object" } } : {}),
    }),
  });
  if (res.status === 401) throw new FriendlyError("Your Groq key was not accepted. Check it in the settings.");
  if (res.status === 429) throw new FriendlyError("Free limits of Gemini and Groq are both used up. Try again later.");
  if (!res.ok) {
    if (res.status === 404) groqModel = null;
    throw new FriendlyError(`Backup AI could not answer (error ${res.status}).`);
  }
  const text = (await res.json()).choices?.[0]?.message?.content || "";
  lastVia = "groq";
  // Same shape as a Gemini answer, so the rest of the code does not care which AI answered.
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { headers: { "Content-Type": "application/json" } });
}

async function request(prompt, opts) {
  const s = await getSettings();
  const canBackup = s.groqKey && typeof prompt === "string";
  if (!s.apiKey) {
    if (canBackup) return groqAsk(s.groqKey, prompt, opts?.json);
    throw new FriendlyError("Add your free Gemini API key in the extension settings (click the extension icon).");
  }
  try {
    lastVia = "gemini";
    return await requestGemini(s, prompt, opts);
  } catch (e) {
    if (canBackup && !(e instanceof FriendlyError && /api key/i.test(e.message))) return groqAsk(s.groqKey, prompt, opts?.json);
    throw e;
  }
}

async function requestGemini(s, prompt, opts) {
  let model = s.model || DEFAULT_MODEL;
  let res = await postModel(s.apiKey, model, prompt, opts);
  if (res.status === 404 || res.status === 500 || res.status === 503) {
    const candidates = (await listModels(s.apiKey)).filter((m) => m !== model).slice(0, 4);
    for (const next of candidates) {
      res = await postModel(s.apiKey, next, prompt, opts);
      if (res.ok) {
        model = next;
        await chrome.storage.local.set({ model });
        break;
      }
      if (![404, 500, 503].includes(res.status)) break;
    }
  }
  if (!res.ok) await throwFor(res);
  return res;
}

function langLabel(lang) {
  if (lang.id === "ur-Latn") {
    return "simple Pakistani Roman Urdu (Urdu written in English letters, the way people type on WhatsApp; keep common English words in English)";
  }
  return lang.name.replace(/\s*\(.*\)$/, "");
}

// What the user mostly uses Replingo for: changes the context the AI assumes and the kinds of suggested replies.
const MODES = {
  general: {
    context: "Context: an everyday chat or message (it could be work, friends, family, shopping or anything else). Use the most natural meaning.",
    kinds: '1) "answer": a helpful, clear answer. 2) "ask": a friendly follow-up question to understand better or move things forward. 3) "no": a polite no or a careful answer.',
  },
  selling: {
    context:
      "Context: a chat between a buyer and a seller online (marketplaces, game items, game accounts, game services, boosting). Keep game and trade words in English when people normally say them in English (for example: walls, gems, gold, account, order, price, offer, boosting, delivery, level, rank).",
    kinds: '1) "answer": a helpful, positive answer. 2) "deal": move toward a deal (price, offer, delivery time or next step). 3) "no": a polite no, or a careful answer if the request is risky. Never promise payment or contact outside the marketplace.',
  },
  freelance: {
    context: "Context: a chat between a freelancer and a client (projects, tasks, deadlines, revisions, payments). Keep work and tech terms in English when people normally say them in English.",
    kinds: '1) "answer": a clear, professional answer. 2) "next": agree the next step (scope, price, deadline or what you need from them). 3) "no": a polite no or a careful answer.',
  },
  personal: {
    context: "Context: a friendly personal chat (friends, family, people you know). Keep it warm and natural.",
    kinds: '1) "warm": a warm, kind reply. 2) "fun": a light, friendly or funny reply. 3) "short": a short, simple reply.',
  },
};
let CONTEXT = MODES.general.context;
let MODE = "general";
async function loadMode() {
  const { useMode = "general" } = await chrome.storage.sync.get({ useMode: "general" });
  MODE = MODES[useMode] ? useMode : "general";
  CONTEXT = MODES[MODE].context;
}
void loadMode();
chrome.storage.onChanged.addListener((c, area) => area === "sync" && c.useMode && void loadMode());

// ---------- 1) translation, streamed word by word ----------
async function streamTranslate(text, post) {
  const s = await getSettings();
  const me = vtLanguage(s.myLang);
  const needSpeech = me.speech === "hi-IN" && me.id !== "hi"; // Urdu readers: Hindi voice needs Devanagari text
  const prompt = `Translate a chat message for the reader.
${CONTEXT}${KEEP}
Reader's language: ${langLabel(me)}.

Answer in exactly this format and nothing else:
LANG: <short language code of the message> | <English name of the message's language>
MOOD: <one emoji and 1-3 English words for the sender's mood or intent, for example: 🙂 friendly, ⏰ in a hurry, 😠 upset, 💰 bargaining, ❓ asking, 🙏 thankful>
TRANSLATION: <the message translated naturally and correctly into the reader's language>
MEANING: <one short, simple sentence in the reader's language: what the person wants>${
    needSpeech ? "\nSPEECH: <the same translation in Hindi (Devanagari) script, with simple everyday words that sound natural to an Urdu speaker>" : ""
  }

Message:
"""${text.slice(0, 4000)}"""`;

  post({ type: "meta", readerName: me.name, readerSpeech: me.speech, rate: Number(s.rate) || 1 });
  const viaGroq = async () => {
    const r = await groqAsk(s.groqKey, prompt, false);
    const t = (await r.json()).candidates[0].content.parts[0].text;
    post({ type: "delta", text: t });
    post({ type: "done" });
  };
  if (!s.apiKey) {
    if (s.groqKey) return viaGroq();
    throw new FriendlyError("Add your free Gemini API key in the extension settings (click the extension icon).");
  }
  try {
    return await streamGemini(s, prompt, post);
  } catch (e) {
    if (s.groqKey) return viaGroq();
    throw e;
  }
}

async function streamGemini(s, prompt, post) {

  // The free Gemini server is sometimes slow. If no word arrives within a few seconds,
  // stop waiting and ask another current model instead.
  const FIRST_WORD_MS = 6000;
  const tried = new Set();
  let model = s.model && /lite/i.test(s.model) ? s.model : DEFAULT_MODEL;
  let others = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    tried.add(model);
    const controller = new AbortController();
    let gotWord = false;
    const timer = setTimeout(() => !gotWord && controller.abort(), FIRST_WORD_MS);
    try {
      const res = await postModel(s.apiKey, model, prompt, { stream: true, signal: controller.signal });
      if (!res.ok) {
        if (![404, 500, 503].includes(res.status)) await throwFor(res);
        throw new Error("try another model");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          try {
            const chunk = JSON.parse(line.slice(5));
            const delta = (chunk.candidates?.[0]?.content?.parts || []).map((p) => (p.thought ? "" : p.text || "")).join("");
            if (delta) {
              gotWord = true;
              post({ type: "delta", text: delta });
            }
          } catch {
            // partial line: ignore
          }
        }
      }
      clearTimeout(timer);
      if (model !== s.model) await chrome.storage.local.set({ model });
      post({ type: "done" });
      return;
    } catch (e) {
      clearTimeout(timer);
      if (e instanceof FriendlyError) throw e;
      if (gotWord) {
        post({ type: "done" }); // connection dropped after the answer started: keep what we have
        return;
      }
      others ??= await listModels(s.apiKey);
      const next = others.find((m) => !tried.has(m));
      if (!next) break;
      post({ type: "retry" });
      model = next;
    }
  }
  throw new FriendlyError("Google is slow right now. Please try again in a moment.");
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "vt-translate") return;
  let open = true;
  port.onDisconnect.addListener(() => (open = false));
  const post = (m) => open && port.postMessage(m);
  port.onMessage.addListener((msg) => {
    streamTranslate(String(msg?.text || ""), post).catch((e) =>
      post({ type: "error", error: e instanceof FriendlyError ? e.message : "Something went wrong. Please try again." }),
    );
  });
});

// ---------- 2) reply: what you said (any language) -> their language ----------
const TONES = {
  friendly: "natural, friendly and polite, like a real person chatting",
  professional: "professional and polite: clear, confident, correct grammar, no slang",
  short: "very short and polite: one short sentence if possible",
};
async function toneText(tone) {
  if (!tone) tone = (await getSettings()).tone;
  return TONES[tone] || TONES.friendly;
}

async function writeReply(said, toCode, toName, tone) {
  const known = VT_LANGUAGES.find((l) => l.id === toCode);
  const target = known ? langLabel(known) : toName || toCode || "English";
  const style = await toneText(tone);
  const prompt = `Turn what the user said into a chat message they can send.
${CONTEXT}${KEEP}
The user may have spoken or typed in any language (Urdu, Hindi, English, Arabic, Roman Urdu or mixed). Write the message in ${target}.
Keep the exact meaning. Make it ${style}. Fix grammar and speech-to-text mistakes.
Do not add greetings, signatures or explanations that the user did not say.

What the user said:
"""${said.slice(0, 4000)}"""

Also give "back": your message translated back into ${langLabel(vtLanguage((await getSettings()).myLang))}, so the user can check what it really says.
Reply with JSON only: {"text": "the message", "back": "what it says, in the user's language"}`;
  const res = await request(prompt, { json: true });
  const data = await res.json();
  const raw = (data.candidates?.[0]?.content?.parts || []).map((p) => (p.thought ? "" : p.text || "")).join("");
  try {
    const j = JSON.parse(raw);
    return { text: String(j.text || ""), back: String(j.back || "") };
  } catch {
    throw new FriendlyError("Could not read the answer. Please try again.");
  }
}

// ---------- 2f) fix my writing: same language, cleaner ----------
const REWRITE = {
  fix: "Fix spelling, grammar and punctuation, make it clear and natural, keep the exact meaning and tone. Do not add anything new.",
  shorter: "Make it shorter and simpler, keep the main meaning.",
  longer: "Make it a bit longer and more complete, keep the meaning, do not invent facts.",
  polite: "Make it more polite and kind, keep the meaning.",
  formal: "Make it more formal and professional, keep the meaning.",
  emoji: "Keep the text, add a few fitting emojis.",
};
async function fixWriting(text, style = "fix") {
  const prompt = `Rewrite this message the user wrote. Keep the SAME language and script they used (Roman Urdu stays Roman Urdu, English stays English).
${REWRITE[style] || REWRITE.fix}
${KEEP}
Message:
"""${text.slice(0, 4000)}"""

Reply with JSON only: {"text": "the fixed message"}`;
  const res = await request(prompt, { json: true });
  const data = await res.json();
  const raw = (data.candidates?.[0]?.content?.parts || []).map((p) => (p.thought ? "" : p.text || "")).join("");
  try {
    return String(JSON.parse(raw).text || "");
  } catch {
    throw new FriendlyError("Could not fix it. Please try again.");
  }
}

// ---------- 2g) summarize or explain simply, in the user's language ----------
async function explainText(text, kind = "auto") {
  const me = vtLanguage((await getSettings()).myLang);
  const task =
    kind === "page"
      ? "Summarize this web page in 3-6 short bullet points, then one line: what it is about."
      : "If the text is long, summarize it in 2-5 short bullet points. If it is short or hard, explain it simply, like to a friend.";
  const prompt = `${task}
Write in ${langLabel(me)}. Plain text only, use "• " for bullets, no markdown.
${KEEP}
Text:
"""${text.slice(0, 12000)}"""`;
  const res = await request(prompt);
  const data = await res.json();
  return (data.candidates?.[0]?.content?.parts || []).map((p) => (p.thought ? "" : p.text || "")).join("").trim();
}

// ---------- 2h) speech -> text only (dictation) ----------
async function transcribe(audio, mime) {
  const prompt = `Write exactly what is said in this recording, in the language spoken (Urdu or Hindi in simple Roman letters).
Add normal punctuation. No explanations. If nothing is said, reply with an empty line.`;
  const res = await request([{ inlineData: { mimeType: mime || "audio/webm", data: audio } }, { text: prompt }]);
  const data = await res.json();
  return (data.candidates?.[0]?.content?.parts || []).map((p) => (p.thought ? "" : p.text || "")).join("").trim();
}

// ---------- 2i) a voice note / audio clip -> what was said ----------
async function audioToText(data, mime) {
  if (!data) throw new FriendlyError("Could not read this audio.");
  if (data.length > 26e6) throw new FriendlyError("This audio is too long (max about 15 minutes).");
  const text = await transcribe(data, mime);
  if (!text) throw new FriendlyError("No speech found in this audio.");
  return { text };
}

// ---------- 2j) exchange rates for every currency (free, no key), cached 12 hours ----------
async function getRates(base) {
  base = base.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "USD";
  const key = `rates:${base}`;
  const got = await chrome.storage.local.get({ [key]: null });
  const c = got[key];
  if (c && Date.now() - c.t < 12 * 3600e3) return { rates: c.rates, updated: c.updated };
  const res = await fetch(`https://open.er-api.com/v6/latest/${base}`);
  if (!res.ok) {
    if (c) return { rates: c.rates, updated: c.updated };
    throw new FriendlyError("Could not load exchange rates right now.");
  }
  const j = await res.json();
  if (j.result !== "success") throw new FriendlyError("Unknown currency.");
  await chrome.storage.local.set({ [key]: { t: Date.now(), rates: j.rates, updated: j.time_last_update_utc } });
  return { rates: j.rates, updated: j.time_last_update_utc };
}

// ---------- 2c) three ready replies for a message ----------
async function suggestReplies(text, fromCode, fromName, context = []) {
  const s = await getSettings();
  const me = vtLanguage(s.myLang);
  const known = VT_LANGUAGES.find((l) => l.id === fromCode);
  const theirs = known ? langLabel(known) : fromName || fromCode || "the same language as the message";
  const style = await toneText();
  await loadMode();
  const prompt = `Suggest 3 replies the user can send to the other person's message.
${CONTEXT}${KEEP}
Make each reply ${style}. Never suggest anything risky (sending money, codes or passwords to strangers).
${MODES[MODE].kinds}
For each give "kind", "label" (2-3 English words describing it), "theirs" (the reply written in ${theirs}) and "mine" (the same reply in ${langLabel(me)}, so the user understands it).

${context.length ? `Earlier messages in this chat (oldest first, for context only):\n${context.map((c) => `- ${c.slice(0, 400)}`).join("\n")}\n\n` : ""}Their latest message (reply to this one):
"""${text.slice(0, 3000)}"""

Reply with JSON only: {"replies": [{"kind": "...", "label": "...", "theirs": "...", "mine": "..."}, ...3 items]}`;
  const res = await request(prompt, { json: true });
  const data = await res.json();
  const raw = (data.candidates?.[0]?.content?.parts || []).map((p) => (p.thought ? "" : p.text || "")).join("");
  try {
    return (JSON.parse(raw).replies || []).slice(0, 3).map((r) => ({ kind: String(r.kind || ""), label: String(r.label || ""), theirs: String(r.theirs || ""), mine: String(r.mine || "") }));
  } catch {
    throw new FriendlyError("Could not make suggestions. Please try again.");
  }
}

// ---------- 2e) screenshot: read the text in an image ----------
async function readImage(data, mime) {
  if (!data) throw new FriendlyError("No picture found. Paste a screenshot first.");
  const prompt = `Read all the text in this picture (for example a chat or game screenshot).
Write it exactly as it appears, in its original language, line by line. No explanations.
If there is no text, reply with exactly: NO TEXT`;
  const res = await request([{ inlineData: { mimeType: mime || "image/png", data } }, { text: prompt }]);
  const out = await res.json();
  const text = (out.candidates?.[0]?.content?.parts || []).map((p) => (p.thought ? "" : p.text || "")).join("").trim();
  if (!text || text === "NO TEXT") throw new FriendlyError("No text found in this picture.");
  return text;
}

// ---------- 2d) auto-translate: many short chat messages in one request ----------
async function batchTranslate(texts) {
  if (!texts.length) return [];
  const s = await getSettings();
  const me = vtLanguage(s.myLang);
  const prompt = `Translate each chat message for the reader.
${CONTEXT}${KEEP}
Reader's language: ${langLabel(me)}.
For each message, in the same order: if it is already in the reader's language (or has no real words), give {"same": true}. Otherwise give {"same": false, "translation": "..."}.

Messages (JSON array):
${JSON.stringify(texts)}

Reply with JSON only: {"items": [ ... one object per message ... ]}`;
  const res = await request(prompt, { json: true });
  const data = await res.json();
  const raw = (data.candidates?.[0]?.content?.parts || []).map((p) => (p.thought ? "" : p.text || "")).join("");
  try {
    return (JSON.parse(raw).items || []).map((it) => ({ same: Boolean(it?.same), translation: String(it?.translation || "") }));
  } catch {
    return [];
  }
}

// ---------- 2b) spoken reply: audio -> what you said + the reply in their language ----------
async function replyFromAudio(audio, mime, toCode, toName, tone) {
  const known = VT_LANGUAGES.find((l) => l.id === toCode);
  const target = known ? langLabel(known) : toName || toCode || "English";
  const style = await toneText(tone);
  const prompt = `Listen to the user's voice message.
${CONTEXT}${KEEP}
The user may speak Urdu, Hindi, English, Arabic or a mix of languages.
1) "said": write exactly what the user said, in the language they spoke (write Urdu or Hindi in simple Roman letters).
2) "text": turn it into a chat message in ${target}. Keep the exact meaning, make it ${style}, fix mistakes, and do not add greetings or explanations the user did not say.
3) "back": the "text" translated back into ${langLabel(vtLanguage((await getSettings()).myLang))}, so the user can check it.
Reply with JSON only: {"said": "...", "text": "...", "back": "..."}`;
  const res = await request([{ inlineData: { mimeType: mime || "audio/webm", data: audio } }, { text: prompt }], { json: true });
  const data = await res.json();
  const raw = (data.candidates?.[0]?.content?.parts || []).map((p) => (p.thought ? "" : p.text || "")).join("");
  try {
    const r = JSON.parse(raw);
    return { said: String(r.said || ""), text: String(r.text || ""), back: String(r.back || "") };
  } catch {
    throw new FriendlyError("Could not understand the recording. Please try again.");
  }
}

// The small recording window (the extension's own page, so website mic rules don't apply).
let recording = null; // { tabId (null = side panel), windowId, to, toName, done }

function deliver(tabId, message) {
  if (tabId) chrome.tabs.sendMessage(tabId, message).catch(() => {});
  else chrome.runtime.sendMessage({ ...message, forPanel: true }).catch(() => {});
}

function finishRecording(message) {
  const r = recording;
  recording = null;
  if (!r) return;
  r.done = true;
  if (message) deliver(r.tabId, message);
  if (r.windowId) chrome.windows.remove(r.windowId).catch(() => {});
}

chrome.windows.onRemoved.addListener((windowId) => {
  if (recording && recording.windowId === windowId && !recording.done) {
    const tabId = recording.tabId;
    recording = null;
    deliver(tabId, { type: "vt-record-cancel" });
  }
});

async function startRecording(tabId, to, toName, tone, dictate = false) {
  if (recording) finishRecording({ type: "vt-record-cancel" });
  const win = await chrome.windows.create({
    url: chrome.runtime.getURL("record.html"),
    type: "popup",
    width: 380,
    height: 320,
    focused: true,
  });
  recording = { tabId, windowId: win.id, to, toName, tone, dictate, done: false };
}

// ---------- 3) read aloud when the computer has no voice for a language ----------
let ttsModel = null;
let ttsModels = null; // all voice models on this key; each has its own free limit
async function speakWithGemini(text) {
  const s = await getSettings();
  if (!s.apiKey) throw new FriendlyError("Add your free Gemini API key in the extension settings.");
  if (!ttsModels) {
    const res = await fetch(`${API}/models?pageSize=200`, { headers: { "x-goog-api-key": s.apiKey } });
    const data = res.ok ? await res.json() : { models: [] };
    const version = (name) => parseFloat((/gemini-(\d+(?:\.\d+)?)/.exec(name) || [])[1] || "0");
    ttsModels = (data.models || [])
      .map((m) => m.name.replace(/^models\//, ""))
      .filter((n) => /tts/i.test(n))
      .sort((a, b) => Number(/flash/i.test(b)) - Number(/flash/i.test(a)) || version(b) - version(a));
  }
  if (!ttsModels.length) {
    ttsModels = null;
    throw new FriendlyError("No Gemini voice is available on this API key.");
  }
  let last = null;
  for (const model of ttsModels) {
    const res = await fetch(`${API}/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": s.apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: text.slice(0, 1500) }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: s.voice === "male" ? "Puck" : "Kore" } } },
        },
      }),
    });
    if (res.ok) {
      const data = await res.json();
      const part = (data.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData?.data);
      if (part) return { audio: part.inlineData.data, mime: part.inlineData.mimeType || "audio/L16;rate=24000" };
      continue;
    }
    last = res;
    if (res.status === 401 || res.status === 403) break; // key problem: other models won't help
  }
  if (last && last.status === 429) throw new FriendlyError("Daily free voice limit used up. The voice will work again tomorrow.");
  if (last) await throwFor(last);
  throw new FriendlyError("Could not make the voice. Please try again.");
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const run = async () => {
    if (msg?.type === "vt-reply") return { ok: true, ...(await writeReply(String(msg.text || ""), msg.to, msg.toName, msg.tone)) };
    if (msg?.type === "vt-fix") return { ok: true, text: await fixWriting(String(msg.text || ""), msg.style) };
    if (msg?.type === "vt-explain") return { ok: true, text: await explainText(String(msg.text || ""), msg.kind) };
    if (msg?.type === "vt-audio-translate") return { ok: true, ...(await audioToText(String(msg.data || ""), msg.mime)) };
    if (msg?.type === "vt-rates") return { ok: true, ...(await getRates(String(msg.base || "USD"))) };
    if (msg?.type === "vt-test") {
      const r = await request("Reply with exactly: OK");
      await r.json();
      return { ok: true, via: lastVia };
    }
    if (msg?.type === "vt-ocr") return { ok: true, text: await readImage(String(msg.data || ""), msg.mime) };
    if (msg?.type === "vt-open-top" && _sender.tab?.id) {
      await chrome.tabs.sendMessage(_sender.tab.id, { type: "vt-show-translation", text: String(msg.text || ""), sourceFrame: _sender.frameId || 0 }, { frameId: 0 });
      return { ok: true };
    }
    if (msg?.type === "vt-open-paste" && _sender.tab?.id) {
      await chrome.tabs.sendMessage(_sender.tab.id, { type: "vt-paste" }, { frameId: 0 });
      return { ok: true };
    }
    if (msg?.type === "vt-insert" && _sender.tab?.id) {
      await chrome.tabs.sendMessage(_sender.tab.id, { type: "vt-do-insert", text: String(msg.text || "") }, { frameId: Number(msg.frameId) || 0 });
      return { ok: true };
    }
    if (msg?.type === "vt-suggest")
      return { ok: true, replies: await suggestReplies(String(msg.text || ""), msg.from, msg.fromName, Array.isArray(msg.context) ? msg.context.map(String).slice(-8) : []) };
    if (msg?.type === "vt-batch") return { ok: true, items: await batchTranslate((msg.texts || []).map(String).slice(0, 12)) };
    if (msg?.type === "vt-tts") return { ok: true, ...(await speakWithGemini(String(msg.text || ""))) };
    if (msg?.type === "vt-record-start") {
      await startRecording(_sender.tab?.id ?? null, msg.to, msg.toName, msg.tone, Boolean(msg.dictate));
      return { ok: true };
    }
    if (msg?.type === "vt-record-cancel") {
      finishRecording({ type: "vt-record-cancel", error: msg.error || "" });
      return { ok: true };
    }
    if (msg?.type === "vt-recorded") {
      const r = recording;
      if (!r) return { ok: false };
      try {
        if (r.dictate) {
          const said = await transcribe(String(msg.audio || ""), msg.mime);
          finishRecording({ type: "vt-recorded", dictate: true, said, text: said });
        } else {
          const out = await replyFromAudio(String(msg.audio || ""), msg.mime, r.to, r.toName, r.tone);
          finishRecording({ type: "vt-recorded", said: out.said, text: out.text, back: out.back });
        }
      } catch (e) {
        finishRecording({ type: "vt-record-cancel", error: e instanceof FriendlyError ? e.message : "Something went wrong." });
      }
      return { ok: true };
    }
    if (msg?.type === "vt-settings") {
      // Never send the API key to web pages: only what the page script needs.
      const { myLang, replyLang, rate, showMic, showFab, voice, apiKey } = await getSettings();
      return { ok: true, settings: { myLang, replyLang, rate, showMic, showFab, voice, hasKey: Boolean(apiKey) } };
    }
    return { ok: false, error: "Unknown request" };
  };
  run()
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: e instanceof FriendlyError ? e.message : "Something went wrong. Please try again." }));
  return true; // answer asynchronously
});
