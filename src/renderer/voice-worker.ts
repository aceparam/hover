// Speech recognition, entirely on this computer. Runs in a worker so the UI
// stays responsive. Audio never leaves this process: only the final text is
// handed back to the page.
import { AutoModel, env, pipeline, Tensor } from '@huggingface/transformers';
import { cleanTranscript, FRAME, SAMPLE_RATE, SpeechSegmenter } from './speech-segmenter';

// Models and the runtime ship with the app; nothing is downloaded at run time.
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = new URL('../../models/', self.location.href).href;
env.useBrowserCache = false;
const wasm = env.backends.onnx.wasm;
if (wasm) {
  wasm.wasmPaths = new URL('./ort/', self.location.href).href;
  // Physical cores, roughly: more threads than that makes recognition slower, not faster.
  wasm.numThreads = Math.max(1, Math.min(6, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
}

export type WorkerIn = { type: 'init'; language: string } | { type: 'language'; language: string } | { type: 'audio'; samples: Float32Array };
export type WorkerOut =
  | { type: 'ready' }
  | { type: 'state'; state: 'listening' | 'hearing' | 'transcribing' }
  | { type: 'transcript'; text: string }
  | { type: 'error'; message: string };

const post = (message: WorkerOut) => (self as unknown as Worker).postMessage(message);

let language = 'en';
let vad: Awaited<ReturnType<typeof AutoModel.from_pretrained>> | undefined;
let transcribe: ((audio: Float32Array, options: Record<string, unknown>) => Promise<unknown>) | undefined;
let vadState = new Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
const sampleRate = new Tensor('int64', BigInt64Array.from([BigInt(SAMPLE_RATE)]), []);
const segmenter = new SpeechSegmenter();
let leftover = new Float32Array(0);

async function init(): Promise<void> {
  vad = await AutoModel.from_pretrained('onnx-community/silero-vad', { config: { model_type: 'custom' } as never, dtype: 'fp32' });
  transcribe = (await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base', { dtype: 'q8' })) as unknown as typeof transcribe;
  post({ type: 'ready' });
  post({ type: 'state', state: 'listening' });
}

// The detector expects each frame to be preceded by the tail of the previous one.
const CONTEXT = 64;
let context = new Float32Array(CONTEXT);

async function speechProbability(frame: Float32Array): Promise<number> {
  const input = new Float32Array(CONTEXT + frame.length);
  input.set(context);
  input.set(frame, CONTEXT);
  context = frame.slice(-CONTEXT);
  const result = (await vad!({ input: new Tensor('float32', input, [1, input.length]), sr: sampleRate, state: vadState })) as { stateN: Tensor; output: Tensor };
  vadState = result.stateN;
  return Number(result.output.data[0]);
}

let early: { speech: number; text: string } | null = null;

async function recognise(audio: Float32Array): Promise<string> {
  const output = (await transcribe!(audio, { language, task: 'transcribe' })) as { text?: string } | { text?: string }[];
  const raw = (Array.isArray(output) ? output[0]?.text : output.text) ?? '';
  return cleanTranscript(raw, audio.length / SAMPLE_RATE);
}

async function onAudio(samples: Float32Array): Promise<void> {
  if (!vad || !transcribe) return;
  const joined = new Float32Array(leftover.length + samples.length);
  joined.set(leftover);
  joined.set(samples, leftover.length);
  let offset = 0;
  for (; offset + FRAME <= joined.length; offset += FRAME) {
    const frame = joined.slice(offset, offset + FRAME);
    const event = segmenter.push(frame, await speechProbability(frame));
    if (!event) continue;
    if (event.type === 'start') post({ type: 'state', state: 'hearing' });
    else if (event.type === 'discard') post({ type: 'state', state: 'listening' });
    else if (event.type === 'early') early = { speech: event.speech, text: await recognise(event.audio) };
    else {
      post({ type: 'state', state: 'transcribing' });
      // Reuse the head start if nothing more was said after it.
      const text = early?.speech === event.speech ? early.text : await recognise(event.audio);
      early = null;
      if (text) post({ type: 'transcript', text });
      post({ type: 'state', state: 'listening' });
    }
  }
  leftover = joined.slice(offset);
}

// Messages are handled strictly one after another so audio stays in order.
let chain: Promise<void> = Promise.resolve();
self.onmessage = (e: MessageEvent<WorkerIn>) => {
  const message = e.data;
  chain = chain
    .then(() => {
      if (message.type === 'init') {
        language = message.language;
        return init();
      }
      if (message.type === 'language') language = message.language;
      else if (message.type === 'audio') return onAudio(message.samples);
    })
    .catch((err) => post({ type: 'error', message: err instanceof Error ? err.message : String(err) }));
};
