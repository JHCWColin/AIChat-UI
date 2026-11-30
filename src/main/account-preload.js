'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('accountAPI', {
    status: () => ipcRenderer.invoke('cloud:status'),
    profile: (action, value) => ipcRenderer.invoke('cloud:profile', action, value),
    appearance: () => ipcRenderer.invoke('appearance:get'),
    onStatus: callback => ipcRenderer.on('cloud:state-changed', (_event, status) => callback(status)),
    onAppearance: callback => ipcRenderer.on('appearance:changed', (_event, appearance) => callback(appearance))
});
