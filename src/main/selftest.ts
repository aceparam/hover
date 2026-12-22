// The self-test: a fixed set of everyday jobs that Hover is asked to do, one after
// another, in a folder of its own. Each job is checked afterwards (the file is there,
// the answer is right), and how it went is written into one report the user can send
// back. The report holds no messages, replies, typed text or screenshots: only which
// tools ran, how they ended, how long each part took, and whether each job worked.
import fs from 'node:fs';
import path from 'node:path';

export type Verdict = { result: 'passed' | 'failed' | 'not-checked'; reason?: string };

export interface SelfTestJob {
  id: string;
  /** Shown in the report. */
  title: string;
  /** What Hover is asked to do. Written here, never taken from anything on screen. */
  prompt: string;
  /** Looks at the outcome. `reply` is Hover's last answer, used only to check it and never stored. */
  check(reply: string): Verdict;
}

/** The jobs, on Windows. Everything they make is inside `dir`. */
export function windowsJobs(dir: string, code: string): SelfTestJob[] {
  const note = path.join(dir, 'note.txt');
  const renameDir = path.join(dir, 'rename');
  const reports = path.join(dir, 'Reports');
  return [
    {
      id: 'notepad-save',
      title: 'Type in Notepad and save the file',
      prompt: `Open Notepad, type ${code} and save the file as ${note} (replace it if it exists). Then close Notepad.`,
      check: () => {
        if (!fs.existsSync(note)) return { result: 'failed', reason: 'the file was not saved' };
        return fs.readFileSync(note, 'utf8').includes(code) ? { result: 'passed' } : { result: 'failed', reason: 'the file was saved without the text' };
      },
    },
    {
      id: 'explorer-rename',
      title: 'Rename a file in File Explorer',
      prompt: `In File Explorer, open the folder ${renameDir} and rename a.txt to alpha.txt. Leave the other files as they are.`,
      check: () => {
        const renamed = fs.existsSync(path.join(renameDir, 'alpha.txt'));
        const gone = !fs.existsSync(path.join(renameDir, 'a.txt'));
        const others = fs.existsSync(path.join(renameDir, 'b.txt')) && fs.existsSync(path.join(renameDir, 'c.txt'));
        if (renamed && gone && others) return { result: 'passed' };
        return { result: 'failed', reason: !renamed ? 'alpha.txt is not there' : !gone ? 'a.txt is still there' : 'another file was changed' };
      },
    },
    {
      id: 'explorer-folder',
      title: 'Make a new folder in File Explorer',
      prompt: `In File Explorer, in the folder ${dir}, make a new folder named Reports. Then close File Explorer.`,
      check: () => (fs.existsSync(reports) && fs.statSync(reports).isDirectory() ? { result: 'passed' } : { result: 'failed', reason: 'the folder is not there' }),
    },
    {
      id: 'calculator',
      title: 'Work out a sum in Calculator',
      prompt: 'Open Calculator, work out 123 × 45 in it, tell me the result, then close Calculator.',
      check: (reply) => (/5[,.\s]?535/.test(reply) ? { result: 'passed' } : { result: 'failed', reason: 'the answer was not 5535' }),
    },
    {
      id: 'settings-read',
      title: 'Find the display scale in Windows Settings',
      prompt: 'Open Windows Settings, go to System > Display, and tell me the Scale value shown there. Change nothing. Then close Settings.',
      check: (reply) => (/\b\d{3}\s?%/.test(reply) ? { result: 'passed' } : { result: 'failed', reason: 'no scale was given' }),
    },
  ];
}

/** Makes the job folder with the files the jobs start from. */
export function prepareFolder(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'rename'), { recursive: true });
  for (const name of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(dir, 'rename', name), `Hover self-test file ${name}\n`);
}

