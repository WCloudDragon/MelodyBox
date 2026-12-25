<template>
  <!-- 窗口控制器风格关闭按钮 — Teleport 到 body 确保独立层级 -->
  <Teleport to="body">
    <Transition name="np-close-btn-fade">
      <button v-if="visible && !immersive" class="np-close-btn" v-ripple @click.stop="$emit('close')" title="关闭全屏歌词">
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">
          <polyline points="1.5,4.5 6,8.5 10.5,4.5"/>
        </svg>
      </button>
    </Transition>
  </Teleport>

  <transition name="panel-slide" @after-leave="$emit('afterLeave')">
    <div v-if="visible" class="np-overlay" :style="{ '--np-inset-left': insetLeft }" @click.self="$emit('close')">
      <!-- 背景：经典样式 = 模糊封面 + 流光；双色晕样式 = 取色色彩场直接铺满背景（无模糊封面） -->
      <div class="np-bg" :class="{ 'np-bg--aurora': isAuroraBg }" :style="isAuroraBg ? auroraVars : null">
        <Transition name="bg-fade">
          <img v-if="bgBlurCover && !isAuroraBg" :key="currentTrack?.path" :src="bgBlurCover" class="np-bg__img" :style="{ filter: `blur(60px) brightness(${bgBrightness})` }" decoding="async" />
        </Transition>
        <!-- 动态流光：经典 6 光球 / 双色晕（整屏色彩场，仅 transform 动画） -->
        <div
          v-if="settings.enableDynamicBg && currentTrack?.cover"
          class="np-bg__flow"
          :class="{ 'np-bg__flow--aurora': settings.dynamicBgStyle === 'aurora' }"
        >
          <template v-if="settings.dynamicBgStyle === 'blobs'">
            <template v-if="flowBlobs">
              <img v-for="(src, i) in flowBlobs" :key="i" :src="src" class="np-bg__blob" :class="'np-bg__blob--' + (i + 1)" decoding="async" />
            </template>
          </template>
          <template v-else>
            <div class="np-bg__halo np-bg__halo--hl"></div>
            <div class="np-bg__halo np-bg__halo--mid"></div>
            <div class="np-bg__halo np-bg__halo--shadow"></div>
          </template>
        </div>
      </div>

      <!-- 无歌曲时的提示 -->
      <div v-if="!currentTrack" class="np-empty">
        <p class="np-empty__icon">🎵</p>
        <p class="np-empty__text">暂无播放中的歌曲</p>
      </div>

      <!-- Apple Music 风格布局 -->
      <template v-else>
        <div class="np-layout" :class="{ 'is-resizing': isResizing }" :style="lyricsVars">
          <!-- 左半屏：封面 — 切歌时方向感知动画（出入同时执行）；极速连切时隐藏离场层立即切换 -->
          <div class="np-layout__cover" :class="{ 'is-rapid-cover': coverRapid }">
            <Transition :name="coverAnimName">
              <div class="cover-artwork" :key="currentTrack?.path" ref="coverArtRef" :style="coverArtStyle">
                <template v-if="currentTrack?.cover">
                  <!-- 缩略图先出（本地 thumb://，毫秒级），避免快切时空白 -->
                  <img :key="'thumb-' + currentTrack.path" :src="artworkThumbSrc" class="cover-artwork__img cover-artwork__img--thumb" decoding="async" @load="onCoverLoad" />
                  <!-- 非连切稳定后叠入原图，保持大图清晰度 -->
                  <img v-if="fullCoverSrc" :key="'full-' + currentTrack.path" :src="fullCoverSrc" class="cover-artwork__img cover-artwork__img--full" :class="{ 'is-loaded': fullCoverLoaded }" decoding="async" @load="onFullCoverLoad" />
                </template>
                <div v-else class="cover-artwork__empty">
                  <el-icon size="64"><Headset /></el-icon>
                </div>
              </div>
            </Transition>
          </div>

          <!-- 右半屏：歌词 -->
          <div class="np-layout__lyrics" ref="mainRef" @wheel.prevent="onLyricsWheel">
            <div v-if="!hasLyrics && !lyricsLoading" class="lyrics-empty-state">
              <p class="lyrics-empty-state__icon">🎵</p>
              <p class="lyrics-empty-state__text">未找到歌词</p>
            </div>

            <Transition v-else :name="lyricsAnimName" mode="out-in" @before-leave="handleLyricsBeforeLeave" @enter="handleLyricsEnter" @after-enter="handleLyricsAfterEnter">
              <div class="lyrics-scroll" :class="{ 'is-scrubbing': isScrubbing }" :key="lyricsSourceKey" ref="scrollRef">
              <!-- 空区长间隔提示（仅三点）：首行前显示在列表顶部 -->
              <div v-if="hintVisible && hintAnchorIndex < 0" :key="'hint-top'"
                   class="upcoming-hint-line"
                   :class="{ 'upcoming-hint-line--enter': dotsEntering, 'upcoming-hint-line--leaving': hintLeaving, 'upcoming-hint-line--right': hintAlignRight }">
                <p class="upcoming-hint-dots">
                  <span v-for="i in 3" :key="i" class="upcoming-hint-dot"
                        :class="{ 'upcoming-hint-dot--fade': dotFading(dotAnimIndex(i)) }">
                    <span class="upcoming-hint-dot__scale" :style="{ '--dot-scale': dotScale(dotAnimIndex(i)) / DOT_MAX_SCALE }"></span>
                  </span>
                </p>
              </div>
              <template v-for="(line, index) in parsedLyrics" :key="index">
                <div
                  class="lyric-line"
                  :class="{
                    active: activeIndexes.includes(index) && jumpPending < 0 && !isScrubbing,
                    'scrub-focus': isScrubbing && scrubFocusIndex === index,
                    'restore-glow': restoreGlow && activeIndexes.includes(index),
                    sung: activeFirst >= 0 && index < activeFirst,
                    upcoming: activeLast >= 0 && index > activeLast,
                    'has-translation': line.translation,
                    'is-word-level': line.wordLevel,
                    'lyric-line--right': line.agentIndex === 1
                  }"
                  :ref="el => setLineRef(el, index)"
                  :style="lineStyle(index)"
                  v-ripple
                  @click="seekToLine(line.time)"
                >
                  <div class="lyric-line__inner">
                    <p v-if="line.wordLevel && line.segments && (scrubFocusIndex === index || activeIndexes.some(a => Math.abs(index - a) <= 1) || index === fadingLineIndex || (showUpcomingHint && (index === hintLineIndex || index === hintLineIndex + 1)) || (!activeIndexes.length && index === hintLineIndex + 1))" class="lyric-line__original word-level">
                      <template v-for="word in line.words" :key="word.idx">
                        <span class="word-group">
                          <span
                            v-for="seg in word.chars"
                            :key="seg.idx"
                            class="word-seg"
                            :data-word="seg.text"
                          >{{ seg.text }}</span>
                        </span>{{ word.spaceAfter }}
                      </template>
                    </p>
                    <p v-else class="lyric-line__original">{{ line.original }}</p>
                    <p v-if="line.translation && settings.showLyricsTranslation" class="lyric-line__translation">{{ line.translation }}</p>
                    <!-- 背景人声：只在自身时间段内出现；有逐字时间轴时按字亮起 -->
                    <Transition v-for="(bg, bi) in (line.background || [])" :key="bi" name="lyric-bg">
                      <p v-if="isBackgroundVisible(index, bi)" class="lyric-line__bg"
                         :ref="el => setBackgroundRef(el, index, bi)">
                        <template v-if="bg.charSegments">
                          <span v-for="seg in bg.charSegments" :key="seg.idx"
                                class="bg-seg" :data-word="seg.text">{{ seg.text }}</span>
                        </template>
                        <span v-else>{{ bg.text }}</span>
                      </p>
                    </Transition>
                  </div>
                </div>
                <!-- 句中空区：三点插在刚结束的上一行之后（上一行保留显示） -->
                <div v-if="hintVisible && index === hintAnchorIndex" :key="'hint-' + index"
                     class="upcoming-hint-line"
                     :class="{ 'upcoming-hint-line--enter': dotsEntering, 'upcoming-hint-line--leaving': hintLeaving, 'upcoming-hint-line--right': hintAlignRight }">
                  <p class="upcoming-hint-dots">
                    <span v-for="i in 3" :key="i" class="upcoming-hint-dot"
                          :class="{ 'upcoming-hint-dot--fade': dotFading(dotAnimIndex(i)) }">
                      <span class="upcoming-hint-dot__scale" :style="{ '--dot-scale': dotScale(dotAnimIndex(i)) / DOT_MAX_SCALE }"></span>
                    </span>
                  </p>
                </div>
              </template>
              <div class="lyrics-padding"></div>
            </div>
            </Transition>
          </div>
        </div>
      </template>
    </div>
  </transition>
</template>

<script setup>
import { ref, computed, watch, nextTick, inject, onMounted, onBeforeUnmount } from 'vue'
import { storeToRefs } from 'pinia'
import { usePlayerStore } from '@/stores/player'
import { useSettingsStore } from '@/stores/settings'
import { coverThumbUrl } from '@/config/api'
import { computeActiveSet, LYRIC_GAP_FILL_LIMIT, applyLyricKaraokeMode, getCurrentLyricIndex } from '@/utils/format'
import { useLyricsSource, prefetchLyrics } from '@/composables/useLyricsSource'
import { extractCoverColors } from '@/utils/coverColorExtractor'
import {
  lineCenteredScroll,
  activeGroupScroll,
  dotsCenteredScroll,
  dotsCascadeShifts,
  clampManualScroll,
  anchorScrollForLine
} from '@/utils/lyricLayout'
import { useLyricScroll, STAGGER_DURATION } from '@/composables/useLyricScroll'
import { useAudioRhythm } from '@/composables/useAudioRhythm'
import { computeLineStyle } from '@/utils/lyricLineStyle'
import { useKaraokeLyrics } from '@/composables/useKaraokeLyrics'
import { useLyricHintTiming } from '@/composables/useLyricHintTiming'
import { useLyricHintScroll } from '@/composables/useLyricHintScroll'
import { useLyricViewport } from '@/composables/useLyricViewport'

const props = defineProps({
  visible: { type: Boolean, default: false },
  immersive: { type: Boolean, default: false },
  // 横向展开的起始左侧内缩（= 底栏左缘，即侧边栏宽度）；展开到整窗时收到 0
  insetLeft: { type: String, default: '0px' }
})
const emit = defineEmits(['close', 'afterLeave', 'flyComplete'])

const player = usePlayerStore()
const settings = useSettingsStore()
const { currentTrack, currentTime, songChangeDirection, queue, currentIndex, analyserNode, duration, seekPreviewPercent } = storeToRefs(player)
const { lyricsFontSize, lyricsFontWeight } = storeToRefs(settings)
const { lyricsTransScale, lyricsActiveScale } = storeToRefs(settings)
const { enableLyricsBlur, enableDominoScroll, enableWordLift, wordAnimFps } = storeToRefs(settings)
const coverOriginRect = inject('coverOriginRect', ref(null))

// 歌词来源：后端统一解析（内嵌/在线逐字按设置选择），前端只消费解析后的行结构
const { lines: lyricsParsed, raw: lyricsRaw, source: lyricSource, loading: lyricsLoading } = useLyricsSource(currentTrack)
// 仅按歌曲路径作为歌词块 key：切歌时触发先出后进动画；
// 同曲内来源切换（内嵌 ↔ 在线 TTML）原地更新行数据，不重播切歌动画
const lyricsSourceKey = computed(() => currentTrack.value?.path || '')

const mainRef = ref(null)
const scrollRef = ref(null)
const lineRefs = ref({})
// 当前时刻全部正在播放的歌词行（公平模型，不区分主/副行）
const activeIndexes = ref([])
// 背景人声显隐集合（key = 行号 * 100 + 块号），只在集合变化时更新，避免每帧重渲染
const visibleBackgrounds = ref(new Set())

function isBackgroundVisible(lineIndex, bgIndex) {
  return visibleBackgrounds.value.has(lineIndex * 100 + bgIndex)
}

// 背景人声 DOM 引用（key 与 visibleBackgrounds 一致）
const backgroundEls = {}

function setBackgroundRef(el, lineIndex, bgIndex) {
  const key = lineIndex * 100 + bgIndex
  if (el) backgroundEls[key] = el
  else delete backgroundEls[key]
}

function clearBgSegState(node) {
  node.classList.remove('word-seg--singing', 'word-seg--sung')
  node.style.removeProperty('--word-pct')
  node.style.transform = ''
}

// 背景人声逐字：只在正在演唱的块上更新字符进度（复用主歌词的卡拉OK视觉）
function updateBackgroundKaraoke(time) {
  if (!visibleBackgrounds.value.size) return
  for (const key of visibleBackgrounds.value) {
    const lineIndex = Math.floor(key / 100)
    const bgIndex = key % 100
    const bg = parsedLyrics.value[lineIndex]?.background?.[bgIndex]
    const el = backgroundEls[key]
    const chars = bg?.charSegments
    if (!chars || !el) continue

    let nodes = el._bgNodes
    if (!nodes || nodes.length !== chars.length) {
      nodes = el._bgNodes = el.querySelectorAll('.bg-seg')
    }
    const blockEnd = bg.end != null ? bg.end : bg.time + 8
    for (let i = 0; i < chars.length; i++) {
      const node = nodes[i]
      if (!node) continue
      const seg = chars[i]
      const nextTime = i + 1 < chars.length ? chars[i + 1].time : blockEnd
      const span = Math.max(nextTime - seg.time, 0.08)
      // 与主歌词一致：开启“逐字上浮”时同步 3px 抬升
      const liftOn = enableWordLift.value
      if (time < seg.time) {
        clearBgSegState(node)
      } else if (time >= nextTime) {
        node.classList.remove('word-seg--singing')
        node.classList.add('word-seg--sung')
        node.style.removeProperty('--word-pct')
        node.style.transform = liftOn ? 'translate3d(0, -3px, 0)' : ''
      } else {
        const pct = Math.max(0, Math.min(100, ((time - seg.time) / span) * 100))
        node.classList.add('word-seg--singing')
        node.classList.remove('word-seg--sung')
        node.style.setProperty('--word-pct', Math.round(pct))
        const lift = liftOn ? -3 * pct / 100 : 0
        node.style.transform = lift ? `translate3d(0, ${lift.toFixed(2)}px, 0)` : ''
      }
    }
  }
}

