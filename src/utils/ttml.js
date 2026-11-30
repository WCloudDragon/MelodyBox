/**
 * TTML（Apple / AMLL 逐字歌词）解析
 *
 * 输出结构与 parseLRC 同构：
 * [{ time, end, mainEnd, original, translation, segments, wordLevel, gap, agentIndex, background }]
 * - agentIndex：0/1，多演唱者时用于对唱站位（不分色）
 * - background：[{ time, end, text, charSegments? }]，背景人声独立时间段；
 *   自带逐字片段时 charSegments 为字符级时间轴，渲染层据此逐字亮起
 * 这样上层的滚动 / 高亮 / 卡拉OK 逻辑无需区分歌词来源。
 */
import { applyLyricKaraokeMode } from './format'

// 解析 TTML 时间戳：
//   时钟格式 mm:ss.xxx / hh:mm:ss.xxx
//   偏移格式 22.914 / 22.914s / 500ms / 1.5m / 2h
function parseTime(value) {
  if (value == null) return null
  const raw = String(value).trim()
  if (!raw) return null

  const offset = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/i.exec(raw)
  if (offset) {
    const n = parseFloat(offset[1])
    if (!Number.isFinite(n)) return null
    const unit = (offset[2] || 's').toLowerCase()
    const scale = unit === 'ms' ? 0.001 : unit === 'm' ? 60 : unit === 'h' ? 3600 : 1
    return n * scale
  }

  const parts = raw.split(':')
  if (parts.length === 2 || parts.length === 3) {
    const nums = parts.map(p => parseFloat(p))
    if (nums.some(v => !Number.isFinite(v))) return null
    if (nums.length === 2) return nums[0] * 60 + nums[1]
    return nums[0] * 3600 + nums[1] * 60 + nums[2]
  }
  return null
}

function roleOf(el) {
  return el.getAttribute('ttm:role') || el.getAttribute('role') || ''
}

// 取节点可见文本：跳过翻译与背景人声（它们由外层单独收集）
// x-roman 是粤拼/罗马音注音，不参与歌词正文
const SKIP_ROLES = new Set(['x-translation', 'x-bg', 'x-roman'])
function visibleText(el) {
  let out = ''
  for (const node of el.childNodes) {
    if (node.nodeType === 3) {
      out += node.nodeValue
    } else if (node.nodeType === 1) {
      if (SKIP_ROLES.has(roleOf(node))) continue
      out += visibleText(node)
    }
  }
  return out
}

// 收集主唱逐字片段（begin + 文本）。x-bg 由 collectBackgrounds 单独处理，
// 不再拼进主句，否则无法做到“背景人声只在开唱时出现”
function collectSpans(el, segments) {
  // 片段之间的空格是独立文本节点（如 <span>Time</span> <span>to</span>），
  // 必须并回前一个片段，否则英文单词会全部粘连
  let pending = ''
  const nodes = el.childNodes
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (node.nodeType === 3) {
      const raw = node.nodeValue || ''
      if (!raw) continue
      // 纯空白统一压成一个空格；带内容的文本原样保留
      const text = /\S/.test(raw) ? raw : ' '
      if (segments.length) {
        const last = segments[segments.length - 1]
        if (!(text === ' ' && /\s$/.test(last.text))) last.text += text
      } else if (!(text === ' ' && /\s$/.test(pending))) {
        pending += text
      }
      continue
    }
    if (node.nodeType !== 1) continue
    const role = roleOf(node)
    if (role === 'x-translation' || role === 'x-bg' || role === 'x-roman') continue
    const begin = parseTime(node.getAttribute('begin'))
    if (begin == null) {
      collectSpans(node, segments)
      continue
    }
    const text = visibleText(node)
    if (!text) continue
    segments.push({ time: begin, text: pending + text })
    pending = ''
  }
}

// 收集背景人声块（每个 x-bg 一个独立时间段，显隐由渲染层按时钟控制）
function collectBackgrounds(p) {
  const blocks = []
  for (const child of p.children) {
    if (roleOf(child) !== 'x-bg') continue
    const segments = []
    collectSpans(child, segments)
    const text = visibleText(child).replace(/\s+/g, ' ').trim()
    if (!text) continue
    const begin = parseTime(child.getAttribute('begin'))
    const end = parseTime(child.getAttribute('end'))
    blocks.push({
      time: begin != null ? begin : (segments[0]?.time ?? null),
      end,
      text,
      segments
    })
  }
  return blocks
}

