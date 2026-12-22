<template>
  <div class="album-view">
    <ListPageHeader
      :title="album?.name || '专辑'"
      :show-play-mode="false"
      show-back
      back-fallback="/albums"
      :show-multi-select="true"
      :multi-select-active="multiSelectMode"
      @toggle-multi-select="toggleSelectMode"
      fog-title
    />

    <div v-if="album" class="album-content">
      <div class="album-header">
        <div class="album-cover">
          <LazyCover v-if="album.cover" :src="album.cover" />
          <div v-else class="cover-placeholder">
            <el-icon size="48"><Folder /></el-icon>
          </div>
        </div>
        <div class="album-info">
          <h2 class="page-content-title">{{ album?.name }}</h2>
          <p>{{ album.artist }} · {{ album.tracks.length }} 首歌曲</p>
          <p v-if="album.year">发行年份：{{ album.year }}</p>
          <!-- 操作按钮在信息列内：靠左下贴底、横向排布 -->
          <div class="album-header__actions">
            <el-button v-ripple type="primary" @click="playAll">播放全部</el-button>
          </div>
        </div>
      </div>

      <!-- 多选工具栏 -->
      <div v-if="multiSelectMode && selected.size > 0" class="batch-toolbar">
        <span>已选 <span class="batch-toolbar__count">{{ selected.size }}</span> 首</span>
        <span class="batch-toolbar__actions">
          <el-button v-ripple size="small" @click="batchPlay(album.tracks.filter(t => selected.has(t.path)))">播放选中</el-button>
          <el-button v-ripple size="small" @click="batchAddQueueNext(album.tracks.filter(t => selected.has(t.path)))">插播至当前播放后</el-button>
          <el-button v-ripple size="small" @click="batchAddQueue(album.tracks.filter(t => selected.has(t.path)))">插播至队列末尾</el-button>
          <el-button v-ripple size="small" @click="showAddPlaylistDialog(album.tracks.filter(t => selected.has(t.path)))">添加到歌单</el-button>
          <el-button v-ripple size="small" @click="selectAll(album.tracks)">全选</el-button>
          <el-button v-ripple size="small" @click="clearSelection">取消</el-button>
        </span>
      </div>

      <!-- 歌曲列表（与艺术家页统一风格，无每首歌封面） -->
      <template v-for="(group, gi) in discGroups" :key="gi">
        <div v-if="discGroups.length > 1" class="disc-header">Disc {{ group.disc }}</div>
        <div
          v-for="(track, index) in group.tracks"
          :key="track.path"
          class="track-row"
          v-ripple
          :class="{ playing: currentTrack?.path === track.path, 'track-row--ctx-active': contextMenuTarget === track.path, 'track-row--selected': multiSelectMode && isSelected(track) }"
          @dblclick="playTrack(track)"
          @contextmenu.prevent="showContextMenu($event, track, { albumName: album?.name })"
        >
          <span class="col-index">
            <span class="index-num">{{ index + 1 }}</span>
            <el-icon class="play-icon" v-ripple size="16" @click.stop="playTrack(track)"><VideoPlay /></el-icon>
          </span>
          <span class="col-title">
            <span class="col-title__name">{{ track.title }}</span>
          </span>
          <span class="col-artist">
            <template v-for="(name, ai) in (track.artist || '').split('/').map(s => s.trim()).filter(Boolean)" :key="ai">
              <router-link :to="`/artist/${encodeURIComponent(name)}`" class="link">{{ name }}</router-link>
              <span v-if="ai < (track.artist || '').split('/').map(s => s.trim()).filter(Boolean).length - 1" class="col-title__sep"> / </span>
            </template>
          </span>
          <span class="col-quality">
            <span v-if="track.quality" class="quality-tag" :class="qualityClass(track.quality)">{{ track.quality }}</span>
          </span>
          <span class="col-time">{{ formatDuration(track.duration) }}</span>
          <span class="col-action">
            <AppCheckbox v-if="multiSelectMode" :model-value="isSelected(track)" @update:model-value="toggleSelect(track)" />
          </span>
        </div>
      </template>
    </div>

    <div v-else class="empty-state">
      <p>未找到该专辑信息</p>
    </div>

    <!-- 右键菜单 -->
    <ContextMenu
      :visible="ctxMenu.visible"
      :x="ctxMenu.x"
      :y="ctxMenu.y"
      :items="menuItems"
      :submenu="ctxMenu.submenu"
      :animated="true"
      @close="hideContextMenu"
      @action="ctxAction"
      @sub-action="subActionHandler"
      @hover-submenu="openArtistSubmenu"
    />
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'
import { useTrackList } from '@/composables/useTrackList'
import { formatDuration, qualityClass } from '@/utils/format'
import { ElMessage } from '@/utils/toast'
import LazyCover from '@/components/LazyCover.vue'
import AppCheckbox from '@/components/AppCheckbox.vue'
import ContextMenu from '@/components/music/ContextMenu.vue'
import ListPageHeader from '@/components/music/ListPageHeader.vue'

