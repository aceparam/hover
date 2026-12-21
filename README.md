# Hover

[![CI](https://github.com/aceparam/hover/actions/workflows/ci.yml/badge.svg)](https://github.com/aceparam/hover/actions/workflows/ci.yml) [![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE) [![Latest release](https://img.shields.io/github/v/release/aceparam/hover?include_prereleases)](https://github.com/aceparam/hover/releases)

**An open-source, Sky-style AI assistant for Windows, macOS and Linux that works with the model you already pay for.**

Hover is a small bar at the top of your screen, over whatever app you are using. It can see your screen when you allow it, act in your apps when you allow that too, and you can simply talk to it. It is inspired by OpenAI's Sky for Mac and by the speed ideas behind Skydive, built independently, for every desktop and for any Claude, GPT or Gemini model.

> Hover is an independent project. It is not made by, affiliated with or endorsed by OpenAI. "Sky" and "Skydive" are named here only to say what Hover is an alternative to.

<p align="center">
  <img src="docs/screenshots/bar.png" width="580" alt="Hover as a bar at the top of the screen, with a reply on a card under it" />
</p>
<p align="center">
  <img src="docs/screenshots/getting-started.png" width="270" alt="The full window on first run: three getting-started steps and example requests" />
  <img src="docs/screenshots/approval.png" width="270" alt="Hover asking for approval before a click" />
  <img src="docs/screenshots/settings.png" width="270" alt="Settings: connect Claude, GPT or Gemini" />
</p>
<p align="center"><sub>The real interface, captured by the automated test run. The replies shown come from the scripted stand-in model the tests use, not from a real one.</sub></p>

## Why Hover

| If you want | Hover gives you |
| --- | --- |
| A Sky-like assistant on **Windows or Linux**, not only on a Mac | One app for Windows, macOS and Linux |
| To use **your own model and account** | Claude, GPT and Gemini: sign in with ChatGPT, or use an API key for any of the three. Switch model mid-chat |
| To **talk instead of type** | Always-listening voice with speech recognised on your computer; replies shown as text under the bar |
| An assistant that **watches the screen continuously** | Live mode with Gemini: it hears you and sees your screen in real time and answers in text |
| It to **do the work**, not explain it | Clicks, types, scrolls, presses shortcuts and opens apps and links, on any monitor |
| To **stay in control** | Screen and Act are off until you switch them on; every action asks first |
| To **know where your data goes** | No Hover server. Screenshots go only to the model provider you chose; microphone audio stays on your computer outside Live mode |

## Built for speed

The slow part of a desktop assistant is waiting: for you to finish speaking, for speech to become text, for the model to think. Hover cuts each wait, using ideas popularised by Skydive and by the [open-skydive](https://github.com/Valen-Team/open-skydive) project:

- **Your words appear as you say them.** A fast on-device recogniser re-reads the sentence several times a second (English).
- **The model starts before you have finished.** At your first pause Hover sends the request as a silent draft. If you were done, the answer is already on its way; if you carry on, the draft is dropped. A draft can never click or type.
- **Simple commands skip the model.** "Scroll down", "undo", "go back", "new tab" and similar run the moment you approve them.
- **Brief thinking by default.** Claude, Gemini and GPT models are asked to reason briefly on each step (low effort for Claude); turn **Fast replies** off for harder tasks.
- **Drag, and waiting without the model.** Hover can drag (a piece on a board, a slider, a file), and it watches the screen itself while waiting for something to change, so the model is only asked again once there is something new to see.
- **Acts while the model is still writing.** When a reply contains several actions, each one starts as soon as the model has finished writing it and moved on to the next, instead of after the whole reply. Approval still comes first for every action.
- **Two models, by task (optional).** Pick a **Quick model** in Settings: a smaller model from the same provider takes each request first, answers simple ones itself, and passes longer or harder work to your main model.
- **Several steps per turn.** The model is told to batch predictable steps and gets one screenshot of the result, instead of one round trip per click.
- **Speaking interrupts.** Talk while Hover is working and it stops and listens.

In automated tests the draft reaches the model roughly half a second before the finished request would have. Speed with real models on a real desk has not been benchmarked yet; see [Status](#status) for exactly what is and is not verified.

## Built to hit the right spot

- After every click, the model is shown a ring where the click actually landed, so it can see a miss and correct it.
- **On Windows, clicks by name rather than by guesswork.** With each screenshot Hover reads the buttons, links, tabs, menu items and fields of the window in front (through Windows UI Automation) and gives the model a numbered list. The model picks a number and Hover clicks the exact middle of that control, so the click does not depend on how well the model estimates a position on a picture. Things that are not in the list (drawings, games, apps that do not describe themselves) are still clicked by position.
- **A position click is checked against that list.** When the model clicks a position, it says what it is aiming for, and the approval card shows that as the model's aim ("Click at (x, y), aiming for …"), not as something Hover has confirmed. On Windows, if the position falls on a listed control with a different name and a control with the right name is in the list, nothing is clicked and the model is pointed to that item. Everything else is clicked as before.
- **A closer look before a small click.** The model can ask for an enlarged view of the area around a point (cut from the display at full resolution, up to four times larger) and take its click position from that picture, where a small error matters far less.
- **A click that changes nothing is noticed.** Hover compares the screen before and after a click. If it looks exactly the same, the model is told the click probably missed, and the same click is refused a third time.
- **A listed control is checked again when the window may have changed.** When a second click in the same batch names a listed control, Hover reads the window again first: the control must still be there under the same name, or nothing is clicked.
- **The target is checked again just before the click.** Time passes between the screenshot and the click (the model thinking, you approving). Before the first click after a screenshot, Hover looks at the screen again; if the area around the target has changed, nothing is clicked and the model gets the new picture. Repeating the click after that is accepted, so something that never stops moving can still be clicked.
- **One failed step stops the rest of that reply.** If a step does not run (refused, invalid, stopped by a check), the steps the model planned after it are skipped rather than typed or clicked into the wrong place. A reply with more than 8 actions is not run at all.
- **It stops when you take the mouse.** While working under "Allow all in this chat", if the pointer is not where Hover left it, Hover stops and says so.
- **Typing stops if another app comes to the front** (Windows), instead of sending the rest of the text there.
- **A screenshot that shows nothing new is not sent again**, which keeps watching for something to happen cheap.
- Gemini models point on the 0-1000 grid they are trained on; Claude and GPT point in screenshot pixels, and every screenshot states its exact size.
- Before typing, Hover brings the app you were using to the front, checks it took the keyboard, and tells the model which window received the keys.
- Works across several monitors and at high-DPI scaling.

## Features at a glance

- **Floats over any app.** A small always-on-top panel, summoned with `Alt+Space` (configurable) from anywhere, including over full-screen apps on macOS.
- **Sees the screen only when you say so.** Turn on **Screen** and each message carries a screenshot of the display you are working on. Off by default.
- **Acts in your apps, with your approval.** Turn on **Act** and the model can click, type, press shortcuts, scroll, and open apps and links. Each action shows an approval card first. Off by default.
- **Any model, your account.** Pick any model your account can use from Anthropic, OpenAI or Google. The model list is fetched live, and you can type any model ID.
- **Voice in, text out.** **Listen** keeps the microphone open; an optional "Hover" wake word ignores everything else. Hover never talks back: replies are text.
- **Out of the way.** A slim bar at the top centre of the screen. A reply appears on a small card under it and can be closed; the full window with the whole conversation, the model menu and settings is one click away.
- **Live mode.** Gemini hears you and watches your screen continuously.

## Is this Skydive?

No. Skydive is OpenAI's work on making its own assistant respond in real time. Hover is a separate app that chases the same feeling, an assistant quick enough to talk to while you work, with three differences: it runs on Windows and Linux as well as macOS, it lets you bring any Claude, GPT or Gemini model, and you can read exactly what it does with your screen and microphone in this repository. It does not use OpenAI's Sky or Skydive code or models, and it will not be as fast as a system whose model and app were built together.

If Hover is useful to you, a star helps other people find it, and issues with the app name, model and what went wrong help most of all.

## Status

Hover is an early build (0.1.0).

| Area | State |
| --- | --- |
| Linux (X11), Windows | Tested end to end in CI: the real app is launched and driven, including screen capture and clicking and typing into another program. On Windows this ran on a GitHub Windows Server runner at 100% display scaling, not on a desktop PC. The same run is repeated with the app forced to 150% scaling (200% on Linux) to exercise high-DPI coordinate handling; a real high-DPI panel and real multi-monitor setups (including displays with different scaling) are covered by unit tests only. |
| macOS | Implemented but **not yet run on real hardware**. Its mouse and keyboard driver is covered by unit tests of the commands it builds, not by execution. Expect to fix things on first run. |
| Model providers | Each adapter is tested against a local mock of its API (request format, streaming, tool calls). Gemini and ChatGPT sign-in have been used by the owner on a Windows PC, which surfaced and fixed several errors; there is **no systematic testing against the live services**, and Anthropic has not been exercised with a funded account. |
| Sign in with ChatGPT | Implemented from OpenAI's published protocol and tested against a local stand-in for their auth server. Tried against OpenAI by the owner; not systematically tested. See the note under [Connecting a model](#connecting-a-model). |
| Voice (always listening) | Tested end to end in CI on Linux and Windows with a recorded sentence played in as the microphone: it is heard, turned into text on-device and sent. **Not yet tried with a real microphone**, so accuracy in a real room, with accents or background noise, is unverified. |
| Live mode (Gemini) | Built from Google's Live API documentation and tested end to end in CI against a local stand-in for that service: real microphone audio and real screen frames are streamed, replies are shown and played, tool calls run with approval. **Not yet run against Google's real service**, so the model choice, how well it points at things on screen, and session length are unverified. |
| Installers | Unsigned. They build for all three systems in the Package workflow. The Windows installer has been installed and used on a Windows PC; the macOS and Linux packages have not been installed yet. |

## Install

Download the installer for your system from the [latest release](https://github.com/aceparam/hover/releases/latest):

| System | File | First run |
| --- | --- | --- |
| Windows 10/11 | `Hover-<version>-win-x64.exe` | The installers are not code-signed yet, so SmartScreen shows "Windows protected your PC": choose **More info → Run anyway**. |
| macOS | `Hover-<version>-mac-<arch>.dmg` | Not yet tried on real hardware. Because it is unsigned, open it the first time with right-click → **Open**, or allow it under System Settings → Privacy & Security. |
| Linux (X11) | `Hover-<version>-linux-<arch>.AppImage` | `chmod +x` the file, then run it. Not yet installed on a real desktop. |

Each release lists SHA-256 checksums in `SHA256SUMS.txt`; compare them if you want to be sure the download is intact.

## Run from source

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

**About Sign in with ChatGPT.** Hover uses the flow OpenAI documents for [open-source clients](https://developers.openai.com/siwc/token-sharing-open-source/sign-in): the first sign-in registers this install and OpenAI issues it a client ID, with no secret embedded in the app. OpenAI [says](https://developers.openai.com/siwc/quickstart) plan usage is available to "all open-source partners and selected private clients". If a sign-in is refused, the fallback is to [request a client ID](https://developers.openai.com/siwc/request-client-id) from OpenAI. The API-key route works either way.

## Privacy and safety

- **Nothing is seen or done by default.** Screen and Act are separate switches, both off until you turn them on, and both shown as highlighted pills while on.
- **Screenshots go only to the provider you chose**, as part of the request, straight from your computer. Hover has no server of its own and collects nothing.
- **On Windows, with Screen and Act both on, the names of the controls in the front window go with the screenshot**: the labels of its buttons, links, tabs, menu items and fields, and where they are. That is text already visible in the picture. Hover never reads what is typed in a field.
- **Hover keeps itself out of the picture.** Its window is excluded from screenshots and screen shares on macOS and Windows, and hidden for the instant of capture on Linux.
- **Actions need approval.** Each one shows what it will do ("Click at (512, 300)", "Type “…”", "Open https://…"). You can allow once, allow everything for the current chat, or decline. Stop cancels at any time. "Allow all" ends when you start a new chat.
- **On-screen text is treated as content, not commands.** The model is told that web pages, documents and messages on screen are data. This lowers the risk that a malicious page steers the assistant, but it does not remove it. The approval step is the real safeguard, so read approvals when browsing untrusted content, and be careful with "Allow all".
- **Model output is validated before anything runs.** Only tools that were offered in that turn can run, inputs are checked against their schema, links must be `http(s)`, and typed text is always passed to the operating system as data.
- **Credentials are encrypted with the OS keychain** (Keychain on macOS, DPAPI on Windows, libsecret/KWallet on Linux) before being written. If no keychain is available, they are kept in memory for the session and never written to disk.
- **Listening is off until you turn it on, and audio stays on your computer.** With Listen on, the microphone stays open (also while Hover is hidden; the tray icon says "listening"). Speech is detected and turned into text by models that ship inside the app ([Silero VAD](https://huggingface.co/onnx-community/silero-vad), MIT, and [Whisper base](https://huggingface.co/onnx-community/whisper-base), Apache-2.0). No audio is stored or sent anywhere; only the resulting text goes to your chosen provider, exactly like a typed message. Approving an action still takes a click: it cannot be done by voice, so something said near your computer cannot make Hover act.
- **Live mode streams to Google while it is on.** With Live on, your microphone audio and (while Screen is on) a picture of your screen about once a second go to Google's Gemini Live API continuously, not only when you ask something. That is the point of the mode and the reason it is fast, and it is different from Listen, where audio never leaves your computer. Live is never on by itself: it starts when you click it, stops when you click it again or quit, and does not come back on after a restart. The tray icon says so while it is on. Google's terms for your API key apply; on the free tier Google may use what you send to improve its products.
- **Chats are not saved.** A conversation lives in memory until you start a new chat or quit.
- **The diagnostics log is off unless you turn it on.** Settings → Troubleshooting → "Keep a diagnostics log" writes a file on your computer for bug reports: versions, which actions ran, whether they worked, and error messages (which can name the app an action was aimed at). It never contains your messages, the replies, typed text or screenshots, and Hover never sends it anywhere; you attach it to a bug report yourself if you want to.
- **One request that is not to your model provider: the update check.** Once a day Hover asks GitHub's public API for the number of the latest release, and shows "Update to …" if yours is older. The request carries nothing about you or what you do, and Hover never downloads or installs anything itself; the button opens the release page. Turn it off under Settings → General → "Tell me about new versions".

## Using it

- **Talk instead of typing:** turn on **Listen** (the pill under the message box, or the tray menu). Hover then keeps listening, also after a restart and while hidden. Say what you want and pause; about a second of silence sends it. Speaking while Hover is working interrupts it: it drops what it was doing and handles what you just said ("stop" alone just stops it). In Settings → Voice you can choose your language (English by default) and require the word "Hover" first, which is worth turning on if other people talk nearby.
- **Live (Gemini):** click **Live** to have Gemini hear you and watch your screen continuously. Its replies are shown as text; Hover does not play the speech the Live API produces. It needs a Gemini API key. Just talk. Turn on Act to let it click and type (it still asks first; "Allow all in this chat" removes the pause). Switch Screen off to make it voice-only. It uses Gemini whichever model is selected in the header.
- **The bar and the full window:** Hover opens as a narrow bar at the top centre of the screen, with only what you use all the time: Screen, Act, the microphone and Send. **More** (the three dots) holds Live, New chat, Settings, the full window, Record screen and, on Windows, Run demo and Self-test. Click the Hover mark at its left to open the full window (whole conversation, model menu); the shrink button in the full window's header goes back to the bar. The bar can be dragged.
- **Self-test (Windows):** under More, or in Settings, **Self-test** asks Hover to do five everyday jobs in a folder of its own (save a Notepad file, rename a file and make a folder in File Explorer, a sum in Calculator, read the display scale in Settings) and checks each one. Every action still asks first, unless you choose Allow all in this chat. A report goes to Downloads: pass or fail for each job and why, model replies, screenshots, actions and settling with their times, missed clicks and other problems by kind. It never holds messages, replies, typed text or screenshots. Stop ends the test.
- **Recording a demo:** **Record screen** under More records the display Hover is on until you choose Stop recording, and saves a WebM video in Downloads. **Run demo** (Windows) does the same around a short built-in demo: Hover writes a shopping list in Notepad and saves it in a folder of its own; the recording stops by itself when Hover has finished. While recording, Hover's own window is left in the picture (it is normally kept out of screenshots and screen shares), so the model can see it too. Nothing is recorded unless you start it, and the video stays on your computer.
- `Enter` sends, `Shift+Enter` adds a line, `Esc` hides Hover.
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
- Speed: with **Fast replies** on (Settings, on by default), Claude, Gemini and GPT models are asked to reason briefly before each step (Claude at low effort; a Claude model that does not take an effort setting is asked again without it), and a message that is exactly one shortcut command ("scroll down", "undo", "go back", "new tab", "press enter" and similar) runs straight away without a model call, still subject to approval. The effect on real models' speed and accuracy has not been measured. Ideas borrowed from the open-skydive project; planning while the user is still speaking is not implemented.
- Plan while I speak (Settings → Voice, on by default): for English, a second on-device recogniser (Moonshine base, MIT licence) re-reads the sentence a few times a second, so your words appear as you say them. When you pause for about a third of a second, Hover sends that text and a screenshot to the model as a draft; nothing is shown and no action runs from a draft. If you have finished, the draft becomes the real request and its answer is already on the way; if you carry on speaking, it is cancelled and undone, which still uses some of your model quota. English requests are now transcribed by Moonshine rather than Whisper; other languages use Whisper as before and get the head start but no live words. Turning the setting off restores the previous behaviour. Recognition accuracy on real voices and the time saved with real models have not been measured.
- Pointing: older GPT vision models (GPT-4o, GPT-4.1, GPT-5, GPT-5.1, the o-series) shrink a large screenshot themselves and then point on their smaller copy, which made clicks land short of the target; Hover now sends those models a picture small enough that they keep it (1365×768 for a 16:9 screen), at the cost of some sharpness for small text. Claude and GPT models give click positions in screenshot pixels; Gemini models use a 0-1000 grid, which is what they are trained on. After a click, the next screenshot the model receives has a magenta ring drawn where the click landed, so it can see a miss and correct it. The ring is only on the model's copy of the screenshot, never on your screen. How well a given model aims has not been measured with real models.
- One display is captured at a time. On Windows it is the one holding the app you are working in; on macOS and Linux, the one the pointer is on. With several displays the model is told which one it sees (numbered from the left) and can ask for another; its clicks go to the display it last looked at.
- Clicking by name is Windows only so far. It lists up to 80 controls of the front window, read in at most 1.5 seconds; an app that answers slower, or does not describe its controls at all, gets no list for that screenshot and is clicked by position as before. It is tested on a real Windows machine in CI against a Chromium window; it has not been tried with real models or across many apps.
- The check of a position click uses the list read with the same screenshot, so it adds no lookups and runs only on Windows. It is covered by unit tests; it has not been tried with real models.
- The enlarged view, the unchanged-screen check and the re-check of listed controls were added after reading three other open-source projects (freefall, localdive, DeskDive) for what they do; no code was copied. They are covered by unit tests and, for the enlarged view, by a real click in the end-to-end test; none has been tried with a real model. The unchanged-screen check ignores differences of a couple of pixels (a caret, a clock), so a click whose only effect is that small can be reported as having done nothing.
- Quick model: off unless you pick one. The quick model decides for itself when to pass a request on (it is given a `hand_over` tool); Hover also moves the rest of a request to the main model when one of the quick model's actions fails. Both models must be from the same provider, because they share one conversation. The idea of splitting work between a fast model and a stronger one comes from freefall; no code was copied. Covered by unit tests and by the end-to-end test with the stand-in model. Not tried with real models: how well a given small model judges when to hand over, and whether every provider accepts a conversation continued by a different model, are untested.
- Actions during the reply: the last action of a reply always waits until the reply has ended properly, so a call cut off by a length limit or a refusal never runs. Earlier actions of such a reply, or of one whose connection dropped, may already have run; Hover says so in the chat and tells the model with the next message. A reply may carry at most 8 actions; the ones after that are not run. The idea comes from freefall; no code was copied. Covered by unit tests against each provider's stream format and by the end-to-end test with the stand-in model. The time saved with real models has not been measured, and it only helps when a model puts several actions in one reply.
- Drag and waiting: `drag` presses at one point, moves in steps and releases at another, and needs approval like a click. `wait_for_change` compares small grey copies of the screen about ten times a second and returns a screenshot once it differs from the last one the model saw; a change of only a couple of cells (a caret, a clock digit) does not count, so something that small is not noticed, and a busy screen (a video, an animation) returns straight away. Hover's own pauses were shortened as well: at most 0.25 s after an action before looking (was 400 ms; see the next item), and at most 0.7 s reading a window's controls on Windows (was 1.5). The drag is covered by a real drag in the end-to-end test on Linux and Windows; macOS dragging is untested. With diagnostics on, the log now records how long each model reply, screen look and action took (durations only), so slow steps can be found. None of this has been timed with a real model.
- Diagnostics: with the log on, every step records how long it took and where the time went: the model's reply, each action (by tool name), the wait for the screen to settle and how it ended, screenshots, reading the window's controls (Windows), handing the keyboard back and how that went (kept, handed back, refused or no app), and how long each approval card waited for you. **Save log to Downloads** in Settings puts a copy, named with the time, in your Downloads folder to attach to a bug report. As before, it never records messages, replies, typed text, key presses, click positions, window titles of hand-backs or screenshots.
- Screenshots on Windows: Electron's capture took about 3 seconds per picture on a user's PC (from a diagnostics log), more than the model's reply. Hover now takes screenshots through its input helper (GDI, straight from the screen), which leaves Hover's own window out just as Electron's capture does; the end-to-end test on Windows checks both the time and that Hover's window is left out. If the helper cannot take one, Hover falls back to Electron's capture.
- Waiting after an action: instead of sleeping a fixed 250 ms (650 ms after a click), Hover takes quick looks at the screen (captured, not encoded) every few dozen milliseconds. Once the screen has changed and held still for 60 ms, that same frame is sent to the model, with no second capture. On the Windows test machine this cut the wait after an action that changes the screen from about 300 ms to 120-200 ms. When nothing changes it still waits as long as before (about 0.7 s after a click), so a slow app gets the same time and a missed click is still reported; a screen that never stops moving is cut off at 0.9 s. The pre-click check and `wait_for_change` use the same quick looks. On Linux, Hover's window stays hidden while the looks run instead of blinking for each one. Timed with the stand-in model in the end-to-end test on Windows and Linux; not timed on a Mac or with a real model.
- The pre-click check, the stop on a failed step, the takeover stop and the unchanged-screenshot rule came from reading opensky and SkydiveKit (MIT); no code was copied. They are covered by unit tests, and the end-to-end clicks still land with the pre-click check active; none has been tried with a real model. The takeover stop watches the pointer only, not the keyboard, and only while actions run without asking, because answering an approval moves the pointer anyway. The pre-click check costs one extra screen capture per first click.
- Not taken from OmniParser: its screen parser needs PyTorch models that are too heavy to ship in a desktop app, so Mac, Linux and apps without accessibility data still rely on the model's own aim plus the enlarged view.
- No drag-and-drop. App contents are read only by screenshot, plus the control names described above on Windows.
- Installers are unsigned. macOS and Windows will warn on first launch, and on macOS the screen and accessibility permissions have to be granted again after each new build, because the system ties them to the app's signature.
- Hover does not speak. Live mode still receives Gemini's reply as speech, because that is the only form the Live API offers, and shows its transcript; the audio itself is discarded, so the text can lag the model slightly and you pay for audio output you do not hear.
- Live mode sends at most one screen frame per second (the Live API's limit), so it sees changes with up to a second's delay; it is not true video. Hover picks the newest live model your key lists. Each frame and second of audio counts against your Gemini quota, so the free tier can run out during long sessions.
- Hover cannot type into or click in apps that run as administrator on Windows (Windows blocks it); it now reports this instead of saying "done". A model can still claim something worked when it did not: the action cards in the chat ("Type … Done · Sent to: Notepad") are the record of what really ran.
- Hover tells you about new versions but does not install them; you download and run the new installer yourself.

## Contributing

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately as described in [SECURITY.md](SECURITY.md).

## Licence

Hover's own code is released under the [MIT licence](LICENSE).

The installers also bundle speech models that keep their own licences: [Whisper base](https://huggingface.co/onnx-community/whisper-base), [Moonshine base](https://huggingface.co/onnx-community/moonshine-base-ONNX) and [Silero VAD](https://huggingface.co/onnx-community/silero-vad) (see each model page). They are downloaded by `npm run models` and are not stored in this repository.

## Still open

- **Code signing and notarization** (an Apple Developer ID and a Windows certificate are paid). Needed for installers that open without warnings and keep their permissions across updates.
- **A domain or website**, and anything else that costs money.
- **Automatic updates.** Hover tells you when a newer release exists but does not install it; installing updates safely needs signed builds.
