const { app, BrowserWindow, Menu, dialog, shell, session, utilityProcess, ipcMain, net } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const nodeNet = require('node:net')
const http = require('node:http')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const os = require('node:os')
const dotenv = require('dotenv')

// All runtime data stays inside the installation directory (never %APPDATA%).
const APP_DIR = path.join(__dirname, 'app')
const APP_ROOT = app.isPackaged ? path.dirname(process.execPath) : __dirname
const DATA_DIR = path.join(APP_ROOT, 'data')
const USER_DATA_DIR = path.join(DATA_DIR, 'userData')
const AUDIO_DIR = path.join(DATA_DIR, 'audio')
const DOWNLOAD_DIR = path.join(DATA_DIR, 'downloads')
const ENV_FILE = path.join(DATA_DIR, '.env')
const DATA_BACKUP_DIR = path.join(path.dirname(APP_ROOT), 'EasyVoice.data.keep')

// The installer moves data aside before running the old uninstaller; if it was
// interrupted before moving it back, recover it here before anything reads it.
function restoreDataBackup() {
  if (fs.existsSync(DATA_DIR) || !fs.existsSync(DATA_BACKUP_DIR)) return
  try {
    fs.renameSync(DATA_BACKUP_DIR, DATA_DIR)
  } catch {
    try {
      fs.cpSync(DATA_BACKUP_DIR, DATA_DIR, { recursive: true })
      fs.rmSync(DATA_BACKUP_DIR, { recursive: true, force: true })
    } catch {
      // leave the backup in place for manual recovery
    }
  }
}
restoreDataBackup()

fs.mkdirSync(USER_DATA_DIR, { recursive: true })
app.setPath('userData', USER_DATA_DIR)
app.setPath('sessionData', USER_DATA_DIR)
app.setPath('crashDumps', path.join(DATA_DIR, 'crashDumps'))
app.setPath('logs', path.join(DATA_DIR, 'logs'))

let backend = null
let mainWindow = null
let backendPort = null
let quitting = false
let latestUpdate = null
let updateDownloading = false

const UPDATE_REPO = process.env.EASYVOICE_UPDATE_REPO || 'DonaldTrump-coder/easyVoice-Desktop'
const UPDATE_DIR = path.join(DATA_DIR, 'updates')

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = nodeNet.createServer()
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

function normalizeVersion(value) {
  return String(value || '').trim().replace(/^v/i, '')
}

function compareVersions(a, b) {
  const pa = normalizeVersion(a).split(/[.+-]/).map((n) => parseInt(n, 10) || 0)
  const pb = normalizeVersion(b).split(/[.+-]/).map((n) => parseInt(n, 10) || 0)
  const length = Math.max(pa.length, pb.length)
  for (let i = 0; i < length; i += 1) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

async function fetchLatestRelease() {
  const res = await net.fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': `EasyVoice-Desktop/${app.getVersion()}`,
    },
    signal: AbortSignal.timeout(15000),
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`检查更新失败（GitHub HTTP ${res.status}）`)
  return res.json()
}

async function checkUpdate() {
  const currentVersion = app.getVersion()
  const release = await fetchLatestRelease()
  if (!release) {
    return { hasUpdate: false, currentVersion, latestVersion: currentVersion, reason: 'no-release' }
  }

  const latestVersion = normalizeVersion(release.tag_name || release.name)
  const hasUpdate = compareVersions(latestVersion, currentVersion) > 0
  const assets = Array.isArray(release.assets) ? release.assets : []
  const asset =
    assets.find((item) => /\.exe$/i.test(item.name) && /setup/i.test(item.name)) ||
    assets.find((item) => /\.exe$/i.test(item.name))

  if (!asset) {
    return {
      hasUpdate: false,
      currentVersion,
      latestVersion,
      reason: hasUpdate ? 'no-asset' : 'up-to-date',
    }
  }

  latestUpdate = hasUpdate
    ? {
        latestVersion,
        assetName: asset.name,
        assetSize: asset.size,
        downloadUrl: asset.browser_download_url,
        digest: asset.digest || '',
      }
    : null

  return {
    hasUpdate,
    currentVersion,
    latestVersion,
    releaseName: release.name || release.tag_name || '',
    notes: release.body || '',
    assetName: asset.name,
    assetSize: asset.size,
    reason: hasUpdate ? '' : 'up-to-date',
  }
}

function downloadFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const request = net.request({ url, redirect: 'follow' })
    request.setHeader('User-Agent', `EasyVoice-Desktop/${app.getVersion()}`)
    request.on('response', (response) => {
      if (response.statusCode !== 200) {
        response.on('data', () => {})
        reject(new Error(`下载更新包失败（HTTP ${response.statusCode}）`))
        return
      }
      const total = Number(response.headers['content-length']) || 0
      const hash = crypto.createHash('sha256')
      const out = fs.createWriteStream(dest)
      let received = 0
      response.on('data', (chunk) => {
        received += chunk.length
        hash.update(chunk)
        out.write(chunk)
        if (total) {
          onProgress(Math.min(100, Math.round((received / total) * 100)), received, total)
        }
      })
      response.on('end', () => {
        out.end(() => resolve(`sha256:${hash.digest('hex')}`))
      })
      response.on('error', (err) => {
        out.destroy()
        reject(err)
      })
      out.on('error', reject)
    })
    request.on('error', reject)
    request.end()
  })
}

function launchInstaller(installerPath) {
  // The installer needs this process gone before it can replace files, so it is
  // started from a detached script that waits, shows the normal install UI and
  // cleans up afterwards. The package is staged outside the install directory:
  // the previous version's uninstaller refuses to upgrade when any process path
  // starts with the install dir, which also matches a package under data\updates.
  const installDir = path.dirname(process.execPath)
  const exePath = path.join(installDir, 'EasyVoice.exe')
  const dataBackupDir = path.join(path.dirname(installDir), 'EasyVoice.data.keep')
  const logPath = path.join(DATA_DIR, 'update.log')
  const script = path.join(UPDATE_DIR, 'apply-update.cmd')
  fs.mkdirSync(UPDATE_DIR, { recursive: true })
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'easyvoice-update-'))
  const stagedInstaller = path.join(stagingDir, path.basename(installerPath))
  fs.copyFileSync(installerPath, stagedInstaller)
  try {
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] launching ${stagedInstaller}\r\n`)
  } catch {
    // logging is best effort
  }
  const lines = [
    '@echo off',
    `echo [%time%] launcher started >> "${logPath}"`,
    'ping -n 5 127.0.0.1 >nul',
    'taskkill /f /im EasyVoice.exe >nul 2>&1',
    `echo [%time%] running installer >> "${logPath}"`,
    `"${stagedInstaller}" /D=${installDir}`,
    `echo [%time%] installer exit %errorlevel% >> "${logPath}"`,
    // Last-resort recovery if the installer died before restoring the data.
    `if exist "${dataBackupDir}" if not exist "${path.join(installDir, 'data')}" robocopy "${dataBackupDir}" "${path.join(installDir, 'data')}" /E /MOVE /NFL /NDL /NJH /NJS /R:2 /W:1 >nul`,
    'ping -n 3 127.0.0.1 >nul',
    `del /f /q "${installerPath}"`,
    `del /f /q "${stagedInstaller}"`,
    `rmdir /q "${stagingDir}"`,
    'tasklist /fi "imagename eq EasyVoice.exe" | find /i "EasyVoice.exe" >nul',
    `if errorlevel 1 if exist "${exePath}" start "" "${exePath}"`,
    '(goto) 2>nul & del /f /q "%~f0"',
  ]
  fs.writeFileSync(script, lines.join('\r\n'))
  const child = spawn('cmd.exe', ['/d', '/s', '/c', script], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()
  quitting = true
  setTimeout(() => app.quit(), 600)
}

function cleanUpdateDir() {
  try {
    if (!fs.existsSync(UPDATE_DIR)) return
    for (const entry of fs.readdirSync(UPDATE_DIR)) {
      try {
        fs.rmSync(path.join(UPDATE_DIR, entry), { recursive: true, force: true })
      } catch {
        // ignore leftovers that are still locked
      }
    }
  } catch {
    // best effort
  }
}

async function installUpdate(version) {
  if (updateDownloading) throw new Error('更新包正在下载中。')
  if (!latestUpdate) throw new Error('没有可安装的更新，请先检查更新。')
  if (version && normalizeVersion(version) !== latestUpdate.latestVersion) {
    throw new Error('更新信息已变化，请重新检查更新。')
  }

  const url = new URL(latestUpdate.downloadUrl)
  if (url.protocol !== 'https:' || url.hostname !== 'github.com') {
    throw new Error('更新下载地址不受信任。')
  }

  updateDownloading = true
  fs.mkdirSync(UPDATE_DIR, { recursive: true })
  cleanUpdateDir()
  try {
    fs.writeFileSync(path.join(DATA_DIR, 'update.log'), '')
  } catch {
    // logging is best effort
  }

  const dest = path.join(UPDATE_DIR, latestUpdate.assetName.replace(/[^\w.-]/g, '_'))
  try {
    const digest = await downloadFile(url.toString(), dest, (percent, received, total) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('updater:progress', { percent, received, total })
      }
    })
    if (
      latestUpdate.digest &&
      latestUpdate.digest.startsWith('sha256:') &&
      latestUpdate.digest !== digest
    ) {
      fs.rmSync(dest, { force: true })
      throw new Error('更新包校验失败，请重试。')
    }
  } finally {
    updateDownloading = false
  }

  launchInstaller(dest)
  return { ok: true }
}

ipcMain.handle('desktop:getVersion', () => app.getVersion())
ipcMain.handle('updater:check', async () => {
  try {
    return { ok: true, ...(await checkUpdate()) }
  } catch (err) {
    return { ok: false, message: (err && err.message) || String(err) }
  }
})
ipcMain.handle('updater:install', async (_event, version) => {
  try {
    return await installUpdate(version)
  } catch (err) {
    return { ok: false, message: (err && err.message) || String(err) }
  }
})

function resolveAudioPath(fileName) {
  if (typeof fileName !== 'string' || !fileName || fileName !== path.basename(fileName)) return null
  if (!/\.(mp3|wav|ogg|flac)$/i.test(fileName)) return null
  const audioRoot = path.resolve(AUDIO_DIR)
  const target = path.resolve(AUDIO_DIR, fileName)
  if (!target.startsWith(audioRoot + path.sep)) return null
  return target
}

ipcMain.handle('audio:reveal', (_event, fileName) => {
  const target = resolveAudioPath(fileName)
  if (!target || !fs.existsSync(target)) {
    return { ok: false, message: '文件不存在或路径无效。' }
  }
  shell.showItemInFolder(target)
  return { ok: true }
})

ipcMain.handle('audio:openDir', () => {
  fs.mkdirSync(AUDIO_DIR, { recursive: true })
  shell.openPath(AUDIO_DIR)
  return { ok: true }
})

ipcMain.handle('downloads:openDir', () => {
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true })
  shell.openPath(DOWNLOAD_DIR)
  return { ok: true }
})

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

function setupDownloads() {
  session.defaultSession.on('will-download', (_event, item) => {
    fs.mkdirSync(DOWNLOAD_DIR, { recursive: true })
    // Same name means same generated audio: overwrite instead of "name (1).mp3".
    item.setSavePath(path.join(DOWNLOAD_DIR, path.basename(item.getFilename() || 'download')))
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
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#0f172a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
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
  mainWindow.webContents.on('did-fail-load', (_e, code, description, url) => {
    console.warn(`Failed to load ${url}: ${code} ${description}`)
  })

  mainWindow.loadURL(`http://127.0.0.1:${port}/`)
  if (!app.isPackaged && process.env.DEBUG_ELECTRON) {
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
  cleanUpdateDir()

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