const route = useRoute()
const libraryStore = useLibraryStore()
const playerStore = usePlayerStore()
const router = useRouter()
const { currentTrack } = storeToRefs(playerStore)

const { multiSelectMode, selected, ctxMenu, showContextMenu, hideContextMenu, createCtxHandler, openArtistSubmenu, createSubActionHandler, contextMenuTarget, toggleSelectMode, isSelected, toggleSelect, selectAll, clearSelection, buildMenuItems, showAddPlaylistDialog } = useTrackList()

const ctxHandler = createCtxHandler(playerStore, router)
const subActionHandler = createSubActionHandler(router)
const menuItems = computed(() => buildMenuItems('album', ctxMenu.value.track))

const album = computed(() => {
  const name = route.params.id
  if (!name) return null
  return libraryStore.getAlbum(decodeURIComponent(name))
})

const discGroups = computed(() => {
  if (!album.value) return []
  const groups = []
  const discMap = new Map()
  for (const t of album.value.tracks) {
    const d = t.disc_number || 1
    if (!discMap.has(d)) discMap.set(d, [])
    discMap.get(d).push(t)
  }
  for (const [disc, tracks] of discMap) {
    groups.push({ disc, tracks })
  }
  return groups.sort((a, b) => a.disc - b.disc)
})

function playTrack(track) {
  if (!album.value) return
  const idx = album.value.tracks.findIndex(t => t.path === track.path)
  if (idx !== -1) {
    playerStore.playAll(album.value.tracks, idx)
  }
}

function playAll() {
  if (album.value) {
    playerStore.playAll(album.value.tracks)
  }
}

function ctxAction(action) {
  if (ctxHandler(action)) return
  if (action === 'addToPlaylist') showAddPlaylistDialog(ctxMenu.value.track)
}

function batchPlay(tracks) {
  if (!tracks.length) return
  playerStore.playAll(tracks, 0)
}
function batchAddQueue(tracks) {
  tracks.forEach(t => playerStore.addToQueue(t))
  ElMessage.success(`已插播 ${tracks.length} 首至队列末尾`)
  clearSelection()
}
function batchAddQueueNext(tracks) {
  tracks.forEach((t, i) => {
    playerStore.addToQueueNext(t)
  })
  ElMessage.success(`已插播 ${tracks.length} 首至下一位置`)
  clearSelection()
}
</script>

<style scoped>
.album-view { padding-bottom: 100px; }

/* 矫正 sticky 怪异：absolute 滚动容器 + static 父级组合下，Chromium 把
   sticky top 当作相对流位置的偏移（top:60px → 实际贴到 120px），
   导致页头与其 frost/fade 雾带整体下移、顶部露出未模糊的封面。
   覆盖为 0 使页头真正贴上滚动视口顶（窗口顶），与列表页穿透式布局一致 */
.album-view :deep(.list-page-header) { top: 0; }

