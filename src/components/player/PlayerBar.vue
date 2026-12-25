<template>
  <div ref="barRef" class="player-bar" :class="{ 'cover-hidden': panelOpen, 'text-shifted': textShifted, 'panel-active': panelFading, immersive }">
    <!-- 顶部进度条（全宽） -->
    <div class="progress-top" ref="progressRef"
         @mousedown="onProgressMouseDown"
         @mousemove="onProgressHover"
         @contextmenu.prevent="onProgressContextMenu"
         @mouseenter="progressHovered = true" @mouseleave="progressHovered = false">
      <div class="progress-top__bg" :style="{ width: displayProgress + '%' }"></div>
      <div class="progress-top__time progress-top__time--current" v-show="progressHovered">
        {{ formatDuration(displayCurrentTime) }}
      </div>
      <div class="progress-top__time progress-top__time--total" v-show="progressHovered">
        {{ formatDuration(duration) }}
      </div>
    </div>
    <!-- 悬停/拖拽进度条：在鼠标横向位置上方显示该处对应的时间 -->
    <div v-if="(progressHovered || isDraggingProgress) && duration > 0"
         class="progress-tip" :style="{ left: tipLeft }">
      {{ formatDuration(hoverTime) }}
    </div>

    <div class="player-bar__inner">
      <!-- 左侧：封面 + 歌名歌手 -->
      <div class="player-bar__left" ref="leftRef" :style="{ '--center-shift-x': centerShiftX + 'px' }" v-ripple @click="toggleNowPlaying" @contextmenu.prevent="onInfoContextMenu" title="点击查看歌词">
        <div class="now-playing" :class="{ 'is-rapid-cover': coverRapid }">
          <Transition :name="coverAnimName">
            <img v-if="currentTrack?.cover" :key="currentTrack?.path" :src="coverThumbSrc" class="cover" ref="coverRef" :style="coverStyle" @load="onCoverLoad" />
            <div v-else :key="'empty'" class="cover cover--empty" ref="coverRef">
              <el-icon size="22"><Headset /></el-icon>
            </div>
          </Transition>
          <Transition :name="infoAnimName">
            <div class="info" :key="currentTrack?.path">
              <div class="info__title">{{ currentTrack?.title || '未选择歌曲' }}</div>
              <div class="info__artist">{{ currentTrack?.artist || '' }}</div>
            </div>
          </Transition>
        </div>
      </div>

      <!-- 中间：控制按钮（hover 可见） -->
      <div class="player-bar__center">
        <div class="controls">
            <button class="ctrl-btn" :class="{ active: playMode !== 'sequential' }" v-ripple @click="player.togglePlayMode" :title="playModeLabel">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                <template v-if="playMode === 'sequential'">
                  <path d="M2 3h2v10H2V3zm4 0h8v2H6V3zm0 4h6v2H6V7zm0 4h8v2H6v-2z"/>
                </template>
                <template v-else-if="playMode === 'repeat-one'">
                  <path d="M8 2a6 6 0 100 12A6 6 0 008 2zM6.5 9.5V7h2v2.5h1.5V7a1 1 0 00-1-1h-2a1 1 0 00-1 1v2.5h.5zm1.5 1a.75.75 0 110-1.5.75.75 0 010 1.5z"/>
                </template>
                <template v-else-if="playMode === 'shuffle'">
                  <path d="M11 2l3 3-3 3V6H8.5C7.12 6 6 7.12 6 8.5V9H5v-.5C5 6.57 6.57 5 8.5 5H11V2zM5 14l-3-3 3-3v2h2.5c.68 0 1.3-.19 1.83-.52L7.66 8.17A4.48 4.48 0 007.5 8C6.57 7.19 5.34 7 4.5 7H3v1h1.5c.69 0 1.67.07 2.33.62.28.23.5.5.5.88 0 .38-.22.65-.5.88C6.17 10.93 5.19 11 4.5 11H3v1h1.5c.84 0 2.07-.19 2.83-.83A3.5 3.5 0 009.5 10H11v2z"/>
                </template>
                <template v-else>
                  <path d="M2 12l2-2 2 2 1-1-2-2 2-2-1-1-2 2-2-2-1 1 2 2-2 2 1 1zm6-6h6v2H8V6zm0 4h4v2H8v-2z"/>
                </template>
              </svg>
            </button>
            <button class="ctrl-btn" :disabled="!hasPrev" v-ripple @click="player.prev">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/>
              </svg>
            </button>
            <button class="ctrl-btn ctrl-btn--play" v-ripple @click="player.togglePlay">
              <svg v-if="isPlaying" width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
                <path d="M6 4h4v16H6V4zm8 0h4v16h-4V4z"/>
              </svg>
              <svg v-else width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
                <path d="M8 5v14l11-7z"/>
              </svg>
            </button>
            <button class="ctrl-btn" :disabled="!hasNext" v-ripple @click="player.next">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                <path d="M16 18h2V6h-2zm-11-7l8.5 6V6z"/>
              </svg>
            </button>
            <button class="ctrl-btn" :class="{ active: showQueue }" v-ripple @click="showQueue = !showQueue" title="播放列表">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                <path d="M15 6H3v2h12V6zm0 4H3v2h12v-2zM3 14h8v2H3v-2zm10 0h8v6h-8v-6zm2 2h4v2h-4v-2z"/>
              </svg>
            </button>
            <button class="ctrl-btn" :class="{ active: showDesktopLyrics }" v-ripple @click="player.toggleDesktopLyrics" :title="showDesktopLyrics ? '关闭桌面歌词' : '打开桌面歌词'">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                <path d="M15 6H3v2h12V6zm0 4H3v2h12v-2zM3 14h8v2H3v-2zm10 0h2v2h-2v-2zm4-4h2v8h-2v-8z"/>
              </svg>
            </button>
          </div>
      </div>

      <!-- 右侧：更多设置 + 音量按钮 + 弹出面板（hover 可见） -->
      <div class="player-bar__right">
        <!-- 更多：播放界面设置（右键菜单同款材质与动画，多列布局） -->
        <div class="more-area" ref="moreAreaRef">
          <button class="ctrl-btn" :class="{ active: showMore }" v-ripple @click="toggleMore"
                  :title="showMore ? '收起播放界面设置' : '播放界面设置'">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M4 6.5h8v1.8H4V6.5zm12 0h4v1.8h-4V6.5zM4 11.1h4v1.8H4v-1.8zm8 0h8v1.8h-8v-1.8zM4 15.7h10v1.8H4v-1.8zm14 0h2v1.8h-2v-1.8z"/>
              <circle cx="14" cy="7.4" r="2.1"/><circle cx="10" cy="12" r="2.1"/><circle cx="16" cy="16.6" r="2.1"/>
            </svg>
          </button>

          <transition name="ctx-menu-blur">
            <div v-if="showMore" class="more-pop" @click.stop>
              <div class="more-pop__head">
                <span class="more-pop__title">播放界面</span>
                <span class="more-pop__hint">改动即时生效</span>
              </div>

              <div class="more-pop__grid">
                <!-- 歌词排版 -->
                <section class="more-group">
                  <h4 class="more-group__title">歌词排版</h4>
                  <div class="more-item">
                    <div class="more-item__head"><span>歌词字号</span><em>{{ settingsStore.lyricsFontSize }} px</em></div>
                    <el-slider v-model="settingsStore.lyricsFontSize" :min="12" :max="60" :step="1" @change="saveNow" />
                  </div>
                  <div class="more-item">
                    <div class="more-item__head"><span>歌词字重</span><em>{{ settingsStore.lyricsFontWeight }}</em></div>
                    <el-slider v-model="settingsStore.lyricsFontWeight" :min="250" :max="900" :step="50" @change="saveNow" />
                  </div>
                  <div class="more-item">
                    <div class="more-item__head"><span>翻译词比例</span><em>{{ settingsStore.lyricsTransScale }}%</em></div>
                    <el-slider v-model="settingsStore.lyricsTransScale" :min="50" :max="100" :step="5" @change="saveNow" />
                  </div>
                  <div class="more-item">
                    <div class="more-item__head"><span>活跃行放大</span><em>{{ settingsStore.lyricsActiveScale }}%</em></div>
                    <el-slider v-model="settingsStore.lyricsActiveScale" :min="100" :max="130" :step="5" @change="saveNow" />
                  </div>
                </section>

                <!-- 歌词动画 -->
                <section class="more-group">
                  <h4 class="more-group__title">歌词动画</h4>
                  <label class="more-switch">
                    <span>逐字上浮</span>
                    <el-switch v-model="settingsStore.enableWordLift" size="small" @change="saveNow" />
                  </label>
                  <label class="more-switch">
                    <span>多米诺滚动</span>
                    <el-switch v-model="settingsStore.enableDominoScroll" size="small" @change="saveNow" />
                  </label>
                  <label class="more-switch">
                    <span>歌词行模糊</span>
                    <el-switch v-model="settingsStore.enableLyricsBlur" size="small" @change="saveNow" />
                  </label>
                  <label class="more-switch">
                    <span>动态流光背景</span>
                    <el-switch v-model="settingsStore.enableDynamicBg" size="small" @change="saveNow" />
                  </label>
                  <div v-if="settingsStore.enableDynamicBg" class="more-item">
                    <div class="more-item__head"><span>流光样式</span></div>
                    <div class="more-chips">
                      <button v-ripple v-for="s in dynamicBgStyleOptions" :key="s.value" class="more-chip"
                              :class="{ active: settingsStore.dynamicBgStyle === s.value }"
                              @click="settingsStore.dynamicBgStyle = s.value">{{ s.label }}</button>
                    </div>
                  </div>
                  <label class="more-switch">
                    <span>音频律动</span>
                    <el-switch v-model="settingsStore.enableAudioRhythm" size="small" @change="saveNow" />
                  </label>
                </section>

                <!-- 显示与画质 -->
                <section class="more-group">
                  <h4 class="more-group__title">显示与画质</h4>
                  <label class="more-switch more-switch--accent">
                    <span>显示翻译行</span>
                    <el-switch v-model="settingsStore.showLyricsTranslation" size="small" @change="saveNow" />
                  </label>
                  <div class="more-item">
                    <div class="more-item__head"><span>画质档位</span></div>
                    <div class="more-chips">
                      <button v-ripple v-for="q in qualityOptions" :key="q.value" class="more-chip"
                              :class="{ active: settingsStore.qualityPreset === q.value }"
                              @click="setQuality(q.value)">{{ q.label }}</button>
                    </div>
                  </div>
                  <button v-ripple class="more-reset" @click="resetLyrics">恢复歌词默认</button>
                </section>
              </div>
            </div>
          </transition>
        </div>

        <div class="volume-area">
            <div class="volume-btn" v-ripple @click="toggleVolumePop" @wheel.prevent="onVolumeWheel" ref="volumeBtnRef" title="滚轮调节音量">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                <template v-if="isMuted || volume === 0">
                  <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0014 8.5v7a4.47 4.47 0 002.5-3.5zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/>
                  <line x1="2" y1="2" x2="22" y2="22" stroke="currentColor" stroke-width="2"/>
                </template>
                <template v-else-if="volume < 0.5">
                  <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0014 8.5v7a4.47 4.47 0 002.5-3.5z"/>
                </template>
                <template v-else>
                  <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0014 8.5v7a4.47 4.47 0 002.5-3.5zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/>
                </template>
              </svg>
              <span class="volume-btn__text">{{ Math.round(volume * 100) }}</span>
            </div>

            <!-- 音量弹出面板 -->
            <transition name="volume-pop">
              <div v-if="showVolumePop" class="volume-pop" @click.stop>
                <div class="volume-pop__slider" :class="{ dragging: isDraggingVolume }" ref="volumeRef" @mousedown="onVolumeMouseDown">
                  <div class="volume-pop__track">
                    <div class="volume-pop__fill" :style="{ transform: 'scaleY(' + displayVolume + ')' }"></div>
                    <div class="volume-pop__thumb" :style="{ bottom: (displayVolume * 100) + '%' }"></div>
                  </div>
                </div>
                <p class="volume-pop__val">{{ Math.round(volume * 100) }}%</p>
              </div>
            </transition>
          </div>
      </div>
    </div>

    <!-- 播放列表侧边抽屉 -->
    <QueuePanel :visible="showQueue" @close="showQueue = false" />
    <ContextMenu
      :visible="ctxMenu.visible"
      :x="ctxMenu.x"
      :y="ctxMenu.y"
      :items="playerBarMenuItems"
      :submenu="ctxMenu.submenu"
      :animated="true"
      @close="hideContextMenu"
      @action="onCtxAction"
      @sub-action="onSubAction"
      @hover-submenu="openArtistSubmenu"
    />
  </div>
