import fs from 'node:fs';
import path from 'node:path';

/**
 * An optional log for bug reports, off unless the user turns it on. It records
 * what Hover did and what went wrong: versions, which tool ran, whether it
 * worked, and error messages. It never records what the user or the model
 * said, what was typed, key presses, click positions or screenshots.
 *
 * The file stays on the user's computer. Hover never sends it anywhere; the
 * user attaches it to a bug report themselves if they choose to.
 */
type Value = string | number | boolean | null | undefined;

const MAX_BYTES = 1024 * 1024;
const MAX_VALUE = 300;

export class Diagnostics {
  readonly file: string;

  constructor(
    dir: string,
    private readonly enabled: () => boolean,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.file = path.join(dir, 'hover-diagnostics.log');
  }

  /** Writes one line, if the user has turned the log on. Never throws. */
  log(event: string, data: Record<string, Value> = {}): void {
    if (!this.enabled()) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      this.rotate();
      fs.appendFileSync(this.file, `${this.now().toISOString()} ${clean(event)}${fields(data)}\n`);
    } catch {
      // A log that cannot be written must not break the app.
    }
  }

  /** Makes sure the file exists, so it can be shown in the file manager. */
  touch(): string {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      if (!fs.existsSync(this.file)) fs.writeFileSync(this.file, '');
    } catch {
      // Shown as missing by the file manager instead.
    }
    return this.file;
  }

  /**
   * Copies the log (with the previous file before it, when there is one) into a folder, named with the
   * time, so the user can attach it to a bug report. Null when there is nothing to copy.
   */
  saveCopy(folder: string): string | null {
    try {
      const parts = [`${this.file}.1`, this.file].filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, 'utf8'));
      if (!parts.join('').trim()) return null;
      const stamp = this.now().toISOString().replace(/[:.]/g, '-');
      const target = path.join(folder, `hover-diagnostics-${stamp}.log`);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(target, parts.join(''));
      return target;
    } catch {
      return null;
    }
  }

  /** Keeps one previous file, so the log never grows past about 2 MB. */
  private rotate(): void {
    let size = 0;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      return;
    }
    if (size >= MAX_BYTES) fs.renameSync(this.file, `${this.file}.1`);
  }
}

/** One line per entry: control characters would let a value fake further entries. */
function clean(text: string): string {
  const flat = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
  return flat.length > MAX_VALUE ? `${flat.slice(0, MAX_VALUE)}…` : flat;
}

function fields(data: Record<string, Value>): string {
  let out = '';
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null || value === '') continue;
    out += ` ${clean(key)}=${JSON.stringify(typeof value === 'string' ? clean(value) : value)}`;
  }
  return out;
}
