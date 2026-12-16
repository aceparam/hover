// Downloads the on-device speech models used by voice mode into ./models
// (git-ignored, bundled into the app). Skips files that are already there.
//   whisper-base  — speech to text, multilingual, 8-bit quantized (~76 MB)
//   moonshine-base — fast English speech to text for live partial words (~65 MB)
//   silero-vad    — detects when someone is speaking (~2 MB)
//   Piper voice   — text to speech for spoken replies (~63 MB)
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const HOST = 'https://huggingface.co';
const MODELS = [
  {
    repo: 'onnx-community/whisper-base',
    // Pinned so every build ships exactly the same model files.
    revision: '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
    files: (f) => !f.startsWith('onnx/') && !f.startsWith('.') && f !== 'README.md',
    extra: ['onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'],
  },
  {
    // Natural-sounding voice for spoken replies (Piper, trained on the public-domain LJ Speech recordings, ~63 MB).
    repo: 'rhasspy/piper-voices',
    revision: '58a8b9408e89ae616f72cdef2df05ebce43aa58d',
    extra: ['en/en_US/ljspeech/medium/en_US-ljspeech-medium.onnx', 'en/en_US/ljspeech/medium/en_US-ljspeech-medium.onnx.json'],
  },
  {
    // Fast English recogniser for words-as-you-speak (Moonshine base, MIT licence, ~65 MB). Its cost grows with the
    // length of the audio, unlike Whisper's fixed 30-second window, so it can re-read a sentence several times a second.
    repo: 'onnx-community/moonshine-base-ONNX',
    revision: 'b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad',
    files: (f) => !f.startsWith('onnx/') && !f.startsWith('.') && f !== 'README.md',
    extra: ['onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'],
  },
  { repo: 'onnx-community/silero-vad', revision: 'e71cae966052b992a7eca6b17738916ce0eca4ec', extra: ['onnx/model.onnx'] },
];

async function download(url, file) {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${res.status} for ${url}`);
  const tmp = `${file}.part`;
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  fs.renameSync(tmp, file);
  return true;
}

// A stamp records which revisions are complete, so later builds need no network.
const stamp = path.join('models', '.fetched');
const wanted = MODELS.map((m) => `${m.repo}@${m.revision}`).join('\n');
if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === wanted) process.exit(0);

for (const m of MODELS) {
  const tree = m.files ? await (await fetch(`${HOST}/api/models/${m.repo}/tree/${m.revision}`)).json() : [];
  const names = [...tree.filter((e) => e.type === 'file' && m.files(e.path)).map((e) => e.path), ...m.extra];
  for (const name of names) {
    const fresh = await download(`${HOST}/${m.repo}/resolve/${m.revision}/${name}`, path.join('models', m.repo, name));
    if (fresh) console.log(`downloaded ${m.repo}/${name}`);
  }
}
fs.writeFileSync(stamp, wanted);
console.log('speech models ready');
