import { type BrowserWindow, desktopCapturer, screen, systemPreferences } from 'electron';
import { fitSize, type ScreenFrame } from './actions/geometry';
import { type ImageData, UserFacingError } from './providers/types';

export interface Capture {
  image: ImageData;
  frame: ScreenFrame;
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Captures the display the cursor is on, already scaled to the size sent to the
 * model. Hover's own window is excluded: on macOS and Windows through content
 * protection, on Linux by hiding it for the moment of the capture.
 */
export async function captureScreen(win: BrowserWindow | null): Promise<Capture> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const size = fitSize(Math.round(display.size.width * display.scaleFactor), Math.round(display.size.height * display.scaleFactor));

  const hideForCapture = process.platform === 'linux' && win !== null && !win.isDestroyed() && win.isVisible();
  if (hideForCapture) {
    win.hide();
    await delay(150);
  }
  let sources: Electron.DesktopCapturerSource[];
  try {
    sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  } catch {
    throw new UserFacingError(screenPermissionHelp());
  } finally {
    if (hideForCapture && !win.isDestroyed()) win.showInactive();
  }

  const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
  const thumb = source?.thumbnail;
  if (!thumb || thumb.isEmpty()) throw new UserFacingError(screenPermissionHelp());
  const actual = thumb.getSize();
  return {
    image: { mediaType: 'image/jpeg', base64: thumb.toJPEG(80).toString('base64') },
    frame: { image: actual, bounds: display.bounds },
  };
}

function screenPermissionHelp(): string {
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
    return 'Hover cannot see the screen yet. Allow it in System Settings → Privacy & Security → Screen & System Audio Recording, then try again.';
  }
  return 'Hover could not capture the screen.';
}
