<template>
  <div class="novel-to-audio-container">
    <div class="header">
      <h1>文本转语音</h1>
      <p class="subtitle">自然朗读 · 多语种 · 可选 AI 分角</p>
    </div>

    <el-row :gutter="20">
      <el-col :xs="24" :sm="24" :md="16">
        <el-card class="input-card">
          <template #header>
            <div class="card-header">
              <span>文本输入</span>
              <el-button class="ev-danger-text" text size="small" @click="clearText">清空</el-button>
            </div>
          </template>
          <el-input
            v-model="audioConfig.inputText"
            type="textarea"
            placeholder="在此粘贴小说、对话或旁白… 也可用下方「填入示例」"
            :rows="12"
            resize="none"
            class="main-textarea"
          />
          <div class="text-toolbar">
            <el-button size="small" text type="primary" @click="fillSample">填入示例</el-button>
            <span class="hint">支持 .txt 拖拽上传 · 长文本自动流式生成 · 插入停顿写 <code class="kbd">(((停顿2秒)))</code></span>
          </div>
          <div class="upload-area">
            <el-upload
              drag
              action="#"
              :auto-upload="false"
              :on-change="handleFile"
              :show-file-list="false"
              accept=".txt"
            >
              <el-icon class="el-icon--upload"><upload-filled /></el-icon>
              <div class="el-upload__text">拖拽文件到此处或 <em>点击上传</em></div>
              <template #tip>
                <div class="el-upload__tip">支持 .txt 文本文件</div>
              </template>
            </el-upload>
          </div>
        </el-card>
      </el-col>

      <!-- 右侧：语音设置和控制 -->
      <el-col :xs="24" :sm="24" :md="8">
        <el-card class="settings-card">
          <template #header>
            <div class="card-header">
              <span>语音设置</span>
            </div>
          </template>

          <!-- 语音选择模式切换 -->
          <div class="voice-mode-selector">
            <el-radio-group v-model="audioConfig.voiceMode" size="large">
              <el-radio-button label="preset">预设语音</el-radio-button>
              <el-radio-button label="ai">
                  AI 推荐
                  <Sparkles class="sparkles-icon" :size="16" :stroke-width="1.75" />
                </el-radio-button>
            </el-radio-group>
          </div>

          <!-- 预设语音选择 -->
          <div v-if="audioConfig.voiceMode === 'preset'" class="voice-selector">
            <el-form label-position="top" size="default">
              <el-form-item label="语言">
                <el-select
                  v-model="audioConfig.selectedLanguage"
                  placeholder="搜索语言 / 代码"
                  filterable
                  :filter-method="onLangFilter"
                  @visible-change="(v:boolean)=>!v && onLangFilter('')"
                  @change="filterVoices"
                >
                  <el-option-group
                    v-for="group in languageGroups"
                    :key="group.label"
                    :label="group.label"
                  >
                    <el-option
                      v-for="lang in group.options"
                      :key="lang.code"
                      :label="lang.name"
                      :value="lang.code"
                    >
                      <span class="lang-opt">{{ lang.name }}</span>
                      <span class="lang-code">{{ lang.code }}</span>
                    </el-option>
                  </el-option-group>
                </el-select>
              </el-form-item>

              <el-form-item label="性别">
                <el-select
                  v-model="audioConfig.selectedGender"
                  placeholder="选择性别"
                  @change="filterVoices"
                >
                  <el-option label="全部" value="All" />
                  <el-option label="男性" value="Male" />
                  <el-option label="女性" value="Female" />
                </el-select>
              </el-form-item>

              <el-form-item label="语音">
                <el-select v-model="audioConfig.selectedVoice" placeholder="选择语音" filterable>
                  <el-option
                    v-for="voice in filteredVoices"
                    :key="voice.Name"
                    :label="voiceDisplay(voice)"
                    :value="voice.Name"
                  >
                    <div class="voice-option">
                      <span>{{ voiceDisplay(voice) }}</span>
                      <span class="voice-meta">{{ voice.Name.split('-').slice(0,2).join('-') }}</span>
                    </div>
                  </el-option>
                </el-select>
              </el-form-item>

              <el-form-item label="语速">
                <el-slider
                  v-model="audioConfig.rate"
                  :min="-99"
                  :max="99"
                  :format-tooltip="formatRate"
                />
              </el-form-item>

              <el-form-item label="音量">
                <el-slider
                  v-model="audioConfig.volume"
                  :min="-99"
                  :max="99"
                  :format-tooltip="formatVolume"
                />
              </el-form-item>
              <el-form-item label="音调">
                <el-slider
                  v-model="audioConfig.pitch"
                  :min="-99"
                  :max="99"
                  :format-tooltip="formatPitch"
                />
              </el-form-item>
            </el-form>
          </div>

          <div v-else class="ai-settings">
            <p class="ai-help">
              用大模型按角色 / 旁白自动分配音色与语速，兼容 OpenAI Chat Completions。密钥只保存在本机浏览器，生成时随请求交给 EasyVoice 服务端去调用该 API，服务端不会保存。
            </p>
            <div v-if="serverLlm.available" class="server-llm">
              <span class="server-llm-dot" />
              <span>
                服务器已配置 AI：<b>{{ serverLlm.model }}</b> · {{ serverLlm.host }}。<span class="muted">Key 留空即直接使用（密钥不会下发到浏览器）。</span>
              </span>
            </div>
            <el-form label-position="top" require-asterisk-position="right">
              <el-form-item label="API Base URL" :required="!usingServerLlm">
                <el-input
                  v-model="audioConfig.openaiBaseUrl"
                  clearable
                  :disabled="usingServerLlm"
                  :placeholder="usingServerLlm ? '使用服务器配置' : 'https://api.openai.com/v1'"
                />
              </el-form-item>
              <el-form-item label="API Key" :required="!serverLlm.available">
                <el-input
                  v-model="audioConfig.openaiKey"
                  type="password"
                  show-password
                  clearable
                  :placeholder="serverLlm.available ? '留空使用服务器配置' : 'sk-…'"
                  autocomplete="off"
                />
              </el-form-item>
              <el-form-item label="模型" :required="!usingServerLlm">
                <el-input
                  v-model="audioConfig.openaiModel"
                  clearable
                  :placeholder="usingServerLlm ? `默认 ${serverLlm.model}` : 'gpt-4o-mini'"
                />
              </el-form-item>
            </el-form>
          </div>

          <div class="preview-section">
            <el-form-item label="试听文本" class="preview-field">
              <div class="preview-row">
                <el-input
                  v-model="audioConfig.previewText"
                  placeholder="短句试听"
                  :disabled="!canPreview"
                  clearable
                />
                <el-button
                  class="ev-ghost"
                  @click="previewAudio"
                  :disabled="!canPreview || previewLoading"
                  :loading="previewLoading"
                >
                  试听
                </el-button>
              </div>
            </el-form-item>
            <audio
              ref="audioPlayer"
              v-show="audioConfig.previewAudioUrl"
              controls="false"
              class="preview-audio"
              :src="audioConfig.previewAudioUrl"
            ></audio>
          </div>
        </el-card>
      </el-col>
    </el-row>
    <div v-if="langMismatch" class="mismatch-banner">
      <span>{{ langMismatch }}</span>
      <el-button size="small" type="primary" text @click="applySuggestedVoice">一键切换音色</el-button>
    </div>
    <div class="action-area" :class="{ sticky: true }">
      <div ref="actionRow" class="action-row">
        <el-button
          v-if="!generating"
          type="primary"
          size="large"
          class="primary-cta"
          @click="handleGenerate"
          :disabled="!canGenerate"
        >
          生成语音
        </el-button>
        <el-button
          v-else
          size="large"
          class="primary-cta ev-ghost stop-cta"
          @click="cancelGenerate"
        >
          停止生成
        </el-button>
        <el-button class="ev-ghost" :disabled="generating" size="large" @click="reset">重置</el-button>
      </div>
      <el-progress
        v-if="generating || showDoneProgress"
        class="inline-progress"
        :stroke-width="8"
        :percentage="progressIndeterminate ? 100 : generationStore.progress"
        :indeterminate="progressIndeterminate"
        :format="progressText"
        :color="customColors"
      />
      <StreamButton
        ref="audioPlayerRef"
        v-if="showStreamButton"
        :duration="streamDuration"
        :streaming="generating"
        @close="handleClose"
      />
    </div>
    <DownloadList />
  </div>
