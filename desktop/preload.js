const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('easyvoiceDesktop', {
  getVersion: () => ipcRenderer.invoke('desktop:getVersion'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  installUpdate: (version) => ipcRenderer.invoke('updater:install', version),
  onUpdateProgress: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('updater:progress', listener)
    return () => ipcRenderer.removeListener('updater:progress', listener)
  },
})
