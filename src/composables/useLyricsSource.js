/**
 * 歌词来源与解析结果获取（渐进式：内嵌立即显示，在线 TTML 命中后切换）
 *
 * 解析仍统一由后端 services/lyrics_parser.py 完成，但来源编排恢复旧版行为：
 *   - 内嵌歌词：直接把 currentTrack.lyrics 发到 /api/lyrics/parse 同步级解析（不查库，
 *     几毫秒返回）；轨道对象没有 lyrics 字段时再回退 /api/lyrics/parsed?source=embedded 查库；
 *   - 在线 TTML：独立异步请求 /api/lyrics/parsed?source=ttml，命中后按设置优先级切换；
 *   - 在线请求不会阻塞内嵌歌词显示；未命中/超时继续保留内嵌歌词。
 */
import { computed, ref, watch } from 'vue'
import { apiUrl } from '@/config/api'
import { useSettingsStore } from '@/stores/settings'
import { hydrateParsedLyrics } from '@/utils/lyricsRuntime'

const MEMORY_LIMIT = 120
const memory = new Map()      // cacheKey -> normalized payload { source, raw, lines }
const inflight = new Map()    // 内嵌歌词请求去重：cacheKey -> Promise<normalized payload | null>

function trackId(track) {
  const id = track?.id ?? track?.song_id ?? track?.local_id
  return id === undefined || id === null ? '' : String(id)
}

function baseKey(track) {
  const id = trackId(track)
  const title = String(track?.title || '').trim()
  const artist = String(track?.artist || '').trim()
  const duration = Math.round(Number(track?.duration) || 0)
  return `${id}|${track?.path || ''}|${title}|${artist}|${duration}`
}

function remember(key, value) {
  memory.delete(key)
  memory.set(key, value)
  while (memory.size > MEMORY_LIMIT) {
    memory.delete(memory.keys().next().value)
  }
}

function normalizePayload(data) {
  if (!data || !data.source) return null
  return {
    source: data.source,
    raw: data.raw || '',
    lines: hydrateParsedLyrics(data.lines || [])
  }
}

async function fetchJson(url, options) {
  try {
    const res = await fetch(url, options)
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

function requestEmbeddedText(text) {
  return fetchJson(apiUrl('/api/lyrics/parse'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text })
  }).then(normalizePayload)
}

function requestEmbeddedDb(track) {
  const params = new URLSearchParams({
    source: 'embedded',
    title: String(track?.title || ''),
    artist: String(track?.artist || ''),
    album: String(track?.album || ''),
    duration: String(Number(track?.duration) || 0),
    online: '0'
  })
  const id = trackId(track)
  if (id) params.set('song_id', id)
  if (track?.path) params.set('path', String(track.path))
  return fetchJson(apiUrl(`/api/lyrics/parsed?${params.toString()}`)).then(normalizePayload)
}

function requestTtml(track, signal) {
  const params = new URLSearchParams({
    source: 'ttml',
    title: String(track?.title || ''),
    artist: String(track?.artist || ''),
    album: String(track?.album || ''),
    duration: String(Number(track?.duration) || 0),
    online: '1'
  })
  return fetchJson(apiUrl(`/api/lyrics/parsed?${params.toString()}`), { signal }).then(normalizePayload)
}

function fetchEmbedded(track, rawLyrics, hasEmbeddedRaw, embKey) {
  let pending = inflight.get(embKey)
  if (!pending) {
    pending = (hasEmbeddedRaw ? requestEmbeddedText(rawLyrics) : requestEmbeddedDb(track))
      .finally(() => { inflight.delete(embKey) })
    inflight.set(embKey, pending)
  }
  return pending
}

// ==================== 在线 TTML 请求调度 ====================
// 约束：
//   1. 全局最多 TTML_MAX_CONCURRENT 个在线匹配请求：在线匹配可能耗时数秒，
//      快速切歌若并发多个会占满浏览器对同一源（127.0.0.1:5000）的连接数
//      （HTTP/1.1 约 6 个），把本地 /api/lyrics/parse 挤进连接队列，导致歌词显示变慢；
//   2. 当前曲目优先于预取；预取只保留最新窗口，窗口外的排队任务丢弃、在途请求 abort；
//   3. 同一 ttmlKey 只保留一个任务，当前曲目与预取共享同一请求与结果。
const TTML_MAX_CONCURRENT = 1
const ttmlJobs = new Map()   // ttmlKey -> { key, track, state, controller, promise, resolve }
const ttmlQueue = []         // 排队中的 ttmlKey（按入队顺序）
let ttmlRunning = 0
let ttmlCurrentKey = ''
let ttmlPrefetchKeys = new Set()

function dropTtmlJob(key) {
  const job = ttmlJobs.get(key)
  if (!job) return
  ttmlJobs.delete(key)
  const qi = ttmlQueue.indexOf(key)
  if (qi >= 0) ttmlQueue.splice(qi, 1)
  if (job.controller) job.controller.abort()
  job.resolve(null)
}

