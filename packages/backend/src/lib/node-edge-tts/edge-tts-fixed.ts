import { createWriteStream, WriteStream } from 'node:fs'
import { WebSocket } from 'ws'
import { parse, resolve } from 'path'
import { access, writeFile } from 'node:fs/promises'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { EdgeTransport, newRequestId, parseFrame, SpeechTransport } from './transport'
import { Readable } from 'node:stream'
import { ensureDir, escapeSSML } from '../../utils'
import { Mp3FrameCounter } from '../../utils/mp3'
import { alignCueText, estimateCues, restoreCueDisplay, ticksToMs, toSegmentDoc } from '../../utils/subtitle'
import { toSpeechText } from '../../utils/numberSpeech'

interface SubLine {
  part: string
  start: number
  end: number
}

// 定义选项接口
interface TtsOptions {
  outputType?: 'stream' | 'buffer' | 'file' // 返回类型：流、Buffer 或写入文件
  audioPath?: string // 如果是文件输出，则需要路径
  saveSubtitles?: boolean // 是否保存字幕
  /** Explicit subtitle json path (deterministic ordering for multi-segment jobs). */
  subtitlePath?: string
}
type configure = {
  voice?: string
  lang?: string
  outputFormat?: string
  wordBoundary?: boolean
  sentenceBoundary?: boolean
  saveSubtitles?: boolean
  proxy?: string
  rate?: string
  pitch?: string
  volume?: string
  timeout?: number
  /** Ordered transports: the first is primary, the rest are connect-time fallbacks. */
  transports?: SpeechTransport[]
}

class EdgeTTS {
  private voice: string
  private lang: string
  private outputFormat: string
  private wordBoundary: boolean
  private sentenceBoundary: boolean
  private saveSubtitles: boolean
  private proxy: string
  private rate: string
  private pitch: string
  private volume: string
  private timeout: number
  private transports: SpeechTransport[]
  /** Transport that served the last connection (for logs / tests). */
  public lastTransport?: SpeechTransport['name']

  constructor({
    voice = 'zh-CN-XiaoyiNeural',
    lang = 'zh-CN',
    outputFormat = 'audio-24khz-48kbitrate-mono-mp3',
    wordBoundary = true,
    sentenceBoundary = false,
    saveSubtitles = false,
    proxy,
    rate = 'default',
    pitch = 'default',
    volume = 'default',
    timeout = 10000,
    transports,
  }: configure = {}) {
    this.voice = voice
    this.lang = lang
    this.outputFormat = outputFormat
    this.saveSubtitles = saveSubtitles
    this.wordBoundary = wordBoundary
    this.sentenceBoundary = sentenceBoundary
    this.proxy = proxy ?? ''
    this.rate = rate
    this.pitch = pitch
    this.volume = volume
    this.timeout = timeout
    this.transports = transports?.length ? transports : [new EdgeTransport()]
  }

  async _connectWebSocket(requestId: string): Promise<{ ws: WebSocket; transport: SpeechTransport }> {
    let lastErr: unknown
    for (const [i, transport] of this.transports.entries()) {
      try {
        const ws = await this._connectWith(transport, requestId)
        this.lastTransport = transport.name
        return { ws, transport }
      } catch (err) {
        lastErr = err
        const next = this.transports[i + 1]
        if (next) {
          console.warn(
            `[tts] ${transport.name} connect failed (${(err as Error).message}), falling back to ${next.name}`
          )
        }
      }
    }
    throw lastErr
  }

  async _connectWith(transport: SpeechTransport, requestId: string, retryOn403 = true): Promise<WebSocket> {
    try {
      return await this._openWebSocket(transport, requestId)
    } catch (err) {
      const { statusCode, serverDate } = err as { statusCode?: number; serverDate?: string }
      if (retryOn403 && statusCode === 403 && transport.recoverFrom403?.(serverDate)) {
        return this._connectWith(transport, requestId, false)
      }
      throw err
    }
  }

