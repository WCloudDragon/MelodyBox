import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import { apiUrl } from '@/config/api'

// 后端 snake_case ↔ 前端 camelCase 映射
const SNAKE_TO_CAMEL = {
  accent_color: 'accentColor', blur_strength: 'blurStrength',
  follow_system_theme: 'followSystemTheme', show_lyrics: 'showLyrics',
  show_lyrics_translation: 'showLyricsTranslation',
  lyrics_font_size: 'lyricsFontSize', lyrics_font_weight: 'lyricsFontWeight',
  lyrics_trans_scale: 'lyricsTransScale', lyrics_active_scale: 'lyricsActiveScale',
  enable_lyrics_blur: 'enableLyricsBlur', enable_domino_scroll: 'enableDominoScroll',
  enable_word_lift: 'enableWordLift', word_anim_fps: 'wordAnimFps',
  show_visualizer: 'showVisualizer', auto_scan: 'autoScan',
  desktop_lyrics_font_size: 'desktopLyricsFontSize',
  desktop_lyrics_active_scale: 'desktopLyricsActiveScale',
  desktop_lyrics_trans_scale: 'desktopLyricsTransScale',
  desktop_lyrics_view_lines: 'desktopLyricsViewLines',
  lyrics_source_order: 'lyricsSourceOrder',
  enable_online_lyrics: 'enableOnlineLyrics',
  enable_dynamic_bg: 'enableDynamicBg',
  enable_audio_rhythm: 'enableAudioRhythm',
  weather_private_key: 'weatherPrivateKey',
  weather_credential_id: 'weatherCredentialId',
  weather_project_id: 'weatherProjectId',
  weather_api_host: 'weatherApiHost',
  transition_mode: 'transitionMode',
  transition_seconds: 'transitionSeconds',
}
const CAMEL_TO_SNAKE = Object.fromEntries(
  Object.entries(SNAKE_TO_CAMEL).map(([k, v]) => [v, k])
)

// 上次使用的自定义主题色（前端本地持久化，独立于当前主题色）
const CUSTOM_ACCENT_KEY = 'melodybox_custom_accent'

