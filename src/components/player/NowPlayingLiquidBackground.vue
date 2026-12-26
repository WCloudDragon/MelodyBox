<template>
  <div class="np-bg__liquid" ref="rootRef">
    <canvas class="np-bg__liquid-canvas" ref="canvasRef" aria-hidden="true"></canvas>
  </div>
</template>

<script setup>
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'
import {
  LiquidBackgroundRenderer,
  isLiquidBackgroundSupported
} from '@/utils/liquidBackgroundRenderer'

const props = defineProps({
  // 封面缩略图 URL（thumb://...，需支持 CORS 以读取像素）
  coverUrl: { type: String, default: '' },
  // 非响应式普通对象：由父级 useAudioRhythm 回调持续写入 style / scale / midOpacity / hlOpacity / lowFreq
  rhythm: { type: Object, default: () => ({ style: 'classic', scale: 1, midOpacity: 0.7, hlOpacity: 0.7, lowFreq: 0 }) },
  hasLyrics: { type: Boolean, default: true },
  fps: { type: Number, default: 60 }
})
const emit = defineEmits(['unsupported'])

const rootRef = ref(null)
const canvasRef = ref(null)
let renderer = null
let resizeObserver = null

onMounted(() => {
  if (!canvasRef.value || !isLiquidBackgroundSupported()) {
    emit('unsupported')
    return
  }
  try {
    renderer = new LiquidBackgroundRenderer({
      canvas: canvasRef.value,
      getRhythm: () => props.rhythm,
      getHasLyrics: () => props.hasLyrics,
      getFps: () => props.fps || 60
    })
  } catch {
    renderer = null
    emit('unsupported')
    return
  }

  renderer.setMaxFps(props.fps)
  const el = rootRef.value
  if (el) {
    renderer.resize(Math.max(1, el.clientWidth || 1), Math.max(1, el.clientHeight || 1))
  }
  if (typeof ResizeObserver !== 'undefined' && el) {
    resizeObserver = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect && renderer) {
        renderer.resize(Math.max(1, rect.width), Math.max(1, rect.height))
      }
    })
    resizeObserver.observe(el)
  }
  if (props.coverUrl) renderer.setAlbumImage(props.coverUrl)
})

watch(() => props.coverUrl, (url) => {
  if (renderer && url) renderer.setAlbumImage(url)
})

watch(() => props.fps, (fps) => {
  if (renderer) renderer.setMaxFps(fps)
})

onBeforeUnmount(() => {
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
  if (renderer) {
    renderer.dispose()
    renderer = null
  }
})
</script>

<style scoped>
.np-bg__liquid {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.np-bg__liquid-canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>
