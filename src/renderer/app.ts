import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { LiveAudio } from './live-audio';
import { ScreenRecorder } from './recorder';
import { stripWakeWord } from './speech-segmenter';
import { Voice, type VoiceState } from './voice';
import { MAX_INSTRUCTIONS, PROVIDERS, SERVER_PRESETS, type HoverApi, type LocalModels, type AppState, type LiveEvent, type ChatEvent, type ConnectionStatus, type ModelInfo, type PermissionStatus, type ProviderId, type TranscriptItem } from '../shared/types';

declare global {
  interface Window {
    hover: HoverApi;
  }
}
const api = window.hover;

// ---------- tiny DOM helper ----------

type Child = Node | string | null | undefined | false;
type Props = Record<string, string | boolean | ((e: Event) => void) | undefined>;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') el.addEventListener(key.replace(/^on/, '').toLowerCase(), value);
    else if (key === 'class') el.className = String(value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, value);
  }
  for (const child of children) if (child) el.append(child);
  return el;
}

/** Static, app-authored SVG icons. */
function icon(name: keyof typeof ICONS): SVGElement {
  const tpl = document.createElement('template');
  tpl.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return tpl.content.firstChild as SVGElement;
}
/** Hover's mark: an orb floating above its shadow. Drawn the same way as the app icon (scripts/make-icons.mjs). */
function mark(): SVGElement {
  const tpl = document.createElement('template');
  tpl.innerHTML =
    '<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="mark-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8f9dff"/><stop offset="0.55" stop-color="#6a5cf0"/><stop offset="1" stop-color="#a45cf0"/></linearGradient></defs><circle class="mark-orb" cx="16" cy="12.5" r="8.5" fill="url(#mark-g)"/><rect class="mark-shadow" x="8" y="25.5" width="16" height="3.4" rx="1.7" fill="currentColor" opacity="0.35"/></svg>';
  return tpl.content.firstChild as SVGElement;
}
const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  back: '<path d="M15 18l-6-6 6-6"/>',
  chevron: '<path d="M6 9l6 6 6-6"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  pointer: '<path d="M5 3l14 8-6 2-2 6z"/>',
  send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  live: '<circle cx="12" cy="12" r="3" fill="currentColor"/><path d="M6.3 6.3a8 8 0 0 0 0 11.4M17.7 6.3a8 8 0 0 1 0 11.4"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor"/>',
  expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  collapse: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  record: '<circle cx="12" cy="12" r="5" fill="currentColor"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
};

// ---------- state ----------

let state: AppState;
let view: 'chat' | 'settings' = 'chat';
let menuOpen = false;
let menuFilter = '';
const modelCache = new Map<ProviderId, { models: ModelInfo[]; error?: string }>();
const modelLoading = new Set<ProviderId>();
let permissions: PermissionStatus | null = null;
const cardMessages = new Map<string, { text: string; ok: boolean }>();
let signingIn = false;
let draft = '';

const connected = (): ConnectionStatus[] => state.connections.filter((c) => c.method !== null);

function modelLabel(): string {
  const m = state.settings.model;
  if (!m) return 'Choose a model';
  return modelCache.get(m.provider)?.models.find((x) => x.id === m.id)?.label ?? m.id;
}

// ---------- markdown ----------

marked.setOptions({ gfm: true, breaks: true });
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node instanceof HTMLAnchorElement) {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noreferrer noopener');
  }
});
function renderMarkdown(el: HTMLElement, text: string): void {
  el.innerHTML = DOMPurify.sanitize(marked.parse(text, { async: false }), { FORBID_TAGS: ['img', 'style', 'form', 'input', 'button'], FORBID_ATTR: ['style'] });
}

// ---------- rendering ----------

const root = document.getElementById('app')!;
let chatEl: HTMLElement | null = null;
let inputEl: HTMLTextAreaElement | null = null;

/**
 * Hover is a small bar at the top of the screen unless the full panel is needed:
 * for settings, for choosing a model, or because the user prefers the panel.
 */
function mode(): 'bar' | 'panel' {
  // A new user stays in the full window, with the getting-started steps, until their first message.
  const starting = state.settings.showGuide && state.transcript.length === 0;
  return state.settings.compact && state.settings.model && view === 'chat' && !menuOpen && !starting ? 'bar' : 'panel';
}

function render(): void {
  const focusInput = document.activeElement === inputEl;
  const bar = mode() === 'bar';
  root.className = bar ? 'bar' : '';
  if (!bar) barMoreOpen = false;
  const parts = bar ? [renderComposer(true), renderBarMore(), renderBarCard()] : [renderHeader(), view === 'settings' ? renderSettings() : renderChat(), view === 'chat' ? renderComposer(false) : null, menuOpen ? renderMenu() : null];
  root.replaceChildren(...parts.filter((p): p is HTMLElement => p !== null));
  if (view === 'chat' && focusInput) inputEl?.focus();
  updateListenPill();
  scrollToEnd(true);
  syncLayout();
}

let sentLayout = '';
/** Asks for a window that fits: the bar is only as tall as what it is showing. */
function syncLayout(): void {
  const bar = mode() === 'bar';
  const height = bar ? Math.ceil(root.getBoundingClientRect().height) : 0;
  const key = `${bar}:${height}`;
  if (key === sentLayout) return;
  sentLayout = key;
  void api.layout(bar ? 'bar' : 'panel', height);
}
// A reply grows as it streams in; the window follows.
new ResizeObserver(() => state && syncLayout()).observe(root);

/** Whether the bar's small menu (Live, New chat, Settings, full window) is open. */
let barMoreOpen = false;
/** While the self-test runs, Stop ends the whole test rather than only the current job. */
let selfTestRunning = false;
let selfTestNote = '';

const screenRecorder = new ScreenRecorder(api);
/** Set while the built-in demo runs, so the recording stops by itself when Hover has finished. */
let demoRunning = false;

/** Starts or stops a screen recording; what happened is shown under the bar. */
async function toggleRecording(): Promise<void> {
  if (screenRecorder.active) {
    selfTestNote = 'Saving the recording…';
    render();
    selfTestNote = await screenRecorder.stop();
  } else {
    selfTestNote = (await screenRecorder.start()) ?? '';
  }
  render();
}

/** Records the screen while Hover does a short demo, then saves the video. */
async function startDemo(): Promise<void> {
  if (demoRunning || screenRecorder.active) return;
  selfTestNote = '';
  const problem = await screenRecorder.start();
  if (problem) {
    selfTestNote = problem;
    render();
    return;
  }
  demoRunning = true;
  selfTestNote = '';
  render();
  // A moment of the screen before Hover starts, so the video does not open mid-action.
  await new Promise((r) => setTimeout(r, 800));
  const result = await api.runDemo().catch(() => ({ ok: false, message: 'The demo could not run.' }));
  if (!result.ok) {
    await screenRecorder.discard();
    selfTestNote = result.message ?? 'The demo could not run.';
  } else {
    await new Promise((r) => setTimeout(r, 1500));
    selfTestNote = await screenRecorder.stop();
  }
  demoRunning = false;
  render();
}

/** Starts the self-test. Its result is added to the conversation; a problem starting it is shown under the bar. */
function startSelfTest(): void {
  if (selfTestRunning) return;
  selfTestRunning = true;
  selfTestNote = '';
  render();
  void api
    .runSelfTest()
    .then((r) => {
      if (!r.ok) selfTestNote = r.message;
    })
    .catch(() => (selfTestNote = 'The self-test could not run.'))
    .finally(() => {
      selfTestRunning = false;
      render();
    });
}

/** The bar keeps only what is used all the time; the rest is one click away here. */
function renderBarMore(): HTMLElement | null {
  if (!barMoreOpen) return null;
  const close = () => {
    barMoreOpen = false;
  };
  const item = (id: string, ic: keyof typeof ICONS, label: string, onClick: () => void, pressed?: boolean) =>
    h('button', { class: 'bar-more-item', id, ...(pressed === undefined ? {} : { 'aria-pressed': String(pressed) }), onClick: () => (close(), onClick()) }, icon(ic), label);
  return h(
    'div',
    { class: 'bar-more', id: 'bar-more', role: 'menu' },
    item('bar-live', 'live', liveActive() ? 'Stop Live' : 'Go Live', () => setLive(!liveActive()), liveActive()),
    item('bar-new', 'plus', 'New chat', () => (api.newChat(), render())),
    item('bar-settings', 'gear', 'Settings', openSettings),
    item('bar-expand', 'expand', 'Full window', () => void setSetting({ compact: false })),
    item('bar-record', 'record', screenRecorder.active ? 'Stop recording' : 'Record screen', () => void toggleRecording(), screenRecorder.active),
    state.platform === 'win32' && !screenRecorder.active ? item('bar-demo', 'live', 'Run demo', () => void startDemo()) : null,
    state.platform === 'win32' ? item('bar-self-test', 'check', selfTestRunning ? 'Stop self-test' : 'Self-test', () => (selfTestRunning ? void api.stopSelfTest() : startSelfTest())) : null,
  );
}

