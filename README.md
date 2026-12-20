<p align="center"><img src="docs/logo.png" width="96" alt="Replingo logo"></p>

<h1 align="center">Replingo</h1>
<p align="center"><b>Translate any language. Reply in theirs — by typing or speaking.</b><br>
A free, open-source browser extension for Chrome, Edge, Opera and Brave.</p>

---

## What it does

| | |
|---|---|
| 🌍 **Translate anything** | Select text → right-click → *Replingo: Translate & reply*, or press <kbd>Alt</kbd>+<kbd>T</kbd>. Shows the meaning, the sender's mood, money in your currency and times on your clock. |
| 💬 **Reply in their language** | Type or 🎤 speak in your own language — get the reply in theirs, with a "✓ Means:" check in your language before you send. |
| ⌨️ **Right in the chat box** | Write in your language and press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>: the text turns into their language. <kbd>Alt</kbd>+<kbd>G</kbd> fixes your spelling, <kbd>Alt</kbd>+<kbd>V</kbd> types what you say. |
| 💡 **Ready replies** | 3 suggested replies that fit the conversation, plus your own quick replies. |
| 🔄 **Auto-translate chats** | New messages get a small translation underneath — on one site or everywhere (WhatsApp Web, Discord, marketplaces…). |
| 🎬 **Live subtitles** | Translated subtitles for videos and calls playing in a tab. |
| 📄 **Pages, PDFs, screenshots, voice notes** | Translate a whole page as you scroll, a PDF, a pasted screenshot or an audio file. Summaries and "explain simply". |
| 🔊 **Read aloud** | One clear voice (male or female) for every language. |
| ⚠️ **Scam alerts** | Warns when a message asks to pay outside a platform, move to WhatsApp/Telegram, or share a code or password. |
| ⭐ **Learn** | Save words and phrases, review them as flashcards. |
| 🎨 **Yours** | 6 colour themes, your own shortcuts, works in 25+ languages including Urdu and Roman Urdu. |

## Screenshots

| Translation card | Side panel | Settings |
|---|---|---|
| ![Card](docs/screenshots/card.png) | ![Side panel](docs/screenshots/panel.png) | ![Settings](docs/screenshots/settings.png) |

## Install (2 minutes)

1. Download this repository: green **Code** button → **Download ZIP**, then unzip it.
2. Open `chrome://extensions` (Edge: `edge://extensions`, Opera: `opera://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder.
5. The setup page opens: pick your language and paste a free Google AI key.

### Get a free key
Open [aistudio.google.com/app/apikey](https://aistudio.google.com/app/apikey) → **Create API key** → copy → paste it in Replingo's setup page.
Optional backup when the free limit is used up: a free [Groq](https://console.groq.com/keys) or [OpenRouter](https://openrouter.ai/keys) key, or [Ollama](https://ollama.com) running on your own computer.

## Privacy

- Your API keys stay **only on your computer** (browser local storage). They are never synced or sent anywhere except to the AI service you chose.
- Text is sent to the AI service only when you ask for a translation (or turn on auto-translate / subtitles).
- No account, no tracking, no analytics. See [PRIVACY.md](PRIVACY.md).

## Keyboard shortcuts

Click the Replingo icon → **⌨** to change any of them.

| Action | Default |
|---|---|
| Translate selected text / open paste box | <kbd>Alt</kbd>+<kbd>T</kbd> |
| In a chat box: your text → their language | <kbd>Ctrl</kbd>+<kbd>Enter</kbd> |
| In a chat box: fix spelling and grammar | <kbd>Alt</kbd>+<kbd>G</kbd> |
| In a chat box: voice typing | <kbd>Alt</kbd>+<kbd>V</kbd> |
| In a chat box: speak your reply | <kbd>Alt</kbd>+<kbd>M</kbd> |
| Paste box | <kbd>Alt</kbd>+<kbd>P</kbd> |
| Auto-translate on this site | <kbd>Alt</kbd>+<kbd>A</kbd> |

## Built with

Plain JavaScript (Manifest V3), Google Gemini API, Chrome's built-in on-device translator as a free fallback, and exchange rates by [Exchange Rate API](https://www.exchangerate-api.com).

## Contributing

Issues and pull requests are welcome. Ideas on the list: interface in more languages, a mobile app.

## License

[MIT](LICENSE) © 2026 TREZIK911
