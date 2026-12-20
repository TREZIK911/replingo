// Small recording window (the extension's own page, so website microphone rules don't apply).
// Records your voice, then the background asks Gemini to write the reply in the other person's language.
const MAX_SECONDS = 60;
const $ = (id) => document.getElementById(id);
let recorder = null;
let stream = null;
let chunks = [];
let seconds = 0;
let timer = null;
let finished = false;

function setStatus(text, live = false) {
  $("status").replaceChildren();
  if (live) {
    const dot = document.createElement("span");
    dot.className = "dot";
    $("status").append(dot);
  }
  $("status").append(text);
}

function cleanup() {
  clearInterval(timer);
  stream?.getTracks().forEach((t) => t.stop());
}

function cancel() {
  if (finished) return;
  finished = true;
  cleanup();
  chrome.runtime.sendMessage({ type: "vt-record-cancel" });
  window.close();
}

async function start() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    setStatus("Microphone not allowed. Click the 🎤/🔒 icon in this window's address bar, allow it, and try again.");
    return;
  }

  // Simple level meter, so you can see the mic hears you.
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const draw = () => {
    if (finished) return;
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
    $("level").style.width = `${Math.min(100, peak * 1.6)}%`;
    requestAnimationFrame(draw);
  };
  draw();

  const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
  recorder = new MediaRecorder(stream, { mimeType: mime });
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = async () => {
    cleanup();
    if (finished) return;
    finished = true;
    const blob = new Blob(chunks, { type: "audio/webm" });
    if (blob.size < 2000) {
      chrome.runtime.sendMessage({ type: "vt-record-cancel", error: "Nothing was heard. Try again a little louder." });
      window.close();
      return;
    }
    setStatus("Writing your reply…");
    const base64 = await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(",")[1] || "");
      r.readAsDataURL(blob);
    });
    chrome.runtime.sendMessage({ type: "vt-recorded", audio: base64, mime: "audio/webm" });
    // the background closes this window when the reply is ready
  };
  recorder.start();
  $("stop").disabled = false;
  setStatus("Listening… speak, then press Stop", true);
  timer = setInterval(() => {
    seconds++;
    $("time").textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    if (seconds >= MAX_SECONDS) recorder.stop();
  }, 1000);
}

$("stop").addEventListener("click", () => {
  $("stop").disabled = true;
  recorder?.state === "recording" && recorder.stop();
});
$("cancel").addEventListener("click", cancel);
window.addEventListener("beforeunload", () => {
  if (!finished) chrome.runtime.sendMessage({ type: "vt-record-cancel" });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") cancel();
  if (e.key === "Enter" && !$("stop").disabled) $("stop").click();
});

void start();