</template>

<script setup lang="ts">
import { AxiosError } from 'axios'
import { Sparkles } from 'lucide-vue-next'
import { ref, computed, onMounted, watch, onBeforeMount, onBeforeUnmount, nextTick } from 'vue'
import { GenerationRun, isAbortError } from '@/utils/generationRun'
import { createStreamProgress, estimateSpeechSeconds } from '@/utils/streamProgress'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useGenerationStore } from '@/stores/generation'
import { UploadFilled } from '@element-plus/icons-vue'
import { createAudioStreamProcessor } from '@/utils'
import { celebrate } from '@/utils/celebrate'
import { useAudioConfigStore, type AudioConfig } from '@/stores/audioConfig'
import { defaultVoiceList, previewTextSelect } from '@/constants/voice'
import { buildLanguageOptions, filterLanguageOptions } from '@/constants/locales'
import {
  formatTime,
  friendlyVoiceName,
  looksLikeChinese,
  looksLikeEnglish,
  voiceDisplayName,
} from '@/utils/format'
import DownloadList from '@/components/DownloadList.vue'
import Notification from '@/assets/notification.mp3'
import StreamButton from '@/components/StreamButton.vue'
import {
  generateTTS,
  getVoiceList,
  type Voice,
  type GenerateResponse,
  type LlmServerConfig,
  createTaskStream,
  getLlmConfig,
} from '@/api/tts'

