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
  const iconSource = path.join(repoRoot, 'images', 'icon.png')
  assertExists(iconSource, '[prepare] Put the app icon at images/icon.png (>= 256x256 PNG).')
  const iconPath = path.join(buildDir, 'icon.png')
  execFileSync(ffmpegSource, [
    '-y',
    '-i',
    iconSource,
    '-vf',
    'scale=256:256:flags=lanczos',
    '-frames:v',
    '1',
    iconPath,
  ])
  console.log(`[prepare] Generated ${iconPath} from images/icon.png`)

  generateIco(ffmpegSource, iconSource, buildDir)
  generateSidebar(ffmpegSource, iconSource, path.join(buildDir, 'installerSidebar.bmp'))
  console.log('[prepare] Generated installer icon resources (ico + sidebar)')
}

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

function generateIco(ffmpeg, src, buildDir) {
  // Windows Shell only renders uncompressed BMP (DIB) icon entries reliably;
  // PNG-compressed entries make Explorer/taskbar fall back to the generic icon.
  const entries = ICO_SIZES.map((size) => ({ size, data: renderDib(ffmpeg, src, size) }))

  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)
  const dirSize = 16 * entries.length
  let offset = 6 + dirSize
  const dir = []
  for (const { size, data } of entries) {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(data.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += data.length
    dir.push(entry)
  }
  const ico = Buffer.concat([header, ...dir, ...entries.map((e) => e.data)])
  for (const name of ['icon.ico', 'installerIcon.ico', 'uninstallerIcon.ico', 'installerHeaderIcon.ico']) {
    fs.writeFileSync(path.join(buildDir, name), ico)
  }
}

function renderDib(ffmpeg, src, size) {
  const raw = execFileSync(
    ffmpeg,
    [
      '-v', 'error',
      '-i', src,
      '-vf', `scale=${size}:${size}:flags=lanczos`,
      '-frames:v', '1',
      '-f', 'rawvideo',
      '-pix_fmt', 'bgra',
      'pipe:1',
    ],
    { maxBuffer: 64 * 1024 * 1024 }
  )
  const pixels = size * size * 4
  if (raw.length !== pixels) {
    throw new Error(`Unexpected raw frame size ${raw.length} for ${size}x${size}`)
  }
  const maskRow = ((size + 31) >> 5) * 4
  const maskBytes = maskRow * size

  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0)
  header.writeInt32LE(size, 4)
  header.writeInt32LE(size * 2, 8)
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(32, 14)
  header.writeUInt32LE(0, 16)
  header.writeUInt32LE(pixels + maskBytes, 20)

  const xor = Buffer.alloc(pixels)
  for (let y = 0; y < size; y += 1) {
    raw.copy(xor, y * size * 4, (size - 1 - y) * size * 4, (size - y) * size * 4)
  }
  // AND mask: 1 = transparent. Without it legacy shell paths paint the
  // transparent corners black even though the XOR bitmap carries alpha.
  const and = Buffer.alloc(maskBytes)
  for (let y = 0; y < size; y += 1) {
    const srcRow = (size - 1 - y) * size * 4
    for (let x = 0; x < size; x += 1) {
      if (raw[srcRow + x * 4 + 3] === 0) {
        and[y * maskRow + (x >> 3)] |= 0x80 >> (x & 7)
      }
    }
  }
  return Buffer.concat([header, xor, and])
}

function generateSidebar(ffmpeg, src, dest) {
  // NSIS welcome-page sidebar is 164x314; center the app icon on the brand color.
  // The transparent corners have to be composited onto that color first: NSIS
  // ignores the alpha channel, so a padded RGBA bitmap would show black corners.
  execFileSync(ffmpeg, [
    '-y',
    '-i', src,
    '-f', 'lavfi', '-i', 'color=c=0x0F172A:s=164x314',
    '-filter_complex',
    '[0:v]scale=132:132:flags=lanczos,format=rgba[icon];[1:v][icon]overlay=16:91:format=auto,format=rgb24[out]',
    '-map', '[out]',
    '-frames:v', '1',
    dest,
  ], { stdio: 'ignore' })
}

main().catch((err) => {
  console.error('[prepare] Failed:', err.message)
  process.exit(1)
})
