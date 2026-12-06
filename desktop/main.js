const { app, BrowserWindow, Menu, dialog, shell, session, utilityProcess } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const net = require('node:net')
const http = require('node:http')
const dotenv = require('dotenv')

// All runtime data stays inside the installation directory (never %APPDATA%).
const APP_DIR = path.join(__dirname, 'app')
const APP_ROOT = app.isPackaged ? path.dirname(process.execPath) : __dirname
const DATA_DIR = path.join(APP_ROOT, 'data')
const USER_DATA_DIR = path.join(DATA_DIR, 'userData')
const AUDIO_DIR = path.join(DATA_DIR, 'audio')
const DOWNLOAD_DIR = path.join(DATA_DIR, 'downloads')
const ENV_FILE = path.join(DATA_DIR, '.env')

fs.mkdirSync(USER_DATA_DIR, { recursive: true })
app.setPath('userData', USER_DATA_DIR)
app.setPath('sessionData', USER_DATA_DIR)
app.setPath('crashDumps', path.join(DATA_DIR, 'crashDumps'))
app.setPath('logs', path.join(DATA_DIR, 'logs'))

let backend = null
let mainWindow = null
let backendPort = null
let quitting = false

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  const probe = path.join(DATA_DIR, `.write-test-${process.pid}`)
  fs.writeFileSync(probe, 'ok')
  fs.unlinkSync(probe)
}

function readUserEnv() {
  if (!fs.existsSync(ENV_FILE)) return {}
  try {
    return dotenv.parse(fs.readFileSync(ENV_FILE))
  } catch (err) {
    console.warn(`Cannot read ${ENV_FILE}: ${err.message}`)
    return {}
  }
}

function resolveFfmpeg() {
  const bundled = path.join(APP_DIR, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  if (fs.existsSync(bundled)) return bundled
  try {
    const p = require('ffmpeg-static')
    return typeof p === 'string' && fs.existsSync(p) ? p : null
  } catch {
    return null
  }
}

function startBackend(port, userEnv) {
  const entry = path.join(APP_DIR, 'dist', 'server.js')
  if (!fs.existsSync(entry)) {
    throw new Error(`Backend entry not found: ${entry}. Run "node scripts/prepare.mjs" first.`)
  }

  const env = {
    ...process.env,
    ...userEnv,
    PORT: String(port),
    HOST: '127.0.0.1',
    NODE_ENV: 'production',
    AUDIO_DIR,
    PUBLIC_DIR: path.join(APP_DIR, 'public'),
  }

  const ffmpegPath = resolveFfmpeg()
  if (ffmpegPath) env.FFMPEG_PATH = ffmpegPath

  const child = utilityProcess.fork(entry, [], {
    cwd: DATA_DIR,
    env,
    stdio: 'pipe',
  })

  child.stdout?.on('data', (data) => process.stdout.write(`[backend] ${data}`))
  child.stderr?.on('data', (data) => process.stderr.write(`[backend] ${data}`))
  child.on('exit', (code) => {
    if (quitting) return
    dialog.showErrorBox('EasyVoice', `Backend process exited unexpectedly (code ${code}).`)
    app.quit()
  })

  return child
}

function waitForBackend(port, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(
        { host: '127.0.0.1', port, path: '/api/health', timeout: 1500 },
        (res) => {
          res.resume()
          if (res.statusCode === 200) {
            resolve()
          } else {
            retry()
          }
        }
      )
      req.on('error', retry)
      req.on('timeout', () => {
        req.destroy()
        retry()
      })

      function retry() {
        if (Date.now() > deadline) {
          reject(new Error('Backend did not become healthy in time.'))
        } else {
          setTimeout(attempt, 300)
        }
      }
    }
    attempt()
  })
}

function uniqueSavePath(fileName) {
  const safe = path.basename(fileName || 'download')
  const ext = path.extname(safe)
  const base = path.basename(safe, ext)
  let candidate = path.join(DOWNLOAD_DIR, safe)
  let index = 1
  while (fs.existsSync(candidate)) {
    candidate = path.join(DOWNLOAD_DIR, `${base} (${index})${ext}`)
    index += 1
  }
  return candidate
}

function setupDownloads() {
  session.defaultSession.on('will-download', (_event, item) => {
    fs.mkdirSync(DOWNLOAD_DIR, { recursive: true })
    item.setSavePath(uniqueSavePath(item.getFilename()))
  })
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: 'EasyVoice',
    backgroundColor: '#0f172a',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow.show())

  const downloadPrefix = `http://127.0.0.1:${port}/api/v1/tts/download/`
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(downloadPrefix)) {
      mainWindow.webContents.downloadURL(url)
      return { action: 'deny' }
    }
    shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`http://127.0.0.1:${port}`)) {
      event.preventDefault()
      shell.openExternal(url)
    }
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  mainWindow.loadURL(`http://127.0.0.1:${port}/`)
  if (isDev && process.env.DEBUG_ELECTRON) {
    mainWindow.webContents.openDevTools({ mode: 'detach' })
  }
}

async function bootstrap() {
  try {
    ensureDataDir()
  } catch (err) {
    throw new Error(
      `无法写入安装目录 ${DATA_DIR}：${err.message}\n` +
        '请把 EasyVoice 安装到当前用户有写权限的目录（不要选 Program Files），或右键以管理员身份运行。'
    )
  }

  const userEnv = readUserEnv()
  backendPort = userEnv.PORT ? Number(userEnv.PORT) : await getFreePort()
  backend = startBackend(backendPort, userEnv)
  await waitForBackend(backendPort)
  setupDownloads()
  createWindow(backendPort)
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    if (process.platform === 'win32') {
      app.setAppUserModelId('tech.ioplus.easyvoice')
    }
    Menu.setApplicationMenu(null)

    try {
      await bootstrap()
    } catch (err) {
      dialog.showErrorBox('EasyVoice failed to start', String((err && err.message) || err))
      app.quit()
    }
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && backendPort) createWindow(backendPort)
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('before-quit', () => {
    quitting = true
    if (backend) {
      try {
        backend.kill()
      } catch {
        // process already gone
      }
      backend = null
    }
  })
}
