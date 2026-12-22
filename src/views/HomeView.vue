<template>
  <div class="home-view" ref="homeRef" :style="homeStyle">
    <div class="home-view__header">
      <h1>欢迎回来</h1>
      <p class="subtitle">沉浸式音乐体验，从这里开始</p>
    </div>

    <!-- 快捷操作 -->
    <div class="quick-actions" v-if="!hasMusic">
      <div class="welcome-card">
        <div class="welcome-card__icon">
          <el-icon size="48"><Headset /></el-icon>
        </div>
        <h2>您的音乐库为空</h2>
        <p>导入本地音乐文件，开始享受沉浸式音乐体验</p>
        <el-button type="primary" size="large" @click="handleImport" :loading="libraryStore.isLoading">
          导入本地音乐
        </el-button>
      </div>
    </div>

    <template v-else>
      <!-- AI 智能推荐 -->
      <section class="section">

        <!-- embedding 未生成提示 -->
        <div v-if="(aiStore.embeddingStatus.pending > 0 || aiStore.embeddingStatus.audio_processing || aiStore.embeddingStatus.image_processing || aiStore.embeddingStatus.generating || generatingEmbeddings) && libraryStore.tracks.length > 0" class="embedding-banner">
          <div v-if="aiStore.embeddingStatus.st_available === false" class="embedding-banner__content">
            <span>需要安装 onnxruntime/tokenizers 以启用 AI 推荐</span>
            <el-button type="primary" size="small" @click="copyInstallCmd">
              复制安装命令
            </el-button>
          </div>
          <div v-else-if="aiStore.downloadProgress.status === 'restarting'" class="embedding-banner__content" style="flex-direction: column; align-items: stretch; gap: 10px;">
            <span style="font-weight: 600; color: var(--accent-color);">正在重启以启用 GPU 加速...</span>
            <div class="progress-bar-wrap"><div class="progress-bar progress-bar--indeterminate"></div></div>
            <span style="font-size: 12px; color: var(--text-secondary);">应用重启后将自动使用 GPU 继续生成向量</span>
          </div>
          <div v-else-if="generatingEmbeddings || aiStore.embeddingStatus.text_processing || aiStore.embeddingStatus.audio_processing || aiStore.embeddingStatus.image_processing || aiStore.embeddingStatus.generating" class="embedding-banner__content" style="flex-direction: column; align-items: stretch; gap: 8px;">
            <!-- 文本分析进度条 -->
            <div style="display: flex; flex-direction: column; gap: 3px;">
              <div style="display: flex; align-items: center; gap: 8px;">
                <span style="font-weight: 600; min-width: 56px;">文本语义</span>
                <div class="progress-bar-wrap" style="flex: 1;"><div class="progress-bar progress-bar--active" :style="{ width: e5DisplayPct + '%' }"></div></div>
                <span style="font-size: 12px; color: var(--text-secondary); min-width: 80px; text-align: right;">{{ e5DisplayCount }}</span>
              </div>
              <span style="font-size: 11px; color: var(--text-tertiary); padding-left: 64px;">{{ e5DisplayText }}</span>
            </div>
            <!-- 音频分析进度条 -->
            <div style="display: flex; flex-direction: column; gap: 3px;">
              <div style="display: flex; align-items: center; gap: 8px;">
                <span style="font-weight: 600; min-width: 56px;">音频特征</span>
                <div class="progress-bar-wrap" style="flex: 1;"><div class="progress-bar progress-bar--active progress-bar--audio" :style="{ width: mertDisplayPct + '%' }"></div></div>
                <span style="font-size: 12px; color: var(--text-secondary); min-width: 80px; text-align: right;">{{ mertDisplayCount }}</span>
              </div>
              <span style="font-size: 11px; color: var(--text-tertiary); padding-left: 64px;">{{ mertDisplayText }}</span>
            </div>
            <!-- 封面特征进度条 -->
            <div style="display: flex; flex-direction: column; gap: 3px;">
              <div style="display: flex; align-items: center; gap: 8px;">
                <span style="font-weight: 600; min-width: 56px;">封面特征</span>
                <div class="progress-bar-wrap" style="flex: 1;"><div class="progress-bar progress-bar--active progress-bar--image" :style="{ width: imageDisplayPct + '%' }"></div></div>
                <span style="font-size: 12px; color: var(--text-secondary); min-width: 80px; text-align: right;">{{ imageDisplayCount }}</span>
              </div>
              <span style="font-size: 11px; color: var(--text-tertiary); padding-left: 64px;">{{ imageDisplayText }}</span>
            </div>
          </div>
          <div v-else class="embedding-banner__content">
            <span>AI 推荐需要先生成歌曲文本语义、音频特征与封面特征向量（每首约 4KB）</span>
            <el-button type="primary" size="small" @click="handleGenerateEmbeddings" :loading="false">一键生成向量</el-button>
          </div>
        </div>

        <!-- 推荐入口卡片网格（加载中显示骨架屏；无向量或正在生成时整块隐藏） -->
        <div class="rec-entries-wrap" v-if="showRecCards">
          <button
            v-if="!recPreviewsLoading && recPage > 0"
            class="rec-entries__arrow rec-entries__arrow--left"
            @click="recPage--"
          >‹</button>
          <div class="rec-entries" ref="recEntriesRef">
            <div
              class="rec-entries__track"
              :class="{ 'cards-revealed': cardsRevealed }"
              :style="recTrackStyle"
            >
              <!-- 天气推荐卡片（常显：加载中显示骨架内容，尺寸与真实卡片一致） -->
              <div
                class="rec-entry rec-entry--cover rec-entry--weather"
                v-ripple
                @click="onWeatherCardClick"
              >
                <div class="rec-entry__cover-bg">
                  <img
                    v-if="!recPreviewsLoading && (weatherCardState === 'ready' || (weatherCardState === 'retrying' && weatherStore.weatherData)) && weatherCover"
                    :src="weatherCover"
                    class="rec-entry__cover-img"
                  />
                  <div
                    v-else-if="recPreviewsLoading"
                    class="rec-entry__skeleton-block rec-entry__skeleton-cover"
                  ></div>
                  <div v-else class="rec-entry__cover-placeholder rec-entry__cover-placeholder--weather">
                    <span>{{ weatherCardEmoji }}</span>
                  </div>
                  <span
                    v-if="weatherCardState === 'ready' || (weatherCardState === 'retrying' && weatherStore.weatherData)"
                    class="rec-entry__weather-src"
                  >和风天气</span>
                </div>
                <div class="rec-entry__info" :style="getCoverStyle(weatherStore.mood)">
                  <template v-if="recPreviewsLoading">
                    <div class="rec-entry__skeleton-block rec-entry__skeleton-line--title"></div>
                    <div class="rec-entry__skeleton-block rec-entry__skeleton-line--sub"></div>
                  </template>
                  <template v-else>
                    <div class="rec-entry__title">{{ weatherCardTitle }}</div>
                    <div class="rec-entry__subtitle">{{ weatherCardSubtitle }}</div>
                  </template>
                </div>
              </div>

              <!-- 每日推荐卡片 -->
              <div
                class="rec-entry rec-entry--cover"
                v-ripple
                @click="$router.push('/recommend?mode=comprehensive')"
              >
                <div class="rec-entry__cover-bg">
                  <img
                    v-if="!recPreviewsLoading && getPreview('daily')?.cover"
                    :src="getPreview('daily').cover"
                    class="rec-entry__cover-img"
                  />
                  <div
                    v-else-if="recPreviewsLoading"
                    class="rec-entry__skeleton-block rec-entry__skeleton-cover"
                  ></div>
                  <div v-else class="rec-entry__cover-placeholder">
                    <span>✨</span>
                  </div>
                </div>
                <div class="rec-entry__info" :style="getCoverStyle('daily')">
                  <template v-if="recPreviewsLoading">
                    <div class="rec-entry__skeleton-block rec-entry__skeleton-line--title"></div>
                    <div class="rec-entry__skeleton-block rec-entry__skeleton-line--sub"></div>
                  </template>
                  <template v-else>
                    <div class="rec-entry__title">每日推荐</div>
                    <div class="rec-entry__subtitle">根据你的听歌偏好</div>
                  </template>
                </div>
              </div>

              <!-- 冷门宝藏卡片 -->
              <div
                class="rec-entry rec-entry--cover"
                v-ripple
                @click="$router.push('/recommend?mode=hidden_gem')"
              >
                <div class="rec-entry__cover-bg">
                  <img
                    v-if="!recPreviewsLoading && getPreview('hidden_gem')?.cover"
                    :src="getPreview('hidden_gem').cover"
                    class="rec-entry__cover-img"
                  />
                  <div
                    v-else-if="recPreviewsLoading"
                    class="rec-entry__skeleton-block rec-entry__skeleton-cover"
                  ></div>
                  <div v-else class="rec-entry__cover-placeholder rec-entry__cover-placeholder--gem">
                    <span>💎</span>
                  </div>
                </div>
                <div class="rec-entry__info" :style="getCoverStyle('hidden_gem')">
                  <template v-if="recPreviewsLoading">
                    <div class="rec-entry__skeleton-block rec-entry__skeleton-line--title"></div>
                    <div class="rec-entry__skeleton-block rec-entry__skeleton-line--sub"></div>
                  </template>
                  <template v-else>
                    <div class="rec-entry__title">冷门宝藏</div>
                    <div class="rec-entry__subtitle">被忽视的好歌</div>
                  </template>
                </div>
              </div>

              <!-- 按情绪推荐卡片 -->
              <div
                v-for="m in moods"
                :key="m.key"
                class="rec-entry rec-entry--cover"
                v-ripple
                @click="$router.push(`/recommend?mode=mood&mood=${m.key}`)"
              >
                <div class="rec-entry__cover-bg">
                  <img
                    v-if="!recPreviewsLoading && getPreview(m.key)?.cover"
                    :src="getPreview(m.key).cover"
                    class="rec-entry__cover-img"
                  />
                  <div
                    v-else-if="recPreviewsLoading"
                    class="rec-entry__skeleton-block rec-entry__skeleton-cover"
                  ></div>
                  <div v-else class="rec-entry__cover-placeholder" :style="{ background: m.gradient }">
                    <span>{{ m.icon }}</span>
                  </div>
                </div>
                <div class="rec-entry__info" :style="getCoverStyle(m.key)">
                  <template v-if="recPreviewsLoading">
                    <div class="rec-entry__skeleton-block rec-entry__skeleton-line--title"></div>
                    <div class="rec-entry__skeleton-block rec-entry__skeleton-line--sub"></div>
                  </template>
                  <template v-else>
                    <div class="rec-entry__title">{{ m.label }}</div>
                    <div class="rec-entry__subtitle">{{ m.sub }}</div>
                  </template>
                </div>
              </div>
            </div>
          </div>
          <button
            v-if="!recPreviewsLoading && recPage < recMaxPage"
            class="rec-entries__arrow rec-entries__arrow--right"
            @click="recPage++"
          >›</button>
        </div>

        <!-- 语言推荐入口（横排；独立于推荐卡容器，自行对齐基准线） -->
        <div v-if="!isGeneratingVectors && aiStore.embeddingStatus.pending === 0 && topLangs.length > 0" class="rec-lang-row">
          <div
            v-for="l in topLangs"
            :key="l.code"
            class="rec-lang-chip"
            v-ripple
            @click="$router.push(`/recommend?mode=language&lang=${l.code}`)"
          >
            <span class="rec-lang-chip__label">{{ l.label }}推荐</span>
          </div>
        </div>

        <!-- AI 推荐（直接展示，兼容旧模式） -->
        <div v-if="!isGeneratingVectors && aiStore.embeddingStatus.pending === 0 && aiRecommendations.length > 0" class="tracks-grid" style="margin-top: 12px;">
          <div
            v-for="track in aiRecommendations"
            :key="track.song_id"
            class="ai-track-card"
            @click="playAiTrack(track)"
          >
            <MusicCard :track="track" @play="playAiTrack(track)" />
          </div>
        </div>

        <!-- 加载中 -->
        <div v-if="!isGeneratingVectors && aiStore.isLoading && aiStore.embeddingStatus.pending === 0" class="loading-hint">
          <el-icon class="is-loading"><Loading /></el-icon>
          <span>正在生成推荐...</span>
        </div>
      </section>

      <!-- 最近播放 / 推荐 -->
      <section class="section">
        <div class="section__header">
          <h3>音乐库</h3>
          <div style="display: flex; align-items: center; gap: 8px;">
            <!-- 筛选：全部 / 本地 / 云端 -->
            <div class="src-filter">
              <button
                v-for="s in sourceFilters"
                :key="s.key"
                class="src-chip"
                :class="{ 'src-chip--active': libraryStore.sourceFilter === s.key }"
                @click="libraryStore.setSourceFilter(s.key)"
              >{{ s.label }}</button>
            </div>
            <el-button text type="primary" @click="$router.push('/library')">查看全部</el-button>
          </div>
        </div>
        <div class="tracks-grid">
          <MusicCard
            v-for="track in recentTracks"
            :key="track.source + ':' + track.path"
            :track="track"
            @play="playTrack(track)"
            @click="playTrack(track)"
          />
        </div>
      </section>

      <!-- 专辑 -->
      <section class="section" v-if="libraryStore.albums.length > 0">
        <div class="section__header">
          <h3>专辑</h3>
        </div>
        <div class="tracks-grid">
          <div
            v-for="album in recentAlbums"
            :key="album.name"
            class="album-card"
            v-ripple
            @click="$router.push(`/album/${encodeURIComponent(album.name)}`)">
            <div class="album-card__cover">
              <img v-if="album.cover" :src="album.cover" />
              <div v-else class="cover-placeholder">
                <el-icon size="28"><Folder /></el-icon>
              </div>
            </div>
            <div class="album-card__name truncate">{{ album.name }}</div>
            <div class="album-card__artist truncate">{{ album.artist }}</div>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<script setup>
