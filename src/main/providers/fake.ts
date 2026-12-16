// A scripted provider used only by the end-to-end test (HOVER_E2E_FAKE=1 in an
// unpackaged build). It lets the whole app — window, IPC, agent loop, approvals,
// real screen capture and real input control — run without any account.

import type { ModelInfo } from '../../shared/types';
import type { ChatSession, ImageData, Provider, SeedMessage, StepOptions, StepResult, ToolResult } from './types';

class FakeSession implements ChatSession {
  readonly provider = 'openai' as const;
  private lastUser = '';
  private results: ToolResult[] | null = null;
  private sawImage = false;
  private phase = 0;

  constructor(public model: string) {}

  addUser(text: string, image?: ImageData): void {
    // Hover appends a bracketed note about the screenshot; the scripts match on what the user wrote.
    this.lastUser = text.replace(/\n\n\[Hover: [^\]]*\]$/, "");
    this.sawImage = Boolean(image);
    this.results = null;
    this.phase = 0;
  }

  checkpoint(): () => void {
    const saved = { lastUser: this.lastUser, results: this.results, sawImage: this.sawImage, phase: this.phase };
    return () => void Object.assign(this, saved);
  }

  addToolResults(results: ToolResult[]): void {
    this.results = results;
  }

  async step(opts: StepOptions): Promise<StepResult> {
    const say = async (text: string) => {
      for (const word of text.split(/(?<= )/)) {
        if (opts.signal.aborted) throw new Error('aborted');
        opts.onText(word);
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    // Types straight away, without clicking first: the keyboard has to end up in the user's app by itself.
    const justType = /^just type (.+)$/.exec(this.lastUser);
    if (justType && opts.tools.some((t) => t.name === 'type_text')) {
      if (this.phase++ === 0) return { stop: 'tools', toolCalls: [{ id: 'j1', name: 'type_text', input: { text: justType[1] } }] };
      await say(this.results?.map((r) => (r.isError ? `Failed: ${r.text}` : r.text)).join(' ') ?? '');
      return { stop: 'end', toolCalls: [] };
    }
    const typeMatch = /^type (.+) at (\d+),(\d+)$/.exec(this.lastUser);
    if (typeMatch && opts.tools.some((t) => t.name === 'click')) {
      this.phase++;
      if (this.phase === 1) {
        await say('Clicking the window, then typing. ');
        return { stop: 'tools', toolCalls: [{ id: 'c1', name: 'click', input: { x: Number(typeMatch[2]), y: Number(typeMatch[3]) } }] };
      }
      const failed = this.results?.filter((r) => r.isError).map((r) => r.text) ?? [];
      if (this.phase === 2 && failed.length === 0) {
        return {
          stop: 'tools',
          toolCalls: [
            { id: 'c2', name: 'type_text', input: { text: typeMatch[1] } },
            { id: 'c3', name: 'press_keys', input: { keys: 'enter' } },
          ],
        };
      }
      await say(failed.length ? `Not done: ${failed.join(' ')}` : `Typed it. Saw result screenshot: ${this.results?.some((r) => r.image) ? 'yes' : 'no'}.`);
      return { stop: 'end', toolCalls: [] };
    }
    await say(`You said **${this.lastUser}**. Screenshot attached: ${this.sawImage ? 'yes' : 'no'}. Tools: ${opts.tools.map((t) => t.name).join(', ') || 'none'}.`);
    return { stop: 'end', toolCalls: [] };
  }
}

export class FakeProvider implements Provider {
  readonly id = 'openai' as const;
  async listModels(): Promise<ModelInfo[]> {
    return [{ provider: 'openai', id: 'fake-1', label: 'Fake model' }];
  }
  createSession(model: string, _seed: SeedMessage[]): ChatSession {
    return new FakeSession(model);
  }
}
