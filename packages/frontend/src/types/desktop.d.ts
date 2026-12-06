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
  }

  interface Window {
    easyvoiceDesktop?: EasyVoiceDesktopApi
  }
}