/** What kind of failure a tool's error message describes. Only the kind goes into reports, never the message. */
export function errorKind(detail: string | undefined): string {
  const d = detail ?? '';
  if (/changed after the screenshot/i.test(d)) return 'screen-changed';
  if (/no item \d+ in the list|no longer where it was/i.test(d)) return 'item-gone';
  if (/Not clicked: that position is on|is not near/i.test(d)) return 'target-mismatch';
  if (/left the screen unchanged twice/i.test(d)) return 'dead-click';
  if (/pointer was moved|taken over/i.test(d)) return 'user-took-over';
  if (/did not answer|helper stopped|could not start/i.test(d)) return 'input-helper';
  if (/another app came to the front/i.test(d)) return 'focus-lost';
  if (/No app named|cannot find the file/i.test(d)) return 'app-not-found';
  if (/declined|denied/i.test(d)) return 'declined';
  if (/at most \d+ actions/i.test(d)) return 'batch-limit';
  return 'other';
}

export interface StepRecord {
  /** Milliseconds since the job began. */
  at: number;
  tool: string;
  status: string;
  error?: string;
}

export interface JobRecord {
  id: string;
  title: string;
  result: Verdict['result'];
  reason?: string;
  seconds: number;
  /** Model replies, and the time they took in all. */
  modelCalls: number;
  modelMs: number;
  /** Screenshots, the controls read from the window, actions, and waits for the screen to settle. */
  looks: number;
  lookMs: number;
  elementsMs: number;
  actions: number;
  actionMs: number;
  settleMs: number;
  /** Time spent waiting for the user's approval, kept apart from Hover's own time. */
  approvalMs: number;
  /** Failed tool calls by kind (missed clicks, screen changes, …). */
  errors: Record<string, number>;
  /** Passed to the main model by the quick model. */
  handOvers: number;
  timedOut: boolean;
  stopped: boolean;
  steps: StepRecord[];
}

/** Collects what happens during each job. */
export class SelfTestRecorder {
  readonly jobs: JobRecord[] = [];
  private current: JobRecord | null = null;
  private began = 0;
  private toolNames = new Map<string, string>();

  constructor(private readonly now: () => number = Date.now) {}

  begin(job: SelfTestJob): void {
    this.began = this.now();
    this.current = {
      id: job.id,
      title: job.title,
      result: 'not-checked',
      seconds: 0,
      modelCalls: 0,
      modelMs: 0,
      looks: 0,
      lookMs: 0,
      elementsMs: 0,
      actions: 0,
      actionMs: 0,
      settleMs: 0,
      approvalMs: 0,
      errors: {},
      handOvers: 0,
      timedOut: false,
      stopped: false,
      steps: [],
    };
    this.toolNames.clear();
  }

  timing(what: string, ms: number): void {
    const j = this.current;
    if (!j) return;
    if (what === 'model') (j.modelCalls++, (j.modelMs += ms));
    else if (what === 'look') (j.looks++, (j.lookMs += ms));
    else if (what === 'elements') j.elementsMs += ms;
    else if (what === 'action') (j.actions++, (j.actionMs += ms));
    else if (what === 'settle') j.settleMs += ms;
    else if (what === 'approval') j.approvalMs += ms;
  }

  toolStarted(id: string, name: string, status: string): void {
    const j = this.current;
    if (!j) return;
    this.toolNames.set(id, name);
    if (name === 'hand_over') j.handOvers++;
    j.steps.push({ at: this.now() - this.began, tool: name, status });
  }

  toolUpdated(id: string, status: string, detail?: string): void {
    const j = this.current;
    if (!j) return;
    const tool = this.toolNames.get(id) ?? 'unknown';
    const step: StepRecord = { at: this.now() - this.began, tool, status };
    if (status === 'error') {
      step.error = errorKind(detail);
      j.errors[step.error] = (j.errors[step.error] ?? 0) + 1;
    }
    j.steps.push(step);
  }

  end(verdict: Verdict, how: { timedOut?: boolean; stopped?: boolean } = {}): JobRecord | null {
    const j = this.current;
    if (!j) return null;
    j.seconds = Math.round((this.now() - this.began) / 100) / 10;
    j.result = how.stopped ? 'not-checked' : verdict.result;
    j.reason = how.stopped ? 'stopped by the user' : how.timedOut ? `took too long${verdict.reason ? `, and ${verdict.reason}` : ''}` : verdict.reason;
    j.timedOut = Boolean(how.timedOut);
    j.stopped = Boolean(how.stopped);
    this.jobs.push(j);
    this.current = null;
    return j;
  }
}

