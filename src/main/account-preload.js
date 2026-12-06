'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('accountAPI', {
    locale: process.argv.find(arg => arg.startsWith('--aiui-locale='))?.slice('--aiui-locale='.length) || 'en',
    onLocale: callback => ipcRenderer.on('locale:changed', (_event, locale) => callback(locale)),
    status: () => ipcRenderer.invoke('cloud:status'),
    profile: (action, value) => ipcRenderer.invoke('cloud:profile', action, value),
    appearance: () => ipcRenderer.invoke('appearance:get'),
    onStatus: callback => ipcRenderer.on('cloud:state-changed', (_event, status) => callback(status)),
    onAppearance: callback => ipcRenderer.on('appearance:changed', (_event, appearance) => callback(appearance))
});
