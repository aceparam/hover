// Microphone capture and spoken-reply playback for live mode.
import { SAMPLE_RATE } from './speech-segmenter';

export class LiveAudio {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private player: AudioContext | null = null;
  private playing = new Set<AudioBufferSourceNode>();
  private nextStart = 0;
  private generation = 0;

  constructor(private send: (pcm: ArrayBuffer) => void) {}

  /** Opens the microphone and starts streaming. Throws a DOMException when it cannot. */
  async start(): Promise<void> {
    const generation = ++this.generation;
    // Echo cancellation keeps Hover from hearing its own voice through the speakers.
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
    this.player = new AudioContext();
  }

  /** Queues a chunk of the spoken reply: 16-bit mono PCM, base64. */
  play(base64: string, rate: number): void {
    const player = this.player;
    if (!player) return;
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const samples = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
    if (samples.length === 0) return;
    const buffer = player.createBuffer(1, samples.length, rate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i]! / 0x8000;
    const source = player.createBufferSource();
    source.buffer = buffer;
    source.connect(player.destination);
    // Chunks play back to back; a small lead absorbs network jitter.
    this.nextStart = Math.max(this.nextStart, player.currentTime + 0.05);
    source.start(this.nextStart);
    this.nextStart += buffer.duration;
    this.playing.add(source);
    source.onended = () => this.playing.delete(source);
  }

  /** Stops speaking at once, when the user talks over the reply. */
  flush(): void {
    for (const source of this.playing) source.stop();
    this.playing.clear();
    this.nextStart = 0;
  }

  stop(): void {
    this.generation++;
    this.flush();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.context?.close();
    this.context = null;
    void this.player?.close();
    this.player = null;
  }
}
