import { AzureTransport, EdgeTransport, SpeechTransport } from '../lib/node-edge-tts/transport'

type Env = Record<string, string | undefined>

export type SpeechProviderName = 'edge' | 'azure'

/**
 * Which backends a synthesis request may use, in order: the first is primary, the rest are
 * connect-time fallbacks. Credentials come from operator env only — never from a request —
 * so users cannot spend the operator's Azure quota against other endpoints or keys.
 */
export function resolveTransports(env: Env = process.env): SpeechTransport[] {
  const provider = (env.TTS_PROVIDER || 'edge').trim().toLowerCase()
  const azure = () =>
    new AzureTransport({
      key: (env.AZURE_SPEECH_KEY || '').trim(),
      region: env.AZURE_SPEECH_REGION?.trim() || undefined,
      endpoint: validEndpoint(env.AZURE_SPEECH_ENDPOINT),
    })

  if (provider === 'azure') return [azure()]
  if (provider !== 'edge') {
    throw new Error(`Unknown TTS_PROVIDER "${provider}" (expected "edge" or "azure").`)
  }
  if (env.AZURE_TTS_FALLBACK === 'true') return [new EdgeTransport(), azure()]
  return [new EdgeTransport()]
}

function validEndpoint(raw?: string): string | undefined {
  const value = raw?.trim()
  if (!value) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`AZURE_SPEECH_ENDPOINT is not a valid URL: ${value}`)
  }
  if (url.protocol !== 'wss:' && url.protocol !== 'ws:') {
    throw new Error('AZURE_SPEECH_ENDPOINT must be a wss:// URL.')
  }
  return url.toString()
}

let cached: SpeechTransport[] | undefined

/** Process-wide transports, validated once (call at startup to fail fast). */
export function getSpeechTransports(): SpeechTransport[] {
  return (cached ??= resolveTransports())
}

/** Short, secret-free description for startup logs. */
export function describeSpeechTransports(transports = getSpeechTransports()): string {
  return transports.map((t) => t.name).join(' -> ')
}