const generationStore = useGenerationStore()
const configStore = useAudioConfigStore()
const { audioConfig } = configStore

const streamDuration = ref<number>(0)

const generating = ref(false)
/** short texts use one request without incremental data: show an indeterminate bar */
const progressIndeterminate = ref(false)
/** keep the bar visible at 100% briefly after success */
const showDoneProgress = ref(false)
let doneProgressTimer: ReturnType<typeof setTimeout> | undefined
const previewLoading = ref(false)
const showStreamButton = ref(false)

const successAudio = ref<HTMLAudioElement>()
const audioPlayer = ref<HTMLAudioElement>()
/** confetti origin: the action row persists while the generate/stop buttons swap */
const actionRow = ref<HTMLElement | null>(null)

const voiceList = ref<Voice[]>(defaultVoiceList)
const audioPlayerRef = ref<InstanceType<typeof StreamButton> | null>(null)
const processor = ref<ReturnType<typeof createAudioStreamProcessor> | null>(null)

const languages = ref(buildLanguageOptions(defaultVoiceList))
/** single accent for progress, matching the primary action */
const customColors = 'var(--ev-accent)'

const handleClose = (realClose: () => void) => {
  if (generating.value) {
    ElMessageBox.confirm('确定关闭吗，这将停止当前的生成任务', '操作提示', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning',
    }).then(() => {
      realClose()
      run.cancel()
      processor.value?.stop?.()
      resetGeneratingUi()
      showStreamButton.value = false
    })
  } else {
    realClose()
    showStreamButton.value = false
  }
}
const reset = () => {
  ElMessageBox.confirm('确定将配置重置为初始状态', '操作提示', {
    confirmButtonText: '确定',
    cancelButtonText: '取消',
    type: 'warning',
  }).then(() => {
    configStore.reset()
  })
}
const updateConfig = (prop: keyof AudioConfig, value: string) => {
  configStore.updateConfig(prop, value)
}
const betterShowCN = (voiceList: Voice[]) =>
  voiceList.map((voice) => ({
    ...voice,
    cnName: friendlyVoiceName(voice.Name, voice.Gender, voiceDisplayName(voice.Name)),
  }))
const langQuery = ref('')
const onLangFilter = (q: string) => {
  langQuery.value = q || ''
}
const filteredLangOptions = computed(() =>
  filterLanguageOptions(langQuery.value, languages.value as any)
)
const languageGroups = computed(() => {
  const map = new Map<string, { code: string; name: string; group?: string }[]>()
  for (const lang of filteredLangOptions.value as any[]) {
    const g = lang.group || '其他'
    if (!map.has(g)) map.set(g, [])
    map.get(g)!.push(lang)
  }
  const entries = [...map.entries()]
  // Flatten groups with a single locale: use language name as group label (e.g. 日语)
  return entries.map(([label, options]) => {
    if (options.length === 1) {
      const only = options[0]
      const langName = (only.name || '').split('（')[0] || label
      return { label: langName, options }
    }
    return { label, options }
  })
})
const voiceDisplay = (voice: Voice) =>
  voice.cnName || friendlyVoiceName(voice.Name, voice.Gender, voiceDisplayName(voice.Name))

const SAMPLE_TEXT =
  '春江潮水连海平，海上明月共潮生。\n滟滟随波千万里，何处春江无月明。'
const fillSample = () => updateConfig('inputText', SAMPLE_TEXT)

const suggestedVoice = ref('')
const langMismatch = computed(() => {
  const text = audioConfig.inputText || ''
  const voice = audioConfig.selectedVoice || ''
  if (audioConfig.voiceMode !== 'preset' || !text.trim() || !voice) {
    suggestedVoice.value = ''
    return ''
  }
  if (looksLikeChinese(text) && voice.startsWith('en')) {
    suggestedVoice.value = 'zh-CN-XiaoxiaoNeural'
    return '检测到中文文本，当前却是英文音色。'
  }
  if (looksLikeEnglish(text) && voice.startsWith('zh')) {
    suggestedVoice.value = 'en-US-JennyNeural'
    return '检测到英文文本，当前却是中文音色。'
  }
  suggestedVoice.value = ''
  return ''
})
const applySuggestedVoice = () => {
  if (!suggestedVoice.value) return
  const v = suggestedVoice.value
  const loc = v.split('-').slice(0, 2).join('-')
  updateConfig('selectedLanguage', loc)
  updateConfig('selectedVoice', v)
}

