export {}

declare global {
  interface DesktopUpdateCheckResult {
    ok: boolean
    message?: string
    hasUpdate?: boolean
    currentVersion?: string
    latestVersion?: string
    releaseName?: string
    notes?: string
    assetName?: string
    assetSize?: number
    reason?: 'no-release' | 'no-asset' | 'up-to-date' | ''
  }

  interface DesktopUpdateProgress {
    percent: number
    received: number
    total: number
  }

  interface EasyVoiceDesktopApi {
    getVersion(): Promise<string>
    checkForUpdates(): Promise<DesktopUpdateCheckResult>
    installUpdate(version?: string): Promise<{ ok: boolean; message?: string }>
    onUpdateProgress(callback: (progress: DesktopUpdateProgress) => void): () => void
    revealAudio(fileName: string): Promise<{ ok: boolean; message?: string }>
    openAudioDir(): Promise<{ ok: boolean }>
    openDownloadDir(): Promise<{ ok: boolean }>
  }

  interface Window {
    easyvoiceDesktop?: EasyVoiceDesktopApi
  }
}
