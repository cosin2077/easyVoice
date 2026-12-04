import { randomBytes } from 'node:crypto'
import {
  adjustClockSkew,
  CHROMIUM_MAJOR_VERSION,
  connectId,
  generateMuid,
  generateSecMsGecToken,
  SEC_MS_GEC_VERSION,
  TRUSTED_CLIENT_TOKEN,
} from './drm'

/**
 * Edge "Read Aloud" and Azure Speech speak the same WebSocket protocol (speech.config /
 * ssml / audio.metadata / binary `Path:audio` frames / turn.end); they only differ in
 * where to connect, how to authenticate and the setup messages sent before the SSML.
 * Everything else in EdgeTTS (audio, subtitles, timeouts) is shared.
 */
export interface SynthesisSetup {
  requestId: string
  outputFormat: string
  wordBoundary: boolean
  sentenceBoundary: boolean
}

export interface SpeechTransport {
  readonly name: 'edge' | 'azure'
  url(): string
  /** Extra `ws` client options (host/origin/headers). */
  wsOptions(): { host?: string; origin?: string; headers: Record<string, string> }
  /** Messages sent right after the socket opens, before the SSML. */
  setupMessages(setup: SynthesisSetup): string[]
  ssmlMessage(requestId: string, ssml: string): string
  /** Called on HTTP 403 during the handshake; true = worth retrying once. */
  recoverFrom403?(serverDate?: string): boolean
  /** Turns a handshake HTTP status into a human readable hint. */
  describeStatus?(status: number): string | undefined
}

export class EdgeTransport implements SpeechTransport {
  readonly name = 'edge' as const

  url() {
    return `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&ConnectionId=${connectId()}&Sec-MS-GEC=${generateSecMsGecToken()}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`
  }

  wsOptions() {
    return {
      host: 'speech.platform.bing.com',
      origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' +
          ` (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36` +
          ` Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`,
        'Accept-Encoding': 'gzip, deflate, br, zstd',
        'Accept-Language': 'en-US,en;q=0.9',
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache',
        Cookie: `muid=${generateMuid()};`,
      },
    }
  }

  setupMessages({ outputFormat, wordBoundary, sentenceBoundary }: SynthesisSetup) {
    return [
      `Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n
          {
            "context": {
              "synthesis": {
                "audio": {
                  "metadataoptions": {
                    "sentenceBoundaryEnabled": "${sentenceBoundary}",
                    "wordBoundaryEnabled": "${wordBoundary}"
                  },
                  "outputFormat": "${outputFormat}"
                }
              }
            }
          }
        `,
    ]
  }

  ssmlMessage(requestId: string, ssml: string) {
    return `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n\n${ssml}`
  }

  // 403 通常是 Sec-MS-GEC 过期/本机时钟偏差：用服务器 Date 校正后重试一次
  recoverFrom403(serverDate?: string) {
    return adjustClockSkew(serverDate)
  }
}

export interface AzureSpeechOptions {
  key: string
  region?: string
  /** Full wss URL override (sovereign clouds, custom/private endpoints). */
  endpoint?: string
}

const timestamp = () => new Date().toISOString()

export class AzureTransport implements SpeechTransport {
  readonly name = 'azure' as const

  constructor(private readonly opts: AzureSpeechOptions) {
    if (!opts.key) throw new Error('Azure Speech requires AZURE_SPEECH_KEY.')
    if (!opts.endpoint && !opts.region) {
      throw new Error('Azure Speech requires AZURE_SPEECH_REGION (or AZURE_SPEECH_ENDPOINT).')
    }
  }

  url() {
    const base =
      this.opts.endpoint ||
      `wss://${this.opts.region}.tts.speech.microsoft.com/tts/cognitiveservices/websocket/v1`
    return new URL(base).toString()
  }

  wsOptions() {
    return {
      headers: { 'Ocp-Apim-Subscription-Key': this.opts.key, 'X-ConnectionId': connectId() },
    }
  }

