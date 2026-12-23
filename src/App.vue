<template>
  <!-- 引导页进出复用全局页面切换动画；应用内部路由切换不触发 -->
  <Transition name="shell" mode="out-in">
    <!-- 桌面歌词独立窗口：只渲染路由视图，无应用外壳 -->
    <div v-if="isDesktopLyricsRoute" key="lyrics" id="melody-box" class="lyrics-only">
      <router-view />
    </div>

    <!-- 首次引导：内容铺满整窗，标题栏浮在最上层（仅拖拽区 + 窗控） -->
    <div v-else-if="isFullscreenRoute" key="welcome" id="melody-box" class="welcome-shell">
      <main class="welcome-shell__body">
        <router-view />
      </main>
      <TitleBar minimal class="welcome-titlebar" />
      <!-- 引导里添加文件夹时仍要能看到扫描进度 -->
      <ProgressPanel :queue-open="false" />
    </div>

    <!-- 正常应用布局 -->
    <div v-else key="app" id="melody-box" :class="{ 'is-electron': isElectron }">
    <TitleBar
      v-if="isElectron"
      :lyrics-visible="panelVisible"
      :immersive="immersive"
      :sidebar-hidden="sidebarMode === 'hidden'"
      @toggle-sidebar="toggleSidebar"
    />
    <div class="app-body">
      <Sidebar :mode="sidebarMode" />
      <main class="main-content" :style="{ marginLeft: sidebarMarginLeft }">
        <router-view v-slot="{ Component, route: currentRoute }">
          <transition name="page" @before-leave="onPageBeforeLeave" @after-enter="onPageAfterEnter">
            <keep-alive include="HomeView,LibraryView,AlbumsView,ArtistsView,SettingsView,FoldersView">
              <component :is="Component" :key="currentRoute.path" />
            </keep-alive>
          </transition>
        </router-view>
      </main>
    </div>
    <PlayerBar ref="playerBarRef" :style="{ zIndex: 1001, marginLeft: playerBarMarginLeft }" :panel-open="panelOpen" :panel-fading="panelFading" :text-shifted="textShifted" :immersive="immersive" />

    <ProgressPanel :queue-open="queueOpen" />

    <!-- 全屏播放面板覆盖层 -->
    <NowPlayingPanel
      :visible="panelVisible"
      :immersive="immersive"
      :inset-left="sidebarMarginLeft"
      @close="handleClose"
      @fly-complete="panelOpen = false"
    />

    <!-- 桌面歌词浮窗 -->
    <DesktopLyrics />

    <!-- 全局模态弹窗 -->
    <ModalDialog
      :visible="modalState.visible"
      :title="modalState.title"
      :message="modalState.message"
      :mode="modalState.mode"
      :confirm-text="modalState.confirmText"
      :cancel-text="modalState.cancelText"
      :danger="modalState.danger"
      :input-type="modalState.inputType"
      :input-placeholder="modalState.inputPlaceholder"
      :input-default="modalState.inputDefault"
      :input-validator="modalState.inputValidator"
      :checkbox-label="modalState.checkboxLabel"
      :checkbox-default="modalState.checkboxDefault"
      :body-component="modalState.bodyComponent"
      :body-props="modalState.bodyProps"
      @confirm="handleModalConfirm"
      @cancel="handleModalCancel"
    />
    </div>
  </Transition>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount, provide, watch, nextTick } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { usePlayerStore } from '@/stores/player'
import { useSettingsStore } from '@/stores/settings'
import { initMediaSession } from '@/utils/mediaSession'
import TitleBar from '@/components/layout/TitleBar.vue'
import Sidebar from '@/components/layout/Sidebar.vue'
import PlayerBar from '@/components/player/PlayerBar.vue'
import NowPlayingPanel from '@/components/player/NowPlayingPanel.vue'
import DesktopLyrics from '@/components/player/DesktopLyrics.vue'
import ProgressPanel from '@/components/ProgressPanel.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import { createModalProvider } from '@/composables/useModal'
import { registerOverlaysCloser } from '@/utils/overlays'