</template>

<script setup>
import { ref, computed, inject, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { usePlayerStore, PLAY_MODES } from '@/stores/player'
import { useSettingsStore } from '@/stores/settings'
import { coverThumbUrl } from '@/config/api'
import { formatDuration } from '@/utils/format'
import QueuePanel from '@/components/player/QueuePanel.vue'
import ContextMenu from '@/components/music/ContextMenu.vue'
import { useTrackList } from '@/composables/useTrackList'
import { closeOverlays } from '@/utils/overlays'

const props = defineProps({
  panelOpen: { type: Boolean, default: false },
  panelFading: { type: Boolean, default: false },
  textShifted: { type: Boolean, default: false },
  immersive: { type: Boolean, default: false }
})
const toggleNowPlaying = inject('toggleNowPlaying')
const player = usePlayerStore()
const settingsStore = useSettingsStore()
const router = useRouter()
const { currentTrack, isPlaying, currentTime, duration, volume, isMuted,
        playMode, progress, queue, hasNext, hasPrev, showDesktopLyrics, songChangeDirection } = storeToRefs(player)

const progressHovered = ref(false)
const showQueue = ref(false)
const barRef = ref(null)
const leftRef = ref(null)
const centerShiftX = ref(0)

// ==================== 封面比例（原图固有比例，48px 包络内 contain） ====================
// 不做黑边检测/开窗/裁剪——封面按原始比例完整显示（暗色设计也是内容的一部分）
const coverRatio = ref(1)
function onCoverLoad(e) {
  const img = e.target
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    coverRatio.value = img.naturalWidth / img.naturalHeight
  }
}
const coverStyle = computed(() => ({ '--cover-ratio': coverRatio.value }))

