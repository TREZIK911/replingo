// Voice Translator — background service worker.
// Right-click menu + calls to Google Gemini with the user's OWN free API key. Nothing goes to any other server.

importScripts("languages.js");

const API = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_MODEL = "gemini-3.5-flash-lite";

chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.create({ id: "vt-translate", title: "Translate & explain", contexts: ["selection"] });
  // First install: open the settings page so the user can choose a language and add their key.
  if (details.reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("popup.html") });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "vt-translate" || !tab?.id || !info.selectionText) return;
  chrome.tabs.sendMessage(tab.id, { type: "vt-show-translation", text: info.selectionText }).catch(() => {});
});

async function getSettings() {
  const sync = await chrome.storage.sync.get({ myLang: "en", replyLang: "en", rate: 1, showMic: true });
  const local = await chrome.storage.local.get({ apiKey: "", model: "" });
  return { ...sync, ...local };
}

class FriendlyError extends Error {}

// ---------- Gemini requests ----------
let thinkingOff = true; // newer models "think" before answering (slow); translation does not need it

function thinkingConfig(model) {
  return /gemini-2\./.test(model) ? { thinkingBudget: 0 } : { thinkingLevel: "minimal" };
}

async function postModel(apiKey, model, prompt, { stream = false, json = false } = {}) {
  const url = `${API}/models/${encodeURIComponent(model)}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`;
  const send = (noThinking) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          ...(json ? { responseMimeType: "application/json" } : {}),
          ...(noThinking ? { thinkingConfig: thinkingConfig(model) } : {}),
        },
      }),
    });
  let res = await send(thinkingOff);
  if (thinkingOff && res.status === 400) {
    const reason = await res.clone().text().catch(() => "");
    if (/thinking/i.test(reason)) {
      thinkingOff = false; // this model does not accept it: ask normally from now on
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
    .sort((a, b) => version(b) - version(a) || Number(/preview/i.test(a)) - Number(/preview/i.test(b)));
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
async function request(prompt, opts) {
  const s = await getSettings();
  if (!s.apiKey) throw new FriendlyError("Add your free Gemini API key in the extension settings (click the extension icon).");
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

const CONTEXT = `Context: this is a chat between buyers and sellers on online marketplaces (game items, game accounts, game services and boosting, freelance work).
Use the most likely meaning in this context. Keep game and trade words in English when people normally say them in English (for example: walls, gems, gold, account, order, price, offer, boosting, delivery, level, TH, rank).`;

// ---------- 1) translation, streamed word by word ----------
async function streamTranslate(text, post) {
  const s = await getSettings();
  const me = vtLanguage(s.myLang);
  const needSpeech = me.speech === "hi-IN" && me.id !== "hi"; // Urdu readers: Hindi voice needs Devanagari text
  const prompt = `Translate a chat message for the reader.
${CONTEXT}
Reader's language: ${langLabel(me)}.

Answer in exactly this format and nothing else:
LANG: <short language code of the message> | <English name of the message's language>
TRANSLATION: <the message translated naturally and correctly into the reader's language>
MEANING: <one short, simple sentence in the reader's language: what the person wants>${
    needSpeech ? "\nSPEECH: <the same translation in Hindi (Devanagari) script, with simple everyday words that sound natural to an Urdu speaker>" : ""
  }

Message:
"""${text.slice(0, 4000)}"""`;

  post({ type: "meta", readerName: me.name, readerSpeech: me.speech, rate: Number(s.rate) || 1 });
  const res = await request(prompt, { stream: true });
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
        if (delta) post({ type: "delta", text: delta });
      } catch {
        // partial line: ignore
      }
    }
  }
  post({ type: "done" });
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
async function writeReply(said, toCode, toName) {
  const known = VT_LANGUAGES.find((l) => l.id === toCode);
  const target = known ? langLabel(known) : toName || toCode || "English";
  const prompt = `Turn what the user said into a chat message they can send.
${CONTEXT}
The user may have spoken or typed in any language (Urdu, Hindi, English, Arabic, Roman Urdu or mixed). Write the message in ${target}.
Keep the exact meaning. Make it natural, friendly and polite, like a real person chatting. Fix grammar and speech-to-text mistakes.
Do not add greetings, signatures or explanations that the user did not say.

What the user said:
"""${said.slice(0, 4000)}"""

Reply with JSON only: {"text": "the message"}`;
  const res = await request(prompt, { json: true });
  const data = await res.json();
  const raw = (data.candidates?.[0]?.content?.parts || []).map((p) => (p.thought ? "" : p.text || "")).join("");
  try {
    return String(JSON.parse(raw).text || "");
  } catch {
    throw new FriendlyError("Could not read the answer. Please try again.");
  }
}

// ---------- 3) read aloud when the computer has no voice for a language ----------
let ttsModel = null;
async function speakWithGemini(text) {
  const s = await getSettings();
  if (!s.apiKey) throw new FriendlyError("Add your free Gemini API key in the extension settings.");
  if (!ttsModel) {
    const res = await fetch(`${API}/models?pageSize=200`, { headers: { "x-goog-api-key": s.apiKey } });
    const data = res.ok ? await res.json() : { models: [] };
    const version = (name) => parseFloat((/gemini-(\d+(?:\.\d+)?)/.exec(name) || [])[1] || "0");
    ttsModel =
      (data.models || [])
        .map((m) => m.name.replace(/^models\//, ""))
        .filter((n) => /tts/i.test(n) && /flash/i.test(n))
        .sort((a, b) => version(b) - version(a))[0] || null;
  }
  if (!ttsModel) throw new FriendlyError("No voice is available for this language.");
  const res = await fetch(`${API}/models/${encodeURIComponent(ttsModel)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": s.apiKey },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: text.slice(0, 1500) }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } },
      },
    }),
  });
  if (res.status === 404) ttsModel = null;
  if (!res.ok) await throwFor(res);
  const data = await res.json();
  const part = (data.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData?.data);
  if (!part) throw new FriendlyError("Could not make the voice. Please try again.");
  return { audio: part.inlineData.data, mime: part.inlineData.mimeType || "audio/L16;rate=24000" };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const run = async () => {
    if (msg?.type === "vt-reply") return { ok: true, text: await writeReply(String(msg.text || ""), msg.to, msg.toName) };
    if (msg?.type === "vt-tts") return { ok: true, ...(await speakWithGemini(String(msg.text || ""))) };
    if (msg?.type === "vt-settings") {
      // Never send the API key to web pages: only what the page script needs.
      const { myLang, replyLang, rate, showMic, apiKey } = await getSettings();
      return { ok: true, settings: { myLang, replyLang, rate, showMic, hasKey: Boolean(apiKey) } };
    }
    return { ok: false, error: "Unknown request" };
  };
  run()
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: e instanceof FriendlyError ? e.message : "Something went wrong. Please try again." }));
  return true; // answer asynchronously
});