const playerStore = usePlayerStore()
const settingsStore = useSettingsStore()
const route = useRoute()
const router = useRouter()
// 直接用 location.hash 判断，避免路由初始化时序导致 route.name 为 undefined
const isDesktopLyricsRoute = computed(() => {
  return window.location.hash === '#/desktop-lyrics' || route.name === 'desktopLyrics'
})
// 全屏引导类路由：保留标题栏，隐藏侧边栏与播放栏
const isFullscreenRoute = computed(() => !!route.meta?.fullscreen)
const currentTrack = computed(() => playerStore.currentTrack)
const isElectron = computed(() => !!window.electronAPI)

const panelVisible = ref(false)
const panelOpen = ref(false)
const panelFading = ref(false)
const textShifted = ref(false)
const immersive = ref(false)
const coverOriginRect = ref(null)
const playerBarRef = ref(null)
const queueOpen = computed(() => playerBarRef.value?.showQueue ?? false)
const sidebarMode = ref('expanded')
const sidebarMarginLeft = computed(() => (sidebarMode.value === 'hidden' ? '0px' : '240px'))
// 全屏歌词展开时底栏横向拉满整窗（与面板横向展开同步），收起时回到主内容区（随侧边栏状态）
const playerBarMarginLeft = computed(() => (panelVisible.value ? '0px' : sidebarMarginLeft.value))
function toggleSidebar() {
  sidebarMode.value = sidebarMode.value === 'hidden' ? 'expanded' : 'hidden'
}

// ==================== 全屏播放页空闲沉浸状态 ====================
let immersiveTimer = null
function clearImmersiveTimer() {
  if (immersiveTimer) {
    clearTimeout(immersiveTimer)
    immersiveTimer = null
  }
}
function scheduleImmersive() {
  clearImmersiveTimer()
  immersive.value = false
  immersiveTimer = setTimeout(() => {
    immersive.value = true
  }, 5000)
}
function onPanelActivity() {
  if (panelVisible.value) scheduleImmersive()
}
watch(immersive, (v) => {
  document.body.classList.toggle('cursor-hidden', v)
})

watch(panelVisible, (val) => {
  if (val) {
    scheduleImmersive()
    window.addEventListener('mousemove', onPanelActivity, { passive: true })
    window.addEventListener('mousedown', onPanelActivity, { passive: true })
    window.addEventListener('keydown', onPanelActivity, { passive: true })
  } else {
    clearImmersiveTimer()
    immersive.value = false
    window.removeEventListener('mousemove', onPanelActivity)
    window.removeEventListener('mousedown', onPanelActivity)
    window.removeEventListener('keydown', onPanelActivity)
  }
})

provide('toggleNowPlaying', () => {
  // 以 panelVisible（面板实际显示状态）为开关依据：
  // panelOpen 在关闭动画期间一直为 true（控制封面隐身），不能作为开关判断，
  // 否则关闭途中无法再次打开
  if (!panelVisible.value) {
    // 展开：封面隐身 + 文字左移 + 面板显示 + 颜色变白
    if (playerBarRef.value?.coverEl) {
      coverOriginRect.value = playerBarRef.value.coverEl.getBoundingClientRect()
    }
    panelOpen.value = true
    panelFading.value = true
    textShifted.value = true
    panelVisible.value = true
  } else {
    // 关闭：颜色立即恢复渐变动画，封面保持在位移动画完成后恢复
    panelFading.value = false
    textShifted.value = false
    nextTick(() => { panelVisible.value = false })
    // panelOpen 保持 true → 封面隐身直至飞行结束(@fly-complete)
  }
})
provide('coverOriginRect', coverOriginRect)

// 全局模态弹窗
const { state: modalState, handleConfirm: handleModalConfirm, handleCancel: handleModalCancel } = createModalProvider()

function handleClose() {
  panelFading.value = false
  textShifted.value = false
  nextTick(() => { panelVisible.value = false })
}

