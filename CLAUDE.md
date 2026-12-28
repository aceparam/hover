# Hover

Floating desktop AI assistant (Electron + TypeScript). It can capture the screen and control mouse and keyboard, so correctness and safety of that path matter more than anything else here.

## Commands

- `npm test` — unit tests (Vitest)
- `npm run typecheck`
- `npm run e2e` — launches the real app with a scripted stand-in model (needs Playwright; on Linux an X11 display, `xdotool`, `xterm`)
- `npm start` — build and run

## Layout

- `src/main` — main process: `agent.ts` (turn loop, approvals, drafts), `actions/` (tools, input drivers per OS, geometry), `providers/` (Anthropic, OpenAI, Google, test double), `capture.ts`, `live.ts`, `store.ts`
- `src/preload` — the only bridge to the renderer (`window.hover`)
- `src/renderer` — sandboxed UI, voice and speech workers
- `scripts/` — build, model download, end-to-end test
- `.github/workflows` — CI, on-demand packaging, draft releases (by tag or started by hand)

## Rules that must hold

1. Screen and Act are off by default; nothing is captured or done until the user turns them on.
2. Every action goes through the approval step unless the user chose "Allow all in this chat".
3. No telemetry and no Hover-run server. Network traffic goes only to the model provider the user chose (and Hugging Face at build time for pinned models). The single exception is the daily update check in `src/main/update.ts`: a plain request to GitHub's releases API that carries no user data, only shows a link, and has a setting to turn it off. Do not add downloads, installs or any data to it. The opt-in diagnostics log (`src/main/diagnostics.ts`) stays on the user's computer and must never record messages, replies, typed text, key presses or screenshots.
4. Model output is untrusted: only offered tools run, inputs are schema-checked, typed text reaches the OS as data, links must be http(s). Marks drawn on screen (`point_out`) and Hover's own pointer are a click-through overlay whose text is set as text only; they need no approval because they change nothing, and must stay that way.
5. The renderer stays sandboxed with the strict CSP; new renderer capabilities go through a narrow, validated preload/IPC call.
6. Credentials are never logged, committed or put in fixtures.
7. Say plainly what was and was not verified; do not claim real-model or real-hardware testing that did not happen.

## Reviewing pull requests

Use the `review-pr` skill (`/review-pr <number>`). It reads the diff without running the contributor's code and hands it to the `pr-reviewer` agent.

The same reviewer runs automatically in `.github/workflows/pr-review.yml` (for fork pull requests a maintainer starts it by hand with the pull request number). That workflow has access to a secret while reading untrusted pull requests: never add a step to it that installs, builds or runs pull request code.
