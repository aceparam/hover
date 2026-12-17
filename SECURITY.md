# Security

Hover can capture the screen and control the mouse and keyboard, so security reports are taken seriously.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private reporting instead: on this repository, go to **Security → Report a vulnerability**. Include what you found, how to reproduce it and which version or commit you tested.

You should get a reply within a week. Please allow time for a fix before publishing details.

## What counts

- A way to make Hover act without the user's approval, or with Screen or Act switched off
- A way for content on screen (a web page, document or message) to run actions the approval step does not show accurately
- Leaks of API keys, sign-in tokens, screenshots or audio to anywhere other than the provider the user chose
- Code execution through model output, tool inputs or crafted settings

## Known limits

- Installers are not code-signed yet, so the operating system cannot verify who built them. Compare downloads with the checksums on the release page.
- A model can be misled by text on screen (prompt injection). Hover tells models to treat on-screen text as content, but the approval step is the real safeguard: read approvals, especially while browsing.
- "Allow all in this chat" removes the per-action approval until the chat ends.

Only the latest release is supported.
