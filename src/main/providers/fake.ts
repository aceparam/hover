// A scripted provider used only by the end-to-end test (HOVER_E2E_FAKE=1 in an
// unpackaged build). It lets the whole app — window, IPC, agent loop, approvals,
// real screen capture and real input control — run without any account.

import { nativeImage } from 'electron';
import type { ModelInfo } from '../../shared/types';
import type { ChatSession, ImageData, Provider, SeedMessage, StepOptions, StepResult, ToolResult } from './types';

/**
 * Looks at a screenshot the way a model does, knowing nothing but the picture:
 * finds the pure-green patch in it and gives its centre in the picture's own
 * pixels. If Hover's idea of the picture's size or place differs from the
 * picture it actually sent, a click computed from this lands in the wrong spot.
 */
function findGreen(image: ImageData): { x: number; y: number; width: number; height: number } | null {
  const picture = nativeImage.createFromBuffer(Buffer.from(image.base64, 'base64'));
  const { width, height } = picture.getSize();
  const pixels = picture.toBitmap();
  if (pixels.length !== width * height * 4) return null;
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      // Green is the middle channel whether the bitmap is BGRA or RGBA.
      if (pixels[i + 1]! > 200 && pixels[i]! < 70 && pixels[i + 2]! < 70) {
        n++;
        sx += x;
        sy += y;
      }
    }
  }
  return n >= 20 ? { x: Math.round(sx / n), y: Math.round(sy / n), width, height } : null;
}

class FakeSession implements ChatSession {
  readonly provider = 'openai' as const;
  private lastUser = '';
  private results: ToolResult[] | null = null;
  private sawImage = false;
  private image: ImageData | undefined;
  private phase = 0;
  /** Everything Hover sent with the request, including its note about the screenshot. */
  private listing = '';

  constructor(public model: string) {}