function updateCenterShift() {
  if (!props.immersive || !barRef.value || !leftRef.value) {
    centerShiftX.value = 0
    return
  }
  const barRect = barRef.value.getBoundingClientRect()
  const leftRect = leftRef.value.getBoundingClientRect()
  const shift = (barRect.width / 2) - (leftRect.left - barRect.left) - (leftRect.width / 2)
  centerShiftX.value = shift
}

watch(() => props.immersive, async () => {
  await nextTick()
  updateCenterShift()
})

onMounted(() => {
  window.addEventListener('resize', updateCenterShift)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', updateCenterShift)
})
const showVolumePop = ref(false)

// ==================== 更多：播放界面设置面板 ====================
const showMore = ref(false)
const moreAreaRef = ref(null)
const qualityOptions = [
  { value: 'high', label: '高' },
  { value: 'medium', label: '中' },
  { value: 'low', label: '低' }
]
const dynamicBgStyleOptions = [
  { value: 'blobs', label: '经典光球' },
  { value: 'aurora', label: '双色晕' }
]

function saveNow() {
  settingsStore.saveSettings()
}

function toggleMore() {
  showMore.value = !showMore.value
  if (showMore.value) showVolumePop.value = false
}

function toggleVolumePop() {
  showVolumePop.value = !showVolumePop.value
  if (showVolumePop.value) showMore.value = false
}

function setQuality(preset) {
  settingsStore.applyQualityPreset(preset)
}

function resetLyrics() {
  settingsStore.resetLyricsDefaults()
}

// 其它浮层打开时收起本面板，避免两层浮层叠在一起
watch(showQueue, (open) => { if (open) showMore.value = false })
watch(() => props.panelOpen, (open) => { if (open) showMore.value = false })

// 点击面板外部收起；Esc 同样收起
function onMoreOutside(e) {
  if (!showMore.value) return
  if (moreAreaRef.value && !moreAreaRef.value.contains(e.target)) showMore.value = false
}
function onMoreEsc(e) {
  if (e.key === 'Escape' && showMore.value) showMore.value = false
}
onMounted(() => {
  document.addEventListener('mousedown', onMoreOutside)
  document.addEventListener('keydown', onMoreEsc)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onMoreOutside)
  document.removeEventListener('keydown', onMoreEsc)
})
const progressRef = ref(null)
const volumeRef = ref(null)
const volumeBtnRef = ref(null)
const coverRef = ref(null)

