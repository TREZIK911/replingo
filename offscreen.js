// Live subtitles: records the tab's sound in short pieces and sends each piece to the background for translation.
// The tab's sound keeps playing for the user (it is routed back to the speakers).
let stream = null;
let ctx = null;
let recorder = null;
let timer = null;
const PIECE_MS = 7000;

function toBase64(blob) {
  return new Promise((res) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1] || "");
    r.readAsDataURL(blob);
  });
}

function recordPiece() {
  if (!stream) return;
  const chunks = [];
  const type = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
  recorder = new MediaRecorder(stream, { mimeType: type });
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = async () => {
    const blob = new Blob(chunks, { type: "audio/webm" });
    if (blob.size > 2000) chrome.runtime.sendMessage({ type: "vt-sub-chunk", data: await toBase64(blob), mime: "audio/webm" }).catch(() => {});
  };
  recorder.start();
  timer = setTimeout(() => {
    if (recorder && recorder.state === "recording") recorder.stop();
    recordPiece(); // every piece is a complete little file the AI can read on its own
  }, PIECE_MS);
}

async function start(streamId) {
  stop();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
      video: false,
    });
  } catch {
    chrome.runtime.sendMessage({ type: "vt-sub-error", error: "Could not listen to this tab." }).catch(() => {});
    return;
  }
  ctx = new AudioContext();
  ctx.createMediaStreamSource(stream).connect(ctx.destination); // keep the sound audible
  recordPiece();
}

function stop() {
  clearTimeout(timer);
  timer = null;
  try {
    if (recorder && recorder.state === "recording") recorder.stop();
  } catch {}
  recorder = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  ctx?.close().catch(() => {});
  ctx = null;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== "offscreen") return;
  if (msg.type === "sub-start") void start(msg.streamId);
  if (msg.type === "sub-stop") stop();
  sendResponse({ ok: true });
});
