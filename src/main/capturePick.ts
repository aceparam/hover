/**
 * Windows has two ways to take a screenshot: Electron's desktopCapturer and the
 * input helper's straight copy from the screen. Which is quicker depends on the
 * computer: on some desktopCapturer takes seconds, on others a few dozen
 * milliseconds while the copy takes a hundred. Hover starts with Electron's,
 * switches to the copy when Electron's is slow, and from then on uses whichever
 * has been quicker, so a computer never gets slower screenshots than before.
 */
export type CaptureMethod = 'quick' | 'electron';

export class CapturePicker {
  private avg: Record<CaptureMethod, number | undefined> = { quick: undefined, electron: undefined };
  private samples: Record<CaptureMethod, number> = { quick: 0, electron: 0 };
  private sinceRetry = 0;
  private quickBroken = false;

  /**
   * @param slowMs an Electron screenshot slower than this is worth trying the copy for
   * @param retryEvery how often the slower way is tried again while the two are close
   */
  constructor(
    private readonly slowMs = 300,
    private readonly retryEvery = 40,
  ) {}

  pick(): CaptureMethod {
    const e = this.avg.electron;
    const q = this.avg.quick;
    if (this.quickBroken || e === undefined) return 'electron';
    // The first copy starts the helper's capture code and is slow, so it gets a second try before it is judged.
    if (this.samples.quick === 1) return 'quick';
    if (q === undefined) return e > this.slowMs ? 'quick' : 'electron';
    const faster: CaptureMethod = q <= e ? 'quick' : 'electron';
    const slower = faster === 'quick' ? e : q;
    // Try the slower way now and then, but only when the two are close enough for that to matter.
    if (slower < 3 * Math.min(q, e) && ++this.sinceRetry >= this.retryEvery) {
      this.sinceRetry = 0;
      return faster === 'quick' ? 'electron' : 'quick';
    }
    return faster;
  }

  record(method: CaptureMethod, ms: number): void {
    const n = this.samples[method]++;
    const prev = this.avg[method];
    // The copy's first, warm-up time is replaced by its second rather than averaged in.
    this.avg[method] = prev === undefined || (method === 'quick' && n === 1) ? ms : 0.7 * prev + 0.3 * ms;
  }

  /** The copy could not be made on this computer: use Electron's from now on. */
  fail(method: CaptureMethod): void {
    if (method === 'quick') this.quickBroken = true;
  }

  averages(): Record<CaptureMethod, number | undefined> {
    return { ...this.avg };
  }
}