// 歌曲信息滚动动画方向
const infoAnimDir = ref(null)
const infoAnimName = computed(() => {
  if (!infoAnimDir.value) return 'info-none'
  return `info-${infoAnimDir.value}`
})
// 封面切换动画方向（与全屏歌词页一致）
const coverAnimDir = ref(null)
const coverAnimName = computed(() => {
  if (!coverAnimDir.value) return 'cover-none'
  return `cover-${coverAnimDir.value}`
})
const coverThumbSrc = computed(() => coverThumbUrl(currentTrack.value?.cover))

// 快速/极速连切：切歌间隔小于阈值时不做切歌动画，避免每个新封面都从 opacity:0 重新淡入、
// 旧封面离场层叠多层，导致连切期间封面看起来“一直加载不出来”
const RAPID_SWITCH_GAP_MS = 380
const RAPID_SETTLE_MS = 650
const coverRapid = ref(false)
let _lastTrackSwitchAt = 0
let _rapidSettleTimer = null
let _animTimer = null
let _lastSwitchWasRapid = false

function markTrackSwitchRapid() {
  const now = performance.now()
  const rapid = _lastTrackSwitchAt > 0 && now - _lastTrackSwitchAt < RAPID_SWITCH_GAP_MS
  _lastTrackSwitchAt = now
  _lastSwitchWasRapid = rapid
  if (!rapid) return
  coverRapid.value = true
  if (_rapidSettleTimer) clearTimeout(_rapidSettleTimer)
  _rapidSettleTimer = setTimeout(() => {
    _rapidSettleTimer = null
    coverRapid.value = false
  }, RAPID_SETTLE_MS)
  if (_animTimer) { clearTimeout(_animTimer); _animTimer = null }
  infoAnimDir.value = null
  coverAnimDir.value = null
  if (player.songChangeDirection) player.songChangeDirection = null
}

watch(() => currentTrack.value?.path, markTrackSwitchRapid)

watch(songChangeDirection, (dir) => {
  if (!dir) return
  if (_lastSwitchWasRapid || coverRapid.value) {
    infoAnimDir.value = null
    coverAnimDir.value = null
    return
  }
  infoAnimDir.value = dir
  coverAnimDir.value = dir
  if (_animTimer) clearTimeout(_animTimer)
  _animTimer = setTimeout(() => {
    _animTimer = null
    infoAnimDir.value = null
    coverAnimDir.value = null
  }, 650)
})
onBeforeUnmount(() => {
  if (_rapidSettleTimer) clearTimeout(_rapidSettleTimer)
  if (_animTimer) clearTimeout(_animTimer)
})

defineExpose({ coverEl: coverRef, showQueue, closeQueue: () => { showQueue.value = false } })

// 左下播放信息右键菜单（复用主列表交互，跳转后统一收回浮层）
const { ctxMenu, showContextMenu, hideContextMenu, openArtistSubmenu, createCtxHandler, createSubActionHandler, showAddPlaylistDialog } = useTrackList()
const ctxHandler = createCtxHandler(player, router)
const subActionHandler = createSubActionHandler(router)
const playerBarMenuItems = computed(() => {
  const names = (ctxMenu.value.track?.artist || '').split('/').map(s => s.trim()).filter(Boolean)
  const t = ctxMenu.value.track
  const items = [
    { label: '添加到歌单', action: 'addToPlaylist' },
    '-',
    { label: '跳转到专辑', action: 'goAlbum' },
    { label: '跳转到艺术家', action: 'goArtist', hasSubmenu: names.length > 1 },
  ]
  // 相似推荐：需歌曲在库内有 ID
  if (t && t.id != null) {
    items.push({ label: '相似推荐', action: 'goSimilar' })
  }
  items.push('-', { label: '音轨信息', action: 'trackInfo' })
  return items
})
function onInfoContextMenu(e) {
  if (currentTrack.value) showContextMenu(e, currentTrack.value)
}
function onCtxAction(action) {
  const result = ctxHandler(action)
  if (result === 'navigate') {
    closeOverlays()
    return
  }
  if (result === 'submenu') return
  if (action === 'addToPlaylist') showAddPlaylistDialog(ctxMenu.value.track)
}
function onSubAction(item) {
  subActionHandler(item)
  closeOverlays()
}

// 拖拽中的本地即时视觉值
const isDraggingProgress = ref(false)
const isDraggingVolume = ref(false)
const dragProgress = ref(0)
const dragVolume = ref(0.7)

// 拖拽时用本地值即时响应，否则用 store 值
const displayProgress = computed(() => isDraggingProgress.value ? dragProgress.value : progress.value)
const displayVolume = computed(() => isDraggingVolume.value ? dragVolume.value : volume.value)

// 拖拽时显示拖拽位置对应的时间
const displayCurrentTime = computed(() => {
  if (isDraggingProgress.value && duration.value > 0) {
    return (dragProgress.value / 100) * duration.value
  }
  return currentTime.value
})

// 悬停/拖拽时的鼠标横向百分比与对应时间，用于进度气泡
const hoverPercent = ref(0)
const hoverTime = computed(() => duration.value > 0 ? (hoverPercent.value / 100) * duration.value : 0)
// 气泡中心跟随鼠标，两端各留 34px 保证不越出窗口
const tipLeft = computed(() => `clamp(34px, ${hoverPercent.value}%, calc(100% - 34px))`)