/** Transcript length when the user last closed the bar's reply card: nothing older is shown again. */
let barHiddenUpTo = 0;

/** Under the bar: the current request and what Hover did and said about it. Nothing when there is nothing to show. */
function renderBarCard(): HTMLElement | null {
  let from = state.transcript.length;
  for (let i = state.transcript.length - 1; i >= 0; i--) {
    if (state.transcript[i]!.kind === 'user') {
      from = i;
      break;
    }
    // Live mode and notices can produce replies with no typed request before them.
    from = i;
  }
  from = Math.max(from, barHiddenUpTo);
  const items = state.transcript.slice(from);
  if (items.length === 0 && !state.busy) {
    chatEl = null;
    return null;
  }
  chatEl = h('main', { id: 'chat', class: 'card-view' });
  for (const item of items) chatEl.append(renderItem(item));
  if (state.busy) chatEl.append(thinkingRow());
  const close = h(
    'button',
    {
      class: 'icon-btn card-close',
      id: 'card-close',
      title: 'Close (the conversation is kept: open the full window to read it)',
      'aria-label': 'Close reply',
      onClick: () => {
        barHiddenUpTo = state.transcript.length;
        render();
        inputEl?.focus();
      },
    },
    icon('close'),
  );
  // While Hover is working the card may hold an action waiting for approval, so it cannot be closed.
  return h('div', { class: 'card-wrap' }, chatEl, state.busy ? null : close);
}

function renderHeader(): HTMLElement {
  if (view === 'settings') {
    return h(
      'header',
      {},
      h('button', { class: 'icon-btn', title: 'Back', 'aria-label': 'Back', onClick: () => ((view = 'chat'), render(), inputEl?.focus()) }, icon('back')),
      h('div', { class: 'brand' }, 'Settings'),
      h('div', { class: 'spacer' }),
      h('button', { class: 'icon-btn', title: 'Hide (Esc)', 'aria-label': 'Hide', onClick: () => api.hide() }, icon('close')),
    );
  }
  return h(
    'header',
    {},
    h('div', { class: 'brand' }, mark(), 'Hover'),
    h(
      'button',
      {
        class: 'model-btn',
        id: 'model-btn',
        title: 'Choose model',
        onClick: () => (connected().length ? toggleMenu() : openSettings()),
      },
      h('span', {}, modelLabel()),
      icon('chevron'),
    ),
    h('div', { class: 'spacer' }),
    state.update ? h('button', { class: 'update-btn', id: 'update-btn', title: `Hover ${state.update.version} is available. You have ${state.version}.`, onClick: () => api.openExternal(state.update!.url) }, `Update to ${state.update.version}`) : null,
    h('button', { class: 'icon-btn', title: 'New chat', 'aria-label': 'New chat', onClick: () => api.newChat() }, icon('plus')),
    state.settings.model ? h('button', { class: 'icon-btn', id: 'compact-btn', title: 'Shrink to the bar at the top of the screen', 'aria-label': 'Shrink to bar', onClick: () => setSetting({ compact: true }) }, icon('collapse')) : null,
    h('button', { class: 'icon-btn', id: 'settings-btn', title: 'Settings', 'aria-label': 'Settings', onClick: openSettings }, icon('gear')),
    h('button', { class: 'icon-btn', title: 'Hide (Esc)', 'aria-label': 'Hide', onClick: () => api.hide() }, icon('close')),
  );
}

function renderChat(): HTMLElement {
  chatEl = h('main', { id: 'chat' });
  if (state.transcript.length === 0) {
    const none = connected().length === 0;
    chatEl.append(
      h(
        'div',
        { class: 'empty' },
        h('h2', {}, none ? 'Welcome to Hover' : 'What can I help with?'),
        // The steps say the same thing, so the introduction is only shown once they are hidden.
        state.settings.showGuide ? null : h('p', {}, none ? 'Connect Claude, GPT or Gemini with your own account to get started.' : 'Ask anything. Turn on Screen to let Hover see what you are looking at, and Act to let it work in your apps.'),
        none && !state.settings.showGuide ? h('button', { class: 'btn primary', onClick: openSettings }, 'Connect a model') : null,
        state.settings.showGuide ? renderGuide() : null,
        none ? null : renderExamples(),
        none ? null : h('p', { class: 'hint' }, 'Press ', h('kbd', {}, state.settings.hotkey.replace(/\+/g, ' + ')), ' anywhere to show or hide Hover.'),
      ),
    );
  } else {
    for (const item of state.transcript) chatEl.append(renderItem(item));
    if (state.busy) chatEl.append(thinkingRow());
  }
  return chatEl;
}

/** The three things a new user has to do once, each a button that does it. */
function renderGuide(): HTMLElement {
  const s = state.settings;
  const hasModel = connected().length > 0 && !!s.model;
  const step = (id: string, done: boolean, title: string, detail: string, onClick: () => void) =>
    h('button', { class: `guide-step${done ? ' done' : ''}`, id, 'aria-pressed': String(done), onClick }, h('span', { class: 'guide-mark' }, done ? '✓' : ''), h('span', {}, h('strong', {}, title), h('small', {}, detail)));
  return h(
    'div',
    { class: 'guide', id: 'guide' },
    step('guide-model', hasModel, hasModel ? 'Model connected' : connected().length ? 'Choose a model' : 'Connect a model', 'Your own Claude, GPT or Gemini account. Hover has no account of its own.', () => (connected().length ? toggleMenu() : openSettings())),
    step('guide-screen', s.screenAccess, 'Let Hover see your screen', 'A screenshot goes to your model with each message, only while Screen is on.', () => setSetting({ screenAccess: !s.screenAccess })),
    step('guide-act', s.actionsEnabled, 'Let Hover work in your apps', 'It clicks and types for you, and asks before every action.', () => setSetting({ actionsEnabled: !s.actionsEnabled })),
    h('button', { class: 'link', id: 'guide-hide', onClick: () => setSetting({ showGuide: false }) }, hasModel ? 'Hide these steps' : 'Skip'),
  );
}

/** Things to try, matched to what is switched on. Choosing one fills the box; the user still sends it. */
function renderExamples(): HTMLElement {
  const s = state.settings;
  const ideas = s.actionsEnabled && s.screenAccess ? ['Open a new browser tab and search for the weather this weekend', 'Reply to this message saying I will be ten minutes late'] : s.screenAccess ? ['What is on my screen?', 'Summarise what I am looking at'] : ['Write a short, polite email declining a meeting', 'Explain this in plain words: …'];
  return h(
    'div',
    { class: 'examples', id: 'examples' },
    ...ideas.map((text) =>
      h(
        'button',
        {
          class: 'example',
          onClick: () => {
            draft = text;
            render();
            inputEl?.focus();
          },
        },
        text,
      ),
    ),
  );
}

function thinkingRow(): HTMLElement {
  return h('div', { class: 'thinking', id: 'thinking' }, h('span', { class: 'spinner' }), 'Working…');
}

const STATUS_TEXT: Record<Extract<TranscriptItem, { kind: 'tool' }>['status'], string> = {
  pending: 'Needs approval',
  running: 'Running…',
  done: 'Done',
  denied: 'Declined',
  error: 'Failed',
};

function renderItem(item: TranscriptItem): HTMLElement {
  switch (item.kind) {
    case 'user':
      return h('div', { class: 'msg user', 'data-id': item.id }, item.text, item.screenshot ? h('span', { class: 'seen' }, 'with a screenshot of your screen') : null);
    case 'assistant': {
      const el = h('div', { class: 'msg assistant', 'data-id': item.id });
      renderMarkdown(el, item.text);
      return el;
    }
    case 'error':
      return h('div', { class: 'msg error', 'data-id': item.id }, item.text);
    case 'tool': {
      const approve = (decision: 'once' | 'chat' | 'deny') => () => api.resolveApproval(item.id, decision);
      return h(
        'div',
        { class: `tool ${item.status}`, 'data-id': item.id },
        h('div', { class: 'tool-row' }, item.status === 'running' ? h('span', { class: 'spinner' }) : null, h('span', { class: 'summary', title: item.summary }, item.summary), h('span', { class: 'status' }, STATUS_TEXT[item.status])),
        item.detail ? h('div', { class: 'detail' }, item.detail) : null,
        item.status === 'pending'
          ? h(
              'div',
              { class: 'approve' },
              h('button', { class: 'btn primary', onClick: approve('once') }, 'Allow'),
              h('button', { class: 'btn', onClick: approve('chat') }, 'Allow all in this chat'),
              h('button', { class: 'btn', onClick: approve('deny') }, 'Decline'),
            )
          : null,
      );
    }
  }
}

