const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pianogameDesktop', {
  platform: 'electron',
  exitApp: () => ipcRenderer.send('exit-app'),
  openUrl: (url) => ipcRenderer.send('open-url', url),
  pickSongFolder: () => ipcRenderer.invoke('pick-song-folder'),
  rescanSongFolder: (folderPath) => ipcRenderer.invoke('rescan-song-folder', folderPath),
  removeApprovedFolder: (folderPath) => ipcRenderer.invoke('remove-approved-folder', folderPath),
})
