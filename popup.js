// Settings page (opens from the extension icon, and once after install).
const $ = (id) => document.getElementById(id);

function fill(select, value) {
  for (const l of VT_LANGUAGES) {
    const o = document.createElement("option");
    o.value = l.id;
    o.textContent = l.name;
    if (l.id === value) o.selected = true;
    select.append(o);
  }
}

async function load() {
  const sync = await chrome.storage.sync.get({ myLang: "en", replyLang: "en", rate: 1, showMic: true, showFab: true, knowEnglish: true, autoAll: false, theme: "ocean", useMode: "general", offSites: [], homeCurrency: "", dblWord: false, voice: "female", quickReplies: ["Thank you so much!","Please give me a few minutes.","Sure, no problem.","Can you send me more details please?","Sorry, I can't do that."], keepWords: "" });
  const local = await chrome.storage.local.get({ apiKey: "", groqKey: "", backupProvider: "", backupKey: "", backupUrl: "", backupModel: "" });
  fill($("myLang"), sync.myLang);
  fill($("replyLang"), sync.replyLang);
  $("rate").value = String(sync.rate);
  $("showMic").checked = Boolean(sync.showMic);
  $("showFab").checked = Boolean(sync.showFab);
  $("knowEnglish").checked = Boolean(sync.knowEnglish);
  $("autoAll").checked = Boolean(sync.autoAll);
  for (const [id, t] of Object.entries(VT_THEMES)) {
    const o = document.createElement("option");
    o.value = id;
    o.textContent = t.name;
    $("theme").append(o);
  }
  $("theme").value = VT_THEMES[sync.theme] ? sync.theme : "ocean";
  $("voice").value = sync.voice === "male" ? "male" : "female";
  $("apiKey").value = local.apiKey;
  $("backupProvider").value = local.backupProvider || (local.groqKey ? "groq" : "");
  $("backupKey").value = local.backupKey || local.groqKey || "";
  $("backupUrl").value = local.backupUrl;
  $("backupModel").value = local.backupModel;
  $("offSites").value = (sync.offSites || []).join("\n");
  showUrlRow();
  $("useMode").value = sync.useMode;
  $("homeCurrency").value = sync.homeCurrency;
  $("dblWord").checked = Boolean(sync.dblWord);
  $("quickReplies").value = sync.quickReplies.join("\n");
  $("keepWords").value = sync.keepWords;
}

$("save").addEventListener("click", async () => {
  await chrome.storage.sync.set({
    myLang: $("myLang").value,
    replyLang: $("replyLang").value,
    rate: Number($("rate").value) || 1,
    showMic: $("showMic").checked,
    showFab: $("showFab").checked,
    knowEnglish: $("knowEnglish").checked,
    autoAll: $("autoAll").checked,
    theme: $("theme").value,
    useMode: $("useMode").value,
    homeCurrency: $("homeCurrency").value.trim().toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3),
    dblWord: $("dblWord").checked,
    offSites: $("offSites").value.split("\n").map((s) => s.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean),
    voice: $("voice").value,
    quickReplies: $("quickReplies").value.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 30),
    keepWords: $("keepWords").value.slice(0, 3000),
  });
  // The key is kept only on this computer (local storage), never synced.
  const provider = $("backupProvider").value;
  const url = $("backupUrl").value.trim();
  // An address of your own (Ollama, custom) needs your OK before the extension may talk to it.
  if ((provider === "ollama" || provider === "custom") && url) {
    try {
      const u = new URL(url);
      await chrome.permissions.request({ origins: [`${u.protocol}//${u.hostname}/*`] });
    } catch {}
  } else if (provider === "ollama") {
    await chrome.permissions.request({ origins: ["http://localhost/*"] }).catch(() => {});
  }
  await chrome.storage.local.set({
    apiKey: $("apiKey").value.trim(),
    backupProvider: provider,
    backupKey: $("backupKey").value.trim(),
    backupUrl: url,
    backupModel: $("backupModel").value.trim(),
    groqKey: "",
    model: "",
  });
  $("saved").textContent = "Saved ✓";
  setTimeout(() => ($("saved").textContent = ""), 2000);
});

void load();
vtRenderHotkeyEditor(document.getElementById("hotkeys"));


function showUrlRow() {
  const p = $("backupProvider").value;
  $("urlRow").hidden = !(p === "custom" || p === "ollama");
}
$("backupProvider").addEventListener("change", showUrlRow);

// ---------- export / import (keys are NOT included, for your safety) ----------
$("exportBtn").addEventListener("click", async () => {
  const sync = await chrome.storage.sync.get(null);
  const { learn = [] } = await chrome.storage.local.get({ learn: [] });
  const blob = new Blob([JSON.stringify({ app: "Replingo", version: 1, sync, learn }, null, 2)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "replingo-settings.json" });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
$("importBtn").addEventListener("click", () => $("importFile").click());
$("importFile").addEventListener("change", async () => {
  const f = $("importFile").files?.[0];
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (data.app !== "Replingo" || typeof data.sync !== "object") throw new Error();
    await chrome.storage.sync.set(data.sync);
    if (Array.isArray(data.learn)) await chrome.storage.local.set({ learn: data.learn });
    $("saved").textContent = "Imported ✓ (your API keys were not changed)";
    setTimeout(() => location.reload(), 1200);
  } catch {
    $("saved").textContent = "That file is not a Replingo settings file.";
  }
});
