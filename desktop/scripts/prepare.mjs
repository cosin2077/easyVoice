import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(desktopDir, '..')

const backendDir = path.join(repoRoot, 'packages', 'backend')
const distSrc = path.join(backendDir, 'dist')
const publicSrc = path.join(backendDir, 'public')
const appDir = path.join(desktopDir, 'app')
const vendorDir = path.join(desktopDir, 'vendor')
const buildDir = path.join(desktopDir, 'build')

const ffmpegName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'

function assertExists(target, hint) {
  if (!fs.existsSync(target)) {
    console.error(`[prepare] Missing ${target}\n${hint}`)
    process.exit(1)
  }
}

function fromPath() {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where ffmpeg' : 'which ffmpeg', {
      shell: true,
      encoding: 'utf8',
    })
    const candidate = out.split(/\r?\n/)[0].trim()
    return candidate && fs.existsSync(candidate) ? candidate : null
  } catch {
    return null
  }
}

async function downloadFfmpeg(dest) {
  const platform = `${process.platform}-${process.arch}`
  const url =
    process.env.FFMPEG_DOWNLOAD_URL ||
    `https://cdn.npmmirror.com/binaries/ffmpeg-static/b6.1.1/ffmpeg-${platform}.gz`
  console.log(`[prepare] Downloading ffmpeg from ${url}`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`ffmpeg download failed: HTTP ${res.status}`)
  const gz = Buffer.from(await res.arrayBuffer())
  const bin = zlib.gunzipSync(gz)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, bin)
  if (process.platform !== 'win32') fs.chmodSync(dest, 0o755)
  console.log(`[prepare] Saved ${dest} (${(bin.length / 1024 / 1024).toFixed(1)} MB)`)
}

async function resolveFfmpeg() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH
  }
  const vendored = path.join(vendorDir, ffmpegName)
  if (fs.existsSync(vendored)) return vendored
  try {
    const p = require('ffmpeg-static')
    if (typeof p === 'string' && fs.existsSync(p)) return p
  } catch {
    // ffmpeg-static not installed
  }
  try {
    await downloadFfmpeg(vendored)
    return vendored
  } catch (err) {
    console.warn(`[prepare] Download failed (${err.message}), falling back to system ffmpeg`)
    const system = fromPath()
    if (system) return system
    throw err
  }
}

async function main() {
  assertExists(
    path.join(distSrc, 'server.js'),
    '[prepare] Build the backend first: pnpm --filter @easy-voice/backend build'
  )
  assertExists(
    path.join(publicSrc, 'index.html'),
    '[prepare] Build the frontend first: pnpm --filter @easy-voice/frontend build'
  )

  const ffmpegSource = await resolveFfmpeg()

  fs.rmSync(appDir, { recursive: true, force: true })
  fs.mkdirSync(appDir, { recursive: true })
  fs.cpSync(distSrc, path.join(appDir, 'dist'), { recursive: true })
  fs.cpSync(publicSrc, path.join(appDir, 'public'), { recursive: true })

  fs.mkdirSync(path.join(appDir, 'bin'), { recursive: true })
  fs.copyFileSync(ffmpegSource, path.join(appDir, 'bin', ffmpegName))
  console.log(`[prepare] Copied backend dist + frontend build + ffmpeg into ${appDir}`)

  fs.mkdirSync(buildDir, { recursive: true })
  const iconPath = path.join(buildDir, 'icon.png')
  if (!fs.existsSync(iconPath)) {
    const source = [
      path.join(repoRoot, 'images', 'readme.home.jpg'),
      path.join(repoRoot, 'images', 'readme.generate.jpg'),
    ].find((p) => fs.existsSync(p))
    if (!source) {
      console.error('[prepare] No source image found for the app icon.')
      process.exit(1)
    }
    execFileSync(ffmpegSource, [
      '-y',
      '-i',
      source,
      '-vf',
      'scale=256:256:force_original_aspect_ratio=increase,crop=256:256',
      '-frames:v',
      '1',
      iconPath,
    ])
    console.log(`[prepare] Generated ${iconPath} from ${path.basename(source)}`)
  }
}

main().catch((err) => {
  console.error('[prepare] Failed:', err.message)
  process.exit(1)
})
