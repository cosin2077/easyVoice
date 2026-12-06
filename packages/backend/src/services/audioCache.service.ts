import fs from 'fs/promises'
import path from 'path'
import { logger } from '../utils/logger'
import { AUDIO_CACHE_DIR } from '../config'
import CacheService, { CacheOptions } from './cache.service'

interface AudioData {
  voice: string
  text: string
  rate: string
  pitch: string
  volume: string
  audio: string
  srt: string
}
class AudioCacheService {
  private cache: CacheService

  constructor({ storageType, ttl, storageOptions }: CacheOptions) {
    if (!storageOptions?.cacheDir) throw new Error(`AudioCacheService cacheDir needed!`)
    logger.info(`init AudioCacheService with`, { storageType, ttl, storageOptions })
    this.cache = new CacheService({
      storageType,
      ttl,
      storageOptions,
    })
  }

  async setAudio(str: string, audioData: AudioData): Promise<boolean> {
    return this.cache.set(str, audioData)
  }

  async getAudio(str: string): Promise<AudioData | null> {
    return this.cache.get(str)
  }

  async hasAudio(str: string): Promise<boolean> {
    return this.cache.has(str)
  }

  async cleanExpired(): Promise<void> {
    return this.cache.cleanExpired()
  }

  /** Drop entries pointing at a deleted audio file so regenerating can't return a stale path. */
  async invalidateByAudio(audioPath: string): Promise<void> {
    // Cached values are URLs (`http://host/name.mp3`, `/name.mp3`) or plain paths,
    // so compare file names instead of resolving the string as a filesystem path.
    const target = audioFileName(audioPath)
    let entries: string[]
    try {
      entries = await fs.readdir(AUDIO_CACHE_DIR)
    } catch {
      return
    }
    for (const entry of entries) {
      const filePath = path.join(AUDIO_CACHE_DIR, entry)
      try {
        const item = JSON.parse(await fs.readFile(filePath, 'utf8'))
        const cached = item?.value?.audio
        if (typeof cached === 'string' && audioFileName(cached) === target) {
          await fs.unlink(filePath)
        }
      } catch {
        // skip unreadable or foreign cache files
      }
    }
  }
}

function audioFileName(value: string): string {
  const clean = value.split('?')[0].replace(/\\/g, '/')
  const name = clean.slice(clean.lastIndexOf('/') + 1)
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

const instance = new AudioCacheService({
  storageType: 'file',
  ttl: 365 * 24 * 60 * 60 * 1e3,
  storageOptions: { cacheDir: AUDIO_CACHE_DIR },
})

export default instance