defineOptions({ name: 'HomeView' })
import { computed, watch, onBeforeUnmount, onMounted, onUnmounted, onActivated, ref } from 'vue'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'
import { useAiStore } from '@/stores/ai'
import { useWeatherStore } from '@/stores/weather'
import { useAuthStore } from '@/stores/auth'
import { useRouter } from 'vue-router'
import { apiUrl } from '@/config/api'
import { ElMessage } from 'element-plus'
import { showScanNotify, updateScanNotify, closeScanNotify, clearScanNotify } from '@/utils/scanNotify'
import MusicCard from '@/components/music/MusicCard.vue'
import { useModal } from '@/composables/useModal'
import { extractCoverColors } from '@/utils/coverColorExtractor'

const libraryStore = useLibraryStore()
const playerStore = usePlayerStore()
const aiStore = useAiStore()
const weatherStore = useWeatherStore()
const auth = useAuthStore()
const router = useRouter()
const modal = useModal()

// 资源筛选（云端为会员功能，非会员不显示）
const sourceFilters = computed(() => {
  const base = [
    { key: 'all', label: '全部' },
    { key: 'local', label: '本地' },
  ]
  if (auth.isVip) base.push({ key: 'cloud', label: '云端' })
  return base
})

// 扫描进度通知
watch(() => libraryStore.isScanning, (scanning) => {
  if (scanning) { showScanNotify() }
})
watch(() => libraryStore.scanProgress, (p) => {
  if (p.total > 0) updateScanNotify(p.current, p.total, p.path)
  if (!p.scanning) {
    closeScanNotify(p, async () => {
      await libraryStore.loadFromApi()
      libraryStore.loadCloudSongs()
    })
  }
})
onBeforeUnmount(() => {
  clearScanNotify()
  if (revealTimer) clearTimeout(revealTimer)
  aiStore.stopPolls()
})

