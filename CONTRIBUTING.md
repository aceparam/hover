# Contributing to Hover

Thanks for helping. Hover is young, so bug reports from real desks are as valuable as code.

## Reporting a problem

Open an issue and include:

- your system (Windows 11, macOS 15, Ubuntu 24.04 on X11, ...), display scaling and number of monitors
- the model you were using (for example `gemini-2.5-flash`)
- what you asked, what Hover did, and what you expected
- for a wrong click or wrong window: the action's "In:" or "Sent to:" line from the chat

Do not paste API keys, and check screenshots for anything private before attaching them.

Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Working on the code

You need Node.js 22 or newer.

```bash
npm install
npm start          # build and run
npm test           # unit tests
npm run typecheck
npm run e2e        # launches the real app and drives it (see below)
```

`npm run e2e` needs Playwright (`npm install --no-save playwright`). On Linux it also needs an X11 display, `xdotool` and `xterm`; without a screen, run it under `xvfb-run -a -s "-screen 0 1280x800x24"`. It uses a scripted stand-in model, so no API key is needed.

The layout of the source is described in [docs/development.md](docs/development.md#layout).

## Where to start

- Issues labelled [good first issue](https://github.com/aceparam/hover/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) are small and self-contained. Say in the issue that you are taking one, so two people don't do the same work.
- Issues labelled [help wanted](https://github.com/aceparam/hover/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22) often need hardware the maintainers don't have, like a Mac or several monitors. A test report is a full contribution there.
- Not sure where something lives? [docs/how-it-works.md](docs/how-it-works.md) explains the design and [docs/development.md](docs/development.md#layout) maps the source.

## Pull requests

- Keep a pull request to one change, and say what it does and how you checked it.
- Add or update tests for behaviour you change. `npm test`, `npm run typecheck` and the CI run must pass.
- `node scripts/smoke.mjs` starts the packaged app after `npm run pack` or `npm run dist`; the Package and Release workflows run it on all three systems.
- The pictures in the README come from the e2e run: `HOVER_E2E_SCALE=2 HOVER_E2E_SHOTS=<folder> npm run e2e`, then copy the ones that changed into `docs/screenshots`.
- Anything that touches clicking, typing or focus should be checked with `npm run e2e` on the system it affects.
- Say plainly what you could not test (a system you do not have, a provider you have no account for).

## What happens to a pull request

1. **CI** runs on every pull request, from forks too: type check, unit tests, and the end-to-end run on Linux and Windows at normal and high-DPI scaling. Both jobs (`test` and `windows`) must pass before merging. A first-time contributor's run waits for a maintainer to approve it.
2. **The AI reviewer** comments (see below).
3. **A maintainer** reviews and merges. Changes reach `main` only through pull requests; force pushes and deleting `main` are blocked. The rules are in `.github/rulesets/protect-main.json`.

## How pull requests are reviewed

Maintainers review with the help of an AI reviewer defined in this repository (`.claude/agents/pr-reviewer.md`). It posts one comment on the pull request: straight away for branches of this repository, and for forks once a maintainer has started it. It reads the diff without running your code and checks the safety rules below, supply-chain changes (dependencies, workflows, model downloads), correctness and tests. A maintainer makes the decision; the reviewer only reports. You can read its checklist to see what will be looked at.

## Things that will not be merged

Hover can see a screen and control a computer, so some lines are fixed:

- Screen and Act stay off until the user switches them on, and actions keep their approval step.
- No telemetry, analytics or Hover-run server. The user's data goes only to the model provider they chose. The one other request is the daily update check (`src/main/update.ts`), which asks GitHub for the latest release number, sends nothing about the user, and can be switched off.
- No credentials in the repository, in logs or in test fixtures.
- Model output is never trusted: tool inputs stay validated, and text typed into apps is always passed as data.

## Cutting a release (maintainers)

1. Raise `version` in `package.json` (and `package-lock.json`, with `npm version <new> --no-git-tag-version`) through a pull request.
2. Once it is merged and CI is green: Actions → **Release** → **Run workflow** on `main`. It builds the installers for all three systems and prepares a **draft** release with checksums. Pushing a `v<version>` tag does the same.
3. Read the draft on the Releases page, edit the notes, and press **Publish**. Publishing creates the tag. Installed copies of Hover then tell their users a new version exists.

## Licence

By contributing you agree that your contribution is released under the [MIT licence](LICENSE).
