import { contextBridge, ipcRenderer } from 'electron';
import type { Mark } from '../shared/marks';

// The overlay page can only be told what to draw. It can ask for nothing.
contextBridge.exposeInMainWorld('hoverMarks', {
  onMarks: (cb: (marks: Mark[]) => void): void => {
    ipcRenderer.on('hover:marks', (_e, marks: Mark[]) => cb(marks));
  },
});