  _openWebSocket(transport: SpeechTransport, requestId: string): Promise<WebSocket> {
    const { headers, ...rest } = transport.wsOptions()
    const wsConnect = new WebSocket(transport.url(), {
      ...rest,
      headers,
      agent: this.proxy ? new HttpsProxyAgent(this.proxy) : undefined,
    })

    return new Promise((resolve: (ws: WebSocket) => void, reject: (reason: Error) => void) => {
      const timeoutId = setTimeout(() => {
        wsConnect.close()
        reject(new Error('WebSocket connection timed out'))
      }, this.timeout)

      wsConnect.on('unexpected-response', (_req, res) => {
        clearTimeout(timeoutId)
        const hint = res.statusCode ? transport.describeStatus?.(res.statusCode) : undefined
        const err = new Error(
          `WebSocket error: Unexpected server response: ${res.statusCode}${hint ? ` (${hint})` : ''}`
        ) as Error & {
          statusCode?: number
          serverDate?: string
        }
        err.statusCode = res.statusCode
        err.serverDate = res.headers['date']
        res.resume()
        wsConnect.terminate()
        reject(err)
      })

      wsConnect.on('open', () => {
        clearTimeout(timeoutId)
        for (const msg of transport.setupMessages({
          requestId,
          outputFormat: this.outputFormat,
          wordBoundary: this.wordBoundary,
          sentenceBoundary: this.sentenceBoundary,
        })) {
          wsConnect.send(msg)
        }
        resolve(wsConnect)
      })

      wsConnect.on('error', (err: Error) => {
        clearTimeout(timeoutId)
        reject(new Error(`WebSocket error: ${err.message}`))
      })

      wsConnect.on('close', (code: number, reason: string) => {
        clearTimeout(timeoutId)
        if (code !== 1000) {
          // 1000 表示正常关闭
          reject(new Error(`WebSocket closed unexpectedly with code ${code}: ${reason.toString()}`))
        }
      })
    })
  }
  async getSrtPath(audioPath: string): Promise<string> {
    let basePath = audioPath + '.srt.json'
    let subPath = basePath
    let counter = 1

    try {
      await access(subPath)
      while (true) {
        subPath = `${basePath}.${counter}`
        try {
          await access(subPath)
          counter++
        } catch (error) {
          return subPath
        }
      }
    } catch (error) {
      return subPath
    }
  }
  async _saveSubFile(
    subFile: SubLine[],
    text: string,
    audioPath: string,
    outputType: string | undefined,
    durationMs: number,
    explicitPath?: string
  ) {
    let subPath = explicitPath || audioPath + '.json'
    if (!explicitPath && outputType === 'stream') {
      // legacy naming: <audio>_tmp/<base>.srt.json[.N]
      const tmpDir = audioPath + '_tmp'
      await ensureDir(tmpDir)
      const { base } = parse(audioPath)
      subPath = await this.getSrtPath(resolve(tmpDir, base))
    }
    // `text` is what the user wrote; Edge got its spoken form (code-like digits spelled).
    const { spoken, spans } = toSpeechText(text)
    // Some voices (Azure MAI-Voice) send no word boundaries: estimate per-sentence cues.
    const timed = subFile.length ? subFile : estimateCues(spoken, durationMs)
    const cues = restoreCueDisplay(alignCueText(spoken, timed), spoken, spans)
    await writeFile(subPath, JSON.stringify(toSegmentDoc(cues, durationMs), null, 2), {
      encoding: 'utf-8',
    })
    return subPath
  }