function findTranslation(el, isBg = false) {
  let main = ''
  let bg = ''
  for (const child of el.children) {
    const role = roleOf(child)
    if (role === 'x-translation') {
      const t = visibleText(child).trim()
      if (t) {
        if (isBg) { if (!bg) bg = t } else if (!main) main = t
      }
      continue
    }
    if (role === 'x-bg') {
      const t = findTranslation(child, true)
      if (t && !bg) bg = t
      continue
    }
    const t = findTranslation(child, isBg)
    if (t) {
      if (isBg) { if (!bg) bg = t } else if (!main) main = t
    }
  }
  return main || bg
}

// 与 parseLRC 一致的 gap 预计算（供“即将开唱”提示使用）
function computeGaps(list) {
  for (let i = 0; i < list.length; i++) {
    const L = list[i]
    if (L.end == null) {
      L.gap = 0
      let nextAfter = Infinity
      for (let j = 0; j < list.length; j++) {
        if (j === i) continue
        if (list[j].time > L.time && list[j].time < nextAfter) nextAfter = list[j].time
      }
      if (nextAfter !== Infinity) L.gap = nextAfter - L.time
      continue
    }
    const baseEnd = L.end
    let nextAfter = Infinity
    for (let j = 0; j < list.length; j++) {
      if (j === i) continue
      if (list[j].time > baseEnd && list[j].time < nextAfter) nextAfter = list[j].time
    }
    L.gap = nextAfter !== Infinity ? nextAfter - baseEnd : 0
  }
  return list
}

export function parseTTML(ttmlText) {
  if (!ttmlText || typeof ttmlText !== 'string') return []
  if (typeof DOMParser === 'undefined') return []

  let doc
  try {
    doc = new DOMParser().parseFromString(ttmlText, 'application/xml')
  } catch {
    return []
  }
  if (!doc || doc.getElementsByTagName('parsererror').length) return []

  const lines = []
  for (const p of doc.getElementsByTagName('p')) {
    const segments = []
    collectSpans(p, segments)
    let backgrounds = collectBackgrounds(p)
    let original = segments.map(s => s.text).join('').replace(/\s+/g, ' ').trim()
    const translation = findTranslation(p) || null

    // 整行只有背景人声（主唱为空）：作为普通行展示，避免出现空的主行
    if (!original && backgrounds.length) {
      original = backgrounds[0].text
      backgrounds = []
    }
    if (!original && !translation) continue

    const begin = parseTime(p.getAttribute('begin'))
    const pEnd = parseTime(p.getAttribute('end'))
    const time = begin != null
      ? begin
      : (segments[0]?.time ?? backgrounds[0]?.time ?? 0)

    for (const bg of backgrounds) {
      if (bg.time == null) bg.time = time
    }
    // 背景人声可能晚于 <p> 的结束时间：顺延行结束，避免垫音唱到一半被判定结束
    let end = pEnd
    if (end != null) {
      for (const bg of backgrounds) {
        const bgEnd = bg.end != null ? bg.end : bg.time
        if (bgEnd != null && bgEnd > end) end = bgEnd
      }
    }

    lines.push({
      time,
      end,
      // 主唱本身的结束时间：卡拉OK末字以其为准，不能被背景人声顺延的 end 拉长
      mainEnd: pEnd,
      original: original || translation || '',
      translation,
      segments: segments.length >= 2 ? segments : null,
      wordLevel: segments.length >= 2,
      background: backgrounds.length ? backgrounds : null,
      agent: p.getAttribute('ttm:agent') || p.getAttribute('agent') || '',
      gap: 0
    })
  }

  // 演唱者映射：按首次出现排序；只有多个 agent 时才启用对唱站位（第二位起靠右）
  const agentIds = []
  for (const line of lines) {
    if (line.agent && !agentIds.includes(line.agent)) agentIds.push(line.agent)
  }
  const duet = agentIds.length > 1
  for (const line of lines) {
    const idx = line.agent ? agentIds.indexOf(line.agent) : 0
    line.agentIndex = duet && idx > 0 ? 1 : 0
    delete line.agent
  }

  // 背景人声自带逐字片段时，复用主歌词的字符切分，得到字符级时间轴
  for (const line of lines) {
    if (!line.background) continue
    line.background = line.background.map((bg) => {
      if (!bg.segments || bg.segments.length < 2) {
        return { time: bg.time, end: bg.end, text: bg.text }
      }
      const [kara] = applyLyricKaraokeMode(
        [{ time: bg.time, end: bg.end, original: bg.text, segments: bg.segments, wordLevel: true }],
        'native'
      )
      return { time: bg.time, end: bg.end, text: bg.text, charSegments: kara.segments }
    })
  }

  lines.sort((a, b) => a.time - b.time)
  return computeGaps(lines)
}