function syncVisibleBackgrounds(time) {
  const list = parsedLyrics.value
  const next = new Set()
  for (let i = 0; i < list.length; i++) {
    const bgs = list[i].background
    if (!bgs) continue
    for (let j = 0; j < bgs.length; j++) {
      const bg = bgs[j]
      // 无结束时间时（极少见）延续到下一行开始，最多 8 秒
      const end = bg.end != null ? bg.end : (list[i + 1]?.time ?? bg.time + 8)
      if (time >= bg.time && time < end) next.add(i * 100 + j)
    }
  }
  const prev = visibleBackgrounds.value
  let changed = next.size !== prev.size
  if (!changed) {
    for (const key of next) {
      if (!prev.has(key)) { changed = true; break }
    }
  }
  if (changed) visibleBackgrounds.value = next
}
const activeFirst = computed(() => activeIndexes.value.length ? activeIndexes.value[0] : -1)
const activeLast = computed(() => activeIndexes.value.length ? activeIndexes.value[activeIndexes.value.length - 1] : -1)
function _lastWordIndex(indexes) {
  for (let i = indexes.length - 1; i >= 0; i--) {
    const line = parsedLyrics.value[indexes[i]]
    if (line?.wordLevel) return indexes[i]
  }
  return -1
}
// 远距离跳转缓冲：存旧行索引，-1 表示无跳转。延迟一帧让 v-if 词级 span 先以非活跃态渲染，
// 然后 lineStyle(opacity) 和 .active(font-size) 在同一帧同步开始过渡，避免视觉脱节
const jumpPending = ref(-1)
let fadingTimer = null
const fadingLineIndex = ref(-1)   // 远距离跳转后，旧行逐字 DOM 延后销毁，给过渡动画时间
const coverArtRef = ref(null)
// 封面原始宽高比（w/h），用于全屏页按图片固有比例显示与飞入动画的连续形变。
// 不做任何黑边检测/开窗/裁剪——封面按原始比例完整显示（暗色设计也是内容的一部分）
const coverAspect = ref(null)
const coverArtStyle = computed(() => {
  return coverAspect.value ? { '--cover-ratio': coverAspect.value } : {}
})
function onCoverLoad(e) {
  const img = e.target
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    coverAspect.value = img.naturalWidth / img.naturalHeight
  }
}
// 切歌时重置比例（旧比例残留会让新封面以错误框比显示，直到 load 触发）
watch(() => currentTrack.value?.cover, () => { coverAspect.value = null })

// ==================== 动态流光背景（封面主色驱动渐变流动） ====================
const flowColors = ref(null)
const flowBlobs = ref(null)   // 6 张预渲染径向渐变 PNG Data URL

// hex → RGB 分量
function hexToRgb(hex) {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return { r, g, b }
}

// Canvas 生成径向渐变 PNG（400×400），中心半透明 → 边缘零透（朦胧效果）
function generateBlobPNG(hex, size = 400) {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  const { r, g, b } = hexToRgb(hex)
  const cx = size / 2
  const gradient = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx)
  // 整体透明度适中，略微明显
  gradient.addColorStop(0,    `rgba(${r},${g},${b},0.8)`)   // 中心：明显
  gradient.addColorStop(0.3,  `rgba(${r},${g},${b},0.6)`)   // 30%：较明显
  gradient.addColorStop(0.55, `rgba(${r},${g},${b},0.3)`)   // 55%：中等
  gradient.addColorStop(0.75, `rgba(${r},${g},${b},0.12)`)  // 75%：较淡
  gradient.addColorStop(0.9,  `rgba(${r},${g},${b},0.04)`)  // 90%：很淡
  gradient.addColorStop(1,    `rgba(${r},${g},${b},0)`)     // 边缘：完全透明
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, size, size)
  return canvas.toDataURL('image/png')
}

// 3 色 → 6 张 PNG（每色 2 张）
function generateFlowBlobs(colors) {
  if (!colors) { flowBlobs.value = null; return }
  const { highlight, mid, shadow } = colors
  flowBlobs.value = [
    generateBlobPNG(highlight),
    generateBlobPNG(mid),
    generateBlobPNG(shadow),
    generateBlobPNG(highlight),
    generateBlobPNG(mid),
    generateBlobPNG(shadow),
  ]
}

// 双色晕样式：直接把取色结果绑定为 CSS 变量（无 PNG 编码）
const auroraVars = computed(() => ({
  '--flow-hl': flowColors.value?.highlight || 'var(--accent-color)',
  '--flow-mid': flowColors.value?.mid || 'var(--accent-color)',
  '--flow-shadow': flowColors.value?.shadow || '#141414'
}))

// 双色晕启用时不再渲染模糊封面，直接以取色色彩场作为背景
const isAuroraBg = computed(() =>
  settings.enableDynamicBg && settings.dynamicBgStyle === 'aurora' && !!currentTrack.value?.cover
)

// HTTP cover URL → thumb:// URL，绕过 Flask 直读本地缩略图，零 HTTP 开销
function toThumbUrl(coverUrl, size = 332) {
  return coverThumbUrl(coverUrl, size) || null
}

// 模糊背景使用200px缩略图（小图模糊后放大，性能优化）
const bgBlurCover = computed(() => toThumbUrl(currentTrack.value?.cover, 200))

// 主封面：缩略图立即显示，非连切稳定后再叠入原图保证清晰度
const artworkThumbSrc = computed(() => toThumbUrl(currentTrack.value?.cover, 332))
const fullCoverLoaded = ref(false)
function onFullCoverLoad() { fullCoverLoaded.value = true }
// 快速/极速连切状态（声明提前供 fullCoverSrc / 模板使用）
const coverRapid = ref(false)
const fullCoverSrc = computed(() => {
  const cover = currentTrack.value?.cover
  if (!cover || coverRapid.value) return ''
  // 非本地缩略图（远程封面）与缩略图地址相同，不重复叠一层原图
  return cover === artworkThumbSrc.value ? '' : cover
})

// 封面亮度检测（用于动态调整背景亮度）
const coverBrightness = ref(128) // 默认中等亮度

async function detectCoverBrightness(coverUrl) {
  if (!coverUrl) return 128
  try {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = coverUrl
    await new Promise((resolve, reject) => {
      img.onload = resolve
      img.onerror = reject
    })
    const canvas = document.createElement('canvas')
    const size = 50 // 小尺寸采样，性能优先
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0, size, size)
    const data = ctx.getImageData(0, 0, size, size).data
    let totalBrightness = 0
    for (let i = 0; i < data.length; i += 4) {
      // 人眼感知亮度公式
      totalBrightness += data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114
    }
    return totalBrightness / (size * size)
  } catch {
    return 128 // 出错时返回中等亮度
  }
}

// 动态背景亮度（根据封面亮度自适应）
const bgBrightness = computed(() => {
  const b = coverBrightness.value
  if (b > 180) return 0.3   // 太白，大幅降低
  if (b > 150) return 0.4   // 偏白，降低
  if (b < 40) return 0.8    // 太黑，大幅提高
  if (b < 70) return 0.7    // 偏黑，提高
  return 0.5                 // 正常范围
})

// 封面变化时检测亮度
watch(() => currentTrack.value?.cover, async (cover) => {
  const thumbUrl = toThumbUrl(cover, 200)
  coverBrightness.value = await detectCoverBrightness(thumbUrl)
})

// 封面变化时异步提取主色
watch(() => currentTrack.value?.cover, async (cover) => {
  if (!cover || !settings.enableDynamicBg) {
    flowColors.value = null
    flowBlobs.value = null
    return
  }
  const colors = await extractCoverColors(toThumbUrl(cover))
  if (currentTrack.value?.cover !== cover) return // 避免竞态：封面已切换
  flowColors.value = colors
  // 仅经典样式需要预渲染 PNG；双色晕直接用 flowColors
  if (settings.dynamicBgStyle === 'blobs') generateFlowBlobs(colors)
})

// 开关变化时，若关则清除；若开且当前有封面则立即提取
watch(() => settings.enableDynamicBg, async (on) => {
  if (!on) { flowColors.value = null; flowBlobs.value = null; return }
  const cover = currentTrack.value?.cover
  if (cover) {
    const colors = await extractCoverColors(toThumbUrl(cover))
    if (currentTrack.value?.cover !== cover) return
    flowColors.value = colors
    if (settings.dynamicBgStyle === 'blobs') generateFlowBlobs(colors)
  }
})

// 样式切换：切回经典样式时按已有取色补生成 PNG；切到双色晕时释放 PNG
watch(() => settings.dynamicBgStyle, (style) => {
  if (style === 'blobs') {
    if (settings.enableDynamicBg && flowColors.value) generateFlowBlobs(flowColors.value)
  } else {
    flowBlobs.value = null
  }
})

// ==================== 音频律动 — 频谱分析驱动光球缩放/透明度 ====================
// 循环、调参与节流全部收敛在 useAudioRhythm；这里只保留 stop 入口供卸载时清理
const { stop: stopRhythmLoop } = useAudioRhythm({
  analyserNode,
  settings,
  visible: () => props.visible
})


// 切歌动画方向：null = 无动画, 'next' = 下一曲, 'prev' = 上一曲
const coverAnimDir = ref(null)

// 封面过渡动画名称，与歌曲信息现有位移动画时长/曲线一致 (0.6s cubic-bezier)
const coverAnimName = computed(() => {
  if (!coverAnimDir.value) return 'cover-none'
  return `cover-${coverAnimDir.value}`
})

// 歌词切歌过渡动画名称，复用 songChangeDirection 方向
const lyricsAnimName = computed(() => {
  if (!coverAnimDir.value) return 'lyrics-none'
  return `lyrics-${coverAnimDir.value}`
})

// 快速/极速连切判定：切歌间隔小于阈值时封面/歌词不做 0.6s 过渡动画，直接瞬切。
// 否则每次切歌新封面都从 opacity:0 重新淡入、旧封面离场层叠加多层，
// 连切期间封面几乎看不见，观感上就是“封面一直加载不过来”。
const RAPID_SWITCH_GAP_MS = 380
const RAPID_SETTLE_MS = 650
let _lastTrackSwitchAt = 0
let _rapidSettleTimer = null
let _coverAnimTimer = null
let _lastSwitchWasRapid = false

function markTrackSwitchRapid() {
  const now = performance.now()
  const rapid = _lastTrackSwitchAt > 0 && now - _lastTrackSwitchAt < RAPID_SWITCH_GAP_MS
  _lastTrackSwitchAt = now
  _lastSwitchWasRapid = rapid
  fullCoverLoaded.value = false
  if (!rapid) return rapid
  coverRapid.value = true
  if (_rapidSettleTimer) clearTimeout(_rapidSettleTimer)
  _rapidSettleTimer = setTimeout(() => {
    _rapidSettleTimer = null
    coverRapid.value = false
  }, RAPID_SETTLE_MS)
  // 取消尚未结束的切歌动画状态，确保新元素按 cover-none/lyrics-none 立即显示
  if (_coverAnimTimer) { clearTimeout(_coverAnimTimer); _coverAnimTimer = null }
  coverAnimDir.value = null
  if (player.songChangeDirection) player.songChangeDirection = null
  return rapid
}

// 滚动引擎会把 transform 过渡写成 inline style（通常是 none），
// 它会覆盖离场类里的 opacity/filter 过渡，导致旧歌词瞬间消失。
// 离场前把淡出过渡补进 inline 列表：保留原有 transform 过渡（避免跳位），
// 同时让旧歌词先完整淡出，再由延迟后的新歌词淡入。
function handleLyricsBeforeLeave(el) {
  // 只有切歌（next/prev）才做淡出；来源切换等 lyrics-none 场景保持瞬时
  if (!el || !coverAnimDir.value) return
  // 与封面切歌动画同总时长：--dur-slower(0.6s) 二等分 = 淡出/淡入各 0.3s
  const fade = 'opacity var(--lyric-switch-half) var(--ease-standard), filter var(--lyric-switch-half) var(--ease-standard)'
  const cur = el.style.transition
  if (!cur || cur === 'none') {
    el.style.transition = fade
  } else if (!/opacity/.test(cur)) {
    el.style.transition = `${cur}, ${fade}`
  }
}
const windowWidth = ref(window.innerWidth)

// 按当前播放时刻重新定位歌词（打开面板 / 窗口 resize 共用）
// 顺序切歌动画（mode="out-in"）：旧歌词离场完毕、新歌词块刚插入 DOM 时就按当前时刻定位，
// 保证淡入首帧开始前第一行已居中（不能等到 after-enter，否则整段淡入期间第一行都偏下）
function handleLyricsEnter() {
  if (!props.visible) return
  repositionToCurrent()
}

// 新歌词淡入完成后再兜底定位一次（处理字体/换行度量微调）
async function handleLyricsAfterEnter() {
  if (!props.visible) return
  await nextTick()
  await repositionToCurrent()
  const act = activeIndexes.value
  if (act.length > 0 && _lastWordIndex(act) >= 0) startWordAnimLoop()
}

async function repositionToCurrent() {
  if (!hasLyrics.value || !scrollRef.value) return
  const { activeIndexes: act } = computeActiveSet(parsedLyrics.value, player.getLiveTime())
  activeIndexes.value = act
  if (act.length > 0) {
    scrollToActiveGroup(false)
    return
  }
  // 无活跃行（空区）：首行前 / 三点间奏 / 无三点间奏都要定位到当前位置
  const list = parsedLyrics.value
  const now = player.getLiveTime()
  if (showUpcomingHint.value) {
    hintAnchorIndex.value = hintLineIndex.value
    // 面板打开/重排定位：三点直接以最终高度就位，不做入场展开
    dotsEntering.value = false
    hintVisible.value = true
    hintLeaving.value = false
    _dotsScrollDone = false
    await nextTick()
    await nextTick()
    scrollToDots(false)
  } else {
    const target = now < list[0].time ? 0 : hintLineIndex.value
    if (target >= 0 && target < list.length) scrollToLine(target, false)
  }
}

onMounted(() => window.addEventListener('resize', onResize))
onBeforeUnmount(() => window.removeEventListener('resize', onResize))
// 面板初始即可见（非由 watch 打开）时启动歌词高频采样
onMounted(() => { if (props.visible) startLyricTicker() })

