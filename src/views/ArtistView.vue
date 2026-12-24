<template>
  <div class="artist-view">
    <ListPageHeader
      :title="artist?.name || '艺术家'"
      :show-play-mode="false"
      show-back
      back-fallback="/artists"
      :show-multi-select="true"
      :multi-select-active="multiSelectMode"
      @toggle-multi-select="toggleSelectMode"
      fog-title
    />

    <div v-if="artist" class="artist-content">
      <div class="artist-header">
        <div class="artist-avatar">
          <LazyCover v-if="artist.tracks[0]?.cover" :src="artist.tracks[0].cover" />
          <div v-else class="avatar-placeholder">
            <el-icon size="48"><User /></el-icon>
          </div>
        </div>
        <div class="artist-info">
          <h2 class="page-content-title">{{ artist?.name }}</h2>
          <p>{{ artist.tracks.length }} 首歌曲</p>
          <!-- 操作按钮在信息列内：靠左下贴底、横向排布 -->
          <div class="artist-header__actions">
            <el-button v-ripple type="primary" @click="playAll">播放全部</el-button>
          </div>
        </div>
      </div>

      <!-- 类别 tab（与搜索页同款语言）：歌曲 / 专辑 -->
      <div class="artist-tabs">
        <button v-ripple
          v-for="t in artistTabs"
          :key="t.key"
          class="artist-tab"
          :class="{ active: activeTab === t.key }"
          @click="activeTab = t.key"
        >{{ t.label }}<span class="artist-tab__count">{{ t.count }}</span></button>
      </div>

      <!-- 多选工具栏（歌曲 tab） -->
      <div v-if="activeTab === 'songs' && multiSelectMode && selected.size > 0" class="batch-toolbar">
        <span>已选 <span class="batch-toolbar__count">{{ selected.size }}</span> 首</span>
        <span class="batch-toolbar__actions">
          <el-button v-ripple size="small" @click="batchPlay(artist.tracks.filter(t => selected.has(t.path)))">播放选中</el-button>
          <el-button v-ripple size="small" @click="batchAddQueueNext(artist.tracks.filter(t => selected.has(t.path)))">插播至当前播放后</el-button>
          <el-button v-ripple size="small" @click="batchAddQueue(artist.tracks.filter(t => selected.has(t.path)))">插播至队列末尾</el-button>
          <el-button v-ripple size="small" @click="showAddPlaylistDialog(artist.tracks.filter(t => selected.has(t.path)))">添加到歌单</el-button>
          <el-button v-ripple size="small" @click="selectAll(artist.tracks)">全选</el-button>
          <el-button v-ripple size="small" @click="clearSelection">取消</el-button>
        </span>
      </div>

      <!-- 歌曲列表 -->
      <div v-if="activeTab === 'songs'" class="tracks-list">
        <div
          v-for="(track, index) in artist.tracks"
          :key="track.path"
          class="track-row"
          v-ripple
          :class="{ playing: currentTrack?.path === track.path, 'track-row--ctx-active': contextMenuTarget === track.path, 'track-row--selected': multiSelectMode && isSelected(track) }"
          @dblclick="playTrack(track)"
          @contextmenu.prevent="showContextMenu($event, track, { artistName: artist?.name })"
        >
          <span class="col-index">
            <span class="index-num">{{ index + 1 }}</span>
            <el-icon class="play-icon" v-ripple size="16" @click.stop="playTrack(track)"><VideoPlay /></el-icon>
          </span>
          <span class="col-title">
            <LazyCover v-if="track.cover" :src="track.cover" class="row-cover" :thumb-size="72" />
            <div v-else class="row-cover row-cover--empty"><el-icon size="14"><Headset /></el-icon></div>
            <div class="col-title__text">
              <span class="col-title__name">{{ track.title }}</span>
              <span class="col-title__artist-row">
                <template v-for="(name, ai) in (track.artist || '').split('/').map(s => s.trim()).filter(Boolean)" :key="ai">
                  <router-link v-if="name !== artist?.name" :to="`/artist/${encodeURIComponent(name)}`" class="link col-title__artist">{{ name }}</router-link>
                  <span v-else class="col-title__artist">{{ name }}</span>
                  <span v-if="ai < (track.artist || '').split('/').map(s => s.trim()).filter(Boolean).length - 1" class="col-title__sep"> / </span>
                </template>
              </span>
            </div>
          </span>
          <span class="col-album">
              <router-link :to="`/album/${encodeURIComponent(track.album || '')}`" class="link">{{ track.album || '未知专辑' }}</router-link>
            </span>
            <span class="col-quality">
              <span v-if="track.quality" class="quality-tag" :class="qualityClass(track.quality)">{{ track.quality }}</span>
            </span>
            <span class="col-time">{{ formatDuration(track.duration) }}</span>
            <span class="col-action">
              <AppCheckbox v-if="multiSelectMode" :model-value="isSelected(track)" @update:model-value="toggleSelect(track)" />
            </span>
        </div>
      </div>

      <!-- 专辑网格（从该歌手曲目聚合） -->
      <div v-else class="artist-albums">
        <div
          v-for="al in artistAlbums"
          :key="al.name"
          class="album-card"
          v-ripple
          @click="$router.push(`/album/${encodeURIComponent(al.name)}`)"
        >
          <div class="album-card__cover">
            <LazyCover v-if="al.cover" :src="al.cover" :thumb-size="200" />
            <div v-else class="cover-placeholder">
              <el-icon size="28"><Folder /></el-icon>
            </div>
          </div>
          <div class="album-card__name truncate">{{ al.name }}</div>
          <div class="album-card__meta">{{ al.count }} 首</div>
        </div>
      </div>
    </div>

    <div v-else class="empty-state">
      <p>未找到该歌手信息</p>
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
import { computed, ref } from 'vue'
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

