import { AzureTransport, SpeechTransport } from '../lib/node-edge-tts/transport'
import { logger } from '../utils/logger'
import { getSpeechTransports } from './speechProvider'

export interface VoiceEntry {
  Name: string
  Gender: string
  ContentCategories: string[]
  VoicePersonalities: string[]
  /** Azure only: localized display name (晓晓), English display name, locale, styles. */
  LocalName?: string
  DisplayName?: string
  Locale?: string
  StyleList?: string[]
  /** Azure only: Neural | NeuralHD, GA | Preview. */
  VoiceType?: string
  Status?: string
}

interface AzureVoice {
  ShortName: string
  DisplayName?: string
  LocalName?: string
  Gender?: string
  Locale?: string
  StyleList?: string[]
  VoiceType?: string
  Status?: string
  VoiceTag?: { TailoredScenarios?: string[]; VoicePersonalities?: string[] }
}

const toArr = (x: unknown): string[] =>
  Array.isArray(x)
    ? x.map(String)
    : typeof x === 'string'
      ? x
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : []

function normalizeStaticEntry(v: any): VoiceEntry {
  return {
    ...v,
    ContentCategories: toArr(v.ContentCategories),
    VoicePersonalities: toArr(v.VoicePersonalities),
  }
}

/** Full Edge catalog shipped with the app (all locales). */
export function staticVoiceList(): VoiceEntry[] {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const raw = require('../llm/prompt/voiceList.json') as unknown
  return Array.isArray(raw) ? raw.map(normalizeStaticEntry) : []
}

/**
 * Azure's catalog in the same shape the page already understands (Name = ShortName).
 * Deprecated voices and ones without a real locale prefix (e.g. `zh-Multitalker:…`, which
 * needs multi-speaker SSML) are dropped: they cannot be used as a plain single voice.
 */
export function mapAzureVoices(list: AzureVoice[]): VoiceEntry[] {
  return list
    .filter((v) => typeof v?.ShortName === 'string')
    .filter((v) => v.Status !== 'Deprecated')
    .filter((v) => /^[a-z]{2,3}-[A-Z]{2}-/.test(v.ShortName))
    .map((v) => ({
      Name: v.ShortName,
      Gender: v.Gender || 'Neutral',
      ContentCategories: toArr(v.VoiceTag?.TailoredScenarios),
      VoicePersonalities: toArr(v.VoiceTag?.VoicePersonalities),
      LocalName: v.LocalName,
      DisplayName: v.DisplayName,
      Locale: v.Locale,
      StyleList: Array.isArray(v.StyleList) ? v.StyleList : undefined,
      VoiceType: v.VoiceType,
      Status: v.Status,
    }))
}

const TTL_MS = 12 * 60 * 60 * 1000
const RETRY_MS = 5 * 60 * 1000
let cache: { voices: VoiceEntry[]; until: number } | undefined
let inflight: Promise<VoiceEntry[]> | undefined

async function fetchAzureVoices(azure: AzureTransport): Promise<VoiceEntry[]> {
  const res = await fetch(`${azure.restBaseUrl()}/cognitiveservices/voices/list`, {
    headers: azure.restHeaders(),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`Azure voices/list HTTP ${res.status}`)
  const voices = mapAzureVoices((await res.json()) as AzureVoice[])
  if (!voices.length) throw new Error('Azure voices/list returned no usable voices')
  return voices
}

/**
 * Voices offered to the page. Follows the primary provider: with TTS_PROVIDER=azure it is
 * Azure's live catalog (cached 12h; on failure the shipped Edge list, retried in 5 min).
 * With Edge primary it stays the Edge list even when Azure is a fallback, because an
 * Azure-only voice would fail on Edge, which only falls back when it cannot connect.
 */
export async function getVoiceCatalog(
  transports: SpeechTransport[] = getSpeechTransports(),
  now = Date.now(),
): Promise<VoiceEntry[]> {
  const primary = transports[0]
  if (!(primary instanceof AzureTransport)) return staticVoiceList()
  if (cache && cache.until > now) return cache.voices
  inflight ??= fetchAzureVoices(primary)
    .then((voices) => {
      cache = { voices, until: Date.now() + TTL_MS }
      logger.info(`Azure voice catalog loaded: ${voices.length} voices`)
      return voices
    })
    .catch((err) => {
      logger.warn(`Azure voice catalog unavailable, using built-in list: ${(err as Error).message}`)
      const voices = staticVoiceList()
      cache = { voices, until: Date.now() + RETRY_MS }
      return voices
    })
    .finally(() => {
      inflight = undefined
    })
  return inflight
}

/** Test hook. */
export function resetVoiceCatalogCache() {
  cache = undefined
  inflight = undefined
}
