// Reads replies aloud. English uses a neural voice that runs on this computer;
// other languages, or a computer where that voice cannot start, use the voices
// built into the operating system. Either way nothing is sent anywhere.
import { speakable, takeSentences } from './speech-text';
import type { TtsIn, TtsOut } from './tts-worker';

export class Speaker {
  private buffers = new Map<string, string>();
  private said: { text: string; at: number }[] = [];
  /** Sentences sent off or playing. */
  private active = 0;
  private lastEnd = 0;
  language = 'en';

  private worker: Worker | null = null;
  private ready = false;
  private failed = false;
  private player: AudioContext | null = null;
  private playing = new Set<AudioBufferSourceNode>();
  private nextStart = 0;
  private nextId = 0;
  /** Sentences cancelled before their audio came back. */
  private firstLiveId = 0;

  /** Loads the neural voice ahead of the first reply. Safe to call repeatedly. */
  warmUp(): void {
    if (this.worker || this.failed || typeof Worker === 'undefined') return;
    const worker = new Worker('tts-worker.js', { type: 'module' });
    this.worker = worker;
    const fail = () => {
      this.failed = true;
      this.ready = false;
      this.worker = null;
      worker.terminate();
      this.active = 0;
      this.lastEnd = Date.now();
    };
    worker.onerror = fail;
    worker.onmessage = (e: MessageEvent<TtsOut>) => {
      if (e.data.type === 'ready') this.ready = true;
      else if (e.data.type === 'audio') this.play(e.data.id, e.data.samples, e.data.rate);
      else fail();
    };
    worker.postMessage({ type: 'init' } satisfies TtsIn);
  }

  /** True while Hover is talking, and for a moment after: room echo trails the voice. */
  get speaking(): boolean {
    return this.active > 0 || Date.now() - this.lastEnd < 1500;
  }

  /** What Hover has said in the last half minute, to recognise its own voice in the microphone. */
  recent(): string {
    const since = Date.now() - 30_000;
    this.said = this.said.filter((s) => s.at > since);
    return this.said.map((s) => s.text).join(' ');
  }

  /** Streamed reply text: speaks each sentence as soon as it is complete. */
  feed(id: string, delta: string): void {
    const { ready, rest } = takeSentences((this.buffers.get(id) ?? '') + delta);
    this.buffers.set(id, rest);
    this.say(ready);
  }

  /** The reply is finished: say whatever is left. */
  flush(): void {
    for (const text of this.buffers.values()) this.say(text);
    this.buffers.clear();
  }

  private finished = (): void => {
    this.active = Math.max(0, this.active - 1);
    this.lastEnd = Date.now();
  };

  private say(markdown: string): void {
    const text = speakable(markdown);
    if (!text) return;
    this.said.push({ text, at: Date.now() });
    if (this.language === 'en' && this.ready && this.worker) {
      this.active++;
      this.worker.postMessage({ type: 'speak', id: this.nextId++, text } satisfies TtsIn);
      return;
    }
    if (typeof speechSynthesis === 'undefined') return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = this.language;
    const voice = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(this.language.toLowerCase()));
    if (voice) utterance.voice = voice;
    utterance.rate = 1.1;
    this.active++;
    utterance.onend = this.finished;
    utterance.onerror = this.finished;
    speechSynthesis.speak(utterance);
  }

  private play(id: number, samples: Float32Array, rate: number): void {
    if (id < this.firstLiveId) return;
    if (samples.length === 0) return this.finished();
    this.player ??= new AudioContext();
    const player = this.player;
    const buffer = player.createBuffer(1, samples.length, rate);
    buffer.getChannelData(0).set(samples);
    const source = player.createBufferSource();
    source.buffer = buffer;
    source.connect(player.destination);
    // Sentences play back to back, with a short breath between them.
    this.nextStart = Math.max(this.nextStart + 0.12, player.currentTime + 0.02);
    source.start(this.nextStart);
    this.nextStart += buffer.duration;
    this.playing.add(source);
    source.onended = () => {
      if (this.playing.delete(source)) this.finished();
    };
  }

  /** Stops talking at once and forgets anything not yet said. */
  stop(): void {
    this.buffers.clear();
    if (this.active > 0) this.lastEnd = Date.now();
    this.active = 0;
    this.firstLiveId = this.nextId;
    this.worker?.postMessage({ type: 'cancel' } satisfies TtsIn);
    const sources = [...this.playing];
    this.playing.clear();
    for (const source of sources) source.stop();
    this.nextStart = 0;
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
  }
}
