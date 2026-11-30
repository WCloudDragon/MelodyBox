/**
 * 歌词来源选择：内嵌歌词 / 在线逐字歌词（TTML）
 *
 * 约束：
 * - 只用 title / artist / album / duration 发起在线匹配，绝不把内嵌歌词发给后端；
 * - 只在歌曲被播放时按需查询，不做全库扫描/预热；
 * - 内存缓存 + 请求去重；后端另有持久缓存。
 */
import { computed, ref, watch } from 'vue'
import { apiUrl } from '@/config/api'
import { useSettingsStore } from '@/stores/settings'

const MEMORY_LIMIT = 60
const memory = new Map()      // songKey -> { status: 'hit' | 'miss', ttml }
const inflight = new Map()    // songKey -> Promise

function songKey(track) {
  const title = String(track?.title || '').trim()
  const artist = String(track?.artist || '').trim()
  const duration = Math.round(Number(track?.duration) || 0)
  return `${title}|${artist}|${duration}`
}

function remember(key, value) {
  memory.delete(key)
  memory.set(key, value)
  while (memory.size > MEMORY_LIMIT) {
    memory.delete(memory.keys().next().value)
  }
}

async function requestTtml(track) {
  const params = new URLSearchParams({
    title: String(track?.title || ''),
    artist: String(track?.artist || ''),
    album: String(track?.album || ''),
    duration: String(Number(track?.duration) || 0)
  })
  try {
    const res = await fetch(apiUrl(`/api/lyrics/ttml?${params.toString()}`))
    if (!res.ok) return { status: 'miss' }
    const data = await res.json()
    if (data && data.hit && data.ttml) {
      return { status: 'hit', ttml: data.ttml }
    }
    return { status: 'miss' }
  } catch {
    // 断网/后端不可用：静默回退到内嵌歌词
    return { status: 'miss' }
  }
}

export function useLyricsSource(trackRef) {
  const settings = useSettingsStore()
  const onlineText = ref('')
  const onlineState = ref('idle')   // idle | loading | hit | miss
  let activeKey = ''

  const embeddedText = computed(() => trackRef.value?.lyrics || '')

  const order = computed(() => {
    const raw = String(settings.lyricsSourceOrder || 'embedded,ttml')
    const arr = raw.split(',').map(s => s.trim()).filter(Boolean)
    return arr.length ? arr : ['embedded', 'ttml']
  })

  const source = computed(() => {
    for (const item of order.value) {
      if (item === 'embedded' && embeddedText.value) return 'embedded'
      if (item === 'ttml' && settings.enableOnlineLyrics && onlineState.value === 'hit' && onlineText.value) {
        return 'ttml'
      }
    }
    return ''
  })

  const text = computed(() => {
    if (source.value === 'ttml') return onlineText.value
    if (source.value === 'embedded') return embeddedText.value
    return ''
  })

  function applyResult(key, result) {
    if (activeKey !== key) return
    if (result.status === 'hit') {
      onlineText.value = result.ttml
      onlineState.value = 'hit'
    } else {
      onlineText.value = ''
      onlineState.value = 'miss'
    }
  }

  function load(track) {
    onlineText.value = ''
    onlineState.value = 'idle'
    activeKey = ''
    if (!track || !settings.enableOnlineLyrics) return

    // 内嵌优先且已有内嵌歌词：不发起网络查询（省流量、避免无意义请求）
    if (order.value[0] === 'embedded' && embeddedText.value) return

    const key = songKey(track)
    if (!key || key.startsWith('|')) return
    activeKey = key

    const cached = memory.get(key)
    if (cached) {
      applyResult(key, cached)
      return
    }

    onlineState.value = 'loading'
    let pending = inflight.get(key)
    if (!pending) {
      pending = requestTtml(track).finally(() => { inflight.delete(key) })
      inflight.set(key, pending)
    }
    pending.then((result) => {
      // 未命中不写内存缓存：后端已有 7 天负缓存，重新播放时再问一次即可
      if (result.status === 'hit') remember(key, result)
      applyResult(key, result)
    })
  }

  watch(
    () => [songKey(trackRef.value), settings.enableOnlineLyrics, settings.lyricsSourceOrder],
    () => load(trackRef.value),
    { immediate: true }
  )

  return { text, source, onlineState }
}
