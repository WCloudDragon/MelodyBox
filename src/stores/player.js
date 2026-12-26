import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import { useAiStore } from './ai'
import { useLibraryStore } from './library'
import { useSettingsStore } from './settings'
import { apiUrl, audioUrl } from '@/config/api'

// ==================== 播放模式注册表（单一定义源） ====================
// inList: 是否出现在「列表页顶栏」的模式菜单中——
// 单曲循环是「对当前这首歌」的播放控制，只属于播放器（播放栏），列表菜单不提供
export const PLAY_MODES = [
  { key: 'sequential', label: '顺序播放', inList: true },
  { key: 'repeat', label: '列表循环', inList: true },
  { key: 'repeat-one', label: '单曲循环', inList: false },
  { key: 'shuffle', label: '随机播放', inList: true }
]
const PLAY_MODE_KEYS = PLAY_MODES.map(m => m.key)

export const usePlayerStore = defineStore('player', () => {
  // 播放队列
  const queue = ref([])
  const currentIndex = ref(-1)
  const audio = ref(null)

  // 播放状态
  const isPlaying = ref(false)
  const currentTime = ref(0)
  const duration = ref(0)
  const volume = ref(0.7)
  const isMuted = ref(false)
  const bufferedPercent = ref(0)
  // 进度条拖拽预览位置（0-100）：非 null 表示正在拖拽。
  // 供歌词面板跟随滚动但不激活高亮，松手后恢复
  const seekPreviewPercent = ref(null)

  // Web Audio API — 频谱分析（音频律动驱动动态背景）
  const audioCtx = ref(null)
  const analyserNode = ref(null)

  // ==================== 音频分析管线预热 ====================
  // AudioContext 创建较慢（约 300ms），若放在首次播放事件里会阻塞播放启动。
  // 策略：启动后空闲时提前创建（挂起状态），首次播放时只需廉价"接线"；
  // 若预热未完成，播放事件内同步兜底创建，行为与旧版完全一致。
  let _warmCtx = null
  let _warmAnalyser = null
  // 输出音量增益（位于 AnalyserNode 之后）：用户音量/静音不再影响频谱采集
  let _masterGain = null
  let _masterGainConnected = false

  function _warmupAudioPipeline() {
    if (_warmCtx) return
    try {
      const ctx = new AudioContext()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 128           // 64 频段，性能优先
      analyser.smoothingTimeConstant = 0.6
      const masterGain = ctx.createGain()
      masterGain.gain.value = isMuted.value ? 0 : volume.value
      _warmCtx = ctx
      _warmAnalyser = analyser
      _masterGain = masterGain
    } catch {}
  }

  // Deck 元素层使用的音量系数：
  // - 管线接管前：元素直接出声，需乘用户音量（防首帧按满音量输出）；
  // - 管线接管后：用户音量/静音交给 _masterGain，元素层只保留交叉淡化等功率包络（基准 1）。
  function _deckBaseVolume() {
    return _pipelineReady ? 1 : (isMuted.value ? 0 : volume.value)
  }

  // 把当前用户音量/静音写入输出增益；管线未接管前退回写 Deck 元素音量
  function _syncOutputGain() {
    const target = isMuted.value ? 0 : volume.value
    if (_pipelineReady && _masterGain) {
      _masterGain.gain.value = target
      return
    }
    for (const el of _decks) if (el) el.volume = target
  }

  // 应用启动后空闲时预热（不影响首屏渲染与交互）
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => _warmupAudioPipeline(), { timeout: 3000 })
  } else {
    setTimeout(_warmupAudioPipeline, 1500)
  }

  // 播放模式 key 见顶部 PLAY_MODES 注册表（默认列表循环）
  const playMode = ref('repeat')

  // 桌面歌词开关
  const showDesktopLyrics = ref(false)

  // 切歌方向：'next' | 'prev' | null，用于全屏歌词页的过渡动画
  const songChangeDirection = ref(null)

  // 保存的播放数据
  const savedTime = ref(0)
  const savedVolume = ref(0.7)

  // 随机模式：备份原始顺序
  const originalQueue = ref([])

  // seek 偏移量：当通过 URL reload 方式 seek 到中途时，Audio 元素内部时间线从 0 开始，
  // 此偏移量用于将 currentTime 映射回完整歌曲的时间轴
  let _seekOffset = 0
  // 会话恢复：等待元数据加载完成后跳转到上次进度
  let _pendingSeek = 0

  // 返回当前真实播放时间（绕过 timeupdate 节流，适用于逐字歌词动画等高频场景）
  // 过渡期间仍指向淡出中的 Deck，提交时才切到下一首，保证歌词与听到的声音一致
  function getLiveTime() {
    return (audio.value?.currentTime || 0) + _seekOffset
  }

  // ==================== 过渡规划与执行 ====================

  // DevTools 日志：kind 便于过滤（plan/degrade/arm/start/commit/cancel/skip/beat）
  // 降级与取消用 warn，其余用 info；transitionDebug 保留最近一次事件供界面/调试读取
  function _noteTransition(kind, detail) {
    const payload = { at: Date.now(), kind, ...detail }
    transitionDebug.value = payload
    const warn = kind === 'cancel' || kind === 'degrade'
    // skip/degrade/cancel 把原因直接写进消息行，Console 不展开对象也能看到
    const reason = (kind === 'skip' || kind === 'degrade' || kind === 'cancel') && detail?.reason
      ? ` (${detail.reason})`
      : ''
    const head = `%c[transition] ${kind}${reason}`
    const style = warn
      ? 'color:#e6a23c;font-weight:600'
      : 'color:#2f9e44;font-weight:600'
    if (warn) console.warn(head, style, detail)
    else console.info(head, style, detail)
  }

  // 同一首曲的同一原因只提示一次，避免 timeupdate 每 250ms 刷屏
  const _skipNotes = new Set()

  function _noteSkip(reason, extra) {
    const key = `${currentIndex.value}:${reason}`
    if (_skipNotes.has(key)) return
    _skipNotes.add(key)
    _noteTransition('skip', {
      reason,
      track: currentTrack.value?.title || '',
      ...extra
    })
  }

  // 曲目在库内的 ID（用于节拍分析缓存）；无有效 ID 时返回 null
  function _beatId(track) {
    if (!track) return null
    const id = Number(track.id)
    return Number.isFinite(id) && id > 0 ? id : null
  }

  // 分析队列收敛：只同步「当前曲 + 下一首」；空集合表示没有下一首，后端会丢弃排队任务
  let _lastBeatSyncKey = ''
  let _lastBeatSyncAt = 0

  function _syncBeats(entries) {
    const ids = entries.map(e => e.id)
    const key = ids.join(',')
    const now = Date.now()
    // 全部已就绪：不需要再请求
    if (ids.length > 0 && ids.every(id => _beatCache.get(id)?.status === 'ready')) {
      _lastBeatSyncKey = key
      return
    }
    if (!key) {
      // 没有下一首：只在状态变化时发一次空同步
      if (_lastBeatSyncKey === '') return
      _lastBeatSyncKey = ''
      _lastBeatSyncAt = now
    } else {
      if (key === _lastBeatSyncKey && now - _lastBeatSyncAt < 3000) return
      if (key !== _lastBeatSyncKey) _noteTransition('beat', { action: 'sync', ids })
      _lastBeatSyncKey = key
      _lastBeatSyncAt = now
    }

    const titles = new Map(entries.map(e => [e.id, e.title]))
    fetch(apiUrl('/api/analysis/beat/prefetch'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ songIds: ids })
    }).then(res => (res.ok ? res.json() : null)).then(data => {
      for (const item of data?.items || []) {
        if (!item || item.songId == null) continue
        if (item.status === 'ready' || item.status === 'error' || item.status === 'unavailable') {
          const sid = Number(item.songId)
          const prev = _beatCache.get(sid)
          _beatCache.set(sid, item)
          // 只在状态发生变化时输出，避免轮询刷屏
          if (prev?.status !== item.status) {
            _noteTransition('beat', {
              action: item.status,
              songId: sid,
              title: titles.get(sid) || '',
              bpm: item.bpm,
              confidence: item.confidence,
              reason: item.reason,
              error: item.error
            })
          }
        }
      }
    }).catch((err) => {
      _noteTransition('beat', { action: 'sync_failed', ids, error: String(err?.message || err) })
    })
  }

  function _prefetchTransitionData() {
    const settings = useSettingsStore()
    if (settings.transitionMode === 'off') {
      _syncBeats([])
      return
    }
    if (playMode.value === 'repeat-one') {
      _syncBeats([])
      return
    }
    const cur = currentTrack.value
    const idx = _peekNextIndex()
    const nextTrack = idx >= 0 ? queue.value[idx] : null
    // 没有下一首：不可能发生过渡，不做分析并清空后端排队任务
    if (!nextTrack) {
      _syncBeats([])
      return
    }
    // 同专辑始终无缝补缝，不需要节拍/静音数据
    if (_sameAlbum(cur, nextTrack)) {
      _syncBeats([])
      return
    }
    const entries = []
    const curId = _beatId(cur)
    if (curId) entries.push({ id: curId, title: cur?.title || '' })
    const nextId = _beatId(nextTrack)
    if (nextId) entries.push({ id: nextId, title: nextTrack.title || '' })
    _syncBeats(entries)
  }

  // 自然结束时的下一首索引（与 next() 的循环逻辑保持一致）
  function _peekNextIndex() {
    if (queue.value.length < 2) return -1
    let i = currentIndex.value + 1
    if (i >= queue.value.length) {
      if (playMode.value === 'repeat' || playMode.value === 'shuffle') i = 0
      else return -1
    }
    return i
  }

  function _normText(s) {
    return String(s || '').trim().toLowerCase()
  }

  // 同专辑判定：专辑名与艺人一致，且不是"未知专辑"这类兜底值
  function _sameAlbum(a, b) {
    const al1 = _normText(a?.album)
    const al2 = _normText(b?.album)
    if (!al1 || !al2 || al1 === '未知专辑' || al2 === '未知专辑') return false
    return al1 === al2 && _normText(a?.artist) === _normText(b?.artist)
  }

  // 在目标时间附近找一个小节线/拍点，让淡出从节拍边界开始
  function _pickBoundary(beat, target) {
    let best = null
    for (const t of beat?.downbeats || []) {
      const d = Math.abs(t - target)
      if (d <= 0.55 && (!best || d < best.d)) best = { time: t, d, kind: 'downbeat' }
    }
    if (best) return best
    for (const t of beat?.beats || []) {
      const d = Math.abs(t - target)
      if (d <= 0.25 && (!best || d < best.d)) best = { time: t, d, kind: 'beat' }
    }
    return best
  }

  // 片尾可跳过的静音：至少 1 秒才处理，最多 20 秒或 20% 时长
  function _planningEnd(total, beat) {
    if (!beat || beat.status !== 'ready') return total
    const raw = Number(beat.outroSilence) || 0
    if (raw < 1.0) return total
    const cap = Math.min(20, Math.max(0, total * 0.2))
    return Math.max(1, total - Math.min(raw, cap))
  }

  // 片头静音跳过上限 8 秒，避免误判时把有效前奏整段跳过
  function _introSkip(beat) {
    if (!beat || beat.status !== 'ready') return 0
    return Math.min(8, Math.max(0, (Number(beat.introSilence) || 0) - 0.15))
  }

  // 下一首的切入位置：跳过片头静音，落在第一个小节线/拍点上
  function _nextEntryStart(beat) {
    const intro = _introSkip(beat)
    const down = (beat?.downbeats || []).find(t => t >= intro)
    if (down != null) return down
    const b = (beat?.beats || []).find(t => t >= intro)
    return b != null ? b : intro
  }

  // 普通交叉（也是所有智能失败时的降级目标）：同秒数、从下一首开头淡入
  function _plainPlan(idx, total, seconds, reason, nextTrack, nextBeat, curBeat) {
    const end = _planningEnd(total, curBeat)
    const fade = Math.min(seconds, Math.max(0.3, end * 0.6))
    return {
      type: 'crossfade',
      targetIndex: idx,
      targetPath: nextTrack.path,
      fadeDuration: fade,
      fadeStart: Math.max(0, end - fade),
      endAt: end,
      incomingStart: _introSkip(nextBeat),
      bars: 0,
      reason
    }
  }

  // 节拍数据是否仍在分析中（用于把规划时机推迟到数据就绪）
  function _smartDataPending() {
    const idx = _peekNextIndex()
    if (idx < 0) return false
    const cur = _beatCache.get(_beatId(currentTrack.value))
    const next = _beatCache.get(_beatId(queue.value[idx]))
    const pending = (v) => !v || v.status === 'queued' || v.status === 'running'
    return pending(cur) || pending(next)
  }

  function _buildPlan(total) {
    const settings = useSettingsStore()
    const idx = _peekNextIndex()
    if (idx < 0) return null
    const cur = currentTrack.value
    const nextTrack = queue.value[idx]
    if (!cur || !nextTrack?.url) return null
    const seconds = Math.min(12, Math.max(1, Number(settings.transitionSeconds) || 4))

    // 已缓存的分析数据（可能来自上一轮播放/上一模式）
    const curId = _beatId(cur)
    const nextId = _beatId(nextTrack)
    const bc = curId ? _beatCache.get(curId) : null
    const bn = nextId ? _beatCache.get(nextId) : null

    if (settings.transitionMode === 'off') return null

    // 同专辑连续曲目：不分模式都用短交叉补缝，避免专辑曲目之间出现静音
    if (_sameAlbum(cur, nextTrack)) {
      const fade = Math.min(0.35, seconds)
      return {
        type: 'gapless',
        targetIndex: idx,
        targetPath: nextTrack.path,
        fadeDuration: fade,
        fadeStart: Math.max(0, total - fade),
        endAt: total,
        incomingStart: 0,
        bars: 0
      }
    }

    if (settings.transitionMode !== 'smart') {
      return _plainPlan(idx, total, seconds, 'mode_crossfade', nextTrack, bn, bc)
    }
    // 智能节拍及其降级统一用固定目标时长：时长滑块只服务普通交叉
    const smartSeconds = 4
    // seek 偏移：Deck 时间线从偏移处开始，节拍数据是整曲时间，无法直接对齐，先走普通交叉
    if (_seekOffset > 0) {
      return _plainPlan(idx, total, smartSeconds, 'seek_offset', nextTrack, bn, bc)
    }

    // 智能节拍：必须两首都分析完成且置信度达标，否则降级为普通交叉
    if (!curId || !nextId) return _plainPlan(idx, total, smartSeconds, 'no_analysis_source', nextTrack, bn, bc)
    if (!bc || bc.status !== 'ready') {
      return _plainPlan(idx, total, smartSeconds, bc?.status === 'error' ? 'analysis_failed' : 'beat_pending', nextTrack, bn, null)
    }
    if (!bn || bn.status !== 'ready') {
      return _plainPlan(idx, total, smartSeconds, bn?.status === 'error' ? 'analysis_failed' : 'beat_pending', nextTrack, bn, bc)
    }
    if ((bc.confidence ?? 0) < 0.35 || (bn.confidence ?? 0) < 0.35) {
      return _plainPlan(idx, total, smartSeconds, 'low_confidence', nextTrack, bn, bc)
    }

    const bpmCur = Number(bc.bpm) || 0
    const bpmNext = Number(bn.bpm) || 0
    if (!bpmCur || !bpmNext) return _plainPlan(idx, total, smartSeconds, 'no_bpm', nextTrack, bn, bc)

    // 固定目标秒数换算为整小节（4/4）；BPM 差较大时缩短到 1–2 小节，差距过大改为节拍卡点
    const end = _planningEnd(total, bc)
    const barDur = 240 / bpmCur
    let bars = Math.min(8, Math.max(1, Math.round(smartSeconds / barDur)))
    let fade = bars * barDur
    const ratio = bpmNext / bpmCur
    const diff = Math.abs(ratio - 1)
    let strategy = 'bars'
    if (diff > 0.35) {
      strategy = 'cut'
      bars = 0
      fade = Math.max(0.35, Math.min(0.7, smartSeconds * 0.12))
    } else if (diff > 0.18) {
      strategy = 'short'
      bars = Math.max(1, Math.min(bars, 2))
      fade = bars * barDur
    }
    fade = Math.min(fade, Math.max(0.3, end * 0.5))

    const target = Math.max(0, end - fade)
    const boundary = _pickBoundary(bc, target)
    // 小节线不能落进片尾静音区
    const fadeStart = Math.min(boundary ? boundary.time : target, Math.max(0, end - 0.3))
    return {
      type: 'smart',
      targetIndex: idx,
      targetPath: nextTrack.path,
      fadeDuration: Math.max(0.3, end - fadeStart),
      fadeStart,
      endAt: end,
      incomingStart: _nextEntryStart(bn),
      bars,
      bpmCur,
      bpmNext,
      strategy,
      boundary: boundary?.kind || 'none',
      confidence: Math.min(bc.confidence ?? 0, bn.confidence ?? 0)
    }
  }

  // 由当前 Deck 的 timeupdate 驱动：规划 → 预载 → 到点淡出
  function _tickTransition() {
    if (_transition) return
    if (!isPlaying.value) return
    const settings = useSettingsStore()
    if (settings.transitionMode === 'off') {
      _noteSkip('mode_off')
      return
    }
    if (playMode.value === 'repeat-one') {
      _noteSkip('repeat_one')
      return
    }
    const deck = _decks[_activeDeck]
    if (!deck) return

    const now = Date.now()
    if (now - _lastPrefetchAt >= 5000) {
      _lastPrefetchAt = now
      _prefetchTransitionData()
    }

    const total = deck.duration
    if (!Number.isFinite(total) || total <= 0) return

    // 明确区分「没有下一首」和「最后一首」：避免统一落到模糊的 no_plan
    const nextIdx = _peekNextIndex()
    if (nextIdx < 0) {
      _noteSkip(
        queue.value.length < 2 ? 'no_next' : 'last_track',
        { queueLength: queue.value.length, mode: playMode.value }
      )
      return
    }
    const nextTrack = queue.value[nextIdx]
    if (!nextTrack) {
      _noteSkip('no_next')
      return
    }
    if (!nextTrack.url) {
      _noteSkip('next_no_url', { to: nextTrack.title || '' })
      return
    }
    // 关闭过渡但开启同专辑无缝时，只有同专辑曲目才继续
    if (settings.transitionMode === 'off' && !_sameAlbum(currentTrack.value, nextTrack)) {
      _noteSkip('mode_off')
      return
    }

    // 有效结尾：扣除可跳过的片尾静音，规划、等待与预载都按它计算
    const totalEnd = _planningEnd(total, _beatCache.get(_beatId(currentTrack.value)))
    const remainingToEnd = totalEnd - deck.currentTime

    if (!_plan) {
      if (now < _planSkipUntil) return
      // 提前规划：即使分析未完成也先落普通计划，数据到齐后可升级
      if (remainingToEnd > 45) return
      const plan = _buildPlan(total)
      if (!plan) {
        _planSkipUntil = now + 2000
        _noteSkip('no_plan', { remaining: Number(remainingToEnd.toFixed(1)), mode: settings.transitionMode })
        return
      }
      if (queue.value[plan.targetIndex]?.path !== plan.targetPath) return
      _plan = plan
      const degrade = plan.type === 'crossfade' && plan.reason !== 'mode_crossfade'
      _noteTransition(degrade ? 'degrade' : 'plan', {
        from: currentTrack.value?.title || '',
        to: queue.value[plan.targetIndex]?.title || '',
        type: plan.type,
        reason: plan.reason,
        fade: Number(plan.fadeDuration.toFixed(2)),
        fadeStart: Number(plan.fadeStart.toFixed(2)),
        incomingStart: Number((plan.incomingStart || 0).toFixed(2)),
        outroSkip: Number(Math.max(0, total - plan.endAt).toFixed(1)),
        bars: plan.bars,
        bpmCur: plan.bpmCur,
        bpmNext: plan.bpmNext,
        strategy: plan.strategy,
        boundary: plan.boundary,
        confidence: plan.confidence
      })
    } else {
      // 分析数据晚到：在淡出开始前允许把普通交叉升级为智能节拍
      _maybeUpgradePlan(total, deck)
    }

    if (_plan.fadeStart - deck.currentTime > 3.5) return
    _armTransition(_plan)
  }

  // 降级计划在节拍数据到齐后重新规划；必须在淡出点前留出预载时间
  function _maybeUpgradePlan(total, deck) {
    if (!_plan || _plan.type !== 'crossfade' || _plan.reason !== 'beat_pending') return
    if (useSettingsStore().transitionMode !== 'smart') return
    if (_smartDataPending()) return
    const now = Date.now()
    if (now - _lastUpgradeAt < 1000) return
    _lastUpgradeAt = now
    const upgrade = _buildPlan(total)
    if (!upgrade || upgrade.type === 'crossfade') return
    if (upgrade.fadeStart - deck.currentTime < 1.5) return
    const before = _plan
    _plan = upgrade
    _noteTransition('upgrade', {
      from: currentTrack.value?.title || '',
      to: queue.value[upgrade.targetIndex]?.title || '',
      oldType: before.type,
      type: upgrade.type,
      fade: Number(upgrade.fadeDuration.toFixed(2)),
      fadeStart: Number(upgrade.fadeStart.toFixed(2)),
      incomingStart: Number((upgrade.incomingStart || 0).toFixed(2)),
      outroSkip: Number(Math.max(0, total - upgrade.endAt).toFixed(1))
    })
  }

  function _armTransition(plan) {
    if (_transition) return
    const nextTrack = queue.value[plan.targetIndex]
    if (!nextTrack?.url || nextTrack.path !== plan.targetPath) {
      _noteSkip('next_unavailable', { to: nextTrack?.title || '', hasUrl: !!nextTrack?.url })
      _plan = null
      return
    }
    const incoming = _decks[1 - _activeDeck]
    if (!incoming) return
    try { incoming.pause() } catch {}
    incoming.volume = 0
    incoming.src = nextTrack.url
    try { incoming.load() } catch {}
    const applySeek = () => {
      try { incoming.currentTime = plan.incomingStart || 0 } catch {}
    }
    if (incoming.readyState >= 1) applySeek()
    else incoming.addEventListener('loadedmetadata', applySeek, { once: true })

    _transition = {
      phase: 'arming',
      plan,
      incomingDeck: incoming,
      outgoingDeck: _decks[_activeDeck]
    }
    _noteTransition('arm', {
      from: currentTrack.value?.title || '',
      to: nextTrack.title,
      type: plan.type,
      fade: Number(plan.fadeDuration.toFixed(2)),
      incomingStart: Number((plan.incomingStart || 0).toFixed(2)),
      endAt: Number((plan.endAt || 0).toFixed(1))
    })
    clearInterval(_armTimer)
    _armTimer = setInterval(_checkTransitionStart, 50)
  }

  function _checkTransitionStart() {
    const tr = _transition
    if (!tr || tr.phase !== 'arming') {
      clearInterval(_armTimer)
      _armTimer = null
      return
    }
    if (!isPlaying.value) {
      _cancelTransition('paused')
      return
    }
    const out = tr.outgoingDeck
    if (!out || !Number.isFinite(out.duration)) {
      _cancelTransition('no_duration')
      return
    }
    if (out.currentTime + 0.03 < tr.plan.fadeStart) return
    _runTransition()
  }

  function _runTransition() {
    const tr = _transition
    if (!tr) return
    clearInterval(_armTimer)
    _armTimer = null
    const out = tr.outgoingDeck
    const inc = tr.incomingDeck
    // 收口到规划的有效结尾（扣除片尾静音），迟启动时自动缩短淡出，避免切掉正片
    const endAt = Number.isFinite(tr.plan.endAt) ? tr.plan.endAt : (out.duration || 0)
    const remaining = Math.max(0.3, endAt - out.currentTime)
    tr.phase = 'running'
    tr.fadeDuration = Math.max(0.3, Math.min(tr.plan.fadeDuration, remaining))
    tr.startedAt = performance.now()
    inc.volume = 0
    try { inc.currentTime = tr.plan.incomingStart || 0 } catch {}
    inc.play().catch((err) => {
      // 播放被拒绝（解码失败/策略限制）：放弃过渡，让当前曲继续
      if (err?.name !== 'AbortError') _cancelTransition('next_play_failed')
    })
    clearInterval(_transitionTimer)
    _transitionTimer = setInterval(_tickEnvelope, 25)
    _noteTransition('start', {
      from: currentTrack.value?.title || '',
      to: queue.value[tr.plan.targetIndex]?.title || '',
      fade: Number(tr.fadeDuration.toFixed(2)),
      incomingStart: Number((tr.plan.incomingStart || 0).toFixed(2)),
      type: tr.plan.type,
      late: Number((out.currentTime - tr.plan.fadeStart).toFixed(3)),
      endAt: Number((tr.plan.endAt || 0).toFixed(1)),
      readyState: inc.readyState
    })
  }

  // 等功率交叉：out = cos，in = sin，听感响度平稳
  function _tickEnvelope() {
    const tr = _transition
    if (!tr || tr.phase !== 'running') {
      clearInterval(_transitionTimer)
      _transitionTimer = null
      return
    }
    const p = Math.min(1, (performance.now() - tr.startedAt) / (tr.fadeDuration * 1000))
    const base = _deckBaseVolume()
    tr.outgoingDeck.volume = Math.max(0, Math.min(1, base * Math.cos(p * Math.PI / 2)))
    tr.incomingDeck.volume = Math.max(0, Math.min(1, base * Math.sin(p * Math.PI / 2)))
    if (p >= 1) _commitTransition()
  }

  function _commitTransition() {
    const tr = _transition
    if (!tr) return
    _transition = null
    clearInterval(_transitionTimer)
    _transitionTimer = null
    clearInterval(_armTimer)
    _armTimer = null

    const inc = tr.incomingDeck
    const out = tr.outgoingDeck
    const track = queue.value[tr.plan.targetIndex]
    const fromTitle = currentTrack.value?.title || ''
    // 上一曲按"完整听完"结算（音量为 0、临近结尾）
    _reportComplete()
    try { out.pause() } catch {}
    const base = _deckBaseVolume()
    out.volume = base
    inc.volume = base

    _activeDeck = _decks.indexOf(inc)
    audio.value = inc
    _seekOffset = 0
    currentIndex.value = tr.plan.targetIndex
    currentTime.value = inc.currentTime
    duration.value = Number.isFinite(inc.duration) && inc.duration > 0
      ? inc.duration
      : (track?.duration || 0)
    _playTracked = false
    _trackStartedAt = Date.now()
    _lastTrackInfo = track
    isPlaying.value = !inc.paused
    songChangeDirection.value = 'next'
    _plan = null
    _planSkipUntil = 0
    _lastUpgradeAt = 0
    _skipNotes.clear()
    _noteTransition('commit', {
      from: fromTitle,
      to: track?.title || '',
      incomingAt: Number((inc.currentTime || 0).toFixed(2)),
      duration: Number((Number.isFinite(inc.duration) ? inc.duration : 0).toFixed(2))
    })
    _prefetchTransitionData()
  }

  function _cancelTransition(reason) {
    if (!_transition) return
    const tr = _transition
    _transition = null
    clearInterval(_transitionTimer)
    _transitionTimer = null
    clearInterval(_armTimer)
    _armTimer = null
    try { tr.incomingDeck.pause() } catch {}
    tr.incomingDeck.volume = 0
    tr.outgoingDeck.volume = _deckBaseVolume()
    _plan = null
    _noteTransition('cancel', {
      reason,
      phase: tr.phase,
      from: currentTrack.value?.title || '',
      to: queue.value[tr.plan.targetIndex]?.title || ''
    })
  }

  // 深拷贝队列
  function cloneQueue(src) {
    return src.map(t => ({ ...t }))
  }

  // 用 path 在队列中查找索引
  function findIndexByPath(q, track) {
    if (!track || !track.path) return -1
    return q.findIndex(t => t.path === track.path)
  }

  // Fisher-Yates 洗牌
  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]]
    }
    return arr
  }

  // ==================== 双 Deck 播放层 ====================
  // 两个 Audio 元素常驻：过渡时两首同时播放，各自改元素音量做等功率交叉，
  // 提交时切换 audio 指向。两个元素在首次播放时一起接入 analyser 链路，
  // 避免提交瞬间才接线产生爆音。
  const transitionDebug = ref(null)
  const _decks = []
  let _activeDeck = 0
  let _pipelineReady = false
  let _pipelinePending = null

  // 过渡状态：arming（预载下一首，等待淡出点）→ running（音量交叉）→ committed
  let _transition = null
  let _transitionTimer = null
  let _armTimer = null
  // 当前曲的过渡规划（缓存到曲目切换/跳转/设置变更时失效）
  let _plan = null
  let _planSkipUntil = 0
  let _lastUpgradeAt = 0
  // 节拍数据缓存与分析同步节流
  let _beatCache = new Map()
  let _lastPrefetchAt = 0

  function _createDeck() {
    const el = new Audio()
    el.crossOrigin = 'anonymous'    // Web Audio API 取流必备
    el.preload = 'auto'
    el.volume = _deckBaseVolume()
    el.addEventListener('play', () => _ensurePipeline())
    el.addEventListener('timeupdate', () => _onTimeUpdate(el))
    el.addEventListener('loadedmetadata', () => _onLoadedMetadata(el))
    el.addEventListener('ended', () => _onEnded(el))
    el.addEventListener('error', () => _onError(el))
    el.addEventListener('progress', () => _onProgress(el))
    return el
  }

  // Web Audio 频谱分析管线：两个 Deck 都接到同一个 analyser → destination
  function _ensurePipeline() {
    if (_pipelineReady) return
    if (_pipelinePending) return _pipelinePending
    _pipelinePending = _setupPipeline().finally(() => { _pipelinePending = null })
    return _pipelinePending
  }

  async function _setupPipeline() {
    try {
      const ctx = _warmCtx || new AudioContext()
      let analyser = _warmAnalyser
      if (!analyser) {
        analyser = ctx.createAnalyser()
        analyser.fftSize = 128           // 64 频段，性能优先
        analyser.smoothingTimeConstant = 0.6
        _warmCtx = ctx
        _warmAnalyser = analyser
      }
      if (!_masterGain) {
        _masterGain = ctx.createGain()
      }
      // 等待 resume 期间用户可能改过音量/静音，先同步到输出增益
      _masterGain.gain.value = isMuted.value ? 0 : volume.value

      // 预热创建的是挂起状态：先在用户手势内恢复，再接线（避免静音窗口）
      if (ctx.state === 'suspended') {
        try { await ctx.resume() } catch {}
      }
      if (ctx.state !== 'running') return

      // 链路：Deck 元素 → AnalyserNode（采集未受用户音量影响的原始信号）→ _masterGain → 扬声器
      if (!_masterGainConnected) {
        analyser.connect(_masterGain)
        _masterGain.connect(ctx.destination)
        _masterGainConnected = true
      }
      for (const el of _decks) {
        if (el && !el._mbSource) {
          el._mbSource = ctx.createMediaElementSource(el)
          // 元素层改由 Web Audio 接管：音量固定 1，用户音量交给 _masterGain
          el.volume = 1
          el._mbSource.connect(analyser)
        }
      }
      audioCtx.value = ctx
      analyserNode.value = analyser
      _pipelineReady = true
      // 接管后重设 Deck 元素音量：在播 Deck = 1，其它 = 0；若正处于交叉淡化则保持包络（不再乘用户音量）
      const tr = _transition
      if (tr && tr.phase === 'running') {
        const p = Math.min(1, (performance.now() - tr.startedAt) / (tr.fadeDuration * 1000))
        tr.outgoingDeck.volume = Math.max(0, Math.min(1, Math.cos(p * Math.PI / 2)))
        tr.incomingDeck.volume = Math.max(0, Math.min(1, Math.sin(p * Math.PI / 2)))
      } else {
        for (const el of _decks) {
          if (el) el.volume = el === audio.value ? 1 : 0
        }
      }
      _syncOutputGain()
    } catch (e) {
      console.warn('[audio-rhythm] AudioContext 初始化失败:', e)
    }
  }

  function _onTimeUpdate(el) {
    if (el !== _decks[_activeDeck]) return
    currentTime.value = el.currentTime + _seekOffset
    // 最低试听 30 秒计为一次有效播放（对齐 Spotify 标准）
    if (!_playTracked && el.currentTime >= 30) {
      const track = currentTrack.value
      if (track) {
        _playTracked = true
        _trackPlay(track)
      }
    }
    _tickTransition()
  }

  function _onLoadedMetadata(el) {
    if (el !== _decks[_activeDeck]) return
    // seek 偏移时流时长是裁剪后的，不要覆盖完整时长
    if (_seekOffset === 0) {
      duration.value = el.duration
    }
  }

  function _onEnded(el) {
    if (el !== _decks[_activeDeck]) return
    if (_transition) {
      // 淡出收尾时正好播完：提前提交（正常情况定时器会先提交）
      if (_transition.phase === 'running') {
        _commitTransition()
      } else {
        _cancelTransition('ended_before_start')
        _finishEnded()
      }
      return
    }
    _finishEnded()
  }

  function _finishEnded() {
    // 短曲（不足 30 秒）播完也计为有效播放
    if (!_playTracked) {
      _playTracked = true
      const track = currentTrack.value
      if (track) _trackPlay(track)
    }
    // 听完反馈（画像正样本）
    _reportComplete()
    // 单曲循环：显式归零重播。同 src 再次赋值浏览器不重载、从末尾 resume 会立即再 ended，
    // play(同 index) 是失效的（历史 bug：单曲循环表现为播完即停）
    if (playMode.value === 'repeat-one') {
      _playTracked = false
      _trackStartedAt = Date.now()
      _seekOffset = 0
      currentTime.value = 0
      if (audio.value) {
        audio.value.currentTime = 0
        audio.value.play().then(() => { isPlaying.value = true }).catch(() => {})
      }
      return
    }
    next()
  }

  function _onError(el) {
    const a = el
    const codes = { 1: 'MEDIA_ERR_ABORTED', 2: 'MEDIA_ERR_NETWORK', 3: 'MEDIA_ERR_DECODE', 4: 'MEDIA_ERR_SRC_NOT_SUPPORTED' }
    console.error('音频播放错误:', codes[a.error?.code] || a.error?.code, a.error?.message || '', a.src)
    if (el !== _decks[_activeDeck]) {
      // 下一首预载失败：取消过渡，交给正常 ended → next() 流程重试
      if (_transition && _transition.incomingDeck === el) _cancelTransition('next_load_error')
      return
    }
    next()
  }

  function _onProgress(el) {
    if (el !== _decks[_activeDeck]) return
    if (el.buffered.length > 0) {
      const end = el.buffered.end(el.buffered.length - 1)
      if (el.duration > 0) {
        bufferedPercent.value = Math.min(100, (end / el.duration) * 100)
      }
    }
  }

  // 初始化音频
  function initAudio() {
    if (audio.value) return
    _decks[0] = _createDeck()
    _decks[1] = _createDeck()
    _activeDeck = 0
    audio.value = _decks[0]
  }

  // 当前播放的歌曲
  const currentTrack = computed(() => {
    if (currentIndex.value >= 0 && currentIndex.value < queue.value.length) {
      return queue.value[currentIndex.value]
    }
    return null
  })

  // 播放进度百分比
  const progress = computed(() => {
    if (duration.value > 0) return (currentTime.value / duration.value) * 100
    return 0
  })

  // 队列中是否还有下一首
  const hasNext = computed(() => {
    if (playMode.value === 'repeat' || playMode.value === 'repeat-one' || playMode.value === 'shuffle') return true
    return currentIndex.value < queue.value.length - 1
  })

  const hasPrev = computed(() => {
    if (playMode.value === 'repeat' || playMode.value === 'repeat-one' || playMode.value === 'shuffle') return true
    return currentIndex.value > 0
  })

  // 播放追踪：记录到后端统计
  let _playTracked = false
  let _trackStartedAt = 0
  let _lastTrackInfo = null
  const SKIP_THRESHOLD_MS = 15000

  function _reportSkipIfNeeded() {
    const prev = _lastTrackInfo
    if (!prev || _playTracked) return
    if (Date.now() - _trackStartedAt >= SKIP_THRESHOLD_MS) return
    const ratio = duration.value > 0
      ? Math.min(1, currentTime.value / duration.value) : 0
    useAiStore().reportFeedback('skip', prev, { durationRatio: ratio })
  }

  function _reportComplete() {
    const track = _lastTrackInfo || currentTrack.value
    if (!track) return
    const ratio = duration.value > 0
      ? Math.min(1, currentTime.value / duration.value) : 1
    useAiStore().reportFeedback('complete', track, { durationRatio: ratio })
  }

  async function _trackPlay(track) {
    try {
      await fetch(apiUrl('/api/stats/play'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_path: track.path,
          title: track.title || '',
          artist: track.artist || '',
          album: track.album || '',
          duration_played: Math.round(audio.value?.currentTime || 0),
          duration_ratio: duration.value > 0
            ? Math.min(1, (audio.value?.currentTime || 0) / duration.value) : 0
        })
      })
    } catch { /* 静默失败，不影响播放 */ }
  }

  // 播放指定索引
  function play(index) {
    initAudio()
    if (index < 0 || index >= queue.value.length) return

    // 手动切歌/直接起播：中断进行中的过渡，避免两个 Deck 同时出声
    _cancelTransition('track_change')
    _plan = null
    _planSkipUntil = 0
    _lastUpgradeAt = 0
    _skipNotes.clear()

    // 切换前上报"跳过"反馈（新曲未满 15 秒且未计有效播放）
    _reportSkipIfNeeded()

    _seekOffset = 0
    _playTracked = false

    // 切歌方向：next/prev 已显式设置则沿用；双击起播等直接播放按索引推断
    // （index 后移=next、前移=prev、同曲重播不设方向即无切歌动画）
    if (!songChangeDirection.value) {
      if (index > currentIndex.value) songChangeDirection.value = 'next'
      else if (index < currentIndex.value) songChangeDirection.value = 'prev'
    }

    currentIndex.value = index
    // 立即归零：audio.src 切换后 timeupdate 尚未触发，currentTime ref 会残留
    // 上一曲的位置，导致「上一曲」误判为当前曲已播 >3s 而只把本曲倒回开头
    currentTime.value = 0
    const track = queue.value[index]
    _trackStartedAt = Date.now()
    _lastTrackInfo = track
    if (audio.value) {
      audio.value.src = track.url
      audio.value.play().then(() => {
        isPlaying.value = true
      }).catch(err => {
        if (err.name === 'AbortError') return
        console.error('播放失败:', track.path, track.title, err)
      })
    }
    // 智能节拍：起播即预取当前曲与下一首的分析结果（单 worker，播放前通常已完成）
    _lastPrefetchAt = Date.now()
    _prefetchTransitionData()
  }

  // 暂停
  function pause() {
    _cancelTransition('paused')
    _plan = null
    audio.value?.pause()
    isPlaying.value = false
  }

  // 恢复
  function resume() {
    audio.value?.play().then(() => {
      isPlaying.value = true
    }).catch(() => {})
  }

  // 切换播放/暂停
  function togglePlay() {
    if (isPlaying.value) pause()
    else resume()
  }

  // 下一首（手动切歌，不受模式影响；单曲循环只约束自然结束的重播行为）
  function next() {
    if (queue.value.length === 0) return
    songChangeDirection.value = 'next'
    let nextIndex = currentIndex.value + 1
    if (nextIndex >= queue.value.length) {
      if (playMode.value === 'repeat' || playMode.value === 'shuffle') {
        nextIndex = 0
      } else {
        pause()
        return
      }
    }
    play(nextIndex)
  }

  // 上一首：始终切到上一曲
  function prev() {
    if (queue.value.length === 0) return
    // 不再做「当前曲已播 >3s 则倒回本曲开头」的判定：该行为会随进度条被
    // 人为拖动而变化（拖到后半段后按上一曲必然变成重播本曲），与「上一曲」
    // 按钮的语义冲突。需要重听当前曲时直接拖进度条回 0 即可
    songChangeDirection.value = 'prev'
    let prevIndex = currentIndex.value - 1
    if (prevIndex < 0) {
      prevIndex = playMode.value === 'repeat' || playMode.value === 'shuffle' ? queue.value.length - 1 : 0
    }
    play(prevIndex)
  }

  // 调整进度
  function seek(percent) {
    if (!audio.value || !duration.value) return
    _cancelTransition('seek')
    _plan = null
    _planSkipUntil = 0
    _lastUpgradeAt = 0
    _skipNotes.clear()
    const target = (percent / 100) * duration.value
    // 立即同步状态时间：否则 UI 会等 timeupdate（约 250ms）才更新，
    // 拖拽结束/双击回零时进度条会先闪回旧位置
    currentTime.value = target
    const distance = Math.abs(target - (audio.value.currentTime + _seekOffset))

    const track = currentTrack.value
    const ext = track?.path?.split('.').pop()?.toLowerCase()

    // FLAC：远距离 seek（>5s）或 seek 到当前流起始之前，需通过 URL reload 让 ffmpeg 从目标位置开始解码
    // _seekOffset > 0 时当前 WAV 流从 _seekOffset 秒开始，seek 到该点之前会导致内部时间为负，必须重载
    if (ext === 'flac' && (distance > 5 || (_seekOffset > 0 && target < _seekOffset))) {
      _seekViaReload(target)
      return
    }

    // 近距离 seek 或非 FLAC：直接设置 currentTime（需减去偏移量映射回 Audio 内部时间线）
    audio.value.currentTime = target - _seekOffset
  }

  // FLAC 远距离 seek：重新请求 ffmpeg 从目标时间开始解码
  function _seekViaReload(targetTime) {
    const a = audio.value
    const track = currentTrack.value
    if (!a || !track?.url) return

    const wasPlaying = !a.paused
    const vol = a.volume

    _seekOffset = targetTime
    // 防御性清理 URL 中旧的 start= 参数，再追加新的
    const baseUrl = track.url.replace(/[&?]start=[\d.]+/g, '')
    const sep = baseUrl.includes('?') ? '&' : '?'
    a.src = baseUrl + sep + 'start=' + targetTime.toFixed(3)

    const onReady = () => {
      a.removeEventListener('loadedmetadata', onReady)
      a.volume = vol
      if (wasPlaying) {
        a.play().catch(() => {})
      }
    }
    a.addEventListener('loadedmetadata', onReady)
  }

  // 调整音量（管线接管后作用于 AnalyserNode 之后的输出增益，不影响频谱采集）
  function setVolume(val) {
    volume.value = Math.max(0, Math.min(1, val))
    if (volume.value > 0) isMuted.value = false
    _syncOutputGain()
  }

  // 切换静音（同上：只静音输出，不切断律动分析信号）
  function toggleMute() {
    if (isMuted.value) {
      isMuted.value = false
      volume.value = savedVolume.value
    } else {
      savedVolume.value = volume.value
      isMuted.value = true
      volume.value = 0
    }
    _syncOutputGain()
  }

  // 切换桌面歌词
  function toggleDesktopLyrics() {
    showDesktopLyrics.value = !showDesktopLyrics.value
  }

  // === 随机模式进入/退出（toggle 与 set 共用，行为统一：保持当前曲不打断） ===
  function applyShuffleOn() {
    // 保存原始顺序（尚未被 shuffle 过的才保存）
    if (originalQueue.value.length === 0) {
      originalQueue.value = cloneQueue(queue.value)
    }
    const cur = queue.value[currentIndex.value]
    shuffle(queue.value)
    // 当前歌跟随到新队列中的位置，不打断播放
    if (cur) {
      const newIdx = findIndexByPath(queue.value, cur)
      if (newIdx !== -1) currentIndex.value = newIdx
    }
  }

  function applyShuffleOff() {
    if (originalQueue.value.length === 0) return
    const cur = queue.value[currentIndex.value]
    queue.value = cloneQueue(originalQueue.value)
    originalQueue.value = []
    if (cur) {
      const newIdx = findIndexByPath(queue.value, cur)
      if (newIdx !== -1) currentIndex.value = newIdx
    }
  }

  // 循环切换播放模式（播放栏按钮）：顺序 → 列表循环 → 单曲循环 → 随机 → ...
  function togglePlayMode() {
    const idx = PLAY_MODE_KEYS.indexOf(playMode.value)
    const nextMode = PLAY_MODE_KEYS[(idx + 1) % PLAY_MODE_KEYS.length]
    if (nextMode === 'shuffle' && playMode.value !== 'shuffle') applyShuffleOn()
    else if (playMode.value === 'shuffle' && nextMode !== 'shuffle') applyShuffleOff()
    playMode.value = nextMode
  }

  // 设定播放模式（列表页右键菜单选中：仅设定偏好，起播由调用方对目标列表执行）
  function setPlayMode(mode) {
    if (!PLAY_MODE_KEYS.includes(mode) || mode === playMode.value) return
    if (mode === 'shuffle' && playMode.value !== 'shuffle') applyShuffleOn()
    else if (playMode.value === 'shuffle' && mode !== 'shuffle') applyShuffleOff()
    playMode.value = mode
  }

  // 列表页一键起播：以当前播放模式起播传入列表的全部歌曲。
  // 随机模式 = 打乱整个列表后从打乱序的第一首播（原序存入 originalQueue 供退出随机时恢复）
  function playListByMode(tracks) {
    if (!Array.isArray(tracks) || tracks.length === 0) return
    if (playMode.value === 'shuffle') {
      clearQueue()
      originalQueue.value = cloneQueue(tracks)
      queue.value = cloneQueue(tracks)
      shuffle(queue.value)
      currentIndex.value = 0
      play(0)
    } else {
      playAll(tracks, 0)
    }
  }

  // 添加到队尾
  function addToQueue(tracks) {
    const arr = Array.isArray(tracks) ? tracks : [tracks]
    queue.value.push(...arr)
  }

  // 添加到下一曲（插入到 currentIndex 之后）
  function addToQueueNext(track) {
    if (currentIndex.value < 0) {
      queue.value.push(track)
    } else {
      queue.value.splice(currentIndex.value + 1, 0, track)
    }
  }

  // 从队列移除
  function removeFromQueue(index) {
    if (index < currentIndex.value) currentIndex.value--
    else if (index === currentIndex.value) {
      _cancelTransition('queue_changed')
      _plan = null
      audio.value?.pause()
    }
    queue.value.splice(index, 1)
  }

  // 清空队列
  function clearQueue() {
    _cancelTransition('queue_cleared')
    _plan = null
    audio.value?.pause()
    isPlaying.value = false
    queue.value = []
    currentIndex.value = -1
    originalQueue.value = []
  }

  // 拖拽调整队列顺序：保持当前播放曲不变
  function moveInQueue(from, to) {
    const q = queue.value
    if (from < 0 || to < 0 || from >= q.length || to >= q.length || from === to) return
    const c = currentIndex.value
    const curTrack = c >= 0 && c < q.length ? q[c] : null
    const next = [...q]
    const [item] = next.splice(from, 1)
    next.splice(to, 0, item)
    queue.value = next
    if (curTrack) {
      const idx = next.findIndex(t => t === curTrack)
      if (idx !== -1) currentIndex.value = idx
    }
  }

  // 插播到下一曲：把指定项移到当前播放之后
  function moveToNext(index) {
    const q = queue.value
    const c = currentIndex.value
    if (c < 0 || index < 0 || index >= q.length || index === c) return
    const curTrack = q[c]
    const next = [...q]
    const [item] = next.splice(index, 1)
    const curIdx = next.findIndex(t => t === curTrack)
    if (curIdx === -1) return
    next.splice(curIdx + 1, 0, item)
    queue.value = next
    // 被插播项原在当前曲之前时，移除它会让当前曲整体前移一位；
    // currentTrack 由 queue[currentIndex] 计算，索引不同步会指向邻曲，
    // 表现为界面曲目信息与正在播放的音频不一致
    currentIndex.value = curIdx
  }

  // 播放全部（替换队列）。
  // 入口兜底：歌单/收藏等来源的曲目对象可能缺 url（后端只给 path），一律先按 path
  // 从曲库换出完整对象（含 audioUrl 音频流地址），否则 audio.src=undefined → error → 无限跳歌
  function playAll(tracks, startIndex = 0) {
    const lib = useLibraryStore()
    const resolved = (Array.isArray(tracks) ? tracks : []).map(t => {
      if (t && !t.url && t.path) {
        const full = lib.getTrackByPath(t.path)
        if (full) return full
      }
      return t
    }).filter(t => t && t.url)
    if (!resolved.length) return
    clearQueue()
    queue.value = [...resolved]
    const startIndexTracks = resolved
    if (playMode.value === 'shuffle') {
      // 随机模式：保存原始顺序并打乱
      originalQueue.value = cloneQueue(queue.value)
      shuffle(queue.value)
      // 找到起始歌在新队列中的位置
      const target = startIndexTracks[startIndex]
      if (target) {
        const newIdx = findIndexByPath(queue.value, target)
        play(newIdx !== -1 ? newIdx : 0)
      } else {
        play(0)
      }
    } else {
      play(startIndex)
    }
  }

  // 保存/加载设置
  function saveSettings() {
    const settings = {
      volume: volume.value,
      playMode: playMode.value,
      showDesktopLyrics: showDesktopLyrics.value
    }
    localStorage.setItem('player-settings', JSON.stringify(settings))
  }

  function loadSettings() {
    try {
      const raw = localStorage.getItem('player-settings')
      if (raw) {
        const settings = JSON.parse(raw)
        volume.value = settings.volume ?? 0.7
        _syncOutputGain()
        playMode.value = settings.playMode ?? 'sequential'
        showDesktopLyrics.value = settings.showDesktopLyrics ?? false
      }
    } catch {}
    // 启动时恢复上次播放会话（队列/当前歌曲/进度，不自动播放）
    loadSession()
  }

  // 播放器设置变化时落盘（音量/播放模式/桌面歌词开关）
  watch([volume, playMode, showDesktopLyrics], saveSettings)

  // 保存当前播放进度
  function saveProgress() {
    savedTime.value = currentTime.value
  }

  // ==================== 播放会话持久化 ====================
  const SESSION_KEY = 'player-session'
  let _sessionSaveTimer = null
  let _sessionLastSave = 0

  function _buildSessionData() {
    return {
      queue: queue.value
        .map(t => {
          if (!t || typeof t !== 'object') return null
          try { return JSON.parse(JSON.stringify(t)) } catch { return null }
        })
        .filter(Boolean),
      currentIndex: currentIndex.value,
      currentTime: currentTime.value
    }
  }

  async function persistSession(data) {
    // Electron 环境：写主进程文件（不受开发端口/刷新影响）；浏览器环境回退 localStorage
    try {
      if (window.electronAPI?.savePlaybackSession) {
        await window.electronAPI.savePlaybackSession(data)
        return
      }
    } catch {}
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(data))
    } catch {}
  }

  function saveSession() {
    persistSession(_buildSessionData())
  }

  function saveSessionSoon() {
    // 节流：播放中每 1 秒落盘一次（防抖会被 timeupdate 高频触发一直重置）
    const now = Date.now()
    if (now - _sessionLastSave >= 1000) {
      _sessionLastSave = now
      saveSession()
      return
    }
    if (_sessionSaveTimer) clearTimeout(_sessionSaveTimer)
    _sessionSaveTimer = setTimeout(() => {
      _sessionSaveTimer = null
      _sessionLastSave = Date.now()
      saveSession()
    }, 1000 - (now - _sessionLastSave))
  }

  async function loadSession() {
    let data = null
    try {
      if (window.electronAPI?.loadPlaybackSession) {
        data = await window.electronAPI.loadPlaybackSession()
      } else {
        const raw = localStorage.getItem(SESSION_KEY)
        if (raw) data = JSON.parse(raw)
      }
    } catch {}
    if (!data || !Array.isArray(data.queue) || data.queue.length === 0) return

    queue.value = data.queue
    const idx = Number.isInteger(data.currentIndex)
      ? data.currentIndex
      : data.currentIndex >= 0 && data.currentIndex < data.queue.length
        ? Math.floor(data.currentIndex)
        : -1
    if (idx < 0 || idx >= queue.value.length) {
      currentIndex.value = -1
      return
    }
    currentIndex.value = idx
    currentTime.value = Math.max(0, Number(data.currentTime) || 0)
    isPlaying.value = false

    // 准备好音频但不自动播放：用户点击播放即可从上次进度继续
    initAudio()
    const track = queue.value[currentIndex.value]
    if (audio.value && track) {
      if (!track.url && track.path) track.url = audioUrl(track.path)
      audio.value.src = track.url
      const resumeAt = currentTime.value
      if (resumeAt > 0) {
        if (audio.value.readyState >= 1) {
          audio.value.currentTime = resumeAt
        } else {
          _pendingSeek = resumeAt
          audio.value.addEventListener('loadedmetadata', () => {
            if (_pendingSeek > 0) {
              audio.value.currentTime = _pendingSeek
              _pendingSeek = 0
          }
          }, { once: true })
        }
      }
    }
  }

  // 队列/当前歌曲/进度变化时节流保存；窗口关闭前尽力兜底
  watch(queue, saveSessionSoon, { deep: true })
  watch(currentIndex, saveSessionSoon)
  watch(currentTime, saveSessionSoon)
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', saveSession)
    window.addEventListener('beforeunload', saveSession)
  }

  function restoreProgress() {
    if (savedTime.value > 0 && audio.value) {
      audio.value.currentTime = savedTime.value
    }
  }

  // 过渡设置/播放模式变化后重新规划并同步分析队列
  const _settingsForTransition = useSettingsStore()
  watch(
    () => [
      _settingsForTransition.transitionMode,
      _settingsForTransition.transitionSeconds
    ],
    () => {
      _plan = null
      _lastPrefetchAt = 0
      _prefetchTransitionData()
    }
  )
  watch(playMode, () => {
    _plan = null
    _lastPrefetchAt = 0
    _prefetchTransitionData()
  })

  return {
    queue, currentIndex, audio, isPlaying, currentTime, duration,
    volume, isMuted, bufferedPercent, seekPreviewPercent, playMode, showDesktopLyrics, savedTime, savedVolume,
    songChangeDirection, audioCtx, analyserNode, transitionDebug,
    currentTrack, progress, hasNext, hasPrev,
    initAudio, play, pause, resume, togglePlay,
    next, prev, seek, setVolume, toggleMute, togglePlayMode, setPlayMode, playListByMode, toggleDesktopLyrics,
    addToQueue, addToQueueNext, removeFromQueue, clearQueue, moveInQueue, moveToNext, playAll,
    saveSettings, loadSettings, saveProgress, restoreProgress,
    getLiveTime
  }
})