// 鼠标侧键 / 系统返回：按「模态 → 全屏播放页 → 播放队列 → 页面内部层级 → 路由历史」逐级后退
function handleAppBack() {
  if (modalState.visible) { handleModalCancel(); return }
  if (panelVisible.value) { handleClose(); return }
  if (playerBarRef.value?.showQueue) { playerBarRef.value.closeQueue?.(); return }
  // 页面内部层级（如设置子页）通过可取消事件接管；未接管则走路由历史
  const ev = new CustomEvent('app:back', { cancelable: true })
  window.dispatchEvent(ev)
  if (ev.defaultPrevented) return
  router.back()
}

// 鼠标侧键可能以三种方式到达：Electron app-command IPC、DOM 鼠标事件（button 3/4）、
// 或被鼠标驱动映射成 Alt+←/→。统一入口做去重，避免一次按键触发两次返回。
let _lastNavAt = 0
function triggerAppNavigate(dir) {
  const now = performance.now()
  if (now - _lastNavAt < 180) return
  _lastNavAt = now
  if (dir === 'back') {
    handleAppBack()
  } else if (dir === 'forward' && !modalState.visible && !panelVisible.value
      && !playerBarRef.value?.showQueue) {
    router.forward()
  }
}

function onGlobalMouseNav(e) {
  if (e.button !== 3 && e.button !== 4) return
  e.preventDefault()
  e.stopPropagation()
  triggerAppNavigate(e.button === 3 ? 'back' : 'forward')
}

function onGlobalKeyNav(e) {
  if (!e.altKey || e.ctrlKey || e.metaKey) return
  const el = e.target
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
  let dir = ''
  if (e.key === 'ArrowLeft' || e.key === 'BrowserBack') dir = 'back'
  else if (e.key === 'ArrowRight' || e.key === 'BrowserForward') dir = 'forward'
  if (!dir) return
  e.preventDefault()
  e.stopPropagation()
  triggerAppNavigate(dir)
}

let _offAppNavigate = null

// 跳转到专辑/艺术家/音轨信息时，统一收回全屏播放页与播放队列
registerOverlaysCloser(() => {
  handleClose()
  playerBarRef.value?.closeQueue?.()
})

// ==================== 页面切换过渡动画 ====================

// 记录每个路由路径的 .main-content 滚动位置
const pageScrollMap = {}
// 路由切换前捕获的离开/进入页滚动（beforeEach 写入，过渡钩子读取）
let pendingLeaveScroll = 0
let pendingEnterScroll = 0
// 过渡序列号：快速切换时过滤掉过期回调
let transitionSeq = 0
// 安全兜底定时器
let transitionSafetyTimer = null

/**
 * 在路由真正切换之前保存滚动位置。
 * 注意：快速切换时，上一个过渡的 before-leave 已将 scrollTop 清零且尚未恢复
 * （page-transitioning class 仍在），此时若覆盖 pageScrollMap 会丢失该页的真实位置。
 * 因此过渡窗口期沿用已保存的位置，仅稳定状态下才更新记录。
 */
router.beforeEach((to, from) => {
  if (from.path && from.path !== to.path) {
    const main = document.querySelector('.main-content')
    if (main) {
      const isTransitioning = main.classList.contains('page-transitioning')
      const scroll = isTransitioning ? (pageScrollMap[from.path] ?? main.scrollTop) : main.scrollTop
      pendingLeaveScroll = scroll
      if (!isTransitioning) pageScrollMap[from.path] = scroll
      pendingEnterScroll = pageScrollMap[to.path] ?? 0
    }
  }
  return true
})

/** 统一清理过渡态 */
function _cleanupTransition() {
  if (transitionSafetyTimer) { clearTimeout(transitionSafetyTimer); transitionSafetyTimer = null }
  const main = document.querySelector('.main-content')
  if (!main) return
  const targetScroll = pageScrollMap[route.path] ?? 0
  const capturedSeq = transitionSeq
  main.classList.remove('page-transitioning')
  main.style.removeProperty('--leave-scroll')
  main.style.removeProperty('--enter-scroll')
  // 优先同步恢复滚动：确保内容高度已足够（否则 scrollTop 会被 clamp 到 0，导致位置丢失）。
  // 首页有异步内容渲染时高度可能不足，则延迟到下一帧重试。
  if (main.scrollHeight > targetScroll) {
    main.scrollTop = targetScroll
  } else {
    requestAnimationFrame(() => {
      // 若期间又触发了新过渡（seq 变化），跳过本次恢复，由新过渡完成后统一恢复
      if (transitionSeq === capturedSeq) {
        main.scrollTop = targetScroll
      }
    })
  }
  pendingLeaveScroll = 0
  pendingEnterScroll = 0
}