/** One generation run at a time; see utils/generationRun.ts for the state machine. */
const run = new GenerationRun()
const resetGeneratingUi = () => {
  showDoneProgress.value = false
  generating.value = false
  generationStore.updateProgress(0)
}
const cancelGenerate = () => {
  // already complete (body fully read) -> let the success path win
  if (processor.value?.isFinished?.() && run.state === 'running') return
  if (!run.cancel()) return
  processor.value?.stop?.()
  showStreamButton.value = false
  streamDuration.value = 0
  resetGeneratingUi()
  ElMessage.info('已停止生成')
}


const filteredVoices = computed(() => {
  return betterShowCN(
    voiceList.value.filter((voice) => {
      const matchLanguage = voice.Name.startsWith(audioConfig.selectedLanguage)
      const matchGender =
        audioConfig.selectedGender === 'All' || voice.Gender === audioConfig.selectedGender
      return matchLanguage && matchGender
    })
  )
})

/** Server-side AI endpoint (OPENAI_* env). Exposes model + host only. */
const serverLlm = ref<LlmServerConfig>({ available: false, model: '', host: '' })
/** No key typed and the server has its own endpoint: use it (key stays on the server). */
const usingServerLlm = computed(() => serverLlm.value.available && !audioConfig.openaiKey.trim())

const canGenerate = computed(() => {
  const { inputText, voiceMode, openaiBaseUrl, openaiKey, openaiModel, selectedVoice } = audioConfig
  if (!inputText.trim()) return false

  if (voiceMode === 'preset') {
    return !!selectedVoice
  }
  if (usingServerLlm.value) return true
  return !!(openaiBaseUrl && openaiKey && openaiModel)
})

/** Elapsed time for the current run (#11). */
const elapsedSec = ref(0)
let elapsedTimer: ReturnType<typeof setInterval> | undefined
watch(generating, (on) => {
  clearInterval(elapsedTimer)
  if (!on) return
  const t0 = Date.now()
  elapsedSec.value = 0
  elapsedTimer = setInterval(() => (elapsedSec.value = (Date.now() - t0) / 1000), 250)
})
const progressText = (pct: number) => {
  const t = formatTime(elapsedSec.value)
  if (!generating.value) return `完成 · 用时 ${t}`
  return progressIndeterminate.value ? `生成中… ${t}` : `${Math.floor(pct)}% · ${t}`
}

const canPreview = computed(() => {
  const { voiceMode, selectedVoice } = audioConfig
  if (voiceMode === 'preset') {
    return !!selectedVoice
  } else {
    return true
  }
})

const formatRate = (val: number) => {
  return val > 0 ? `+${val}%` : `${val}%`
}
const formatVolume = (val: number) => {
  return val >= 0 ? `+${val}%` : `${val}%`
}

const formatPitch = (val: number) => {
  return val >= 0 ? `+${val}Hz` : `${val}Hz`
}
watch(
  () => audioConfig.selectedLanguage,
  (value, oldValue) => {
    if (value === oldValue) return
    const matchLang = /([a-zA-Z]{2,5}-[a-zA-Z]{2,5}\b)/.exec(value)?.[1]
    if (matchLang && matchLang in previewTextSelect) {
      updateConfig(`previewText`, previewTextSelect[matchLang as keyof typeof previewTextSelect])
    }
  }
)
const handleStreamError = async (error: AxiosError) => {
  if (
    error?.response?.headers['content-type']?.includes('application/json') &&
    error?.response?.data instanceof ReadableStream
  ) {
    const responseData = JSON.parse(await new Response(error.response.data as any).text())
    error.response.data = responseData
  }
}
const commonErrorHandler = async (error: unknown) => {
  if (error instanceof AxiosError) {
    const status = error.status
    await handleStreamError(error)
    switch (status) {
      case 400:
        return handle400(error)
      case 429:
        return handle429(error)
      case 500:
        return handle500(error)
      default:
        ElMessage.error('请求失败！')
    }
  }
}

