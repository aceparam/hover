// A natural-sounding voice for replies, generated on this computer by a Piper
// neural voice. Runs in its own worker so the window and the speech recogniser
// are not held up. Text in, audio samples out; nothing leaves the device.
import * as ort from 'onnxruntime-web/webgpu';
import { phonemize } from 'phonemizer';

const VOICE = new URL('../../models/rhasspy/piper-voices/en/en_US/ljspeech/medium/en_US-ljspeech-medium.onnx', self.location.href).href;
ort.env.wasm.wasmPaths = new URL('./ort/', self.location.href).href;
ort.env.wasm.numThreads = Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)));

export type TtsIn = { type: 'init' } | { type: 'speak'; id: number; text: string } | { type: 'cancel' };
export type TtsOut = { type: 'ready' } | { type: 'audio'; id: number; samples: Float32Array; rate: number } | { type: 'error'; message: string };

interface VoiceConfig {
  audio: { sample_rate: number };
  inference: { noise_scale: number; length_scale: number; noise_w: number };
  /** Phoneme character to model input ids. */
  phoneme_id_map: Record<string, number[]>;
}

const post = (message: TtsOut, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(message, transfer);

let session: ort.InferenceSession | undefined;
let config: VoiceConfig;
/** Bumped on cancel, so sentences still waiting are skipped. */
let generation = 0;

async function init(): Promise<void> {
  config = (await (await fetch(`${VOICE}.json`)).json()) as VoiceConfig;
  session = await ort.InferenceSession.create(VOICE, { executionProviders: ['wasm'] });
  post({ type: 'ready' });
}

async function synthesize(text: string): Promise<Float32Array> {
  // Text becomes phonemes (how it sounds), and each phoneme a number the voice model knows.
  const phonemes = (await phonemize(text, 'en-us')).join(' ');
  const map = config.phoneme_id_map;
  const pad = map['_'] ?? [0];
  const ids = [...(map['^'] ?? []), ...pad];
  for (const ch of phonemes) {
    const id = map[ch];
    if (id) ids.push(...id, ...pad);
  }
  ids.push(...(map['$'] ?? []));
  const { noise_scale, length_scale, noise_w } = config.inference;
  const out = await session!.run({
    input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([noise_scale, length_scale, noise_w]), [3]),
  });
  return new Float32Array(out.output!.data as Float32Array);
}

// One sentence at a time, in order.
let chain: Promise<void> = Promise.resolve();
self.onmessage = (e: MessageEvent<TtsIn>) => {
  const message = e.data;
  if (message.type === 'cancel') return void generation++;
  const mine = generation;
  chain = chain
    .then(async () => {
      if (message.type === 'init') return init();
      if (!session || mine !== generation) return;
      const samples = await synthesize(message.text);
      if (mine === generation) post({ type: 'audio', id: message.id, samples, rate: config.audio.sample_rate }, [samples.buffer]);
    })
    .catch((err) => post({ type: 'error', message: err instanceof Error ? err.message : String(err) }));
};
