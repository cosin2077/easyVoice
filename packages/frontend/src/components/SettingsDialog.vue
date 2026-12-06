<template>
  <el-dialog
    :model-value="modelValue"
    title="设置"
    width="520px"
    align-center
    append-to-body
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="settings">
      <div class="section-title">版本信息</div>
      <div class="version-row">
        <span class="label">当前版本</span>
        <span class="value">{{ currentVersion ? `v${currentVersion}` : '—' }}</span>
      </div>

      <div class="actions">
        <el-button type="primary" plain :loading="checking" :disabled="installing" @click="check">
          检查更新
        </el-button>
      </div>

      <p v-if="status" class="status" :class="`status-${statusType}`">{{ status }}</p>

      <div v-if="info" class="release">
        <div class="release-head">
          发现新版本 <strong>v{{ info.latestVersion }}</strong>
          <span v-if="info.assetSize" class="release-size">{{ formatSize(info.assetSize) }}</span>
        </div>
        <div v-if="info.releaseName" class="release-name">{{ info.releaseName }}</div>
        <div v-if="info.notes" class="release-notes">{{ info.notes }}</div>
        <el-button type="primary" :loading="installing" :disabled="installing" @click="install">
          立即更新
        </el-button>
        <p class="hint">
          更新包从 GitHub Releases 下载，安装程序会沿用当前安装目录，安装完成后自动重新启动。
        </p>
      </div>

      <el-progress v-if="installing" :percentage="percent" :stroke-width="10" />
      <p v-if="installing && progressText" class="status status-info">{{ progressText }}</p>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ (event: 'update:modelValue', value: boolean): void }>()

const api = window.easyvoiceDesktop
const currentVersion = ref('')
const checking = ref(false)
const installing = ref(false)
const info = ref<{ latestVersion: string; releaseName?: string; notes?: string; assetSize?: number } | null>(null)
const status = ref('')
const statusType = ref<'info' | 'success' | 'warning' | 'error'>('info')
const percent = ref(0)
const progressText = ref('')
let unsubscribe: (() => void) | undefined

function formatSize(bytes: number): string {
  if (!bytes) return ''
  const mb = bytes / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function setStatus(text: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') {
  status.value = text
  statusType.value = type
}

async function check() {
  if (!api || checking.value || installing.value) return
  checking.value = true
  info.value = null
  setStatus('')
  try {
    const res = await api.checkForUpdates()
    if (!res.ok) {
      setStatus(res.message || '检查更新失败，请稍后重试。', 'error')
      return
    }
    if (res.hasUpdate && res.latestVersion) {
      info.value = {
        latestVersion: res.latestVersion,
        releaseName: res.releaseName,
        notes: res.notes,
        assetSize: res.assetSize,
      }
      return
    }
    if (res.reason === 'no-release') {
      setStatus('仓库暂未发布任何版本，当前已是最新。', 'info')
    } else if (res.reason === 'no-asset') {
      setStatus(`发现新版本 v${res.latestVersion}，但该 Release 还没有 Windows 安装包。`, 'warning')
    } else {
      setStatus('当前已是最新版本。', 'success')
    }
  } finally {
    checking.value = false
  }
}

async function install() {
  if (!api || !info.value || installing.value) return
  installing.value = true
  percent.value = 0
  progressText.value = '正在下载更新包…'
  unsubscribe?.()
  unsubscribe = api.onUpdateProgress(({ percent: value, received, total }) => {
    percent.value = value
    progressText.value = total
      ? `正在下载更新包… ${value}%（${formatSize(received)} / ${formatSize(total)}）`
      : `正在下载更新包… ${value}%`
  })

  const res = await api.installUpdate(info.value.latestVersion)
  if (!res.ok) {
    installing.value = false
    unsubscribe?.()
    unsubscribe = undefined
    setStatus(res.message || '更新失败，请稍后重试。', 'error')
    return
  }
  percent.value = 100
  progressText.value = '下载完成，正在关闭并启动安装程序…'
}

onMounted(async () => {
  if (api) currentVersion.value = await api.getVersion()
})
onBeforeUnmount(() => unsubscribe?.())
</script>

<style scoped>
.settings {
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: #1f2937;
}
.section-title {
  font-size: 14px;
  font-weight: 600;
  color: #111827;
}
.version-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  background: #f9fafb;
  font-size: 14px;
}
.label {
  color: #6b7280;
}
.value {
  font-weight: 600;
}
.actions {
  display: flex;
  justify-content: flex-end;
}
.status {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
}
.status-info {
  color: #4b5563;
}
.status-success {
  color: #15803d;
}
.status-warning {
  color: #b45309;
}
.status-error {
  color: #b91c1c;
}
.release {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  background: #f9fafb;
}
.release-head {
  font-size: 14px;
}
.release-size {
  margin-left: 8px;
  font-size: 12px;
  color: #6b7280;
}
.release-name {
  font-size: 13px;
  color: #4b5563;
}
.release-notes {
  max-height: 160px;
  overflow: auto;
  padding: 8px 10px;
  border-radius: 8px;
  background: #fff;
  border: 1px solid #e5e7eb;
  font-size: 12px;
  line-height: 1.7;
  color: #4b5563;
  white-space: pre-wrap;
}
.hint {
  margin: 0;
  font-size: 12px;
  color: #9ca3af;
}
</style>
