const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('easyvoiceDesktop', {
  getVersion: () => ipcRenderer.invoke('desktop:getVersion'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  installUpdate: (version) => ipcRenderer.invoke('updater:install', version),
  revealAudio: (fileName) => ipcRenderer.invoke('audio:reveal', fileName),
  openAudioDir: () => ipcRenderer.invoke('audio:openDir'),
  openDownloadDir: () => ipcRenderer.invoke('downloads:openDir'),
  onUpdateProgress: (callback) => {
    const listener = (_event, data) => callback(data)
    ipcRenderer.on('updater:progress', listener)
    return () => ipcRenderer.removeListener('updater:progress', listener)
  },
})
