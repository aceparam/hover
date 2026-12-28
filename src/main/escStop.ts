/** Two presses within this long count as "stop". */
export const DOUBLE_PRESS_MS = 1000;

/** Tells a double press from single ones. */
export class DoublePress {
  private last = -Infinity;

  /** Records a press at this time; true when it completes a double press. */
  press(now: number): boolean {
    const double = now - this.last <= DOUBLE_PRESS_MS;
    // A third press starts over, so that three quick presses are one stop, not two.
    this.last = double ? -Infinity : now;
    return double;
  }
}