  setupMessages({ requestId, outputFormat, wordBoundary, sentenceBoundary }: SynthesisSetup) {
    const speechConfig = {
      context: {
        system: { name: 'SpeechSDK', version: '1.0.0', build: 'JavaScript', lang: 'JavaScript' },
        os: { platform: 'Node', name: 'easyvoice', version: process.versions.node },
      },
    }
    const synthesisContext = {
      synthesis: {
        audio: {
          metadataOptions: {
            bookmarkEnabled: false,
            punctuationBoundaryEnabled: false,
            sentenceBoundaryEnabled: sentenceBoundary,
            wordBoundaryEnabled: wordBoundary,
            sessionEndEnabled: false,
            visemeEnabled: false,
          },
          outputFormat,
        },
        language: { autoDetection: false },
      },
    }
    return [
      `Path:speech.config\r\nX-RequestId:${requestId}\r\nX-Timestamp:${timestamp()}\r\nContent-Type:application/json\r\n\r\n${JSON.stringify(speechConfig)}`,
      // synthesis.context and ssml must share the same X-RequestId (one synthesis turn).
      `Path:synthesis.context\r\nX-RequestId:${requestId}\r\nX-Timestamp:${timestamp()}\r\nContent-Type:application/json\r\n\r\n${JSON.stringify(synthesisContext)}`,
    ]
  }

  ssmlMessage(requestId: string, ssml: string) {
    return `Path:ssml\r\nX-RequestId:${requestId}\r\nX-Timestamp:${timestamp()}\r\nContent-Type:application/ssml+xml\r\n\r\n${ssml.trim()}`
  }

  /** HTTPS origin of the same resource, for REST calls such as the voice catalog. */
  restBaseUrl() {
    if (this.opts.endpoint) {
      const u = new URL(this.opts.endpoint)
      return `${u.protocol === 'ws:' ? 'http:' : 'https:'}//${u.host}`
    }
    return `https://${this.opts.region}.tts.speech.microsoft.com`
  }

  restHeaders(): Record<string, string> {
    return { 'Ocp-Apim-Subscription-Key': this.opts.key }
  }

  describeStatus(status: number) {
    if (status === 401)
      return 'Azure Speech 认证失败：请检查 AZURE_SPEECH_KEY 与 AZURE_SPEECH_REGION 是否匹配'
    if (status === 403) return 'Azure Speech 拒绝访问：请检查订阅状态或配额'
    if (status === 429) return 'Azure Speech 请求过多（429）：已触发配额/并发限制'
    return undefined
  }
}

export const newRequestId = () => randomBytes(16).toString('hex')

/**
 * Split one service frame into its `Path` header and body. Both services frame binary
 * messages as `<uint16 BE header length><headers><body>` and text messages as
 * `<headers>\r\n\r\n<body>`; header order and spacing (`Path:x` / `Path: x`) differ.
 */
export function parseFrame(data: Buffer, isBinary: boolean): { path: string; body: Buffer } {
  let headerText: string
  let body: Buffer
  if (isBinary) {
    const headerLen = data.length >= 2 ? data.readUInt16BE(0) : -1
    if (headerLen >= 0 && 2 + headerLen <= data.length) {
      headerText = data.subarray(2, 2 + headerLen).toString('utf8')
      body = data.subarray(2 + headerLen)
    } else {
      // Defensive legacy fallback: locate the header terminator textually.
      const marker = 'Path:audio\r\n'
      const idx = data.indexOf(marker)
      headerText = idx >= 0 ? 'Path:audio' : ''
      body = idx >= 0 ? data.subarray(idx + marker.length) : Buffer.alloc(0)
    }
  } else {
    const sep = data.indexOf('\r\n\r\n')
    headerText = (sep >= 0 ? data.subarray(0, sep) : data).toString('utf8')
    body = sep >= 0 ? data.subarray(sep + 4) : Buffer.alloc(0)
  }
  const path = /(?:^|\r\n)Path:\s*([^\r\n]+)/i.exec(headerText)?.[1]?.trim().toLowerCase() ?? ''
  return { path, body }
}