export interface ReportHeader {
  version: string;
  os: string;
  electron: string;
  displays: string;
  model: string;
  quickModel: string;
  fastReplies: boolean;
  startedAt: string;
  captureSpeeds: Record<string, number | undefined>;
}

/** The report as text: a summary a person can read, then every detail as JSON for debugging. */
export function formatReport(header: ReportHeader, jobs: JobRecord[]): string {
  const passed = jobs.filter((j) => j.result === 'passed').length;
  const lines = [
    'Hover self-test report',
    `Result: ${passed} of ${jobs.length} jobs passed`,
    `Hover ${header.version} · ${header.os} · Electron ${header.electron}`,
    `Displays: ${header.displays}`,
    `Model: ${header.model}${header.quickModel ? ` (quick model: ${header.quickModel})` : ''} · fast replies ${header.fastReplies ? 'on' : 'off'}`,
    `Started: ${header.startedAt}`,
    '',
  ];
  for (const j of jobs) {
    const errors = Object.entries(j.errors).map(([k, n]) => `${k} ×${n}`).join(', ');
    lines.push(`${j.result === 'passed' ? 'PASS' : j.result === 'failed' ? 'FAIL' : 'SKIP'}  ${j.title}${j.reason ? ` (${j.reason})` : ''}`);
    lines.push(
      `      ${j.seconds} s · ${j.modelCalls} model replies (${(j.modelMs / 1000).toFixed(1)} s) · ${j.actions} actions (${(j.actionMs / 1000).toFixed(1)} s) · ${j.looks} screenshots (${(j.lookMs / 1000).toFixed(1)} s) · settling ${(j.settleMs / 1000).toFixed(1)} s · waiting for approval ${(j.approvalMs / 1000).toFixed(1)} s`,
    );
    if (errors || j.handOvers) lines.push(`      problems: ${errors || 'none'}${j.handOvers ? ` · handed to the main model ×${j.handOvers}` : ''}`);
  }
  lines.push('', 'The report holds no messages, replies, typed text or screenshots.', '', '--- details (JSON) ---', JSON.stringify({ header, jobs }, null, 2), '');
  return lines.join('\n');
}

/**
 * The demo Hover does while it is recorded: a shopping list typed into a new note in Notepad. It is
 * short, needs no file dialog, and every step shows on screen, so a stranger watching the video can
 * follow it. Nothing is saved.
 */
export const DEMO_REQUEST = [
  'Demo: open Notepad, press Ctrl+N for a new blank note, and type this shopping list exactly as written below. Do not save it.',
  'Do the three steps in one go, then check the screen and say "Done" in one short line.',
  '',
  'Pasta night',
  '- Spaghetti',
  '- Tomatoes',
  '- Garlic',
  '- Basil',
  '- Parmesan',
].join('\n');

/** Test mode: when it last ran, and how many runs there have been on the current day. */
export interface TestModeState {
  lastRun: number;
  runsToday: number;
  /** The local date the count is for, as YYYY-MM-DD. */
  day: string;
}

/** How long the PC must have had no input, how far apart runs are, and how many a day at most. */
export const TEST_MODE_IDLE_S = 10 * 60;
export const TEST_MODE_GAP_MS = 2 * 60 * 60_000;
export const TEST_MODE_RUNS_PER_DAY = 4;

/** Whether test mode should start a run now. Resets the day's count when the date has changed. */
export function testModeDue(state: TestModeState, now: number, idleSeconds: number): boolean {
  const d = new Date(now);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  if (state.day !== day) {
    state.day = day;
    state.runsToday = 0;
  }
  return idleSeconds >= TEST_MODE_IDLE_S && now - state.lastRun >= TEST_MODE_GAP_MS && state.runsToday < TEST_MODE_RUNS_PER_DAY;
}
