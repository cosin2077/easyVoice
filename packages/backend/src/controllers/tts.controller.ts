import { Request, Response, NextFunction } from 'express'
import { generateTTS } from '../services/tts.service'
import { logger } from '../utils/logger'
import path from 'path'
import fs from 'fs/promises'
import { ALLOWED_EXTENSIONS, AUDIO_DIR } from '../config'
import audioCacheInstance from '../services/audioCache.service'
import { EdgeSchema } from '../schema/generate'
import taskManager, { publicTask } from '../utils/taskManager'
function formatBody(body: EdgeSchema & { openaiBaseUrl?: string; openaiKey?: string; openaiModel?: string }) {
  const { text, pitch, voice, volume, rate, useLLM } = body
  const positivePercent = (value: string | undefined) => {
    if (value === '0%' || value === '0' || value === undefined) return '+0%'
    return value
  }
  const positiveHz = (value: string | undefined) => {
    if (value === '0Hz' || value === '0' || value === undefined) return '+0Hz'
    return value
  }
  return {
    text: text.trim(),
    pitch: positiveHz(pitch),
    voice: (voice || '').trim(),
    rate: positivePercent(rate),
    volume: positivePercent(volume),
    useLLM,
    // per-request LLM endpoint (validated + SSRF-checked in schema middleware)
    llm: useLLM
      ? { baseURL: body.openaiBaseUrl, apiKey: body.openaiKey, model: body.openaiModel }
      : undefined,
  }
}
export async function createTask(req: Request, res: Response, next: NextFunction) {
  try {
    logger.debug('Generating audio with body:', { ...req.body, openaiKey: req.body?.openaiKey ? '***' : undefined })
    const formattedBody = formatBody(req.body)
    // never put the API key into task fields (tasks are readable via GET /task/:id)
    const { llm: _llm, ...taskFields } = formattedBody
    const task = taskManager.createTask(taskFields)
    logger.info(`Generated task ID: ${task.id}`)

    generateTTS(formattedBody, task)
      .then((result) => {
        const data = {
          ...result,
          file: path.parse(result.audio).base,
          srt: path.parse(result.srt).base,
        }
        taskManager.updateTask(task.id, { result: data })
        logger.info(`Updated task ID: ${task.id} with result`, result)
      })
      .catch((err) => {
        const data = {
          message: (err as Error).message,
        }
        taskManager.failTask(task.id, data)
      })
    const data = {
      success: true,
      data: publicTask(task),
      code: 200,
    }
    res.json(data)
  } catch (error) {
    next(error)
  }
}
export async function getTask(req: Request, res: Response, next: NextFunction) {
  const taskId = req.params.id
  try {
    const task = taskManager.getTask(taskId)
    if (!task) {
      res.status(404).json({ success: false, message: 'Task not found', code: 404 })
      return
    }
    const data = {
      success: true,
      data: publicTask(task),
      code: 200,
    }
    res.json(data)
  } catch (error) {
    next(error)
  }
}
export async function getTaskStats(_req: Request, res: Response, next: NextFunction) {
  try {
    const stats = taskManager.getTaskStats()
    logger.debug('stats:', stats)
    if (!stats) {
      res.status(404).json({ success: false, message: 'stats not found', code: 404 })
      return
    }
    const data = {
      success: true,
      data: { ...stats },
      code: 200,
    }
    res.json(data)
  } catch (error) {
    next(error)
  }
}
export async function generateAudio(req: Request, res: Response, next: NextFunction) {
  try {
    logger.debug('Generating audio with body:', { ...req.body, openaiKey: req.body?.openaiKey ? '***' : undefined })
    const formattedBody = formatBody(req.body)
    let result = await generateTTS(formattedBody)
    const responseResult = {
      success: true,
      data: {
        ...result,
        file: path.parse(result.audio).base,
        srt: path.parse(result.srt).base,
      },
      code: 200,
    }
    res.json(responseResult)
  } catch (error) {
    next(error)
  }
}

export async function downloadAudio(req: Request, res: Response): Promise<void> {
  const fileName = req.params.file

  try {
    if (!fileName || typeof fileName !== 'string') {
      throw new Error('Invalid file name')
    }

    const fileExt = path.extname(fileName).toLowerCase()
    if (!ALLOWED_EXTENSIONS.has(fileExt)) {
      throw new Error('Invalid file type')
    }

    const safeFileName = path.basename(fileName)
    const encodedFileName = encodeURIComponent(safeFileName)
    const filePath = path.resolve(AUDIO_DIR, safeFileName)
    const audioRoot = path.resolve(AUDIO_DIR)
    if (filePath !== audioRoot && !filePath.startsWith(audioRoot + path.sep)) {
      throw new Error('Invalid file name')
    }

    await fs.access(filePath, fs.constants.R_OK)

    res.setHeader('Content-Type', `audio/${fileExt.slice(1)}`)
    res.setHeader('Content-Disposition', `attachment; filename="${encodedFileName}"`)

    res.download(filePath, safeFileName, (err) => {
      if (err) {
        throw err
      }
      logger.info(`Successfully downloaded file: ${safeFileName}`)
    })
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    logger.error(`Download failed for ${fileName}: ${errorMessage}`)

    const statusCode = errorMessage.includes('Invalid')
      ? 400
      : errorMessage.includes('ENOENT')
      ? 404
      : 500

    res.status(statusCode).json({
      error: 'Failed to download file',
      message: errorMessage,
    })
  }
}

