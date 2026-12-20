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
  const sync = await chrome.storage.sync.get({ myLang: "en", replyLang: "en", rate: 1, showMic: true, showFab: true, knowEnglish: true, autoAll: false, theme: "ocean", voice: "female", quickReplies: ["Thanks for your order! I am starting now.","Your order is done. Please check and confirm the order.","Please give me 10 minutes.","Please keep all payment and chat inside this website, it keeps both of us safe.","Thank you! Please leave a review if you are happy."], keepWords: "" });
  const local = await chrome.storage.local.get({ apiKey: "" });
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
    voice: $("voice").value,
    quickReplies: $("quickReplies").value.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 30),
    keepWords: $("keepWords").value.slice(0, 3000),
  });
  // The key is kept only on this computer (local storage), never synced.
  await chrome.storage.local.set({ apiKey: $("apiKey").value.trim(), model: "" });
  $("saved").textContent = "Saved ✓";
  setTimeout(() => ($("saved").textContent = ""), 2000);
});

void load();
vtRenderHotkeyEditor(document.getElementById("hotkeys"));
