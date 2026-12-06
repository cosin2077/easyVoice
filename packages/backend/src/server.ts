import { createApp } from './app'
import { AUDIO_DIR, PUBLIC_DIR, RATE_LIMIT, RATE_LIMIT_WINDOW, PORT, HOST } from './config'
import { initApp } from './initApp'
import { ttsPluginManager } from './tts/pluginManager'
import { logger } from './utils/logger'

// Prevent a single bad request (e.g. invalid header chars) from taking down the process.
process.on('uncaughtException', (err) => {
  logger.error('uncaughtException:', err)
})
process.on('unhandledRejection', (reason) => {
  logger.error('unhandledRejection:', reason)
})

const app = createApp({
  isDev: process.env.NODE_ENV === 'development',
  rateLimit: RATE_LIMIT,
  rateLimitWindow: RATE_LIMIT_WINDOW,
  audioDir: AUDIO_DIR,
  publicDir: PUBLIC_DIR,
})

app.listen(PORT, HOST, async () => {
  await initApp()
  await ttsPluginManager.initializeEngines()
  console.log(`Server running on ${HOST}:${PORT}`)
})
