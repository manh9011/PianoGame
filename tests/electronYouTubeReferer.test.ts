import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

const dirName = join(process.cwd(), 'src-electron')
const source = readFileSync('src-electron/main.cjs', 'utf8')

function runMain({ packaged = true, appId = 'com.pianogame.electron' } = {}) {
  let refererHandler
  let refererFilter
  const window = {
    webContents: {
      getURL: () => 'app://bundle/index.html',
      setWindowOpenHandler() {},
      on() {},
    },
    loadURL() {},
  }
  const app = {
    isPackaged: packaged,
    whenReady: () => ({ then: callback => callback() }),
    quit() {},
    on() {},
  }
  const defaultSession = {
    webRequest: {
      onHeadersReceived() {},
      onBeforeSendHeaders(filter, listener) {
        refererFilter = filter
        refererHandler = listener
      },
    },
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
  }
  class BrowserWindow {
    static getAllWindows() { return [window] }
    constructor() { return window }
  }
  const electron = {
    app,
    BrowserWindow,
    ipcMain: { on() {} },
    shell: { openExternal() {} },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    session: { defaultSession },
  }
  const module = { exports: {} }
  const requireMock = name => {
    if (name === 'electron') return electron
    if (name === 'node:path') return { join, normalize: (...parts) => parts.join('/'), extname: () => '.html' }
    if (name === 'node:fs') return { existsSync: () => true, statSync: () => ({ isDirectory: () => false }), readFileSync: () => Buffer.from('') }
    if (name === './package.json') return { desktopAppId: appId }
    throw new Error(`Unexpected require: ${name}`)
  }
  const context = { module, exports: module.exports, require: requireMock, process: { env: {}, resourcesPath: '/resources' }, __dirname: dirName, URL, Response, Buffer, console }
  runInNewContext(source, context, { filename: 'main.cjs' })
  return { filter: refererFilter, handler: refererHandler }
}

test('packaged YouTube request gets Windows app identity only on a direct app iframe', () => {
  const { filter, handler } = runMain()
  assert.equal(filter.urls[0], 'https://www.youtube-nocookie.com/embed/*')
  assert.deepEqual([...filter.types], ['subFrame'])
  const callbackResult = request => {
    let value
    handler(request, result => { value = result })
    return value
  }
  const direct = {
    url: 'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1',
    resourceType: 'subFrame',
    frame: { parent: { url: 'app://bundle/index.html' }, top: null },
    webContents: { isDestroyed: () => false, getURL: () => 'app://bundle/index.html' },
    requestHeaders: { Accept: 'text/html' },
  }
  direct.frame.top = direct.frame.parent
  assert.equal(callbackResult(direct).requestHeaders.Referer, 'https://com.pianogame.electron/')

  direct.requestHeaders.referer = 'https://existing.example/page'
  assert.equal(callbackResult(direct).requestHeaders, undefined)
  assert.equal(direct.requestHeaders.referer, 'https://existing.example/page')

  direct.requestHeaders.referer = ''
  const blankReferer = callbackResult(direct)
  assert.equal(blankReferer.requestHeaders.referer, 'https://com.pianogame.electron/')
  assert.equal(Object.keys(blankReferer.requestHeaders).filter(key => key.toLowerCase() === 'referer').length, 1)

  direct.frame.parent = { url: 'app://bundle/outer' }
  assert.equal(callbackResult(direct).requestHeaders, undefined)
  direct.frame.parent = direct.frame.top
  direct.webContents.getURL = () => 'https://external.example/'
  assert.equal(callbackResult(direct).requestHeaders, undefined)
})

test('does not install the Referer hook for unpackaged development or missing app identity', () => {
  assert.equal(runMain({ packaged: false }).handler, undefined)
  assert.equal(runMain({ appId: '' }).handler, undefined)
})
