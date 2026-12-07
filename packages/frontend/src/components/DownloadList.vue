<template>
  <div class="download-area">
    <!-- 音频管理标题 -->
    <div class="download-header">
      <span class="header-title">音频管理 ({{ items.length }})</span>
      <span class="header-tip">所有生成的音频都保存在本机，重启软件后仍会出现在这里</span>
    </div>

    <!-- 列表状态 -->
    <div v-if="loading && items.length === 0" class="list-state">正在加载…</div>
    <div v-else-if="items.length === 0" class="list-state">
      还没有生成过音频。生成成功后会自动出现在这里。
    </div>

    <!-- 音频列表 -->
    <el-scrollbar v-else class="download-list">
      <div v-for="item in items" :key="item.file" class="download-item">
        <!-- 文件信息 -->
        <div class="file-info">
          <span class="filename" :title="item.file">{{ displayName(item.file) }}</span>
          <span class="file-meta">
            {{ formatDate(item.createdAt) }} · {{ formatFileSize(item.size) }}
          </span>
        </div>

        <!-- 操作区域 -->
        <div class="actions">
          <el-button
            class="ev-ghost play-button"
            size="small"
            :icon="isPlaying(item) ? VideoPause : VideoPlay"
            @click="togglePlay(item)"
          >
            {{ isPlaying(item) ? '暂停' : '播放' }}
          </el-button>
          <el-button class="ev-ghost" size="small" :icon="Service" @click="downloadAudio(item)">
            MP3
          </el-button>
          <el-button
            v-if="item.srt"
            class="ev-ghost"
            size="small"
            :icon="ChatLineSquare"
            @click="downloadSrt(item)"
          >
            字幕 SRT
          </el-button>
          <el-button
            v-if="isDesktop"
            class="ev-ghost"
            size="small"
            :icon="FolderOpened"
            @click="reveal(item)"
          >
            文件位置
          </el-button>
          <el-tooltip content="删除" placement="top" effect="dark">
            <el-button
              class="delete-btn"
              text
              circle
              size="small"
              aria-label="删除"
              :loading="deletingFile === item.file"
              :disabled="deletingFile === item.file"
              @click="removeItem(item)"
            >
              <el-icon v-if="deletingFile !== item.file"><CircleCloseFilled /></el-icon>
            </el-button>
          </el-tooltip>
        </div>
      </div>
    </el-scrollbar>

    <audio
      ref="player"
      class="library-player"
      @play="playing = true"
      @pause="playing = false"
      @ended="handleEnded"
    ></audio>

    <!-- 批量操作 -->
    <div class="batch-actions">
      <el-button v-if="isDesktop" class="ev-ghost" size="small" @click="openFolder">
        <el-icon><FolderOpened /></el-icon>
        打开音频目录
      </el-button>
      <el-button v-if="isDesktop" class="ev-ghost" size="small" @click="openDownloadFolder">
        <el-icon><Download /></el-icon>
        打开下载目录
      </el-button>
      <el-button class="ev-ghost" size="small" :loading="loading" @click="refresh">
        <el-icon><Refresh /></el-icon>
        刷新
      </el-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ChatLineSquare,
  CircleCloseFilled,
  Download,
  FolderOpened,
  Refresh,
  Service,
  VideoPause,
  VideoPlay,
} from '@element-plus/icons-vue'
import {
  audioSourceUrl,
  deleteAudioLibraryItem,
  downloadFile,
  listAudioLibrary,
  type AudioLibraryItem,
} from '@/api/tts'
import { friendlyDownloadLabel } from '@/utils/format'
import { useGenerationStore } from '@/stores/generation'
import { useAudioConfigStore } from '@/stores/audioConfig'

const store = useGenerationStore()
const configStore = useAudioConfigStore()
const items = ref<AudioLibraryItem[]>([])
const loading = ref(false)
const deletingFile = ref('')
const playingFile = ref('')
const playing = ref(false)
const player = ref<HTMLAudioElement>()
const isDesktop = !!window.easyvoiceDesktop?.revealAudio

const displayName = (file: string) => friendlyDownloadLabel(file)
const isPlaying = (item: AudioLibraryItem) => playingFile.value === item.file && playing.value

const audioFileFromUrl = (url: string) => {
  if (!url) return ''
  try {
    const { pathname } = new URL(url, window.location.origin)
    return decodeURIComponent(pathname.split('/').pop() || '')
  } catch {
    return ''
  }
}

// The preview player shares the same on-disk files; when the previewed file is
// gone, clear the saved URL so it does not try to play a deleted file.
const reconcilePreview = (list: AudioLibraryItem[]) => {
  const previewFile = audioFileFromUrl(configStore.audioConfig.previewAudioUrl)
  if (!previewFile) return
  const exists = list.some((item) => item.file.toLowerCase() === previewFile.toLowerCase())
  if (!exists) configStore.updateConfig('previewAudioUrl', '')
}

const refresh = async () => {
  loading.value = true
  try {
    const list = await listAudioLibrary()
    items.value = list
    reconcilePreview(list)
  } catch (err) {
    console.warn('load audio library failed', err)
  } finally {
    loading.value = false
  }
}

