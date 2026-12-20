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

    // Loudness of every 20 ms window; speech is much louder than the hiss at the end.
    const win = Math.round(rate * 0.02);
    const rms = [];
    for (let i = 0; i < samples.length; i += win) {
      let sum = 0;
      const end = Math.min(samples.length, i + win);
      for (let j = i; j < end; j++) sum += samples[j] * samples[j];
      rms.push(Math.sqrt(sum / Math.max(1, end - i)));
    }
    const loudest = Math.max(1, ...rms);
    let lastSpeech = rms.length - 1;
    while (lastSpeech > 0 && rms[lastSpeech] < loudest * 0.12) lastSpeech--;
    const cut = Math.min(samples.length, (lastSpeech + 1) * win + Math.round(rate * 0.08));
    const out = samples.slice(0, cut);
    const fade = Math.min(out.length, Math.round(rate * 0.12));
    for (let i = 0; i < fade; i++) {
      const k = out.length - 1 - i;
      out[k] = Math.round(out[k] * (i / fade) * (i / fade));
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

  function computerVoice(text, lang, rate) {
    if (!("speechSynthesis" in window)) return false;
    const voices = speechSynthesis.getVoices();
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
        if (!computerVoice(text, lang, rate) && button) button.title = res.error || "No voice available";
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
