<template>
  <div class="title-bar" :class="{ 'title-bar--immersive': immersive, 'title-bar--minimal': minimal }" @dblclick="onMaximize">
    <!-- 极简模式（首次引导）：隐藏左上角品牌，仅保留拖拽区与右侧窗控 -->
    <div v-if="!minimal" class="title-bar__brand">
      <img class="title-bar__icon" :src="appIcon" width="16" height="16" alt="" draggable="false" />
      <span class="title-bar__name" :class="{ 'is-hidden': sidebarHidden }">MelodyBox</span>
    </div>
    <button
      v-if="!minimal"
      class="title-btn title-btn--sidebar"
      :class="{ 'is-hidden': sidebarHidden }"
      v-ripple
      :title="sidebarHidden ? '取消隐藏侧边栏' : '隐藏侧边栏'"
      @click="$emit('toggleSidebar')"
      @dblclick.stop
    >
      <el-icon :size="15"><component :is="sidebarHidden ? DArrowRight : DArrowLeft" /></el-icon>
    </button>
    <div class="title-bar__drag"></div>
    <!-- 全局搜索（no-drag；沉浸态与首次引导隐藏，全屏歌词模式保留）。
         绝对定位窗口真居中：flex 两侧 drag 均分会被品牌区宽度挤偏，
         且下拉面板(Teleport 到 body)是窗口居中，输入框必须与之一致 -->
    <div v-if="!immersive && !minimal" class="title-bar__search">
      <GlobalSearch />
    </div>
    <!-- 窗控 Teleport 到 body：title-bar 自身（z:30）创建层叠上下文，会把窗控的
         z:1001 困在内部，对外等效 30，被全屏播放面板（np-overlay z:1000）整体盖住；
         平级渲染后窗控真正浮于面板之上，并跟随 5 秒沉浸逻辑显隐 -->
    <teleport to="body">
      <div
        class="title-bar__controls"
        :class="{ 'title-bar__controls--lyrics': lyricsVisible, 'title-bar__controls--hidden': immersive }"
      >
        <button class="title-btn" v-ripple @click="onFullscreen" :title="isFs ? '退出全屏' : '全屏'">
          <svg v-if="!isFs" width="12" height="12" viewBox="0 0 12 12">
            <polyline points="1,5 1,1 5,1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
            <polyline points="7,1 11,1 11,5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
            <polyline points="11,7 11,11 7,11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
            <polyline points="5,11 1,11 1,7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          </svg>
          <svg v-else width="12" height="12" viewBox="0 0 12 12">
            <polyline points="11,5 7,5 7,1" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
            <polyline points="1,7 5,7 5,11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
          </svg>
        </button>
        <button class="title-btn" v-ripple @click="onMinimize" title="最小化">
          <svg width="12" height="12" viewBox="0 0 12 12"><rect y="5" width="12" height="1.5" fill="currentColor"/></svg>
        </button>
        <button class="title-btn" v-ripple @click="onMaximize" title="最大化">
          <svg v-if="!isMax" width="12" height="12" viewBox="0 0 12 12">
            <rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.5"/>
          </svg>
          <svg v-else width="12" height="12" viewBox="0 0 12 12">
            <rect x="3" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.5"/>
            <rect x="0" y="3" width="9" height="9" fill="var(--bg-secondary)" stroke="currentColor" stroke-width="1.5"/>
          </svg>
        </button>
        <button class="title-btn title-btn--close" v-ripple @click="onClose" title="关闭">
          <svg width="12" height="12" viewBox="0 0 12 12">
            <line x1="1" y1="1" x2="11" y2="11" stroke="currentColor" stroke-width="1.5"/>
            <line x1="11" y1="1" x2="1" y2="11" stroke="currentColor" stroke-width="1.5"/>
          </svg>
        </button>
      </div>
    </teleport>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue'
import { DArrowLeft, DArrowRight } from '@element-plus/icons-vue'
import GlobalSearch from './GlobalSearch.vue'
import appIcon from '@/assets/app-icon-32.png'

const props = defineProps({
  lyricsVisible: { type: Boolean, default: false },
  immersive: { type: Boolean, default: false },
  // 极简模式：隐藏品牌名与搜索，仅保留拖拽条与窗控（首次引导页使用）
  minimal: { type: Boolean, default: false },
  sidebarHidden: { type: Boolean, default: false }
})
defineEmits(['toggleSidebar'])

const isMax = ref(false)
const isFs = ref(false)

