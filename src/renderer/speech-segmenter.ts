// Turns a stream of "is someone speaking?" scores into whole utterances.
// Pure logic, kept apart from the models so it can be unit tested.

export const SAMPLE_RATE = 16000;
/** The voice detector scores audio in frames of this many samples (32 ms). */
export const FRAME = 512;

const START_THRESHOLD = 0.5;
const CONTINUE_THRESHOLD = 0.35;
/** Audio kept from just before speech is detected, so first syllables are not clipped. */
const PRE_ROLL_FRAMES = 10;
/** A pause this long ends the utterance. Long enough to breathe mid-sentence. */
const END_SILENCE_FRAMES = Math.round((0.75 * SAMPLE_RATE) / FRAME);
/**
 * After this much silence the speaker has probably finished, so recognition
 * starts early. If they carry on, that work is thrown away; if not, the text is
 * ready the moment the pause is long enough.
 */
const EARLY_SILENCE_FRAMES = Math.round((0.35 * SAMPLE_RATE) / FRAME);
/** Shorter bursts are coughs, clicks and key presses, not speech. */
const MIN_SPEECH_FRAMES = Math.round((0.3 * SAMPLE_RATE) / FRAME);
/** Whisper handles at most 30 s at a time. */
const MAX_FRAMES = Math.round((28 * SAMPLE_RATE) / FRAME);

export type SegmentEvent =
  | { type: 'start' }
  | { type: 'discard' }
  /** Probably finished: `audio` so far. `speech` identifies it, and matches the utterance that follows if nothing more is said. */
  | { type: 'early'; audio: Float32Array; speech: number }
  | { type: 'utterance'; audio: Float32Array; speech: number };

function join(frames: Float32Array[]): Float32Array {
  const audio = new Float32Array(frames.length * FRAME);
  frames.forEach((f, i) => audio.set(f, i * FRAME));
  return audio;
}

export class SpeechSegmenter {
  private preRoll: Float32Array[] = [];
  private frames: Float32Array[] = [];
  private recording = false;
  private speechFrames = 0;
  private silentFrames = 0;

  /** Feed one frame and the detector's speech probability for it. */
  push(frame: Float32Array, probability: number): SegmentEvent | null {
    if (!this.recording) {
      if (probability < START_THRESHOLD) {
        this.preRoll.push(frame);
        if (this.preRoll.length > PRE_ROLL_FRAMES) this.preRoll.shift();
        return null;
      }
      this.recording = true;
      this.frames = [...this.preRoll, frame];
      this.preRoll = [];
      this.speechFrames = 1;
      this.silentFrames = 0;
      return { type: 'start' };
    }

    this.frames.push(frame);
    if (probability >= CONTINUE_THRESHOLD) {
      this.speechFrames++;
      this.silentFrames = 0;
    } else {
      this.silentFrames++;
    }
    if (this.silentFrames === EARLY_SILENCE_FRAMES && this.speechFrames >= MIN_SPEECH_FRAMES && this.frames.length < MAX_FRAMES) {
      return { type: 'early', audio: join(this.frames), speech: this.speechFrames };
    }
    if (this.silentFrames < END_SILENCE_FRAMES && this.frames.length < MAX_FRAMES) return null;

    const frames = this.frames;
    const spoken = this.speechFrames;
    this.reset();
    if (spoken < MIN_SPEECH_FRAMES) return { type: 'discard' };
    return { type: 'utterance', audio: join(frames), speech: spoken };
  }

  /** The utterance so far while someone is speaking, for words-as-you-speak; null otherwise. */
  snapshot(): { audio: Float32Array; speech: number } | null {
    if (!this.recording || this.speechFrames < MIN_SPEECH_FRAMES) return null;
    return { audio: join(this.frames), speech: this.speechFrames };
  }

  reset(): void {
    this.preRoll = [];
    this.frames = [];
    this.recording = false;
    this.speechFrames = 0;
    this.silentFrames = 0;
  }
}

// Whisper invents these when given silence or noise.
const PHANTOMS = new Set(['you', 'thank you', 'thanks for watching', 'thank you for watching', 'bye', 'so', 'okay', 'the', 'uh', 'um', 'hmm']);

/** Cleans a transcript; returns '' for the non-speech text Whisper produces from noise. */
export function cleanTranscript(raw: string, seconds: number): string {
  // Drop sound descriptions such as [BLANK_AUDIO], (music) or *sighs*.
  const text = raw.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/[\p{L}\p{N}]/u.test(text)) return '';
  const bare = text.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').trim();
  if (seconds < 2 && PHANTOMS.has(bare)) return '';
  return text;
}

/**
 * Wake-word check. Returns the request with the leading "Hover" removed, or
 * null when the speech was not addressed to Hover. Accepts what Whisper commonly
 * hears for the name.
 */
export function stripWakeWord(text: string): string | null {
  const match = /^\s*(?:(?:hey|hi|ok|okay|hello)[\s,]+)?(?:hover|hoover|hovr|hova|haver|however)\b[\s,.!?:;-]*/i.exec(text);
  if (!match) return null;
  const rest = text.slice(match[0].length).trim();
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : '';
}

/**
 * A fast recogniser can get stuck repeating a phrase. If the whole text is one
 * phrase said two or more times over, keep it once.
 */
export function collapseRepeats(text: string): string {
  const words = text.trim().split(/\s+/);
  const bare = words.map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
  for (let size = 2; size <= Math.floor(words.length / 2); size++) {
    let repeats = true;
    for (let i = size; i < words.length && repeats; i++) repeats = bare[i] === bare[i % size];
    // The last copy may be cut short, but at least two full copies must be there.
    if (repeats) return words.slice(0, size).join(' ');
  }
  return text.trim();
}

/** Two transcripts count as the same request when only case, punctuation and spacing differ. */
export function sameRequest(a: string, b: string): boolean {
  const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return bare(a) === bare(b);
}
