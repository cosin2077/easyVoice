/**
 * Azure Speech transport against a local mock of the Azure TTS WebSocket service
 * (no network, no real key). Frames mirror what the Speech SDK sends/receives.
 */
import { AddressInfo } from 'node:net'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IncomingMessage } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { EdgeTTS } from '../src/lib/node-edge-tts/edge-tts-fixed'
import {
  AzureTransport,
  EdgeTransport,
  parseFrame,
  SpeechTransport,
} from '../src/lib/node-edge-tts/transport'
import { resolveTransports } from '../src/services/speechProvider'

const AUDIO = [Buffer.from('ID3-part-1'), Buffer.from('part-2')]

/** `<uint16 BE header length><headers><body>`; Path deliberately not the last header. */
function binaryFrame(headers: string, body: Buffer) {
  const head = Buffer.from(headers, 'utf8')
  const len = Buffer.alloc(2)
  len.writeUInt16BE(head.length)
  return Buffer.concat([len, head, body])
}

const textFrame = (path: string, requestId: string, body: unknown) =>
  `X-RequestId:${requestId}\r\nContent-Type:application/json; charset=utf-8\r\nPath:${path}\r\n\r\n${JSON.stringify(body)}`

interface Recorded {
  headers: IncomingMessage['headers']
  url: string
  messages: string[]
}

async function startMockAzure(opts: { rejectWith?: number } = {}) {
  const recorded: Recorded[] = []
  const wss = new WebSocketServer({
    port: 0,
    verifyClient: (_info, cb) => (opts.rejectWith ? cb(false, opts.rejectWith) : cb(true)),
  })
  wss.on('connection', (ws: WebSocket, req) => {
    const rec: Recorded = { headers: req.headers, url: req.url || '', messages: [] }
    recorded.push(rec)
    ws.on('message', (raw) => {
      const msg = raw.toString()
      rec.messages.push(msg)
      if (!msg.startsWith('Path:ssml')) return
      const requestId = /X-RequestId:(\w+)/.exec(msg)![1]
      ws.send(textFrame('turn.start', requestId, { context: { serviceTag: 'x' } }))
      ws.send(textFrame('response', requestId, { audio: { streamId: 's1' } }))
      ws.send(
        textFrame('audio.metadata', requestId, {
          Metadata: [
            {
              Type: 'WordBoundary',
              Data: {
                Offset: 500_000,
                Duration: 3_000_000,
                text: { Text: 'Hello', Length: 5, BoundaryType: 'WordBoundary' },
              },
            },
          ],
        }),
      )
      for (const chunk of AUDIO) {
        ws.send(binaryFrame(`Path:audio\r\nX-RequestId:${requestId}\r\nX-StreamId:s1\r\n`, chunk))
      }
      ws.send(textFrame('turn.end', requestId, {}))
    })
  })
  await new Promise<void>((r) => wss.on('listening', () => r()))
  const port = (wss.address() as AddressInfo).port
  return { wss, recorded, endpoint: `ws://127.0.0.1:${port}/tts/cognitiveservices/websocket/v1` }
}

describe('parseFrame', () => {
  test('binary frame uses the length prefix, whatever the header order', () => {
    const f = parseFrame(
      binaryFrame('X-RequestId:a\r\nPath: audio\r\nX-StreamId:1\r\n', Buffer.from('mp3')),
      true,
    )
    expect(f.path).toBe('audio')
    expect(f.body.toString()).toBe('mp3')
  })
  test('Edge-style binary frame still parses', () => {
    const f = parseFrame(
      binaryFrame('X-RequestId:a\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n', Buffer.from('xyz')),
      true,
    )
    expect(f).toEqual({ path: 'audio', body: Buffer.from('xyz') })
  })
  test('text frame splits headers from JSON body', () => {
    const f = parseFrame(Buffer.from(textFrame('audio.metadata', 'r', { a: 1 })), false)
    expect(f.path).toBe('audio.metadata')
    expect(JSON.parse(f.body.toString())).toEqual({ a: 1 })
  })
})

