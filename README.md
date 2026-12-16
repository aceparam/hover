# Hover

A floating AI assistant for your desktop. Hover sits over whatever app you are using, can see your screen when you allow it, and can act in your apps when you allow that too. It works with Claude, GPT and Gemini models through your own account.

- **Floats over any app.** A small always-on-top panel, summoned with `Alt+Space` (configurable) from anywhere, including over full-screen apps on macOS.
- **Sees the screen only when you say so.** Turn on **Screen** and each message carries a screenshot of the display you are working on. Off by default.
- **Acts in your apps, with your approval.** Turn on **Act** and the model can click, type, press shortcuts, scroll, and open apps and links. Each action shows an approval card first. Off by default.
- **Any model, your account.** Pick any model your account can use from Anthropic, OpenAI or Google. The model list is fetched live, and you can type any model ID.

## Status

Hover is an early build (0.1.0).

| Area | State |
| --- | --- |
| Linux (X11), Windows | Tested end to end in CI: the real app is launched and driven, including screen capture and clicking and typing into another program. On Windows this ran on a GitHub Windows Server runner at 100% display scaling, not on a desktop PC. The same run is repeated with the app forced to 150% scaling (200% on Linux) to exercise high-DPI coordinate handling; a real high-DPI panel and real multi-monitor setups (including displays with different scaling) are covered by unit tests only. |
| macOS | Implemented but **not yet run on real hardware**. Its mouse and keyboard driver is covered by unit tests of the commands it builds, not by execution. Expect to fix things on first run. |
| Model providers | Each adapter is tested against a local mock of its API (request format, streaming, tool calls). **None has been run against the live service yet**, because no accounts were available during development. |
| Sign in with ChatGPT | Implemented from OpenAI's published protocol and tested against a local stand-in for their auth server. Not yet tried against OpenAI. See the note under [Connecting a model](#connecting-a-model). |
| Voice (always listening) | Tested end to end in CI on Linux and Windows with a recorded sentence played in as the microphone: it is heard, turned into text on-device and sent. **Not yet tried with a real microphone**, so accuracy in a real room, with accents or background noise, is unverified. |
| Live mode (Gemini) | Built from Google's Live API documentation and tested end to end in CI against a local stand-in for that service: real microphone audio and real screen frames are streamed, replies are shown and played, tool calls run with approval. **Not yet run against Google's real service**, so the model choice, how well it points at things on screen, and session length are unverified. |
| Installers | Unsigned. They build for all three systems in the Package workflow, but none has been installed and opened yet. |

## Run it

Requires Node.js 22 or newer.

```bash
npm install
npm start
```

The panel appears at the top right of the screen and a tray / menu-bar icon is added. Press `Alt+Space` to show or hide it, and `Esc` to hide it.

On **macOS**, the two features need permission in System Settings → Privacy & Security (Settings in Hover links to both):

- **Screen & System Audio Recording** for Screen
- **Accessibility** for Act. macOS will also ask once whether Hover may control "System Events", which is how it types.

When run with `npm start`, macOS lists these permissions under "Electron".

On **Windows**, no setup is needed: Screen and Act work once switched on. Hover controls apps through Windows PowerShell, which is part of Windows. It cannot control windows that run as administrator unless Hover does too. If another app already uses `Alt+Space` (PowerToys Run, for example), Hover picks a free shortcut and shows it on the start screen.

On **Linux**, Act needs an X11 session and `xdotool` (`sudo apt install xdotool`). Wayland does not let apps control other apps, so Act is unavailable there.

## Connecting a model

Open Settings (the gear) and connect at least one provider. Each provider is connected the way that provider permits for third-party apps:

