// Keyboard shortcuts: chosen by the user inside the extension (works the same in Chrome, Opera, Edge, Brave).
var VT_HOTKEY_ACTIONS = [
  { id: "translate", label: "Translate selected text (nothing selected: open the paste box)", def: "Alt+T" },
  { id: "replyBox", label: "In a chat box: turn your text into their language", def: "Ctrl+Enter" },
  { id: "dictate", label: "In a chat box: type what I say (voice typing, no translation)", def: "Alt+V" },
  { id: "fix", label: "In a chat box: fix spelling and grammar (same language)", def: "Alt+G" },
  { id: "mic", label: "In a chat box: speak your reply (🎤)", def: "Alt+M" },
  { id: "paste", label: "Open the paste box", def: "Alt+P" },
  { id: "auto", label: "Auto-translate on this site: on / off", def: "Alt+A" },
];
// Keys the browser keeps for itself: pages never receive them.
var VT_RESERVED = ["Ctrl+T", "Ctrl+W", "Ctrl+N", "Ctrl+Shift+N", "Ctrl+Shift+T", "Ctrl+Tab", "Ctrl+Shift+Tab", "Ctrl+L", "Ctrl+R", "F5", "Alt+F4", "Ctrl+Q", "Ctrl+H", "Ctrl+J", "Ctrl+D", "Ctrl+P", "Ctrl+F", "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+Z", "Ctrl+A"];

function vtDefaultHotkeys() {
  var o = {};
  VT_HOTKEY_ACTIONS.forEach(function (a) { o[a.id] = a.def; });
  return o;
}

/** "Ctrl+Shift+K" style name for a key press; "" for a lone modifier key. */
function vtComboFromEvent(e) {
  var k = e.key;
  if (["Control", "Shift", "Alt", "Meta", "AltGraph"].indexOf(k) >= 0) return "";
  if (/^Key[A-Z]$/.test(e.code)) k = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) k = e.code.slice(5);
  else if (k === " ") k = "Space";
  else if (k.length === 1) k = k.toUpperCase();
  var parts = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Meta");
  parts.push(k);
  return parts.join("+");
}

/** Draws the "change shortcut" list into a container (side panel and settings page). */
function vtRenderHotkeyEditor(container) {
  chrome.storage.sync.get({ hotkeys: vtDefaultHotkeys() }).then(function (got) {
    var keys = Object.assign(vtDefaultHotkeys(), got.hotkeys || {});
    container.replaceChildren();
    var note = document.createElement("p");
    note.className = "hk-note";
    note.textContent = "Click a key button, then press the new keys. Esc = cancel, Backspace = turn off.";
    container.append(note);
    VT_HOTKEY_ACTIONS.forEach(function (a) {
      var row = document.createElement("div");
      row.className = "hk-row";
      var label = document.createElement("span");
      label.textContent = a.label;
      var btn = document.createElement("button");
      btn.className = "hk-key";
      btn.type = "button";
      btn.textContent = keys[a.id] || "Off";
      btn.addEventListener("click", function () {
        btn.textContent = "Press keys…";
        btn.classList.add("hk-wait");
        function onKey(e) {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === "Escape") return done(keys[a.id]);
          if (e.key === "Backspace" || e.key === "Delete") return done("");
          var combo = vtComboFromEvent(e);
          if (!combo) return;
          var needsMod = !/^F\d{1,2}$/.test(combo) && combo.indexOf("+") < 0;
          if (needsMod) return flash("Use Ctrl, Alt or Shift with a key");
          if (VT_RESERVED.indexOf(combo) >= 0) return flash(combo + " belongs to the browser");
          for (var id in keys) if (id !== a.id && keys[id] === combo) return flash(combo + " is already used");
          done(combo);
        }
        function flash(msg) {
          btn.textContent = msg;
          setTimeout(function () { if (btn.classList.contains("hk-wait")) btn.textContent = "Press keys…"; }, 1400);
        }
        function done(value) {
          window.removeEventListener("keydown", onKey, true);
          btn.classList.remove("hk-wait");
          keys[a.id] = value;
          btn.textContent = value || "Off";
          chrome.storage.sync.set({ hotkeys: keys });
        }
        window.addEventListener("keydown", onKey, true);
      });
      row.append(label, btn);
      container.append(row);
    });
    var reset = document.createElement("button");
    reset.type = "button";
    reset.textContent = "Reset to default";
    reset.className = "hk-reset";
    reset.addEventListener("click", function () {
      chrome.storage.sync.set({ hotkeys: vtDefaultHotkeys() }).then(function () { vtRenderHotkeyEditor(container); });
    });
    container.append(reset);
  });
}
