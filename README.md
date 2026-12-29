# Hover

[![CI](https://github.com/aceparam/hover/actions/workflows/ci.yml/badge.svg)](https://github.com/aceparam/hover/actions/workflows/ci.yml) [![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE) [![Latest release](https://img.shields.io/github/v/release/aceparam/hover?include_prereleases)](https://github.com/aceparam/hover/releases)

**Tell your computer what to do, and watch it happen.** Hover is a free, open-source AI agent for Windows, macOS and Linux. It sees your screen, then clicks, types and opens apps for you, using your own Claude, GPT or Gemini model, or a local one. It asks before every action, and it has no server of its own.

<!-- DEMO: once docs/demo.gif exists (see docs/demo/README.md), replace the image below with
<img src="docs/demo.gif" width="720" alt="Hover doing a real task: ..." /> -->
<p align="center">
  <img src="docs/screenshots/bar.png" width="580" alt="Hover as a bar at the top of the screen, with a reply on a card under it" />
</p>

<p align="center">
  <a href="https://github.com/aceparam/hover/releases/latest"><b>Download for Windows, macOS or Linux</b></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#safety-and-privacy">Safety</a> ·
  <a href="docs/how-it-works.md">How it works</a> ·
  <a href="#contributing">Contribute</a>
</p>

## What you can ask it

With **Screen** and **Act** switched on, ask for an outcome and approve the steps:

- "Rename this file to notes.md"
- "Reply to this email saying I'll be late"
- "Copy these three rows from the spreadsheet into the form on the right"
- "Turn on dark mode"
- "What does this error mean, and fix it" (with the error on screen)

With only **Screen** on, ask it to show you: "Where do I turn on dark mode?" Hover draws an arrow or a circle on your screen, with a note, and changes nothing.

Or just talk: turn on **Listen** and say it. Speech is turned into text on your computer.

## Quick start

1. **Download** the installer for your system from the [latest release](https://github.com/aceparam/hover/releases/latest) and open it ([details and first-run warnings](#install)).
2. **Connect a model** in Settings (the gear): sign in with ChatGPT, or paste a Claude, OpenAI or Gemini API key. Gemini keys from Google AI Studio have a free tier.
3. **Press `Alt+Space`**, switch on **Screen** and **Act**, and ask for something. Each action shows an approval card: allow it once, allow everything for this chat, or decline.

## Why Hover

| If you want | Hover gives you |
| --- | --- |
| An assistant that **does the work**, not explains it | Clicks, types, scrolls, drags, presses shortcuts and opens apps and links, on any monitor |
| It on **Windows and Linux**, not only on a Mac | One app for Windows, macOS and Linux |
| To use **your own model and account** | Claude, GPT and Gemini: sign in with ChatGPT, or use an API key for any of the three. Switch model mid-chat |
| To **talk instead of type** | Always-listening voice, recognised on your computer, with your words shown as you speak (English) |
| An assistant that **watches the screen continuously** | Live mode with Gemini: it hears you and sees your screen in real time |
| To **stay in control** | Screen and Act are off until you switch them on; every action asks first |
| To **know where your data goes** | No Hover server. Screenshots go only to the model provider you chose |

**Fast by design.** Your words appear as you say them, the model starts on your request at your first pause, simple commands like "scroll down" skip the model, and actions start while the model is still writing. [More on speed](docs/how-it-works.md#built-for-speed).

**Aims carefully.** On Windows, Hover reads the names of the buttons and fields in the front window and clicks a control by name instead of guessing from the picture. Everywhere, the model sees where its last click landed, can zoom in before a small click, and is stopped if the screen changed under its target. [More on clicking](docs/how-it-works.md#built-to-hit-the-right-spot).

**Out of the way.** A 360-pixel bar at the top of the screen, summoned with `Alt+Space`. Replies appear on a small card under it; the full window is one click away.

## Safety and privacy

- **Nothing is seen or done by default.** Screen and Act are separate switches, both off until you turn them on.
- **Every action asks first.** The card says exactly what will happen ("Click at (512, 300)", "Type …", "Open https://…"). Stop cancels at any time. Approving can't be done by voice.
- **No Hover server, no telemetry.** Screenshots go only to the model provider you chose, straight from your computer. Hover's own window is left out of them.
- **Your voice stays on your computer** (except in Live mode, which streams to Google while it is on, and says so).
- **Keys are encrypted** with your system's keychain. Chats are not saved.
- **On-screen text is treated as content, not commands**, which lowers but does not remove the risk of a malicious page steering the model. Read approvals when browsing untrusted pages.

The full details, including the daily update check and the opt-in diagnostics log, are in [docs/privacy.md](docs/privacy.md).

## Status

Hover is early (0.2.x) and honest about it:

- **Windows:** tested end to end in CI and used by the owner on a Windows PC.
- **Linux (X11):** tested end to end in CI; not yet installed on a real desktop. Wayland can't be controlled ([#10](https://github.com/aceparam/hover/issues/10)).
- **macOS:** built, but **not yet run on a real Mac**. Expect to fix things on first run ([help wanted, #7](https://github.com/aceparam/hover/issues/7)).
- **Models:** each provider is tested against a local stand-in, and Gemini and Sign in with ChatGPT have been used by the owner. Real-model speed and accuracy have not been benchmarked.
- **Installers** are not code-signed yet, so Windows and macOS warn on first launch.

The full table and every known limitation are in [How Hover works](docs/how-it-works.md#status).

## Install

Download the installer for your system from the [latest release](https://github.com/aceparam/hover/releases/latest):

| System | File | First run |
| --- | --- | --- |
| Windows 10/11 | `Hover-<version>-win-x64.exe` | The installers are not code-signed yet, so SmartScreen shows "Windows protected your PC": choose **More info → Run anyway**. |
| macOS | `Hover-<version>-mac-<arch>.dmg` | Not yet tried on real hardware. Because it is unsigned, open it the first time with right-click → **Open**, or allow it under System Settings → Privacy & Security. |
| Linux (X11) | `Hover-<version>-linux-<arch>.AppImage` | `chmod +x` the file, then run it. Not yet installed on a real desktop. |

Each release lists SHA-256 checksums in `SHA256SUMS.txt`; compare them if you want to be sure the download is intact.

To build it yourself, see [docs/development.md](docs/development.md).

## Connecting a model

Open Settings (the gear) and connect at least one provider. Each provider is connected the way that provider permits for third-party apps:

| Provider | How it connects | Why |
| --- | --- | --- |
| **OpenAI (GPT)** | **Sign in with ChatGPT**, or an API key | OpenAI lets users bring their ChatGPT plan to other apps through its own sign-in. Hover opens OpenAI's page in your browser and never sees your password. |
| **Anthropic (Claude)** | API key from the [Claude Console](https://platform.claude.com/settings/keys) | Anthropic [does not permit](https://code.claude.com/docs/en/legal-and-compliance) third-party apps to offer Claude subscription sign-in or to route requests through Free, Pro or Max plan credentials. API keys are the supported route. |
| **Google (Gemini)** | API key from [Google AI Studio](https://aistudio.google.com/apikey) | Google has no sign-in that brings a Gemini subscription into another app. Its [OAuth option for the Gemini API](https://ai.google.dev/gemini-api/docs/oauth) bills the app developer's own cloud project and is limited to listed test users, so it would not be "your" account. AI Studio keys have a free tier. |

API keys are billed per use by the provider, separately from any chat subscription.

**About Sign in with ChatGPT.** Hover uses the flow OpenAI documents for [open-source clients](https://developers.openai.com/siwc/token-sharing-open-source/sign-in): the first sign-in registers this install and OpenAI issues it a client ID, with no secret embedded in the app. OpenAI [says](https://developers.openai.com/siwc/quickstart) plan usage is available to "all open-source partners and selected private clients". If a sign-in is refused, the fallback is to [request a client ID](https://developers.openai.com/siwc/request-client-id) from OpenAI. The API-key route works either way.

## Using it

- **Talk instead of typing:** turn on **Listen** (the pill under the message box, or the tray menu). Hover then keeps listening, also after a restart and while hidden. Say what you want and pause; about a second of silence sends it. Speaking while Hover is working interrupts it: it drops what it was doing and handles what you just said ("stop" alone just stops it). In Settings → Voice you can choose your language (English by default) and require the word "Hover" first, which is worth turning on if other people talk nearby.
- **Live (Gemini):** click **Live** to have Gemini hear you and watch your screen continuously. Its replies are shown as text; Hover does not play the speech the Live API produces. It needs a Gemini API key. Just talk. Turn on Act to let it click and type (it still asks first; "Allow all in this chat" removes the pause). Switch Screen off to make it voice-only. It uses Gemini whichever model is selected in the header.
- **The bar and the full window:** Hover opens as a narrow bar at the top centre of the screen, with only what you use all the time: Screen, Act, the microphone and Send. **More** (the three dots) holds Live, New chat, Settings, the full window, Record screen and, on Windows, Run demo and Self-test. Click the Hover mark at its left to open the full window (whole conversation, model menu); the shrink button in the full window's header goes back to the bar. The bar can be dragged.
- **Self-test (Windows):** under More, or in Settings, **Self-test** asks Hover to do five everyday jobs in a folder of its own (save a Notepad file, rename a file and make a folder in File Explorer, a sum in Calculator, read the display scale in Settings) and checks each one. Every action still asks first, unless you choose Allow all in this chat. A report goes to Downloads: pass or fail for each job and why, model replies, screenshots, actions and settling with their times, missed clicks and other problems by kind. It never holds messages, replies, typed text or screenshots. Stop ends the test.
- **Recording a demo:** **Record screen** under More records the display Hover is on until you choose Stop recording, and saves a WebM video in Downloads. **Run demo** (Windows) does the same around a short built-in demo: Hover writes a shopping list in Notepad and saves it in a folder of its own; the recording stops by itself when Hover has finished. While recording, Hover's own window is left in the picture (it is normally kept out of screenshots and screen shares), so the model can see it too. Nothing is recorded unless you start it, and the video stays on your computer.
- **Test mode (Windows):** in Settings, off until you turn it on. When the PC has had no mouse or keyboard input for 10 minutes, Hover runs the self-test by itself, at most 4 times a day and 2 hours apart, and acts without asking during it, as with Allow all in this chat. Moving the mouse stops it. Each run uses your model like any request. Reports go to a folder you choose (by default Hover test reports in Documents); Hover sends them nowhere.
- **Show me, don't do it:** with Screen on, ask where something is or how to do something yourself. Hover marks it on your screen with an arrow, circle or box and a short note. It can also put a note alone on the screen, in a colour you ask for. The marks go when you send the next message, press **Clear marks**, close one with its X (Windows and macOS), or Hover starts acting.
- **Its own pointer:** Hover shows a pointer of its own where it clicks, scrolls and drags. On Windows your pointer is put back where it was after each action, so you can keep it parked; the click itself still goes through the system pointer for an instant, so an app that reacts to the pointer leaving may behave differently (turn this off in Settings if so). On macOS and Linux your pointer still moves.
- **A model on your own computer, set up for you:** in Settings, under Other models, Hover has [Ollama](https://ollama.com) download a small model, shows the progress, then connects to it and selects it. It suggests a size that fits your computer's memory; any name from Ollama's library can be typed instead. If Ollama is not installed, Hover can install it when you ask: on Windows it downloads Ollama's own installer (about 2 GB), runs it only if Windows confirms it is signed by Ollama Inc., and shows the installer's progress window; on macOS it downloads and opens the installer for you to finish; on Linux you install it yourself. Small models are slower and make more mistakes than Claude, Gemini or GPT, especially at acting in apps.
- **Only what is said to it:** while listening, your model is asked to judge whether what it heard was meant for Hover, and to let the rest pass: no answer, no action, nothing left in the chat. Talk that is not for Hover also does not interrupt work in progress; "stop", or anything that starts with "Hover", still does at once. The judging is done by your model from the words, not from your voice, so it can be wrong both ways. For a hard guarantee, use "Only when I say Hover first".
- **Custom instructions:** in Settings, write preferences Hover should always follow ("Use Outlook for email", "Answer in Hindi"). They cannot switch on Screen or Act or skip an approval.
- **Your own or a local model:** in Settings → Other models, give the address of any server that speaks the OpenAI chat format: Ollama or LM Studio on this computer (nothing leaves it), OpenRouter, or your own. A key is optional. Seeing the screen needs a model that takes pictures and acting needs one that calls tools; small local models click far less accurately than Claude, GPT or Gemini.
- **Dry run:** in Settings. Hover lists the steps it would take and does none of them.
- **Read replies aloud:** in Settings, off by default. Uses your system's own voices; while Hover speaks it does not listen.
- **Saved requests:** in Settings, keep things you ask for often. **Use** puts one in the message box; nothing runs until you send it.
- **Show where Hover clicks:** in Settings, off by default. A ring appears for a moment at each click (Windows and macOS).
- **Action speed:** in Settings, **Deliberate** pauses before each click or key press so you can follow along, **Balanced** is the default, **Fast** waits less for the screen after each action.
- **Stopping:** the Stop button, **Stop Hover** in the tray menu, moving the mouse, or pressing `Esc` twice within a second from any app while Hover is acting.
- `Enter` sends, `Shift+Enter` adds a line, `Esc` hides Hover, `Ctrl+D` (`Cmd+D` on a Mac) switches between talking and typing.
- The model button in the header switches model at any time. Switching between providers mid-chat carries the conversation over as text.
- With Screen on, "this", "here" and "that error" refer to what is on your screen.
- With Screen and Act on, ask for an outcome ("rename this file to notes.md", "reply to this email saying I'll be late") and approve the steps.

## Is this Skydive?

No. Skydive is OpenAI's work on making its own assistant respond in real time. Hover is a separate app that chases the same feeling, an assistant quick enough to talk to while you work, with three differences: it runs on Windows and Linux as well as macOS, it lets you bring any Claude, GPT or Gemini model, and you can read exactly what it does with your screen and microphone in this repository. It does not use OpenAI's Sky or Skydive code or models, and it will not be as fast as a system whose model and app were built together.

## Roadmap

- **A real-Mac pass**: run it, fix what breaks ([#7](https://github.com/aceparam/hover/issues/7)), and an Intel Mac build ([#8](https://github.com/aceparam/hover/issues/8)).
- **Wayland** support on Linux ([#10](https://github.com/aceparam/hover/issues/10)).
- **More instant commands** that skip the model ([#9](https://github.com/aceparam/hover/issues/9)).
- **A speed or detail setting** for screenshots ([#12](https://github.com/aceparam/hover/issues/12)).
- **Real multi-monitor and mixed-DPI testing** ([#11](https://github.com/aceparam/hover/issues/11)).
- **Signed installers, automatic updates and a project website**, which need paid certificates and hosting.

## Contributing

Hover is young, so a bug report from a real desk is worth as much as code.

- **Try it and tell us** what worked and what didn't: [open an issue](https://github.com/aceparam/hover/issues/new/choose) with your system and model.
- **Have a Mac?** Running Hover once and reporting back ([#7](https://github.com/aceparam/hover/issues/7)) is the most useful thing anyone can do right now.
- **Want to code?** Start with a [good first issue](https://github.com/aceparam/hover/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, tests and review, and [docs/development.md](docs/development.md) maps the code.

Security problems go privately through [SECURITY.md](SECURITY.md).

If Hover is useful to you, a star helps other people find it.

## Licence

Hover's own code is released under the [MIT licence](LICENSE).

The installers also bundle speech models that keep their own licences: [Whisper base](https://huggingface.co/onnx-community/whisper-base), [Moonshine base](https://huggingface.co/onnx-community/moonshine-base-ONNX) and [Silero VAD](https://huggingface.co/onnx-community/silero-vad) (see each model page). They are downloaded by `npm run models` and are not stored in this repository.