function replaceItem(item: TranscriptItem): void {
  const old = chatEl?.querySelector(`[data-id="${item.id}"]`);
  if (old) old.replaceWith(renderItem(item));
}

function scrollToEnd(force = false): void {
  if (!chatEl) return;
  const near = chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight < 120;
  if (force || near) chatEl.scrollTop = chatEl.scrollHeight;
}

function renderComposer(bar: boolean): HTMLElement {
  const s = state.settings;
  inputEl = h('textarea', {
    id: 'input',
    rows: '1',
    placeholder: heardSoFar ? `“${heardSoFar}”` : idlePlaceholder(),
    onInput: () => {
      draft = inputEl!.value;
      autosize();
      sendBtn.disabled = !state.busy && !draft.trim();
    },
    onKeydown: (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'Enter' && !ke.shiftKey && !ke.isComposing) {
        ke.preventDefault();
        submit();
      }
    },
  });
  inputEl.value = draft;
  const stopTitle = selfTestRunning ? 'Stop the self-test' : 'Stop';
  const sendBtn = h('button', { class: `send${state.busy ? ' stop' : ''}`, id: 'send', title: state.busy ? stopTitle : 'Send', 'aria-label': state.busy ? stopTitle : 'Send', onClick: () => (state.busy ? (selfTestRunning ? api.stopSelfTest() : api.stop()) : submit()) }, icon(state.busy ? 'stop' : 'send'));
  sendBtn.disabled = !state.busy && !draft.trim();
  const toggle = (id: string, label: string, title: string, on: boolean, ic: keyof typeof ICONS, onClick: () => void) =>
    h('button', { class: 'toggle', id, title, 'aria-pressed': String(on), onClick }, icon(ic), label);
  queueMicrotask(autosize);
  return h(
    'footer',
    {},
    h(
      'div',
      { class: `composer${state.busy ? ' busy' : ''}` },
      bar ? h('button', { class: 'mark-btn', id: 'expand-btn', title: 'Open the full window: the whole conversation and the model menu', 'aria-label': 'Open the full window', onClick: () => setSetting({ compact: false }) }, mark()) : null,
      inputEl,
      h(
        'div',
        { class: 'composer-row' },
        toggle('toggle-screen', 'Screen', s.screenAccess ? 'Hover sees your screen with each message. Click to turn off.' : 'Let Hover see your screen with each message', s.screenAccess, 'eye', () => setSetting({ screenAccess: !s.screenAccess })),
        toggle('toggle-act', 'Act', s.actionsEnabled ? 'Hover can click and type in your apps, asking first. Click to turn off.' : 'Let Hover click and type in your apps (it asks first)', s.actionsEnabled, 'pointer', () => setSetting({ actionsEnabled: !s.actionsEnabled })),
        // In the bar, Live sits in the More menu until it is on.
        bar && !liveActive() && state.live !== 'connecting' ? null : toggle('toggle-live', state.live === 'connecting' ? 'Connecting…' : 'Live', liveActive() ? 'Live: Gemini hears your microphone and sees your screen continuously. Click to stop.' : 'Go live with Gemini: it hears you and sees your screen continuously, and answers in text. Audio and screen are streamed to Google while this is on.', liveActive(), 'live', () => setLive(!liveActive())),
        liveActive() ? null : toggle('toggle-listen', LISTEN_TEXT[voiceState], 'Talk instead of typing. Hover keeps listening and sends what you say; speech is turned into text on this computer.', voiceState !== 'off' && voiceState !== 'error', 'mic', () => setListening(!state.settings.listening)),
        state.marks > 0 ? h('button', { class: 'toggle', id: 'clear-marks', title: 'Remove what Hover drew on your screen', onClick: () => void api.clearMarks() }, 'Clear marks') : null,
        h('div', { class: 'spacer' }),
        sendBtn,
        bar ? h('button', { class: 'icon-btn', id: 'more-btn', title: 'More: Live, new chat, settings, full window', 'aria-label': 'More', 'aria-expanded': String(barMoreOpen), onClick: () => ((barMoreOpen = !barMoreOpen), render()) }, icon('more')) : null,
      ),
      (() => {
        const note = h('div', { class: 'voice-note', id: 'voice-note' }, voiceError);
        note.hidden = !voiceError;
        return note;
      })(),
      liveError ? h('div', { class: 'voice-note', id: 'live-note' }, liveError) : null,
      s.dryRun && s.actionsEnabled ? h('div', { class: 'voice-note', id: 'dry-run-note' }, 'Dry run: Hover lists the steps and does none of them. Turn it off in Settings.') : null,
      screenRecorder.active ? h('div', { class: 'voice-note recording', id: 'recording-note' }, demoRunning ? 'Recording the demo. It stops by itself when Hover has finished.' : 'Recording the screen. Stop it under More.') : null,
      selfTestNote ? h('div', { class: 'voice-note', id: 'self-test-note' }, selfTestNote) : null,
    ),
  );
}

function autosize(): void {
  if (!inputEl) return;
  inputEl.style.height = 'auto';
  inputEl.style.height = `${Math.min(inputEl.scrollHeight, 140)}px`;
}

async function setSetting(patch: Partial<AppState['settings']>): Promise<void> {
  state.settings = await api.updateSettings(patch);
  render();
  if (view === 'chat') inputEl?.focus();
}

function submit(): void {
  const text = draft.trim();
  if (!text || state.busy) return;
  if (!state.settings.model && state.live !== 'on') {
    if (connected().length) toggleMenu();
    else openSettings();
    return;
  }
  draft = '';
  if (inputEl) inputEl.value = '';
  // A note about the last recording or self-test has been read by now.
  if (selfTestNote && !screenRecorder.active) selfTestNote = '';
  autosize();
  // The first message ends the introduction: from now on Hover opens as the bar.
  if (state.settings.showGuide) void api.updateSettings({ showGuide: false }).then((saved) => (state.settings = saved));
  void api.send(text);
}

// ---------- voice ----------