/**
 * leave 过渡开始：设置 CSS 变量，锁定 overflow，scrollTop 归零。
 */
function onPageBeforeLeave() {
  const main = document.querySelector('.main-content')
  if (!main) return

  const seq = ++transitionSeq
  if (transitionSafetyTimer) { clearTimeout(transitionSafetyTimer); transitionSafetyTimer = null }

  main.classList.add('page-transitioning')
  main.style.setProperty('--leave-scroll', `${pendingLeaveScroll}px`)
  main.style.setProperty('--enter-scroll', `${pendingEnterScroll}px`)
  main.scrollTop = 0

  const spacer = document.getElementById('page-transition-spacer')
  if (spacer) spacer.remove()

  // 兜底：800ms 后强制清理，防止 @after-enter 因取消/中断永不触发
  const capturedSeq = seq
  transitionSafetyTimer = setTimeout(() => {
    if (transitionSeq === capturedSeq) _cleanupTransition()
  }, 800)
}

/**
 * enter 过渡完成：恢复目标页 scrollTop，清理过渡态。
 * 快速切换时旧过渡的 after-enter 可能晚到，延迟一帧再检查 seq：
 * 若期间又有新过渡开始（seq 变化），跳过本次清理，由最后一次过渡负责恢复。
 */
function onPageAfterEnter() {
  const seqAtEnter = transitionSeq
  requestAnimationFrame(() => {
    if (transitionSeq === seqAtEnter) {
      _cleanupTransition()
    }
  })
}

// ==================== 主题色管理 ====================

function applyAccentColor(hex) {
  // 其余变种（hover / 柔底 / 描边 / EP 派生色）由 global.css 的 color-mix 自动跟随
  document.documentElement.style.setProperty('--accent-color', hex)
}

async function fetchAndApplySystemColor() {
  if (!window.electronAPI) return
  const color = await window.electronAPI.getAccentColor()
  if (color) {
    applyAccentColor(color)
  }
}

// ==================== 深色/浅色主题 ====================

const systemColorSchemeQuery = window.matchMedia?.('(prefers-color-scheme: dark)')

function resolveTheme() {
  const t = settingsStore.theme
  if (t === 'system') {
    return systemColorSchemeQuery?.matches ? 'dark' : 'light'
  }
  return t
}

function applyTheme() {
  const actual = resolveTheme()
  const html = document.documentElement
  html.setAttribute('data-theme', actual)
  if (actual === 'dark') {
    html.classList.add('dark')
  } else {
    html.classList.remove('dark')
  }
}

watch(() => settingsStore.theme, applyTheme)

// 监听跟随系统主题色开关
watch(() => settingsStore.followSystemTheme, async (val) => {
  if (val) {
    await fetchAndApplySystemColor()
  } else {
    applyAccentColor(settingsStore.accentColor)
  }
  settingsStore.saveSettings()
})

// 监听手动主题色变更（当不跟随系统时生效）
watch(() => settingsStore.accentColor, (val) => {
  if (!settingsStore.followSystemTheme) {
    applyAccentColor(val)
  }
})

// 监听系统主题色变化（事件驱动，零轮询，零开销）