// 只清理既不是当前曲目、也不在最新预取窗口内的任务
function pruneTtmlJobs() {
  for (const key of [...ttmlJobs.keys()]) {
    if (key === ttmlCurrentKey) continue
    if (!ttmlPrefetchKeys.has(key)) dropTtmlJob(key)
  }
}

function pumpTtmlQueue() {
  while (ttmlRunning < TTML_MAX_CONCURRENT && ttmlQueue.length) {
    // 当前曲目插队：队列里存在当前曲目任务时优先执行
    let pick = 0
    if (ttmlCurrentKey) {
      const ci = ttmlQueue.indexOf(ttmlCurrentKey)
      if (ci >= 0) pick = ci
    }
    const key = ttmlQueue.splice(pick, 1)[0]
    const job = ttmlJobs.get(key)
    if (!job || job.state !== 'queued') continue
    job.state = 'running'
    job.controller = new AbortController()
    ttmlRunning++
    requestTtml(job.track, job.controller.signal)
      .then((data) => {
        if (data) remember(key, data)
        job.resolve(data)
      })
      .catch(() => job.resolve(null))
      .finally(() => {
        ttmlRunning--
        if (ttmlJobs.get(key) === job) ttmlJobs.delete(key)
        job.state = 'done'
        pumpTtmlQueue()
      })
  }
}

function fetchTtml(track, ttmlKey) {
  const existing = ttmlJobs.get(ttmlKey)
  if (existing) return existing.promise
  let resolve
  const promise = new Promise((res) => { resolve = res })
  const job = { key: ttmlKey, track, state: 'queued', controller: null, promise, resolve }
  ttmlJobs.set(ttmlKey, job)
  ttmlQueue.push(ttmlKey)
  pumpTtmlQueue()
  return promise
}

// 更新当前曲目在线歌词 key：清理过期任务；若当前曲目需要在线歌词且尚未缓存，
// 让在途的其他曲目预取任务立即让位（中止预取，避免当前曲目被旧预取的慢请求挡住）
function promoteTtmlCurrent(key) {
  ttmlCurrentKey = key || ''
  pruneTtmlJobs()
  if (!ttmlCurrentKey) return
  for (const job of [...ttmlJobs.values()]) {
    if (job.state === 'running' && job.key !== ttmlCurrentKey) {
      dropTtmlJob(job.key)
    }
  }
}

// 更新预取窗口：丢弃窗口外任务，再补充窗口内缺失任务
function setTtmlWindow(jobs) {
  const nextKeys = new Set(jobs.map(j => j.ttmlKey))
  ttmlPrefetchKeys = nextKeys
  pruneTtmlJobs()
  for (const { track, ttmlKey } of jobs) {
    if (memory.has(ttmlKey) || ttmlJobs.has(ttmlKey)) continue
    fetchTtml(track, ttmlKey)
  }
}

/**
 * 队列邻近曲目歌词预取（复用封面预取思路与正式加载同一套优先级逻辑）：
 * - 内嵌歌词：立即并发预取（POST /parse，不查库）；
 * - 在线 TTML：仅 ttml 优先或本地无歌词时预取，命中则写入 ttml 缓存，切歌时按优先级直接取 TTML；
 *   在线预取统一进入全局调度队列（全局串行、仅保留本次最新窗口，过期任务取消），
 *   避免快速切歌时多条预取链并发占满本地服务连接，拖慢本地歌词解析。
 */
export function prefetchLyrics(tracks, orderRaw, onlineEnabled) {
  if (!Array.isArray(tracks) || !tracks.length) {
    // 队列为空/无有效曲目：清空预取窗口，丢弃过期在线任务
    setTtmlWindow([])
    return
  }
  const orderArr = String(orderRaw || 'embedded,ttml')
    .split(',').map(s => s.trim()).filter(Boolean)
  if (!orderArr.length) orderArr.push('embedded', 'ttml')
  const embeddedFirst = orderArr[0] === 'embedded'
  const allowEmbedded = orderArr.includes('embedded')
  const allowTtml = orderArr.includes('ttml') && !!onlineEnabled
  const wantedTtml = []

  for (const track of tracks) {
    if (!track) continue
    const hasIdentity = !!trackId(track) || !!track?.path || !!String(track?.title || '').trim()
    if (!hasIdentity) continue
    const rawLyrics = typeof track?.lyrics === 'string' ? track.lyrics : ''
    const hasEmbeddedRaw = rawLyrics.trim().length > 0
    const bKey = baseKey(track)
    const embKey = `${bKey}|embedded|${hasEmbeddedRaw ? 'raw:' + rawLyrics.length : 'db'}`
    const ttmlKey = `${bKey}|ttml`

    if (allowEmbedded && !memory.has(embKey)) {
      fetchEmbedded(track, rawLyrics, hasEmbeddedRaw, embKey)
        .then((data) => { if (data) remember(embKey, data) })
    }
    const wantOnline = allowTtml && (!embeddedFirst || !hasEmbeddedRaw)
    if (wantOnline && !memory.has(ttmlKey)) {
      wantedTtml.push({ track, ttmlKey })
    }
  }

  // 用最新窗口替换预取窗口：窗口外旧任务丢弃，窗口内缺失任务入全局调度队列
  setTtmlWindow(wantedTtml)
}