.album-header {
  /* 信息区居左靠上：stretch 让信息列与封面等高，标题贴顶、按钮贴底 */
  display: flex; align-items: stretch; gap: 24px;
  padding-left: var(--page-pad-x, 12px);
  margin-bottom: 32px;
}
.album-cover {
  width: 200px; height: 200px; border-radius: var(--radius-lg);
  overflow: hidden; flex-shrink: 0;
  box-shadow: 0 8px 32px rgba(0,0,0,0.3);
}
.album-cover img,
.album-cover .lazy-cover { width: 100%; height: 100%; object-fit: cover; }
.cover-placeholder {
  width: 100%; height: 100%;
  background: var(--bg-tertiary);
  display: flex; align-items: center; justify-content: center;
  color: var(--text-tertiary);
}
.album-info { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; }
.album-info p { color: var(--text-tertiary); margin: 0 0 2px; font-size: var(--fs-sm); }
/* 操作按钮：靠左下、横向排布 */
.album-header__actions { margin-top: auto; display: flex; gap: 8px; flex-shrink: 0; }

.section-header {
  display: flex; align-items: center; justify-content: space-between;
  margin-bottom: 16px;
}
.section-header h3 { font-size: var(--fs-lg); margin: 0; }
.section-header__actions { display: flex; gap: 8px; align-items: center; }

.disc-header {
  display: flex; align-items: center;
  padding: 16px 12px 6px;
  font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  color: var(--text-secondary);
  letter-spacing: 0.5px;
}

.track-row {
  display: grid;
  grid-template-columns: 40px 1fr 1fr 52px 60px 40px;
  align-items: center;
  /* 与音乐库页同规格：内容落 --page-pad-x 基准线 */
  padding: 0 var(--page-pad-x, 12px);
  height: 64px;
  border-radius: var(--radius-sm);
  transition: background var(--dur-fast) var(--ease-standard);
  cursor: default;
  content-visibility: auto;
  contain-intrinsic-size: 64px;
  contain: layout style paint;
}
.track-row:hover, .track-row--ctx-active { background: var(--hover-bg); }
/* 多选选中：整行背景高亮（当前播放只染文本，不染背景） */
.track-row.track-row--selected { background: var(--accent-bg); }
.track-row.playing .col-title__name,
.track-row.playing .col-artist,
.track-row.playing .col-artist .link,
.track-row.playing .col-title__sep,
.track-row.playing .col-time,
.track-row.playing .col-index .index-num { color: var(--accent-color); }

.col-index { width: 40px; text-align: center; position: relative; }
.col-index .index-num { font-size: var(--fs-sm); color: var(--text-tertiary); transition: opacity var(--dur-fast) var(--ease-standard); }
.col-index .play-icon {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  cursor: pointer; color: var(--accent-color);
  opacity: 0; pointer-events: none; transition: opacity var(--dur-fast) var(--ease-standard);
}
.track-row:hover .col-index .index-num, .track-row--ctx-active .col-index .index-num { opacity: 0; }
.track-row:hover .col-index .play-icon, .track-row--ctx-active .col-index .play-icon { opacity: 1; pointer-events: auto; }

.col-title { display: flex; align-items: center; gap: 10px; min-width: 0; font-size: var(--fs-md); overflow: hidden; }
.col-title__name { font-size: var(--fs-md); line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 专辑详情不显示封面（特性保留）；歌手占第三列，字号对齐音乐库的专辑列 */
.col-artist { font-size: var(--fs-sm); line-height: 1.3; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: flex; align-items: center; }
/* 多歌手分隔符跟随本列字号（14px）。
   col-artist 是 flex 容器，文本节点首尾空格会被折叠——斜杠两侧用 margin 显式补间距，
   0.28em≈3.9px（对齐 14px 文本的空白宽度；其它页为 inline 容器，空格天然保留） */
.col-artist .col-title__sep { font-size: var(--fs-sm); line-height: 1.3; color: var(--text-tertiary); margin: 0 0.28em; }
.col-quantity { width: 52px; display: flex; align-items: center; justify-content: flex-end; }
.col-quality { width: 52px; display: flex; align-items: center; justify-content: flex-end; }
.col-time { width: 60px; text-align: right; font-size: var(--fs-sm); color: var(--text-tertiary); font-variant-numeric: tabular-nums; }
.col-action { width: 40px; text-align: center; }
.link { color: var(--text-secondary); text-decoration: none; }
.link:hover { color: var(--accent-color); text-decoration: underline; }

.empty-state { text-align: center; padding: 80px 0; color: var(--text-tertiary); }
</style>
