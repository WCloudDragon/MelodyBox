/**
 * 全局 API 配置
 *
 * 服务器地址解析优先级：
 *   1. localStorage['melodybox_api_base'] —— 运行时覆盖（设置页可配）
 *   2. VITE_API_BASE 环境变量 —— 构建期配置
 *   3. 默认 http://127.0.0.1:5000 —— 本地部署
 *
 * 音频服务器（Electron 主进程 51234）与本机绑定，不随 API 地址变化。
 */

const DEFAULT_API_BASE = 'http://127.0.0.1:5000'

export function resolveApiBase() {
  try {
    const saved = localStorage.getItem('melodybox_api_base')
    if (saved && saved.trim()) return saved.trim().replace(/\/+$/, '')
  } catch {}
  return (import.meta.env.VITE_API_BASE || DEFAULT_API_BASE).replace(/\/+$/, '')
}

export const API_BASE = resolveApiBase()

/** 拼接后端接口地址：apiUrl('/api/music/songs') */
export function apiUrl(path) {
  const p = String(path || '').replace(/^\/+/, '')
  return `${API_BASE}/${p}`
}

/** 拼接封面地址（本地路径 → 后端封面接口；已是 http 则原样返回） */
export function coverUrl(path) {
  if (!path) return null
  if (/^https?:\/\//i.test(path)) return path
  return apiUrl(`/api/music/cover?path=${encodeURIComponent(path)}`)
}

// 播放器封面统一使用本地缩略图直读（与预生成缩略图尺寸一致）：原图可达数 MB，
// 快切时走 HTTP 会占用本地服务连接并触发整图解码，这里直接走 thumb:// 协议读小图
export const COVER_THUMB_SIZE = 332

/** HTTP 封面地址 → thumb:// 本地缩略图地址（非本地封面原样返回） */
export function coverThumbUrl(url, size = COVER_THUMB_SIZE) {
  if (!url) return ''
  try {
    const u = new URL(url)
    const coverPath = u.searchParams.get('path')
    if (coverPath) {
      const basename = decodeURIComponent(coverPath).split(/[/\\]/).pop()
      if (basename) return `thumb://${size}/${basename}`
    }
  } catch {}
  return url
}

// ==================== 音频服务（Electron 主进程） ====================

let audioPort = 51234
let portInitialized = false

/** 从 Electron 主进程获取音频服务器端口（浏览器模式回退默认 51234） */
export async function initAudioPort() {
  if (portInitialized) return
  portInitialized = true
  if (window.electronAPI?.getAudioServerPort) {
    try {
      const port = await window.electronAPI.getAudioServerPort()
      if (port) audioPort = port
    } catch {}
  }
}

/** 本地文件路径 → 音频流 URL（Electron 音频服务器，固定本机） */
export function audioUrl(filePath) {
  return `http://127.0.0.1:${audioPort}/audio?path=${encodeURIComponent(filePath)}`
}
