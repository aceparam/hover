# Developing Hover

Start with [CONTRIBUTING.md](../CONTRIBUTING.md) for how pull requests are checked and reviewed.

## Run from source

Requires Node.js 22 or newer.

```bash
npm install
npm start
```

Hover appears as a narrow bar at the top centre of the screen and a tray / menu-bar icon is added. Press `Alt+Space` to show or hide it, and `Esc` to hide it.

On **macOS**, the two features need permission in System Settings → Privacy & Security (Settings in Hover links to both):

- **Screen & System Audio Recording** for Screen
- **Accessibility** for Act. macOS will also ask once whether Hover may control "System Events", which is how it types.

When run with `npm start`, macOS lists these permissions under "Electron".

On **Windows**, no setup is needed: Screen and Act work once switched on. Hover controls apps through Windows PowerShell, which is part of Windows. It cannot control windows that run as administrator unless Hover does too. If another app already uses `Alt+Space` (PowerToys Run, for example), Hover picks a free shortcut and shows it on the start screen.

On **Linux**, Act needs an X11 session and `xdotool` (`sudo apt install xdotool`). Wayland does not let apps control other apps, so Act is unavailable there.

## Commands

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

## Layout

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