function setLineRef(el, index) {
  if (el) lineRefs.value[index] = el
}

// ==================== 封面飞行动画（独立 fixed 元素，脱离面板布局） ====================

// 全局唯一飞行代理：{ wrapper, clipEl, shadowEl, rafId, resolve, cur }
// cur 记录当前视觉状态 { l, t, w, h, br, sh }，供打断时无缝接续
let flyer = null

// 歌词滚动引擎：状态、容器 transform 写入、动画策略均收敛在 useLyricScroll 内
const {
  state: scrollState,
  staggerDelays,
  animateScrollTo,
  commitContainerScroll,
  lyricContainerHeight
} = useLyricScroll({
  mainRef,
  scrollRef,
  lineRefs,
  jumpPending,
  getLines: () => parsedLyrics.value,
  getActiveIndexes: () => activeIndexes.value,
  getDominoEnabled: () => enableDominoScroll.value
})


const isScrubbing = ref(false)       // 进度条拖拽预览中：跟随滚动但不高亮、不模糊

// 视口编排：布局变化重居中、用户滚动锚点、5 秒回位与 ResizeObserver
const {
  isUserScrolling,
  isResizing,
  onResize,
  onLyricsWheel,
  exitUserScrollMode,
  repositionToEmptyZoneAnchor,
  freezeLayoutFor,
  scheduleRecenter,
  syncLayoutObserver,
  disposeViewport
} = useLyricViewport({
  mainRef,
  scrollRef,
  lineRefs,
  jumpPending,
  isScrubbing,
  windowWidth,
  scrollState,
  scrollToLine,
  scrollToActiveGroup,
  commitContainerScroll,
  lyricContainerHeight,
  getShowHint: () => showUpcomingHint.value,
  getHintVisible: () => hintVisible.value,
  getHasLyrics: () => hasLyrics.value,
  hasTrack: () => !!currentTrack.value,
  getHintAnchorIndex: () => hintAnchorIndex.value,
  getHintLineIndex: () => hintLineIndex.value,
  getLines: () => parsedLyrics.value,
  getActiveIndexes: () => activeIndexes.value,
  getLiveTime: () => player.getLiveTime(),
  visible: () => props.visible
})



// ==================== 布局变化自动重居中 ====================
// 歌词滚动是「内容整体 transform」模式：居中位置由行几何一次算出后缓存。
// 容器尺寸、行高或换行位置一旦变化，缓存即失效，活跃行随之偏离中心。
// 这里在布局变化时做一次幂等校正——几何变化期间先冻结排版过渡（避免测到
// 过渡中间态），再取消进行中的滚动动画，最后按当前活跃行重新落位。










// 设置项改动同样会改变行高（字号 / 字重 / 翻译行 / 活跃放大 / 逐字模式）
watch(
  [lyricsFontSize, lyricsFontWeight, lyricsTransScale, lyricsActiveScale,
   () => settings.showLyricsTranslation, () => settings.lyricKaraokeMode],
  () => {
    freezeLayoutFor(320)
    nextTick(scheduleRecenter)
  }
)

// Web 字体就绪后度量变化，换行位置可能整体改变（触发点由 fontsReady 处统一处理）

watch([() => props.visible, () => currentTrack.value?.path], () => nextTick(syncLayoutObserver))
onMounted(() => nextTick(syncLayoutObserver))
onBeforeUnmount(disposeViewport)


function removeFlyer() {
  if (!flyer) return
  cancelAnimationFrame(flyer.rafId)
  if (flyer.resolve) flyer.resolve()
  flyer.wrapper.remove()
  flyer = null
}

const FLY_DURATION = 600
const FLY_EASING = [0.2, 0.9, 0.3, 1.0]
const COVER_SHADOW = { y: 20, blur: 60, opacity: 0.5 }

/**
 * 90° 圆弧上的点：以 from→to 为弦，圆心位于弦一侧的中垂线上。
 * flip=false：圆心在弦右下侧，弧在屏幕左上侧凸起（左上四分之一圆）。
 * flip=true ：圆心在弦左上侧，弧在屏幕右下侧凸起（右下四分之一圆）。
 */
function arcPoint(from, to, p, flip = false) {
  const dx = to.left - from.left
  const dy = to.top - from.top
  const d = Math.hypot(dx, dy)
  if (d < 1) {
    // 距离过近时退化为直线，避免除零
    return { left: from.left + dx * p, top: from.top + dy * p }
  }
  const cx = (from.left + to.left) / 2
  const cy = (from.top + to.top) / 2
  const d2 = d / 2
  // 中垂线方向 n̂ = (dy, -dx)/d 指向左上方；90° 弧的圆心在弦中点向
  // n̂ 的 -s·d/2 偏移处，s 取反即翻转到弧的另一侧凸起
  const s = flip ? 1 : -1
  const ox = cx + s * (dy / d) * d2
  const oy = cy + s * (-dx / d) * d2
  const R = d2 * Math.SQRT2  // 90° 弧半径 = 弦长 / √2
  let a0 = Math.atan2(from.top - oy, from.left - ox)
  const a1 = Math.atan2(to.top - oy, to.left - ox)
  let da = a1 - a0
  while (da > Math.PI) da -= Math.PI * 2
  while (da < -Math.PI) da += Math.PI * 2
  const a = a0 + da * p
  return {
    left: ox + Math.cos(a) * R,
    top: oy + Math.sin(a) * R
  }
}

/** cubic-bezier 缓动，与面板过渡曲线一致 */
function easeCubicBezier(t, x1, y1, x2, y2) {
  if (t <= 0) return 0
  if (t >= 1) return 1
  let lo = 0, hi = 1
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2
    const x = 3 * (1 - mid) ** 2 * mid * x1 + 3 * (1 - mid) * mid ** 2 * x2 + mid ** 3
    if (x < t) lo = mid
    else hi = mid
  }
  const u = (lo + hi) / 2
  return 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u ** 2 * y2 + u ** 3
}

/**
 * 分身矩形应用：中心/尺寸/圆角/阴影 → wrapper 直接布局。
 * 宽高独立插值支持起终点比例不同（竖版 ↔ 方形），img 的 cover 裁剪逐帧自然过渡
 */
function applyFlyerRect(wrapper, clipEl, shadowEl, { l, t, w, h, br, sh }) {
  wrapper.style.left = (l - w / 2) + 'px'
  wrapper.style.top = (t - h / 2) + 'px'
  wrapper.style.width = w + 'px'
  wrapper.style.height = h + 'px'
  clipEl.style.borderRadius = br + 'px'
  shadowEl.style.borderRadius = br + 'px'
  shadowEl.style.opacity = String(sh)
}

/**
 * 飞行分身（canonical 可打断 + 弧线轨迹）。
 * - 矩形插值：起终点各按真实封面矩形（比例可以不同，如全屏竖版 ↔ 底栏方形），
 *   宽/高独立渐变，img 以 object-fit: cover 逐帧自然裁剪——「全屏完整图 → 底栏中央裁剪」
 *   正是真实 UI 的形变语义，两端视觉与真实封面完全一致，中途无比例跳变。
 * - 可打断：复用全局唯一 wrapper，再次调用时取消旧段 rAF 并 resolve，从当前视觉状态
 *   无缝接续到新目标，同一帧内更新布局，不重建 DOM、视觉不跳变。
 * - 轨迹：封面中心沿 90° 圆弧运动（默认左上四分之一，arcFlip=true 时为右下四分之一，
 *   圆心在弦另一侧）；尺寸/圆角/阴影线性过渡。
 * 结构分两层：clip 负责圆角裁剪图片；shadow 在 clip 之外，避免 overflow 裁掉外阴影。
 */
function flyCover(fromRect, toRect, fromBR, toBR, { shadowFrom = 0, shadowTo = 1, arcFlip = false } = {}) {
  // 飞行段使用本地缩略图（与面板主封面首层一致）：零 HTTP 等待、已预加载可直接解码
  const coverUrl = artworkThumbSrc.value
  if (!coverUrl) return Promise.resolve()

  // 确保封面已解码后再启动动画，消除首次触发时实时解码卡顿
  return _ensureCoverReady(coverUrl).then(() => {
  const startBR = parseFloat(fromBR)
  const endBR = parseFloat(toBR)

  // —— 打断接续：若已有飞行段，以当前视觉状态作为新段起点 ——
  // l/t 统一记录"封面中心"；w/h 为当前视觉尺寸（比例可随矩形插值变化）
  const continuing = !!(flyer && flyer.rafId)
  const startVis = continuing
    ? { ...flyer.cur }   // { l, t, w, h, br, sh }（l/t 为中心）
    : {
        l: fromRect.left + fromRect.width / 2,
        t: fromRect.top + fromRect.height / 2,
        w: fromRect.width, h: fromRect.height,
        br: startBR, sh: shadowFrom
      }
  const endVis = {
    l: toRect.left + toRect.width / 2,
    t: toRect.top + toRect.height / 2,
    w: toRect.width, h: toRect.height
  }

  let wrapper, clipEl, shadowEl
  if (continuing) {
    // 打断：取消旧段 rAF、resolve 旧 Promise（让调用方继续收尾），复用 DOM 无缝转向
    cancelAnimationFrame(flyer.rafId)
    flyer.resolve()
    ;({ wrapper, clipEl, shadowEl } = flyer)
  } else {
    wrapper = document.createElement('div')
    Object.assign(wrapper.style, {
      position: 'fixed', zIndex: '10000', pointerEvents: 'none',
      transform: 'translateZ(0)'
    })
    clipEl = document.createElement('div')
    Object.assign(clipEl.style, {
      position: 'absolute', inset: '0',
      overflow: 'hidden', zIndex: '1'
    })
    shadowEl = document.createElement('div')
    Object.assign(shadowEl.style, {
      position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '2',
      boxShadow: `0 ${COVER_SHADOW.y}px ${COVER_SHADOW.blur}px rgba(0,0,0,${COVER_SHADOW.opacity})`
    })
    const imgEl = document.createElement('img')
    imgEl.src = coverUrl
    Object.assign(imgEl.style, {
      position: 'absolute', inset: '0',
      width: '100%', height: '100%',
      objectFit: 'cover', objectPosition: 'center'
    })
    clipEl.appendChild(imgEl)
    wrapper.appendChild(clipEl)
    wrapper.appendChild(shadowEl)
    document.body.appendChild(wrapper)
  }

  // 段起始布局（首帧即起点真实矩形，无中间绘制 → 不闪跳）
  // startVis.l/t 是封面中心：left/top = 中心 − 半尺寸
  applyFlyerRect(wrapper, clipEl, shadowEl, {
    l: startVis.l, t: startVis.t, w: startVis.w, h: startVis.h,
    br: startVis.br, sh: startVis.sh
  })

  const [bx1, by1, bx2, by2] = FLY_EASING

  return new Promise(resolve => {
    const startTime = performance.now()
    const cur = { ...startVis }
    // 记录当前视觉状态供打断衔接；resolve 挂在代理上供打断时调用。
    // rafId 每帧写回代理，保证任意次打断都能取消到"当前有效帧"
    const self = { wrapper, clipEl, shadowEl, rafId: null, resolve, cur }
    flyer = self

    const finish = () => {
      cancelAnimationFrame(self.rafId)
      wrapper.remove()
      if (flyer === self) flyer = null
      resolve()
    }

    const tick = () => {
      const elapsed = performance.now() - startTime
      const t = Math.min(elapsed / FLY_DURATION, 1)
      const p = easeCubicBezier(t, bx1, by1, bx2, by2)

      // 位置沿 90° 圆弧（方向由 arcFlip 决定）；宽/高独立渐变（起终点比例可不同）；圆角/阴影线性过渡
      const pos = arcPoint(
        { left: startVis.l, top: startVis.t },
        { left: endVis.l, top: endVis.t },
        p,
        arcFlip
      )
      const w = startVis.w + (endVis.w - startVis.w) * p
      const h = startVis.h + (endVis.h - startVis.h) * p
      const brVis = startVis.br + (endBR - startVis.br) * p
      const sh = startVis.sh + (shadowTo - startVis.sh) * p

      applyFlyerRect(wrapper, clipEl, shadowEl, { l: pos.left, t: pos.top, w, h, br: brVis, sh })

      // 刷新当前视觉状态（打断时读取；l/t 为中心，w/h 为视觉尺寸）
      cur.l = pos.left
      cur.t = pos.top
      cur.w = w
      cur.h = h
      cur.br = brVis
      cur.sh = sh

      if (t < 1) {
        self.rafId = requestAnimationFrame(tick)
      } else {
        finish()
      }
    }

    self.rafId = requestAnimationFrame(tick)
  })
  }) // _ensureCoverReady().then()
}

/** 面板展开：封面从播放栏飞入 */
// 注意：不调用 removeFlyer() —— 打断接续由 flyCover 内部 continuing 分支无缝处理
async function flyCoverIn() {
  const origin = coverOriginRect?.value
  if (!origin || !coverArtRef.value) return

  // 面板常驻、封面 <img> 随切歌加载，onCoverLoad 已把比例更新为原图固有比例；
  // 这里直接测量目标矩形（宽图/长图飞到最终比例）
  const artEl = coverArtRef.value
  const overlayEl = artEl.closest('.np-overlay')
  const cs = getComputedStyle(overlayEl)
  const m = new DOMMatrixReadOnly(cs.transform)
  const panelSlideY = m.m42
  const raw = artEl.getBoundingClientRect()
  const targetRect = {
    left: raw.left, top: raw.top - panelSlideY,
    width: raw.width, height: raw.height
  }

  // 面板封面先藏起来
  artEl.style.opacity = '0'

  await flyCover(
    { left: origin.left, top: origin.top, width: origin.width, height: origin.height },
    targetRect,
    '5px',  // 播放栏封面圆角
    '12px', // 面板封面圆角
    { arcFlip: true } // 飞入走右下四分之一圆弧（与飞出的左上弧形成镜像）
  )

  // 飞行结束：显示面板封面。
  // 快速开闭时本次飞行会被 flyCoverOut 打断接续（flyer 已指向关闭段），
  // 此时不能恢复面板封面显示，否则真封面会跟随正在下滑的面板一起露出（视觉双封面）
  if (props.visible && !flyer) artEl.style.opacity = ''
}