const menuItems = computed(() => buildMenuItems('artist', ctxMenu.value.track, { artistName: artist.value?.name }))

const artist = computed(() => {
  const name = route.params.name
  if (!name) return null
  return libraryStore.getArtist(decodeURIComponent(name))
})

// ==================== 类别 tab：歌曲 / 专辑 ====================
const activeTab = ref('songs')
const artistAlbums = computed(() => {
  if (!artist.value) return []
  const map = new Map()
  for (const t of artist.value.tracks) {
    const name = t.album || '未知专辑'
    if (!map.has(name)) map.set(name, { name, cover: t.cover, count: 0 })
    map.get(name).count++
  }
  return [...map.values()].sort((a, b) => b.count - a.count)
})
const artistTabs = computed(() => [
  { key: 'songs', label: '歌曲', count: artist.value?.tracks.length || 0 },
  { key: 'albums', label: '专辑', count: artistAlbums.value.length }
])

function playTrack(track) {
  if (!artist.value) return
  const idx = artist.value.tracks.findIndex(t => t.path === track.path)
  if (idx !== -1) {
    playerStore.playAll(artist.value.tracks, idx)
  }
}

function playAll() {
  if (artist.value) {
    playerStore.playAll(artist.value.tracks)
  }
}

function ctxAction(action) {
  if (ctxHandler(action)) return
  if (action === 'addToPlaylist') showAddPlaylistDialog(ctxMenu.value.track)
}

// 批量操作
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
.artist-view { padding-bottom: 100px; }

/* 矫正 sticky 怪异：absolute 滚动容器 + static 父级组合下，Chromium 把
   sticky top 当作相对流位置的偏移（top:60px → 实际贴到 120px），
   导致页头与其 frost/fade 雾带整体下移。覆盖为 0 使页头贴上滚动视口顶 */
.artist-view :deep(.list-page-header) { top: 0; }

/* 类别 tab（与搜索页 search-tabs 同款语言；按钮内边距即基准缩进） */
.artist-tabs {
  display: flex; align-items: center; gap: 4px;
  margin-bottom: 16px;
}
.artist-tab {
  position: relative;
  padding: 6px 12px;
  border: none; background: none;
  font-size: var(--fs-sm); color: var(--text-secondary);
  cursor: pointer; border-radius: var(--radius-sm);
  transition: color var(--dur-fast) var(--ease-standard), background var(--dur-fast) var(--ease-standard);
}
.artist-tab:hover { color: var(--text-primary); background: var(--hover-bg); }
.artist-tab.active { color: var(--accent-color); font-weight: var(--fw-semibold); }
.artist-tab.active::after {
  content: '';
  position: absolute; left: 50%; bottom: 0;
  transform: translateX(-50%);
  width: 18px; height: 3px; border-radius: var(--radius-full);
  background: var(--accent-color);
}
.artist-tab__count { margin-left: 4px; font-size: var(--fs-xs); font-weight: var(--fw-regular); color: var(--text-tertiary); }
.artist-tab.active .artist-tab__count { color: var(--accent-color); }

