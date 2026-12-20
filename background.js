// Voice Translator — background service worker.
// Adds the right-click menu and talks to Google Gemini with the user's OWN free API key.
// Nothing goes to any other server.

importScripts("languages.js");

const API = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_MODEL = "gemini-2.5-flash";

chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.create({
    id: "vt-translate",
    title: "Translate & explain",
    contexts: ["selection"],
  });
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

async function callModel(apiKey, model, prompt) {
  return fetch(`${API}/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.3 },
    }),
  });
}

// If Google renames its models, pick a current "flash" model automatically.
async function pickModel(apiKey) {
  const res = await fetch(`${API}/models?pageSize=200`, { headers: { "x-goog-api-key": apiKey } });
  if (!res.ok) return null;
  const data = await res.json();
  const usable = (data.models || []).filter(
    (m) =>
      (m.supportedGenerationMethods || []).includes("generateContent") &&
      /flash/i.test(m.name) &&
      !/(image|tts|audio|live|embedding|thinking)/i.test(m.name),
  );
  usable.sort((a, b) => Number(/lite/i.test(a.name)) - Number(/lite/i.test(b.name)));
  return usable.length ? usable[0].name.replace(/^models\//, "") : null;
}

async function askGemini(prompt) {
  const s = await getSettings();
  if (!s.apiKey) throw new FriendlyError("Add your free Gemini API key in the extension settings (click the extension icon).");

  let model = s.model || DEFAULT_MODEL;
  let res = await callModel(s.apiKey, model, prompt);
  if (res.status === 404) {
    const picked = await pickModel(s.apiKey);
    if (picked) {
      model = picked;
      await chrome.storage.local.set({ model });
      res = await callModel(s.apiKey, model, prompt);
    }
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new FriendlyError("Your Gemini API key was not accepted. Check it in the extension settings.");
  }
  if (res.status === 429) throw new FriendlyError("Free limit reached for now. Please try again in a minute.");
  if (!res.ok) throw new FriendlyError("The translator is busy. Please try again.");

  const data = await res.json();
  const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  try {
    return JSON.parse(text);
  } catch {
    throw new FriendlyError("Could not read the answer. Please try again.");
  }
}

function langLabel(lang) {
  return lang.id === "ur-Latn" ? "Roman Urdu (Urdu written in English letters, NOT Urdu script)" : lang.name.replace(/\s*\(.*\)$/, "");
}

async function translate(text) {
  const s = await getSettings();
  const me = vtLanguage(s.myLang);
  const prompt = `You help people understand messages written in other languages.
Reader's language: ${langLabel(me)}.

Message:
"""${text.slice(0, 4000)}"""

Reply with JSON only, with these keys:
"source_language": the English name of the message's language,
"source_code": the short language code of the message (like "ar", "en", "tr"),
"translation": the message translated naturally into the reader's language,
"meaning": one or two short, simple sentences in the reader's language that explain what the writer wants or means, including the tone (for example: asking a question, angry, friendly, urgent),
"speech": the same translation written in the normal script of the reader's language, for reading aloud${me.id === "ur-Latn" ? " (use Urdu script here)" : ""}.
If the message is already in the reader's language, keep "translation" the same and still explain the meaning.`;
  const r = await askGemini(prompt);
  return {
    sourceLanguage: String(r.source_language || ""),
    sourceCode: String(r.source_code || ""),
    translation: String(r.translation || ""),
    meaning: String(r.meaning || ""),
    speech: String(r.speech || r.translation || ""),
    readerSpeech: me.speech,
    readerName: me.name,
    rate: Number(s.rate) || 1,
  };
}

async function writeReply(spoken, toId) {
  const s = await getSettings();
  const from = vtLanguage(s.myLang);
  const to = vtLanguage(toId || s.replyLang);
  const prompt = `Turn what the user said out loud into a chat message they can send.
The user spoke in ${langLabel(from)}. Write the message in ${langLabel(to)}.
Keep the exact meaning. Make it sound natural, friendly and polite, like a real person chatting. Fix grammar and speech mistakes.
Do not add greetings, signatures or explanations that the user did not say.

What the user said:
"""${spoken.slice(0, 4000)}"""

Reply with JSON only: {"text": "the message"}`;
  const r = await askGemini(prompt);
  return String(r.text || "");
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const run = async () => {
    if (msg?.type === "vt-translate") return { ok: true, data: await translate(String(msg.text || "")) };
    if (msg?.type === "vt-reply") return { ok: true, text: await writeReply(String(msg.text || ""), msg.to) };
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
