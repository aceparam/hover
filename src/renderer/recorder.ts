// Screen recording for demos: the display Hover is on, as a WebM video, saved by the main
// process in Downloads. The main process allows a recording only after startRecording.
import type { HoverApi } from '../shared/types';

export class ScreenRecorder {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];

  constructor(private readonly api: HoverApi) {}

  get active(): boolean {
    return this.recorder !== null;
  }

  /** Starts recording. Resolves with an error message when it could not start. */
  async start(): Promise<string | null> {
    if (this.recorder) return null;
    const allowed = await this.api.startRecording();
    if (!allowed.ok) return allowed.message ?? 'The recording could not start.';
    try {
      this.stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false });
    } catch {
      await this.api.cancelRecording();
      return 'The screen could not be recorded.';
    }
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) ?? 'video/webm';
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream, { mimeType: type, videoBitsPerSecond: 6_000_000 });
    this.recorder.ondataavailable = (e) => e.data.size > 0 && this.chunks.push(e.data);
    this.recorder.start(1000);
    return null;
  }

  /** Stops and saves the recording. Resolves with what to tell the user. */
  async stop(): Promise<string> {
    const recorder = this.recorder;
    if (!recorder) return '';
    const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()));
    recorder.stop();
    await stopped;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.recorder = null;
    this.stream = null;
    const video = await new Blob(this.chunks, { type: 'video/webm' }).arrayBuffer();
    this.chunks = [];
    const saved = await this.api.saveRecording(video);
    return saved.message;
  }

  /** Stops without saving. */
  async discard(): Promise<void> {
    const recorder = this.recorder;
    this.recorder = null;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.chunks = [];
    await this.api.cancelRecording();
  }
}
