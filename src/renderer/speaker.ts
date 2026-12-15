// Reads replies aloud with the voices built into the operating system.
// Nothing is sent anywhere: synthesis happens on this computer.
import { speakable, takeSentences } from './speech-text';

export class Speaker {
  private buffers = new Map<string, string>();
  private said: { text: string; at: number }[] = [];
  private active = 0;
  private lastEnd = 0;
  language = 'en';

  private get synth(): SpeechSynthesis | undefined {
    return typeof speechSynthesis === 'undefined' ? undefined : speechSynthesis;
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

  private say(markdown: string): void {
    const text = speakable(markdown);
    const synth = this.synth;
    if (!text || !synth) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = this.language;
    const voice = synth.getVoices().find((v) => v.lang.toLowerCase().startsWith(this.language.toLowerCase()));
    if (voice) utterance.voice = voice;
    utterance.rate = 1.1;
    this.said.push({ text, at: Date.now() });
    this.active++;
    const done = () => {
      this.active = Math.max(0, this.active - 1);
      this.lastEnd = Date.now();
    };
    utterance.onend = done;
    utterance.onerror = done;
    synth.speak(utterance);
  }

  /** Stops talking at once and forgets anything not yet said. */
  stop(): void {
    this.buffers.clear();
    if (this.active > 0) this.lastEnd = Date.now();
    this.active = 0;
    this.synth?.cancel();
  }
}
