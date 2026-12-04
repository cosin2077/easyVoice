import { createApp } from './app'
import { AUDIO_DIR, PUBLIC_DIR, RATE_LIMIT, RATE_LIMIT_WINDOW, PORT } from './config'
import { ttsPluginManager } from './tts/pluginManager'
import { logger } from './utils/logger'
import { describeSpeechTransports, getSpeechTransports } from './services/speechProvider'

// Prevent a single bad request (e.g. invalid header chars) from taking down the process.
process.on('uncaughtException', (err) => {
  logger.error('uncaughtException:', err)
})
process.on('unhandledRejection', (reason) => {
  logger.error('unhandledRejection:', reason)
})

// Validate TTS provider config before accepting traffic: a typo'd key/region should fail
// at boot, not on every user's first request.
try {
  getSpeechTransports()
  logger.info(`TTS provider: ${describeSpeechTransports()}`)
} catch (err) {
  logger.error(`Invalid TTS provider config: ${(err as Error).message}`)
  process.exit(1)
}

const app = createApp({
  isDev: process.env.NODE_ENV === 'development',
  rateLimit: RATE_LIMIT,
  rateLimitWindow: RATE_LIMIT_WINDOW,
  audioDir: AUDIO_DIR,
  publicDir: PUBLIC_DIR,
})

app.listen(PORT, async () => {
  await ttsPluginManager.initializeEngines()
  console.log(`Server running on port ${PORT}`)
})
