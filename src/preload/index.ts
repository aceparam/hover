import { contextBridge, ipcRenderer } from 'electron';
import type { AloftApi, ChatEvent } from '../shared/types';

const invoke = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(`aloft:${channel}`, ...args);

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(`aloft:${channel}`, listener);
  return () => ipcRenderer.removeListener(`aloft:${channel}`, listener);
}

const api: AloftApi = {
  getState: invoke('getState'),
  updateSettings: invoke('updateSettings'),
  listModels: invoke('listModels'),
  setApiKey: invoke('setApiKey'),
  signInOpenAI: invoke('signInOpenAI'),
  cancelSignIn: invoke('cancelSignIn'),
  disconnect: invoke('disconnect'),
  send: invoke('send'),
  stop: invoke('stop'),
  newChat: invoke('newChat'),
  resolveApproval: invoke('resolveApproval'),
  getPermissions: invoke('getPermissions'),
  requestPermission: invoke('requestPermission'),
  openExternal: invoke('openExternal'),
  hide: invoke('hide'),
  quit: invoke('quit'),
  onChatEvent: (cb) => subscribe<ChatEvent>('chat', cb),
  onShown: (cb) => subscribe<void>('shown', cb),
};

contextBridge.exposeInMainWorld('aloft', api);
