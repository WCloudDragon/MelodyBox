<template>
  <!-- 隐藏模式：左侧贴边热区，移入唤出 -->
  <div v-if="mode === 'hidden'" class="sidebar-hotzone" @mouseenter="onHotzoneEnter" @mouseleave="onHotzoneLeave"></div>
  <nav
    class="sidebar"
    :class="{ hidden: mode === 'hidden', revealed }"
    @mouseenter="onSidebarEnter"
    @mouseleave="onSidebarLeave"
  >
    <div class="sidebar__scroll">
    <!-- 主导航 -->
    <div class="sidebar__section">
      <router-link to="/" class="nav-item" v-ripple :class="{ active: $route.path === '/' }">
        <el-icon><HomeFilled /></el-icon>
        <span>推荐</span>
      </router-link>
      <router-link to="/library" class="nav-item" v-ripple :class="{ active: $route.path === '/library' }">
        <el-icon><Headset /></el-icon>
        <span>音乐库</span>
      </router-link>
      <router-link to="/albums" class="nav-item" v-ripple :class="{ active: $route.path === '/albums' }">
        <el-icon><FolderOpened /></el-icon>
        <span>专辑</span>
      </router-link>
      <router-link to="/artists" class="nav-item" v-ripple :class="{ active: $route.path === '/artists' }">
        <el-icon><User /></el-icon>
        <span>艺术家</span>
      </router-link>
      <router-link to="/folders" class="nav-item" v-ripple :class="{ active: $route.path === '/folders' }">
        <el-icon><FolderOpened /></el-icon>
        <span>文件夹</span>
      </router-link>
      <router-link to="/history" class="nav-item" v-ripple :class="{ active: $route.path === '/history' }">
        <el-icon><Timer /></el-icon>
        <span>播放历史</span>
      </router-link>
      <router-link to="/top-plays" class="nav-item" v-ripple :class="{ active: $route.path === '/top-plays' }">
        <el-icon><TrendCharts /></el-icon>
        <span>播放次数</span>
      </router-link>
    </div>

    <!-- 歌单 -->
    <div class="sidebar__section">
      <div class="sidebar__label">
        <span>歌单</span>
        <span class="sidebar__label-actions">
          <el-button v-ripple
            v-if="playlistStore.sortMode === 'custom'"
            :icon="Rank"
            size="small"
            text
            circle
            :type="reorderActive ? 'primary' : 'default'"
            :title="reorderActive ? '完成排序' : '进入排序模式'"
            @click="toggleReorder"
          />
          <el-button v-ripple :icon="Sort" size="small" text circle title="歌单排序" @click="openSortMenu" />
          <el-button v-ripple :icon="Plus" size="small" text circle @click="handleCreatePlaylist" />
        </span>
      </div>
      <div v-if="playlistStore.playlists.length > 0" ref="plListEl" class="playlist-items">
        <router-link
          v-for="pl in displayPlaylists"
          :key="pl.id"
          :to="`/playlist/${pl.id}`"
          :data-id="pl.id"
          class="nav-item"
          v-ripple
          :class="{ active: $route.params.id === pl.id, 'is-system-row': pl.is_system }"
          @mouseenter="playlistStore.ensureTracksLoaded(pl.id)"
        >
          <el-icon v-if="pl.is_system"><StarFilled /></el-icon>
          <img v-else-if="pl.cover_url" :src="pl.cover_url" class="nav-item__cover" />
          <el-icon v-else><Document /></el-icon>
          <span class="truncate">{{ pl.name }}</span>
          <span class="count">{{ pl.track_count ?? pl.tracks.length ?? 0 }}</span>
          <!-- 排序模式：把手占位使数字左移让位 -->
          <span v-if="reorderActive && !pl.is_system" class="pl-drag-handle" @click.stop>
            <el-icon size="14"><DCaret /></el-icon>
          </span>
        </router-link>
      </div>
      <div v-else class="empty-hint">暂无歌单，点击 + 创建</div>
    </div>
    </div>

    <!-- 底部操作 -->
    <div class="sidebar__bottom">
      <router-link to="/settings" class="nav-item" v-ripple :class="{ active: $route.path === '/settings' }">
        <el-icon><Setting /></el-icon>
        <span>设置</span>
      </router-link>
      <button
        class="theme-switch"
        v-ripple
        :title="currentTheme.label"
        @click="cycleTheme"
      >
        <el-icon><component :is="currentTheme.icon" /></el-icon>
        <span class="theme-switch__label">{{ currentTheme.label }}</span>
      </button>
    </div>

    <!-- 歌单排序下拉（复用全局玻璃菜单） -->
    <ContextMenu
      :visible="sortMenu.visible"
      :x="sortMenu.x"
      :y="sortMenu.y"
      :items="sortMenuItems"
      :animated="true"
      @close="sortMenu.visible = false"
      @action="onSortAction"
    />
  </nav>
