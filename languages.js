// Languages the user can pick. "speech" is the voice/mic language code used by Chrome.
// Urdu / Roman Urdu: Chrome and Windows usually have no Urdu voice, so they are read aloud with the
// natural Google Hindi voice (spoken Hindi and Urdu sound almost the same).
var VT_LANGUAGES = [
  { id: "en", name: "English", speech: "en-US" },
  { id: "ur", name: "Urdu (اردو)", speech: "hi-IN", mic: "ur-PK" },
  { id: "ur-Latn", name: "Roman Urdu", speech: "hi-IN", mic: "ur-PK" },
  { id: "hi", name: "Hindi", speech: "hi-IN" },
  { id: "ar", name: "Arabic", speech: "ar-SA" },
  { id: "tr", name: "Turkish", speech: "tr-TR" },
  { id: "ru", name: "Russian", speech: "ru-RU" },
  { id: "es", name: "Spanish", speech: "es-ES" },
  { id: "pt", name: "Portuguese", speech: "pt-BR" },
  { id: "fr", name: "French", speech: "fr-FR" },
  { id: "de", name: "German", speech: "de-DE" },
  { id: "it", name: "Italian", speech: "it-IT" },
  { id: "nl", name: "Dutch", speech: "nl-NL" },
  { id: "pl", name: "Polish", speech: "pl-PL" },
  { id: "uk", name: "Ukrainian", speech: "uk-UA" },
  { id: "fa", name: "Persian", speech: "fa-IR" },
  { id: "bn", name: "Bengali", speech: "bn-BD" },
  { id: "id", name: "Indonesian", speech: "id-ID" },
  { id: "vi", name: "Vietnamese", speech: "vi-VN" },
  { id: "th", name: "Thai", speech: "th-TH" },
  { id: "fil", name: "Filipino", speech: "fil-PH" },
  { id: "zh", name: "Chinese", speech: "zh-CN" },
  { id: "ja", name: "Japanese", speech: "ja-JP" },
  { id: "ko", name: "Korean", speech: "ko-KR" }
];

function vtLanguage(id) {
  for (var i = 0; i < VT_LANGUAGES.length; i++) if (VT_LANGUAGES[i].id === id) return VT_LANGUAGES[i];
  return VT_LANGUAGES[0];
}