const handle400 = (error: AxiosError) => {
  const { errors, message } = error?.response?.data as any
  if (message) {
    if (message === 'English model cannot process non-English text') {
      ElMessage.error(`英文模型不支持转中文语音哦！请切换模型到中文！`)
    } else {
      ElMessage.error(message)
    }
  } else if (errors?.length) {
    ElMessage.error(errors[0].message)
  } else {
    ElMessage.error(error.message || '操作失败!')
  }
}
const handle429 = (error: unknown) => {
  if (error instanceof AxiosError) {
    if (error.status === 429) {
      ElMessage.error('请求太快啦，小服务器扛不住！请稍后再试')
    }
  }
}
const handle500 = (error: AxiosError) => {
  const { message } = error?.response?.data as any
  if (message) {
    ElMessage.error(message)
  } else {
    ElMessage.error(error.message || '操作失败!')
  }
}
const playSuccessSound = () => {
  if (successAudio.value) {
    successAudio.value.currentTime = 0
    successAudio.value.play().catch((error) => {
      console.error('播放音效失败:', error)
    })
  }
}

const handleFile = (file: any) => {
  const reader = new FileReader()
  const { name, type } = file.raw
  if (type !== 'text/plain') {
    ElMessage.error('请上传 txt 文本！')
    console.log(name, type)
    return
  }
  reader.onload = (e) => {
    updateConfig('inputText', e.target?.result as string)
  }
  reader.onerror = () => {
    ElMessage.error('文件读取错误，请上传 txt 文本！')
  }
  reader.readAsText(file.raw)
}

const clearText = () => {
  updateConfig('inputText', '')
}

const filterVoices = () => {
  const { selectedVoice } = audioConfig
  // keep the current voice when it still matches the new language/gender filter
  if (filteredVoices.value.some((v) => v.Name === selectedVoice)) return
  if (filteredVoices.value.length > 0) {
    updateConfig('selectedVoice', filteredVoices.value[0].Name)
  } else {
    updateConfig('selectedVoice', '')
  }
}

const buildParams = (text: string) => {
  const { selectedVoice, rate, pitch, volume, openaiBaseUrl, openaiKey, openaiModel, voiceMode } =
    audioConfig
  const params: any = {
    text: text.trim(),
  }

  if (voiceMode === 'preset') {
    params.voice = selectedVoice
    params.rate = `${rate > 0 ? '+' : ''}${rate}%`
    params.pitch = `${pitch > 0 ? '+' : ''}${pitch}Hz`
    params.volume = `${volume > 0 ? '+' : ''}${volume}%`
  } else {
    params.useLLM = true
    if (usingServerLlm.value) {
      // server key is only lent to the server's own base URL, so send no URL/key
      if (openaiModel.trim()) params.openaiModel = openaiModel.trim()
    } else {
      params.openaiBaseUrl = openaiBaseUrl
      params.openaiKey = openaiKey
      params.openaiModel = openaiModel
    }
  }
  return params
}

const previewAudio = async () => {
  const { previewText } = audioConfig
  if (!previewText.trim() || !canPreview.value) return
  previewLoading.value = true
  try {
    const params = buildParams(previewText)
    const { data } = await generateTTS(params)
    if (data?.audio) {
      updateConfig('previewAudioUrl', data?.audio)
    }
    playSuccessSound()
    setTimeout(audioPlayer?.value!.play)
  } catch (error) {
    console.error('Preview failed:', error)
    commonErrorHandler(error)
  } finally {
    previewLoading.value = false
  }
}

const handleGenerate = async () => {
  const { inputText } = audioConfig
  if (!inputText.trim() || !canGenerate.value) return
  if (langMismatch.value) {
    try {
      await ElMessageBox.confirm(
        langMismatch.value + ' 仍要继续，或先一键切换音色？',
        '语言与音色不匹配',
        {
          confirmButtonText: '一键切换并继续',
          cancelButtonText: '仍用当前音色',
          distinguishCancelAndClose: true,
          type: 'warning',
        }
      )
      applySuggestedVoice()
    } catch (e) {
      if (e === 'close') return
    }
  }
  if (inputText.length < 200) {
    console.warn('[handleGenerate]Input text is too short, generating directly...')
    generateAudio()
  } else {
    console.warn('[handleGenerate]Input text is long, creating task...')
    generateAudioTask()
  }
}
const updateAudioList = (data: GenerateResponse, runId: number) => {
  if (!run.finish(runId)) return
  const audioItem = {
    ...data,
    audio: data.audio,
    file: data.file,
    size: data.size,
    srt: data.srt,
    name: (audioConfig.inputText || '').replace(/\s+/g, ' ').trim().slice(0, 24),
    isDownloading: false,
    isSrtLoading: false,
    isPlaying: false,
    progress: 0,
  }
  const newAudioList = [...generationStore.audioList, audioItem]
  generationStore.updateAudioList(newAudioList)
  progressIndeterminate.value = false
  generationStore.updateProgress(100)
  showDoneProgress.value = true
  clearTimeout(doneProgressTimer)
  doneProgressTimer = setTimeout(() => (showDoneProgress.value = false), 1500)
  if ((data as any).warning) ElMessage.warning((data as any).warning)
  else ElMessage.success('语音生成成功！')
  playSuccessSound()
  generating.value = false

  celebrate(actionRow.value?.firstElementChild ?? actionRow.value, 300)
}
const failRun = (runId: number, error: unknown) => {
  if (!run.fail(runId)) return // cancelled/superseded: stay silent
  resetGeneratingUi()
  if (isAbortError(error)) return
  console.error('生成失败:', error)
  if (typeof error === 'string') ElMessage.error(error)
  else commonErrorHandler(error)
}

