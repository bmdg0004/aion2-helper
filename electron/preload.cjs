// 웹앱에서 쓸 수 있는 PC 프로그램 기능만 골라서 연다
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('aion2Desktop', {
  listSources: () => ipcRenderer.invoke('sources:list'),
  chooseSource: (id) => ipcRenderer.invoke('sources:choose', id),
  setHotkeys: (accels) => ipcRenderer.invoke('hotkeys:set', accels),
  clearHotkeys: () => ipcRenderer.invoke('hotkeys:clear'),
  getVersion: () => ipcRenderer.invoke('app:version'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: (cb) => {
    const h = (_e, s) => cb(s);
    ipcRenderer.on('update', h);
    return () => ipcRenderer.removeListener('update', h);
  },
  onHotkey: (cb) => {
    const h = (_e, i) => cb(i);
    ipcRenderer.on('hotkey', h);
    return () => ipcRenderer.removeListener('hotkey', h);
  },
});