/** 面板关闭：封面从面板飞回 */
// 注意：同样不调用 removeFlyer()，由 flyCover 内部无缝接续
async function flyCoverOut() {
  const origin = coverOriginRect?.value
  if (!origin || !coverArtRef.value) {
    // 面板已重新打开（打断恢复）时不发 flyComplete，避免解除封面隐身
    if (!props.visible) emit('flyComplete')
    return
  }

  const artEl = coverArtRef.value
  const srcRect = artEl.getBoundingClientRect()

  // 面板封面先藏
  artEl.style.opacity = '0'

  await flyCover(
    { left: srcRect.left, top: srcRect.top, width: srcRect.width, height: srcRect.height },
    { left: origin.left, top: origin.top, width: origin.width, height: origin.height },
    '12px',
    '5px',
    { shadowFrom: 1, shadowTo: 0 }
  )

  // 若飞行途中面板又被重新打开（flyCover 被打断后 await 恢复），
  // 不再 emit flyComplete，保持 panelOpen=true（播放栏封面继续隐身）
  if (!props.visible) emit('flyComplete')
}

// ==================== 逐字歌词（RAF 驱动：卡拉 OK + 时间戳同步抬升） ====================


// 已播行逐字歌词从全白渐变回暗淡色（CSS transition 驱动，零 JS 动画开销）
// 逐字歌词渲染：扫过、上浮、淡出的全部逻辑在 useKaraokeLyrics，这里保持原调用名
const {
  start: startWordAnimLoop,
  stop: stopWordAnimLoop,
  fadeOutLine: fadeOutWordSegs
} = useKaraokeLyrics({
  lineRefs,
  getLines: () => parsedLyrics.value,
  getActiveIndexes: () => activeIndexes.value,
  getLiveTime: () => player.getLiveTime(),
  getWordFps: () => settings.effectiveWordAnimFps.value,
  getWordLift: () => enableWordLift.value,
  visible: () => props.visible
})


// 跳转到指定歌词行的播放时间
// 点击跳转标记：目标行就在视口内（用户刚点击它），放大高亮不必等滚动落地
let _clickSeekAt = 0
function seekToLine(time) {
  exitUserScrollMode()
  _clickSeekAt = performance.now()
  if (player.duration > 0) {
    player.seek((time / player.duration) * 100)
  }
}





// 行级透明度/模糊：纯计算在 utils/lyricLineStyle，这里只负责取值
function lineStyle(index) {
  return computeLineStyle(index, {
    isScrubbing: isScrubbing.value,
    isUserScrolling: isUserScrolling.value,
    activeIndexes: activeIndexes.value,
    hintLineIndex: hintLineIndex.value,
    blurEnabled: enableLyricsBlur.value
  })
}

// 逐字行渲染数据：把词尾空格从 .word-group 中拆出来作为词组后的普通文本节点。
// inline-flex 会把词尾空格计入行宽，导致逐字行比逐句行提前一个词换行；
// 拆出后空格参与普通文本断行（行尾空格悬挂），逐字/逐句两种渲染断行点完全一致。
// 只拆分显示文本，不改 line.segments：.word-seg 数量与顺序不变，卡拉OK按索引驱动不受影响。
function buildDisplayWords(words) {
  return words.map((word) => {
    const chars = word.chars
    const lastIdx = chars.length - 1
    const lastSeg = chars[lastIdx]
    let lastText = lastSeg ? lastSeg.text : ''
    let spaceAfter = ''
    if (lastSeg) {
      const match = lastText.match(/[\u00A0\s]+$/)
      if (match) {
        spaceAfter = match[0].replace(/\u00A0/g, ' ')
        lastText = lastText.slice(0, lastText.length - match[0].length)
      }
    }
    return {
      idx: word.idx,
      chars: chars.map((seg, i) => ({ idx: seg.idx, text: i === lastIdx ? lastText : seg.text })),
      spaceAfter
    }
  })
}

const parsedLyrics = computed(() => {
  const list = lyricsParsed.value
  if (!list || !list.length) return []
  // 纯音乐等无演唱内容：末行代表整首纯音乐，不触发“末行取短”，保持常驻显示
  let lines
  if (/纯音乐/.test(lyricsRaw.value)) {
    const copied = list.slice()
    copied[copied.length - 1] = { ...copied[copied.length - 1], end: null }
    lines = copied
  } else {
    // 卡拉OK模式：处理逐字/逐句混排（逐字歌词里个别短句缺逐字时间戳的问题）
    lines = applyLyricKaraokeMode(list, settings.lyricKaraokeMode)
  }
  return lines.map(line => (line.words && line.words.length
    ? { ...line, words: buildDisplayWords(line.words) }
    : line))
})

const hasLyrics = computed(() => parsedLyrics.value.length > 0)

// 三点时序与缩放：判定、倒计时、逐点生长与 rAF 循环在 useLyricHintTiming
// DOT_MAX_SCALE 在模板中参与归一化，故一并解构
const {
  DOT_MAX_SCALE,
  hintVisible,
  hintLeaving,
  dotsEntering,
  hintAnchorIndex,
  hintLineIndex,
  upcomingRemaining,
  upcomingZoneLength,
  showUpcomingHint,
  dotScale,
  dotFading,
  liveUpcomingRemaining,
  startDotsScaleLoop,
  stopDotsScaleLoop,
  playDotsEnter
} = useLyricHintTiming({
  getLines: () => parsedLyrics.value,
  getActiveIndexes: () => activeIndexes.value,
  getCurrentTime: () => currentTime.value,
  getLiveTime: () => player.getLiveTime(),
  getTrackLyrics: () => lyricsRaw.value,
  hasLyrics: () => hasLyrics.value,
  visible: () => props.visible,
  getScrollRef: () => scrollRef.value,
  getHintReversed: () => hintAlignRight.value
})

// 三点跟随下一句站位：下一句是第二位演唱者（右对齐行）时靠右，其余靠左。
// hintAnchorIndex 在显示时冻结，避免三点收起期间因时间推进而左右跳变。
const hintAlignRight = computed(() => {
  const list = parsedLyrics.value
  if (!list.length) return false
  const nextIndex = hintAnchorIndex.value < 0 ? 0 : hintAnchorIndex.value + 1
  return list[nextIndex]?.agentIndex === 1
})

// 右对齐时把三点的动画索引镜像：视觉上最右侧的点先亮、最后熄灭
function dotAnimIndex(i) {
  return hintAlignRight.value ? 4 - i : i
}

let _dotsScrollDone = false
// 三点自然结束准备（进入最后 0.35s，等待激活瞬间由级联滚动接管位移）
let _dotsHandoff = false
// 三点行已移除、激活时需要用级联滚动完成位移
let _dotsCascadePending = false
// 三点行高度（移除前测量，用于抵消移除瞬间的布局位移）
let _dotsH = 0
// 三点行收起定时器：跳转/切歌时需清除，避免残留定时器把新空区的三点误删
let _dotsLeaveTimer = null


watch(showUpcomingHint, (val) => {
  if (val) {
    _dotsHandoff = false
    hintLeaving.value = false
    // 仅当三点行此前不在 DOM（句中空区后插入）时播展开动画；
    // 已在显示中（含正在收起）时只恢复状态，交给 CSS 过渡
    if (!hintVisible.value) playDotsEnter()
    hintVisible.value = true
    hintAnchorIndex.value = hintLineIndex.value
    startDotsScaleLoop()
  } else if (hintVisible.value && !hintLeaving.value) {
    if (_dotsHandoff) {
      // 三点自然倒计时结束：点已全部淡出，立即移除（布局位移由激活时的级联滚动吸收）
      _dotsHandoff = false
      _dotsCascadePending = true
      const dotsEl = scrollRef.value?.querySelector('.upcoming-hint-line')
      _dotsH = dotsEl ? dotsEl.offsetHeight : 0
      hintVisible.value = false
      hintLeaving.value = false
    } else {
      // 非自然结束（进度条跳走等）：平滑折叠收起
      hintLeaving.value = true
      if (_dotsLeaveTimer) clearTimeout(_dotsLeaveTimer)
      _dotsLeaveTimer = setTimeout(() => {
        _dotsLeaveTimer = null
        hintVisible.value = false
        hintLeaving.value = false
        _dotsScrollDone = false
      }, 250)
    }
  }
}, { immediate: true })

if (typeof document !== 'undefined' && document.fonts) {
  document.fonts.ready.then(() => {
    // 字体度量生效后换行位置会整体变化，冻结过渡并重新居中
    freezeLayoutFor(320)
    nextTick(scheduleRecenter)
  })
}

// 从设置中按比例计算各字号级别，利用 MiSans VF 可变轴字重
const lyricsVars = computed(() => {
  const base = lyricsFontSize.value
  const trans = Math.round(base * lyricsTransScale.value / 100)
  const active = lyricsActiveScale.value / 100
  const activeFont = Math.round(base * active)
  const transActiveFont = Math.round(trans * active)
  const weight = lyricsFontWeight.value
  // 订阅 windowWidth：窗口尺寸变化时重算可用宽度
  const winW = windowWidth.value
  // 歌词列实际可用宽度 = 列宽 - 左右内边距 32px * 2
  // （不能只用 windowWidth * 0.5 直接减，会漏算 .np-layout 与歌词列内边距而高估可用宽度）
  const availWidth = Math.max(200, mainRef.value ? mainRef.value.clientWidth - 64 : winW * 0.5 - 104)
  // 防止换行（活跃 / 非活跃 / 0.8s 字号过渡全过程断行点一致）：
  // 1) max-width 统一用「活跃字号下的可用宽度」换算成固定 em，活跃与非活跃共用同一上限；
  //    em 随 font-size 等比缩放，字号过渡期间宽度上限与文字宽度同步缩放，不会中途重排；
  // 2) letter-spacing 也用 em（活跃字号下 1px），随字号等比缩放，消除固定 1px 字距
  //    在大小字号下占比不同导致的临界句断行漂移；
  // 3) 译文与原文各自以自己的活跃字号换算。
  const originalLimitEm = availWidth / activeFont
  const transLimitEm = availWidth / transActiveFont
  return {
    '--lyrics-base-original': base + 'px',
    '--lyrics-base-trans': trans + 'px',
    '--lyrics-active-original': activeFont + 'px',
    '--lyrics-active-trans': transActiveFont + 'px',
    '--lyrics-weight': weight,
    '--lyrics-letter-spacing': (1 / activeFont) + 'em',
    '--lyrics-trans-letter-spacing': (1 / transActiveFont) + 'em',
    '--lyrics-ch-limit': originalLimitEm + 'em',
    '--lyrics-active-ch-limit': originalLimitEm + 'em',
    '--lyrics-trans-ch-limit': transLimitEm + 'em',
    '--lyrics-trans-active-ch-limit': transLimitEm + 'em'
  }
})

// 面板打开时初始化歌词定位 + 封面飞行动画
watch(() => props.visible, async (val) => {
  if (val) {
    startLyricTicker()
    await nextTick()
    await nextTick()
    flyCoverIn()
    startDotsScaleLoop()
    if (jumpPending.value >= 0) jumpPending.value = -1
    // 重新打开面板：按当前时刻重新定位（空区与活跃行统一处理）
    await repositionToCurrent()
    await nextTick()
    const act = activeIndexes.value
    if (act.length > 0 && _lastWordIndex(act) >= 0) startWordAnimLoop()
  } else {
    stopLyricTicker()
    flyCoverOut()
    stopWordAnimLoop()
    if (jumpPending.value >= 0) jumpPending.value = -1
    // 清除逐字缓存的 DOM 引用，否则重新打开面板时会复用已销毁的旧元素
    for (const line of parsedLyrics.value) {
      delete line._wordSegEls
    }
    if (scrollState.lyricsScrollCleanup) { scrollState.lyricsScrollCleanup(); scrollState.lyricsScrollCleanup = null }
    exitUserScrollMode()
    scrollState.targetScrollPos = 0
    scrollState.prevLineIndex = -1
    _dotsHandoff = false
    _dotsCascadePending = false
    _dotsH = 0
    stopDotsScaleLoop()
    if (_dotsLeaveTimer) { clearTimeout(_dotsLeaveTimer); _dotsLeaveTimer = null }
    if (fadingTimer) { clearTimeout(fadingTimer); fadingTimer = null }
    fadingLineIndex.value = -1
  }
})

// 播放中活跃行集合变化（公平模型：多行同时播放时全部保留，滚动中心取组中心）
// 由 rAF 以 audio.currentTime 高频驱动（timeupdate 仅约 250ms，90ms 级密集歌词会漏行）
async function handleTimeUpdate(time) {
  if (!props.visible || !hasLyrics.value || !scrollRef.value) return
  // 背景人声显隐与歌词时钟同源，保证“开唱即出现、唱完即消失”
  syncVisibleBackgrounds(time)
  updateBackgroundKaraoke(time)
  // 进度条拖拽预览中：滚动与高亮由 seekPreviewPercent 的 watch 接管，
  // 这里完全让位，避免把视口拉回真实播放位置
  if (isScrubbing.value) return

  await syncHintTick()

  const prevActive = activeIndexes.value
  const nextActive = updateActiveSet(time)
  if (!nextActive) return

  const prevWord = _lastWordIndex(prevActive)
  const nextWord = _lastWordIndex(nextActive)
  syncWordTransitions(prevActive, nextActive, prevWord)
  markJumpIfNeeded(prevActive, nextActive, prevWord)

  if (nextActive.length === 0) {
    await scrollForEmptyZone(time)
    return
  }
  await scrollForActiveLines(nextActive, nextWord)
}

// 三点提示的每帧同步：空区锚点重定位 + 交接标记
async function syncHintTick() {
  if (!showUpcomingHint.value) _dotsScrollDone = false

  // 进度条从一个长空区跳到另一个长空区：showUpcomingHint 全程为 true 不会触发
  // showUpcomingHint 的 watch，三点锚点仍挂在旧空区。检测锚点与当前空区不一致时，
  // 重新锚定到新空区、清除旧收起定时器并复位滚动标记，让新空区的三点重新定位居中。
  if (showUpcomingHint.value && hintAnchorIndex.value !== hintLineIndex.value) {
    if (_dotsLeaveTimer) { clearTimeout(_dotsLeaveTimer); _dotsLeaveTimer = null }
    _dotsHandoff = false
    hintAnchorIndex.value = hintLineIndex.value
    hintLeaving.value = false
    hintVisible.value = true
    _dotsScrollDone = false
    startDotsScaleLoop()
    if (!isUserScrolling.value) {
      await nextTick()
      _dotsScrollDone = true
      scrollToDots(true)
    }
  }

  // 三点倒计时进入最后阶段：标记自然结束，激活瞬间由级联滚动接管（不再提前折叠）
  if (hintVisible.value && !hintLeaving.value && upcomingRemaining.value <= 0.35) {
    _dotsHandoff = true
  }
}

