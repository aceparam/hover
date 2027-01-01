// Types shared between the main process, the preload bridge and the renderer.

export type ProviderId = 'anthropic' | 'openai' | 'google' | 'custom';

export const PROVIDERS: Record<ProviderId, { name: string; modelsName: string; keyUrl: string }> = {
  anthropic: { name: 'Anthropic', modelsName: 'Claude', keyUrl: 'https://platform.claude.com/settings/keys' },
  openai: { name: 'OpenAI', modelsName: 'GPT', keyUrl: 'https://platform.openai.com/api-keys' },
  google: { name: 'Google', modelsName: 'Gemini', keyUrl: 'https://aistudio.google.com/apikey' },
  custom: { name: 'your own server', modelsName: 'Other models', keyUrl: 'https://ollama.com/download' },
};

/**
 * Known OpenAI-compatible servers, offered as one-tap choices under Other models. Any other
 * address can still be typed. Ollama's own setup (downloading a model) is separate.
 */
export const SERVER_PRESETS: { id: 'openrouter' | 'lmstudio' | 'ollama'; name: string; url: string; keyUrl?: string; keyHint: string; about: string }[] = [
  {
    id: 'openrouter',
    name: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/keys',
    keyHint: 'OpenRouter key, sk-or-…',
    about: 'One key for hundreds of models from many companies, billed by OpenRouter. Hover lists only the ones that can see the screen and act. What you send goes to OpenRouter and the company behind the model you pick.',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    url: 'http://localhost:1234/v1',
    keyHint: 'Key (leave empty unless you set one in LM Studio)',
    about: 'Start the server in LM Studio (Developer tab) with a model loaded, then connect. Nothing leaves this computer. Pick a model that takes pictures (marked as vision) to let Hover see the screen.',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    url: 'http://localhost:11434/v1',
    keyHint: 'Key (leave empty for a local server)',
    about: 'Ollama running on this computer. Nothing leaves it.',
  },
];

export interface ModelInfo {
  provider: ProviderId;
  id: string;
  label: string;
}

/** How a provider is currently connected. Secrets never leave the main process. */
export interface ConnectionStatus {
  provider: ProviderId;
  /** 'oauth' = official sign-in (OpenAI only), 'apiKey' = the user's own API key. */
  method: 'oauth' | 'apiKey' | null;
  /** Account email for OAuth, or a masked key hint like "sk-…abcd". */
  label?: string;
}

export interface Settings {
  model: { provider: ProviderId; id: string } | null;
  /**
   * A smaller, faster model from the same provider that takes each request first and
   * passes it to `model` when the work is more than it should handle. Null = one model for everything.
   */
  quickModel: { provider: ProviderId; id: string } | null;
  /** Attach a screenshot to each message and let the model look again. Off by default. */
  screenAccess: boolean;
  /** Offer the model tools that control mouse, keyboard and apps. Off by default. */
  actionsEnabled: boolean;
  hotkey: string;
  launchAtLogin: boolean;
  /** Voice mode: keep the microphone open and send what the user says. Off by default. */
  listening: boolean;
  /** Only act on speech that starts with "Hover". */
  wakeWord: boolean;
  /** Language spoken, as a Whisper language code such as "en" or "hi". */
  voiceLanguage: string;
  /** Favour speed: keep the model's private reasoning short, and answer simple shortcut commands without a model. */
  fast: boolean;
  /** Voice: show words while they are spoken and start the model on a draft at the first pause. */
  planAhead: boolean;
  /** Ask GitHub once a day whether a newer release exists. */
  checkForUpdates: boolean;
  /** Keep a local log of what Hover did and what failed, for bug reports. Off by default. */
  diagnostics: boolean;
  /** Windows: run the self-test by itself when the PC has been idle for a while, acting without asking during it. */
  testMode: boolean;
  /** Where test mode saves its reports. Empty: "Hover test reports" in Documents. */
  testReportFolder: string;
  /** Address of an OpenAI-compatible server (Ollama, LM Studio, OpenRouter…), e.g. http://localhost:11434/v1. Empty: none. */
  customUrl: string;
  /** List the steps Hover would take without doing any of them. Off by default. */
  dryRun: boolean;
  /** Read replies aloud with the system's own voice. Off by default. */
  speak: boolean;
  /** Hover shows a pointer of its own where it acts, and (Windows) puts your pointer back where it was after each action. */
  ownPointer: boolean;
  /** Voice: let the model ignore speech that is not addressed to Hover, and do not let such speech interrupt its work. */
  addressedOnly: boolean;
  /** Show a ring on screen where Hover has just clicked. */
  showClicks: boolean;
  /** Requests the user saved to run again. */
  saved: { name: string; text: string }[];
  /** How quickly Hover acts: deliberate pauses before each action, fast waits less for the screen afterwards. */
  actionSpeed: 'deliberate' | 'balanced' | 'fast';
  /** Standing preferences the user wrote for the model ("Use Outlook for email"). Sent with every request. */
  instructions: string;
  /** Show Hover as a small bar at the top of the screen instead of the full panel. */
  compact: boolean;
  /** Show the getting-started steps on the empty chat. */
  showGuide: boolean;
}

