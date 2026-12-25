/**
 * 歌词解析结果的运行时派生（纯 UI 逻辑）
 *
 * 歌词解析（LRC/TTML 文本 → 行结构）已统一由后端 services/lyrics_parser.py 负责；
 * 这里只处理后端结构里不包含、但渲染需要的 UI 派生字段：
 * TTML 背景人声自带逐字 segments 时，按卡拉OK字符切分生成 charSegments。
 */
import { applyLyricKaraokeMode } from '@/utils/format'

export function hydrateParsedLyrics(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return []
  return lines.map((line) => {
    if (!line || !Array.isArray(line.background) || line.background.length === 0) return line
    const background = line.background.map((bg) => {
      if (!bg) return bg
      if (Array.isArray(bg.charSegments) && bg.charSegments.length) {
        return { time: bg.time, end: bg.end, text: bg.text, charSegments: bg.charSegments }
      }
      const segs = bg.segments
      if (Array.isArray(segs) && segs.length >= 2) {
        const [kara] = applyLyricKaraokeMode(
          [{ time: bg.time, end: bg.end, original: bg.text, segments: segs, wordLevel: true }],
          'native'
        )
        return { time: bg.time, end: bg.end, text: bg.text, charSegments: kara.segments }
      }
      return { time: bg.time, end: bg.end, text: bg.text }
    })
    return { ...line, background }
  })
}