// 活跃集合更新：返回新集合；null 表示「未变化且非空」，调用方直接结束本帧
function updateActiveSet(time) {
  const { activeIndexes: next } = computeActiveSet(parsedLyrics.value, time)
  const prev = activeIndexes.value
  if (JSON.stringify(prev) !== JSON.stringify(next)) {
    activeIndexes.value = next
    return next
  }
  if (next.length !== 0) return null
  return next
}

// 逐字行的进入/退出：离开活跃集合的逐字行淡出；末行进入空区时保留 DOM 供字号收缩
function syncWordTransitions(prevActive, nextActive, prevWord) {
  // 逐字行：多行同播时可有多个逐字行同时活跃（duet 重叠句）。
  // 只有真正离开活跃集合的逐字行才淡出收尾，仍活跃的行保持卡拉OK高亮；
  // 动画循环每帧重读活跃集合，行增减无需停止/重启
  const prevWordLines = prevActive.filter(i => parsedLyrics.value[i]?.wordLevel)
  for (const i of prevWordLines) {
    if (!nextActive.includes(i)) fadeOutWordSegs(i)
  }

  // 末行（逐字）结束进入无活跃区：保留其逐字 DOM 片刻，让字号收缩过渡可见
  if (nextActive.length === 0 && prevWord >= 0 && parsedLyrics.value[prevWord]?.wordLevel) {
    if (fadingTimer) clearTimeout(fadingTimer)
    fadingLineIndex.value = prevWord
    fadingTimer = setTimeout(() => { fadingLineIndex.value = -1 }, 400)
  }
}

// 远距离跳转标记：非自然演进时设置 jumpPending，并保留旧行淡出缓冲
function markJumpIfNeeded(prevActive, nextActive, prevWord) {
  // 远距离跳转（seek）：保留旧行淡出缓冲。
  // 判定用「集合可达性」而非首元素差：双行重叠歌词（duet 曲目）轮转时，
  // 旧集合多行同时退役会让 nextFirst 一次前进 ≥2 行（如 [B,C]→[D]），
  // 只比较 prevFirst/nextFirst 会把自然连续播放误判为 seek。
  // 自然演进只会从旧集合尾部延伸、头部退役，因此正反向均可达才算自然：
  //   正向可达 = nextFirst ≤ prevLast + 1（新首行紧接旧末行）
  //   反向可达 = nextLast ≥ prevFirst - 1（新末行不早于旧首行的前一行）
  const prevLast = prevActive.length ? prevActive[prevActive.length - 1] : -1
  const prevFirst = prevActive.length ? prevActive[0] : -1
  const nextFirst = nextActive.length ? nextActive[0] : -1
  const nextLast = nextActive.length ? nextActive[nextActive.length - 1] : -1
  const naturalForward = nextFirst <= prevLast + 1
  const naturalBackward = nextLast >= prevFirst - 1
  if (prevFirst >= 0 && nextFirst >= 0 && !(naturalForward && naturalBackward)) {
    jumpPending.value = prevFirst
    // jumpPending 保持到滚动/级联动画结束（由 animateScrollTo 的完成回调释放），
    // 让目标行的放大/淡入发生在滚动到位、行可见之后，而不是在屏幕外悄悄完成。
    // 例外：歌词行点击跳转——目标行就在视口内（用户刚点击它），放大等滚动落地
    // 会产生可感知的延迟；这里仅保留一帧缓冲让词级 span 先以非活跃态挂载，
    // 随后立即释放 .active，使放大过渡与滚动动画同步开始（进度条拖拽的远跳不受影响）
    if (performance.now() - _clickSeekAt < 500) {
      _clickSeekAt = 0
      const pending = prevFirst
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (jumpPending.value === pending) jumpPending.value = -1
      }))
    }
    // 旧行逐字 DOM 延后销毁，留 0.4s 给 fadeOutWordSegs 的颜色过渡
    if (fadingTimer) clearTimeout(fadingTimer)
    fadingLineIndex.value = prevWord >= 0 ? prevWord : prevFirst
    fadingTimer = setTimeout(() => { fadingLineIndex.value = -1 }, 400)
  }
}

// 空区：三点 / 首行前 / 短空区 三套定位
async function scrollForEmptyZone(time) {
  if (jumpPending.value >= 0) jumpPending.value = -1
  // 无活跃行（空区）
  if (showUpcomingHint.value) {
    // 三点显示：把三点滚到中心线（首行前与句中空区统一处理）
    if (!_dotsScrollDone && !isUserScrolling.value) {
      _dotsScrollDone = true
      await nextTick()
      scrollToDots(true)
    }
  } else if (time < parsedLyrics.value[0].time) {
    // 无三点：回到第一句等待
    _dotsScrollDone = true
    await nextTick()
    if (!isUserScrolling.value) scrollToLine(0, true)
  } else {
    // 短空区 / 末尾空区（不触发三点提示）：进度条拖拽跳转后视口可能
    // 停在很远的位置，这里补偿一次定位；自然播放时视口本就在附近，
    // 偏差小于半屏不会触发，避免句间空隙来回抖动
    await repositionToEmptyZoneAnchor()
  }
}

// 有活跃行：用户滚动让位 / 三点级联交接 / 普通组定位
async function scrollForActiveLines(nextActive, nextWord) {
  if (isUserScrolling.value) {
    if (jumpPending.value >= 0) jumpPending.value = -1
    // 用户滚轮滚动中：不滚动面板，但需要为新行启动逐字动画
    await nextTick()
    if (nextWord >= 0) startWordAnimLoop()
    return
  }

  const nextFirst = nextActive.length ? nextActive[0] : -1
  await nextTick()
  // 三点自然结束后：用多米诺级联滚动完成位移（含三点行移除的布局位移）
  // 尊重设置项的多米诺开关：关闭时退回普通平滑滚动
  if (_dotsCascadePending) {
    _dotsCascadePending = false
    if (enableDominoScroll.value) {
      runDotsCascade(nextFirst)
    } else {
      scrollToLine(nextFirst, true)
    }
    scrollState.prevLineIndex = nextFirst
    if (jumpPending.value >= 0) jumpPending.value = -1
    if (nextWord >= 0) startWordAnimLoop()
    return
  }
  // 三点行收起中：等收起完成后再测量滚动目标，避免布局未定
  if (hintLeaving.value) {
    await new Promise(r => setTimeout(r, 260))
  }
  scrollToActiveGroup(true)
  await nextTick()
  if (nextWord >= 0) startWordAnimLoop()
}


// 高频采样：每帧读取 audio.currentTime（绕过 timeupdate 节流），逐行捕捉密集切句；
// 重入保护避免 await 期间堆积，暂停/隐藏时零开销
let _lyricRaf = 0
let _lastLyricClock = -1
let _lyricBusy = false

async function lyricTick() {
  _lyricRaf = requestAnimationFrame(lyricTick)
  if (!props.visible || !hasLyrics.value || !scrollRef.value) return
  const t = player.getLiveTime()
  if (t === _lastLyricClock) return
  _lastLyricClock = t
  if (_lyricBusy) return
  _lyricBusy = true
  try { await handleTimeUpdate(t) } finally { _lyricBusy = false }
}

function startLyricTicker() {
  if (!_lyricRaf) _lyricRaf = requestAnimationFrame(lyricTick)
}
function stopLyricTicker() {
  if (_lyricRaf) { cancelAnimationFrame(_lyricRaf); _lyricRaf = 0 }
  _lyricBusy = false
}

// timeupdate 兜底：仅在时间跳变（seek / FLAC 流重载 / 切歌）时强制重同步
watch(currentTime, async (time) => {
  if (Math.abs(time - _lastLyricClock) < 1) return
  _lastLyricClock = time
  await handleTimeUpdate(time)
})

// 进度条拖拽预览：歌词视口跟随拖拽位置滚动，但不高亮、不模糊；
// 松手（预览值置 null）后恢复高亮与模糊，并定位回实际播放位置
const scrubFocusIndex = ref(-1)   // 拖拽预览命中的行（复用 hover 背景做视觉引导）
const restoreGlow = ref(false)    // 松手后活跃行的一次性高亮渐入
let _restoreGlowTimer = null
watch(seekPreviewPercent, async (pct) => {
  if (pct == null) {
    if (!isScrubbing.value) return
    isScrubbing.value = false
    await nextTick()
    // 预览期间 handleTimeUpdate 被跳过，这里交还给它：
    // 重建活跃集合，恢复高亮与模糊，并定位到实际播放位置
    await handleTimeUpdate(player.currentTime)
    // 活跃集合已包含目标行后再清预览标记：若提前清空，逐字行的 v-if 会
    // 瞬间为假导致逐字 DOM 被卸载重建，字号/颜色过渡随之丢失
    scrubFocusIndex.value = -1
    // 高亮回归的渐入提示：先移除再加，确保重复松手也能重放动画
    restoreGlow.value = false
    await nextTick()
    restoreGlow.value = true
    if (_restoreGlowTimer) clearTimeout(_restoreGlowTimer)
    _restoreGlowTimer = setTimeout(() => { restoreGlow.value = false }, 900)
    return
  }
  isScrubbing.value = true
  restoreGlow.value = false
  if (!props.visible || !hasLyrics.value || !scrollRef.value || !duration.value) return
  const t = (pct / 100) * duration.value
  let idx = getCurrentLyricIndex(parsedLyrics.value, t)
  if (idx < 0) idx = 0
  if (idx === scrubFocusIndex.value) return
  scrubFocusIndex.value = idx
  scrollToLinePreview(idx)
})

// 三点的滚动与交接在 useLyricHintScroll；组件保留显示状态与 watch 编排
const { scrollToDots, runDotsCascade } = useLyricHintScroll({
  mainRef,
  scrollRef,
  lineRefs,
  jumpPending,
  getLines: () => parsedLyrics.value,
  getHintAnchorIndex: () => hintAnchorIndex.value,
  getDotsHeight: () => _dotsH,
  scrollState,
  commitContainerScroll,
  lyricContainerHeight,
  staggerDelays
})



function scrollToLine(index, animate = true) {
  if (index < 0 || !scrollRef.value || !mainRef.value) return
  const lineEl = lineRefs.value[index]
  if (!lineEl) return

  const containerHeight = lyricContainerHeight()
  const targetScroll = lineCenteredScroll(lineEl, containerHeight)
  animateScrollTo(targetScroll, index, animate)
}

// 拖拽预览专用：轻量 CSS 平滑滚动（180ms），不进入 animateScrollTo，
// 避免触发多米诺级联、jumpPending 与高亮切换
function scrollToLinePreview(index) {
  if (index < 0 || !scrollRef.value || !mainRef.value) return
  const lineEl = lineRefs.value[index]
  if (!lineEl) return
  // 清理正在运行的级联/平滑动画，防止状态串扰
  if (scrollState.lyricsScrollCleanup) { scrollState.lyricsScrollCleanup(); scrollState.lyricsScrollCleanup = null }
  scrollState.smoothAnimTarget = -1
  scrollState.dominoCascadeActive = false
  for (let i = 0; i < parsedLyrics.value.length; i++) {
    const el = lineRefs.value[i]
    if (el) { el.style.transition = ''; el.style.transform = '' }
  }
  const containerHeight = lyricContainerHeight()
  const targetScroll = lineCenteredScroll(lineEl, containerHeight)
  commitContainerScroll(-targetScroll, 'transform 180ms cubic-bezier(0.2, 0.9, 0.3, 1.0)')
  scrollState.targetScrollPos = targetScroll
}

// 滚动到当前活跃行组：多行同时播放时，以这些行的中心点为滚动中心
function scrollToActiveGroup(animate = true) {
  if (!scrollRef.value || !mainRef.value) return
  const active = activeIndexes.value
  if (active.length === 0) {
    return
  }
  if (active.length === 1) {
    scrollToLine(active[0], animate)
    return
  }
  const firstEl = lineRefs.value[active[0]]
  const lastEl = lineRefs.value[active[active.length - 1]]
  if (!firstEl || !lastEl) return

  const containerHeight = lyricContainerHeight()
  const targetScroll = activeGroupScroll(firstEl, lastEl, containerHeight)
  animateScrollTo(targetScroll, active[active.length - 1], animate)
}






// ==================== 滚动动画策略 ====================
// 四个策略由 animateScrollTo 调度：调用前已统一完成接续捕获、状态取消与行样式重置，
// 因此每个策略只需关心自己那一种位移方式，不再重复清理逻辑。





// 预加载封面缩略图到内存缓存并解码：缩略图走 thumb:// 本地直读，体积远小于原图；
// 只保留当前队列窗口内任务，并发受限（最多 3 个），滑出窗口的排队任务直接丢弃，
// 避免极速切歌时整图请求/解码任务堆积、互相抢占
const _coverCache = new Map()
const _coverPending = new Map()
const PRELOAD_WINDOW = 5
const PRELOAD_MAX_ACTIVE = 3
const PRELOAD_CACHE_LIMIT = PRELOAD_WINDOW * 2 + 3
const _preloadQueue = []
let _preloadWanted = new Set()
let _preloadActive = 0

function _loadCoverImage(url) {
  if (!url) return Promise.resolve(null)
  if (_coverCache.has(url)) return Promise.resolve(_coverCache.get(url))
  const pending = _coverPending.get(url)
  if (pending) return pending
  const p = new Promise((resolve) => {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    img.decode().then(() => resolve(img)).catch(() => resolve(null))
  }).then((img) => {
    _coverPending.delete(url)
    if (!img) return null
    _coverCache.set(url, img)
    while (_coverCache.size > PRELOAD_CACHE_LIMIT) {
      _coverCache.delete(_coverCache.keys().next().value)
    }
    return img
  })
  _coverPending.set(url, p)
  return p
}

function _pumpCoverPreload() {
  while (_preloadActive < PRELOAD_MAX_ACTIVE && _preloadQueue.length) {
    const url = _preloadQueue.shift()
    if (!url || !_preloadWanted.has(url) || _coverCache.has(url) || _coverPending.has(url)) continue
    _preloadActive++
    _loadCoverImage(url).finally(() => {
      _preloadActive--
      _pumpCoverPreload()
    })
  }
}

