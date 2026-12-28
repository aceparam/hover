import { contextBridge, ipcRenderer } from 'electron';
import type { Mark } from '../shared/marks';

// The overlay page is told what to draw. All it can ask for is to take the pointer while it is
// over a close button, and to have one mark removed.
contextBridge.exposeInMainWorld('hoverMarks', {
  onMarks: (cb: (marks: Mark[], closable: boolean, pulse: { x: number; y: number } | null, cursor: { x: number; y: number } | null) => void): void => {
    ipcRenderer.on('hover:marks', (_e, marks: Mark[], closable: boolean, pulse: { x: number; y: number } | null, cursor: { x: number; y: number } | null) => cb(marks, closable, pulse ?? null, cursor ?? null));
  },
  interactive: (on: boolean): void => ipcRenderer.send('hover:marks-interactive', on === true),
  remove: (index: number): void => ipcRenderer.send('hover:marks-remove', index),
});