onMounted(() => {
  if (window.electronAPI) {
    window.electronAPI.isMaximized().then(v => isMax.value = v)
    window.electronAPI.onMaximizeChange(v => isMax.value = v)
    window.electronAPI.isFullscreen().then(v => isFs.value = v)
    window.electronAPI.onFullscreenChange(v => isFs.value = v)
  }
})

function onMinimize() { window.electronAPI?.minimize() }
function onMaximize() { window.electronAPI?.maximize() }
function onFullscreen() { window.electronAPI?.fullscreen() }
function onClose() { window.electronAPI?.close() }
</script>

<style scoped>
.title-bar {
  position: relative;
  display: flex;
  align-items: center;
  height: 36px;
  /* 背景全透明：顶部的背景色/雾感由页头色块层（.lph-fade，z:-1）透过提供，
     单一渐变源覆盖「窗口顶 → 页头底」，避免分段拼接的浓度接缝。
     z:30 悬浮于 main-content（沉浸式布局，内容穿到标题栏背后）之上 */
  z-index: 30;
  background: transparent;
  -webkit-app-region: drag;
  user-select: none;
  flex-shrink: 0;
}
/* 搜索框绝对居中容器：不参与 flex 流，不受品牌区/窗控宽度影响。
   层级低于全屏播放面板（1000）：全屏页内搜索框应被覆盖（窗控 1001 仍可点） */
.title-bar__search {
  position: absolute;
  left: 50%;
  top: 0;
  transform: translateX(-50%);
  height: 100%;
  display: flex;
  align-items: center;
  z-index: 900;
}
.title-bar__brand {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-left: 16px;
  -webkit-app-region: drag;
}
.title-bar__icon {
  width: 16px;
  height: 16px;
  border-radius: var(--radius-xs);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.14), 0 1px 2px rgba(0, 0, 0, 0.08);
  flex-shrink: 0;
  display: block;
  user-select: none;
}
.title-bar__name {
  font-size: var(--fs-xs);
  font-weight: var(--fw-semibold);
  color: var(--text-secondary);
  letter-spacing: 0.3px;
  display: inline-block;
  /* 品牌字样显隐：参考播放栏切歌信息（渐隐+模糊+位移，双向对称） */
  transition: opacity var(--dur-slow) var(--ease-standard), transform var(--dur-slow) var(--ease-standard), filter var(--dur-slow) var(--ease-standard);
}
.title-bar__name.is-hidden {
  opacity: 0;
  transform: translateX(-10px);
  filter: blur(6px);
  pointer-events: none;
}
/* 侧边栏显隐按钮：与左侧图标/文字垂直居中对齐；展开时贴侧边栏右侧（与导航右内边距对齐），隐藏时滑到应用图标右侧。
   选择器需高于后面的 .title-btn 基础规则，否则尺寸与 transition 会被覆盖 */
.title-btn.title-btn--sidebar {
  --sb-x: 158px;
  position: absolute;
  top: 3px;
  left: 40px;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  corner-shape: round;
  -webkit-app-region: no-drag;
  transform: translateX(var(--sb-x));
  transition: transform var(--dur-page) var(--ease-standard), background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.title-btn.title-btn--sidebar.is-hidden {
  --sb-x: 0px;
}
.title-btn.title-btn--sidebar:hover {
  background: var(--accent-bg);
  color: var(--accent-color);
}
.title-btn.title-btn--sidebar:active {
  background: var(--accent-border);
}
.title-bar__drag { flex: 1; }
.title-bar__controls {
  display: flex;
  position: fixed;
  top: 0;
  right: 0;
  z-index: 1001;
  -webkit-app-region: no-drag;
  user-select: none;
  transition: opacity var(--dur-slow) var(--ease-standard);
}
/* 沉浸态（全屏播放页鼠标静止 5 秒）：窗控淡出，鼠标移动即恢复。
   class 直接绑定在 Teleport 后的窗控元素上（不再经过 .title-bar 后代选择器） */
.title-bar__controls--hidden {
  opacity: 0;
  pointer-events: none;
}
.title-btn {
  width: 46px;
  height: 36px;
  border: none;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.title-btn:hover { background: var(--hover-bg-strong); color: var(--text-primary); }
.title-btn--close:hover { background: #e81123; color: #fff; }

/* 全屏歌词页打开时：按钮颜色与 np-close-btn 统一为白 */
.title-bar__controls--lyrics .title-btn {
  color: rgba(255,255,255,0.7);
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.title-bar__controls--lyrics .title-btn:hover {
  background: rgba(255,255,255,0.15);
  color: #fff;
}
.title-bar__controls--lyrics .title-btn--close:hover {
  background: #e81123;
  color: #fff;
}
  </style>