// 确保封面已解码就绪：优先命中 _coverCache，未命中时主动加载。
// 返回解码后的 Image（含 naturalWidth/Height），供飞入动画直接取原比例。
function _ensureCoverReady(url) {
  return _loadCoverImage(url)
}

// 当前索引或队列变化时，预取邻近封面缩略图（当前曲目优先）
watch([currentIndex, queue], ([idx, q]) => {
  if (!q.length || idx == null) {
    _preloadWanted = new Set()
    _preloadQueue.length = 0
    return
  }
  const urls = []
  const add = (i) => {
    if (i < 0 || i >= q.length) return
    const u = toThumbUrl(q[i]?.cover, 332)
    if (u && !urls.includes(u)) urls.push(u)
  }
  add(idx)
  for (let d = 1; d <= PRELOAD_WINDOW; d++) {
    add(idx + d)
    add(idx - d)
  }
  _preloadWanted = new Set(urls)
  for (let i = _preloadQueue.length - 1; i >= 0; i--) {
    if (!_preloadWanted.has(_preloadQueue[i])) _preloadQueue.splice(i, 1)
  }
  for (const u of urls) {
    if (_coverCache.has(u) || _coverPending.has(u) || _preloadQueue.includes(u)) continue
    _preloadQueue.push(u)
  }
  _pumpCoverPreload()
}, { immediate: true })

// 邻近曲目歌词预取：内嵌先预热，ttml 优先时后台同时查 TTML（命中则切歌时直接取 TTML）
const LYRIC_PREFETCH_WINDOW = 2
watch(
  [currentIndex, queue, () => settings.lyricsSourceOrder, () => settings.enableOnlineLyrics],
  ([idx, q]) => {
    if (!q.length || idx == null) {
      // 队列为空时清空预取窗口，取消过期的在线歌词任务
      prefetchLyrics([], settings.lyricsSourceOrder, settings.enableOnlineLyrics)
      return
    }
    const start = Math.max(0, idx - LYRIC_PREFETCH_WINDOW)
    const end = Math.min(q.length, idx + LYRIC_PREFETCH_WINDOW + 1)
    prefetchLyrics(q.slice(start, end), settings.lyricsSourceOrder, settings.enableOnlineLyrics)
  },
  { immediate: true }
)

watch(() => currentTrack.value?.path, () => {
  markTrackSwitchRapid()
  activeIndexes.value = []
  visibleBackgrounds.value = new Set()
  for (const key in backgroundEls) delete backgroundEls[key]
  hintVisible.value = false
  hintLeaving.value = false
  hintAnchorIndex.value = -1
  _dotsScrollDone = false
  _dotsHandoff = false
  _dotsCascadePending = false
  _dotsH = 0
  stopDotsScaleLoop()
  if (_dotsLeaveTimer) { clearTimeout(_dotsLeaveTimer); _dotsLeaveTimer = null }
  // 切歌瞬间 scrollRef 仍指向即将离场的旧歌词：此时不能写它的 transform，
  // 否则旧歌词会从当前句整体下移（表现为切歌时闪一下）。
  // 旧元素保持原位淡出；新元素挂载时本来就从 0 开始，只需把滚动状态归零。
  // 清理函数延后一帧执行，避免它同步重置旧歌词的行级 transform 造成二次位移。
  const staleScrollCleanup = scrollState.lyricsScrollCleanup
  scrollState.lyricsScrollCleanup = null
  if (staleScrollCleanup) nextTick(staleScrollCleanup)
  if (jumpPending.value >= 0) jumpPending.value = -1
  stopWordAnimLoop()
  scrollState.targetScrollPos = 0
  scrollState.prevLineIndex = -1
  scrollState.smoothAnimTarget = -1
  scrollState.dominoCascadeActive = false
  scrollState.currentScrollY = 0
  // 首句前长空区：三点与切歌同帧渲染（不依赖 currentTime——切歌瞬间它仍是上一首位置，
  // 用旧时间判定会让三点延迟 1~2 帧才插入，插入时把下方行瞬移让位）
  // 播放总是从 0 开始，只要新歌首句时间达到空区阈值，切歌后必然处于首句前
  const firstStart = parsedLyrics.value[0]?.time ?? 0
  if (hasLyrics.value && firstStart >= LYRIC_GAP_FILL_LIMIT
      && !/纯音乐/.test(currentTrack.value?.lyrics || '')) {
    // 与歌词块首帧一起以最终高度出现：切歌期间主线程重活多，
    // 高度展开动画会被跳帧压缩成瞬间让位，这里直接跳过入场动画
    dotsEntering.value = false
    hintVisible.value = true
    hintLeaving.value = false
    hintAnchorIndex.value = -1
    _dotsScrollDone = false
    startDotsScaleLoop()
  }
})

// 歌词来源切换（内嵌 ↔ 在线逐字）或歌词异步到达（空 ↔ 非空）：
// 旧 DOM 已随 :key 重建，这里清理滚动动画状态并按当前时刻瞬时定位，
// 避免切歌后歌词晚到几毫秒时首帧高亮/滚动没有跟上
watch([lyricSource, hasLyrics], async () => {
  if (scrollState.lyricsScrollCleanup) { scrollState.lyricsScrollCleanup(); scrollState.lyricsScrollCleanup = null }
  scrollState.smoothAnimTarget = -1
  scrollState.dominoCascadeActive = false
  scrollState.prevLineIndex = -1
  scrollState.targetScrollPos = 0
  scrollState.currentScrollY = 0
  activeIndexes.value = []
  visibleBackgrounds.value = new Set()
  lineRefs.value = {}
  for (const key in backgroundEls) delete backgroundEls[key]
  hintVisible.value = false
  hintLeaving.value = false
  hintAnchorIndex.value = -1
  _dotsScrollDone = false
  _dotsHandoff = false
  _dotsCascadePending = false
  _dotsH = 0
  stopWordAnimLoop()
  await nextTick()
  if (props.visible) {
    await repositionToCurrent()
    if (hasLyrics.value && activeIndexes.value.length > 0 && _lastWordIndex(activeIndexes.value) >= 0) {
      await nextTick()
      startWordAnimLoop()
    }
  }
})

// 监听切歌方向，设置封面/歌词动画方向，动画结束后清除；
// 快速连切期间跳过切歌动画（由 markTrackSwitchRapid 置位）
watch(songChangeDirection, (dir) => {
  if (!dir) return
  if (_lastSwitchWasRapid || coverRapid.value) {
    coverAnimDir.value = null
    return
  }
  coverAnimDir.value = dir
  // 动画结束后清除方向（cover 动画 0.6s + 少许余量）
  if (_coverAnimTimer) clearTimeout(_coverAnimTimer)
  _coverAnimTimer = setTimeout(() => {
    _coverAnimTimer = null
    coverAnimDir.value = null
    player.songChangeDirection = null
  }, 650)
})

onBeforeUnmount(() => {
  stopLyricTicker()
  stopWordAnimLoop()
  stopRhythmLoop()
  stopDotsScaleLoop()
  removeFlyer()
  if (_rapidSettleTimer) { clearTimeout(_rapidSettleTimer); _rapidSettleTimer = null }
  if (_coverAnimTimer) { clearTimeout(_coverAnimTimer); _coverAnimTimer = null }
  if (scrollState.lyricsScrollCleanup) { scrollState.lyricsScrollCleanup(); scrollState.lyricsScrollCleanup = null }
})
</script>

<style scoped>
/* ===== 覆盖面板 ===== */
.np-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  color: #fff;
  overflow: hidden;
  clip-path: inset(0 0 0 0);
}

/* 模糊背景 */
.np-bg {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background-color: #080808;
}
.np-bg__img {
  width: 120%;
  height: 120%;
  position: absolute;
  top: -10%;
  left: -10%;
  object-fit: cover;
  /* filter 通过内联样式动态设置，根据封面亮度自适应 */
  will-change: filter;
}

/* 动态流光 — 多色块高斯模糊漂移产生流体流动感 */
.np-bg__flow {
  position: absolute;
  inset: -10%;
  z-index: 1;
  mix-blend-mode: screen;
  pointer-events: none;
  opacity: 0.5;
}