/** Longest custom instructions kept. */
export const MAX_INSTRUCTIONS = 2000;
/** Most saved requests kept. */
export const MAX_SAVED = 30;

export const DEFAULT_SETTINGS: Settings = {
  model: null,
  quickModel: null,
  screenAccess: false,
  actionsEnabled: false,
  hotkey: 'Alt+Space',
  launchAtLogin: false,
  listening: false,
  wakeWord: false,
  voiceLanguage: 'en',
  fast: true,
  planAhead: true,
  checkForUpdates: true,
  diagnostics: false,
  testMode: false,
  testReportFolder: '',
  instructions: '',
  actionSpeed: 'balanced',
  dryRun: false,
  speak: false,
  showClicks: false,
  ownPointer: true,
  addressedOnly: true,
  saved: [],
  customUrl: '',
  showGuide: true,
  compact: true,
};

export type TranscriptItem =
  | { kind: 'user'; id: string; text: string; screenshot?: boolean }
  | { kind: 'assistant'; id: string; text: string }
  | { kind: 'tool'; id: string; name: string; summary: string; status: 'pending' | 'running' | 'done' | 'denied' | 'error'; detail?: string }
  | { kind: 'error'; id: string; text: string };

export type ApprovalDecision = 'once' | 'chat' | 'deny';

/** Events streamed from main to the renderer while a turn runs. */
export interface LocalModels {
  running: boolean;
  installed: { name: string; bytes: number }[];
  suggestions: { name: string; gb: number }[];
  /** The suggestion that suits this computer's memory. */
  suggested: string;
  ramGb: number;
  /** The name being downloaded right now, if any. */
  downloading: string | null;
  /** Another server Hover is connected to, which setting up a local model would replace. */
  replaces: string | null;
  downloadPage: string;
  /** What Hover can do about Ollama not being installed: run its installer, open it for the user to finish, or nothing. */
  install: 'run' | 'open' | null;
}

export type ChatEvent =
  | { type: 'item'; item: TranscriptItem }
  | { type: 'text-delta'; id: string; delta: string }
  | { type: 'tool-update'; id: string; status: Extract<TranscriptItem, { kind: 'tool' }>['status']; detail?: string }
  | { type: 'approval-request'; id: string; summary: string }
  | { type: 'busy'; busy: boolean }
  /** Progress of a local model being downloaded; percent is null until the size is known. */
  | { type: 'download'; name: string; status: string; percent: number | null; done: number; total: number }
  /** Takes items back out of the conversation: what was heard was not meant for Hover. */
  | { type: 'remove'; ids: string[] }
  /** How many marks Hover has drawn over the screen. */
  | { type: 'marks'; count: number }
  | { type: 'reset' };

/** Live mode: microphone and screen streamed to Gemini's Live API. */
export type LiveState = 'off' | 'connecting' | 'on' | 'error';
export type LiveEvent =
  | { type: 'state'; state: LiveState; message?: string };

export interface PermissionStatus {
  platform: NodeJS.Platform;
  /** macOS Screen Recording permission; 'granted' elsewhere. */
  screen: string;
  /** macOS Accessibility permission; true elsewhere. */
  accessibility: boolean;
  /** Linux only: false when input control is unavailable (Wayland or xdotool missing). */
  inputControl: boolean;
  inputControlNote?: string;
}

export interface AppState {
  settings: Settings;
  connections: ConnectionStatus[];
  transcript: TranscriptItem[];
  busy: boolean;
  /** How many marks Hover has drawn over the screen. */
  marks: number;
  live: LiveState;
  version: string;
  /** False when another app already owns the configured hotkey. */
  hotkeyRegistered: boolean;
  /** False when the OS has no keychain: credentials then last only until Hover quits. */
  credentialsPersistent: boolean;
  /** A newer release, when one has been found. */
  update: UpdateNotice | null;
  /** The system Hover runs on, for features that exist on some systems only. */
  platform: NodeJS.Platform;
}