const LANGUAGES: [string, string][] = [
  ['en', 'English'], ['hi', 'Hindi'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'], ['it', 'Italian'], ['nl', 'Dutch'],
  ['ru', 'Russian'], ['ar', 'Arabic'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['tr', 'Turkish'], ['id', 'Indonesian'], ['bn', 'Bengali'],
  ['ta', 'Tamil'], ['te', 'Telugu'], ['mr', 'Marathi'], ['gu', 'Gujarati'], ['pa', 'Punjabi'], ['ur', 'Urdu'],
];

let voiceState: VoiceState = 'off';
/** Words recognised so far in the sentence being spoken, shown where the user would type. */
let heardSoFar = '';
const idlePlaceholder = (): string => (liveActive() ? 'Live: just talk, or type here' : state.settings.model ? 'Ask Hover…' : 'Connect a model to start');
function showHeard(text: string): void {
  heardSoFar = text;
  if (inputEl) inputEl.placeholder = text ? `“${text}”` : idlePlaceholder();
}

/** What a transcript asks for once the wake word is accounted for; null when it is not a request. */
function spokenRequest(text: string): string | null {
  const request = state.settings.wakeWord ? stripWakeWord(text) : text;
  return request || null;
}
let voiceError = '';
/** What was said to interrupt Hover, sent as soon as it has stopped. */
const spoken: string[] = [];

const voice = new Voice({
  onState: (next, error) => {
    voiceState = next;
    if (next === 'error') voiceError = error ?? 'Voice stopped unexpectedly.';
    else if (next === 'starting' || next === 'hearing') voiceError = '';
    if (next !== 'hearing' && next !== 'transcribing') showHeard('');
    if (next === 'error') {
      // The microphone is closed, so the switch must not claim Hover is still listening.
      state.settings.listening = false;
      void api.updateSettings({ listening: false });
    }
    updateListenPill();
  },
  onPartial: (text) => {
    if (hoverIsSpeaking()) return;
    if (!state.settings.wakeWord || stripWakeWord(text) !== null) showHeard(text);
  },
  onDraft: (text) => {
    // They paused: probably the whole request. Let the model start on it; if they carry on, it is dropped.
    const request = spokenRequest(text);
    if (hoverIsSpeaking()) return;
    if (!request || state.busy || !state.settings.model || liveActive()) return;
    if (/^(stop|cancel|wait|quiet|never ?mind)[.!]?$/i.test(request)) return;
    void api.prepare(request);
  },
  onTranscript: (text) => {
    showHeard('');
    if (hoverIsSpeaking()) return;
    let request: string | null = text;
    if (state.settings.wakeWord) request = stripWakeWord(text);
    if (!request) return;
    const stopWord = /^(stop|cancel|wait|quiet|never ?mind)[.!]?$/i.test(request);
    // Talk that may not be for Hover does not interrupt its work: it waits until Hover is done and is judged then.
    // "Stop" and anything said to Hover by name still interrupt at once.
    if (state.busy && state.settings.addressedOnly && !state.settings.wakeWord && !stopWord && stripWakeWord(text) === null) {
      spoken.push(request);
      return;
    }
    if (state.busy) {
      // Speaking while Hover is working interrupts it: the work in progress is dropped
      // and what was just said is handled instead, as soon as the stop has taken effect.
      spoken.length = 0;
      if (!stopWord) spoken.push(request);
      void api.stop();
      return;
    }
    spoken.push(request);
    flushSpoken();
  },
});

/** Reading replies aloud, with the system's own voices. */
let spokenReply = '';
let quietUntil = 0;
/** True while Hover is talking, and for a moment after: what the microphone hears then is Hover itself. */
function hoverIsSpeaking(): boolean {
  return (typeof speechSynthesis !== 'undefined' && speechSynthesis.speaking) || Date.now() < quietUntil;
}
function hush(): void {
  if (typeof speechSynthesis !== 'undefined' && speechSynthesis.speaking) {
    speechSynthesis.cancel();
    quietUntil = Date.now() + 500;
  }
}
/** What is read aloud: the reply without markdown marks, code blocks or links, and not endlessly long. */
function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_`#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 700);
}
function speakReply(): void {
  if (!state.settings.speak || typeof speechSynthesis === 'undefined' || liveActive()) return;
  const last = [...state.transcript].reverse().find((i) => i.kind === 'assistant' || i.kind === 'user');
  if (!last || last.kind !== 'assistant' || last.id === spokenReply) return;
  spokenReply = last.id;
  const text = speakable(last.text);
  if (!text) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = state.settings.voiceLanguage || 'en';
  utterance.onend = utterance.onerror = () => (quietUntil = Date.now() + 500);
  speechSynthesis.speak(utterance);
}

function flushSpoken(): void {
  if (state.busy || spoken.length === 0) return;
  if (!state.settings.model) {
    spoken.length = 0;
    voiceError = 'Choose a model first, then speak again.';
    updateListenPill();
    return;
  }
  void api.send(spoken.splice(0).join(' '), true);
}

const LISTEN_TEXT: Record<VoiceState, string> = { off: 'Listen', starting: 'Starting…', listening: 'Listening', hearing: 'Hearing you…', transcribing: 'Got it…', error: 'Listen' };

function updateListenPill(): void {
  const pill = document.getElementById('toggle-listen');
  if (pill) {
    pill.setAttribute('aria-pressed', String(voiceState !== 'off' && voiceState !== 'error'));
    pill.setAttribute('data-voice', voiceState);
    pill.lastChild!.textContent = LISTEN_TEXT[voiceState];
  }
  const note = document.getElementById('voice-note');
  if (note) {
    note.textContent = voiceError;
    note.hidden = !voiceError;
  }
}

/** Opens or closes the microphone to match the saved setting. */
async function syncVoice(): Promise<void> {
  const want = state.settings.listening && !liveActive();
  if (want && !voice.running) {
    if (!(await api.requestMicrophone())) {
      voiceError = 'Hover is not allowed to use the microphone. Allow it in System Settings → Privacy & Security → Microphone.';
      state.settings = await api.updateSettings({ listening: false });
      return updateListenPill();
    }
    await voice.start(state.settings.voiceLanguage, state.settings.planAhead);
  } else if (!want && voice.running) {
    spoken.length = 0;
    voice.stop();
  }
}

async function setListening(on: boolean): Promise<void> {
  voiceError = '';
  state.settings = await api.updateSettings({ listening: on });
  await syncVoice();
  updateListenPill();
}

// ---------- live mode ----------

let liveError = '';
const liveAudio = new LiveAudio((pcm) => api.liveAudio(pcm));
const liveActive = (): boolean => state.live === 'on' || state.live === 'connecting';

async function setLive(on: boolean): Promise<void> {
  liveError = '';
  if (!on) {
    await api.setLive(false);
    return;
  }
  state.live = 'connecting';
  render();
  const res = await api.setLive(true);
  if (!res.ok) {
    state.live = 'off';
    liveError = res.error ?? '';
    render();
  }
}

async function onLiveEvent(e: LiveEvent): Promise<void> {
  const was = state.live;
  state.live = e.state;
  if (e.state === 'error') liveError = e.message ?? 'Live mode stopped.';
  if (e.state === 'on' && was !== 'on') {
    // Live takes over the microphone from on-device listening.
    if (voice.running) voice.stop();
    try {
      await liveAudio.start();
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      liveError = name === 'NotFoundError' ? 'No microphone was found.' : 'Hover could not open the microphone. Allow it in your system privacy settings.';
      void api.setLive(false);
    }
  } else if (e.state === 'off' || e.state === 'error') {
    liveAudio.stop();
    void syncVoice();
  }
  render();
}

// ---------- model menu ----------

function toggleMenu(): void {
  menuOpen = !menuOpen;
  menuFilter = '';
  if (menuOpen) for (const c of connected()) void loadModels(c.provider);
  render();
  if (menuOpen) document.querySelector<HTMLInputElement>('#model-filter')?.focus();
}

async function loadModels(provider: ProviderId, force = false): Promise<void> {
  if (modelLoading.has(provider) || (!force && modelCache.has(provider) && !modelCache.get(provider)!.error)) return;
  modelLoading.add(provider);
  const result = await api.listModels(provider);
  modelLoading.delete(provider);
  modelCache.set(provider, result);
  if (menuOpen) refreshMenuList();
  else render();
}

async function chooseModel(provider: ProviderId, id: string): Promise<void> {
  menuOpen = false;
  // A quick model only works alongside a main model of the same provider.
  const quick = state.settings.quickModel;
  const keep = quick && quick.provider === provider && quick.id !== id;
  await setSetting(keep ? { model: { provider, id } } : { model: { provider, id }, quickModel: null });
}

function menuList(): HTMLElement {
  const list = h('div', { class: 'menu-list', id: 'model-list' });
  const q = menuFilter.trim().toLowerCase();
  for (const c of connected()) {
    const meta = PROVIDERS[c.provider];
    list.append(h('div', { class: 'menu-group' }, `${meta.modelsName} · ${c.provider === 'custom' ? c.label ?? 'your server' : c.method === 'oauth' ? 'ChatGPT plan' : 'API key'}`));
    const cached = modelCache.get(c.provider);
    if (!cached) {
      list.append(h('div', { class: 'menu-note' }, 'Loading models…'));
      continue;
    }
    if (cached.error) list.append(h('div', { class: 'menu-note err' }, cached.error, ' ', h('button', { class: 'link', onClick: () => (modelCache.delete(c.provider), refreshMenuList(), void loadModels(c.provider, true)) }, 'Retry')));
    const matches = cached.models.filter((m) => !q || m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q));
    for (const m of matches) {
      const current = state.settings.model?.provider === m.provider && state.settings.model.id === m.id;
      list.append(h('button', { class: `menu-item${current ? ' current' : ''}`, 'data-model': m.id, onClick: () => chooseModel(m.provider, m.id) }, h('span', {}, m.label), m.label !== m.id ? h('small', {}, m.id) : null));
    }
    // Any model ID works, including ones released after this list was built.
    if (q && !cached.models.some((m) => m.id.toLowerCase() === q)) {
      list.append(h('button', { class: 'menu-item', onClick: () => chooseModel(c.provider, menuFilter.trim()) }, h('span', {}, `Use “${menuFilter.trim()}”`), h('small', {}, 'custom model ID')));
    }
  }
  return list;
}

function refreshMenuList(): void {
  document.getElementById('model-list')?.replaceWith(menuList());
}

function renderMenu(): HTMLElement {
  return h(
    'div',
    { class: 'menu', id: 'model-menu' },
    h('input', {
      id: 'model-filter',
      type: 'text',
      placeholder: 'Search or enter a model ID',
      spellcheck: 'false',
      onInput: (e) => {
        menuFilter = (e.target as HTMLInputElement).value;
        refreshMenuList();
      },
    }),
    menuList(),
  );
}

// ---------- settings ----------

function openSettings(): void {
  view = 'settings';
  menuOpen = false;
  render();
  if (state.settings.model) void loadModels(state.settings.model.provider);
  void api.getPermissions().then((p) => {
    permissions = p;
    if (view === 'settings') render();
  });
}

/** After connecting, select a sensible model if none is chosen yet. */
async function afterConnect(provider: ProviderId, connections: ConnectionStatus[]): Promise<void> {
  state.connections = connections;
  modelCache.delete(provider);
  await loadModels(provider, true);
  if (!state.settings.model) {
    const models = modelCache.get(provider)?.models ?? [];
    const pick = (provider === 'anthropic' && models.find((m) => m.id === 'claude-opus-5-5')) || models[0];
    if (pick) state.settings = await api.updateSettings({ model: { provider, id: pick.id } });
  }
  render();
}

function keyRow(provider: ProviderId, placeholder: string): HTMLElement {
  const input = h('input', { type: 'password', placeholder, autocomplete: 'off', spellcheck: 'false', 'data-key': provider });
  const save = h('button', { class: 'btn', 'data-save': provider }, 'Save');
  const go = async () => {
    if (!input.value.trim()) return;
    save.disabled = true;
    save.textContent = 'Checking…';
    const res = await api.setApiKey(provider, input.value);
    cardMessages.set(provider, res.ok ? { text: 'Connected.', ok: true } : { text: res.error ?? 'Could not save that key.', ok: false });
    if (res.ok) await afterConnect(provider, res.connections);
    else render();
  };
  save.addEventListener('click', go);
  input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  return h('div', { class: 'row' }, input, save);
}

/** Requests saved to run again: pick one to put it in the message box. */
function savedCard(): HTMLElement {
  const saved = state.settings.saved;
  const lastRequest = [...state.transcript].reverse().find((i) => i.kind === 'user');
  const name = h('input', { type: 'text', id: 'saved-name', placeholder: 'Name, for example “Morning report”', maxlength: '60' }) as HTMLInputElement;
  const text = h('input', { type: 'text', id: 'saved-text', placeholder: 'What to ask Hover', maxlength: '4000' }) as HTMLInputElement;
  if (lastRequest?.kind === 'user') text.value = lastRequest.text;
  const add = h('button', { class: 'btn', id: 'saved-add', onClick: () => name.value.trim() && text.value.trim() && void setSetting({ saved: [...saved, { name: name.value, text: text.value }] }) }, 'Save');
  return h(
    'div',
    { class: 'card', id: 'saved-card' },
    h('div', { class: 'card-head' }, h('strong', {}, 'Saved requests')),
    ...saved.map((r, index) =>
      h(
        'div',
        { class: 'row saved-row' },
        h('span', { class: 'saved-name', title: r.text }, r.name),
        h(
          'button',
          {
            class: 'btn',
            'data-use': String(index),
            onClick: () => {
              draft = r.text;
              view = 'chat';
              render();
              inputEl?.focus();
            },
          },
          'Use',
        ),
        h('button', { class: 'btn danger', 'data-forget': String(index), onClick: () => void setSetting({ saved: saved.filter((_, i) => i !== index) }) }, 'Delete'),
      ),
    ),
    h('div', { class: 'row' }, name),
    h('div', { class: 'row' }, text, add),
    h('p', {}, 'Something you ask for often. Use puts it in the message box so you can check it and press Enter; nothing runs by itself. The box above starts with your last request.'),
  );
}

function providerCard(provider: ProviderId): HTMLElement {
  const meta = PROVIDERS[provider];
  const conn = state.connections.find((c) => c.provider === provider)!;
  const message = cardMessages.get(provider);
  const card = h(
    'div',
    { class: 'card', 'data-provider': provider },
    h(
      'div',
      { class: 'card-head' },
      h('strong', {}, `${meta.modelsName} `, h('span', { class: 'menu-note' }, provider === 'custom' ? 'local or OpenAI-compatible' : `by ${meta.name}`)),
      conn.method ? h('span', { class: 'badge' }, provider === 'custom' ? `Connected · ${conn.label}` : conn.method === 'oauth' ? `Signed in · ${conn.label}` : `API key · ${conn.label}`) : h('span', { class: 'badge off' }, 'Not connected'),
    ),
  );
  const keyLink = h('button', { class: 'link', onClick: () => api.openExternal(meta.keyUrl) }, 'Get a key');

  if (conn.method) {
    card.append(
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'btn danger',
            onClick: async () => {
              const res = await api.disconnect(provider);
              state.connections = res.connections;
              state.settings = (await api.getState()).settings;
              modelCache.delete(provider);
              if (res.note) cardMessages.set(provider, { text: res.note, ok: false });
              else cardMessages.delete(provider);
              render();
            },
          },
          provider === 'custom' ? 'Disconnect' : conn.method === 'oauth' ? 'Sign out' : 'Remove key',
        ),
      ),
    );
  } else if (provider === 'openai') {
    card.append(
      h('p', {}, 'Use your ChatGPT plan through OpenAI’s own sign-in. It opens in your browser; Hover never sees your password.'),
      h(
        'div',
        { class: 'row' },
        signingIn
          ? h('button', { class: 'btn', onClick: () => api.cancelSignIn() }, 'Waiting for browser… Cancel')
          : h(
              'button',
              {
                class: 'btn primary',
                id: 'signin-openai',
                onClick: async () => {
                  signingIn = true;
                  cardMessages.delete(provider);
                  render();
                  const res = await api.signInOpenAI();
                  signingIn = false;
                  if (res.ok) {
                    cardMessages.set(provider, { text: 'Signed in.', ok: true });
                    await afterConnect(provider, res.connections);
                  } else {
                    if (res.error) cardMessages.set(provider, { text: res.error, ok: false });
                    render();
                  }
                },
              },
              'Sign in with ChatGPT',
            ),
      ),
      h('div', { class: 'or' }, 'or use an API key (billed per use) · ', keyLink),
      keyRow(provider, 'sk-…'),
    );
  } else if (provider === 'custom') {
    const preset = SERVER_PRESETS.find((p) => p.id === customPreset);
    const url = h('input', { type: 'text', id: 'custom-url', placeholder: 'http://localhost:11434/v1', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    const key = h('input', { type: 'password', id: 'custom-key', placeholder: preset?.keyHint ?? 'Key (leave empty for a local server)', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    const save = h('button', { class: 'btn', id: 'custom-save' }, 'Connect') as HTMLButtonElement;
    url.value = customUrlDraft;
    url.addEventListener('input', () => {
      customUrlDraft = url.value;
      // Typing another address means the choice above no longer describes it.
      if (preset && url.value.trim().replace(/\/+$/, '') !== preset.url) {
        customPreset = null;
        render();
        (document.getElementById('custom-url') as HTMLInputElement | null)?.focus();
      }
    });
    const presets = h(
      'div',
      { class: 'row presets', id: 'custom-presets' },
      ...SERVER_PRESETS.map((p) =>
        h(
          'button',
          {
            class: `btn${p.id === customPreset ? ' primary' : ''}`,
            'data-preset': p.id,
            onClick: () => {
              customPreset = p.id;
              customUrlDraft = p.url;
              cardMessages.delete('custom');
              render();
              (document.getElementById(p.id === 'lmstudio' || p.id === 'ollama' ? 'custom-save' : 'custom-key') as HTMLElement | null)?.focus();
            },
          },
          p.name,
        ),
      ),
    );
    const go = async () => {
      if (!url.value.trim()) return;
      save.disabled = true;
      save.textContent = 'Checking…';
      const res = await api.setCustomServer(url.value, key.value);
      cardMessages.set(provider, res.ok ? { text: 'Connected.', ok: true } : { text: res.error ?? 'Could not reach that server.', ok: false });
      if (res.ok) {
        customPreset = null;
        customUrlDraft = '';
        state.settings = (await api.getState()).settings;
        await afterConnect(provider, res.connections);
      } else render();
    };
    save.addEventListener('click', go);
    for (const el of [url, key]) el.addEventListener('keydown', (e) => e.key === 'Enter' && go());
    card.append(localSetup());
    card.append(
      h('p', {}, 'Any server that speaks the OpenAI chat format: OpenRouter, LM Studio or Ollama on this computer (nothing leaves it), or your own. Pick one, or give an address ending in /v1. Seeing the screen needs a model that takes pictures, and acting needs one that can call tools; small local models are much less accurate at clicking than Claude, GPT or Gemini.'),
      presets,
      ...(preset ? [h('p', { class: 'hint', id: 'custom-about' }, preset.about, ' ', preset.keyUrl ? h('button', { class: 'link', id: 'custom-key-link', onClick: () => api.openExternal(preset.keyUrl!) }, 'Get a key') : null)] : []),
      h('div', { class: 'row' }, url),
      h('div', { class: 'row' }, key, save),
    );
  } else if (provider === 'anthropic') {
    card.append(h('p', {}, 'Anthropic does not allow Claude subscription sign-in inside other apps, so Claude connects with an API key from the Claude Console (billed per use). ', keyLink), keyRow(provider, 'sk-ant-…'));
  } else {
    card.append(h('p', {}, 'Gemini connects with an API key from Google AI Studio, which includes a free tier. Google offers no sign-in that brings a Gemini subscription into other apps. ', keyLink), keyRow(provider, 'AIza…'));
  }
  // Once connected, another local model can still be downloaded and switched to.
  if (provider === 'custom' && conn.method) card.append(localSetup());
  if (message) card.append(h('div', { class: `msg-line ${message.ok ? 'ok' : 'err'}` }, message.text));
  return card;
}

/** The server chosen under Other models before connecting, and the address typed so far, kept across redraws. */
let customPreset: (typeof SERVER_PRESETS)[number]['id'] | null = null;
let customUrlDraft = '';

let localInfo: LocalModels | null = null;
let localAsked = false;
let localProgress: { name: string; status: string; percent: number | null; done: number; total: number } | null = null;
let localNote: { text: string; ok: boolean } | null = null;
let localName = '';

async function refreshLocal(): Promise<void> {
  localInfo = await api.localModels();
  if (view === 'settings') render();
}

const gb = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

/** Downloads a small model through Ollama and connects Hover to it, in one step. */
function localSetup(): HTMLElement {
  const box = h('div', { class: 'local-setup', id: 'local-setup' });
  box.append(h('p', {}, h('strong', {}, 'Run a model on this computer. '), 'Hover has Ollama download a small model, then connects to it and selects it. Nothing you ask it leaves this computer. Small models are slower and make more mistakes than Claude, Gemini or GPT, especially at acting in apps.'));
  if (!localAsked) {
    localAsked = true;
    void refreshLocal();
  }
  const info = localInfo;
  if (!info) {
    box.append(h('p', {}, 'Checking…'));
    return box;
  }
  if (!info.running) {
    const installing = localProgress !== null;
    const install = h('button', { class: 'btn primary', id: 'local-install' }, info.install === 'open' ? 'Download Ollama’s installer' : 'Install Ollama') as HTMLButtonElement;
    install.addEventListener('click', async () => {
      localNote = null;
      localProgress = { name: 'Ollama', status: 'Starting', percent: null, done: 0, total: 0 };
      render();
      const res = await api.installOllama();
      localProgress = null;
      localNote = res.ok ? (res.note ? { ok: true, text: res.note } : null) : res.error ? { ok: false, text: res.error } : null;
      await refreshLocal();
      render();
    });
    box.append(
      h(
        'p',
        {},
        'Ollama, the free program that runs the model, is not running on this computer. ',
        info.install === 'run'
          ? 'Hover can install it for you: it downloads Ollama’s own installer from ollama.com (a large download, about 2 GB), runs it only if Windows confirms it is signed by Ollama Inc., and you will see the installer’s progress window.'
          : info.install === 'open'
            ? 'Hover can download Ollama’s installer from ollama.com and open it; you then drag Ollama to Applications and open it once.'
            : 'Install it (or start it), then check again.',
      ),
    );
    if (installing) {
      const p = localProgress!;
      const bar = h('progress', { id: 'local-progress', max: '100' }) as HTMLProgressElement;
      if (p.percent !== null) bar.value = p.percent;
      box.append(
        h('div', { class: 'row' }, bar, h('button', { class: 'btn', id: 'local-cancel', onClick: () => api.cancelLocalModel() }, 'Cancel')),
        h('p', { class: 'hint', id: 'local-status' }, `${p.status}${p.total ? ` · ${gb(p.done)} of ${gb(p.total)} (${p.percent}%)` : ''}`),
      );
    } else {
      box.append(
        h(
          'div',
          { class: 'row' },
          info.install ? install : null,
          h('button', { class: 'btn', id: 'local-get', onClick: () => api.openExternal(info.downloadPage) }, info.install ? 'Do it myself' : 'Get Ollama'),
          h('button', { class: 'btn', id: 'local-recheck', onClick: () => void refreshLocal() }, 'Check again'),
        ),
      );
    }
    if (localNote) box.append(h('div', { class: `msg-line ${localNote.ok ? 'ok' : 'err'}`, id: 'local-note' }, localNote.text));
    return box;
  }
  const busy = localProgress !== null || info.downloading !== null;
  const have = new Set(info.installed.map((m) => m.name));
  const choice = h('select', { id: 'local-choice' }) as HTMLSelectElement;
  for (const sug of info.suggestions) {
    const note = have.has(sug.name) ? 'already downloaded' : `${sug.gb} GB download`;
    choice.append(h('option', { value: sug.name }, `${sug.name} · ${note}${sug.name === info.suggested ? ' · suggested for this computer' : ''}`));
  }
  for (const m of info.installed) if (!info.suggestions.some((sug) => sug.name === m.name)) choice.append(h('option', { value: m.name }, `${m.name} · already downloaded${m.bytes ? ` (${gb(m.bytes)})` : ''}`));
  choice.append(h('option', { value: '' }, 'Another model…'));
  const other = h('input', { type: 'text', id: 'local-name', placeholder: 'Name from ollama.com/library, for example qwen3-vl:4b', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  const known = [...choice.options].some((o) => o.value === localName);
  choice.value = localName && known ? localName : localName ? '' : info.suggested;
  other.value = known ? '' : localName;
  other.hidden = choice.value !== '';
  choice.addEventListener('change', () => {
    localName = choice.value;
    other.hidden = choice.value !== '';
    if (!other.hidden) other.focus();
  });
  other.addEventListener('input', () => (localName = other.value));
  const go = h('button', { class: 'btn primary', id: 'local-go' }, 'Download and use') as HTMLButtonElement;
  go.disabled = choice.disabled = other.disabled = busy;
  go.addEventListener('click', async () => {
    const name = (choice.value || other.value).trim();
    if (!name) return;
    localName = name;
    localNote = null;
    localProgress = { name, status: 'Starting', percent: null, done: 0, total: 0 };
    render();
    const res = await api.setUpLocalModel(name);
    localProgress = null;
    state.settings = res.settings;
    state.connections = res.connections;
    if (res.ok) {
      const can = res.abilities ?? [];
      const missing = [!can.includes('vision') && 'see the screen', !can.includes('tools') && 'act in apps or use Hover’s other tools'].filter(Boolean);
      localNote = { ok: true, text: `${name} is ready and selected.${can.length && missing.length ? ` Ollama says this model cannot ${missing.join(' or ')}; it can still chat.` : ''}` };
      modelCache.delete('custom');
      await loadModels('custom', true);
    } else if (res.error) localNote = { ok: false, text: res.error };
    await refreshLocal();
    render();
  });
  box.append(h('div', { class: 'row' }, choice), other, h('p', { class: 'hint' }, `This computer has ${info.ramGb} GB of memory. A model needs roughly its download size in free memory, and the download needs that much disk space.`));
  if (info.replaces) box.append(h('p', { class: 'hint', id: 'local-replaces' }, `This replaces the server Hover is connected to now (${info.replaces}) and forgets its key.`));
  if (localProgress) {
    const p = localProgress;
    const bar = h('progress', { id: 'local-progress', max: '100' }) as HTMLProgressElement;
    if (p.percent !== null) bar.value = p.percent;
    box.append(
      h('div', { class: 'row' }, bar, h('button', { class: 'btn', id: 'local-cancel', onClick: () => api.cancelLocalModel() }, 'Cancel')),
      h('p', { class: 'hint', id: 'local-status' }, `${p.status}${p.total ? ` · ${gb(p.done)} of ${gb(p.total)} (${p.percent}%)` : ''}`),
    );
  } else box.append(h('div', { class: 'row' }, go));
  if (localNote) box.append(h('div', { class: `msg-line ${localNote.ok ? 'ok' : 'err'}`, id: 'local-note' }, localNote.text));
  return box;
}

function permissionCards(): HTMLElement[] {
  const p = permissions;
  if (!p) return [h('div', { class: 'card' }, h('p', {}, 'Checking…'))];
  const cards: HTMLElement[] = [];
  const request = (kind: 'screen' | 'accessibility') => async () => {
    permissions = await api.requestPermission(kind);
    render();
  };
  const recheck = () => h('button', { class: 'btn', onClick: async () => ((permissions = await api.getPermissions()), render()) }, 'Check again');
  if (p.platform === 'darwin') {
    cards.push(
      h(
        'div',
        { class: 'card' },
        h('div', { class: 'card-head' }, h('strong', {}, 'Screen Recording'), h('span', { class: `badge ${p.screen === 'granted' ? '' : 'warn'}` }, p.screen === 'granted' ? 'Allowed' : 'Not allowed')),
        h('p', {}, 'Needed for Screen. macOS asks you to restart Hover after allowing it.'),
        p.screen === 'granted' ? null : h('div', { class: 'row' }, h('button', { class: 'btn', onClick: request('screen') }, 'Open System Settings'), recheck()),
      ),
      h(
        'div',
        { class: 'card' },
        h('div', { class: 'card-head' }, h('strong', {}, 'Accessibility'), h('span', { class: `badge ${p.accessibility ? '' : 'warn'}` }, p.accessibility ? 'Allowed' : 'Not allowed')),
        h('p', {}, 'Needed for Act, so Hover can click and type in other apps.'),
        p.accessibility ? null : h('div', { class: 'row' }, h('button', { class: 'btn', onClick: request('accessibility') }, 'Open System Settings'), recheck()),
      ),
    );
  } else {
    cards.push(
      h(
        'div',
        { class: 'card' },
        h('div', { class: 'card-head' }, h('strong', {}, 'Controlling apps'), h('span', { class: `badge ${p.inputControl ? '' : 'warn'}` }, p.inputControl ? 'Available' : 'Unavailable')),
        h('p', {}, p.inputControlNote ?? 'Hover can see the screen and control apps on this computer when you turn on Screen and Act.'),
        p.inputControl ? null : h('div', { class: 'row' }, recheck()),
      ),
    );
  }
  return cards;
}

function renderSettings(): HTMLElement {
  const s = state.settings;
  const hotkey = h('input', { type: 'text', value: s.hotkey, spellcheck: 'false', id: 'hotkey' });
  const hotkeyMsg = cardMessages.get('hotkey');
  const sheet = h(
    'section',
    { class: 'sheet', id: 'settings' },
    h('h3', {}, 'Models'),
    state.credentialsPersistent ? null : h('div', { class: 'card' }, h('p', {}, 'This computer has no system keychain available, so Hover keeps keys and sign-ins in memory only. You will need to connect again after quitting.')),
    providerCard('anthropic'),
    providerCard('openai'),
    providerCard('google'),
    providerCard('custom'),
    h('h3', {}, 'Permissions'),
    ...permissionCards(),
    h('h3', {}, 'Voice'),
    h(
      'div',
      { class: 'card' },
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', id: 'listening', onChange: () => setListening(box.checked).then(render) });
          box.checked = s.listening;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Always listen'), h('small', {}, 'Hover keeps the microphone open, even while hidden, and sends what you say as a message. Speech is turned into text on this computer; audio never leaves it.')),
      ),
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', id: 'wake-word', onChange: () => setSetting({ wakeWord: box.checked }) });
          box.checked = s.wakeWord;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Only when I say “Hover” first'), h('small', {}, 'Ignores everything else it hears. Useful when other people are talking nearby.')),
      ),
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', id: 'addressed-only', onChange: () => setSetting({ addressedOnly: box.checked }) });
          box.checked = s.addressedOnly;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Ignore what is not said to Hover'), h('small', {}, 'Your model decides whether what it heard was meant for Hover, and lets the rest pass without answering or acting. Talk that is not for Hover also does not interrupt its work; “stop”, or anything starting with “Hover”, still does. What was heard is still sent to your model to be judged.')),
      ),
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', id: 'plan-ahead', onChange: () => (voice.setStreaming(box.checked), void setSetting({ planAhead: box.checked })) });
          box.checked = s.planAhead;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Plan while I speak'), h('small', {}, 'Shows your words as you say them (English) and, when you pause, lets the model start on the request before Hover is sure you have finished. If you carry on talking, that start is thrown away, which uses a little extra of your model quota.')),
      ),
      h(
        'div',
        { class: 'row' },
        h('span', {}, 'I speak'),
        (() => {
          const select = h('select', { id: 'voice-language', onChange: () => (voice.setLanguage(select.value), void setSetting({ voiceLanguage: select.value })) });
          for (const [code, name] of LANGUAGES) select.append(h('option', { value: code }, name));
          select.value = s.voiceLanguage;
          return select;
        })(),
      ),
      voiceError ? h('div', { class: 'msg-line err' }, voiceError) : null,
    ),
    h('h3', {}, 'General'),
    h(
      'div',
      { class: 'card' },
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', id: 'dry-run', onChange: () => setSetting({ dryRun: box.checked }) });
          box.checked = s.dryRun;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Dry run'), h('small', {}, 'Hover lists the steps it would take and does none of them. Nothing is clicked or typed while this is on.')),
      ),
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', id: 'speak', onChange: () => setSetting({ speak: box.checked }) });
          box.checked = s.speak;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Read replies aloud'), h('small', {}, 'Uses the voices built into your system, on this computer. While Hover is speaking it does not listen, so it cannot hear itself.')),
      ),
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', id: 'own-pointer', onChange: () => setSetting({ ownPointer: box.checked }) });
          box.checked = s.ownPointer;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Give Hover its own pointer'), h('small', {}, 'Hover shows a pointer of its own where it clicks, scrolls and drags. On Windows your pointer is put back where it was after each action; on macOS it still moves. Turn this off if an app reacts badly to the pointer leaving right after a click.')),
      ),
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', id: 'show-clicks', onChange: () => setSetting({ showClicks: box.checked }) });
          box.checked = s.showClicks;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Show where Hover clicks'), h('small', {}, 'A ring appears for a moment where Hover has just clicked (Windows and macOS).')),
      ),
    ),
    savedCard(),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('strong', {}, 'Action speed')),
      h(
        'div',
        { class: 'row' },
        (() => {
          const select = h('select', { id: 'action-speed', onChange: () => void setSetting({ actionSpeed: select.value as AppState['settings']['actionSpeed'] }) }) as HTMLSelectElement;
          select.append(h('option', { value: 'deliberate' }, 'Deliberate'), h('option', { value: 'balanced' }, 'Balanced'), h('option', { value: 'fast' }, 'Fast'));
          select.value = s.actionSpeed;
          return select;
        })(),
      ),
      h('p', {}, 'Deliberate pauses before each click or key press, so you can follow along and stop it. Fast waits less for the screen after each action, which can miss a slow app. While Hover is acting, pressing Esc twice within a second stops it from any app.'),
    ),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('strong', {}, 'Custom instructions')),
      (() => {
        const box = h('textarea', { id: 'instructions', rows: '3', maxlength: String(MAX_INSTRUCTIONS), placeholder: 'For example: Use Outlook for email. Save downloads in Documents. Answer in Hindi.' }) as HTMLTextAreaElement;
        box.value = s.instructions;
        // Saved as it is typed, without redrawing the page under the caret.
        box.addEventListener('input', () => void api.updateSettings({ instructions: box.value }).then((saved) => (state.settings = saved)));
        return box;
      })(),
      h('p', {}, 'Preferences Hover follows in every chat. They are sent to your model with each request. They cannot turn on Screen or Act, or skip an approval.'),
    ),
    h(
      'div',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('strong', {}, 'Show / hide shortcut'), state.hotkeyRegistered ? null : h('span', { class: 'badge warn' }, 'In use by another app')),
      h(
        'div',
        { class: 'row' },
        hotkey,
        h(
          'button',
          {
            class: 'btn',
            onClick: async () => {
              const wanted = hotkey.value.trim();
              state.settings = await api.updateSettings({ hotkey: wanted });
              state.hotkeyRegistered = (await api.getState()).hotkeyRegistered;
              cardMessages.set('hotkey', state.settings.hotkey === wanted ? { text: 'Shortcut saved.', ok: true } : { text: 'That shortcut is not valid or is taken by another app.', ok: false });
              render();
            },
          },
          'Save',
        ),
      ),
      h('p', {}, 'For example Alt+Space, CommandOrControl+Shift+Space or Control+`.'),
      hotkeyMsg ? h('div', { class: `msg-line ${hotkeyMsg.ok ? 'ok' : 'err'}` }, hotkeyMsg.text) : null,
    ),
    s.model
      ? h(
          'div',
          { class: 'card' },
          h('h3', {}, 'Quick model'),
          h(
            'div',
            { class: 'row' },
            (() => {
              const main = s.model;
              const current = s.quickModel?.provider === main.provider ? s.quickModel.id : '';
              const select = h('select', { id: 'quick-model', onChange: () => void setSetting({ quickModel: select.value ? { provider: main.provider, id: select.value } : null }) });
              select.append(h('option', { value: '' }, 'None: one model for everything'));
              const models = (modelCache.get(main.provider)?.models ?? []).filter((m) => m.id !== main.id);
              if (current && !models.some((m) => m.id === current)) select.append(h('option', { value: current }, current));
              for (const m of models) select.append(h('option', { value: m.id }, m.label));
              select.value = current;
              return select;
            })(),
          ),
          h('p', {}, `Optional. A smaller, faster ${PROVIDERS[s.model.provider].modelsName} model takes each request first: it answers simple questions and does one or two obvious steps itself, and passes anything longer or harder to ${modelLabel()}. If one of its actions fails, ${modelLabel()} takes over for the rest of that request.`),
        )
      : null,
    h(
      'div',
      { class: 'card' },
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', id: 'fast', onChange: () => setSetting({ fast: box.checked }) });
          box.checked = s.fast;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Fast replies'), h('small', {}, 'Asks the model to think briefly before each step, and runs simple commands such as “scroll down”, “undo” or “go back” straight away without a model. Turn off for harder tasks where more thinking helps.')),
      ),
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', onChange: () => setSetting({ launchAtLogin: box.checked }) });
          box.checked = s.launchAtLogin;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Open Hover when I log in')),
      ),
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', id: 'check-updates', onChange: () => setSetting({ checkForUpdates: box.checked }) });
          box.checked = s.checkForUpdates;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Tell me about new versions'), h('small', {}, 'Once a day Hover asks GitHub for the latest release number. It never downloads or installs anything itself.')),
      ),
    ),
    h('h3', {}, 'Troubleshooting'),
    h(
      'div',
      { class: 'card' },
      h(
        'label',
        { class: 'check' },
        (() => {
          const box = h('input', { type: 'checkbox', id: 'diagnostics', onChange: () => setSetting({ diagnostics: box.checked }) });
          box.checked = s.diagnostics;
          return box;
        })(),
        h('span', {}, h('strong', {}, 'Keep a diagnostics log'), h('small', {}, 'For bug reports. Records versions, which actions ran, whether they worked, what kind of error stopped one (with quoted names left out) and how long each step took. Never your messages, replies, typed text or screenshots. The file stays on this computer; Hover does not send it anywhere.')),
      ),
      h('div', { class: 'row' }, h('button', { class: 'btn', id: 'save-log', title: 'Saves a copy in your Downloads folder, to attach to a bug report', onClick: () => void api.saveLog() }, 'Save log to Downloads'), h('button', { class: 'btn', id: 'show-log', onClick: () => api.showLog() }, 'Show log file'), h('button', { class: 'btn', id: 'show-guide', onClick: () => ((view = 'chat'), void setSetting({ showGuide: true })) }, 'Show getting-started steps')),
      state.platform === 'win32'
        ? h(
            'div',
            { class: 'row' },
            h('button', { class: 'btn', id: 'run-self-test', title: 'Hover does five everyday jobs in a folder of its own (Notepad, File Explorer, Calculator, Settings), checks each, and saves a report in Downloads to send back. Each action still asks first.', onClick: () => ((view = 'chat'), render(), selfTestRunning ? void api.stopSelfTest() : startSelfTest()) }, selfTestRunning ? 'Stop self-test' : 'Run self-test'),
            h('small', {}, 'Five everyday jobs, each checked. The report in Downloads holds timings and what worked, never messages or screenshots.'),
          )
        : null,
      state.platform === 'win32'
        ? h(
            'label',
            { class: 'check' },
            (() => {
              const box = h('input', { type: 'checkbox', id: 'test-mode', onChange: () => setSetting({ testMode: box.checked }) });
              box.checked = s.testMode;
              return box;
            })(),
            h(
              'span',
              {},
              h('strong', {}, 'Test mode'),
              h(
                'small',
                {},
                'When this PC has had no mouse or keyboard input for 10 minutes, Hover runs the self-test by itself (at most 4 times a day, 2 hours apart) and acts without asking during it. Moving the mouse stops it. Each run uses your model, as a request would. Needs Screen and Act on. Reports are saved in: ',
                h('code', { id: 'test-report-folder' }, s.testReportFolder || 'Documents\\Hover test reports'),
                ' ',
                h('button', { class: 'link', id: 'choose-report-folder', onClick: () => void api.chooseReportFolder().then((f) => f && ((s.testReportFolder = f), render())) }, 'Choose folder'),
              ),
            ),
          )
        : null,
    ),
    h('div', { class: 'sheet-foot' }, h('span', {}, `Hover ${state.version}`, state.update ? h('a', { href: state.update.url, id: 'update-link' }, ` · ${state.update.version} is available`) : null), h('button', { class: 'btn danger', onClick: () => api.quit() }, 'Quit Hover')),
  );
  return sheet;
}