</template>

<script setup>
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import { Plus, Moon, Sunny, Monitor, Timer, TrendCharts, StarFilled, Sort, Rank, DCaret } from '@element-plus/icons-vue'
import Sortable from 'sortablejs'
import { usePlaylistStore } from '@/stores/playlist'
import { useSettingsStore } from '@/stores/settings'
import { useModal } from '@/composables/useModal'
import ContextMenu from '@/components/music/ContextMenu.vue'

const playlistStore = usePlaylistStore()
const settings = useSettingsStore()
const modal = useModal()

const props = defineProps({
  mode: { type: String, default: 'expanded' }
})

const revealed = ref(false)
let hideTimer = null

const themeOptions = [
  { value: 'light', icon: Sunny, label: '浅色' },
  { value: 'dark', icon: Moon, label: '深色' },
  { value: 'system', icon: Monitor, label: '跟随系统' }
]
const themeOrder = ['light', 'dark', 'system']
const currentTheme = computed(() => themeOptions.find(o => o.value === settings.theme) || themeOptions[2])

function setTheme(value) {
  settings.theme = value
  settings.saveSettings()
}

function cycleTheme() {
  const idx = themeOrder.indexOf(settings.theme)
  const next = themeOrder[(idx + 1) % themeOrder.length]
  setTheme(next)
}

function onHotzoneEnter() {
  if (props.mode !== 'hidden') return
  clearTimeout(hideTimer)
  revealed.value = true
}

function onHotzoneLeave() {
  if (props.mode !== 'hidden') return
  scheduleHide()
}

function onSidebarEnter() {
  if (props.mode !== 'hidden') return
  clearTimeout(hideTimer)
  revealed.value = true
}

function onSidebarLeave() {
  if (props.mode !== 'hidden') return
  scheduleHide()
}

function scheduleHide() {
  clearTimeout(hideTimer)
  hideTimer = setTimeout(() => {
    revealed.value = false
  }, 180)
}

onBeforeUnmount(() => {
  clearTimeout(hideTimer)
})

async function handleCreatePlaylist() {
  try {
    const value = await modal.prompt({
      title: '新建歌单',
      message: '请输入歌单名称',
      confirmText: '创建',
      inputPlaceholder: '我的歌单'
    })
    if (value?.trim()) {
      playlistStore.createPlaylist(value.trim())
    }
  } catch {}
}

// --- 歌单排序：下拉选择模式 + 自定义拖拽 ---
const sortMenu = ref({ visible: false, x: 0, y: 0 })
const reorderActive = ref(false)
const plListEl = ref(null)

const sortMenuItems = computed(() => ([
  { label: '按名称', action: 'name', active: playlistStore.sortMode === 'name' },
  { label: '按修改时间', action: 'updated', active: playlistStore.sortMode === 'updated' },
  { label: '按歌曲数量', action: 'count', active: playlistStore.sortMode === 'count' },
  '-',
  { label: '自定义排序', action: 'custom', active: playlistStore.sortMode === 'custom' },
]))

// 展示顺序：系统歌单（我的收藏）恒置顶，其余按当前模式排序
const displayPlaylists = computed(() => {
  const list = [...playlistStore.playlists]
  const sys = list.filter(p => p.is_system)
  const rest = list.filter(p => !p.is_system)
  const mode = playlistStore.sortMode
  if (mode === 'name') {
    rest.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh-Hans-CN'))
  } else if (mode === 'updated') {
    rest.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
  } else if (mode === 'count') {
    rest.sort((a, b) => (b.track_count || 0) - (a.track_count || 0))
  } else {
    // 自定义：sort_order 升序，老数据同为 0 时回退创建时间
    rest.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0) ||
      String(b.created_at || '').localeCompare(String(a.created_at || '')))
  }
  return [...sys, ...rest]
})

function openSortMenu(e) {
  const rect = e.currentTarget.getBoundingClientRect()
  // 自按钮左下角展开；ContextMenu 自带实测防出屏
  sortMenu.value = { visible: true, x: rect.left, y: rect.bottom + 6 }
}

function onSortAction(mode) {
  sortMenu.value.visible = false
  playlistStore.setSortMode(mode)
  if (mode !== 'custom') reorderActive.value = false
}

function toggleReorder() {
  reorderActive.value = !reorderActive.value
}

let sortable = null
watch([reorderActive, () => playlistStore.playlists.length], async ([active]) => {
  await nextTick()
  if (active && !sortable && plListEl.value) {
    sortable = Sortable.create(plListEl.value, {
      animation: 150,
      handle: '.pl-drag-handle',
      draggable: '.nav-item',
      filter: '.is-system-row',
      ghostClass: 'pl-ghost',
      chosenClass: 'pl-chosen',
      onEnd() {
        if (!plListEl.value) return
        const ids = [...plListEl.value.querySelectorAll('.nav-item')]
          .map(el => Number(el.dataset.id))
          .filter(Boolean)
        if (ids.length) playlistStore.reorderPlaylists(ids)
      }
    })
  } else if (!active && sortable) {
    sortable.destroy()
    sortable = null
  }
})