  addUser(text: string, image?: ImageData): void {
    // Hover appends a bracketed note about the screenshot; the scripts match on what the user wrote.
    this.listing = text;
    this.lastUser = text.replace(/\n\n\[Hover: [\s\S]*\]$/, "");
    this.sawImage = Boolean(image);
    this.image = image;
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
    // The demo: Notepad, a new note, and the list, in one go.
    if (/^Demo: open Notepad/.test(this.lastUser) && opts.tools.some((t) => t.name === 'open_app')) {
      if (this.phase++ === 0) {
        const list = this.lastUser.slice(this.lastUser.indexOf('\n\n') + 2);
        return { stop: 'tools', toolCalls: [{ id: 'd1', name: 'open_app', input: { name: 'notepad' } }, { id: 'd2', name: 'press_keys', input: { keys: 'ctrl+n' } }, { id: 'd3', name: 'type_text', input: { text: list } }] };
      }
      await say(this.results?.map((r) => (r.isError ? `Failed: ${r.text}` : r.text)).join(' ') ?? '');
      return { stop: 'end', toolCalls: [] };
    }
    // The self-test's jobs: only the sum is answered, so the end-to-end test sees one job pass and the rest fail.
    if (/^Self-test \d+ of \d+:/.test(this.lastUser)) {
      await say(/Calculator/.test(this.lastUser) ? 'The result is 5535.' : 'I did not do this one.');
      return { stop: 'end', toolCalls: [] };
    }
    // Types straight away, without clicking first: the keyboard has to end up in the user's app by itself.
    const justType = /^just type (.+)$/.exec(this.lastUser);
    if (justType && opts.tools.some((t) => t.name === 'type_text')) {
      if (this.phase++ === 0) return { stop: 'tools', toolCalls: [{ id: 'j1', name: 'type_text', input: { text: justType[1] } }] };
      await say(this.results?.map((r) => (r.isError ? `Failed: ${r.text}` : r.text)).join(' ') ?? '');
      return { stop: 'end', toolCalls: [] };
    }
    // Heard through the microphone and plainly not meant for Hover: lets it pass.
    if (this.lastUser === 'did you see the game last night' && opts.tools.some((t) => t.name === 'not_for_me')) {
      return { stop: 'tools', toolCalls: [{ id: 'n1', name: 'not_for_me', input: {} }] };
    }
    // Shows where something is without touching it.
    if (this.lastUser === 'where is the green square?' && opts.tools.some((t) => t.name === 'point_out')) {
      if (this.phase++ === 0) {
        const spot = this.image ? findGreen(this.image) : null;
        if (!spot) {
          await say('I cannot see a green square in the screenshot.');
          return { stop: 'end', toolCalls: [] };
        }
        return { stop: 'tools', toolCalls: [{ id: 'm1', name: 'point_out', input: { x: spot.x, y: spot.y, shape: 'circle', size: 40, text: 'The green square' } }] };
      }
      await say(this.results?.some((r) => r.isError) ? `Not done: ${this.results.map((r) => r.text).join(' ')}` : 'Marked it.');
      return { stop: 'end', toolCalls: [] };
    }
    // Looks closer first: finds the target on the whole screen, asks for the enlarged view, and aims on that.
    if (this.lastUser === 'zoom in and click the green square' && opts.tools.some((t) => t.name === 'zoom')) {
      const phase = this.phase++;
      if (phase === 0) {
        const spot = this.image ? findGreen(this.image) : null;
        if (!spot) {
          await say('I cannot see a green square in the screenshot.');
          return { stop: 'end', toolCalls: [] };
        }
        return { stop: 'tools', toolCalls: [{ id: 'z1', name: 'zoom', input: { x: spot.x, y: spot.y } }] };
      }
      if (phase === 1) {
        const close = this.results?.find((r) => r.image)?.image;
        const spot = close ? findGreen(close) : null;
        if (!spot) {
          await say(`I cannot see a green square in the enlarged view. ${this.results?.map((r) => r.text).join(' ') ?? ''}`);
          return { stop: 'end', toolCalls: [] };
        }
        await say(`Green square at (${spot.x}, ${spot.y}) in a ${spot.width}x${spot.height} enlarged view. `);
        return { stop: 'tools', toolCalls: [{ id: 'z2', name: 'click', input: { x: spot.x, y: spot.y } }] };
      }
      await say(this.results?.some((r) => r.isError) ? `Not done: ${this.results.map((r) => r.text).join(' ')}` : 'Clicked it through the enlarged view.');
      return { stop: 'end', toolCalls: [] };
    }
    // Finds the target on the screenshot, then drags it a short way up and left.
    if (this.lastUser === 'drag the green square up and left' && opts.tools.some((t) => t.name === 'drag')) {
      if (this.phase++ === 0) {
        const spot = this.image ? findGreen(this.image) : null;
        if (!spot) {
          await say('I cannot see a green square in the screenshot.');
          return { stop: 'end', toolCalls: [] };
        }
        const by = Math.round(spot.width / 60);
        return { stop: 'tools', toolCalls: [{ id: 'd1', name: 'drag', input: { x: spot.x, y: spot.y, to_x: spot.x - by, to_y: spot.y - by } }] };
      }
      await say(this.results?.some((r) => r.isError) ? `Not done: ${this.results.map((r) => r.text).join(' ')}` : 'Dragged it.');
      return { stop: 'end', toolCalls: [] };
    }
    // Finds a target by looking at the screenshot, as a real model must, then clicks it.
    if (this.lastUser === 'click the green square' && opts.tools.some((t) => t.name === 'click')) {
      if (this.phase++ === 0) {
        const spot = this.image ? findGreen(this.image) : null;
        if (!spot) {
          await say('I cannot see a green square in the screenshot.');
          return { stop: 'end', toolCalls: [] };
        }
        await say(`Green square at (${spot.x}, ${spot.y}) in a ${spot.width}x${spot.height} picture. `);
        return { stop: 'tools', toolCalls: [{ id: 'g1', name: 'click', input: { x: spot.x, y: spot.y } }] };
      }
      await say(this.results?.some((r) => r.isError) ? `Not done: ${this.results.map((r) => r.text).join(' ')}` : 'Clicked it.');
      return { stop: 'end', toolCalls: [] };
    }
    // Picks a control by its name from the list Hover sends with a screenshot, as a real model would.
    const press = /^press the (.+) button$/.exec(this.lastUser);
    if (press && opts.tools.some((t) => t.name === 'click_element')) {
      const listed = [this.listing, ...(this.results?.map((r) => r.text) ?? [])].join('\n');
      const item = new RegExp(`^(\\d+) button "${press[1]}"`, 'm').exec(listed);
      if (this.results?.some((r) => r.name === 'click_element')) {
        await say(this.results.some((r) => r.isError) ? `Not done: ${this.results.map((r) => r.text).join(' ')}` : 'Pressed it.');
        return { stop: 'end', toolCalls: [] };
      }
      if (item) {
        await say(`It is item ${item[1]}. `);
        return { stop: 'tools', toolCalls: [{ id: 'p1', name: 'click_element', input: { id: Number(item[1]) } }] };
      }
      // An app may only start describing itself once it has been asked: look again a few times.
      if (this.phase++ < 5) {
        return { stop: 'tools', toolCalls: [{ id: `w${this.phase}`, name: 'wait', input: { seconds: 0.5 } }, { id: `s${this.phase}`, name: 'take_screenshot', input: {} }] };
      }
      await say(`No button named ${press[1]} in the list: ${listed.slice(0, 1500)}`);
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
        // As a real model does: each call is passed on when it has been written, while the reply goes on.
        const toolCalls = [
          { id: 'c2', name: 'type_text', input: { text: typeMatch[1] } },
          { id: 'c3', name: 'press_keys', input: { keys: 'enter' } },
        ];
        for (const call of toolCalls) {
          opts.onToolCall?.(call);
          await new Promise((r) => setTimeout(r, 150));
        }
        return { stop: 'tools', toolCalls };
      }
      await say(failed.length ? `Not done: ${failed.join(' ')}` : `Typed it. Saw result screenshot: ${this.results?.some((r) => r.image) ? 'yes' : 'no'}.`);
      return { stop: 'end', toolCalls: [] };
    }
    // As the quick model of a pair: passes on what it is told is hard, and says who answered.
    if (this.results?.some((r) => r.name === 'hand_over')) {
      await say(`Answered by ${this.model} after a hand-over.`);
      return { stop: 'end', toolCalls: [] };
    }
    if (this.lastUser.startsWith('think hard') && opts.tools.some((t) => t.name === 'hand_over')) {
      return { stop: 'tools', toolCalls: [{ id: 'h1', name: 'hand_over', input: {} }] };
    }
    if (this.model === 'fake-quick') {
      await say(`You said **${this.lastUser}**. Model: fake-quick.`);
      return { stop: 'end', toolCalls: [] };
    }
    await say(`You said **${this.lastUser}**. Screenshot attached: ${this.sawImage ? 'yes' : 'no'}. Tools: ${opts.tools.map((t) => t.name).join(', ') || 'none'}.`);
    return { stop: 'end', toolCalls: [] };
  }
}

export class FakeProvider implements Provider {
  readonly id = 'openai' as const;
  async listModels(): Promise<ModelInfo[]> {
    return [
      { provider: 'openai', id: 'fake-1', label: 'Fake model' },
      { provider: 'openai', id: 'fake-quick', label: 'Fake quick model' },
    ];
  }
  createSession(model: string, _seed: SeedMessage[]): ChatSession {
    return new FakeSession(model);
  }
}
