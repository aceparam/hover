// The see-through window Hover draws its marks in. It sits over one display, takes no
// clicks or keys, and shows only what the bundled page draws from the marks it is sent.
import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { coveredRects, type Mark } from '../shared/marks';

export class MarkOverlay {
  private win: BrowserWindow | null = null;
  private ready = false;
  private shown: Mark[] = [];
  private hidden = true;

  /** Shows these marks (desktop points) on the display the newest one is on. An empty list removes them. */
  show(marks: Mark[]): void {
    if (!marks.length) return this.clear();
    const newest = marks[marks.length - 1]!;
    const bounds = screen.getDisplayNearestPoint({ x: newest.x, y: newest.y }).bounds;
    const inside = (m: Mark): boolean => m.x >= bounds.x && m.x < bounds.x + bounds.width && m.y >= bounds.y && m.y < bounds.y + bounds.height;
    this.shown = marks.filter(inside).map((m) => ({ ...m, x: m.x - bounds.x, y: m.y - bounds.y }));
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
    this.hidden = true;
    if (!this.win || this.win.isDestroyed()) return;
    this.send();
    this.win.hide();
  }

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
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }

  private protect = true;

  private send(): void {
    if (this.ready && this.win && !this.win.isDestroyed()) this.win.webContents.send('hover:marks', this.shown);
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
    w.setIgnoreMouseEvents(true);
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