const hasMusic = computed(() => libraryStore.tracks.length > 0 || libraryStore.cloudTracks.length > 0)
const recentTracks = computed(() => libraryStore.allTracks.slice(0, 12))
const recentAlbums = computed(() => libraryStore.albums.slice(0, 8))

async function handleImport() {
  if (window.electronAPI) {
    await libraryStore.addFolders()
  } else {
    // 浏览器模式：提示
    alert('请使用 Electron 桌面版以获得完整功能。\n\n当前浏览器模式仅支持示例体验。')
  }
}

function playTrack(track) {
  const idx = libraryStore.allTracks.findIndex(t => t.path === track.path)
  if (idx !== -1) {
    playerStore.playAll(libraryStore.allTracks, idx)
  }
}

// ==================== AI 推荐 ====================

const generatingEmbeddings = ref(false)

// 进度条百分比（直接使用后端真实完成数，不做外推）
const textProgressPct = computed(() => {
  const st = aiStore.embeddingStatus
  const done = st.text_done ?? st.done
  const total = st.text_total ?? st.total
  return total > 0 ? (done / total * 100) : 0
})

const audioProgressPct = computed(() => {
  const st = aiStore.embeddingStatus
  return st.audio_total > 0 ? (st.audio_done / st.audio_total * 100) : 0
})

const imageProgressPct = computed(() => {
  const st = aiStore.embeddingStatus
  return st.image_total > 0 ? (st.image_done / st.image_total * 100) : 0
})

// 推理后端显示标签（CUDA → GPU，否则 CPU）
const providerLabel = computed(() => (
  String(aiStore.embeddingStatus.provider || '').includes('CUDA') ? 'GPU' : 'CPU'
))

// 状态文本
const textStatusText = computed(() => {
  const st = aiStore.embeddingStatus
  if (!st.text_processing && st.done === st.total && st.total > 0) return '✅ 已完成'
  if (st.text_processing) return `正在分析文本语义 (${providerLabel.value}) ...`
  return ''
})

const audioStatusText = computed(() => {
  const st = aiStore.embeddingStatus
  if (!st.audio_processing && st.audio_done === st.audio_total && st.audio_total > 0) return '✅ 已完成'
  if (st.audio_processing) return `正在分析音频特征 (${providerLabel.value})...`
  return ''
})

const imageStatusText = computed(() => {
  const st = aiStore.embeddingStatus
  if (!st.image_processing && st.image_done === st.image_total && st.image_total > 0) return '✅ 已完成'
  if (st.image_processing) return `正在分析封面特征 (${providerLabel.value})...`
  return ''
})

// 模型下载/文本编码显示状态（下载中 / 编码中 / 已完成）
const e5DisplayPct = computed(() => {
  const dl = aiStore.embeddingStatus.model_download || aiStore.embeddingStatus.e5_download
  if (dl && dl.status === 'downloading') return dl.percent || 0
  if (dl && (dl.status === 'checking' || dl.status === 'preparing')) return 1
  return textProgressPct.value
})
const formatDownload = (dlMb, totalMb) => {
  if (!totalMb || totalMb <= 0) return `${dlMb || 0}/~MB`
  if (totalMb >= 1000) {
    return `${(dlMb / 1000).toFixed(2)}/${(totalMb / 1000).toFixed(2)} GB`
  }
  return `${Number(dlMb).toFixed(0)}/${Number(totalMb).toFixed(0)} MB`
}

const e5DisplayCount = computed(() => {
  const dl = aiStore.embeddingStatus.model_download || aiStore.embeddingStatus.e5_download
  if (dl && (dl.status === 'checking' || dl.status === 'preparing')) return '...'
  if (dl && dl.status === 'downloading') return formatDownload(dl.downloaded_mb || 0, dl.total_mb || 0)
  return `${aiStore.embeddingStatus.text_done ?? aiStore.embeddingStatus.done}/${aiStore.embeddingStatus.text_total ?? aiStore.embeddingStatus.total}`
})