onMounted(() => {
  playerStore.loadSettings()
  initMediaSession()
  // 初始化主题色
  if (settingsStore.followSystemTheme) {
    fetchAndApplySystemColor()
  } else {
    applyAccentColor(settingsStore.accentColor)
  }
  // 监听系统主题色变化（事件驱动）
  if (window.electronAPI?.onAccentColorChanged) {
    window.electronAPI.onAccentColorChanged((color) => {
      if (settingsStore.followSystemTheme && color) {
        applyAccentColor(color)
      }
    })
  }
  // 初始化深色/浅色主题
  applyTheme()
  // 监听系统色彩方案变化
  systemColorSchemeQuery?.addEventListener('change', applyTheme)

  // 窗口大小改变时更新封面起始位置，确保飞行动画在 resize 后不偏移。
  // 面板打开时底栏拉伸到全宽（marginLeft 0），关闭后底栏要回到 sidebarMarginLeft，
  // 因此按底栏当前左缘与归位后的差值补偿，得到折叠态封面位置
  window.addEventListener('resize', () => {
    const coverEl = playerBarRef.value?.coverEl
    if (panelOpen.value && coverEl) {
      const rect = coverEl.getBoundingClientRect()
      const barEl = coverEl.closest('.player-bar')
      const barLeft = barEl ? barEl.getBoundingClientRect().left : 0
      const dx = parseFloat(sidebarMarginLeft.value) - barLeft
      coverOriginRect.value = {
        left: rect.left + dx,
        top: rect.top,
        width: rect.width,
        height: rect.height
      }
    }
  })

  // 鼠标侧键 / 系统前进后退命令（主进程 app-command 转发）
  _offAppNavigate = window.electronAPI?.onAppNavigate?.((dir) => {
    triggerAppNavigate(dir)
  }) || null

  // 兜底：部分鼠标/驱动不会发 app-command，直接以 DOM 鼠标事件或 Alt+←/→ 到达
  window.addEventListener('mouseup', onGlobalMouseNav, true)
  window.addEventListener('auxclick', onGlobalMouseNav, true)
  window.addEventListener('keydown', onGlobalKeyNav, true)
})

onBeforeUnmount(() => {
  clearImmersiveTimer()
  window.removeEventListener('mousemove', onPanelActivity)
  window.removeEventListener('mousedown', onPanelActivity)
  window.removeEventListener('keydown', onPanelActivity)
  window.removeEventListener('mouseup', onGlobalMouseNav, true)
  window.removeEventListener('auxclick', onGlobalMouseNav, true)
  window.removeEventListener('keydown', onGlobalKeyNav, true)
  if (_offAppNavigate) { _offAppNavigate(); _offAppNavigate = null }
})
</script>

<style>
.cursor-hidden,
.cursor-hidden * {
  cursor: none !important;
}

#melody-box {
  width: 100vw;
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* bg-secondary：TitleBar/雾区色块为半透渐变，透出的窗口底色需与页面背景一致，
     否则半透段会混入深色 bg-primary 形成色差（桌面歌词窗口有 transparent 覆盖） */
  background: var(--bg-secondary);
  color: var(--text-primary);
}

/* ===== 沉浸式顶部布局变量 ===== */
/* --titlebar-h：窗口标题栏高；--content-top：内容视觉起点（TitleBar 底 + 页头上方背景带）。
   main-content 绝对定位上伸至窗口顶，滚动内容可穿到 TitleBar 背后，
   页头雾层（frost）得以从窗口顶开始生效（SaltPlayer 式沉浸标题栏） */
#melody-box {
  --titlebar-h: 36px;
  --playerbar-h: 72px;
  --content-top: calc(var(--titlebar-h) + 24px);
  --content-pad: 32px;   /* main 左右 padding：雾层向两侧外扩的基准（铺满窗口宽） */
}

/* 桌面歌词独立窗口：透明背景，无 flex 布局 */
#melody-box.lyrics-only {
  background: transparent;
  color: #fff;
}

.app-body {
  display: flex;
  flex: 1;
  /* 不裁切溢出：侧边栏需上伸到标题栏背后（窗口边界由 #melody-box 的 overflow:hidden 负责） */
  overflow: visible;
  background: var(--bg-secondary);
  position: relative; /* 供隐藏模式侧边栏/热区做绝对定位 */
}

