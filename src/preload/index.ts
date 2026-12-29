import { contextBridge, ipcRenderer } from 'electron';
import type { HoverApi, ChatEvent, LiveEvent, Settings, UpdateNotice } from '../shared/types';

const invoke = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(`hover:${channel}`, ...args);

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(`hover:${channel}`, listener);
  return () => ipcRenderer.removeListener(`hover:${channel}`, listener);
}

const api: HoverApi = {
  getState: invoke('getState'),
  updateSettings: invoke('updateSettings'),
  listModels: invoke('listModels'),
  setApiKey: invoke('setApiKey'),
  setCustomServer: invoke('setCustomServer'),
  localModels: invoke('localModels'),
  setUpLocalModel: invoke('setUpLocalModel'),
  cancelLocalModel: invoke('cancelLocalModel'),
  installOllama: invoke('installOllama'),
  signInOpenAI: invoke('signInOpenAI'),
  cancelSignIn: invoke('cancelSignIn'),
  disconnect: invoke('disconnect'),
  send: invoke('send'),
  prepare: invoke('prepare'),
  stop: invoke('stop'),
  clearMarks: invoke('clearMarks'),
  newChat: invoke('newChat'),
  resolveApproval: invoke('resolveApproval'),
  getPermissions: invoke('getPermissions'),
  requestPermission: invoke('requestPermission'),
  requestMicrophone: invoke('requestMicrophone'),
  openExternal: invoke('openExternal'),
  showLog: invoke('showLog'),
  saveLog: invoke('saveLog'),
  runSelfTest: invoke('runSelfTest'),
  stopSelfTest: invoke('stopSelfTest'),
  chooseReportFolder: invoke('chooseReportFolder'),
  startRecording: invoke('startRecording'),
  saveRecording: invoke('saveRecording'),
  cancelRecording: invoke('cancelRecording'),
  runDemo: invoke('runDemo'),
  hide: invoke('hide'),
  layout: invoke('layout'),
  quit: invoke('quit'),
  onChatEvent: (cb) => subscribe<ChatEvent>('chat', cb),
  onShown: (cb) => subscribe<void>('shown', cb),
  onSettings: (cb) => subscribe<Settings>('settings', cb),
  setLive: invoke('setLive'),
  liveAudio: (pcm) => ipcRenderer.send('hover:liveAudio', pcm),
  onLive: (cb) => subscribe<LiveEvent>('live', cb),
  onUpdate: (cb) => subscribe<UpdateNotice | null>('update', cb),
};

contextBridge.exposeInMainWorld('hover', api);
