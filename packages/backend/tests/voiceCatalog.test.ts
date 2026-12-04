import { createServer, IncomingHttpHeaders, Server } from 'node:http'
import { AddressInfo } from 'node:net'
import { AzureTransport, EdgeTransport } from '../src/lib/node-edge-tts/transport'
import {
  getVoiceCatalog,
  mapAzureVoices,
  resetVoiceCatalogCache,
  staticVoiceList,
} from '../src/services/voiceCatalog.service'
import { generateId } from '../src/utils'

// Trimmed real entries from Azure's /cognitiveservices/voices/list
const AZURE_LIST = [
  {
    ShortName: 'zh-CN-XiaoxiaoNeural',
    DisplayName: 'Xiaoxiao',
    LocalName: '晓晓',
    Gender: 'Female',
    Locale: 'zh-CN',
    StyleList: ['chat', 'cheerful'],
    VoiceType: 'Neural',
    Status: 'GA',
    VoiceTag: { TailoredScenarios: ['Chat', 'Audiobooks'], VoicePersonalities: ['Warm'] },
  },
  {
    ShortName: 'zh-CN-Xiaochen:DragonHDLatestNeural',
    DisplayName: 'Xiaochen Dragon HD Latest',
    LocalName: 'Xiaochen Dragon HD Latest',
    Gender: 'Female',
    Locale: 'zh-CN',
    VoiceType: 'NeuralHD',
    Status: 'GA',
  },
  {
    ShortName: 'zh-Multitalker:DragonHDLatestNeural',
    Gender: 'Neutral',
    Locale: 'en-US',
    Status: 'Preview',
  },
  { ShortName: 'en-US-OldNeural', Gender: 'Male', Locale: 'en-US', Status: 'Deprecated' },
]

describe('mapAzureVoices', () => {
  test('keeps the page shape and drops unusable voices', () => {
    const out = mapAzureVoices(AZURE_LIST)
    expect(out.map((v) => v.Name)).toEqual([
      'zh-CN-XiaoxiaoNeural',
      'zh-CN-Xiaochen:DragonHDLatestNeural',
    ])
    expect(out[0]).toMatchObject({
      Name: 'zh-CN-XiaoxiaoNeural',
      Gender: 'Female',
      ContentCategories: ['Chat', 'Audiobooks'],
      VoicePersonalities: ['Warm'],
      LocalName: '晓晓',
      StyleList: ['chat', 'cheerful'],
    })
    expect(out[1]).toMatchObject({
      ContentCategories: [],
      VoicePersonalities: [],
      VoiceType: 'NeuralHD',
    })
  })
})

describe('getVoiceCatalog', () => {
  let server: Server
  let hits = 0
  let lastHeaders: IncomingHttpHeaders = {}
  let status = 200

  beforeEach(async () => {
    resetVoiceCatalogCache()
    hits = 0
    status = 200
    server = createServer((req, res) => {
      hits++
      lastHeaders = req.headers
      if (req.url !== '/cognitiveservices/voices/list') return res.writeHead(404).end()
      res
        .writeHead(status, { 'Content-Type': 'application/json' })
        .end(status === 200 ? JSON.stringify(AZURE_LIST) : '')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  })
  afterEach(() => new Promise<void>((r) => server.close(() => r())))

  const azure = () =>
    new AzureTransport({
      key: 'test-key',
      endpoint: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/tts/cognitiveservices/websocket/v1`,
    })

  test('Edge primary serves the built-in list (Azure fallback does not change it)', async () => {
    const voices = await getVoiceCatalog([new EdgeTransport(), azure()])
    expect(voices.length).toBe(staticVoiceList().length)
    expect(hits).toBe(0)
  })

  test('Azure primary serves the live catalog with the key, cached', async () => {
    const t = [azure()]
    const first = await getVoiceCatalog(t)
    expect(first.map((v) => v.Name)).toContain('zh-CN-Xiaochen:DragonHDLatestNeural')
    expect(lastHeaders['ocp-apim-subscription-key']).toBe('test-key')
    await getVoiceCatalog(t)
    expect(hits).toBe(1)
  })

  test('concurrent first requests share one upstream call', async () => {
    const t = [azure()]
    await Promise.all([getVoiceCatalog(t), getVoiceCatalog(t), getVoiceCatalog(t)])
    expect(hits).toBe(1)
  })

  test('Azure failure falls back to the built-in list and retries later', async () => {
    status = 401
    const t = [azure()]
    const voices = await getVoiceCatalog(t)
    expect(voices.length).toBe(staticVoiceList().length)
    status = 200
    await getVoiceCatalog(t) // still inside the retry window
    expect(hits).toBe(1)
    const later = await getVoiceCatalog(t, Date.now() + 6 * 60 * 1000)
    expect(later.map((v) => v.Name)).toContain('zh-CN-XiaoxiaoNeural')
    expect(hits).toBe(2)
  })
})

test('generated file ids never carry the ":" of HD voice names', () => {
  expect(generateId('zh-CN-Xiaochen:DragonHDLatestNeural', '你好世界')).toMatch(
    /^zh-CN-Xiaochen-DragonHDLatestNeural-你好世界-\d+\.mp3$/,
  )
})