const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.flac'])

/** Resolve a library file name to an absolute path, rejecting anything outside AUDIO_DIR. */
function resolveLibraryFile(fileName: unknown): string {
  if (typeof fileName !== 'string' || !fileName || fileName !== path.basename(fileName)) {
    throw new Error('Invalid file name')
  }
  if (!AUDIO_EXTENSIONS.has(path.extname(fileName).toLowerCase())) {
    throw new Error('Invalid file type')
  }
  const audioRoot = path.resolve(AUDIO_DIR)
  const filePath = path.resolve(audioRoot, fileName)
  if (!filePath.startsWith(audioRoot + path.sep)) {
    throw new Error('Invalid file name')
  }
  return filePath
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target)
    return true
  } catch {
    return false
  }
}

/** Every generated audio file on disk, newest first — the library survives restarts. */
export async function listAudioLibrary(_req: Request, res: Response): Promise<void> {
  try {
    const entries = await fs.readdir(AUDIO_DIR, { withFileTypes: true })
    const files = entries.filter(
      (entry) =>
        entry.isFile() &&
        !entry.name.startsWith('.') &&
        AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
    )
    const items = await Promise.all(
      files.map(async (entry) => {
        const filePath = path.resolve(AUDIO_DIR, entry.name)
        try {
          const stat = await fs.stat(filePath)
          const srtName = `${path.basename(entry.name, path.extname(entry.name))}.srt`
          return {
            file: entry.name,
            size: stat.size,
            createdAt: stat.mtime.toISOString(),
            srt: (await pathExists(path.resolve(AUDIO_DIR, srtName))) ? srtName : '',
          }
        } catch {
          return null
        }
      })
    )
    const data = items
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    res.json({ success: true, code: 200, data })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.error(`List audio library failed: ${message}`)
    res.status(500).json({ success: false, code: 500, message })
  }
}

export async function deleteAudioLibraryItem(req: Request, res: Response): Promise<void> {
  const fileName = req.params.file
  try {
    const filePath = resolveLibraryFile(fileName)
    if (!(await pathExists(filePath))) {
      res.status(404).json({ success: false, code: 404, message: '文件不存在或已被删除' })
      return
    }

    await fs.unlink(filePath)
    // Sidecars and leftover segment folders produced alongside this audio.
    const base = filePath.slice(0, filePath.length - path.extname(filePath).length)
    for (const target of [`${filePath}.json`, `${base}.srt`, base, `${filePath}_tmp`]) {
      await fs.rm(target, { recursive: true, force: true }).catch(() => {})
    }
    await audioCacheInstance.invalidateByAudio(filePath)

    logger.info(`Deleted audio file: ${fileName}`)
    res.json({ success: true, code: 200, data: { file: fileName } })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.error(`Delete audio file failed for ${fileName}: ${message}`)
    const statusCode = message.includes('Invalid') ? 400 : 500
    res.status(statusCode).json({ success: false, code: statusCode, message })
  }
}

function normalizeVoiceEntry(v: any) {
  const toArr = (x: unknown) =>
    Array.isArray(x) ? x : typeof x === 'string' ? x.split(',').map((s) => s.trim()).filter(Boolean) : []
  return {
    ...v,
    ContentCategories: toArr(v.ContentCategories),
    VoicePersonalities: toArr(v.VoicePersonalities),
  }
}

export async function getVoiceList(req: Request, res: Response, next: NextFunction) {
  try {
    logger.debug('Fetching voice list...')
    // Full Edge voice catalog (all locales). voice.json is a zh/en subset kept for LLM prompts.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const raw = require('../llm/prompt/voiceList.json') as any[]
    const voices = Array.isArray(raw) ? raw.map(normalizeVoiceEntry) : []
    res.json({
      code: 200,
      data: voices,
      success: true,
    })
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err)
    logger.error(`getVoiceList Error: ${errorMessage}`)
    res.status(500).json({
      code: 500,
      message: errorMessage,
      success: false,
    })
  }
}
