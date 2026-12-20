// Shared read-aloud code (used by the page card and the side panel).
// Always tries the Gemini voice first, so every language sounds like the SAME chosen voice.
// Falls back to the computer's own voice if Gemini is not available.
var VT_AUDIO = (() => {
  let player = null;
  const cache = new Map(); // text -> object URL (so "Listen" again is instant)

  // Gemini audio (raw 16-bit PCM) -> WAV, with the noisy tail cut off and a soft fade-out.
  function pcmToWav(base64, mime) {
    const rate = Number((/rate=(\d+)/.exec(mime) || [])[1]) || 24000;
    const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
    const samples = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));

    // Per 20 ms window: loudness (rms) and "buzziness" (zero-crossing rate).
    // The static at the end of Gemini audio is as loud as speech but crosses zero far more often.
    const win = Math.round(rate * 0.02);
    const rms = [];
    const zcr = [];
    for (let i = 0; i < samples.length; i += win) {
      let sum = 0;
      let crossings = 0;
      const end = Math.min(samples.length, i + win);
      for (let j = i; j < end; j++) {
        sum += samples[j] * samples[j];
        if (j > i && (samples[j] >= 0) !== (samples[j - 1] >= 0)) crossings++;
      }
      rms.push(Math.sqrt(sum / Math.max(1, end - i)));
      zcr.push(crossings / Math.max(1, end - i));
    }
    // Typical speech loudness = median of the clearly-voiced windows; the tail hiss is far below it.
    const loudest = Math.max(1, ...rms);
    const voiced = rms.filter((x) => x > loudest * 0.1).sort((x, y) => x - y);
    const typical = voiced.length ? voiced[Math.floor(voiced.length / 2)] : loudest;
    const threshold = typical * 0.35;
    let lastSpeech = rms.length - 1;
    const isTail = (k) => rms[k] < threshold || zcr[k] > 0.3; // quiet, or hiss/static
    while (lastSpeech > 0 && isTail(lastSpeech)) lastSpeech--;
    // Gemini sometimes adds a burst of garbled sound AFTER a short silence at the end.
    // If the last ~1.2 s comes after a clear pause (≥ 250 ms), cut at that pause.
    const quiet = (k) => rms[k] < typical * 0.12;
    const winsPerSec = rate / win;
    const tailMax = Math.round(1.2 * winsPerSec);
    const gapMin = Math.round(0.25 * winsPerSec);
    for (let k = lastSpeech; k > Math.max(0, lastSpeech - tailMax); k--) {
      if (!quiet(k)) continue;
      let g = k;
      while (g > 0 && quiet(g - 1)) g--;
      if (k - g + 1 >= gapMin && g > rms.length * 0.5) {
        lastSpeech = g - 1;
        break;
      }
      k = g;
    }
    const cut = Math.min(samples.length, (lastSpeech + 1) * win + Math.round(rate * 0.05));
    const out = samples.slice(0, cut);
    const fade = Math.min(out.length, Math.round(rate * 0.1));
    for (let i = 0; i < fade; i++) {
      const k = out.length - 1 - i;
      const g = i / fade;
      out[k] = Math.round(out[k] * g * g);
    }

    const pcm = new Uint8Array(out.buffer);
    const buf = new ArrayBuffer(44 + pcm.length);
    const v = new DataView(buf);
    const w = (o, s) => [...s].forEach((ch, k) => v.setUint8(o + k, ch.charCodeAt(0)));
    w(0, "RIFF"); v.setUint32(4, 36 + pcm.length, true); w(8, "WAVE"); w(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, "data"); v.setUint32(40, pcm.length, true);
    new Uint8Array(buf, 44).set(pcm);
    return new Blob([buf], { type: "audio/wav" });
  }

  function stop() {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    if (player) {
      player.pause();
      player = null;
    }
  }

  async function computerVoice(text, lang, rate) {
    if (!("speechSynthesis" in window)) return false;
    let voices = speechSynthesis.getVoices();
    if (!voices.length) {
      // the voice list loads late the first time
      await new Promise((r) => {
        speechSynthesis.addEventListener("voiceschanged", r, { once: true });
        setTimeout(r, 1500);
      });
      voices = speechSynthesis.getVoices();
    }
    const prefix = lang.split("-")[0].toLowerCase();
    const same = voices.filter((v) => v.lang.toLowerCase() === lang.toLowerCase() || v.lang.toLowerCase().startsWith(prefix));
    if (!same.length) return false;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = rate || 1;
    u.voice = same.find((v) => /google/i.test(v.name)) || same[0];
    speechSynthesis.speak(u);
    return true;
  }

  /** ask = function sending a message to the background and returning its answer. */
  async function speak(ask, text, lang, rate, button) {
    if (!text) return;
    stop();
    let url = cache.get(text);
    if (!url) {
      const label = button ? button.textContent : "";
      if (button) {
        button.disabled = true;
        button.textContent = "…";
      }
      const res = await ask({ type: "vt-tts", text });
      if (button) {
        button.disabled = false;
        button.textContent = label;
      }
      if (!res.ok) {
        const spoke = await computerVoice(text, lang, rate);
        if (button) {
          // show WHY, visibly, for a few seconds
          button.title = res.error || "No voice available";
          button.textContent = spoke ? "🔊 (PC voice)" : `⚠ ${res.error || "No voice available"}`;
          setTimeout(() => (button.textContent = label), spoke ? 3000 : 8000);
        }
        return;
      }
      url = URL.createObjectURL(pcmToWav(res.audio, res.mime));
      cache.set(text, url);
      if (cache.size > 20) {
        const [oldText, oldUrl] = cache.entries().next().value;
        URL.revokeObjectURL(oldUrl);
        cache.delete(oldText);
      }
    }
    player = new Audio(url);
    player.playbackRate = rate || 1;
    void player.play();
  }

  if ("speechSynthesis" in window) speechSynthesis.getVoices();
  return { speak, stop };
})();