describe('Azure Speech transport (mock service)', () => {
  let mock: Awaited<ReturnType<typeof startMockAzure>>
  afterEach(async () => new Promise<void>((r) => mock.wss.close(() => r())))

  test('handshake, setup messages and synthesis round-trip', async () => {
    mock = await startMockAzure()
    const dir = await mkdtemp(join(tmpdir(), 'azure-tts-'))
    const subtitlePath = join(dir, 'seg.json')
    const tts = new EdgeTTS({
      voice: 'zh-CN-XiaoxiaoNeural',
      lang: 'zh-CN',
      outputFormat: 'audio-24khz-96kbitrate-mono-mp3',
      rate: '+10%',
      timeout: 5000,
      transports: [new AzureTransport({ key: 'test-key', endpoint: mock.endpoint })],
    })
    const buf = await tts.ttsPromise('Hello <world>', {
      outputType: 'buffer',
      saveSubtitles: true,
      audioPath: join(dir, 'seg.mp3'),
      subtitlePath,
    })

    expect(Buffer.isBuffer(buf)).toBe(true)
    expect((buf as Buffer).equals(Buffer.concat(AUDIO))).toBe(true)
    expect(tts.lastTransport).toBe('azure')

    const [rec] = mock.recorded
    expect(rec.headers['ocp-apim-subscription-key']).toBe('test-key')
    expect(rec.headers['x-connectionid']).toMatch(/^[0-9a-f]{32}$/)
    expect(rec.url).toBe('/tts/cognitiveservices/websocket/v1')

    const paths = rec.messages.map((m) => /^Path:([\w.]+)/.exec(m)?.[1])
    expect(paths).toEqual(['speech.config', 'synthesis.context', 'ssml'])
    const ids = rec.messages.map((m) => /X-RequestId:(\w+)/.exec(m)?.[1])
    expect(new Set(ids).size).toBe(1)

    const ctx = JSON.parse(parseFrame(Buffer.from(rec.messages[1]), false).body.toString())
    expect(ctx.synthesis.audio.outputFormat).toBe('audio-24khz-96kbitrate-mono-mp3')
    expect(ctx.synthesis.audio.metadataOptions.wordBoundaryEnabled).toBe(true)

    const ssml = parseFrame(Buffer.from(rec.messages[2]), false).body.toString()
    expect(ssml.startsWith('<speak')).toBe(true)
    expect(ssml).toContain('<voice name="zh-CN-XiaoxiaoNeural">')
    expect(ssml).toContain('rate="+10%"')
    expect(ssml).toContain('Hello &lt;world&gt;')

    const doc = JSON.parse(await readFile(subtitlePath, 'utf8'))
    expect(doc.cues[0]).toMatchObject({ start: 50, end: 350 })
  })

  test('401 surfaces an Azure-specific hint and is not retried', async () => {
    mock = await startMockAzure({ rejectWith: 401 })
    const tts = new EdgeTTS({
      timeout: 5000,
      transports: [new AzureTransport({ key: 'bad', endpoint: mock.endpoint })],
    })
    await expect(tts.ttsPromise('Hello world')).rejects.toThrow(/401.*AZURE_SPEECH_KEY/)
  })

  test('falls back to Azure when the primary transport cannot connect', async () => {
    mock = await startMockAzure()
    const broken: SpeechTransport = {
      ...new EdgeTransport(),
      name: 'edge',
      url: () => 'ws://127.0.0.1:1/unreachable',
      wsOptions: () => ({ headers: {} }),
      setupMessages: () => [],
      ssmlMessage: (id, ssml) => ssml,
    }
    const tts = new EdgeTTS({
      timeout: 5000,
      transports: [broken, new AzureTransport({ key: 'k', endpoint: mock.endpoint })],
    })
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const buf = await tts.ttsPromise('Hello world', { outputType: 'buffer' })
    warn.mockRestore()
    expect((buf as Buffer).length).toBeGreaterThan(0)
    expect(tts.lastTransport).toBe('azure')
  })
})

describe('resolveTransports (operator env only)', () => {
  const names = (env: Record<string, string>) => resolveTransports(env).map((t) => t.name)

  test('defaults to Edge', () => {
    expect(names({})).toEqual(['edge'])
  })
  test('azure needs key and region or endpoint', () => {
    expect(() => names({ TTS_PROVIDER: 'azure' })).toThrow(/AZURE_SPEECH_KEY/)
    expect(() => names({ TTS_PROVIDER: 'azure', AZURE_SPEECH_KEY: 'k' })).toThrow(
      /AZURE_SPEECH_REGION/,
    )
    expect(
      names({ TTS_PROVIDER: 'azure', AZURE_SPEECH_KEY: 'k', AZURE_SPEECH_REGION: 'eastasia' }),
    ).toEqual(['azure'])
  })
  test('region builds the official endpoint', () => {
    const [t] = resolveTransports({
      TTS_PROVIDER: 'Azure',
      AZURE_SPEECH_KEY: 'k',
      AZURE_SPEECH_REGION: 'eastasia',
    })
    expect(t.url()).toBe(
      'wss://eastasia.tts.speech.microsoft.com/tts/cognitiveservices/websocket/v1',
    )
  })
  test('edge with fallback enabled', () => {
    expect(
      names({ AZURE_TTS_FALLBACK: 'true', AZURE_SPEECH_KEY: 'k', AZURE_SPEECH_REGION: 'westus' }),
    ).toEqual(['edge', 'azure'])
  })
  test('rejects unknown provider and non-websocket endpoint', () => {
    expect(() => names({ TTS_PROVIDER: 'polly' })).toThrow(/Unknown TTS_PROVIDER/)
    expect(() =>
      names({
        TTS_PROVIDER: 'azure',
        AZURE_SPEECH_KEY: 'k',
        AZURE_SPEECH_ENDPOINT: 'https://x.example/v1',
      }),
    ).toThrow(/wss:/)
  })
})
