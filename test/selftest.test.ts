import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEMO_REQUEST, errorKind, formatReport, prepareFolder, SelfTestRecorder, windowsJobs } from '../src/main/selftest';

const header = { version: '0.2.12', os: 'win32 10.0 x64', electron: '45', displays: '1536x960@1.25', model: 'openai/gpt', quickModel: '', fastReplies: true, startedAt: '2026-12-21T00:00:00.000Z', captureSpeeds: { quick: 150 } };

describe('self-test jobs', () => {
  it('checks each job by what it left behind or what Hover answered', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hover-st-'));
    prepareFolder(dir);
    const jobs = windowsJobs(dir, 'HoverTest-1234');
    const job = (id: string) => jobs.find((j) => j.id === id)!;
    expect(jobs.length).toBe(5);
    for (const j of jobs) expect(j.check('').result).toBe('failed');

    fs.writeFileSync(path.join(dir, 'note.txt'), 'something else');
    expect(job('notepad-save').check('')).toEqual({ result: 'failed', reason: 'the file was saved without the text' });
    fs.writeFileSync(path.join(dir, 'note.txt'), 'HoverTest-1234');
    expect(job('notepad-save').check('').result).toBe('passed');

    fs.renameSync(path.join(dir, 'rename', 'a.txt'), path.join(dir, 'rename', 'alpha.txt'));
    expect(job('explorer-rename').check('').result).toBe('passed');
    fs.rmSync(path.join(dir, 'rename', 'b.txt'));
    expect(job('explorer-rename').check('')).toEqual({ result: 'failed', reason: 'another file was changed' });

    fs.mkdirSync(path.join(dir, 'Reports'));
    expect(job('explorer-folder').check('').result).toBe('passed');
    expect(job('calculator').check('123 × 45 = 5,535').result).toBe('passed');
    expect(job('calculator').check('It is 5545').result).toBe('failed');
    expect(job('settings-read').check('The scale is 125% (Recommended).').result).toBe('passed');
    // Every file the jobs touch is inside the job folder.
    for (const j of jobs) for (const p of j.prompt.match(/[A-Za-z]:?[\\/][^\s,]+|\/[^\s,]+/g) ?? []) expect(p.startsWith(dir)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('sorts failures into kinds, so the report needs no message text', () => {
    expect(errorKind('Not clicked: the screen around that point changed after the screenshot you aimed on.')).toBe('screen-changed');
    expect(errorKind('The input helper did not answer.')).toBe('input-helper');
    expect(errorKind('Stopped: the pointer was moved')).toBe('user-took-over');
    expect(errorKind('No app named "Paint 3D" was found on this PC or in the Start menu.')).toBe('app-not-found');
    expect(errorKind('Something odd')).toBe('other');
  });
});

describe('self-test report', () => {
  it('counts model replies, actions, screenshots and failures per job, and keeps approval time apart', () => {
    let t = 0;
    const r = new SelfTestRecorder(() => t);
    const [job] = windowsJobs('C:\\tmp\\st', 'HoverTest-1');
    r.begin(job!);
    r.timing('model', 2000);
    r.toolStarted('a', 'click_element', 'running');
    r.timing('approval', 5000);
    t = 3000;
    r.toolUpdated('a', 'error', 'Not clicked: the screen around that point changed after the screenshot you aimed on. Items: "Secret window"');
    r.timing('look', 150);
    r.timing('model', 1500);
    r.toolStarted('b', 'hand_over', 'done');
    r.toolStarted('c', 'click', 'running');
    r.timing('action', 300);
    r.timing('settle', 400);
    t = 9500;
    const done = r.end({ result: 'passed' })!;
    expect(done).toMatchObject({ result: 'passed', seconds: 9.5, modelCalls: 2, modelMs: 3500, actions: 1, actionMs: 300, looks: 1, settleMs: 400, approvalMs: 5000, handOvers: 1, errors: { 'screen-changed': 1 } });
    expect(done.steps.find((s) => s.status === 'error')).toEqual({ at: 3000, tool: 'click_element', status: 'error', error: 'screen-changed' });

    const text = formatReport(header, r.jobs);
    expect(text).toMatch(/^Hover self-test report\nResult: 1 of 1 jobs passed/);
    expect(text).toContain('screen-changed ×1');
    // Neither the job's request, the typed text, nor anything read from the screen is in the report.
    expect(text).not.toContain('Secret window');
    expect(text).not.toContain('HoverTest-1');
    expect(text).not.toContain(job!.prompt);
    expect(JSON.parse(text.split('--- details (JSON) ---')[1]!).jobs[0].id).toBe('notepad-save');
  });

  it('marks a job stopped by the user as not checked', () => {
    const r = new SelfTestRecorder(() => 0);
    r.begin(windowsJobs('/tmp/x', 'c')[3]!);
    expect(r.end({ result: 'failed', reason: 'the answer was not 5535' }, { stopped: true })).toMatchObject({ result: 'not-checked', reason: 'stopped by the user' });
  });
});

describe('demo', () => {
  it('asks for a short, visible job with nothing to save', () => {
    expect(DEMO_REQUEST).toMatch(/^Demo: open Notepad/);
    expect(DEMO_REQUEST).toMatch(/Do not save it/);
    expect(DEMO_REQUEST).not.toMatch(/save it as/i);
  });
});

describe('test mode', () => {
  it('runs only after ten idle minutes, two hours apart, four times a day at most', async () => {
    const { testModeDue } = await import('../src/main/selftest');
    const state = { lastRun: 0, runsToday: 0, day: '' };
    const t0 = new Date(2026, 11, 22, 1, 0).getTime();
    expect(testModeDue(state, t0, 120)).toBe(false);
    expect(testModeDue(state, t0, 600)).toBe(true);
    state.lastRun = t0;
    state.runsToday = 1;
    expect(testModeDue(state, t0 + 60 * 60_000, 3600)).toBe(false);
    expect(testModeDue(state, t0 + 2 * 60 * 60_000, 3600)).toBe(true);
    state.runsToday = 4;
    expect(testModeDue(state, t0 + 10 * 60 * 60_000, 3600)).toBe(false);
    // A new day starts the count again.
    expect(testModeDue(state, new Date(2026, 11, 23, 1, 0).getTime(), 3600)).toBe(true);
    expect(state.runsToday).toBe(0);
  });
});