/* 动态流光 · 双色晕（整屏色彩场）：取色直接作为背景，无模糊封面 */
.np-bg--aurora {
  background-color: #080808;
  background-image: linear-gradient(145deg,
    color-mix(in srgb, var(--flow-shadow) 72%, #080808) 0%,
    color-mix(in srgb, var(--flow-mid) 46%, #080808) 48%,
    color-mix(in srgb, var(--flow-shadow) 66%, #080808) 100%);
  transition: --flow-hl 0.6s var(--ease-standard), --flow-mid 0.6s var(--ease-standard), --flow-shadow 0.6s var(--ease-standard);
}
.np-bg__flow--aurora {
  mix-blend-mode: normal;
  opacity: 1;
}
.np-bg__halo {
  position: absolute;
  transform: translate(-50%, -50%);
  will-change: transform;
  pointer-events: none;
  background-repeat: no-repeat;
}
.np-bg__halo--hl {
  width: 118%;
  height: 118%;
  left: 26%;
  top: 30%;
  opacity: var(--flow-opacity-hl, 0.85);
  background: radial-gradient(56% 44% at 50% 50%,
    color-mix(in srgb, var(--flow-hl) 72%, transparent) 0%,
    color-mix(in srgb, var(--flow-hl) 46%, transparent) 30%,
    color-mix(in srgb, var(--flow-hl) 18%, transparent) 58%,
    transparent 82%);
  animation: halo-float-a 42s ease-in-out infinite;
}
.np-bg__halo--mid {
  width: 112%;
  height: 112%;
  left: 76%;
  top: 68%;
  opacity: var(--flow-opacity-mid, 0.75);
  background: radial-gradient(44% 56% at 50% 50%,
    color-mix(in srgb, var(--flow-mid) 62%, transparent) 0%,
    color-mix(in srgb, var(--flow-mid) 38%, transparent) 30%,
    color-mix(in srgb, var(--flow-mid) 12%, transparent) 58%,
    transparent 80%);
  animation: halo-float-b 54s ease-in-out infinite;
}
.np-bg__halo--shadow {
  width: 106%;
  height: 106%;
  left: 18%;
  top: 86%;
  opacity: 0.55;
  background: radial-gradient(52% 46% at 50% 50%,
    color-mix(in srgb, var(--flow-shadow) 66%, transparent) 0%,
    color-mix(in srgb, var(--flow-shadow) 40%, transparent) 32%,
    color-mix(in srgb, var(--flow-shadow) 14%, transparent) 60%,
    transparent 80%);
  animation: halo-float-c 62s ease-in-out infinite;
}
@keyframes halo-float-a {
  0%, 100% { transform: translate(-50%, -50%) translate3d(-2%, -1%, 0) scale(calc(var(--flow-scale, 1) * 0.97)) rotate(-3deg); }
  33%      { transform: translate(-50%, -50%) translate3d(3%, 2%, 0) scale(calc(var(--flow-scale, 1) * 1.05)) rotate(3deg); }
  66%      { transform: translate(-50%, -50%) translate3d(1%, 4%, 0) scale(calc(var(--flow-scale, 1) * 1.01)) rotate(-1deg); }
}
@keyframes halo-float-b {
  0%, 100% { transform: translate(-50%, -50%) translate3d(2%, 1%, 0) scale(calc(var(--flow-scale, 1) * 1.02)) rotate(3deg); }
  33%      { transform: translate(-50%, -50%) translate3d(-3%, -2%, 0) scale(calc(var(--flow-scale, 1) * 0.96)) rotate(-3deg); }
  66%      { transform: translate(-50%, -50%) translate3d(-1%, 3%, 0) scale(calc(var(--flow-scale, 1) * 1.06)) rotate(2deg); }
}
@keyframes halo-float-c {
  0%, 100% { transform: translate(-50%, -50%) translate3d(-1%, 1%, 0) scale(calc(var(--flow-scale, 1) * 1.00)) rotate(2deg); }
  33%      { transform: translate(-50%, -50%) translate3d(3%, -2%, 0) scale(calc(var(--flow-scale, 1) * 1.06)) rotate(-2deg); }
  66%      { transform: translate(-50%, -50%) translate3d(-2%, -3%, 0) scale(calc(var(--flow-scale, 1) * 0.97)) rotate(1deg); }
}
.np-bg__blob {
  position: absolute;
  /* 让 left/top 锚定光球几何中心（PNG 渐变亮点在正中），避免整体右下偏移 */
  transform: translate(-50%, -50%);
  /* 径向渐变已预渲染到 PNG 中，无 blur/filter 开销 */
  opacity: 0.9;
  display: block;
  will-change: top, left, transform;
}
/* 环形布局初始位置 + 大幅错开 delay（约动画周期 1/6） */
.np-bg__blob--1 { --base-dur: 45s; width: 45%; height: 45%; top: 15%; left: 15%; animation: blob-float-1 var(--base-dur) ease-in-out infinite; }
.np-bg__blob--2 { --base-dur: 52s; width: 50%; height: 50%; top: 10%; left: 50%; animation: blob-float-2 var(--base-dur) ease-in-out infinite 8s; }
.np-bg__blob--3 { --base-dur: 48s; width: 38%; height: 38%; top: 20%; left: 85%; animation: blob-float-3 var(--base-dur) ease-in-out infinite 16s; }
.np-bg__blob--4 { --base-dur: 55s; width: 42%; height: 42%; top: 80%; left: 85%; animation: blob-float-4 var(--base-dur) ease-in-out infinite 24s; }
.np-bg__blob--5 { --base-dur: 42s; width: 35%; height: 35%; top: 90%; left: 50%; animation: blob-float-5 var(--base-dur) ease-in-out infinite 32s; }
.np-bg__blob--6 { --base-dur: 58s; width: 48%; height: 48%; top: 80%; left: 15%; animation: blob-float-6 var(--base-dur) ease-in-out infinite 40s; }

/* 分层响应：低频能量 → 所有光球缩放 | 中频能量 → 光球 2/5 透明度 | 全频能量 → 光球 1/4 透明度 */
.np-bg__blob--2, .np-bg__blob--5 { opacity: var(--flow-opacity-mid, 0.7); }
.np-bg__blob--1, .np-bg__blob--4 { opacity: var(--flow-opacity-hl, 0.7); }

/* 环形布局：左上→上→右上→右下→下→左下 */
@keyframes blob-float-1 {
  /* 光球1：重心左上(15%,20%)，可到中右 */
  0%, 100% { top: 15%; left: 15%; transform: translate(-50%, -50%) rotate(0deg)   scale(var(--flow-scale, 1)); }
  16%       { top: 30%; left: 40%; transform: translate(-50%, -50%) rotate(58deg)  scale(var(--flow-scale, 1)); }
  33%       { top: 10%; left: 65%; transform: translate(-50%, -50%) rotate(119deg) scale(var(--flow-scale, 1)); }
  50%       { top: 40%; left: 25%; transform: translate(-50%, -50%) rotate(180deg) scale(var(--flow-scale, 1)); }
  66%       { top: 20%; left: 55%; transform: translate(-50%, -50%) rotate(238deg) scale(var(--flow-scale, 1)); }
  83%       { top: 35%; left: 10%; transform: translate(-50%, -50%) rotate(299deg) scale(var(--flow-scale, 1)); }
}
@keyframes blob-float-2 {
  /* 光球2：重心上(50%,10%)，可到左右 */
  0%, 100% { top: 10%; left: 50%; transform: translate(-50%, -50%) rotate(0deg)    scale(var(--flow-scale, 1)); }
  16%       { top: 25%; left: 25%; transform: translate(-50%, -50%) rotate(-58deg)  scale(var(--flow-scale, 1)); }
  33%       { top: 5%; left: 75%; transform: translate(-50%, -50%) rotate(-119deg) scale(var(--flow-scale, 1)); }
  50%       { top: 30%; left: 45%; transform: translate(-50%, -50%) rotate(-180deg) scale(var(--flow-scale, 1)); }
  66%       { top: 15%; left: 60%; transform: translate(-50%, -50%) rotate(-238deg) scale(var(--flow-scale, 1)); }
  83%       { top: 20%; left: 30%; transform: translate(-50%, -50%) rotate(-299deg) scale(var(--flow-scale, 1)); }
}
@keyframes blob-float-3 {
  /* 光球3：重心右上(85%,20%)，可到中左 */
  0%, 100% { top: 20%; left: 85%; transform: translate(-50%, -50%) rotate(0deg)  scale(var(--flow-scale, 1)); }
  20%       { top: 35%; left: 60%; transform: translate(-50%, -50%) rotate(72deg) scale(var(--flow-scale, 1)); }
  40%       { top: 15%; left: 35%; transform: translate(-50%, -50%) rotate(144deg) scale(var(--flow-scale, 1)); }
  60%       { top: 40%; left: 75%; transform: translate(-50%, -50%) rotate(216deg) scale(var(--flow-scale, 1)); }
  80%       { top: 25%; left: 50%; transform: translate(-50%, -50%) rotate(288deg) scale(var(--flow-scale, 1)); }
}
@keyframes blob-float-4 {
  /* 光球4：重心右下(85%,80%)，可到中左 */
  0%, 100% { top: 80%; left: 85%; transform: translate(-50%, -50%) rotate(0deg)    scale(var(--flow-scale, 1)); }
  16%       { top: 65%; left: 60%; transform: translate(-50%, -50%) rotate(-58deg)  scale(var(--flow-scale, 1)); }
  33%       { top: 90%; left: 35%; transform: translate(-50%, -50%) rotate(-119deg) scale(var(--flow-scale, 1)); }
  50%       { top: 60%; left: 75%; transform: translate(-50%, -50%) rotate(-180deg) scale(var(--flow-scale, 1)); }
  66%       { top: 85%; left: 50%; transform: translate(-50%, -50%) rotate(-238deg) scale(var(--flow-scale, 1)); }
  83%       { top: 70%; left: 65%; transform: translate(-50%, -50%) rotate(-299deg) scale(var(--flow-scale, 1)); }
}
@keyframes blob-float-5 {
  /* 光球5：重心下(50%,90%)，可到左右 */
  0%, 100% { top: 90%; left: 50%; transform: translate(-50%, -50%) rotate(0deg)   scale(var(--flow-scale, 1)); }
  20%       { top: 75%; left: 75%; transform: translate(-50%, -50%) rotate(72deg)  scale(var(--flow-scale, 1)); }
  40%       { top: 95%; left: 25%; transform: translate(-50%, -50%) rotate(144deg) scale(var(--flow-scale, 1)); }
  60%       { top: 70%; left: 60%; transform: translate(-50%, -50%) rotate(216deg) scale(var(--flow-scale, 1)); }
  80%       { top: 85%; left: 40%; transform: translate(-50%, -50%) rotate(288deg) scale(var(--flow-scale, 1)); }
}
@keyframes blob-float-6 {
  /* 光球6：重心左下(15%,80%)，可到中右 */
  0%, 100% { top: 80%; left: 15%; transform: translate(-50%, -50%) rotate(0deg)    scale(var(--flow-scale, 1)); }
  16%       { top: 65%; left: 40%; transform: translate(-50%, -50%) rotate(-58deg)  scale(var(--flow-scale, 1)); }
  33%       { top: 85%; left: 65%; transform: translate(-50%, -50%) rotate(-119deg) scale(var(--flow-scale, 1)); }
  50%       { top: 60%; left: 25%; transform: translate(-50%, -50%) rotate(-180deg) scale(var(--flow-scale, 1)); }
  66%       { top: 75%; left: 55%; transform: translate(-50%, -50%) rotate(-238deg) scale(var(--flow-scale, 1)); }
  83%       { top: 70%; left: 35%; transform: translate(-50%, -50%) rotate(-299deg) scale(var(--flow-scale, 1)); }
}


/* 窗口控制器风格关闭按钮 */
.np-close-btn {
  position: fixed;
  top: 0;
  left: 0;
  width: 46px;
  height: 36px;
  border: none;
  background: none;
  color: rgba(255,255,255,0.7);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1002;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
  -webkit-app-region: no-drag;
  pointer-events: auto;
}
.np-close-btn:hover {
  background: rgba(255,255,255,0.15);
  color: #fff;
}

/* 无歌曲提示 */
.np-empty {
  position: relative;
  z-index: 1;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  user-select: none;
}
.np-empty__icon { font-size: 48px; }
.np-empty__text { font-size: var(--fs-lg); font-weight: var(--fw-medium); color: rgba(255,255,255,0.8); }

/* ===== Apple Music 布局 ===== */
.np-layout {
  position: relative;
  z-index: 1;
  flex: 1;
  display: flex;
  width: 100%;
  padding: 0 40px 72px;
  gap: 0;
  overflow: hidden;
  min-height: 0;
}

/* 左半屏：封面 — 占视口左 50%，封面在区域内垂直水平居中 */
.np-layout__cover {
  width: 50%; flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 32px;
  user-select: none;
  position: relative;
  overflow: hidden;
}
.cover-artwork {
  /* 默认方形；加载到封面后按原图比例显示，且不超出最大高度 46vh */
  width: min(clamp(240px, 26vw, 520px), calc(46vh * var(--cover-ratio, 1)));
  aspect-ratio: var(--cover-ratio, 1);
  border-radius: var(--radius-lg);
  overflow: hidden;
  box-shadow: 0 20px 60px rgba(0,0,0,0.5);
  transform: translateZ(0);
  backface-visibility: hidden;
  background: #1a1a1a;
  position: relative;
}
.cover-artwork__img { width: 100%; height: 100%; object-fit: cover; }
.cover-artwork__img--thumb { position: relative; z-index: 0; }
/* 原图加载完成后叠在缩略图之上淡入，兼顾首帧速度与大图清晰度 */
.cover-artwork__img--full {
  position: absolute; inset: 0; z-index: 1;
  opacity: 0; transition: opacity 0.28s var(--ease-standard);
}
.cover-artwork__img--full.is-loaded { opacity: 1; }
.cover-artwork__empty {
  width: 100%; height: 100%;
  background: rgba(255,255,255,0.06);
  display: flex; align-items: center; justify-content: center;
  color: rgba(255,255,255,0.2);
}
/* 右半屏：歌词 — 占视口右 50% */
.np-layout__lyrics {
  width: 50%; padding-left: 32px; padding-right: 32px; flex-shrink: 0;
  overflow: hidden;
  position: relative;
  mask-image: linear-gradient(to bottom, transparent 0%, #000 15%, #000 85%, transparent 100%);
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 15%, #000 85%, transparent 100%);
  /* 歌词顺序切歌动画的单段时长：总时长与封面切歌动画一致（--dur-slower = 0.6s） */
  --lyric-switch-half: calc(var(--dur-slower, 0.6s) / 2);
}
.lyrics-scroll {
  padding: 50vh 0 40vh;
}
/* 布局尺寸变化期间：冻结会改变行高 / 换行位置的过渡，
   让几何立即收敛到终值，避免重新居中时读到过渡中间态。
   颜色、透明度、滤镜等不影响布局的过渡保持不变。 */
.np-layout.is-resizing .lyric-line {
  transition: opacity var(--dur-slower) var(--ease-standard), filter var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard), transform var(--dur-fast) var(--ease-standard);
}
.np-layout.is-resizing .lyric-line__original,
.np-layout.is-resizing .lyric-line__translation {
  transition: color 0.8s var(--ease-standard);
}
/* 拖拽进度条时锁住歌词行 hover：鼠标划过行不触发背景，避免干扰预览引导 */
.lyrics-scroll.is-scrubbing .lyric-line {
  pointer-events: none;
}
.lyric-line {
  text-align: left; padding: 8px 0;
  /* filter 只做短过渡：文字滤镜每帧都要重新栅格化离屏层，
     与活跃行字号放大的 0.8s 完全重叠时会明显抢帧，这里压缩到 0.18s */
  transition: padding 0.8s var(--ease-standard), min-height 0.8s var(--ease-standard), opacity var(--dur-slower) var(--ease-standard), filter var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard), transform var(--dur-fast) var(--ease-standard);
  letter-spacing: 1px; user-select: none;
  min-height: 48px; display: flex; align-items: center;
  cursor: pointer; border-radius: var(--radius-md); position: relative;
  /* 把内容变化（字号/逐字/滤镜）的重排与重绘限制在本行内，
     避免活跃行缩放时整块歌词容器反复失效 */
  contain: layout paint;
}
.lyric-line:hover {
  background: rgba(255,255,255,0.04);
}
/* 进度条拖拽：预览命中的行复用 hover 背景作为视觉引导 */
.lyric-line.scrub-focus {
  background: rgba(255,255,255,0.04);
}
/* 松手后活跃行的一次性高亮渐入（配合 .active 的字号/颜色过渡） */
@keyframes lyric-restore-glow {
  0%   { background: rgba(255,255,255,0);    }
  30%  { background: rgba(255,255,255,0.10); }
  100% { background: rgba(255,255,255,0);    }
}
.lyric-line.restore-glow {
  animation: lyric-restore-glow 900ms cubic-bezier(0.2, 0.9, 0.3, 1.0);
}
.lyric-line:active {
  transform: translateZ(0) scale(0.97) translateY(1px);
  background: rgba(255,255,255,0.08);
}
.lyric-line.has-translation { padding: 6px 0; }
.lyric-line__inner {
  display: flex; flex-direction: column; gap: 4px; width: 100%;
}
.lyric-line__original {
  margin: 0; font-size: var(--lyrics-base-original, 16px); line-height: 1.4;
  font-weight: var(--lyrics-weight, 700); color: rgba(255,255,255,0.25);
  max-width: var(--lyrics-ch-limit);
  /* 防止换行：字距用 em 随字号等比缩放（活跃字号下 1px）；pre-wrap 保留连续空格并允许
     空格处换行（行尾空格悬挂）；关闭字偶距/连字，使逐字行的单字 inline-block 与逐句行
     文本度量一致，同一句在活跃/非活跃与两种渲染模式下断行点完全相同 */
  white-space: pre-wrap;
  letter-spacing: var(--lyrics-letter-spacing, 0.0256em);
  font-kerning: none;
  font-variant-ligatures: none;
  /* max-width 用固定 em，随 font-size 同步缩放，无需单独过渡；
     字重两端取同一变量、不会变化，去掉无意义的 font-weight 过渡 */
  transition: color 0.8s var(--ease-standard), font-size 0.8s var(--ease-standard);
}
.lyric-line__translation {
  margin: 0; font-size: var(--lyrics-base-trans, 10px); line-height: 1.3;
  font-weight: var(--lyrics-weight, 700); color: rgba(255,255,255,0.12);
  max-width: var(--lyrics-trans-ch-limit);
  white-space: pre-wrap;
  letter-spacing: var(--lyrics-trans-letter-spacing, 0.0357em);
  font-kerning: none;
  font-variant-ligatures: none;
  transition: color 0.8s var(--ease-standard), font-size 0.8s var(--ease-standard);
}
/* 对唱：第二位演唱者的行靠右（不分色，仅站位区分） */
.lyric-line--right { text-align: right; }
.lyric-line--right .lyric-line__inner { align-items: flex-end; }

/* 背景人声：次级小字，只在自身时间段出现 */
.lyric-line__bg {
  margin: 0; font-size: calc(var(--lyrics-base-trans, 10px) * 0.95);
  line-height: 1.3; font-weight: var(--lyrics-weight, 700);
  color: rgba(255,255,255,0.26);
  max-width: var(--lyrics-trans-ch-limit);
}
.lyric-line.active .lyric-line__bg { color: rgba(255,255,255,0.42); }
/* 显隐过渡：高度折叠 + 放大回弹 + 模糊收拢（曲线与全局过渡一致） */
.lyric-bg-enter-active, .lyric-bg-leave-active {
  transition: opacity var(--dur-normal) var(--ease-standard), filter var(--dur-normal) var(--ease-standard), transform var(--dur-normal) var(--ease-standard), max-height var(--dur-normal) var(--ease-standard);
  overflow: hidden;
  transform-origin: left top;
}
/* 对唱行靠右：缩放锚点跟随对齐方向，避免文字从左侧“飘”进来 */
.lyric-line--right .lyric-bg-enter-active,
.lyric-line--right .lyric-bg-leave-active { transform-origin: right top; }
.lyric-bg-enter-from, .lyric-bg-leave-to {
  opacity: 0; max-height: 0;
  transform: scale(0.8);
  filter: blur(6px);
}
.lyric-bg-enter-to, .lyric-bg-leave-from {
  opacity: 1; max-height: 3em;
  transform: scale(1);
  filter: blur(0);
}

.lyric-line.active .lyric-line__original {
  color: #fff; font-size: var(--lyrics-active-original, 24px); font-weight: var(--lyrics-weight, 700);
  max-width: var(--lyrics-active-ch-limit);
}
.lyric-line.active .lyric-line__translation {
  color: rgba(255,255,255,0.4); font-size: var(--lyrics-active-trans, 14px);
  max-width: var(--lyrics-trans-active-ch-limit);
}
/* 逐字歌词：走普通行内文本流（词尾空格已拆到词组外，作为普通文本节点参与断行），
   不再用 inline-flex——flex 会把词尾空格计入行宽，导致逐字行比逐句行少容纳一个词 */
.lyric-line__original.word-level {
  display: block;
  white-space: pre-wrap;
}

/* 词分组：拉丁词为不可断的整体（nowrap），CJK 单字组之间自然可断；
   单词不可断由格式层把 CJK 字符拆成独立单字组实现（每字一组） */
.word-group {
  display: inline;
  white-space: nowrap;
}

.word-seg {
  display: inline-block;
  color: rgba(255,255,255,0.25);
  transition: color 0.8s var(--ease-standard), transform 0.04s linear;
}
.lyric-line.active .word-seg {
  color: rgba(255,255,255,0.35);
}
/* 卡拉OK：::before 白色文字叠加在暗色文字上，clip-path 从左侧逐渐露出已唱部分 */
.word-seg--singing {
  position: relative;
  color: rgba(255,255,255,0.35);
}
.word-seg--singing::before {
  content: attr(data-word);
  position: absolute;
  left: 0;
  top: 0;
  color: #fff;
  width: calc(var(--word-pct, 0) * 1%);
  overflow: hidden;
  -webkit-mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - 8px), transparent 100%);
  mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - 8px), transparent 100%);
  pointer-events: none;
  white-space: pre;
}
.word-seg--sung {
  color: #fff !important;
  transition: color 0s, transform 0.04s linear;
}
/* 背景人声逐字：整体弱于主歌词，唱过部分提亮但不抢主句 */
.lyric-line__bg .bg-seg {
  position: relative;
  display: inline-block;
  white-space: pre;
  color: rgba(255,255,255,0.2) !important;
  transition: color 0.8s var(--ease-standard), transform 0.04s linear;
}
.lyric-line__bg .bg-seg.word-seg--singing { color: rgba(255,255,255,0.32) !important; }
.lyric-line__bg .bg-seg.word-seg--singing::before { color: rgba(255,255,255,0.78); }
/* 唱完必须与叠加层同亮度且瞬时切换，否则会出现“先变暗再缓慢变亮”的闪烁 */
.lyric-line__bg .bg-seg.word-seg--sung {
  color: rgba(255,255,255,0.78) !important;
  transition: color 0s, transform 0.04s linear;
}
.lyrics-padding { height: 30vh; }