// A fresh generation appends to the store; the file may land on disk a beat later
// (the streaming writer flushes in parallel), so refresh again shortly after.
let refreshTimer: ReturnType<typeof setTimeout> | undefined
const scheduleRefresh = () => {
  refresh()
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(refresh, 800)
}
watch(() => store.audioList.length, scheduleRefresh)

const togglePlay = async (item: AudioLibraryItem) => {
  const el = player.value
  if (!el) return
  if (playingFile.value === item.file) {
    if (el.paused) {
      try {
        await el.play()
      } catch {
        ElMessage.error('播放失败，文件可能已被移动或删除')
      }
    } else {
      el.pause()
    }
    return
  }
  el.pause()
  el.src = audioSourceUrl(item.file)
  playingFile.value = item.file
  try {
    await el.play()
  } catch {
    playingFile.value = ''
    ElMessage.error('播放失败，文件可能已被移动或删除')
  }
}

const handleEnded = () => {
  playing.value = false
}

const triggerDownload = (file: string) => {
  const link = document.createElement('a')
  link.target = '_blank'
  link.href = downloadFile(file)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
}
const downloadAudio = (item: AudioLibraryItem) => triggerDownload(item.file)
const downloadSrt = (item: AudioLibraryItem) => {
  if (item.srt) triggerDownload(item.srt)
}

const reveal = async (item: AudioLibraryItem) => {
  const result = await window.easyvoiceDesktop?.revealAudio(item.file)
  if (result && !result.ok) ElMessage.error(result.message || '打开文件位置失败')
}
const openFolder = () => {
  window.easyvoiceDesktop?.openAudioDir()
}
const openDownloadFolder = () => {
  window.easyvoiceDesktop?.openDownloadDir()
}

const removeItem = async (item: AudioLibraryItem) => {
  try {
    await ElMessageBox.confirm(
      `确定删除「${displayName(item.file)}」吗？音频和字幕文件会从本机永久删除。`,
      '删除音频',
      {
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        type: 'warning',
        confirmButtonClass: 'el-button--danger',
      }
    )
  } catch {
    return
  }
  deletingFile.value = item.file
  try {
    await deleteAudioLibraryItem(item.file)
    if (playingFile.value === item.file) {
      player.value?.pause()
      playingFile.value = ''
    }
    const previewFile = audioFileFromUrl(configStore.audioConfig.previewAudioUrl)
    if (previewFile && previewFile.toLowerCase() === item.file.toLowerCase()) {
      configStore.updateConfig('previewAudioUrl', '')
    }
    store.updateAudioList(store.audioList.filter((audio) => audio.file !== item.file))
    ElMessage.success('已删除')
    await refresh()
  } catch (err) {
    ElMessage.error((err as Error).message || '删除失败')
  } finally {
    deletingFile.value = ''
  }
}

const pad = (n: number) => String(n).padStart(2, '0')
const formatDate = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const formatFileSize = (bytes: number) => {
  if (!bytes) return ''
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

onMounted(refresh)
onBeforeUnmount(() => {
  clearTimeout(refreshTimer)
  player.value?.pause()
})
</script>

<style scoped lang="less">
.download-area {
  padding: 16px;
  background: #ffffff;
  border: 1px solid var(--ev-border);
  border-radius: var(--ev-radius);
  margin-top: 20px;
}

.download-header {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 10px;
  padding-bottom: 12px;
  border-bottom: 1px solid #f0f0f0;
}
.header-title {
  font-size: 15px;
  font-weight: 500;
  color: var(--ev-text);
}
.header-tip {
  font-size: 12px;
  color: var(--ev-muted);
}

.list-state {
  padding: 28px 8px;
  text-align: center;
  font-size: 13px;
  color: var(--ev-muted);
}

.download-list {
  max-height: 320px;
  margin: 8px 0;
}

.download-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 10px 8px;
  border-radius: 6px;
  transition: background-color 0.2s;
}
@media @bp-hover {
  .download-item:hover {
    background: #f6f6f8;
  }
}

.file-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.filename {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  color: var(--ev-text);
}
.file-meta {
  font-size: 12px;
  color: #909399;
  font-variant-numeric: tabular-nums;
}

.actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  flex: none;
}
.actions .el-button {
  margin: 0;
}
.play-button {
  min-width: 72px;
}
.delete-btn {
  --el-button-text-color: #909399;
  --el-button-hover-text-color: var(--ev-danger);
  --el-fill-color-light: #fbeeee;
  font-size: 18px;
}

.library-player {
  display: none;
}

.batch-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid #f0f0f0;
}
.batch-actions .el-button {
  margin: 0;
}

/* Phone: name on its own line, actions share the row(s) below. */
@media @bp-phone {
  .download-area {
    padding: 14px 12px;
  }
  .download-list {
    max-height: none;
  }
  .download-item {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    padding: 12px 0;
    border-radius: 0;
  }
  .download-item + .download-item {
    border-top: 1px solid #f2f2f4;
  }
  .actions {
    width: 100%;
    gap: 6px;
    justify-content: flex-start;
  }
  .actions > .el-button:not(.delete-btn) {
    padding-left: 8px;
    padding-right: 8px;
  }
  .actions :deep(.el-icon) {
    flex: none;
  }
  .delete-btn {
    margin-left: auto;
  }
  .batch-actions .el-button {
    flex: 1;
  }
}
</style>