const generateAudio = async () => {
  const { inputText } = audioConfig
  if (!inputText.trim() || !canGenerate.value) return

  processor.value?.stop?.()
  generating.value = true
  progressIndeterminate.value = true
  generationStore.updateProgress(0)
  const { id: runId, signal } = run.start()

  try {
    const params = buildParams(inputText)
    const { data } = await generateTTS(params, signal)
    if (!data) {
      throw new Error(`no data returned from generateTTS`)
    }
    generationStore.updateProgress(100)
    updateAudioList(data, runId)
  } catch (error) {
    failRun(runId, error)
  }
}

const generateAudioTask = async () => {
  const { inputText } = audioConfig
  if (!inputText.trim() || !canGenerate.value) return
  processor.value?.stop?.()
  processor.value = null
  generating.value = true
  progressIndeterminate.value = false
  generationStore.updateProgress(0)
  streamDuration.value = 0
  const { id: runId, signal } = run.start()

  try {
    const params = buildParams(inputText)
    const streamResult = await createTaskStream(params, signal)
    if (!run.isLive(runId)) return
    // JSON cache/short-circuit response
    if (streamResult && typeof streamResult === 'object' && 'code' in (streamResult as any) && (streamResult as any).data) {
      generationStore.updateProgress(100)
      updateAudioList((streamResult as any).data, runId)
      return
    }
    const streamed = streamResult as { stream: ReadableStream; fileId?: string; warning?: string }
    if (streamed.warning === 'ai-fallback') {
      ElMessage.warning('AI 分角暂不可用，已用默认音色朗读（请检查 API 地址 / Key / 模型）')
    }
    const streamFileId = streamed.fileId
    showStreamButton.value = true
    const progress = createStreamProgress(estimateSpeechSeconds(params.text, audioConfig.rate))
    const onProgress = () => {
      if (!run.isLive(runId)) return
      // exact decoded length streamed so far (MP3 frame count), not audio.duration (Infinity under MSE)
      const loaded = processor.value?.getLoadedDuration?.() || 0
      streamDuration.value = loaded
      generationStore.updateProgress(progress.update(loaded))
    }
    const onFinished = (newAudioUrl: string, blobs: Blob[]) => {
      if (!run.isLive(runId)) return
      const finalDuration = processor.value?.getLoadedDuration?.() || 0
      const audioEl = audioPlayerRef.value?.audioRef
      if (audioEl) {
        const resumeAt = audioEl.currentTime || 0
        const wasPlaying = !audioEl.paused
        audioEl.addEventListener(
          'loadedmetadata',
          () => {
            audioEl.currentTime = resumeAt
            if (wasPlaying) audioEl.play().catch(() => {})
            audioPlayerRef.value?.refresh?.()
          },
          { once: true }
        )
        audioEl.src = newAudioUrl
      }
      streamDuration.value = finalDuration
      const name = streamFileId || `${params.voice}-${params.text.slice(0, 10)}-${Date.now()}`
      const srtName = typeof name === 'string' && name.endsWith('.mp3') ? name.replace(/\.mp3$/, '.srt') : undefined
      const result = {
        audio: newAudioUrl,
        file: name,
        id: name,
        name,
        blobs,
        duration: finalDuration,
        ...(srtName ? { srt: srtName } : {}),
      }
      generationStore.updateProgress(progress.done())
      updateAudioList(result as any, runId)
    }
    const onError = (msg: string) =>
      failRun(runId, `生成中断（${msg || '连接已断开'}），请重试`)
    processor.value = createAudioStreamProcessor(
      streamed.stream as unknown as ReadableStream,
      () => {},
      onProgress,
      onFinished,
      onError
    )
    await nextTick()
    const audioEl = audioPlayerRef.value?.audioRef
    if (audioEl && processor.value.audioUrl && run.isLive(runId)) audioEl.src = processor.value.audioUrl
  } catch (error) {
    failRun(runId, error)
  }
}
const beforeUnloadHandler = async (event: BeforeUnloadEvent) => {
  if (generationStore.audioList.length > 0) {
    // 同步阻止关闭，显示浏览器默认提示
    event.preventDefault()
    event.returnValue = '操作将删除页面上的所有音频文件，请确认已经下载！'
    return event.returnValue
  }

  if (generationStore.audioList.length > 0) {
    try {
      await ElMessageBox.confirm('操作将删除页面上的所有音频文件，请确认已经下载！', '操作提示', {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning',
      })
    } catch (error) {
      console.log(`取消关闭页面`)
      event.preventDefault()
      event.returnValue = ''
    }
  }
}