const playModeLabel = computed(() =>
  PLAY_MODES.find(m => m.key === playMode.value)?.label || '顺序播放'
)

// 点击外部关闭音量弹窗
function handleClickOutside(e) {
  if (volumeBtnRef.value && !volumeBtnRef.value.contains(e.target) && volumeRef.value && !volumeRef.value.contains(e.target)) {
    showVolumePop.value = false
  }
}
watch(showVolumePop, (val) => {
  if (val) {
    document.addEventListener('click', handleClickOutside)
  } else {
    document.removeEventListener('click', handleClickOutside)
  }
})

// ===== 进度条拖拽（本地即时视觉） =====
function calcProgress(e) {
  const rect = progressRef.value.getBoundingClientRect()
  return Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100))
}

function onProgressHover(e) {
  hoverPercent.value = calcProgress(e)
}

// 右键单击进度条：从头播放
function onProgressContextMenu() {
  dragProgress.value = 0
  hoverPercent.value = 0
  player.seek(0)
  player.resume()
}

// 区分单击与拖拽：移动超过 3px 才算拖拽，单击沿用原有 seek 动画体系
let _progressDownX = 0
let _progressMoved = false

function onProgressMouseDown(e) {
  if (e.button !== 0) return
  _progressDownX = e.clientX
  _progressMoved = false
  isDraggingProgress.value = true
  dragProgress.value = calcProgress(e)
  hoverPercent.value = dragProgress.value
  document.addEventListener('mousemove', onProgressDrag)
  document.addEventListener('mouseup', onProgressMouseUp)
}

function onProgressDrag(e) {
  // 抖动容差：未超过 3px 不进入拖拽预览，保持单击语义
  if (!_progressMoved && Math.abs(e.clientX - _progressDownX) < 3) return
  _progressMoved = true
  dragProgress.value = calcProgress(e)
  hoverPercent.value = dragProgress.value
  player.seekPreviewPercent = dragProgress.value
}

function onProgressMouseUp() {
  document.removeEventListener('mousemove', onProgressDrag)
  document.removeEventListener('mouseup', onProgressMouseUp)
  player.seek(dragProgress.value)
  isDraggingProgress.value = false
  // 放在 seek 之后：先让播放位置落地，再通知歌词面板退出预览
  if (_progressMoved) player.seekPreviewPercent = null
  _progressMoved = false
}

// ===== 音量拖拽（本地即时视觉） =====
function calcVolume(e) {
  if (!volumeRef.value) return 0.7
  const rect = volumeRef.value.getBoundingClientRect()
  return Math.max(0, Math.min(1, 1 - ((e.clientY - rect.top) / rect.height)))
}

function onVolumeMouseDown(e) {
  isDraggingVolume.value = true
  dragVolume.value = calcVolume(e)
  document.addEventListener('mousemove', onVolumeDrag)
  document.addEventListener('mouseup', onVolumeMouseUp)
}

function onVolumeDrag(e) {
  dragVolume.value = calcVolume(e)
  player.setVolume(dragVolume.value)
}

function onVolumeMouseUp() {
  player.setVolume(dragVolume.value)
  isDraggingVolume.value = false
  document.removeEventListener('mousemove', onVolumeDrag)
  document.removeEventListener('mouseup', onVolumeMouseUp)
}

// ===== 音量按钮滚轮：上滚增、下滚减（步长 5%，弹窗开着时滑块跟随） =====
function onVolumeWheel(e) {
  const step = e.deltaY < 0 ? 0.05 : -0.05
  player.setVolume(Math.min(1, Math.max(0, volume.value + step)))
}
</script>

<style scoped>
.player-bar {
  position: relative;
  height: 72px;
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-color);
  flex-shrink: 0;
  z-index: 10;
  transition: background var(--dur-slow) var(--ease-standard), border-top-color var(--dur-slow) var(--ease-standard), margin-left var(--dur-page) var(--ease-standard);
}

/* ===== 顶部全宽进度条 ===== */
.progress-top {
  position: absolute;
  top: -2px;
  left: 0;
  right: 0;
  height: 4px;
  cursor: pointer;
  z-index: 2;
  transition: transform var(--dur-fast) var(--ease-standard), top var(--dur-page) var(--ease-standard), background var(--dur-slow) var(--ease-standard);
  background: var(--bg-tertiary);
  transform-origin: top;
}
/* 上下拓宽悬停/拖拽命中区：视觉仍是 4px 细条，命中区约 16px 高 */
.progress-top::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: -6px;
  bottom: -6px;
}
.progress-top:hover {
  transform: scaleY(2);
}
/* hover 时条体已被 scaleY(2) 拉伸，伪元素同比收窄，避免命中区继续外扩 */
.progress-top:hover::before {
  top: -3px;
  bottom: -3px;
}
.progress-top:hover .progress-top__time {
  transform: scaleY(0.5);
}
.progress-top__bg {
  height: 100%;
  background: var(--accent-color);
  border-radius: 0 2px 2px 0;
  transition: background var(--dur-slow) var(--ease-standard);
  position: absolute;
  left: 0; top: 0;
}
.progress-top__time {
  position: absolute;
  bottom: 6px;
  font-size: var(--fs-xs);
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
  text-shadow: 0 1px 3px rgba(0,0,0,0.6);
  transition: color var(--dur-slow) var(--ease-standard);
}
.progress-top__time--current { left: 8px; }
.progress-top__time--total { right: 8px; }