| Provider | How it connects | Why |
| --- | --- | --- |
| **OpenAI (GPT)** | **Sign in with ChatGPT**, or an API key | OpenAI lets users bring their ChatGPT plan to other apps through its own sign-in. Hover opens OpenAI's page in your browser and never sees your password. |
| **Anthropic (Claude)** | API key from the [Claude Console](https://platform.claude.com/settings/keys) | Anthropic [does not permit](https://code.claude.com/docs/en/legal-and-compliance) third-party apps to offer Claude subscription sign-in or to route requests through Free, Pro or Max plan credentials. API keys are the supported route. |
| **Google (Gemini)** | API key from [Google AI Studio](https://aistudio.google.com/apikey) | Google has no sign-in that brings a Gemini subscription into another app. Its [OAuth option for the Gemini API](https://ai.google.dev/gemini-api/docs/oauth) bills the app developer's own cloud project and is limited to listed test users, so it would not be "your" account. AI Studio keys have a free tier. |

API keys are billed per use by the provider, separately from any chat subscription.

**About Sign in with ChatGPT.** Hover uses the flow OpenAI documents for [open-source clients](https://developers.openai.com/siwc/token-sharing-open-source/sign-in): the first sign-in registers this install and OpenAI issues it a client ID, with no secret embedded in the app. OpenAI [says](https://developers.openai.com/siwc/quickstart) plan usage is available to "all open-source partners and selected private clients". This repository is currently private, and whether OpenAI accepts registrations from an app that is not yet public is not documented, so the first real sign-in may be refused. If it is, the options are to make the project open source or to [request a client ID](https://developers.openai.com/siwc/request-client-id) from OpenAI. The API-key route works either way.

## Privacy and safety

- **Nothing is seen or done by default.** Screen and Act are separate switches, both off until you turn them on, and both shown as highlighted pills while on.
- **Screenshots go only to the provider you chose**, as part of the request, straight from your computer. Hover has no server of its own and collects nothing.
- **Hover keeps itself out of the picture.** Its window is excluded from screenshots and screen shares on macOS and Windows, and hidden for the instant of capture on Linux.
- **Actions need approval.** Each one shows what it will do ("Click at (512, 300)", "Type “…”", "Open https://…"). You can allow once, allow everything for the current chat, or decline. Stop cancels at any time. "Allow all" ends when you start a new chat.
- **On-screen text is treated as content, not commands.** The model is told that web pages, documents and messages on screen are data. This lowers the risk that a malicious page steers the assistant, but it does not remove it. The approval step is the real safeguard, so read approvals when browsing untrusted content, and be careful with "Allow all".
- **Model output is validated before anything runs.** Only tools that were offered in that turn can run, inputs are checked against their schema, links must be `http(s)`, and typed text is always passed to the operating system as data.
- **Credentials are encrypted with the OS keychain** (Keychain on macOS, DPAPI on Windows, libsecret/KWallet on Linux) before being written. If no keychain is available, they are kept in memory for the session and never written to disk.
- **Listening is off until you turn it on, and audio stays on your computer.** With Listen on, the microphone stays open (also while Hover is hidden; the tray icon says "listening"). Speech is detected and turned into text by models that ship inside the app ([Silero VAD](https://huggingface.co/onnx-community/silero-vad), MIT, and [Whisper base](https://huggingface.co/onnx-community/whisper-base), Apache-2.0). No audio is stored or sent anywhere; only the resulting text goes to your chosen provider, exactly like a typed message. Approving an action still takes a click: it cannot be done by voice, so something said near your computer cannot make Hover act.
- **Live mode streams to Google while it is on.** With Live on, your microphone audio and (while Screen is on) a picture of your screen about once a second go to Google's Gemini Live API continuously, not only when you ask something. That is the point of the mode and the reason it is fast, and it is different from Listen, where audio never leaves your computer. Live is never on by itself: it starts when you click it, stops when you click it again or quit, and does not come back on after a restart. The tray icon says so while it is on. Google's terms for your API key apply; on the free tier Google may use what you send to improve its products.
- **Chats are not saved.** A conversation lives in memory until you start a new chat or quit.

## Using it

- **Talk instead of typing:** turn on **Listen** (the pill under the message box, or the tray menu). Hover then keeps listening, also after a restart and while hidden. Say what you want and pause; about a second of silence sends it. Speaking while Hover is working interrupts it: it drops what it was doing and handles what you just said ("stop" alone just stops it). In Settings → Voice you can choose your language (English by default) and require the word "Hover" first, which is worth turning on if other people talk nearby.
- **Live (Gemini):** click **Live** to have Gemini hear you and watch your screen continuously and answer by voice. It needs a Gemini API key. Just talk; talk over it to interrupt. Turn on Act to let it click and type (it still asks first; "Allow all in this chat" removes the pause). Switch Screen off to make it voice-only. It uses Gemini whichever model is selected in the header.
- **Spoken replies:** Hover reads its replies aloud, sentence by sentence as they arrive (code is skipped). `Esc`, the Stop button, typing a new message, or saying "stop" silences it. Switch it off in Settings → Voice.
- `Enter` sends, `Shift+Enter` adds a line, `Esc` hides the panel.
- The model button in the header switches model at any time. Switching between providers mid-chat carries the conversation over as text.
- With Screen on, "this", "here" and "that error" refer to what is on your screen.
- With Screen and Act on, ask for an outcome ("rename this file to notes.md", "reply to this email saying I'll be late") and approve the steps.

## Development

```bash
npm run models      # download the speech models into ./models (also runs before each build; about 80 MB, once)
npm run typecheck   # TypeScript
npm test            # unit tests (Vitest)
npm run e2e         # end-to-end test of the real app (see below)
npm run pack        # unpacked app in release/
npm run dist        # installers for the current OS in release/
```

The end-to-end test launches the real app with a scripted stand-in for the model and drives it with Playwright. It needs Playwright available to Node, and on Linux `xvfb`, `xdotool` and `xterm`:

```bash
npm install --no-save playwright
xvfb-run -a -s "-screen 0 1280x800x24" npm run e2e
```

CI runs type-checking, unit tests and the end-to-end test on Linux, and the unit and end-to-end tests on Windows, on every push. The **Package** workflow builds unsigned installers for macOS, Windows and Linux on demand and attaches them to the run. It publishes nothing.

### Layout

```
src/main/index.ts          app lifecycle, window, tray, hotkey, IPC
src/main/agent.ts          conversation loop, tool execution, approvals
src/main/capture.ts        screen capture
src/main/actions/          tool definitions, coordinate mapping, per-OS input drivers
src/main/providers/        Claude, GPT and Gemini adapters behind one interface
src/main/auth/             Sign in with ChatGPT (OAuth + PKCE)
src/main/store.ts          settings and encrypted credentials
src/preload/index.ts       the narrow API the UI can call
src/renderer/              the UI (plain TypeScript, no framework)
test/                      unit tests; scripts/e2e.mjs is the end-to-end test
```

The UI runs sandboxed with no Node access and a strict content security policy. Secrets never leave the main process.

Acting uses one provider-neutral set of tools (`click`, `type_text`, `press_keys`, …) rather than each vendor's own computer-use tool, so every model works the same way. Mouse and keyboard are driven through what each OS already ships (`osascript`, PowerShell, `xdotool`), so there are no native add-ons to compile.

## Known limitations

- macOS input control is unverified on a real machine, and Windows only on a CI runner (see Status).
- On Windows each action starts a short PowerShell script, so each action has a short delay (not yet measured on a desktop PC).
- Screenshots stay in the conversation for its whole length, so long Screen/Act sessions use more tokens. Start a new chat to reset.
- Speed: with **Fast replies** on (Settings, on by default), Gemini and GPT models are asked to reason briefly before each step, and a message that is exactly one shortcut command ("scroll down", "undo", "go back", "new tab", "press enter" and similar) runs straight away without a model call, still subject to approval. The effect on real models' speed and accuracy has not been measured. Ideas borrowed from the open-skydive project; planning while the user is still speaking is not implemented.
- Plan while I speak (Settings → Voice, on by default): for English, a second on-device recogniser (Moonshine base, MIT licence) re-reads the sentence a few times a second, so your words appear as you say them. When you pause for about a third of a second, Hover sends that text and a screenshot to the model as a draft; nothing is shown and no action runs from a draft. If you have finished, the draft becomes the real request and its answer is already on the way; if you carry on speaking, it is cancelled and undone, which still uses some of your model quota. English requests are now transcribed by Moonshine rather than Whisper; other languages use Whisper as before and get the head start but no live words. Turning the setting off restores the previous behaviour. Recognition accuracy on real voices and the time saved with real models have not been measured.
- Pointing: Claude and GPT models give click positions in screenshot pixels; Gemini models use a 0-1000 grid, which is what they are trained on. After a click, the next screenshot the model receives has a magenta ring drawn where the click landed, so it can see a miss and correct it. The ring is only on the model's copy of the screenshot, never on your screen. How well a given model aims has not been measured with real models.
- One display is captured at a time. On Windows it is the one holding the app you are working in; on macOS and Linux, the one the pointer is on. With several displays the model is told which one it sees (numbered from the left) and can ask for another; its clicks go to the display it last looked at.
- No drag-and-drop, and no reading of app contents other than by screenshot.
- Installers are unsigned. macOS and Windows will warn on first launch, and on macOS the screen and accessibility permissions have to be granted again after each new build, because the system ties them to the app's signature.
- Voice: replies are read aloud by a neural voice that runs on your computer ([Piper](https://github.com/rhasspy/piper), US English, trained on the public-domain LJ Speech recordings). It is clearly better than the voices built into Windows but not as lifelike as the best cloud voices. It is English only: other languages fall back to the system voice. Turn speech off in Settings → Voice. With speakers (not headphones), Hover has to tell its own voice from yours by the words it hears, so talking over it while it speaks is less reliable than interrupting it while it works; saying "stop" always silences it. Anything it hears is sent unless the "Hover" wake word is on, so a conversation in the room or a video playing aloud becomes messages. Speech recognition uses the small Whisper "base" model, which is fast on a laptop CPU but less accurate than cloud dictation, especially outside English. The speech models add about 170 MB to the app.
- Live mode sends at most one screen frame per second (the Live API's limit), so it sees changes with up to a second's delay; it is not true video. Hover picks the newest live model your key lists. Each frame and second of audio counts against your Gemini quota, so the free tier can run out during long sessions.
- Hover cannot type into or click in apps that run as administrator on Windows (Windows blocks it); it now reports this instead of saying "done". A model can still claim something worked when it did not: the action cards in the chat ("Type … Done · Sent to: Notepad") are the record of what really ran.
- No auto-update.

## Decisions left to the owner

These were deliberately not made during the initial build:

- **Making the repository public**, and with it whether Hover is open source. This also bears on Sign in with ChatGPT, above.
- **The licence.** There is no licence file yet, so all rights are reserved by default.
- **Code signing and notarization** (an Apple Developer ID and a Windows certificate are paid). Needed for installers that open without warnings and keep their permissions across updates.
- **A domain or website**, and anything else that costs money.
- **Publishing releases.**