// 组件挂载时添加事件监听
onBeforeMount(() => {
  window.addEventListener('beforeunload', beforeUnloadHandler)
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', beforeUnloadHandler)
  clearInterval(elapsedTimer)
  processor.value?.stop?.()
})
onMounted(async () => {
  successAudio.value = new Audio(Notification)
  getLlmConfig()
    .then((c) => (serverLlm.value = c))
    .catch(() => {})
  try {
    const response = await getVoiceList()
    voiceList.value = response?.data!
    if (response?.data?.length) {
      languages.value = buildLanguageOptions(response.data)
    }
  } catch (error) {
    handle429(error)
  }
})
</script>

<style scoped lang="less">
.novel-to-audio-container {
  --ev-bg: #fafafa;
  --ev-panel: #ffffff;
  --ev-border: #e8e8e8;
  --ev-text: #1a1a1a;
  --ev-muted: #6b6b6b;
  --ev-radius: 10px;
  max-width: var(--ev-page-max);
  margin: 0 auto;
  /* horizontal gutter comes from the app shell */
  padding: clamp(1.25rem, 4vw, 2.5rem) 0 4rem;
  color: var(--ev-text);
  background: transparent;
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'PingFang SC',
    'Noto Sans SC', sans-serif;
}

.header {
  margin-bottom: 1.75rem;
}
.header h1 {
  font-size: 1.625rem;
  font-weight: 600;
  letter-spacing: -0.02em;
  margin: 0 0 0.35rem;
  color: var(--ev-text);
}
.subtitle {
  margin: 0;
  color: var(--ev-muted);
  font-size: 0.925rem;
}

.input-card,
.settings-card {
  border: 1px solid var(--ev-border) !important;
  border-radius: var(--ev-radius) !important;
  box-shadow: none !important;
  background: var(--ev-panel);
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-weight: 500;
  font-size: 0.9rem;
}

.upload-area {
  margin-top: 0.85rem;
}
.upload-area :deep(.el-upload-dragger) {
  border-radius: 8px;
  border-color: var(--ev-border);
  background: #fcfcfc;
  padding: 1.25rem;
}

.voice-mode-selector {
  margin-bottom: 1rem;
}
.voice-mode-selector :deep(.el-radio-button__inner) {
  border-radius: 8px !important;
}

.voice-selector,
.ai-settings {
  margin-top: 0.25rem;
}

.voice-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.sparkles-icon {
  margin-left: 4px;
  vertical-align: middle;
  color: var(--ev-accent);
}

.preview-section {
  margin-top: 1.25rem;
  padding-top: 1rem;
  border-top: 1px solid var(--ev-border);
}
.preview-audio {
  width: 100%;
  margin-top: 0.75rem;
}


.action-area {
  margin-top: 1.5rem;
  display: flex;
  gap: 0.75rem;
  flex-wrap: wrap;
  align-items: center;
}
.action-row :deep(.el-button) {
  font-weight: 500;
}
.action-row :deep(.el-button + .el-button) {
  margin-left: 0;
}
.stop-cta {
  --el-button-text-color: var(--ev-danger);
  --el-button-hover-text-color: var(--ev-danger);
  --el-button-hover-border-color: #e9c3c4;
  --el-button-hover-bg-color: #fdf6f6;
}

@media @bp-tablet {
  .header h1 {
    font-size: 1.375rem;
  }
  /* stacked layout: gap between the input card and the settings card */
  .input-card {
    margin-bottom: 16px;
  }
}

