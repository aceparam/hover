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
  /** Copies that failed in a row, and how many screenshots to take Electron's way before trying the copy again. */
  private quickFailures = 0;
  private quickPause = 0;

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
    if (this.quickPause > 0) {
      this.quickPause--;
      return 'electron';
    }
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
    if (method === 'quick') this.quickFailures = 0;
    const n = this.samples[method]++;
    const prev = this.avg[method];
    // The copy's first, warm-up time is replaced by its second rather than averaged in.
    this.avg[method] = prev === undefined || (method === 'quick' && n === 1) ? ms : 0.7 * prev + 0.3 * ms;
  }

  /**
   * The copy could not be made. Often that passes (the helper was busy, or is
   * starting again), so it is tried again after a couple of screenshots; only
   * when it keeps failing is Electron's way used from then on.
   */
  fail(method: CaptureMethod): void {
    if (method !== 'quick') return;
    if (++this.quickFailures >= 3) this.quickBroken = true;
    else this.quickPause = 2;
  }

  /**
   * Starts from what an earlier run of Hover measured on this computer, so the
   * first screenshot after starting is already taken the quicker way. If the
   * copy no longer works here, the usual fallback applies.
   */
  seed(avg: Partial<Record<CaptureMethod, unknown>>): void {
    const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 60_000;
    if (!ok(avg.quick) || !ok(avg.electron) || this.samples.quick || this.samples.electron) return;
    this.avg = { quick: avg.quick, electron: avg.electron };
    // Counted as measured, so the first copy of this run is averaged in rather than treated as the very first.
    this.samples = { quick: 2, electron: 1 };
  }

  averages(): Record<CaptureMethod, number | undefined> {
    return { ...this.avg };
  }
}