export interface UpdateNotice {
  version: string;
  url: string;
}

/** The API exposed to the renderer as `window.hover`. */
export interface HoverApi {
  getState(): Promise<AppState>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  listModels(provider: ProviderId): Promise<{ models: ModelInfo[]; error?: string }>;
  setApiKey(provider: ProviderId, key: string): Promise<{ ok: boolean; error?: string; connections: ConnectionStatus[] }>;
  /** Connects an OpenAI-compatible server by its address; the key may be empty for a local one. */
  setCustomServer(url: string, key: string): Promise<{ ok: boolean; error?: string; connections: ConnectionStatus[] }>;
  /** What is needed to set up a model on this computer: whether Ollama is running, what it already has, and what to suggest. */
  localModels(): Promise<LocalModels>;
  /** Has Ollama download the model, then connects Hover to it and selects it. Progress arrives as 'download' events. */
  setUpLocalModel(name: string): Promise<{ ok: boolean; error?: string; abilities?: string[]; settings: Settings; connections: ConnectionStatus[] }>;
  cancelLocalModel(): Promise<void>;
  /** Downloads Ollama's own installer and runs it (Windows) or opens it (macOS). Progress arrives as 'download' events. */
  installOllama(): Promise<{ ok: boolean; error?: string; note?: string }>;
  signInOpenAI(): Promise<{ ok: boolean; error?: string; connections: ConnectionStatus[] }>;
  cancelSignIn(): Promise<void>;
  disconnect(provider: ProviderId): Promise<{ connections: ConnectionStatus[]; note?: string }>;
  /** spoken: the words came from the microphone, so they may not be meant for Hover. */
  send(text: string, spoken?: boolean): Promise<void>;
  /** Gives the model a head start on a request the user has probably just finished saying. */
  prepare(text: string): Promise<void>;
  stop(): Promise<void>;
  /** Removes the marks Hover drew over the screen. */
  clearMarks(): Promise<void>;
  newChat(): Promise<void>;
  resolveApproval(id: string, decision: ApprovalDecision): Promise<void>;
  getPermissions(): Promise<PermissionStatus>;
  requestPermission(kind: 'screen' | 'accessibility'): Promise<PermissionStatus>;
  /** Asks the OS for microphone access (macOS prompts once). Resolves false when refused. */
  requestMicrophone(): Promise<boolean>;
  openExternal(url: string): Promise<void>;
  /** Shows the diagnostics log in the file manager. */
  showLog(): Promise<void>;
  /** Saves a copy of the diagnostics log in Downloads and shows it. False when there is nothing to save. */
  saveLog(): Promise<boolean>;
  /** Runs the self-test (Windows): a fixed set of jobs, each checked, with a report saved in Downloads. */
  runSelfTest(): Promise<{ ok: boolean; message: string; file?: string }>;
  /** Stops a running self-test after the current step. */
  stopSelfTest(): Promise<void>;
  /** Lets the user pick the folder test mode saves its reports in. Resolves with the folder, or null when cancelled. */
  chooseReportFolder(): Promise<string | null>;
  /** Allows one screen recording, of the display Hover is on, and keeps Hover's window in the picture while it runs. */
  startRecording(): Promise<{ ok: boolean; message?: string }>;
  /** Saves a finished recording (WebM) in Downloads, and ends it. */
  saveRecording(video: ArrayBuffer): Promise<{ ok: boolean; message: string; file?: string }>;
  /** Ends a recording without saving it. */
  cancelRecording(): Promise<void>;
  /** The built-in demo (Windows): a short note in Notepad. Resolves when Hover has finished. */
  runDemo(): Promise<{ ok: boolean; message?: string }>;
  hide(): Promise<void>;
  /** Tells the main process which shape the window should take: the small top bar (with its content height) or the full panel. */
  layout(mode: 'bar' | 'panel', height: number): Promise<void>;
  quit(): Promise<void>;
  onChatEvent(cb: (e: ChatEvent) => void): () => void;
  onShown(cb: () => void): () => void;
  onSettings(cb: (settings: Settings) => void): () => void;
  /** Turns live mode on or off. Resolves with an error message when it could not start. */
  setLive(on: boolean): Promise<{ ok: boolean; error?: string }>;
  /** Microphone audio for live mode: 16 kHz, 16-bit mono PCM. */
  liveAudio(pcm: ArrayBuffer): void;
  onLive(cb: (e: LiveEvent) => void): () => void;
  onUpdate(cb: (update: UpdateNotice | null) => void): () => void;
}