export function useLyricsSource(trackRef) {
  const settings = useSettingsStore()
  const lines = ref([])
  const raw = ref('')
  const source = ref('')
  const onlineState = ref('idle')   // idle | loading | hit | miss
  const loading = ref(false)
  let runSeq = 0

  const order = computed(() => {
    const rawOrder = String(settings.lyricsSourceOrder || 'embedded,ttml')
    const arr = rawOrder.split(',').map(s => s.trim()).filter(Boolean)
    return arr.length ? arr : ['embedded', 'ttml']
  })
  const orderRaw = computed(() => order.value.join(','))
  const onlineEnabled = computed(() => !!settings.enableOnlineLyrics)

  function load(track) {
    const runId = ++runSeq
    lines.value = []
    raw.value = ''
    onlineState.value = 'idle'
    loading.value = false
    if (!track) {
      source.value = ''
      promoteTtmlCurrent('')
      return
    }

    const orderArr = order.value
    const onlineOn = onlineEnabled.value
    const hasIdentity = !!trackId(track) || !!track?.path || !!String(track?.title || '').trim()
    if (!hasIdentity) {
      promoteTtmlCurrent('')
      return
    }

    const rawLyrics = typeof track?.lyrics === 'string' ? track.lyrics : ''
    const hasEmbeddedRaw = rawLyrics.trim().length > 0
    const embeddedFirst = orderArr[0] === 'embedded'
    const allowEmbedded = orderArr.includes('embedded')
    const allowTtml = orderArr.includes('ttml') && onlineOn
    // 与旧版一致：内嵌优先且本地已有歌词时不请求在线 TTML
    const wantOnline = allowTtml && (!embeddedFirst || !hasEmbeddedRaw)
    const wantEmbedded = allowEmbedded
    if (!wantEmbedded && !wantOnline) {
      promoteTtmlCurrent('')
      return
    }

    const bKey = baseKey(track)
    const embKey = `${bKey}|embedded|${hasEmbeddedRaw ? 'raw:' + rawLyrics.length : 'db'}`
    const ttmlKey = `${bKey}|ttml`
    let embeddedData = null
    let ttmlData = null
    let embeddedResolved = !wantEmbedded
    let ttmlResolved = !wantOnline

    const applyDisplay = () => {
      if (runId !== runSeq) return
      let chosen = null
      if (embeddedFirst) {
        if (embeddedData) chosen = embeddedData
        else if (ttmlData) chosen = ttmlData
      } else {
        if (ttmlData) chosen = ttmlData
        else if (embeddedData) chosen = embeddedData
      }
      if (chosen) {
        lines.value = chosen.lines
        raw.value = chosen.raw
        source.value = chosen.source
      } else {
        lines.value = []
        raw.value = ''
        // 加载中保留来源值，避免 key 先在切歌时变成 path|none、拿到结果后又变成 path|embedded，
        // 导致切歌动画被触发两次；只有确认无歌词时才清空来源
        if (embeddedResolved && ttmlResolved) source.value = ''
      }
      loading.value = !chosen && (!embeddedResolved || !ttmlResolved)
      if (wantOnline) {
        onlineState.value = ttmlResolved ? (ttmlData ? 'hit' : 'miss') : 'loading'
      } else {
        onlineState.value = 'idle'
      }
    }

    const setEmbedded = (data) => {
      if (runId !== runSeq) return
      if (data) {
        embeddedData = data
        remember(embKey, data)
      }
      embeddedResolved = true
      applyDisplay()
    }

    const setTtml = (data) => {
      if (runId !== runSeq) return
      if (data) {
        ttmlData = data
        remember(ttmlKey, data)
      }
      ttmlResolved = true
      applyDisplay()
    }

    // 先读内存缓存（回看已播放过的歌时零等待）
    if (wantEmbedded) {
      const cached = memory.get(embKey)
      if (cached) { embeddedData = cached; embeddedResolved = true }
    }
    if (wantOnline) {
      const cached = memory.get(ttmlKey)
      if (cached) { ttmlData = cached; ttmlResolved = true }
    }
    // 先登记当前曲目在线 key：清理不在此关键路径上的旧任务，并让旧预取在途请求让位，
    // 确保当前曲目的在线匹配优先进入全局串行队列（本地内嵌解析仍先发出、不会被阻塞）
    promoteTtmlCurrent(wantOnline && !ttmlResolved ? ttmlKey : '')
    applyDisplay()

    if (!embeddedResolved) {
      loading.value = true
      fetchEmbedded(track, rawLyrics, hasEmbeddedRaw, embKey).then(setEmbedded)
    }

    if (!ttmlResolved) {
      onlineState.value = 'loading'
      fetchTtml(track, ttmlKey).then(setTtml)
    }
  }

  watch(
    () => [
      baseKey(trackRef.value),
      orderRaw.value,
      onlineEnabled.value,
      String(trackRef.value?.lyrics || '').length
    ],
    () => load(trackRef.value),
    { immediate: true }
  )

  return { lines, raw, source, onlineState, loading }
}