.main-content {
  /* 绝对定位上伸至窗口顶（相对 .app-body 顶部上移一个 TitleBar 高）：
     滚动视口覆盖整个窗口高度，内容可穿到悬浮 TitleBar 背后；
     padding-top 用 --content-top 让内容视觉起点保持在 TitleBar 底下方 */
  position: absolute;
  top: calc(-1 * var(--titlebar-h));
  left: 0;
  right: 0;
  bottom: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: var(--content-top) var(--content-pad) 0;
  scrollbar-gutter: stable;
  content-visibility: auto;
  background: var(--bg-secondary);
  /* absolute 即 positioned：页面过渡动画（page-enter/leave 的 absolute 化）以此为定位参考 */
  transition: margin-left var(--dur-page) var(--ease-standard);
}
.main-content.page-transitioning {
  overflow: hidden;
}

/* 滚动条样式 */
.main-content::-webkit-scrollbar {
  width: 6px;
}
.main-content::-webkit-scrollbar-track {
  background: transparent;
}
.main-content::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb);
  border-radius: 3px;
}
.main-content::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover);
}

/* ===== 页面切换过渡动画 ===== */
/* absolute 子元素相对 .main-content 滚动视口定位，不随 scrollTop 移动。
   首页等在 main-content 上滚动的页面，离开时用 top 负向偏移复现滚后视觉位置；
   音乐库等页面 main-content 几乎不滚动（--leave-scroll ≈ 0），故不受影响。
   position 必须 !important：列表页根类自带 position:relative（穿透式页头的 CB），
   scoped 编译后特异性 (0,2,0) 会压过本规则，导致动画期间页面保持 relative，
   top/left 沦为偏移（整体右移 32px、下移 24px）→ 过渡中错位、结束才复位 */
.page-enter-active {
  animation: page-enter var(--dur-page) var(--ease-standard) both;
  position: absolute !important;
  top: calc(var(--content-top) - var(--enter-scroll, 0px));
  left: 32px;
  right: 32px;
}
.page-leave-active {
  animation: page-leave var(--dur-normal) var(--ease-standard) both;
  position: absolute !important;
  top: calc(var(--content-top) - var(--leave-scroll, 0px));
  left: 32px;
  right: 32px;
  z-index: 1;
  pointer-events: none;
}

@keyframes page-enter {
  from {
    opacity: 0;
    transform: scale(0.97);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

@keyframes page-leave {
  from {
    opacity: 1;
    transform: scale(1);
  }
  to {
    opacity: 0;
    transform: scale(1.03);
  }
}

/* 引导页进出：与普通页面切换同一套动画（整窗外壳切换，故不套用 .page-* 的定位规则） */
.shell-enter-active {
  animation: page-enter var(--dur-page) var(--ease-standard) both;
}
.shell-leave-active {
  animation: page-leave var(--dur-normal) var(--ease-standard) both;
}

/* 页头 frost（模糊层）与 fade（透明度遮罩层）：两者同为 z:-1，fade 的 DOM 靠后
   画在 frost 之上、页头文字/按钮（流内内容）之下。
   fade 从窗口顶铺到页头底：TitleBar 高度内全浓度（透明 TitleBar 由此供底，
   观感与原不透明标题栏一致），页头区线性渐透明——雾自上而下缓慢显现 */
.lph-fade {
  background: linear-gradient(
    to bottom,
    var(--bg-secondary) 0px,
    var(--bg-secondary) var(--titlebar-h, 36px),
    transparent 100%
  );
}
/* 过渡动画中页面根参与合成动画，Chromium 会禁用后代 backdrop-filter 的采样
   （真模糊不可用，动画结束才恢复）。frost 垫一层玻璃底色近似磨砂观感，
   动画结束 class 移除、底色淡出，真模糊无缝接管 */
.lph-frost { transition: background var(--dur-normal) var(--ease-standard); }
.page-enter-active .lph-frost,
.page-leave-active .lph-frost {
  background: var(--glass-bg);
}

/* ===== 首次引导外壳：内容铺满整窗，标题栏绝对定位浮在上层 ===== */
.welcome-shell { position: relative; background: var(--bg-secondary); }
.welcome-shell__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
/* 提高特异性压过 TitleBar 自身的 scoped position: relative；
   拖拽区与窗控保持可用，内容延伸到窗口最顶端 */
.welcome-shell > .title-bar.welcome-titlebar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
}
</style>