onBeforeUnmount(() => {
  sortable?.destroy()
  sortable = null
})
</script>

<style scoped>
.sidebar {
  position: absolute;
  /* 上伸到窗口顶、下伸到播放栏底：渐变贯通整个窗口左侧（标题栏透明、播放栏仅覆盖主内容区） */
  top: calc(-1 * var(--titlebar-h, 36px));
  bottom: calc(-1 * var(--playerbar-h, 72px));
  left: 0;
  width: 240px;
  margin: 0;
  display: flex;
  flex-direction: column;
  /* 贴边通栏 + 主题色渐变底（右/下更浓，浅深色主题均随 --bg-secondary 自动适配） */
  background: linear-gradient(215deg,
    color-mix(in srgb, var(--accent-color) 6%, var(--bg-secondary)) 0%,
    color-mix(in srgb, var(--accent-color) 15%, var(--bg-secondary)) 55%,
    color-mix(in srgb, var(--accent-color) 24%, var(--bg-secondary)) 100%);
  border-radius: 0;
  border: none;
  border-right: 1px solid var(--border-color);
  overflow: hidden;
  z-index: 20;
  transition: transform var(--dur-page) var(--ease-standard);
}
.sidebar__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.sidebar__scroll::-webkit-scrollbar { width: 4px; }
.sidebar__scroll::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: 3px;
}

/* 隐藏模式：贴边浮层，移入唤出 */
.sidebar-hotzone {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 40px;
  z-index: 89;
}
.sidebar.hidden {
  transform: translateX(calc(-100% - 18px));
}
.sidebar.hidden.revealed {
  transform: translateX(0);
  z-index: 1002;
}
/* 收起时内容快速淡出，避免滑出过程中露出被裁切的文字/图标 */
.sidebar__scroll,
.sidebar__bottom {
  transition: opacity var(--dur-fast) var(--ease-standard);
}
.sidebar.hidden .sidebar__scroll,
.sidebar.hidden .sidebar__bottom {
  opacity: 0;
}
.sidebar.hidden.revealed .sidebar__scroll,
.sidebar.hidden.revealed .sidebar__bottom {
  opacity: 1;
}
/* 侧边栏上伸到窗口顶，内容需避开标题栏高度后再留 8px */
.sidebar__section:first-child { padding-top: calc(var(--titlebar-h, 36px) + 8px); }
.sidebar__section {
  padding: 8px 12px;
}
.sidebar__label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px;
  font-size: var(--fs-xs);
  text-transform: uppercase;
  letter-spacing: 1px;
  color: var(--text-tertiary);
}
.sidebar__label-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}
.sidebar__label-actions .el-button { margin: 0; }

/* 排序模式：行尾拖拽把手（数字因 auto margin 自然左移让位） */
.pl-drag-handle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 28px;
  margin-right: -4px;
  border-radius: var(--radius-xs);
  color: var(--text-tertiary);
  cursor: grab;
  flex-shrink: 0;
}
.pl-drag-handle:hover { color: var(--text-primary); background: var(--hover-bg-strong); }
.pl-drag-handle:active { cursor: grabbing; }
.pl-ghost { opacity: 0.35; background: var(--accent-bg); }
.pl-chosen { opacity: 0.92; }
.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 40px;
  padding: 0 12px;
  box-sizing: border-box;
  border-radius: var(--radius-md);
  color: var(--text-secondary);
  text-decoration: none;
  font-size: var(--fs-sm);
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
  cursor: pointer;
  margin-bottom: 2px;
}
.nav-item:hover { background: var(--hover-bg-strong); color: var(--text-primary); }
.nav-item.active { background: var(--accent-bg); color: var(--accent-color); }
.nav-item .count {
  margin-left: auto;
  font-size: var(--fs-xs);
  color: var(--text-tertiary);
}
.nav-item__cover {
  width: 1em; height: 1em;
  border-radius: var(--radius-xs);
  object-fit: cover;
  flex-shrink: 0;
}
.truncate {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.empty-hint {
  padding: 12px 8px;
  font-size: var(--fs-xs);
  color: var(--text-tertiary);
  text-align: center;
}
.sidebar__bottom {
  padding: 8px 12px 12px;
  flex-shrink: 0;
}

/* 主题切换按钮：单键循环切换，尺寸与 nav-item 一致 */
.theme-switch {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 40px;
  padding: 0 12px;
  box-sizing: border-box;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-secondary);
  font-size: var(--fs-sm);
  text-align: left;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
  margin-bottom: 2px;
}
.theme-switch:hover {
  background: var(--hover-bg-strong);
  color: var(--text-primary);
}
.theme-switch__label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
