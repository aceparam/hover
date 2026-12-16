// Speech recognition, entirely on this computer. Runs in a worker so the UI
// stays responsive. Audio never leaves this process: only the final text is
// handed back to the page.
import { AutoModel, env, pipeline, Tensor } from '@huggingface/transformers';
import { cleanTranscript, collapseRepeats, FRAME, SAMPLE_RATE, SpeechSegmenter } from './speech-segmenter';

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

export type WorkerIn =
  | { type: 'init'; language: string; streaming: boolean }
  | { type: 'language'; language: string }
  | { type: 'streaming'; streaming: boolean }
  | { type: 'audio'; samples: Float32Array };
export type WorkerOut =
  | { type: 'ready' }
  | { type: 'state'; state: 'listening' | 'hearing' | 'transcribing' }
  /** Words recognised so far, while the person is still speaking. */
  | { type: 'partial'; text: string }
  /** What was said up to a short pause. The same text follows as a transcript unless they carry on. */
  | { type: 'draft'; text: string }
  | { type: 'transcript'; text: string }
  | { type: 'error'; message: string };

const post = (message: WorkerOut) => (self as unknown as Worker).postMessage(message);

type Recogniser = (audio: Float32Array, options: Record<string, unknown>) => Promise<unknown>;

let language = 'en';
let streaming = false;
let vad: Awaited<ReturnType<typeof AutoModel.from_pretrained>> | undefined;
/** Whisper: every language, but a fixed cost of about a second however short the audio. */
let whisper: Recogniser | undefined;
/** Moonshine: English only, and quick enough on short audio to re-read a sentence while it is being spoken. */
let quick: Recogniser | undefined;
let vadState = new Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
const sampleRate = new Tensor('int64', BigInt64Array.from([BigInt(SAMPLE_RATE)]), []);
const segmenter = new SpeechSegmenter();
let leftover = new Float32Array(0);

const useQuick = () => streaming && language === 'en';

/** Loads whichever recogniser the current language and settings call for, once. */
async function loadRecogniser(): Promise<void> {
  if (useQuick()) quick ??= (await pipeline('automatic-speech-recognition', 'onnx-community/moonshine-base-ONNX', { dtype: 'q8' })) as unknown as Recogniser;
  else whisper ??= (await pipeline('automatic-speech-recognition', 'onnx-community/whisper-base', { dtype: 'q8' })) as unknown as Recogniser;
}

async function init(): Promise<void> {
  vad = await AutoModel.from_pretrained('onnx-community/silero-vad', { config: { model_type: 'custom' } as never, dtype: 'fp32' });
  await loadRecogniser();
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

const textOf = (output: unknown): string => ((Array.isArray(output) ? output[0]?.text : (output as { text?: string })?.text) as string | undefined) ?? '';

async function recognise(audio: Float32Array): Promise<string> {
  const seconds = audio.length / SAMPLE_RATE;
  if (useQuick() && quick) {
    // People speak at most about six tokens a second: a cap keeps the model from running on.
    const raw = textOf(await quick(audio, { max_new_tokens: Math.max(6, Math.ceil(seconds * 6.5)) }));
    return collapseRepeats(cleanTranscript(raw, seconds));
  }
  if (!whisper) await loadRecogniser();
  return cleanTranscript(textOf(await whisper!(audio, { language, task: 'transcribe' })), seconds);
}

// Words-as-you-speak: the utterance so far is read again every so often.
const PARTIAL_EVERY_FRAMES = Math.round((0.4 * SAMPLE_RATE) / FRAME);
let framesSincePartial = 0;
let partialWait = PARTIAL_EVERY_FRAMES;
let lastPartial = '';

async function maybePartial(): Promise<void> {
  if (!useQuick() || !quick || ++framesSincePartial < partialWait) return;
  const so = segmenter.snapshot();
  if (!so) return;
  framesSincePartial = 0;
  const started = performance.now();
  const text = await recognise(so.audio);
  // Reading must not fall behind the microphone: leave at least twice its own duration between reads.
  const took = ((performance.now() - started) / 1000) * (SAMPLE_RATE / FRAME);
  partialWait = Math.max(PARTIAL_EVERY_FRAMES, Math.round(took * 2));
  if (text && text !== lastPartial) {
    lastPartial = text;
    post({ type: 'partial', text });
  }
}

async function onAudio(samples: Float32Array): Promise<void> {
  if (!vad || (!whisper && !quick)) return;
  const joined = new Float32Array(leftover.length + samples.length);
  joined.set(leftover);
  joined.set(samples, leftover.length);
  let offset = 0;
  for (; offset + FRAME <= joined.length; offset += FRAME) {
    const frame = joined.slice(offset, offset + FRAME);
    const event = segmenter.push(frame, await speechProbability(frame));
    if (!event) {
      await maybePartial();
      continue;
    }
    if (event.type === 'start') {
      framesSincePartial = 0;
      partialWait = PARTIAL_EVERY_FRAMES;
      lastPartial = '';
      early = null;
      post({ type: 'state', state: 'hearing' });
    } else if (event.type === 'discard') post({ type: 'state', state: 'listening' });
    else if (event.type === 'early') {
      early = { speech: event.speech, text: await recognise(event.audio) };
      // A pause: probably the end of the request. Whoever is listening can get a head start on it.
      if (streaming && early.text) post({ type: 'draft', text: early.text });
    } else {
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
        streaming = message.streaming;
        return init();
      }
      if (message.type === 'language') {
        language = message.language;
        return loadRecogniser();
      }
      if (message.type === 'streaming') {
        streaming = message.streaming;
        return loadRecogniser();
      }
      if (message.type === 'audio') return onAudio(message.samples);
    })
    .catch((err) => post({ type: 'error', message: err instanceof Error ? err.message : String(err) }));
};