/* 悬停/拖拽时间气泡：跟随鼠标横向位置，浮在进度条上方 */
.progress-tip {
  position: absolute;
  bottom: calc(100% + 2px);
  transform: translateX(-50%);
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-tertiary);
  color: var(--text-primary);
  font-size: var(--fs-xs);
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
  z-index: 3;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
  transition: background var(--dur-slow) var(--ease-standard), color var(--dur-slow) var(--ease-standard);
}
/* 沉浸模式进度条贴在栏底，气泡改为浮在栏内底部之上 */
.player-bar.immersive .progress-tip {
  bottom: 10px;
}
/* 面板打开时栏内为深色背景，气泡用半透明黑底白字与两端时间协调 */
.player-bar.panel-active .progress-tip {
  background: rgba(0, 0, 0, 0.72);
  color: rgba(255, 255, 255, 0.92);
}

/* ===== 内部主体（三栏 Grid 布局） ===== */
.player-bar__inner {
  flex: 1;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  padding: 0 20px;
  gap: 16px;
  transition: color var(--dur-slow) var(--ease-standard);
}

/* 左侧：封面 + 歌名（在 grid 单元格内限制宽度，文字溢出省略） */
.player-bar__left {
  min-width: 0;
  display: flex;
  align-items: center;
  transform: translateX(var(--center-shift-x, 0px));
  transition: transform var(--dur-page) var(--ease-standard);
}
.now-playing {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  min-width: 0;
  width: 100%;
  position: relative;
}
.cover {
  /* 48px 包络内按封面原比例 contain：最长边贴边（竖版收窄、横版压低、方图 48×48） */
  width: min(48px, calc(48px * var(--cover-ratio, 1)));
  height: min(48px, calc(48px / var(--cover-ratio, 1)));
  border-radius: var(--radius-sm); object-fit: cover; flex-shrink: 0;
}
.player-bar.cover-hidden .cover {
  visibility: hidden;
}
.cover--empty {
  background: var(--bg-tertiary);
  display: flex; align-items: center; justify-content: center;
  color: var(--text-tertiary);
}
.player-bar {
  --info-shift-x: 0px;
}
.player-bar.text-shifted {
  --info-shift-x: -58px;
}
.info {
  flex: 1; min-width: 0;
  transform: translateX(var(--info-shift-x));
  transition: transform var(--dur-slower) var(--ease-standard);
}
.info__title { font-size: var(--fs-sm); font-weight: var(--fw-medium); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: color var(--dur-slow) var(--ease-standard); }
.info__artist { font-size: var(--fs-xs); color: var(--text-tertiary); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: color var(--dur-slow) var(--ease-standard); }

/* 中间：控制按钮始终居中 */
.player-bar__center {
  display: flex;
  align-items: center;
  justify-content: center;
  transition: opacity var(--dur-slow) var(--ease-standard);
}
.controls { display: flex; align-items: center; gap: 10px; }
.ctrl-btn {
  background: none; border: none; color: var(--text-secondary);
  cursor: pointer; width: 36px; height: 36px; padding: 0; border-radius: 50%; corner-shape: round;
  display: flex; align-items: center; justify-content: center;
  transition: color var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard); position: relative;
}
.ctrl-btn:hover { color: var(--text-primary); background: var(--hover-bg-strong); }
.ctrl-btn:disabled { opacity: 0.45; cursor: default; background: none; }
.ctrl-btn.active { color: var(--accent-color); }
.ctrl-btn--play {
  background: var(--accent-bg); color: var(--accent-color); padding: 0;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.ctrl-btn--play:hover { background: var(--accent-color); color: #fff; }
.queue-count {
  position: absolute; top: -2px; right: -2px;
  font-size: var(--fs-2xs); background: var(--accent-color); color: #fff;
  border-radius: 50%; corner-shape: round; width: 16px; height: 16px;
  display: flex; align-items: center; justify-content: center;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}

/* 右侧：音量控件，右对齐 */
.player-bar__right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  transition: opacity var(--dur-slow) var(--ease-standard);
}
.volume-area {
  display: flex;
  align-items: center;
  position: relative;
}

/* ===== 更多：播放界面设置面板 =====
   与右键菜单/音量面板同一套液态玻璃材质与弹性入场动画，
   但尺寸放大为多列设置面板，锚点固定在右下（向上展开） */
.more-area {
  display: flex;
  align-items: center;
  position: relative;
}
.more-pop {
  position: absolute;
  right: 0;
  bottom: 58px;
  width: 668px;
  max-width: calc(100vw - 64px);
  padding: 14px 18px 14px;
  background: var(--glass-bg-strong, rgba(30, 30, 38, 0.92));
  backdrop-filter: var(--glass-blur);
  -webkit-backdrop-filter: var(--glass-blur);
  border: 1px solid var(--glass-border);
  border-radius: var(--radius-card);
  box-shadow: inset 0 1px 0 var(--glass-highlight), var(--glass-shadow);
  transform-origin: bottom right;
  z-index: 90;
}
.more-pop__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  padding: 0 2px 10px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--border-color);
}
.more-pop__title {
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--text-primary);
  letter-spacing: 0.3px;
}
.more-pop__hint {
  font-size: var(--fs-xs);
  color: var(--text-tertiary);
}
.more-pop__grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px;
}
.more-group {
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
}
.more-group + .more-group {
  border-left: 1px solid var(--border-color);
  padding-left: 18px;
}
.more-group__title {
  margin: 0 0 1px;
  font-size: var(--fs-xs);
  font-weight: var(--fw-semibold);
  letter-spacing: 1px;
  color: var(--text-tertiary);
}
.more-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.more-item__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  font-size: var(--fs-xs);
  color: var(--text-secondary);
}
.more-item__head em {
  font-style: normal;
  font-size: var(--fs-xs);
  color: var(--text-tertiary);
  font-variant-numeric: tabular-nums;
}
.more-switch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--fs-xs);
  color: var(--text-secondary);
  cursor: default;
}
.more-switch--accent span { color: var(--accent-color); }
.more-chips {
  display: flex;
  gap: 6px;
  margin-top: 3px;
}
.more-chip {
  flex: 1;
  padding: 5px 0;
  font-size: var(--fs-xs);
  border-radius: var(--radius-full);
  border: 1px solid var(--border-color);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard);
}
.more-chip:hover { background: var(--hover-bg-strong); color: var(--text-primary); }
.more-chip.active {
  border-color: var(--accent-color);
  background: var(--accent-bg);
  color: var(--accent-color);
}
.more-reset {
  margin-top: auto;
  padding: 6px 0;
  font-size: var(--fs-xs);
  border-radius: var(--radius-full);
  border: 1px dashed var(--border-color);
  background: transparent;
  color: var(--text-tertiary);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard);
}
.more-reset:hover { color: var(--text-secondary); border-color: var(--text-tertiary); }

