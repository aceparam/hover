// Microphone capture and the link to the speech worker.
import type { WorkerIn, WorkerOut } from './voice-worker';
import { SAMPLE_RATE } from './speech-segmenter';

export type VoiceState = 'off' | 'starting' | 'listening' | 'hearing' | 'transcribing' | 'error';

export interface VoiceCallbacks {
  onState(state: VoiceState, error?: string): void;
  onTranscript(text: string): void;
  /** Words heard so far, while the person is still speaking. */
  onPartial?(text: string): void;
  /** What was said up to a pause; a transcript with the same text follows unless they carry on. */
  onDraft?(text: string): void;
}

export class Voice {
  private worker: Worker | null = null;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private generation = 0;

  constructor(private callbacks: VoiceCallbacks) {}

  get running(): boolean {
    return this.worker !== null;
  }

  setLanguage(language: string): void {
    this.worker?.postMessage({ type: 'language', language } satisfies WorkerIn);
  }

  setStreaming(streaming: boolean): void {
    this.worker?.postMessage({ type: 'streaming', streaming } satisfies WorkerIn);
  }

  async start(language: string, streaming = false): Promise<void> {
    if (this.running) return;
    const generation = ++this.generation;
    this.callbacks.onState('starting');
    const worker = new Worker('voice-worker.js', { type: 'module' });
    this.worker = worker;
    const fail = (message: string) => {
      if (generation !== this.generation) return;
      this.stop();
      this.callbacks.onState('error', message);
    };
    worker.onerror = (e) => fail(e.message || 'The speech engine could not start.');
    worker.onmessage = (e: MessageEvent<WorkerOut>) => {
      if (generation !== this.generation) return;
      const message = e.data;
      if (message.type === 'state') this.callbacks.onState(message.state);
      else if (message.type === 'transcript') this.callbacks.onTranscript(message.text);
      else if (message.type === 'partial') this.callbacks.onPartial?.(message.text);
      else if (message.type === 'draft') this.callbacks.onDraft?.(message.text);
      else if (message.type === 'error') fail(/models?\b.*(not found|404)|Failed to fetch|local_files_only/i.test(message.message) ? 'The speech models are missing. Run "npm run models" and restart.' : message.message);
    };
    worker.postMessage({ type: 'init', language, streaming } satisfies WorkerIn);

    try {
      // Raw microphone audio: the browser's noise suppression garbles speech for the recogniser.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
      if (generation !== this.generation) return stream.getTracks().forEach((t) => t.stop());
      this.stream = stream;
      // Asking for 16 kHz makes the browser resample to what the models expect.
      const context = new AudioContext({ sampleRate: SAMPLE_RATE });
      this.context = context;
      await context.audioWorklet.addModule('mic-worklet.js');
      if (generation !== this.generation) return;
      const node = new AudioWorkletNode(context, 'mic-capture');
      node.port.onmessage = (e: MessageEvent<Float32Array>) => worker.postMessage({ type: 'audio', samples: e.data } satisfies WorkerIn, [e.data.buffer]);
      context.createMediaStreamSource(stream).connect(node);
      stream.getAudioTracks()[0]?.addEventListener('ended', () => fail('The microphone was disconnected.'));
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      fail(name === 'NotFoundError' ? 'No microphone was found.' : name === 'NotAllowedError' ? 'Hover is not allowed to use the microphone. Allow it in your system privacy settings.' : 'The microphone could not be opened.');
    }
  }

  stop(): void {
    this.generation++;
    this.worker?.terminate();
    this.worker = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.context?.close();
    this.context = null;
    this.callbacks.onState('off');
  }
}