  async ttsPromise(text: string, options: TtsOptions = {}): Promise<Readable | Buffer | void> {
    const {
      outputType = 'buffer',
      audioPath,
      saveSubtitles = this.saveSubtitles,
      subtitlePath,
    } = options
    const frameCounter = new Mp3FrameCounter()
    let turnEnded = false

    if (outputType === 'file' && !audioPath) {
      throw new Error('audioPath is required when outputType is "file"')
    }

    const requestId = newRequestId()
    let _wsConnect: WebSocket
    let transport: SpeechTransport
    try {
      ;({ ws: _wsConnect, transport } = await this._connectWebSocket(requestId))
    } catch (err) {
      throw new Error(`Failed to connect WebSocket: ${(err as Error).message}`)
    }

    let audioStream: WriteStream | undefined
    let readableStream: Readable | undefined
    let audioChunks: Buffer[] = []
    let subFile: SubLine[] = []
    let isStreamDestroyed = false
    let resolveBuffer: (value: Buffer) => void
    let rejectBuffer: (reason: Error) => void
    let resolveFile: () => void
    let rejectFile: (reason: Error) => void

    // 初始化输出
    if (outputType === 'file') {
      try {
        audioStream = createWriteStream(audioPath!)
      } catch (err) {
        _wsConnect.close()
        throw new Error(`Failed to create write stream: ${(err as Error).message}`)
      }
    } else if (outputType === 'stream') {
      readableStream = new Readable({
        read() {},
        destroy(err, callback) {
          isStreamDestroyed = true
          _wsConnect.close()
          callback(err)
        },
      })
    }

    // 空闲超时：每收到一条消息就重新计时（此前只覆盖首包，中途卡住会永久挂起）
    const onTimeout = () => {
      _wsConnect.close()
      if (readableStream) readableStream.destroy(new Error('WebSocket timed out'))
      if (outputType === 'file') {
        audioStream?.end()
        rejectFile?.(new Error('WebSocket timed out'))
      }
      if (outputType === 'buffer') rejectBuffer?.(new Error('WebSocket timed out'))
    }
    let timeout = setTimeout(onTimeout, this.timeout)

    // 处理 WebSocket 消息
    _wsConnect.on('message', (data: Buffer, isBinary: boolean) => {
      clearTimeout(timeout)
      if (!turnEnded) timeout = setTimeout(onTimeout, this.timeout)
      const frame = parseFrame(data, isBinary)
      if (isBinary) {
        if (frame.path !== 'audio' || !frame.body.length) return
        const audioData = frame.body
        frameCounter.push(audioData)

        if (outputType === 'file') {
          try {
            audioStream!.write(audioData)
          } catch (err) {
            audioStream!.end()
            _wsConnect.close()
            throw new Error(`Failed to write to file: ${(err as Error).message}`)
          }
        } else if (outputType === 'stream' && !isStreamDestroyed) {
          readableStream!.push(audioData) // 实时推送
        } else if (outputType === 'buffer') {
          audioChunks.push(audioData)
        }
      } else {
        if (frame.path === 'turn.end') {
          turnEnded = true
          clearTimeout(timeout)
          // Persist subtitles (with frame-accurate duration) BEFORE signalling completion,
          // so downstream merging never races the json write.
          const saved: Promise<unknown> = saveSubtitles
            ? this._saveSubFile(
                subFile,
                text,
                audioPath!,
                outputType,
                frameCounter.durationMs,
                subtitlePath
              ).catch((err) => console.error('save subtitles failed:', (err as Error).message))
            : Promise.resolve()
          if (outputType === 'file') {
            _wsConnect.close()
            audioStream!.end(() => {
              saved.then(() => resolveFile())
            })
          } else if (outputType === 'stream' && !isStreamDestroyed) {
            _wsConnect.close()
            saved.then(() => {
              if (!isStreamDestroyed) readableStream!.push(null)
            })
          } else if (outputType === 'buffer') {
            const audioBuffer = Buffer.concat(audioChunks)
            _wsConnect.close()
            saved.then(() => resolveBuffer?.(audioBuffer))
          }
        } else if (frame.path === 'audio.metadata') {
          try {
            const metadata = JSON.parse(frame.body.toString('utf8'))
            metadata['Metadata'].forEach((element: any) => {
              const type = element?.['Type']
              if (type && type !== 'WordBoundary' && type !== 'SentenceBoundary') return
              const textPart = element?.['Data']?.['text']?.['Text']
              const offset = element?.['Data']?.['Offset']
              const duration = element?.['Data']?.['Duration']
              if (typeof textPart !== 'string' || typeof offset !== 'number') return
              // Offset/Duration are 100-ns ticks relative to this request's audio start
              subFile.push({
                part: textPart,
                start: ticksToMs(offset),
                end: ticksToMs(offset + (typeof duration === 'number' ? duration : 0)),
              })
            })
          } catch {
            // 忽略解析错误
          }
        }
      }
    })

    // WebSocket 错误处理
    _wsConnect.on('error', (err: Error) => {
      clearTimeout(timeout)
      if (outputType === 'file') {
        audioStream?.end()
        rejectFile?.(new Error(`WebSocket error: ${err.message}`))
      }
      if (outputType === 'stream' && !isStreamDestroyed) readableStream?.destroy(err)
      if (outputType === 'buffer') rejectBuffer?.(new Error(`WebSocket error: ${err.message}`))
      _wsConnect.close()
    })

    // WebSocket 关闭处理
    _wsConnect.on('close', (code: number, reason: string) => {
      clearTimeout(timeout)
      if (code !== 1000 && !turnEnded) {
        const errMsg = `WebSocket closed unexpectedly with code ${code}: ${reason.toString()}`
        if (outputType === 'file') {
          audioStream?.end()
          rejectFile?.(new Error(errMsg))
        }
        if (outputType === 'stream' && !isStreamDestroyed)
          readableStream?.destroy(new Error(errMsg))
        if (outputType === 'buffer') rejectBuffer?.(new Error(errMsg))
      }
    })

    // 文件流错误处理
    if (outputType === 'file') {
      audioStream!.on('error', (err) => {
        audioStream!.end()
        _wsConnect.close()
        throw new Error(`File stream error: ${err.message}`)
      })
    }

    // 发送 SSML 请求
    try {
      const ssml = `
        <speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="${escapeSSML(this.lang)}">
          <voice name="${escapeSSML(this.voice)}">
            <prosody rate="${escapeSSML(this.rate)}" pitch="${escapeSSML(this.pitch)}" volume="${escapeSSML(this.volume)}">
              ${escapeSSML(toSpeechText(text).spoken)}
            </prosody>
          </voice>
        </speak>`
      _wsConnect.send(transport.ssmlMessage(requestId, ssml))
    } catch (err) {
      _wsConnect.close()
      if (readableStream) readableStream.destroy(err as Error)
      throw new Error(`Failed to send SSML request: ${(err as Error).message}`)
    }

    // 立即返回
    if (outputType === 'stream') {
      return readableStream!
    } else if (outputType === 'buffer') {
      return new Promise<Buffer>((resolve, reject) => {
        resolveBuffer = resolve
        rejectBuffer = reject
      })
    } else if (outputType === 'file') {
      return new Promise<void>((resolve, reject) => {
        resolveFile = resolve
        rejectFile = reject
      })
    } else {
      throw new Error(`Invalid output type: ${outputType}`)
    }
  }
}

export { EdgeTTS }