// ---------- events ----------

let pendingRender = new Set<string>();
function scheduleAssistantRender(id: string): void {
  if (pendingRender.size === 0) {
    requestAnimationFrame(() => {
      for (const itemId of pendingRender) {
        const item = state.transcript.find((i) => i.id === itemId);
        const el = chatEl?.querySelector<HTMLElement>(`[data-id="${itemId}"]`);
        if (item?.kind === 'assistant' && el) renderMarkdown(el, item.text);
      }
      pendingRender = new Set();
      scrollToEnd();
    });
  }
  pendingRender.add(id);
}

function onChatEvent(e: ChatEvent): void {
  switch (e.type) {
    case 'reset':
      state.marks = 0;
      barHiddenUpTo = 0;
      state.transcript = [];
      state.busy = false;
      render();
      inputEl?.focus();
      return;
    case 'download':
      if (localProgress) {
        localProgress = e;
        // Only the two changing parts are touched, so the list and the Cancel button stay usable.
        const bar = document.getElementById('local-progress') as HTMLProgressElement | null;
        const line = document.getElementById('local-status');
        if (bar && e.percent !== null) bar.value = e.percent;
        if (line) line.textContent = `${e.status}${e.total ? ` · ${gb(e.done)} of ${gb(e.total)} (${e.percent}%)` : ''}`;
      }
      return;
    case 'remove':
      state.transcript = state.transcript.filter((i) => !e.ids.includes(i.id));
      if (view === 'chat') render();
      // A brief sign that Hover heard it and let it pass.
      showHeard('(heard, not for Hover)');
      setTimeout(() => heardSoFar === '(heard, not for Hover)' && showHeard(''), 2500);
      return;
    case 'marks':
      state.marks = e.count;
      if (view === 'chat') render();
      return;
    case 'busy':
      state.busy = e.busy;
      if (view === 'chat') render();
      if (e.busy) hush();
      else speakReply();
      if (!e.busy) flushSpoken();
      return;
    case 'item': {
      const wasEmpty = state.transcript.length === 0;
      state.transcript.push(e.item);
      if (view !== 'chat') return;
      if (wasEmpty || !chatEl || (mode() === 'bar' && e.item.kind === 'user')) return render();
      chatEl.querySelector('#thinking')?.remove();
      chatEl.append(renderItem(e.item));
      if (state.busy) chatEl.append(thinkingRow());
      scrollToEnd(true);
      return;
    }
    case 'text-delta': {
      const item = state.transcript.find((i) => i.id === e.id);
      if (item?.kind === 'assistant') {
        item.text += e.delta;
        if (view === 'chat') scheduleAssistantRender(e.id);
      }
      return;
    }
    case 'tool-update': {
      const item = state.transcript.find((i) => i.id === e.id);
      if (item?.kind === 'tool') {
        item.status = e.status;
        if (e.detail !== undefined) item.detail = e.detail;
        if (view === 'chat') replaceItem(item);
      }
      return;
    }
    case 'approval-request':
      if (view !== 'chat') {
        view = 'chat';
        render();
      }
      scrollToEnd(true);
      return;
  }
}