.main-textarea :deep(textarea) {
  font-size: 15px;
  line-height: 1.6;
  color: #1a1a1a;
}
/* stacked layouts: size the editor to the screen instead of a fixed 12 rows */
@media @bp-tablet {
  .main-textarea :deep(textarea) {
    height: clamp(180px, 38vh, 420px);
  }
}
@media @bp-short {
  .main-textarea :deep(textarea) {
    height: clamp(140px, 55vh, 260px);
  }
}
.text-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 10px 0 6px;
  flex-wrap: wrap;
}
.text-toolbar .hint,
.upload-area :deep(.el-upload__tip),
.ai-help {
  font-size: 13px;
  color: #525252;
  line-height: 1.45;
}
.upload-area :deep(.el-upload__text) {
  font-size: 14px;
  color: #3a3a3a;
}
.kbd {
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  padding: 1px 5px;
  border: 1px solid var(--ev-border);
  border-radius: 4px;
  background: #fafafa;
  color: #3a3a3a;
}
.lang-opt { float: left; }
.lang-code {
  float: right;
  color: #8a8a8a;
  font-size: 12px;
  margin-left: 12px;
}
.voice-meta {
  color: #6b6b6b;
  font-size: 12px;
}
.preview-row {
  display: flex;
  gap: 8px;
  width: 100%;
}
.preview-row .el-input { flex: 1; }
.preview-field { width: 100%; }
.ai-help {
  margin: 0 0 12px;
  padding: 10px 12px;
  background: var(--el-color-primary-light-9);
  border-radius: 8px;
  border: 1px solid var(--el-color-primary-light-8);
}
.ai-settings {
  min-height: 280px;
}
.server-llm {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: -4px 0 12px;
  padding: 8px 12px;
  border: 1px solid var(--ev-border);
  border-radius: 8px;
  font-size: 13px;
  color: #3a3a3a;
  line-height: 1.5;
}
.server-llm b { font-weight: 600; color: #1a1a1a; }
.server-llm .muted { color: #6b6b6b; }
.server-llm-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ev-accent);
  transform: translateY(-1px);
}
.inline-progress :deep(.el-progress__text) {
  min-width: 96px;
  font-size: 13px !important;
  color: #525252;
  font-variant-numeric: tabular-nums;
}
.sparkles-icon { color: var(--ev-accent); opacity: 0.9; }
.voice-mode-selector :deep(.el-radio-button.is-active .sparkles-icon) { color: inherit; opacity: 1; }
.mismatch-banner {
  flex-wrap: wrap;
  margin: 16px 0 0;
  padding: 10px 14px;
  background: #fff8e8;
  border: 1px solid #f0e0b2;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 14px;
  color: #5c4b1f;
}
.action-area.sticky {
  margin-top: 20px;
  padding: 14px;
  border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius);
  background: #fff;
  box-shadow: 0 1px 2px rgba(0,0,0,0.03);
}
.action-row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
}
.primary-cta { min-width: 148px; }
.inline-progress { margin-top: 12px; }
.settings-card, .input-card {
  margin-bottom: 0;
}
.el-form-item { margin-bottom: 14px; }
:deep(.el-form-item__label) {
  font-size: 13px;
  color: #3a3a3a;
  font-weight: 500;
}
:deep(.el-option-group__title) {
  font-size: 12px;
  color: #6b6b6b;
  font-weight: 600;
  padding: 8px 12px 4px;
}
/* Touch: nobody drags files on a phone/tablet; keep the picker compact. */
@media @bp-touch {
  .upload-area :deep(.el-upload-dragger) {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: var(--ev-touch);
    padding: 10px 12px;
  }
  .upload-area :deep(.el-icon--upload) {
    font-size: 22px;
    margin: 0;
    line-height: 1;
  }
  .upload-area :deep(.el-upload__tip) {
    display: none;
  }
  .card-header :deep(.el-button) {
    margin-right: -8px;
  }
  .main-textarea :deep(textarea) {
    font-size: 16px;
  }
}

/* Phone: the action bar docks to the bottom edge, clear of the home indicator. */
@media @bp-phone {
  .novel-to-audio-container {
    padding-bottom: 1.5rem;
  }
  .action-area.sticky {
    position: sticky;
    bottom: 0;
    z-index: 30;
    margin-left: calc(-1 * var(--ev-gutter));
    margin-right: calc(-1 * var(--ev-gutter));
    padding: 12px var(--ev-gutter) calc(12px + var(--ev-safe-bottom));
    border-width: 1px 0 0;
    border-radius: 14px 14px 0 0;
    box-shadow: 0 -6px 20px rgba(0, 0, 0, 0.06);
  }
  .action-area {
    gap: 0;
  }
  .action-row {
    width: 100%;
    flex-wrap: nowrap;
  }
  .primary-cta {
    flex: 1;
    min-width: 0;
  }
  .action-row > .el-button:not(.primary-cta) {
    flex: none;
    min-width: 88px;
  }
  .inline-progress {
    width: 100%;
  }
  .action-area :deep(.tts-audio-player) {
    width: 100%;
  }
  .text-toolbar .hint {
    font-size: 13px;
  }
}

/* Landscape phones: a sticky bar would eat half the screen; let it scroll. */
@media @bp-phone and @bp-short {
  .action-area.sticky {
    position: static;
  }
}

</style>