export const useSettingsStore = defineStore('settings', () => {
  // 外观设置
  const theme = ref('light')
  const accentColor = ref('#ba5734')
  // 自定义色块记录的「上次手动选过的颜色」；选预设色不会覆盖它
  const customAccentColor = ref(localStorage.getItem(CUSTOM_ACCENT_KEY) || '#ba5734')
  const blurStrength = ref('10px')
  const followSystemTheme = ref(false)

  // 播放界面设置
  const lyricsFontSize = ref(32)
  const lyricsFontWeight = ref(700)
  const lyricsTransScale = ref(60)
  const lyricsActiveScale = ref(115)
  // 歌词双语对里的翻译行是否显示（关掉后只保留原文行）
  const showLyricsTranslation = ref(true)

  // 动画效果开关
  const enableLyricsBlur = ref(true)
  const enableDominoScroll = ref(true)
  const enableWordLift = ref(true)
  const wordAnimFps = ref(60)
  // 卡拉OK模式（'native' 仅原生逐字行 | 'auto' 检测到逐字则整曲拓展 | 'always' 全曲卡拉OK）。
  // 前端本地持久化（与逐字帧率一致），不占用后端 settings 字段
  const lyricKaraokeMode = ref(localStorage.getItem('melodybox_lyric_karaoke_mode') || 'auto')
  const showVisualizer = ref(true)
  // 律动响应帧率（30/60）；逐字动画帧率自适应（用满屏幕刷新率）
  const rhythmFps = ref(Number(localStorage.getItem('melodybox_rhythm_fps')) || 30)
  const fpsAdaptive = ref(localStorage.getItem('melodybox_fps_adaptive') === '1')
  const measuredRefresh = ref(Number(localStorage.getItem('melodybox_refresh_hz')) || 60)

  // 系统设置
  const autoScan = ref(false)
  // 扫描结束后自动为新增/变更曲目补齐向量（需模型已下载）
  const autoGenerateVectors = ref(false)
  const language = ref('zh-CN')

  // 桌面歌词设置
  const desktopLyricsFontSize = ref(24)
  const desktopLyricsActiveScale = ref(120)
  const desktopLyricsTransScale = ref(60)
  const desktopLyricsViewLines = ref(2)

  // 歌词来源优先级（'embedded,ttml' 内嵌优先 | 'ttml,embedded' 在线逐字优先）
  const lyricsSourceOrder = ref('embedded,ttml')
  // 是否允许按需请求在线逐字歌词（不做全库扫描）
  const enableOnlineLyrics = ref(true)

  // 动态流光背景（封面主色驱动的渐变流动效果）
  const enableDynamicBg = ref(true)
  const enableAudioRhythm = ref(true)
  // 动态流光样式（'blobs' 经典 6 光球 | 'liquid' 流体色场）；前端本地持久化
  const savedBgStyle = localStorage.getItem('melodybox_dynamic_bg_style')
  // 兼容旧值：'aurora'（双色晕）已替换为 'liquid'（流体色场），自动迁移
  const dynamicBgStyle = ref(savedBgStyle === 'liquid' || savedBgStyle === 'aurora' ? 'liquid' : 'blobs')
  if (savedBgStyle === 'aurora') {
    try { localStorage.setItem('melodybox_dynamic_bg_style', 'liquid') } catch {}
  }
  // 音频律动效果（'classic' 动感鼓点律动 | 'amll' 轻柔低频律动）；前端本地持久化
  const rhythmStyle = ref(localStorage.getItem('melodybox_rhythm_style') === 'amll' ? 'amll' : 'classic')
  // 设置页统一的三档音频律动：off 关闭 | soft 轻柔（近似 AMLL） | strong 动感（当前律动）
  const audioRhythmMode = computed({
    get: () => (!enableAudioRhythm.value ? 'off' : rhythmStyle.value === 'amll' ? 'soft' : 'strong'),
    set: (mode) => {
      if (mode === 'off') {
        enableAudioRhythm.value = false
        return
      }
      enableAudioRhythm.value = true
      rhythmStyle.value = mode === 'soft' ? 'amll' : 'classic'
    }
  })

  // 天气 API 配置（Ed25519 JWT）
  const weatherPrivateKey = ref('')
  const weatherCredentialId = ref('')
  const weatherProjectId = ref('')
  const weatherApiHost = ref('api.qweather.com')

  // 无缝播放 / 智能节拍过渡
  // off：不交叉；crossfade：按秒数普通交叉；smart：节拍对齐（失败自动降级普通交叉）
  const transitionMode = ref('smart')
  const transitionSeconds = ref(4)

  // 调试模式（前端 only，不持久化到后端）
  const debugMode = ref(false)

  // 画质档位（2.13：自动/低/中/高/自定义）
  const qualityPreset = ref('custom')

  /** 有效逐字动画帧率：自适应模式用实测刷新率（夹在 24–240），否则用设定值 */
  const effectiveWordAnimFps = computed(() => {
    if (fpsAdaptive.value) {
      return Math.min(Math.max(measuredRefresh.value, 24), 240)
    }
    return Math.min(240, Math.max(24, wordAnimFps.value))
  })

  function _persistPerfPrefs() {
    try {
      localStorage.setItem('melodybox_rhythm_fps', String(rhythmFps.value))
      localStorage.setItem('melodybox_fps_adaptive', fpsAdaptive.value ? '1' : '0')
      localStorage.setItem('melodybox_refresh_hz', String(measuredRefresh.value))
    } catch {}
  }

  /**
   * 用 rAF 采样实测屏幕刷新率（60 帧时间戳中位数）。
   * 自适应帧率模式下自动调用；显示器变更时可手动重测。
   */
  function detectRefreshRate() {
    return new Promise((resolve) => {
      // 1) Electron 主进程 screen API：准确刷新率
      if (window.electronAPI?.getRefreshRate) {
        window.electronAPI.getRefreshRate().then((hz) => {
          if (hz && hz >= 24) {
            measuredRefresh.value = Math.min(1000, Math.max(24, hz))
            _persistPerfPrefs()
            resolve(measuredRefresh.value)
            return
          }
          _probeWithRaf(resolve)
        }).catch(() => _probeWithRaf(resolve))
        return
      }
      // 2) 浏览器兜底：rAF 采样
      _probeWithRaf(resolve)
    })
  }

  /** 浏览器兜底：rAF 采样实测刷新率（等窗口可见，最多 3 次取最大，规避启动期限流） */
  function _probeWithRaf(resolve) {
    let attempts = 0
    let best = 0
    const run = () => {
      if (document.hidden) {
        window.addEventListener('visibilitychange', function once() {
          window.removeEventListener('visibilitychange', once)
          run()
        }, { once: true })
        return
      }
      const deltas = []
      let last = null
      let raf = 0
      const tick = (now) => {
        if (last !== null) deltas.push(now - last)
        last = now
        if (deltas.length < 120) {
          raf = requestAnimationFrame(tick)
        } else {
          cancelAnimationFrame(raf)
          deltas.sort((a, b) => a - b)
          const median = deltas[Math.floor(deltas.length / 2)]
          const hz = Math.min(1000, Math.max(1, Math.round(1000 / Math.max(median, 1))))
          best = Math.max(best, hz)
          attempts += 1
          if (attempts < 3 && hz <= 60) {
            setTimeout(run, 400)
          } else {
            measuredRefresh.value = best
            _persistPerfPrefs()
            resolve(best)
          }
        }
      }
      raf = requestAnimationFrame(tick)
    }
    run()
  }

  function ensureRefreshDetected() {
    if (fpsAdaptive.value && (!measuredRefresh.value || measuredRefresh.value <= 0)) {
      detectRefreshRate()
    }
  }

  let _loaded = false
  let _saveTimer = null

  async function loadSettings() {
    try {
      const res = await fetch(apiUrl('/api/settings'))
      if (!res.ok) return
      const data = await res.json()
      theme.value = data.theme ?? 'light'
      accentColor.value = data.accentColor ?? '#ba5734'
      // 首次升级无本地记录时，用当前主题色作为自定义色块的初始值
      if (!localStorage.getItem(CUSTOM_ACCENT_KEY)) customAccentColor.value = accentColor.value
      blurStrength.value = data.blurStrength ?? '10px'
      followSystemTheme.value = !!data.followSystemTheme
      lyricsFontSize.value = data.lyricsFontSize ?? 32
      lyricsFontWeight.value = data.lyricsFontWeight ?? 700
      lyricsTransScale.value = data.lyricsTransScale ?? 60
      lyricsActiveScale.value = data.lyricsActiveScale ?? 115
      showLyricsTranslation.value = data.showLyricsTranslation !== false
      enableLyricsBlur.value = !!data.enableLyricsBlur
      enableDominoScroll.value = !!data.enableDominoScroll
      enableWordLift.value = !!data.enableWordLift
      wordAnimFps.value = data.wordAnimFps ?? 60
      showVisualizer.value = data.showVisualizer ?? true
      autoScan.value = !!data.autoScan
      autoGenerateVectors.value = !!data.autoGenerateVectors
      language.value = data.language ?? 'zh-CN'
      desktopLyricsFontSize.value = data.desktopLyricsFontSize ?? 24
      desktopLyricsActiveScale.value = data.desktopLyricsActiveScale ?? 120
      desktopLyricsTransScale.value = data.desktopLyricsTransScale ?? 60
      desktopLyricsViewLines.value = data.desktopLyricsViewLines ?? 2
      lyricsSourceOrder.value = data.lyricsSourceOrder ?? 'embedded,ttml'
      enableOnlineLyrics.value = data.enableOnlineLyrics !== false
      enableDynamicBg.value = data.enableDynamicBg ?? true
      enableAudioRhythm.value = data.enableAudioRhythm ?? true
      weatherPrivateKey.value = data.weatherPrivateKey ?? ''
      weatherCredentialId.value = data.weatherCredentialId ?? ''
      weatherProjectId.value = data.weatherProjectId ?? ''
      weatherApiHost.value = data.weatherApiHost ?? 'api.qweather.com'
      transitionMode.value = data.transitionMode ?? 'smart'
      transitionSeconds.value = Math.min(12, Math.max(1, Number(data.transitionSeconds) || 4))
      _loaded = true
    } catch {}
  }

  function saveSettings() {
    if (!_loaded) return
    // 防抖 500ms
    clearTimeout(_saveTimer)
    _saveTimer = setTimeout(async () => {
      try {
        const body = {}
        body.theme = theme.value
        body.accentColor = accentColor.value
        body.blurStrength = blurStrength.value
        body.followSystemTheme = followSystemTheme.value ? 1 : 0
        body.lyricsFontSize = lyricsFontSize.value
        body.lyricsFontWeight = lyricsFontWeight.value
        body.lyricsTransScale = lyricsTransScale.value
        body.lyricsActiveScale = lyricsActiveScale.value
        body.showLyricsTranslation = showLyricsTranslation.value ? 1 : 0
        body.enableLyricsBlur = enableLyricsBlur.value ? 1 : 0
        body.enableDominoScroll = enableDominoScroll.value ? 1 : 0
        body.enableWordLift = enableWordLift.value ? 1 : 0
        body.wordAnimFps = wordAnimFps.value
        body.showVisualizer = showVisualizer.value ? 1 : 0
        body.autoScan = autoScan.value ? 1 : 0
        body.autoGenerateVectors = autoGenerateVectors.value ? 1 : 0
        body.language = language.value
        body.desktopLyricsFontSize = desktopLyricsFontSize.value
        body.desktopLyricsActiveScale = desktopLyricsActiveScale.value
        body.desktopLyricsTransScale = desktopLyricsTransScale.value
        body.desktopLyricsViewLines = desktopLyricsViewLines.value
        body.lyricsSourceOrder = lyricsSourceOrder.value
        body.enableOnlineLyrics = enableOnlineLyrics.value ? 1 : 0
        body.enableDynamicBg = enableDynamicBg.value ? 1 : 0
        body.enableAudioRhythm = enableAudioRhythm.value ? 1 : 0
        body.weatherPrivateKey = weatherPrivateKey.value || ''
        body.weatherCredentialId = weatherCredentialId.value || ''
        body.weatherProjectId = weatherProjectId.value || ''
        body.weatherApiHost = weatherApiHost.value || 'api.qweather.com'
        body.transitionMode = transitionMode.value
        body.transitionSeconds = transitionSeconds.value
        await fetch(apiUrl('/api/settings'), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        })
      } catch {}
    }, 500)
  }

  function saveSettingsImmediate() {
    clearTimeout(_saveTimer)
    _saveTimer = null
    saveSettings()
  }

  function resetLyricsDefaults() {
    lyricsFontSize.value = 32
    lyricsFontWeight.value = 700
    lyricsTransScale.value = 60
    lyricsActiveScale.value = 115
    saveSettingsImmediate()
  }

  // 手动改任意效果开关 → 档位自动切为"自定义"
  let _applyingPreset = false
  watch(
    [enableLyricsBlur, enableDominoScroll, enableWordLift, wordAnimFps,
     enableDynamicBg, enableAudioRhythm, showVisualizer,
     rhythmFps, fpsAdaptive],
    () => {
      if (_applyingPreset) return
      if (qualityPreset.value !== 'custom') qualityPreset.value = 'custom'
    }
  )

  // 律动/自适应偏好持久化到 localStorage（前端 only）
  watch([rhythmFps, fpsAdaptive, measuredRefresh], _persistPerfPrefs)
  // 卡拉OK模式本地持久化（前端 only）
  watch(lyricKaraokeMode, (v) => {
    try { localStorage.setItem('melodybox_lyric_karaoke_mode', v) } catch {}
  })
  // 动态流光样式本地持久化（前端 only）
  watch(dynamicBgStyle, (v) => {
    try { localStorage.setItem('melodybox_dynamic_bg_style', v) } catch {}
  })
  // 音频律动效果本地持久化（前端 only）
  watch(rhythmStyle, (v) => {
    try { localStorage.setItem('melodybox_rhythm_style', v) } catch {}
  })
  // 自定义主题色本地持久化（前端 only）
  watch(customAccentColor, (v) => {
    try { localStorage.setItem(CUSTOM_ACCENT_KEY, v) } catch {}
  })

  /** 应用画质预设档位（low / medium / high） */
  function applyQualityPreset(preset) {
    const map = {
      high: { enableLyricsBlur: true, enableDominoScroll: true, enableWordLift: true, wordAnimFps: 60, fpsAdaptive: true, rhythmFps: 60, enableDynamicBg: true, enableAudioRhythm: true, showVisualizer: true },
      medium: { enableLyricsBlur: true, enableDominoScroll: true, enableWordLift: true, wordAnimFps: 60, fpsAdaptive: false, rhythmFps: 30, enableDynamicBg: true, enableAudioRhythm: false, showVisualizer: true },
      low: { enableLyricsBlur: false, enableDominoScroll: false, enableWordLift: false, wordAnimFps: 30, fpsAdaptive: false, rhythmFps: 30, enableDynamicBg: false, enableAudioRhythm: false, showVisualizer: false },
    }
    const cfg = map[preset]
    if (!cfg) return
    _applyingPreset = true
    enableLyricsBlur.value = cfg.enableLyricsBlur
    enableDominoScroll.value = cfg.enableDominoScroll
    enableWordLift.value = cfg.enableWordLift
    wordAnimFps.value = cfg.wordAnimFps
    fpsAdaptive.value = cfg.fpsAdaptive
    rhythmFps.value = cfg.rhythmFps
    enableDynamicBg.value = cfg.enableDynamicBg
    enableAudioRhythm.value = cfg.enableAudioRhythm
    showVisualizer.value = cfg.showVisualizer
    qualityPreset.value = preset
    _applyingPreset = false
    ensureRefreshDetected()
    saveSettingsImmediate()
  }

  // 先尝试 localStorage 迁移到后端
  loadSettings()
  ensureRefreshDetected()

  return {
    theme, accentColor, customAccentColor, blurStrength, followSystemTheme,
    lyricsFontSize, lyricsFontWeight,
    lyricsTransScale, lyricsActiveScale,
    showLyricsTranslation,
    enableLyricsBlur, enableDominoScroll, enableWordLift, wordAnimFps,
    showVisualizer,
    lyricKaraokeMode,
    rhythmFps, fpsAdaptive, measuredRefresh, effectiveWordAnimFps,
    autoScan, autoGenerateVectors, language,
    desktopLyricsFontSize, desktopLyricsActiveScale, desktopLyricsTransScale, desktopLyricsViewLines,
    lyricsSourceOrder, enableOnlineLyrics,
    enableDynamicBg,
    enableAudioRhythm,
    dynamicBgStyle,
    rhythmStyle,
    audioRhythmMode,
    qualityPreset,
    weatherPrivateKey,
    weatherCredentialId,
    weatherProjectId,
    weatherApiHost,
    transitionMode, transitionSeconds,
    debugMode,
    loadSettings, saveSettings, saveSettingsImmediate, resetLyricsDefaults,
    applyQualityPreset,
    detectRefreshRate, ensureRefreshDetected,
  }
})
