const { app, BrowserWindow, ipcMain, shell, protocol, session, dialog } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const { desktopAppId } = require('./package.json')

const DIST = app.isPackaged
  ? path.join(process.resourcesPath, 'dist')
  : path.join(__dirname, '..', 'dist')
const DEV_URL = 'http://localhost:1420'
const APP_URL = process.env.ELECTRON_DEV && !app.isPackaged ? DEV_URL : 'app://bundle'

function isAppUrl(url) {
  return url === APP_URL || url?.startsWith(APP_URL + '/')
}

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mid': 'audio/midi',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.f32': 'application/octet-stream',
  '.i32': 'application/octet-stream',
  '.webmanifest': 'application/manifest+json',
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
])

function registerAppProtocol() {
  protocol.handle('app', (request) => {
    const { pathname } = new URL(request.url)
    const rel = decodeURIComponent(pathname).replace(/^\/+/, '')
    let filePath = path.normalize(path.join(DIST, rel || 'index.html'))
    if (!filePath.startsWith(DIST)) {
      return new Response('Forbidden', { status: 403 })
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(DIST, 'index.html')
    }
    const ext = path.extname(filePath).toLowerCase()
    return new Response(fs.readFileSync(filePath), {
      headers: { 'content-type': MIME[ext] ?? 'application/octet-stream' },
    })
  })
}

function configureYouTubeEmbedReferer() {
  if (!app.isPackaged || typeof desktopAppId !== 'string' || !/^[a-z\d]+(?:[.-][a-z\d]+)*$/i.test(desktopAppId)) return

  session.defaultSession.webRequest.onBeforeSendHeaders({
    urls: ['https://www.youtube-nocookie.com/embed/*'],
    types: ['subFrame'],
  }, (details, callback) => {
    const frame = details.frame
    const webContents = details.webContents
    if (!frame?.parent || frame.parent !== frame.top || !webContents || webContents.isDestroyed() || !isAppUrl(webContents.getURL()) || !isAppUrl(frame.parent.url)) {
      callback({})
      return
    }

    const headers = details.requestHeaders
    const refererKey = Object.keys(headers).find(key => key.toLowerCase() === 'referer') ?? 'Referer'
    if (headers[refererKey]?.trim()) {
      callback({})
      return
    }
    callback({ requestHeaders: { ...headers, [refererKey]: `https://${desktopAppId}/` } })
  })
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    title: 'PianoGame',
    backgroundColor: '#202020',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  win.webContents.on('console-message', (_event, ...args) => {
    console.log('[renderer]', ...args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : a)))
  })
  win.webContents.on('did-fail-load', (_event, code, desc, url) => {
    console.error('[did-fail-load]', code, desc, url)
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    console.error('[render-process-gone]', details)
  })
  win.webContents.on('preload-error', (_event, path, error) => {
    console.error('[preload-error]', path, error)
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault()
      if (/^https?:/i.test(url)) shell.openExternal(url)
    }
  })

  win.loadURL(APP_URL + '/index.html')
  return win
}

const SUPPORTED_SONG_EXT = /\.(mid|midi|rmi|rmid|musicxml|xml|mxl)$/i

function approvedFoldersFile() {
  return path.join(app.getPath('userData'), 'approved-folders.json')
}

function loadApprovedFolders() {
  try {
    const file = approvedFoldersFile()
    if (!fs.existsSync(file)) return new Set()
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(raw)) return new Set()
    return new Set(raw.filter(entry => typeof entry === 'string' && entry.length > 0))
  } catch {
    return new Set()
  }
}

function saveApprovedFolders(set) {
  try {
    const file = approvedFoldersFile()
    fs.writeFileSync(file, JSON.stringify([...set], null, 2), 'utf8')
  } catch (error) {
    console.warn('[folders] Cannot persist approved folders:', error)
  }
}

async function scanSongFolder(rootDir) {
  const files = []
  let rootStat
  try {
    rootStat = await fs.promises.stat(rootDir)
  } catch {
    return null
  }
  if (!rootStat.isDirectory()) return null

  async function walk(currentDir) {
    let entries
    try {
      entries = await fs.promises.readdir(currentDir, { withFileTypes: true })
    } catch (error) {
      console.warn('[folders] Cannot read directory:', currentDir, error)
      return
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const fullPath = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        await walk(fullPath)
      } else if (entry.isFile() && SUPPORTED_SONG_EXT.test(entry.name)) {
        try {
          const data = await fs.promises.readFile(fullPath)
          files.push({ name: entry.name, data: new Uint8Array(data) })
        } catch (error) {
          console.warn('[folders] Cannot read song file:', fullPath, error)
        }
      }
    }
  }

  await walk(rootDir)
  return { name: path.basename(rootDir) || rootDir, folderPath: rootDir, files }
}

function isTrustedFolderIpcSender(event) {
  const senderUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || ''
  return isAppUrl(senderUrl)
}

function configureFolderIpc() {
  if (typeof ipcMain.handle !== 'function' || !dialog?.showOpenDialog || typeof app.getPath !== 'function') return
  const approvedFolders = loadApprovedFolders()

  ipcMain.handle('pick-song-folder', async (event) => {
    if (!isTrustedFolderIpcSender(event)) return null
    const owner = BrowserWindow.getAllWindows()[0]
    const options = { properties: ['openDirectory'] }
    const result = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths?.length) return null
    const selected = path.resolve(result.filePaths[0])
    approvedFolders.add(selected)
    saveApprovedFolders(approvedFolders)
    return scanSongFolder(selected)
  })

  ipcMain.handle('rescan-song-folder', async (event, folderPath) => {
    if (!isTrustedFolderIpcSender(event)) return null
    if (typeof folderPath !== 'string' || !folderPath) return null
    const resolved = path.resolve(folderPath)
    if (!approvedFolders.has(resolved)) return null
    return scanSongFolder(resolved)
  })

  ipcMain.handle('remove-approved-folder', async (event, folderPath) => {
    if (!isTrustedFolderIpcSender(event)) return false
    if (typeof folderPath !== 'string' || !folderPath) return false
    const resolved = path.resolve(folderPath)
    const deleted = approvedFolders.delete(resolved)
    if (deleted) saveApprovedFolders(approvedFolders)
    return deleted
  })
}

ipcMain.on('exit-app', () => app.quit())
ipcMain.on('open-url', (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url)
})

app.whenReady().then(() => {
  registerAppProtocol()
  const permissions = new Set(['midi', 'midiSysex', 'fullscreen', 'media'])
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const allowedOrigin = isAppUrl(wc.getURL()) && isAppUrl(details.requestingUrl)
    if (!allowedOrigin || !permissions.has(permission)) {
      callback(false)
      return
    }
    if (permission === 'media') {
      const audioOnly = !Array.isArray(details.mediaTypes) || details.mediaTypes.every(t => t === 'audio')
      callback(audioOnly)
      return
    }
    callback(true)
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin, details) => {
    if (!permissions.has(permission) || !isAppUrl(origin)) return false
    if (permission === 'media') {
      return !details?.mediaType || details.mediaType === 'audio'
    }
    return true
  })
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders }
    if (details.url.startsWith('https://scorelibrary.manh9011.qzz.io/')) {
      headers['Access-Control-Allow-Origin'] = ['*']
    }
    callback({ responseHeaders: headers })
  })
  configureYouTubeEmbedReferer()
  configureFolderIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
