// The see-through window Hover draws its marks in. It sits over one display, takes no
// clicks or keys, and shows only what the bundled page draws from the marks it is sent.
import { BrowserWindow, ipcMain, screen } from 'electron';
import path from 'node:path';
import { coveredRects, type Mark } from '../shared/marks';

const sameRect = (a: Electron.Rectangle, b: Electron.Rectangle): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** How long the ring at a click stays. */
const FLASH_MS = 650;

export class MarkOverlay {
  private win: BrowserWindow | null = null;
  private ready = false;
  private shown: Mark[] = [];
  /** For each mark shown, its place in the list that was asked for. */
  private places: number[] = [];
  private hidden = true;
  /** A mark's own X only works where the window can hand clicks through and still see the pointer. */
  private readonly closable = process.platform === 'win32' || process.platform === 'darwin';

  /** onRemove is called with a mark's place in the list when the user closes that mark. */
  constructor(onRemove: (index: number) => void) {
    const mine = (e: Electron.IpcMainEvent): boolean => Boolean(this.win && !this.win.isDestroyed() && e.sender === this.win.webContents);
    ipcMain.on('hover:marks-interactive', (e, on: unknown) => {
      if (mine(e) && this.closable) this.win!.setIgnoreMouseEvents(on !== true, { forward: true });
    });
    ipcMain.on('hover:marks-remove', (e, index: unknown) => {
      if (!mine(e) || typeof index !== 'number' || !Number.isInteger(index)) return;
      const place = this.places[index];
      if (place !== undefined) onRemove(place);
    });
  }

  /** Shows these marks (desktop points) on the display the newest one is on. An empty list removes them. */
  show(marks: Mark[]): void {
    if (!marks.length) return this.clear();
    const newest = marks[marks.length - 1]!;
    const bounds = screen.getDisplayNearestPoint({ x: newest.x, y: newest.y }).bounds;
    const inside = (m: Mark): boolean => m.x >= bounds.x && m.x < bounds.x + bounds.width && m.y >= bounds.y && m.y < bounds.y + bounds.height;
    this.places = marks.map((_, i) => i).filter((i) => inside(marks[i]!));
    this.shown = this.places.map((i) => ({ ...marks[i]!, x: marks[i]!.x - bounds.x, y: marks[i]!.y - bounds.y }));
    const win = this.window();
    win.setBounds(bounds);
    // Where a window cannot be see-through (X11 without a compositor) only the marks themselves are kept.
    if (process.platform === 'linux') win.setShape(coveredRects(this.shown, bounds));
    this.hidden = false;
    this.send();
    win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
  }

  clear(): void {
    this.shown = [];
    this.places = [];
    this.hidden = true;
    if (!this.win || this.win.isDestroyed()) return;
    this.send();
    this.win.setIgnoreMouseEvents(true, this.closable ? { forward: true } : undefined);
    if (!this.pulse && !this.cursor) this.win.hide();
  }

  /**
   * Shows a ring for a moment at a point (desktop points): where Hover has just clicked.
   * Only where the window is left out of screenshots, so that Hover does not see its own ring.
   */
  flash(point: { x: number; y: number }): void {
    if (!this.closable) return;
    const bounds = this.hidden ? screen.getDisplayNearestPoint(point).bounds : this.window().getBounds();
    const win = this.window();
    if (this.hidden) win.setBounds(bounds);
    this.pulse = { x: Math.round(point.x - bounds.x), y: Math.round(point.y - bounds.y) };
    this.send();
    if (!win.isVisible()) {
      win.showInactive();
      win.setAlwaysOnTop(true, 'screen-saver');
    }
    clearTimeout(this.pulseTimer);
    this.pulseTimer = setTimeout(() => {
      this.pulse = null;
      if (!this.win || this.win.isDestroyed()) return;
      this.send();
      if (this.hidden && !this.cursor) this.win.hide();
    }, FLASH_MS);
  }

  /**
   * Shows Hover's own pointer at a point (desktop points), or takes it away with null.
   * Only where the window is left out of screenshots.
   */
  pointer(point: { x: number; y: number } | null): void {
    if (!this.closable) return;
    if (!point) {
      if (!this.cursor) return;
      this.cursor = null;
      if (!this.win || this.win.isDestroyed()) return;
      this.send();
      if (this.hidden && !this.pulse) this.win.hide();
      return;
    }
    const win = this.window();
    const alone = this.hidden && !this.pulse && !this.cursor;
    const display = screen.getDisplayNearestPoint(point).bounds;
    // With nothing else shown the window follows the pointer to its display.
    if (alone || (this.hidden && !this.pulse && !sameRect(win.getBounds(), display))) win.setBounds(display);
    const bounds = win.getBounds();
    this.cursor = { x: Math.round(point.x - bounds.x), y: Math.round(point.y - bounds.y) };
    this.send();
    if (!win.isVisible()) {
      win.showInactive();
      win.setAlwaysOnTop(true, 'screen-saver');
    }
  }

  private cursor: { x: number; y: number } | null = null;
  private pulse: { x: number; y: number } | null = null;
  private pulseTimer: ReturnType<typeof setTimeout> | undefined;

  /** How many marks are on screen now. */
  get count(): number {
    return this.hidden ? 0 : this.shown.length;
  }

  /** Keeps the marks out of screenshots and screen shares (macOS and Windows), or lets a recording show them. */
  setProtected(on: boolean): void {
    this.protect = on;
    if (this.win && !this.win.isDestroyed()) this.win.setContentProtection(on);
  }

  destroy(): void {
    clearTimeout(this.pulseTimer);
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }

  private protect = true;

  private send(): void {
    if (this.ready && this.win && !this.win.isDestroyed()) this.win.webContents.send('hover:marks', this.shown, this.closable, this.pulse, this.cursor);
  }

  private window(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    this.ready = false;
    const w = new BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      fullscreenable: false,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: path.join(__dirname, '..', 'overlay', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
      },
    });
    // Clicks and keys go straight through to the app underneath.
    w.setIgnoreMouseEvents(true, this.closable ? { forward: true } : undefined);
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    w.setContentProtection(this.protect);
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('did-finish-load', () => {
      this.ready = true;
      this.send();
    });
    void w.loadFile(path.join(__dirname, '..', 'overlay', 'overlay.html'));
    this.win = w;
    return w;
  }
}