.lyrics-empty-state {
  height: 100%; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 12px; user-select: none;
}
.lyrics-empty-state__icon { font-size: 48px; margin-bottom: 8px; }
.lyrics-empty-state__text { font-size: var(--fs-lg); font-weight: var(--fw-medium); color: rgba(255,255,255,0.8); }

/* 空区长间隔提示：独立行（仅三点，无文字）；不挂 lyric-line，无 hover/指针交互 */
.upcoming-hint-line {
  padding: 8px 0;
  max-height: calc(var(--lyrics-active-original, 24px) * 1.4 + 16px);
  overflow: hidden;
  display: flex;
  align-items: center;
  pointer-events: none;
  user-select: none;
  /* 高度过渡：句中空区后插入时由 --enter 展开；
     切歌时三点随歌词块首帧直接以最终高度出现（不挂 --enter），
     避免切歌重活阻塞首帧时动画被跳帧压缩成瞬间让位 */
  transition: max-height var(--dur-normal) var(--ease-standard), padding-top var(--dur-normal) var(--ease-standard), padding-bottom var(--dur-normal) var(--ease-standard), opacity var(--dur-normal) var(--ease-standard), filter var(--dur-normal) var(--ease-standard), transform var(--dur-normal) var(--ease-standard);
}
/* 下一句为对唱第二位（右对齐行）时三点也靠右；
   右侧留给最后一个点放大（7px → 16.1px）的空间，避免 overflow:hidden 裁切 */
.upcoming-hint-line--right {
  justify-content: flex-end;
  padding-right: 10px;
}
/* 入场起始态：以 0 高度 + 模糊收拢挂载，下一帧撤掉该类触发高度过渡 */
.upcoming-hint-line--enter {
  max-height: 0;
  padding-top: 0;
  padding-bottom: 0;
  opacity: 0;
  filter: blur(6px);
  transform: scale(0.92);
}
/* 离场：0.25s 平滑收起（下方行连续上滑）。
   缓动与滚动动画一致（B1 同步滚动），点行高度同步收缩，
   使折叠高度随时间线性变化，与滚动位移合成一条连续运动 */
.upcoming-hint-line--leaving {
  max-height: 0;
  padding-top: 0;
  padding-bottom: 0;
  transition: max-height var(--dur-normal) var(--ease-standard), padding-top var(--dur-normal) var(--ease-standard), padding-bottom var(--dur-normal) var(--ease-standard);
}
.upcoming-hint-line--leaving .upcoming-hint-dots {
  height: 0;
  transition: height var(--dur-normal) var(--ease-standard);
}
.upcoming-hint-dots {
  margin: 0;
  /* 与正在播放行的原词行同高（仅原词行，不含翻译行），并随歌词字号设置缩放 */
  height: calc(var(--lyrics-active-original, 24px) * 1.4);
  display: inline-flex;
  align-items: center;
  gap: 16px;
  /* 点最大尺寸 = 7px × DOT_MAX_SCALE(2.3)，以大尺寸渲染保证放大后边缘清晰 */
  --dot-max-px: 16.1px;
}
/* 更大的点 + 倒计时缩放（随起播逼近依次变大）。
   外层固定 7px：负责逐个弹出入场与淡出（中心收缩）；
   内层 __scale 用 transform scale 生长：GPU 合成、亚像素平滑，
   原点居左 → 只向右生长，不越界、无裁切，不再有 px 步进卡顿 */
.upcoming-hint-dot {
  width: 7px;
  height: 7px;
  position: relative;
  border-radius: 50%;
  corner-shape: round;
  /* 入场：三个点逐个弹出放大（backwards 保证延迟期内不可见，结束后交给倒计时缩放） */
  animation: upcoming-dot-in 0.35s cubic-bezier(0.2, 0.9, 0.3, 1.0) backwards;
}
.upcoming-hint-dot__scale {
  position: absolute;
  left: 0;
  top: 50%;
  width: var(--dot-max-px);
  height: var(--dot-max-px);
  /* 垂直居中：原点位于自身中心（left center），放大时只向右生长 */
  margin-top: calc(var(--dot-max-px) / -2);
  border-radius: 50%;
  corner-shape: round;
  background: rgba(255,255,255,0.65);
  /* --dot-scale 已归一化为 1/2.3 → 1：全分辨率渲染后向下缩放，任意尺寸都清晰；
     rAF 按帧更新，无 transition，避免 250ms 节拍追赶造成顿挫 */
  transform: scale(var(--dot-scale, 0.4348));
  transform-origin: left center;
  will-change: transform;
}
.upcoming-hint-dot:nth-child(2) { animation-delay: 0.18s; }
.upcoming-hint-dot:nth-child(3) { animation-delay: 0.36s; }
/* 右对齐行：入场弹出的顺序也镜像，最右侧的点先出现 */
.upcoming-hint-line--right .upcoming-hint-dot:nth-child(1) { animation-delay: 0.36s; }
.upcoming-hint-line--right .upcoming-hint-dot:nth-child(2) { animation-delay: 0.18s; }
.upcoming-hint-line--right .upcoming-hint-dot:nth-child(3) { animation-delay: 0s; }
@keyframes upcoming-dot-in {
  from { transform: scale(0); opacity: 0; }
  to { transform: scale(1); opacity: 1; }
}
/* 起播前依次模糊消失（dot3→dot2→dot1），每个淡出 1 秒，
   左边第一个点在下句开始瞬间完全消失 */
.upcoming-hint-dot--fade {
  opacity: 0;
  filter: blur(6px);
  transform: scale(0.4);
  transform-origin: center;
  transition: opacity 1s var(--ease-standard), filter 1s var(--ease-standard), transform 1s var(--ease-standard);
}

/* ===== 面板开闭过渡动画：从底部连贯上滑 + 从底栏宽度横向展开至整窗 ===== */
.panel-slide-enter-active {
  /* 横向 0.5s 与底栏 margin-left 伸展同曲线同长度，保证两者左缘全程对齐 */
  transition: transform var(--dur-slower) var(--ease-standard), clip-path var(--dur-page) var(--ease-standard);
  will-change: transform, clip-path;
}

.panel-slide-enter-from {
  transform: translateY(100%);
  clip-path: inset(0 0 0 var(--np-inset-left, 0px));
}

.panel-slide-leave-active {
  transition: transform var(--dur-slower) var(--ease-standard), clip-path var(--dur-page) var(--ease-standard);
  will-change: transform, clip-path;
}

.panel-slide-leave-to {
  transform: translateY(calc(100% - 72px));
  clip-path: inset(0 0 0 var(--np-inset-left, 0px));
}

/* 关闭按钮显隐动画 — 与面板滑入/滑出同步 */
.np-close-btn-fade-enter-active {
  transition: opacity var(--dur-slow) var(--ease-standard) 0.3s, transform var(--dur-slow) var(--ease-standard) 0.3s;
}
.np-close-btn-fade-enter-from {
  opacity: 0;
  transform: translateY(-10px);
}
.np-close-btn-fade-leave-active {
  transition: opacity var(--dur-normal) var(--ease-standard), transform var(--dur-normal) var(--ease-standard);
}
.np-close-btn-fade-leave-to {
  opacity: 0;
  transform: translateY(-10px);
}

/* ===== 切歌动画：背景叠化（叠化 = 出入同步同速，零黑底穿透） ===== */
.bg-fade-enter-active,
.bg-fade-leave-active {
  transition: opacity var(--dur-slower) var(--ease-standard);
  position: absolute;
  top: -10%;
  left: -10%;
  width: 120%;
  height: 120%;
}
.bg-fade-enter-active { z-index: 1; }
.bg-fade-leave-active { z-index: 0; }
.bg-fade-enter-from { opacity: 0; }
.bg-fade-leave-to { opacity: 0; }

/* ===== 切歌动画：封面 — 与歌曲信息位移动画时长/曲线一致 ===== */
/* 出入同时执行：新封面(enter)在上，旧封面(leave)在下 */
.cover-next-leave-active,
.cover-prev-leave-active {
  position: absolute;
  inset: 0;
  margin: auto;
  z-index: 0;
}
.cover-next-enter-active,
.cover-prev-enter-active {
  position: relative;
  z-index: 1;
}

/* 下一曲：i-旧封面以顶部中心为锚点缩小渐隐  ii-新封面以底部中心为锚点从最小值放大渐显 */
.cover-next-enter-active,
.cover-next-leave-active {
  transition: transform var(--dur-slower) var(--ease-standard), opacity var(--dur-slower) var(--ease-standard);
}
/* transform-origin 必须在 -active 上才能贯穿整个动画，-from/-to 只在首尾瞬间存在 */
.cover-next-leave-active { transform-origin: top center; }
.cover-next-leave-to   { transform: scale(0.65); opacity: 0; }
 .cover-next-enter-active { transform-origin: bottom center; }
 .cover-next-enter-from   { transform: scale(0.65); opacity: 0; }

/* 上一曲：i-旧封面以底部中心为锚点缩小渐隐  ii-新封面以顶部中心为锚点从最小值放大渐显 */
.cover-prev-enter-active,
.cover-prev-leave-active {
  transition: transform var(--dur-slower) var(--ease-standard), opacity var(--dur-slower) var(--ease-standard);
}
.cover-prev-leave-active { transform-origin: bottom center; }
.cover-prev-leave-to   { transform: scale(0.65); opacity: 0; }
 .cover-prev-enter-active { transform-origin: top center; }
 .cover-prev-enter-from   { transform: scale(0.65); opacity: 0; }

/* 无动画（初始状态） */
.cover-none-enter-active,
.cover-none-leave-active {
  transition: none;
}

/* 极速连切：隐藏旧封面的离场层，避免多个封面叠在一起；
   当前项以 cover-none 立即显示，连切期间封面始终即时跟随当前曲目 */
.np-layout__cover.is-rapid-cover .cover-next-leave-active,
.np-layout__cover.is-rapid-cover .cover-prev-leave-active {
  display: none;
}

/* ===== 歌词切歌过渡动画：旧歌词先淡出，新歌词再淡入（有先后，不交叉） =====
   每段 0.3s（--dur-slower 0.6s 的一半），总时长 0.6s，与封面切歌动画一致 */
.lyrics-next-leave-active,
.lyrics-prev-leave-active {
  transition: opacity var(--lyric-switch-half) var(--ease-standard), filter var(--lyric-switch-half) var(--ease-standard);
  position: absolute;
  top: 0;
  width: 100%;
  z-index: 0;
}
.lyrics-next-enter-active,
.lyrics-prev-enter-active {
  /* 由 Vue mode="out-in" 保证先淡出旧歌词，再淡入新歌词 */
  transition: opacity var(--lyric-switch-half) var(--ease-standard), filter var(--lyric-switch-half) var(--ease-standard);
  position: relative;
  z-index: 1;
}
/* 切歌：旧歌词渐隐+变模糊 → 完全离场后，新歌词从模糊渐显（不位移，避免与滚动 transform 冲突） */
.lyrics-next-enter-from { opacity: 0; filter: blur(10px); }
.lyrics-next-leave-to   { opacity: 0; filter: blur(10px); }
.lyrics-prev-enter-from { opacity: 0; filter: blur(10px); }
.lyrics-prev-leave-to   { opacity: 0; filter: blur(10px); }
/* 无动画（初始状态） */
.lyrics-none-enter-active,
.lyrics-none-leave-active {
  transition: none;
}
</style>