const e5DisplayText = computed(() => {
  const dl = aiStore.embeddingStatus.model_download || aiStore.embeddingStatus.e5_download
  if (dl && (dl.status === 'downloading' || dl.status === 'checking' || dl.status === 'preparing' || dl.status === 'retrying'))
    return dl.message || ''
  if (dl && dl.status === 'error') return dl.message || 'AI 模型加载失败'
  if (dl && dl.status === 'completed' && !aiStore.embeddingStatus.text_processing) {
    const st = aiStore.embeddingStatus
    // 文本已全部编码完成（本轮或上一轮），显示已完成；否则仍在加载引擎
    if (st.text_done === st.text_total && st.text_total > 0)
      return '✅ 已完成'
    return '正在加载 AI 模型...'
  }
  const base = textStatusText.value
  const eta = formatEta(aiStore.embeddingStatus.text_eta_sec)
  return eta ? `${base} · ${eta}` : base
})

// 音频显示状态（模型下载 / 编码中 / 已完成）
const mertDisplayPct = computed(() => {
  const dl = aiStore.embeddingStatus.model_download || aiStore.embeddingStatus.mert_download
  if (dl && dl.status === 'downloading') return dl.percent || 0
  if (dl && (dl.status === 'checking' || dl.status === 'preparing')) return 1
  return audioProgressPct.value
})
const mertDisplayCount = computed(() => {
  const dl = aiStore.embeddingStatus.model_download || aiStore.embeddingStatus.mert_download
  if (dl && (dl.status === 'checking' || dl.status === 'preparing')) return '...'
  if (dl && dl.status === 'downloading') return formatDownload(dl.downloaded_mb || 0, dl.total_mb || 0)
  const st = aiStore.embeddingStatus
  if (st.audio_total > 0) return `${st.audio_done}/${st.audio_total}`
  return '...'
})
const mertDisplayText = computed(() => {
  const dl = aiStore.embeddingStatus.model_download || aiStore.embeddingStatus.mert_download
  if (dl && (dl.status === 'downloading' || dl.status === 'checking' || dl.status === 'preparing' || dl.status === 'retrying'))
    return dl.message || ''
  if (dl && dl.status === 'error') return dl.message || 'AI 模型加载失败'
  if (dl && dl.status === 'completed' && !aiStore.embeddingStatus.audio_processing) {
    const st = aiStore.embeddingStatus
    // 如果音频已经全部编码完成（上一轮已生成），直接显示已完成
    if (st.audio_done === st.audio_total && st.audio_total > 0)
      return '✅ 已完成'
    return '正在加载 AI 模型...'
  }
  const base = audioStatusText.value
  const eta = formatEta(aiStore.embeddingStatus.audio_eta_sec)
  return eta ? `${base} · ${eta}` : base
})

// 封面特征显示状态（与文本/音频共用同一个模型下载进度）
const imageDisplayPct = computed(() => {
  const dl = aiStore.embeddingStatus.model_download || aiStore.embeddingStatus.e5_download
  if (dl && dl.status === 'downloading') return dl.percent || 0
  if (dl && (dl.status === 'checking' || dl.status === 'preparing')) return 1
  return imageProgressPct.value
})
const imageDisplayCount = computed(() => {
  const dl = aiStore.embeddingStatus.model_download || aiStore.embeddingStatus.e5_download
  if (dl && (dl.status === 'checking' || dl.status === 'preparing')) return '...'
  if (dl && dl.status === 'downloading') return formatDownload(dl.downloaded_mb || 0, dl.total_mb || 0)
  const st = aiStore.embeddingStatus
  if (st.image_total > 0) return `${st.image_done}/${st.image_total}`
  return '...'
})
const imageDisplayText = computed(() => {
  const dl = aiStore.embeddingStatus.model_download || aiStore.embeddingStatus.e5_download
  if (dl && (dl.status === 'downloading' || dl.status === 'checking' || dl.status === 'preparing' || dl.status === 'retrying'))
    return dl.message || ''
  if (dl && dl.status === 'error') return dl.message || 'AI 模型加载失败'
  if (dl && dl.status === 'completed' && !aiStore.embeddingStatus.image_processing) {
    const st = aiStore.embeddingStatus
    if (st.image_done === st.image_total && st.image_total > 0)
      return '✅ 已完成'
    return '正在加载 AI 模型...'
  }
  const base = imageStatusText.value
  const eta = formatEta(aiStore.embeddingStatus.image_eta_sec)
  return eta ? `${base} · ${eta}` : base
})

