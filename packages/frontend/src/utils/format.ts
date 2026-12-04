import { mapZHVoiceName } from './index'
/** Safe mm:ss for UI; never show Infinity/NaN. */
export function formatTime(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '0:00'
  const s = Math.floor(seconds)
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${r.toString().padStart(2, '0')}`
}

/**
 * Azure HD / MAI voices are `<base>:<model>`, e.g. `zh-CN-Xiaoxiao:DragonHDLatestNeural`.
 * Returns the classic id of the same speaker (`zh-CN-XiaoxiaoNeural`) and a short model tag.
 */
export function splitVoiceVariant(name: string): { base: string; tag: string } {
  const i = name.indexOf(':')
  if (i < 0) return { base: name, tag: '' }
  const model = name.slice(i + 1)
  const tag = /DragonHD/i.test(model) ? 'HD' : /^MAI/i.test(model) ? 'MAI' : model.replace(/Neural$/i, '')
  return { base: `${name.slice(0, i)}Neural`, tag }
}

/** Chinese display name (晓晓) for a voice id, HD variants included. */
export function voiceDisplayName(name: string): string | undefined {
  return mapZHVoiceName(name) ?? mapZHVoiceName(splitVoiceVariant(name).base)
}

/** Friendly voice label used everywhere: `Nanami · 女`, `晓晓 · 女`, `Andrew · 男 · 多语`, `晓晓 · 女 · HD` */
export function friendlyVoiceName(name: string, gender?: string, displayName?: string): string {
  // zh-CN-YunxiNeural / ja-JP-NanamiNeural / en-US-AndrewMultilingualNeural / zh-CN-Xiaoxiao:DragonHDLatestNeural
  const { base, tag } = splitVoiceVariant(name)
  const parts = base.split('-')
  const last = parts[parts.length - 1] || base
  const multilingual = /Multilingual/i.test(last)
  const raw = displayName || last.replace(/Neural$/i, '').replace(/Multilingual$/i, '')
  const g =
    gender === 'Female' || gender === '女'
      ? '女'
      : gender === 'Male' || gender === '男'
        ? '男'
        : ''
  return [raw, g, multilingual ? '多语' : '', tag].filter(Boolean).join(' · ')
}

// Server filenames replace ':' with '-', so an HD voice arrives as `zh-CN-Xiaoxiao-DragonHDLatestNeural-…`.
const VOICE_ID_RE = /^([a-z]{2,3}-[A-Z]{2}(?:-[a-z]+)?-[A-Za-z0-9]+?(?:-Dragon[A-Za-z]*Neural|Neural))-?/

/** UI label for a generated file: `晓晓 · 我不见他，已是三十…` (real filename stays untouched). */
export function friendlyDownloadLabel(file?: string, textSnippet?: string): string {
  if (!file) return '音频'
  const base = file.replace(/\.mp3$/i, '')
  const m = VOICE_ID_RE.exec(base)
  const voiceId = m ? m[1].replace(/-(Dragon[A-Za-z]*Neural)$/, ':$1') : ''
  const voice = voiceId
    ? friendlyVoiceName(voiceId, undefined, voiceDisplayName(voiceId))
    : base.startsWith('aigen-')
      ? 'AI 配音'
      : ''
  let snip = (textSnippet || '').replace(/\s+/g, ' ').trim()
  if (!snip) {
    snip = (m ? base.slice(m[0].length) : base.replace(/^aigen-/, '')).replace(/-?\d{10,}$/, '').replace(/-+$/, '')
  }
  const chars = Array.from(snip)
  const limit = /[\u3400-\u9fff]/.test(snip) ? 18 : 28 // CJK glyphs are ~2x wider
  const short = chars.length > limit ? chars.slice(0, limit).join('').replace(/\s+\S*$/, '') + '…' : snip
  return [voice, short].filter(Boolean).join(' · ') || '音频'
}

export function looksLikeChinese(text: string): boolean {
  const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length
  const latin = (text.match(/[A-Za-z]/g) || []).length
  return cjk >= 4 && cjk >= latin
}

export function looksLikeEnglish(text: string): boolean {
  const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length
  const latin = (text.match(/[A-Za-z]/g) || []).length
  return latin >= 8 && cjk === 0
}