/* 面板内 Element Plus 控件压缩到设置面板的密度 */
.more-pop :deep(.el-slider) {
  margin: 0;
}
.more-pop :deep(.el-switch) {
  flex: none;
}

/* 音量按钮 */
.volume-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: var(--radius-md);
  cursor: pointer;
  color: var(--text-secondary);
  transition: color var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard);
  position: relative;
}
.volume-btn:hover { color: var(--text-primary); background: var(--hover-bg-strong); }
.volume-btn__text {
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
  font-variant-numeric: tabular-nums;
  min-width: 28px;
}

/* 音量弹出面板 —— 液态玻璃：与右键菜单/排序面板一致的材质语言 */
.volume-pop {
  position: absolute;
  bottom: 60px;
  right: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  background: var(--glass-bg-strong, rgba(30, 30, 38, 0.92));
  backdrop-filter: var(--glass-blur);
  -webkit-backdrop-filter: var(--glass-blur);
  border: 1px solid var(--glass-border);
  border-radius: var(--radius-card);
  padding: 14px 10px 10px;
  box-shadow: inset 0 1px 0 var(--glass-highlight), var(--glass-shadow);
}
.volume-pop__slider {
  width: 24px;
  height: 120px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.volume-pop__track {
  width: 4px;
  height: 100%;
  background: var(--bg-tertiary);
  border-radius: var(--radius-full);
  position: relative;
  overflow: visible;
}
.volume-pop__fill {
  position: absolute;
  bottom: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: var(--accent-color);
  border-radius: var(--radius-full);
  transform-origin: bottom;
}
.volume-pop__thumb {
  position: absolute;
  left: 50%;
  transform: translate(-50%, 50%);
  width: 12px;
  height: 12px;
  background: var(--accent-color);
  border: 2px solid #fff;
  border-radius: 50%;
  corner-shape: round;
  transition: bottom 0.08s;
}
.volume-pop__slider.dragging .volume-pop__thumb { transition: none; }
.volume-pop__val {
  font-size: var(--fs-xs);
  font-weight: var(--fw-semibold);
  color: var(--text-secondary);
  margin: 0;
  font-variant-numeric: tabular-nums;
  transition: color var(--dur-slow) var(--ease-standard);
}

/* ===== 过渡动画 ===== */
.fade-enter-active {
  transition: opacity var(--dur-normal) var(--ease-standard);
}
.fade-leave-active {
  transition: opacity var(--dur-fast) var(--ease-standard);
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

/* 音量面板开闭动画：与右键菜单/排序面板同配方（弹性回弹入场 + 模糊缩小离场，中心锚点） */
.volume-pop-enter-active {
  animation: volume-pop-pop var(--dur-pop) var(--ease-spring);
  transition: opacity var(--dur-normal) var(--ease-standard), filter var(--dur-normal) var(--ease-standard);
}
.volume-pop-enter-from {
  opacity: 0;
  filter: blur(6px);
  transform: scale(0.85);
}
@keyframes volume-pop-pop {
  0%   { transform: scale(0.85); }
  100% { transform: scale(1); }
}
.volume-pop-leave-active {
  transition: opacity var(--dur-normal) var(--ease-standard), filter var(--dur-normal) var(--ease-standard), transform var(--dur-normal) var(--ease-standard);
}
.volume-pop-leave-to {
  opacity: 0;
  filter: blur(6px);
  transform: scale(0.85);
}
/* ===== 全屏播放面板激活时 ===== */
.player-bar.panel-active {
  background: transparent;
  border-top-color: transparent;
}
.player-bar.panel-active .player-bar__inner { color: #fff; }
.player-bar.panel-active .info__title { color: #fff; }
.player-bar.panel-active .info__artist { color: rgba(255, 255, 255, 0.7); }
.player-bar.panel-active .ctrl-btn { color: rgba(255, 255, 255, 0.8); }
.player-bar.panel-active .ctrl-btn:hover { color: #fff; background: rgba(255, 255, 255, 0.15); }
.player-bar.panel-active .ctrl-btn:disabled { color: rgba(255, 255, 255, 0.3); }
.player-bar.panel-active .ctrl-btn--play { background: rgba(255, 255, 255, 0.15); color: #fff; }
.player-bar.panel-active .ctrl-btn--play:hover { background: #fff; color: var(--bg-primary); }
.player-bar.panel-active .queue-count { background: #fff; color: var(--bg-primary); }
.player-bar.panel-active .progress-top { background: rgba(255, 255, 255, 0.15); }
.player-bar.panel-active .progress-top__bg { background: #fff; }
.player-bar.panel-active .progress-top__time { color: rgba(255, 255, 255, 0.8); }
.player-bar.panel-active .volume-btn { color: rgba(255, 255, 255, 0.8); }
.player-bar.panel-active .volume-btn:hover { color: #fff; background: rgba(255, 255, 255, 0.15); }
/* 音量面板已玻璃化（主题自适应），全屏态无需单独覆盖 */

/* ===== 全屏播放页空闲沉浸状态 ===== */
.player-bar.immersive .player-bar__center,
.player-bar.immersive .player-bar__right {
  opacity: 0;
  pointer-events: none;
}
.player-bar.immersive .progress-top {
  top: calc(100% - 4px);
}

.player-bar.immersive .cover {
  position: absolute;
  opacity: 0;
  width: 0;
  margin: 0;
  transition: opacity var(--dur-page) var(--ease-standard);
}
.player-bar.immersive .now-playing {
  justify-content: center;
  gap: 0;
  transition: justify-content var(--dur-page) var(--ease-standard), gap var(--dur-page) var(--ease-standard);
}
.player-bar.immersive .info {
  flex: 0 0 auto;
  --info-shift-x: 0px;
  text-align: center;
}
/* ===== 切歌时歌曲信息方向感知滑入动画 ===== */
/* 出入同时执行：新信息从对应方向滑入（在旧信息上方），旧信息渐隐+模糊 */
/* leave 绝对定位用 left:58px=封面(48)+gap(10) 匹配 flex 流中的实际位置 */
/* top:50% + translateY(-50%) 匹配 flex align-items:center 的垂直居中 */
.player-bar.immersive .info-next-leave-active,
.player-bar.immersive .info-prev-leave-active {
  left: 0;
  transform: translateY(-50%);
}
.info-next-leave-active,
.info-prev-leave-active {
  position: absolute;
  top: 50%;
  left: 58px;
  right: 0;
  transform: translateX(var(--info-shift-x)) translateY(-50%);
  z-index: 0;
}
.info-next-enter-active,
.info-prev-enter-active {
  position: relative;
  z-index: 1;
}

/* 下一曲：旧信息渐隐+模糊 | 新信息从下方 40px 滑入 + 渐显 */
.info-next-leave-active {
  transition: opacity var(--dur-slow) var(--ease-standard), filter var(--dur-slow) var(--ease-standard);
}
.info-next-leave-to { opacity: 0; filter: blur(6px); }
.info-next-enter-active {
  transition: transform var(--dur-slow) var(--ease-standard) !important, opacity var(--dur-slow) var(--ease-standard);
}
.info-next-enter-from { transform: translateX(var(--info-shift-x)) translateY(40px) !important; opacity: 0; }

/* 上一曲：旧信息渐隐+模糊 | 新信息从上方 -40px 滑入 + 渐显 */
.info-prev-leave-active {
  transition: opacity var(--dur-slow) var(--ease-standard), filter var(--dur-slow) var(--ease-standard);
}
.info-prev-leave-to { opacity: 0; filter: blur(6px); }
.info-prev-enter-active {
  transition: transform var(--dur-slow) var(--ease-standard) !important, opacity var(--dur-slow) var(--ease-standard);
}
.info-prev-enter-from { transform: translateX(var(--info-shift-x)) translateY(-40px) !important; opacity: 0; }

/* 无动画（初始状态） */
.info-none-enter-active,
.info-none-leave-active {
  transition: none;
}

/* ===== 切歌封面方向感知动画（与全屏歌词页一致） ===== */
.cover-next-leave-active,
.cover-prev-leave-active {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 0;
}
.cover-next-enter-active,
.cover-prev-enter-active {
  position: relative;
  z-index: 1;
}

/* 下一曲：旧封面以顶部中心为锚点缩小渐隐 | 新封面从底部缩小放大渐显 */
.cover-next-enter-active,
.cover-next-leave-active {
  transition: transform var(--dur-slower) var(--ease-standard), opacity var(--dur-slower) var(--ease-standard);
}
.cover-next-leave-active { transform-origin: top center; }
.cover-next-leave-to   { transform: scale(0.65); opacity: 0; }
.cover-next-enter-active { transform-origin: bottom center; }
.cover-next-enter-from   { transform: scale(0.65); opacity: 0; }

/* 上一曲：旧封面以底部中心为锚点缩小渐隐 | 新封面从顶部缩小放大渐显 */
.cover-prev-enter-active,
.cover-prev-leave-active {
  transition: transform var(--dur-slower) var(--ease-standard), opacity var(--dur-slower) var(--ease-standard);
}
.cover-prev-leave-active { transform-origin: bottom center; }
.cover-prev-leave-to   { transform: scale(0.65); opacity: 0; }
.cover-prev-enter-active { transform-origin: top center; }
.cover-prev-enter-from   { transform: scale(0.65); opacity: 0; }

.cover-none-enter-active,
.cover-none-leave-active {
  transition: none;
}

/* 极速连切：隐藏旧封面/旧信息的离场层，避免多层叠加；当前项以 cover-none 立即显示 */
.now-playing.is-rapid-cover .cover-next-leave-active,
.now-playing.is-rapid-cover .cover-prev-leave-active,
.now-playing.is-rapid-cover .info-next-leave-active,
.now-playing.is-rapid-cover .info-prev-leave-active {
  display: none;
}
</style>