// 剩余时间格式化：分钟级显示 mm:ss，超 1 小时显示小时+分钟
function formatEta(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return ''
  if (sec <= 0) return ''
  if (sec < 30) return '即将完成'
  const total = Math.round(sec)
  const m = Math.floor(total / 60)
  const s = total % 60
  if (m >= 60) {
    const h = Math.floor(m / 60)
    return `约剩 ${h} 小时 ${m % 60} 分`
  }
  return `约剩 ${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

// 推荐模式
const moods = [
  { key: 'sad',       label: '伤感', icon: '😢', sub: '雨天的陪伴', gradient: 'linear-gradient(135deg, #2c3e50, #4a6741)' },
  { key: 'energetic', label: '激昂', icon: '🔥', sub: '点燃热情', gradient: 'linear-gradient(135deg, #e74c3c, #e67e22)' },
  { key: 'calm',      label: '舒缓', icon: '🌙', sub: '安静的时光', gradient: 'linear-gradient(135deg, #2c3e50, #3498db)' },
  { key: 'upbeat',    label: '动感', icon: '💃', sub: '跟着节奏摇摆', gradient: 'linear-gradient(135deg, #e91e63, #9c27b0)' },
  { key: 'fresh',     label: '清新', icon: '🍃', sub: '自然的气息', gradient: 'linear-gradient(135deg, #27ae60, #2ecc71)' },
  { key: 'romantic',  label: '浪漫', icon: '💕', sub: '甜蜜的旋律', gradient: 'linear-gradient(135deg, #e91e63, #f06292)' },
  { key: 'inspire',   label: '励志', icon: '🌟', sub: '给你力量', gradient: 'linear-gradient(135deg, #ff9800, #ffc107)' },
]

// 完整语言名称映射
const LANG_NAME_MAP = {
  zh: '中文', 'zh-cn': '中文', 'zh-tw': '中文',
  ja: '日语', en: '英语', ko: '韩语',
  de: '德语', ru: '俄语', fr: '法语', es: '西班牙语',
  pt: '葡萄牙语', it: '意大利语', nl: '荷兰语',
  pl: '波兰语', sv: '瑞典语', no: '挪威语', da: '丹麦语',
  fi: '芬兰语', cs: '捷克语', ro: '罗马尼亚语', hu: '匈牙利语',
  tr: '土耳其语', ar: '阿拉伯语', hi: '印地语', th: '泰语',
  vi: '越南语', id: '印尼语', ms: '马来语',
  tl: '菲律宾语', sw: '斯瓦希里语',
  ca: '加泰罗尼亚语', et: '爱沙尼亚语', hr: '克罗地亚语',
  af: '南非荷兰语', so: '索马里语', bg: '保加利亚语',
  uk: '乌克兰语', sk: '斯洛伐克语', sl: '斯洛文尼亚语',
  el: '希腊语', he: '希伯来语', bn: '孟加拉语', ta: '泰米尔语',
  inst: '纯音乐',
}

// 语言码规范化：zh-cn/zh-tw → zh
function normalizedLangCode(code) {
  if (code?.startsWith('zh')) return 'zh'
  return code
}

// 常见语言（单独展示）
const COMMON_LANG_CODES = new Set([
  'inst', 'zh', 'ja', 'en', 'ko', 'de', 'ru', 'fr', 'es', 'pt', 'it', 'vi', 'nl',
  'sv', 'no', 'da', 'fi', 'tr', 'pl', 'ar', 'th', 'id', 'hi',
])

// 可用的语言列表（从 embedding status 接口获取，去重 zh-cn/zh-tw → 中文）
const availableLangs = computed(() => {
  const langs = aiStore.embeddingStatus.langs || []
  const seen = new Set()
  const common = []
  let hasOther = false
  for (const code of langs) {
    const key = normalizedLangCode(code)
    if (seen.has(key)) continue
    seen.add(key)
    if (COMMON_LANG_CODES.has(key)) {
      common.push({ code: key, label: LANG_NAME_MAP[key] || code })
    } else {
      hasOther = true
    }
  }
  // 按语言名排序
  common.sort((a, b) => a.label.localeCompare(b.label, 'zh'))
  if (hasOther) {
    common.push({ code: 'other', label: '其他' })
  }
  return common
})

const aiRecommendations = computed(() => {
  return aiStore.recommendations.slice(0, 12)
})

// 天气卡片渐变背景
// 天气卡片封面（取天气情绪对应的推荐封面）
const weatherCover = computed(() => {
  const mood = weatherStore.mood
  if (!mood) return null
  return recPreviews.value?.moods?.[mood]?.cover || null
})

/**
 * 天气卡片状态：ready（有数据）/ retrying（静默重试中）/ loading（获取中）/
 *              unconfigured（未配置）/ error（重试全部失败，可手动重试）
 * 卡片常显；未配置跳配置页，重试失败点击卡片立即重试，其余进入推荐页。
 */
const weatherCardState = computed(() => {
  if (weatherStore.retrying) return 'retrying'
  if (weatherStore.weatherData) return 'ready'
  if (weatherStore.isLoading) return 'loading'
  if (weatherStore.error) {
    return weatherStore.error === '未配置天气 API Key' ? 'unconfigured' : 'error'
  }
  // 初始未决状态按加载中处理，避免卡片闪烁
  return 'loading'
})

const weatherCardEmoji = computed(() => ({
  ready: '🌤',
  retrying: '⏳',
  loading: '⏳',
  unconfigured: '🌤',
  error: '🌧',
}[weatherCardState.value]))

const weatherCardTitle = computed(() => {
  if (weatherCardState.value === 'ready'
      || (weatherCardState.value === 'retrying' && weatherStore.weatherData)) {
    return `${weatherStore.weatherText} ${weatherStore.temp}° · ${weatherStore.city}`
  }
  if (weatherCardState.value === 'loading') return '正在获取天气…'
  return '天气推荐'
})

const weatherCardSubtitle = computed(() => {
  switch (weatherCardState.value) {
    case 'ready': return weatherStore.suggestion
    case 'retrying': return `自动重试中（${weatherStore.retryCount}/${weatherStore.retryTotal}）`
    case 'loading': return '获取中，先用默认推荐'
    case 'unconfigured': return '配置后开启天气场景推荐'
    case 'error': return '天气暂不可用，点击重试'
  }
  return ''
})

function onWeatherCardClick() {
  if (weatherCardState.value === 'unconfigured') {
    router.push('/admin')
    return
  }
  if (weatherCardState.value === 'error') {
    weatherStore.refreshWeather()
    return
  }
  router.push(`/recommend?mode=weather&mood=${weatherStore.mood}`)
}

// 推荐卡片分页
const recEntriesRef = ref(null)
const recPage = ref(0)
const REC_CARD_MIN = 160
const REC_CARD_MAX = 220
const REC_GAP = 12

// 容器宽度必须存为响应式 ref：computed 依赖它后，任何宽度变化（哪怕 1px）
// 都会触发重算。此前直接在 computed 里读 clientWidth（非响应式依赖），
// 每页张数不变时 computed 不重算，导致 resize 后卡片宽度不更新
const recWrapW = ref(0)

const recLayout = computed(() => {
  const w = recWrapW.value
  if (!w) return { per: 5, cardW: 200 }
  // 卡宽 ≥ MIN 时一页能容纳的最大张数
  const per = Math.max(1, Math.floor((w + REC_GAP) / (REC_CARD_MIN + REC_GAP)))
  let cardW = (w - (per - 1) * REC_GAP) / per
  // 窗口偏窄时均分宽会超出上限：把卡宽压到 MAX，行尾留白（等宽约束下无更优解）
  if (cardW > REC_CARD_MAX) cardW = REC_CARD_MAX
  return { per, cardW }
})

const recTotalCards = computed(() => {
  // daily + hidden_gem + weather + moods（天气卡常显）
  return 3 + moods.length
})

const recMaxPage = computed(() => {
  return Math.max(0, Math.ceil(recTotalCards.value / recLayout.value.per) - 1)
})

// 每页张数变化（窗口 resize）时收拢越界页码
watch(recMaxPage, (m) => {
  if (recPage.value > m) recPage.value = m
})

const recTrackStyle = computed(() => {
  const { per, cardW } = recLayout.value
  const offset = recPage.value * per * (cardW + REC_GAP)
  return {
    transform: `translateX(-${offset}px)`,
    transition: 'transform 0.35s ease',
    '--rec-card-w': `${cardW}px`
  }
})

// 首页普通网格（最近播放 / 专辑 / AI 推荐）响应式：卡片宽度随容器变化，比例固定
const homeRef = ref(null)
const homeCardW = ref(170)
const HOME_CARD_MIN = 170
const HOME_GAP = 4

function updateHomeGrid() {
  const w = homeRef.value?.clientWidth || 0
  if (!w) return
  const per = Math.max(1, Math.floor((w + HOME_GAP) / (HOME_CARD_MIN + HOME_GAP)))
  homeCardW.value = (w - (per - 1) * HOME_GAP) / per
}

const homeStyle = computed(() => ({
  '--music-card-w': `${homeCardW.value}px`,
  '--home-card-w': `${homeCardW.value}px`
}))

let resizeObserver = null
let homeResizeObserver = null
let previewSlotTimer = null
onMounted(() => {
  // rec-entries 位于 v-else（曲库非空）分支内，曲库异步加载完成后才挂载——
  // onMounted 时它可能还不存在；用 watch 捕获元素出现时机再 observe
  // （ResizeObserver 首次 observe 会立即派发一次当前尺寸，recWrapW 随之就位）
  resizeObserver = new ResizeObserver(entries => {
    for (const e of entries) recWrapW.value = e.contentRect.width
  })
  watch(recEntriesRef, (el) => {
    if (el) resizeObserver.observe(el)
  }, { immediate: true })
  homeResizeObserver = new ResizeObserver(updateHomeGrid)
  if (homeRef.value) homeResizeObserver.observe(homeRef.value)
  // 首次加载推荐卡片封面。loadPreviews 内部会判断缓存是否过期：
  //  - 缓存有效 → 直接用 store 缓存的数据，不重复请求
  //  - 缓存过期/不存在 → 拉取最新 previews
  aiStore.loadPreviews()

  // 半小时批次槽检查：整点/半点批次变化后自动 force 刷新推荐卡片
  // （每日推荐按日期批次、其余类别按半小时批次，槽变化即代表后端已换新一批）
  const SLOT_MS = 30 * 60 * 1000
  let lastSlot = Math.floor(Date.now() / SLOT_MS)
  previewSlotTimer = setInterval(() => {
    const cur = Math.floor(Date.now() / SLOT_MS)
    if (cur !== lastSlot) {
      lastSlot = cur
      // 生成中先不刷新，结束时统一刷新
      if (!isGeneratingVectors.value) aiStore.loadPreviews(true)
    }
  }, 60 * 1000)
})
onUnmounted(() => {
  if (resizeObserver) resizeObserver.disconnect()
  if (homeResizeObserver) homeResizeObserver.disconnect()
  if (previewSlotTimer) clearInterval(previewSlotTimer)
})

// 推荐预览数据（单一数据源：ai store）
const recPreviews = computed(() => aiStore.previews)
const coverColors = computed(() => aiStore.coverColors)

// 推荐封面加载状态：加载中卡片内部显示骨架内容，加载完成切换为真实内容
const recPreviewsLoading = computed(() => aiStore.previewsLoading)

// 无向量时不展示推荐卡片（避免占位卡被误认为真实推荐）
const hasVectors = computed(() => (aiStore.embeddingStatus.done || 0) > 0)

// 向量生成中：隐藏推荐卡片与入口，生成结束后再统一刷新，避免过程中卡片跳动
const isGeneratingVectors = computed(() =>
  generatingEmbeddings.value ||
  !!aiStore.embeddingStatus.text_processing ||
  !!aiStore.embeddingStatus.audio_processing ||
  !!aiStore.embeddingStatus.image_processing ||
  !!aiStore.embeddingStatus.generating
)
const showRecCards = computed(() => hasVectors.value && !isGeneratingVectors.value)

// 后端空闲态（与是否正在生成本地标志无关）
const statusIdle = computed(() => {
  const st = aiStore.embeddingStatus
  return (st.pending || 0) === 0 && !st.text_processing && !st.audio_processing && !st.image_processing && !st.generating
})

// 自愈：轮询是单实例的，切换页面时 onActivated 新建轮询会顶掉带复位回调的旧轮询，
// 导致 generatingEmbeddings 永久为 true（横幅常驻 ✅已完成、推荐卡永久隐藏）。
// 因此只要后端回到空闲态，就强制复位本地标志并刷新推荐数据。
watch(statusIdle, (idle) => {
  if (!idle || !generatingEmbeddings.value) return
  generatingEmbeddings.value = false
  aiStore.stopPolls()
  aiStore.loadRecommendations()
  aiStore.loadPreviews(true)
})

// 骨架 → 真实卡片时播放一次性入场动画：动画结束后移除类，
// 避免 keep-alive 切回首页时 DOM 重挂导致动画重播
const cardsRevealed = ref(false)
let revealTimer = null
watch(recPreviewsLoading, (loading) => {
  if (!loading) {
    cardsRevealed.value = true
    if (revealTimer) clearTimeout(revealTimer)
    revealTimer = setTimeout(() => {
      cardsRevealed.value = false
      revealTimer = null
    }, 700)
  }
})

// 启动时从 store 缓存恢复预览数据（store 内部处理 localStorage）
aiStore.loadPreviews()

/**
 * 读取推荐列表派生的封面数据（由 RecommendPlaylistView 调用 store.updateCoverFromRecommend），
 * 覆盖 previews 中对应模式的卡片，确保封面 = 推荐列表榜首。
 * 注意：此逻辑已迁移至 ai store 的 updateCoverFromRecommend 方法，
 * 首页通过 computed 直接读取 store 的 previews 数据。
 */

function getPreview(key) {
  const pv = recPreviews.value
  if (key === 'daily') return pv.daily
  if (key === 'hidden_gem') return pv.hidden_gem
  return pv.moods?.[key] || null
}

function getCoverStyle(key) {
  const c = coverColors.value[key]
  if (!c) return {}
  return { '--card-bg': c.mid || c.shadow }
}

// 顶部语言推荐（取播放量最高的 3 种语言）
const topLangs = computed(() => {
  const langs = aiStore.embeddingStatus.langs || []
  if (langs.length === 0) return []
  const top = langs.slice(0, 3)
  return top.map(code => ({
    code,
    label: LANG_NAME_MAP[code] || code,
  }))
})

async function handleGenerateEmbeddings() {
  // 生成进行中：忽略重复点击，避免轮询定时器叠加
  if (generatingEmbeddings.value) {
    ElMessage.warning('向量生成中，请稍候...')
    return
  }
  // 先获取当前模型路径配置
  let modelPath = '默认路径'
  try {
    const res = await fetch(apiUrl('/api/ai/model-dir'))
    if (res.ok) {
      const data = await res.json()
      modelPath = data.model_cache_dir || '%APPDATA%\\melodybox\\models'
    }
  } catch {}

  const trackCount = libraryStore.tracks.length
  const tooSmall = trackCount > 0 && trackCount < 50
  const resourceTip = '生成期间会持续占用 CPU / GPU 与内存，可能出现界面卡顿或播放不顺畅，建议在空闲时进行。'
  try {
    await modal.confirm({
      title: tooSmall ? '曲库较小，仍要生成向量？' : '确认生成 AI 向量',
      message: tooSmall
        ? `当前音乐库共 ${trackCount} 首，样本较少，AI 推荐的结果可能比较有限。\n\n即将为所有歌曲生成文本、音频与封面特征向量，首次运行需下载 AI 模型 EmbeddingGemma 2（约 760MB）。\n\n${resourceTip}\n\n模型存放路径: ${modelPath}`
        : `即将为所有歌曲生成文本、音频与封面特征向量，首次运行需下载 AI 模型 EmbeddingGemma 2（约 760MB）。\n\n${resourceTip}\n\n模型存放路径: ${modelPath}\n\n当前曲库共 ${trackCount} 首歌曲，生成后可启用AI智能推荐。`,
      confirmText: tooSmall ? '仍要生成' : '开始生成',
    })
  } catch {
    return  // 用户取消
  }

  generatingEmbeddings.value = true
  // 先清掉可能残留的旧轮询，再启动新的（单实例）
  aiStore.stopPolls()
  // 启动模型下载进度轮询（generateEmbeddings 内部先下载模型再生成向量）
  aiStore.pollDownloadProgress(1500)
  await aiStore.generateEmbeddings()
  // 轮询状态直到完成（短任务用 1 秒，剩余时间才能平滑更新）
  const stop = aiStore.pollEmbeddingStatus(1000, async () => {
    generatingEmbeddings.value = false
    await aiStore.loadRecommendations()
  })
  // 如果 generateEmbeddings 已经完成（pending=0 且音频也完成的情况），即时清理
  setTimeout(async () => {
    await aiStore.loadEmbeddingStatus()
    if (aiStore.embeddingStatus.pending === 0 && !aiStore.embeddingStatus.audio_processing && !aiStore.embeddingStatus.image_processing && !aiStore.embeddingStatus.generating) {
      stop()
      generatingEmbeddings.value = false
      await aiStore.loadRecommendations()
    }
  }, 500)
}

async function copyInstallCmd() {
  const cmd = 'pip install onnxruntime-gpu tokenizers pillow'
  try {
    await navigator.clipboard.writeText(cmd)
    alert('已复制: ' + cmd)
  } catch {
    prompt('请复制以下命令运行:', cmd)
  }
}

function playAiTrack(track) {
  // 优先在本地曲库查找（指纹去重后本地优先）
  const allTracks = libraryStore.allTracks
  if (allTracks.length === 0) return
  // 先用 file_path 精确匹配
  let idx = allTracks.findIndex(t => t.path === track.file_path)
  // 回退：用 song_id 匹配
  if (idx === -1) {
    idx = allTracks.findIndex(t => t.id === track.song_id)
  }
  if (idx !== -1) {
    playerStore.playAll(allTracks, idx)
  }
}

// 监听曲库变化，曲库更新后自动刷新推荐
watch(() => libraryStore.tracks.length, async (newLen, oldLen) => {
  // 仅在曲库从 0 → 有数据时触发（初次加载）
  if (newLen > 0 && oldLen === 0) {
    await aiStore.loadEmbeddingStatus()
    if (aiStore.embeddingStatus.pending === 0) {
      await aiStore.loadRecommendations()
    }
  }
})

// embedding 就绪后加载推荐预览（文本完成且音频/封面都不在处理时才刷新）
watch(() => aiStore.embeddingStatus.pending, (pending, oldPending) => {
  if (pending === 0 && oldPending > 0 && !aiStore.embeddingStatus.audio_processing && !aiStore.embeddingStatus.image_processing) {
    aiStore.loadPreviews(true)
  }
})

// 文本与音频全部生成结束后，再统一刷新推荐与卡片
watch(isGeneratingVectors, (active, wasActive) => {
  if (wasActive && !active) {
    aiStore.loadRecommendations()
    aiStore.loadPreviews(true)
  }
})

// 首页在 keep-alive 中时，扫描后的自动向量生成不会主动推送状态：切回时刷新一次
onActivated(async () => {
  await aiStore.loadEmbeddingStatus()
  if ((aiStore.embeddingStatus.done || 0) > 0 && !isGeneratingVectors.value) {
    aiStore.loadPreviews()
  }
  // 自动补齐正在后台跑：启动 1 秒轮询，保证进度与剩余时间可见
  if (aiStore.embeddingStatus.text_processing || aiStore.embeddingStatus.audio_processing || aiStore.embeddingStatus.image_processing || aiStore.embeddingStatus.generating) {
    aiStore.pollEmbeddingStatus(1000, async () => {
      generatingEmbeddings.value = false
      await aiStore.loadEmbeddingStatus()
      await aiStore.loadRecommendations()
      aiStore.loadPreviews(true)
    })
  }
})
</script>

<style scoped>
.home-view { padding-bottom: 120px; }
.home-view__header { margin-bottom: 32px; padding-left: var(--page-pad-x, 12px); }
.home-view__header h1 { font-size: 28px; font-weight: 700; margin: 0 0 4px; }
.subtitle { font-size: 14px; color: var(--text-tertiary); margin: 0; }

.welcome-card {
  text-align: center; padding: 64px 32px;
  background: var(--bg-secondary); border-radius: 16px;
  border: 1px dashed var(--border-color);
}
.welcome-card__icon { color: var(--text-tertiary); margin-bottom: 16px; }
.welcome-card h2 { font-size: 20px; margin-bottom: 8px; }
.welcome-card p { color: var(--text-tertiary); margin-bottom: 24px; font-size: 14px; }



.section { margin-bottom: 36px; }
.section__header {
  display: flex; align-items: center; justify-content: space-between;
  padding-left: var(--page-pad-x, 12px);
  margin-bottom: 16px;
}
.section__header h3 { font-size: 18px; font-weight: 600; margin: 0; }

.tracks-grid { display: flex; flex-wrap: wrap; gap: 4px; }

/* 专辑卡片 */
.album-card {
  width: var(--home-card-w, 170px); cursor: pointer; border-radius: 10px;
  padding: 12px; transition: background 0.2s;
}
.album-card:hover { background: var(--hover-bg); }
.album-card__cover {
  width: 100%; aspect-ratio: 1; border-radius: 8px;
  overflow: hidden; margin-bottom: 10px;
}
.album-card__cover img { width: 100%; height: 100%; object-fit: cover; }
.cover-placeholder {
  width: 100%; height: 100%; background: var(--bg-tertiary);
  display: flex; align-items: center; justify-content: center;
  color: var(--text-tertiary);
}
.album-card__name { font-size: 13px; font-weight: 500; margin-bottom: 2px; }
.album-card__artist { font-size: 12px; color: var(--text-tertiary); }
.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* AI 推荐 */
.section__icon { margin-right: 4px; }

.embedding-banner {
  background: linear-gradient(135deg, var(--accent-color-10, rgba(99, 102, 241, 0.1)), var(--bg-secondary));
  border: 1px solid var(--accent-color-30, rgba(99, 102, 241, 0.3));
  border-radius: 12px; padding: 16px 20px; margin-bottom: 16px;
}
.embedding-banner__content {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  font-size: 13px; color: var(--text-secondary);
}

.progress-bar-wrap {
  height: 6px; background: var(--bg-primary); border-radius: 3px; overflow: hidden;
}
.progress-bar {
  height: 100%; background: var(--accent-color, #6366f1); border-radius: 3px;
  transition: width 0.6s ease;
  min-width: 2%;
}
.progress-bar--active {
  background: linear-gradient(90deg, var(--accent-color, #ba5734), #d98a63);
  background-size: 200% 100%;
  animation: progressShimmer 1.5s ease-in-out infinite;
}
.progress-bar--audio {
  background: linear-gradient(90deg, #10b981, #34d399);
  background-size: 200% 100%;
  animation: progressShimmer 1.5s ease-in-out infinite;
}
.progress-bar--image {
  background: linear-gradient(90deg, #8b5cf6, #a78bfa);
  background-size: 200% 100%;
  animation: progressShimmer 1.5s ease-in-out infinite;
}
@keyframes progressShimmer {
  0%, 100% { background-position: 0% 50%; }
  50% { background-position: 100% 50%; }
}

.progress-bar--indeterminate {
  width: 40% !important;
  animation: indeterminateSlide 1.8s ease-in-out infinite;
}

@keyframes indeterminateSlide {
  0% { margin-left: 0; }
  50% { margin-left: 55%; }
  100% { margin-left: 0; }
}

.ai-track-card {
  position: relative;
  width: var(--home-card-w, 170px);
}

.loading-hint {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  padding: 24px; color: var(--text-tertiary); font-size: 13px;
}

/* ---- 推荐入口卡片 ---- */
.rec-entries-wrap {
  position: relative;
  margin-bottom: 16px;
  padding: 0 var(--page-pad-x, 12px);
}
.rec-entries {
  overflow: hidden;
}
.rec-entries__track {
  display: flex;
  gap: 12px;
  will-change: transform;
}
.rec-entries__arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 10;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 18px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 8px rgba(0,0,0,0.15);
  transition: background 0.2s;
}
.rec-entries__arrow:hover { background: var(--bg-tertiary); }
.rec-entries__arrow--left { left: -12px; }
.rec-entries__arrow--right { right: -12px; }
.rec-entry {
  position: relative;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  background: var(--bg-secondary);
  border: 1px solid transparent;
  cursor: pointer;
  overflow: hidden;
  width: var(--rec-card-w, 200px);
  min-width: var(--rec-card-w, 200px);
  max-width: var(--rec-card-w, 200px);
  flex-shrink: 0;
  scroll-snap-align: start;
}


/* 封面卡片样式 */
.rec-entry--cover .rec-entry__cover-bg {
  position: relative;
  width: 100%;
  aspect-ratio: 1;
  overflow: hidden;
}
.rec-entry__cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.rec-entry__cover-placeholder {
  width: 100%;
  height: 100%;
  background: linear-gradient(135deg, var(--accent-color), #d98a63);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 40px;
}
.rec-entry__cover-placeholder--gem {
  background: linear-gradient(135deg, #7c3aed, #a78bfa);
}

/* 封面取色文字区域 */
.rec-entry--cover .rec-entry__info {
  padding: 12px 14px;
  background: var(--card-bg, var(--bg-secondary));
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
  transition: background 0.3s ease;
}
.rec-entry--cover .rec-entry__info .rec-entry__title {
  color: #fff;
}
.rec-entry--cover .rec-entry__info .rec-entry__subtitle {
  color: rgba(255,255,255,0.7);
}

/* 天气卡片 placeholder 背景 */
.rec-entry__cover-placeholder--weather {
  background: linear-gradient(135deg, #6366f1, #818cf8);
}

/* 天气数据来源署名（和风天气免费版要求） */
.rec-entry__weather-src {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.32);
  backdrop-filter: blur(4px);
  font-size: 10px;
  line-height: 1.5;
  letter-spacing: 0.3px;
  color: rgba(255, 255, 255, 0.82);
  pointer-events: none;
}

/* 加载骨架内容：封面与文字未就绪时显示（行高与真实文字对齐，保证卡片尺寸一致） */
.rec-entry__skeleton-block {
  background: linear-gradient(
    110deg,
    var(--bg-tertiary, #23232d) 8%,
    var(--bg-secondary, #2a2a35) 18%,
    var(--bg-tertiary, #23232d) 33%
  );
  background-size: 200% 100%;
  animation: recSkeletonShimmer 1.4s ease-in-out infinite;
}
.rec-entry__skeleton-cover {
  width: 100%;
  height: 100%;
}
.rec-entry__skeleton-line--title {
  height: 20px;
  width: 70%;
  border-radius: 6px;
  margin-bottom: 3px;
}
.rec-entry__skeleton-line--sub {
  height: 17px;
  width: 45%;
  border-radius: 5px;
}
@keyframes recSkeletonShimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

/* 骨架 → 真实卡片时播放一次透明度渐入（仅透明度，无位移/无高光） */
.rec-entries__track.cards-revealed .rec-entry--cover {
  animation: recCardReveal 0.55s ease-out both;
}
@keyframes recCardReveal {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.rec-entry__title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rec-entry__subtitle {
  font-size: 12px;
  color: var(--text-tertiary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ---- 语言推荐横排 ---- */
.rec-lang-row {
  display: flex;
  gap: 8px;
  margin-bottom: 16px;
  flex-wrap: wrap;
  padding-left: var(--page-pad-x, 12px);
}
.rec-lang-chip {
  padding: 6px 16px;
  border-radius: 20px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  cursor: pointer;
  transition: all 0.2s;
}
.rec-lang-chip:hover {
  border-color: var(--accent-color);
  background: var(--accent-bg);
}
.rec-lang-chip__label {
  font-size: 13px;
  color: var(--text-secondary);
}
.rec-lang-chip:hover .rec-lang-chip__label {
  color: var(--accent-color);
}

/* 资源筛选（全部/本地/云端） */
.src-filter {
  display: flex; gap: 4px;
}
.src-chip {
  padding: 3px 10px;
  border-radius: 12px;
  border: 1px solid var(--border-color);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.2s;
  white-space: nowrap;
}
.src-chip:hover {
  background: var(--hover-bg);
}
.src-chip--active {
  background: var(--accent-color);
  border-color: var(--accent-color);
  color: #fff;
}
</style>
