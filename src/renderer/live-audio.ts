// Microphone capture for live mode.
import { SAMPLE_RATE } from './speech-segmenter';

export class LiveAudio {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private generation = 0;

  constructor(private send: (pcm: ArrayBuffer) => void) {}

  /** Opens the microphone and starts streaming. Throws a DOMException when it cannot. */
  async start(): Promise<void> {
    const generation = ++this.generation;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (generation !== this.generation) return stream.getTracks().forEach((t) => t.stop());
    this.stream = stream;
    const context = new AudioContext({ sampleRate: SAMPLE_RATE });
    this.context = context;
    await context.audioWorklet.addModule('mic-worklet.js');
    if (generation !== this.generation) return;
    const node = new AudioWorkletNode(context, 'mic-capture');
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      const pcm = new Int16Array(e.data.length);
      for (let i = 0; i < pcm.length; i++) pcm[i] = Math.max(-1, Math.min(1, e.data[i]!)) * 0x7fff;
      this.send(pcm.buffer);
    };
    context.createMediaStreamSource(stream).connect(node);
  }

  stop(): void {
    this.generation++;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.context?.close();
    this.context = null;
  }
}
