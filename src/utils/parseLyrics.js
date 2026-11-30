/**
 * 歌词统一解析入口：按内容自动识别 TTML / LRC
 */
import { parseLRC } from '@/utils/format'
import { parseTTML } from '@/utils/ttml'

export function parseLyrics(text) {
  if (!text || typeof text !== 'string') return []
  const head = text.trimStart().slice(0, 200).toLowerCase()
  if (head.startsWith('<tt') || head.startsWith('<?xml')) {
    return parseTTML(text)
  }
  return parseLRC(text)
}