/* 专辑网格（卡片自带 12px 内边距，封面/文字落在基准线） */
.artist-albums { display: flex; flex-wrap: wrap; gap: 8px; }
.album-card {
  width: 170px; cursor: pointer; border-radius: var(--radius-card);
  padding: 12px; transition: background var(--dur-fast) var(--ease-standard);
}
.album-card:hover { background: var(--hover-bg); }
.album-card__cover {
  width: 100%; aspect-ratio: 1; border-radius: var(--radius-md);
  overflow: hidden; margin-bottom: 10px;
  background: var(--bg-tertiary);
}
.album-card__cover :deep(img) { width: 100%; height: 100%; object-fit: cover; }
.cover-placeholder {
  width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center;
  color: var(--text-tertiary);
}
.album-card__name { font-size: var(--fs-sm); font-weight: var(--fw-semibold); margin-bottom: 2px; }
.album-card__meta { font-size: var(--fs-xs); color: var(--text-tertiary); }
.truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.artist-header {
  /* 信息区居左靠上：stretch 让信息列与头像等高，标题贴顶、按钮贴底 */
  display: flex; align-items: stretch; gap: 24px;
  padding-left: var(--page-pad-x, 12px);
  margin-bottom: 32px;
}
.artist-avatar {
  width: 200px; height: 200px; border-radius: 50%; corner-shape: round;
  overflow: hidden; flex-shrink: 0;
  box-shadow: 0 8px 32px rgba(0,0,0,0.3);
}
.artist-avatar img,
.artist-avatar .lazy-cover { width: 100%; height: 100%; object-fit: cover; }
.avatar-placeholder {
  width: 100%; height: 100%;
  background: var(--bg-tertiary);
  display: flex; align-items: center; justify-content: center;
  color: var(--text-tertiary);
}
.artist-info { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; }
.artist-info p { color: var(--text-tertiary); margin: 0; font-size: var(--fs-sm); }
/* 操作按钮：靠左下、横向排布 */
.artist-header__actions { margin-top: auto; display: flex; gap: 8px; flex-shrink: 0; }

.section-header {
  display: flex; align-items: center; justify-content: space-between;
  margin-bottom: 16px;
}
.section-header h3 { font-size: var(--fs-lg); margin: 0; }
.section-header__actions { display: flex; gap: 8px; align-items: center; }

.track-row {
  display: grid;
  grid-template-columns: 40px 1fr 1fr 52px 60px 40px;
  align-items: center;
  /* 与音乐库页同规格：内容落 --page-pad-x 基准线 */
  padding: 0 var(--page-pad-x, 12px);
  height: 64px;
  border-radius: var(--radius-sm);
  transition: background var(--dur-fast) var(--ease-standard);
  content-visibility: auto;
  contain-intrinsic-size: 64px;
  contain: layout style paint;
}
.track-row:hover, .track-row--ctx-active { background: var(--hover-bg); }
/* 多选选中：整行背景高亮（当前播放只染文本，不染背景） */
.track-row.track-row--selected { background: var(--accent-bg); }
.track-row.playing .col-title__name,
.track-row.playing .col-title__artist,
.track-row.playing .col-title__sep,
.track-row.playing .col-album,
.track-row.playing .col-album .link,
.track-row.playing .col-time,
.track-row.playing .col-index .index-num { color: var(--accent-color); }
.track-row--ctx-active { background: var(--hover-bg); }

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
.col-title__text { display: flex; flex-direction: column; min-width: 0; overflow: hidden; }
.col-title__name { font-size: var(--fs-md); line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.col-title__artist-row { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.col-title__artist { font-size: var(--fs-xs); line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.col-title__sep { font-size: var(--fs-xs); color: var(--text-tertiary); }
.row-cover { width: 44px; height: 44px; border-radius: var(--radius-sm); object-fit: cover; flex-shrink: 0; }
.row-cover--empty {
  background: var(--bg-tertiary); display: flex;
  align-items: center; justify-content: center; color: var(--text-tertiary);
}
.col-album { font-size: var(--fs-sm); color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.col-quality { width: 52px; display: flex; align-items: center; justify-content: flex-end; }
.col-time { width: 60px; text-align: right; font-size: var(--fs-sm); color: var(--text-tertiary); font-variant-numeric: tabular-nums; }
.col-action { width: 40px; text-align: center; }
.link { color: var(--text-secondary); text-decoration: none; }
.link:hover { color: var(--accent-color); text-decoration: underline; }

.empty-state { text-align: center; padding: 80px 0; color: var(--text-tertiary); }
</style>
