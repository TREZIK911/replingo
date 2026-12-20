// First-run setup: language, use, key, and a real test request.
const $ = (id) => document.getElementById(id);

(async () => {
  const sync = await chrome.storage.sync.get({ myLang: "en", useMode: "general" });
  const local = await chrome.storage.local.get({ apiKey: "" });
  for (const l of VT_LANGUAGES) {
    const o = document.createElement("option");
    o.value = l.id;
    o.textContent = l.name;
    $("myLang").append(o);
  }
  $("myLang").value = sync.myLang;
  $("useMode").value = sync.useMode;
  $("apiKey").value = local.apiKey;
})();

$("save").addEventListener("click", async () => {
  const key = $("apiKey").value.trim();
  const out = $("result");
  await chrome.storage.sync.set({ myLang: $("myLang").value, useMode: $("useMode").value });
  await chrome.storage.local.set({ apiKey: key, model: "" });
  if (!key) {
    out.className = "bad";
    out.textContent = "Saved. Add your key to start translating.";
    return;
  }
  out.className = "";
  out.textContent = "Testing…";
  const r = await new Promise((res) => chrome.runtime.sendMessage({ type: "vt-test" }, (x) => res(x || { ok: false })));
  if (r.ok) {
    out.className = "ok";
    out.textContent = "✓ All set! Open any chat and try it.";
  } else {
    out.className = "bad";
    out.textContent = r.error || "The key did not work. Check it and try again.";
  }
});
