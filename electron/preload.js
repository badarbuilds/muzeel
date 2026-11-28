'use strict';

// Muzeel preload — the only bridge between the renderer and the main
// process. Exposes exactly the CONTRACT.md API as window.skillstudio.

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const listener = (_event, payload) => {
    try { cb(payload); } catch { /* renderer errors stay in the renderer */ }
  };
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('skillstudio', {
  getState: () => ipcRenderer.invoke('skillstudio:getState'),
  connectLogin: () => ipcRenderer.invoke('skillstudio:connectLogin'),
  checkConnection: () => ipcRenderer.invoke('skillstudio:checkConnection'),
  addCookies: (text) => ipcRenderer.invoke('skillstudio:addCookies', text),
  disconnect: () => ipcRenderer.invoke('skillstudio:disconnect'),
  createJob: (input) => ipcRenderer.invoke('skillstudio:createJob', input),
  listJobs: () => ipcRenderer.invoke('skillstudio:listJobs'),
  cancelJob: (id) => ipcRenderer.invoke('skillstudio:cancelJob', id),
  jobsRetry: (id) => ipcRenderer.invoke('skillstudio:jobsRetry', id),
  jobsRemove: (id) => ipcRenderer.invoke('skillstudio:jobsRemove', id),
  listVideos: () => ipcRenderer.invoke('skillstudio:listVideos'),
  deleteVideo: (id) => ipcRenderer.invoke('skillstudio:deleteVideo', id),
  downloadVideo: (id) => ipcRenderer.invoke('skillstudio:downloadVideo', id),
  openVideoFolder: (id) => ipcRenderer.invoke('skillstudio:openVideoFolder', id),
  getSettings: () => ipcRenderer.invoke('skillstudio:getSettings'),
  saveSettings: (partial) => ipcRenderer.invoke('skillstudio:saveSettings', partial),
  skillsList: () => ipcRenderer.invoke('skillstudio:skillsList'),
  skillsSetup: (arg) => ipcRenderer.invoke('skillstudio:skillsSetup', arg),
  onSkillsProgress: (cb) => subscribe('skillstudio:skillsProgress', cb),
  onLoginFinished: (cb) => subscribe('skillstudio:loginFinished', cb),
  updatesCheck: () => ipcRenderer.invoke('skillstudio:updatesCheck'),
  updatesDownload: () => ipcRenderer.invoke('skillstudio:updatesDownload'),
  updatesInstall: () => ipcRenderer.invoke('skillstudio:updatesInstall'),
  onUpdatesStatus: (cb) => subscribe('skillstudio:updatesStatus', cb),
  getAssetsBase: () => ipcRenderer.invoke('skillstudio:assetsBase'),
  accountsList: () => ipcRenderer.invoke('skillstudio:accountsList'),
  accountsConnectLogin: () => ipcRenderer.invoke('skillstudio:accountsConnectLogin'),
  accountsConnectCookies: (text) => ipcRenderer.invoke('skillstudio:accountsConnectCookies', text),
  accountsRemove: (id) => ipcRenderer.invoke('skillstudio:accountsRemove', id),
  accountsCheck: (id) => ipcRenderer.invoke('skillstudio:accountsCheck', id),
  onJobUpdate: (cb) => subscribe('skillstudio:jobUpdate', cb),
  onStatus: (cb) => subscribe('skillstudio:status', cb),
});
