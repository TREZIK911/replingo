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
  const sync = await chrome.storage.sync.get({ myLang: "en", replyLang: "en", rate: 1, showMic: true, showFab: true, knowEnglish: true, voice: "female" });
  const local = await chrome.storage.local.get({ apiKey: "" });
  fill($("myLang"), sync.myLang);
  fill($("replyLang"), sync.replyLang);
  $("rate").value = String(sync.rate);
  $("showMic").checked = Boolean(sync.showMic);
  $("showFab").checked = Boolean(sync.showFab);
  $("knowEnglish").checked = Boolean(sync.knowEnglish);
  $("voice").value = sync.voice === "male" ? "male" : "female";
  $("apiKey").value = local.apiKey;
}

$("save").addEventListener("click", async () => {
  await chrome.storage.sync.set({
    myLang: $("myLang").value,
    replyLang: $("replyLang").value,
    rate: Number($("rate").value) || 1,
    showMic: $("showMic").checked,
    showFab: $("showFab").checked,
    knowEnglish: $("knowEnglish").checked,
    voice: $("voice").value,
  });
  // The key is kept only on this computer (local storage), never synced.
  await chrome.storage.local.set({ apiKey: $("apiKey").value.trim(), model: "" });
  $("saved").textContent = "Saved ✓";
  setTimeout(() => ($("saved").textContent = ""), 2000);
});

void load();
