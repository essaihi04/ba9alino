const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('coffre', {
  state: () => ipcRenderer.invoke('coffre:state'),
  openFolder: () => ipcRenderer.invoke('coffre:openFolder'),
  setKey: (key) => ipcRenderer.invoke('coffre:setKey', key),
  forgetKey: () => ipcRenderer.invoke('coffre:forgetKey'),
  download: () => ipcRenderer.invoke('coffre:download'),
  onProgress: (cb) => ipcRenderer.on('coffre:progress', (_e, pct) => cb(pct))
})