document.addEventListener('keydown', (e) => {
  // Ctrl+D (Cmd+D on a Mac) switches between talking and typing.
  if (e.key.toLowerCase() === 'd' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && view === 'chat') {
    e.preventDefault();
    document.getElementById('toggle-listen')?.click();
    return;
  }
  if (e.key !== 'Escape') return;
  if (menuOpen) {
    menuOpen = false;
    render();
    inputEl?.focus();
  } else if (view === 'settings') {
    view = 'chat';
    render();
    inputEl?.focus();
  } else {
    void api.hide();
  }
});
document.addEventListener('mousedown', (e) => {
  if (!menuOpen) return;
  const target = e.target as HTMLElement;
  if (!target.closest('#model-menu') && !target.closest('#model-btn')) {
    menuOpen = false;
    render();
  }
});
// Links in replies open in the user's browser, never inside Hover.
document.addEventListener('click', (e) => {
  const link = (e.target as HTMLElement).closest('a');
  if (link) {
    e.preventDefault();
    void api.openExternal(link.href);
  }
});

async function init(): Promise<void> {
  state = await api.getState();
  api.onChatEvent(onChatEvent);
  api.onShown(() => {
    if (view === 'chat') inputEl?.focus();
  });
  api.onLive((e) => void onLiveEvent(e));
  api.onUpdate((found) => {
    state.update = found;
    render();
  });
  api.onSettings((settings) => {
    state.settings = settings;
    void syncVoice().then(render);
  });
  render();
  inputEl?.focus();
  void syncVoice();
  // Warm the model list so the header shows a friendly name.
  if (state.settings.model) void loadModels(state.settings.model.provider);
}
void init();
