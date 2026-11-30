const { app, BrowserWindow, ipcMain, dialog, protocol, net, systemPreferences, screen, shell } = require('electron')
const { execSync, exec } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { spawn } = require('child_process')
const http = require('http')

// 本地 Flask 后端健康检查地址（开发与打包均为本机服务）
const FLASK_HEALTH_URL = 'http://127.0.0.1:5000/api/health'

// Windows 应用身份标识：任务栏分组/通知/SMTC 媒体会话归属都依赖它。
// 未设置时打包版会退回 Electron 默认身份，系统媒体浮窗（任务栏悬停播放控件）可能无法正确关联本应用
if (process.platform === 'win32') {
  app.setAppUserModelId('com.melodybox.player')
}

// 开发模式开启 CDP 调试端口（自动化测试/排查用；打包版不开启）
if (!app.isPackaged) {
  app.commandLine.appendSwitch('remote-debugging-port', '9222')
}

// Vite 开发服务器端口由 vite.config.js 写入 .vite-port，避免写死端口被占用/系统预留
function getDevServerUrl() {
  let port = 5200
  try {
    const file = path.join(__dirname, '..', '.vite-port')
    const value = Number.parseInt(fs.readFileSync(file, 'utf8').trim(), 10)
    if (Number.isInteger(value) && value > 0 && value < 65536) port = value
  } catch {}
  return `http://127.0.0.1:${port}`
}

// ==================== Flask 后端管理 ====================

let flaskProcess = null
let flaskStopping = false
let flaskRestarts = 0

function getFlaskPath() {
  // app.isPackaged 是 Electron 官方 API，打包后为 true，开发模式为 false
  if (!app.isPackaged) return null
  const exeName = process.platform === 'win32' ? 'melodybox-api.exe' : 'melodybox-api'
  return path.join(process.resourcesPath, 'flask-dist', exeName)
}

function startFlask() {
  const flaskPath = getFlaskPath()
  if (!flaskPath) {
    return Promise.resolve()
  }
  if (!fs.existsSync(flaskPath)) {
    console.error('[flask] 未找到 Flask 可执行文件:', flaskPath)
    return Promise.resolve()
  }
  flaskStopping = false

  const internalDir = path.join(path.dirname(flaskPath), '_internal')
  // 后端日志落盘：打包版无控制台，stdout/stderr 必须写文件才能排查启动/扫描问题
  // 单文件上限约 5MB，超出则重新开始，避免无限膨胀
  const logFile = path.join(DATA_DIR, 'backend.log')
  try {
    const st = fs.statSync(logFile)
    if (st.size > 5 * 1024 * 1024) fs.rmSync(logFile, { force: true })
  } catch {}
  let logStream = fs.createWriteStream(logFile, { flags: 'a' })
  // 后端崩溃退出后流可能已经被关闭，此时再写会抛 EBADF 让主进程弹错误框
  const writeLog = (chunk) => {
    if (!logStream || logStream.destroyed || !logStream.writable) return
    try { logStream.write(chunk) } catch {}
  }
  writeLog(`\n==== MelodyBox backend started ${new Date().toLocaleString()} ====\n`)

  flaskProcess = spawn(flaskPath, [], {
    cwd: path.dirname(flaskPath),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONHOME: internalDir }
  })

  flaskProcess.stdout.on('data', writeLog)
  flaskProcess.stderr.on('data', writeLog)
  flaskProcess.on('error', err => {
    writeLog(`[flask] 启动失败: ${err.message}\n`)
    console.error('[flask] 启动失败:', err.message)
  })
  flaskProcess.on('exit', code => {
    writeLog(`[flask] exited code=${code}\n`)
    try { logStream.end() } catch {}
    logStream = null
    flaskProcess = null
    // 异常退出自动重启（如模型卸载时的原生崩溃 0xC0000005）：
    // 向量已分批入库，重启后状态端点回到空闲，前端横幅自行消失
    if (!flaskStopping) {
      if (flaskRestarts < 10) {
        flaskRestarts += 1
        const delay = Math.min(2000 * flaskRestarts, 10000)
        writeLog(`[flask] unexpected exit, restarting in ${delay}ms (attempt ${flaskRestarts})\n`)
        setTimeout(() => { startFlask().catch(() => {}) }, delay)
      } else {
        writeLog('[flask] restart limit reached, giving up\n')
      }
    }
  })

  // 等待 Flask 就绪
  return new Promise((resolve) => {
    const check = () => {
      const req = http.get(FLASK_HEALTH_URL, (res) => {
        if (res.statusCode === 200) {
          flaskRestarts = 0
          resolve()
        } else {
          setTimeout(check, 500)
        }
      })
      req.on('error', () => setTimeout(check, 500))
      req.setTimeout(2000, () => { req.destroy(); setTimeout(check, 500) })
    }
    check()
  })
}

function stopFlask() {
  flaskStopping = true
  if (flaskProcess) {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(flaskProcess.pid), '/f', '/t'])
    } else {
      flaskProcess.kill('SIGTERM')
    }
    flaskProcess = null
  }
}

// 开发模式下 Flask 由 start-dev.bat 并行启动，这里等待它就绪
function waitForFlaskReady(timeoutMs = 30000, intervalMs = 250) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs
    const check = () => {
      const req = http.get(FLASK_HEALTH_URL, (res) => {
        res.resume()
        if (res.statusCode === 200) resolve(true)
        else retry()
      })
      req.on('error', retry)
      req.setTimeout(2000, () => { req.destroy(); retry() })
      function retry() {
        if (Date.now() >= deadline) resolve(false)
        else setTimeout(check, intervalMs)
      }
    }
    check()
  })
}

// 本地数据目录：%LOCALAPPDATA%/melodybox/（封面、缩略图等不会被系统清理）
const DATA_DIR = path.join(process.env.LOCALAPPDATA, 'melodybox')

// 封面缓存目录
const coverDir = path.join(DATA_DIR, 'covers')
if (!fs.existsSync(coverDir)) fs.mkdirSync(coverDir, { recursive: true })

// 播放会话持久化（进程重启后仍可恢复上次队列/歌曲/进度）
const playbackFile = path.join(DATA_DIR, 'playback.json')

// ==================== 本地 HTTP 音频服务器 ====================

// Chromium 的 FFmpeg FLAC demuxer 对某些 FLAC 文件无法计算 PTS，导致播放失败。
// 解决方案：服务端用系统 FFmpeg 将 FLAC 实时转码为 WAV (PCM) 再返回给 Audio 元素。

let audioServer = null
let audioServerPort = 0

const AUDIO_MIME = {
  '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.wma': 'audio/x-ms-wma', '.ape': 'audio/ape'
}

// 检测 FFmpeg 可用性（优先使用内嵌的 ffmpeg.exe）
let ffmpegAvailable = false
let ffmpegPath = ''

function getFfmpegPath() {
  // 开发模式：项目根目录的 bin/ffmpeg.exe
  // 打包模式：resources/bin/ffmpeg.exe
  const devPath = path.join(__dirname, '..', 'bin', 'ffmpeg.exe')
  const packagedPath = path.join(process.resourcesPath, 'bin', 'ffmpeg.exe')
  const candidate = app.isPackaged ? packagedPath : devPath
  if (fs.existsSync(candidate)) {
    return candidate
  }
  // 回退到系统 PATH
  return 'ffmpeg'
}

try {
  ffmpegPath = getFfmpegPath()
  execSync(`"${ffmpegPath}" -version`, { stdio: 'ignore', timeout: 5000 })
  ffmpegAvailable = true
} catch {
  ffmpegPath = 'ffmpeg'
  console.warn('[audio-server] FFmpeg 不可用，FLAC 将使用 Chromium 原生解码（可能失败）')
}

// 解析 FLAC STREAMINFO，用于诊断日志
function parseFlacStreaminfo(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r')
    const buf = Buffer.alloc(42)
    fs.readSync(fd, buf, 0, 42, 0)
    fs.closeSync(fd)
    if (!buf.subarray(0, 4).equals(Buffer.from('fLaC'))) return null

    const si = buf.subarray(8, 42)
    const minBlock = si.readUInt16BE(0)
    const maxBlock = si.readUInt16BE(2)
    const byte10 = si[10], byte11 = si[11], byte12 = si[12], byte13 = si[13]
    const sampleRate = (byte10 << 12) | (byte11 << 4) | (byte12 >> 4)
    const channels = ((byte12 & 0x0E) >> 1) + 1
    const bps = ((byte12 & 0x01) << 4) | ((byte13 & 0xF0) >> 4) + 1
    const totalSamplesLow = byte13 & 0x0F
    const totalSamples = (totalSamplesLow * 0x100000000) + si.readUInt32BE(14)
    return { sampleRate, channels, bitsPerSample: bps, totalSamples: Number(totalSamples),
      minBlockSize: minBlock, maxBlockSize: maxBlock,
      duration: totalSamples > 0 ? Number(totalSamples) / sampleRate : 0 }
  } catch { return null }
}

function startAudioServer() {
  return new Promise((resolve, reject) => {
    audioServer = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url, `http://127.0.0.1:${audioServerPort}`)
        if (reqUrl.pathname !== '/audio') { res.writeHead(404); res.end(); return }
        const filePath = reqUrl.searchParams.get('path')
        if (!filePath || !fs.existsSync(filePath)) { res.writeHead(404); res.end(); return }

        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
            'Access-Control-Allow-Headers': 'Range, Content-Type',
            'Access-Control-Max-Age': '86400'
          })
          res.end()
          return
        }

        const stat = fs.statSync(filePath)
        const fileSize = stat.size
        const ext = path.extname(filePath).toLowerCase()
        const range = req.headers.range
        const startTime = parseFloat(reqUrl.searchParams.get('start')) || 0

        // CORS
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('Accept-Ranges', 'bytes')

        // === FLAC 文件：FFmpeg 解码为 WAV（保持原始采样率/位深，无损） ===
        // 注意：忽略 Range 请求，始终返回完整 WAV 流。
        // FFmpeg 输出的 WAV 头部中 data-size 是完整 PCM 大小，截断会导致解码错误（雪花噪音）。
        // Chromium 的 Audio 元素能在 WAV 内部直接 seek，不需要 HTTP Range。
        if (ext === '.flac' && ffmpegAvailable) {
          const info = parseFlacStreaminfo(filePath)
          if (!info) {
            console.warn(`[ffmpeg] FLAC STREAMINFO 解析失败: ${path.basename(filePath)}`)
          }

          const bps = info?.bitsPerSample || 16
          const totalSamples = info?.totalSamples || 0
          const channels = info?.channels || 2
          const sampleRate = info?.sampleRate || 44100
          const bytesPerSample = Math.ceil(bps / 8)
          const pcmCodec = bps >= 32 ? 'pcm_s32le' : bps >= 24 ? 'pcm_s24le' : 'pcm_s16le'

          // 从起点开始的剩余采样数
          const startSample = Math.floor(startTime * sampleRate)
          const remainingSamples = Math.max(0, totalSamples - startSample)
          const wavDataSize = remainingSamples * channels * bytesPerSample
          const wavFileSize = 44 + wavDataSize

          const ffmpegArgs = ['-hide_banner', '-loglevel', 'error']
          if (startTime > 0) {
            // -ss 在 -i 之前：快速关键帧定位
            ffmpegArgs.push('-ss', startTime.toFixed(3))
          }
          ffmpegArgs.push('-i', filePath, '-f', 'wav', '-acodec', pcmCodec, 'pipe:1')

          let ffmpegCleaned = false
          const ffmpeg = spawn(ffmpegPath, ffmpegArgs,
            { stdio: ['ignore', 'pipe', 'pipe'] })

          const cleanupFfmpeg = () => {
            if (ffmpegCleaned) return
            ffmpegCleaned = true
            try { ffmpeg.kill('SIGKILL') } catch {}
            if (!res.writableEnded) {
              try { res.end() } catch {}
            }
          }

          // 客户端断连/关闭时立即清理，防止 write after end
          req.on('close', cleanupFfmpeg)
          res.on('close', cleanupFfmpeg)
          ffmpeg.on('error', () => {
            if (!res.headersSent) { try { res.writeHead(500) } catch {} }
            cleanupFfmpeg()
          })

          ffmpeg.stderr.on('data', d => {
            const msg = d.toString().trim()
            if (msg && !msg.includes('invalid sync code') && !msg.includes('decode_frame() failed')) {
              console.error('[ffmpeg]', msg)
            }
          })

          res.writeHead(200, {
            'Content-Type': 'audio/wav',
            'Content-Length': wavFileSize,
            'Accept-Ranges': 'bytes'
          })
          ffmpeg.stdout.pipe(res)
          return
        }

        // === 非 FLAC / FFmpeg 不可用：直接服务原始文件 ===
        const mime = AUDIO_MIME[ext] || 'application/octet-stream'

        if (range) {
          const parts = range.replace(/bytes=/, '').split('-')
          const start = Math.max(0, parseInt(parts[0]) || 0)
          const end = parts[1] ? Math.min(fileSize - 1, parseInt(parts[1])) : fileSize - 1
          if (start > end || start >= fileSize) {
            res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` })
            res.end(); return
          }
          const isFull = start === 0 && end === fileSize - 1
          if (isFull) {
            res.writeHead(200, { 'Content-Type': mime, 'Content-Length': fileSize })
            const rs = fs.createReadStream(filePath)
            req.on('close', () => rs.destroy())
            res.on('close', () => rs.destroy())
            rs.pipe(res)
          } else {
            res.writeHead(206, {
              'Content-Type': mime,
              'Content-Range': `bytes ${start}-${end}/${fileSize}`,
              'Content-Length': end - start + 1
            })
            const rs = fs.createReadStream(filePath, { start, end })
            req.on('close', () => rs.destroy())
            res.on('close', () => rs.destroy())
            rs.pipe(res)
          }
        } else {
          res.writeHead(200, { 'Content-Type': mime, 'Content-Length': fileSize })
          const rs = fs.createReadStream(filePath)
          req.on('close', () => rs.destroy())
          res.on('close', () => rs.destroy())
          rs.pipe(res)
        }
      } catch {
        if (!res.headersSent) { res.writeHead(500); res.end() }
      }
    })

    // 端口: 优先 51234，被占用则随机
    // 注意：error 只能在 listen 的失败分支里处理，不能再挂全局 error 处理器，
    // 否则会先 reject 掉 Promise，导致下面回退随机端口的逻辑失效
    audioServer.once('listening', () => {
      audioServerPort = audioServer.address().port
      resolve()
    })
    audioServer.once('error', () => {
      audioServer.once('listening', () => {
        audioServerPort = audioServer.address().port
        resolve()
      })
      audioServer.once('error', (err) => {
        console.error('[audio-server] 启动失败:', err.message)
        reject(err)
      })
      audioServer.listen(0, '127.0.0.1')
    })
    audioServer.listen(51234, '127.0.0.1')
  })
}

function stopAudioServer() {
  if (audioServer) {
    audioServer.close()
    audioServer = null
  }
}

let mainWindow = null
let lyricsWindow = null
let _isFullScreen = false
let _lyricsHoverTimer = null
let _lyricsHoverState = false

function stopLyricsHoverWatch() {
  if (_lyricsHoverTimer) {
    clearInterval(_lyricsHoverTimer)
    _lyricsHoverTimer = null
  }
}

// 用光标坐标判断是否在歌词窗口内：窗口可整窗拖拽（drag 区不派发 DOM 事件），
// hover 由主进程计算，保证任意区域都能触发背景/控件栏
function startLyricsHoverWatch() {
  stopLyricsHoverWatch()
  _lyricsHoverTimer = setInterval(() => {
    if (!lyricsWindow || lyricsWindow.isDestroyed()) {
      stopLyricsHoverWatch()
      return
    }
    const { screen } = require('electron')
    const pt = screen.getCursorScreenPoint()
    const b = lyricsWindow.getBounds()
    const inside = pt.x >= b.x && pt.x <= b.x + b.width &&
      pt.y >= b.y && pt.y <= b.y + b.height
    if (inside !== _lyricsHoverState) {
      _lyricsHoverState = inside
      lyricsWindow.webContents.send('lyrics:hover', inside)
    }
  }, 100)
}

// ==================== 桌面歌词窗口 ====================

function getLyricsWindowUrl() {
  const isDev = !app.isPackaged
  if (isDev) {
    return `${getDevServerUrl()}/#/desktop-lyrics`
  }
  return `file://${path.join(__dirname, '..', 'dist', 'index.html')}#/desktop-lyrics`
}

function createLyricsWindow() {
  if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    lyricsWindow.show()
    lyricsWindow.focus()
    return
  }

  // 标记窗口是否成功显示过（防止崩溃触发反馈循环）
  let lyricsLoaded = false

  const { screen } = require('electron')
  const primaryDisplay = screen.getPrimaryDisplay()
  const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize

  lyricsWindow = new BrowserWindow({
    width: 800,
    height: 180,
    x: Math.round((screenWidth - 800) / 2),
    y: screenHeight - 220,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    },
    backgroundColor: '#00000000',
    show: false
  })

  lyricsWindow.setAlwaysOnTop(true, 'screen-saver')
  startLyricsHoverWatch()

  // macOS: 所有工作区可见；Windows: 跳过
  if (process.platform === 'darwin') {
    lyricsWindow.setVisibleOnAllWorkspaces(true)
  }

  const url = getLyricsWindowUrl()
  lyricsWindow.loadURL(url)

  // 渲染进程崩溃处理
  lyricsWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[lyrics] 渲染进程崩溃:', details.reason, details.exitCode)
    stopLyricsHoverWatch()
    if (lyricsWindow && !lyricsWindow.isDestroyed()) {
      lyricsWindow.close()
    }
    lyricsWindow = null
  })

  lyricsWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    console.error('[lyrics] 页面加载失败:', errorCode, errorDescription)
  })

  // 歌词窗口加载完成后通知主窗口：此时再发送歌词结构才可靠
  lyricsWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('lyrics:ready')
    }
  })

  lyricsWindow.once('ready-to-show', () => {
    if (lyricsWindow && !lyricsWindow.isDestroyed()) {
      lyricsWindow.show()
      lyricsLoaded = true
    }
  })

  lyricsWindow.on('closed', () => {
    const wasLoaded = lyricsLoaded
    lyricsWindow = null
    // 只有窗口成功显示后才通知主窗口（防止崩溃反馈循环）
    if (wasLoaded && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('lyrics:windowClosed')
    }
  })
}

function closeLyricsWindow() {
  stopLyricsHoverWatch()
  if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    lyricsWindow.close()
    lyricsWindow = null
  }
}

function updateLyricsData(data) {
  if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    lyricsWindow.webContents.send('lyrics:data', data)
  }
}

// 歌词窗口确认已收到结构：转发给主窗口停止重发
ipcMain.on('lyrics:ack', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('lyrics:ack')
  }
})

// 桌面歌词悬浮控件：转发给主窗口执行播放控制/视图切换
ipcMain.on('lyrics:prev', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lyrics:prev')
})
ipcMain.on('lyrics:next', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lyrics:next')
})
ipcMain.on('lyrics:viewLines', (_event, n) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lyrics:viewLines', n)
})

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    },
    backgroundColor: '#0a0a0a',
    icon: app.isPackaged
      ? path.join(process.resourcesPath, 'icon.png')
      : path.join(__dirname, '..', 'public', 'icon.png'),
    show: false
  })

  const isDev = !app.isPackaged

  if (isDev) {
    mainWindow.loadURL(getDevServerUrl())
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
  })

  // Windows 鼠标侧键 / 系统前进后退：阻止 Chromium 默认的历史导航，
  // 统一转发给渲染进程，由应用内返回链处理（浮层 → 页面层级 → 路由）
  mainWindow.on('app-command', (event, command) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (command !== 'browser-backward' && command !== 'browser-forward') return
    if (event && typeof event.preventDefault === 'function') event.preventDefault()
    mainWindow.webContents.send('app:navigate', command === 'browser-backward' ? 'back' : 'forward')
  })

  // 窗口控制 IPC
  ipcMain.on('window:minimize', () => mainWindow.minimize())
  ipcMain.on('window:maximize', () => {
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize()
  })
  ipcMain.on('window:close', () => mainWindow.close())
  ipcMain.handle('window:isMaximized', () => mainWindow.isMaximized())
  mainWindow.on('maximize', () => mainWindow.webContents.send('window:maximizeChange', true))
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('window:maximizeChange', false))
  // 主窗口关闭即整体退出：桌面歌词窗口开启时 window-all-closed 不会触发，
  // 否则应用会带着后台歌词窗口（backgroundThrottling=false 的 rAF 循环）残留吃满 CPU
  mainWindow.on('closed', () => {
    mainWindow = null
    closeLyricsWindow()
    stopFlask()
    stopAudioServer()
    if (process.platform !== 'darwin') app.quit()
  })
  ipcMain.on('window:fullscreen', () => {
    _isFullScreen = !_isFullScreen
    mainWindow.setFullScreen(_isFullScreen)
  })
  ipcMain.handle('window:isFullscreen', () => _isFullScreen)
  mainWindow.on('enter-full-screen', () => {
    _isFullScreen = true
    mainWindow.webContents.send('window:fullscreenChange', true)
  })
  mainWindow.on('leave-full-screen', () => {
    _isFullScreen = false
    mainWindow.webContents.send('window:fullscreenChange', false)
  })
}

// ==================== 音乐文件扫描 ====================

const AUDIO_EXTENSIONS = ['.mp3', '.flac', '.wav', '.ogg', '.aac', '.m4a', '.wma', '.ape']

function scanDirectory(dirPath, results = []) {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name)
      if (entry.isDirectory()) {
        scanDirectory(fullPath, results)
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase()
        if (AUDIO_EXTENSIONS.includes(ext)) {
          results.push(fullPath)
        }
      }
    }
  } catch (err) {
    console.error('扫描目录出错:', dirPath, err.message)
  }
  return results
}

// 扫描本地音乐文件
ipcMain.handle('music:scan', async (_event, dirPaths) => {
  const allFiles = []
  for (const dir of dirPaths) {
    if (fs.existsSync(dir)) {
      scanDirectory(dir, allFiles)
    }
  }
  return allFiles
})

// 选择文件夹
ipcMain.handle('dialog:selectFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'multiSelections']
  })
  return result.canceled ? [] : result.filePaths
})

// 选择单个文件夹
ipcMain.handle('dialog:selectSingleFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory']
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
})

// 选择音频文件（多选，用于云端曲库管理）
ipcMain.handle('dialog:selectAudioFiles', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择音频文件',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '音频文件', extensions: ['mp3', 'flac', 'wav', 'ogg', 'aac', 'm4a', 'wma', 'opus'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  })
  return result.canceled ? [] : result.filePaths
})

// 选择文件夹（用于云端曲库管理，复用已有 selectFolder，这里加一个语义化别名）
ipcMain.handle('dialog:selectFolderForCloud', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择音乐文件夹',
    properties: ['openDirectory']
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
})

// ==================== 文件路径转音频 URL ====================

// 将本地文件路径转换为 HTTP 音频流 URL
function filePathToUrl(filePath) {
  return `http://127.0.0.1:${audioServerPort}/audio?path=${encodeURIComponent(filePath)}`
}

ipcMain.handle('music:pathToUrl', async (_event, filePath) => {
  return filePathToUrl(filePath)
})

// 暴露音频服务器端口给渲染进程
ipcMain.handle('audio:getPort', () => audioServerPort)
ipcMain.handle('session:savePlayback', (_event, data) => {
  try {
    fs.writeFileSync(playbackFile, JSON.stringify(data ?? {}), 'utf8')
    return true
  } catch {
    return false
  }
})
ipcMain.handle('session:loadPlayback', () => {
  try {
    return JSON.parse(fs.readFileSync(playbackFile, 'utf8'))
  } catch {
    return null
  }
})
ipcMain.handle('system:getRefreshRate', () => {
  try {
    return screen.getPrimaryDisplay().refreshRate
  } catch {
    return null
  }
})

// 桌面歌词窗口 IPC
ipcMain.on('lyrics:open', () => createLyricsWindow())
ipcMain.on('lyrics:close', () => closeLyricsWindow())
ipcMain.on('lyrics:update', (_event, data) => updateLyricsData(data))

// ==================== 光球律动日志窗口 (不透明 + 置顶) ====================
let rhythmDebugWindow = null

function getRhythmDebugUrl() {
  const isDev = !app.isPackaged
  if (isDev) {
    return `${getDevServerUrl()}/#/rhythm-debug`
  }
  return `file://${path.join(__dirname, '..', 'dist', 'index.html')}#/rhythm-debug`
}

function createRhythmDebugWindow() {
  if (rhythmDebugWindow && !rhythmDebugWindow.isDestroyed()) {
    rhythmDebugWindow.show()
    rhythmDebugWindow.focus()
    return
  }

  let rhythmLoaded = false

  const { screen } = require('electron')
  const primaryDisplay = screen.getPrimaryDisplay()
  const { width: screenWidth } = primaryDisplay.workAreaSize

  rhythmDebugWindow = new BrowserWindow({
    width: 360,
    height: 520,
    x: screenWidth - 380,
    y: 60,
    frame: false,
    transparent: false,        // 不透明
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    },
    backgroundColor: '#1a1a2e',
    show: false
  })

  rhythmDebugWindow.setAlwaysOnTop(true, 'screen-saver')

  const url = getRhythmDebugUrl()
  rhythmDebugWindow.loadURL(url)

  rhythmDebugWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[rhythm-debug] 渲染进程崩溃:', details.reason, details.exitCode)
    if (rhythmDebugWindow && !rhythmDebugWindow.isDestroyed()) {
      rhythmDebugWindow.close()
    }
    rhythmDebugWindow = null
  })

  rhythmDebugWindow.once('ready-to-show', () => {
    if (rhythmDebugWindow && !rhythmDebugWindow.isDestroyed()) {
      rhythmDebugWindow.show()
      rhythmLoaded = true
    }
  })

  rhythmDebugWindow.on('closed', () => {
    rhythmDebugWindow = null
  })
}

function closeRhythmDebugWindow() {
  if (rhythmDebugWindow && !rhythmDebugWindow.isDestroyed()) {
    rhythmDebugWindow.close()
    rhythmDebugWindow = null
  }
}

function updateRhythmDebugData(data) {
  if (rhythmDebugWindow && !rhythmDebugWindow.isDestroyed()) {
    rhythmDebugWindow.webContents.send('rhythm:data', data)
  }
}

ipcMain.on('rhythm:open', () => createRhythmDebugWindow())
ipcMain.on('rhythm:close', () => closeRhythmDebugWindow())
ipcMain.on('rhythm:update', (_event, data) => updateRhythmDebugData(data))
ipcMain.on('lyrics:resize', (_event, { width, height }) => {
  if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    // 以窗口中心为锚伸缩：宽度变化时左右对称展开，避免左边缘固定导致位置跳变
    const bounds = lyricsWindow.getBounds()
    const cx = bounds.x + bounds.width / 2
    const cy = bounds.y + bounds.height / 2
    lyricsWindow.setBounds({
      x: Math.round(cx - width / 2),
      y: Math.round(cy - height / 2),
      width,
      height
    })
    // 高度由程序按行数锁定，用户仅可拖动改变宽度
    lyricsWindow.setMinimumSize(200, height)
    lyricsWindow.setMaximumSize(10000, height)
  }
})

// ==================== Windows 主题色 ====================

// 从 DWM 注册表异步读取主题色（与旧 PowerShell 方式读同一个键，但非阻塞）
function readDwmAccentColor() {
  return new Promise((resolve) => {
    exec('reg query "HKCU\\Software\\Microsoft\\Windows\\DWM" /v AccentColor', { timeout: 3000 }, (err, stdout) => {
      if (err) { resolve(null); return }
      // 输出格式: "    AccentColor    REG_DWORD    0xff60b3e2"
      const match = stdout.match(/0x([0-9a-fA-F]{8})/)
      if (!match) { resolve(null); return }
      const dword = parseInt(match[1], 16)
      // AABBGGRR → #RRGGBB
      const r = dword & 0xff
      const g = (dword >> 8) & 0xff
      const b = (dword >> 16) & 0xff
      resolve('#' + [r, g, b].map(c => c.toString(16).padStart(2, '0')).join(''))
    })
  })
}

ipcMain.handle('system:getAccentColor', async () => {
  try {
    return await readDwmAccentColor()
  } catch {
    return null
  }
})

// 系统主题色变化时重新读取 DWM 注册表并推送（事件驱动，异步非阻塞）
systemPreferences.on('accent-color-changed', async (_event, _newColor) => {
  const color = await readDwmAccentColor()
  if (color && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('system:accentColorChanged', color)
  }
})

// ==================== 应用生命周期 ====================

// 外部链接统一交给系统默认浏览器，不在应用内新开窗口
ipcMain.handle('shell:openExternal', (_event, rawUrl) => {
  try {
    const u = new URL(String(rawUrl))
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    shell.openExternal(u.toString())
    return true
  } catch {
    return false
  }
})

app.whenReady().then(async () => {
  // 注册 thumb:// 协议 — 绕过 Flask，Chromium 直接读本地缩略图
  const THUMBS_BASE = path.join(DATA_DIR, 'thumbs')
  const COVERS_BASE = path.join(DATA_DIR, 'covers')
  const _thumbBuilding = new Set()

  function _mimeOf(fp) {
    const ext = path.extname(fp).toLowerCase()
    return ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
  }

  function _serveImage(fp, immutable) {
    return new Response(fs.readFileSync(fp), {
      headers: {
        'Content-Type': _mimeOf(fp),
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
        'Access-Control-Allow-Origin': '*'
      }
    })
  }

  // 用 Electron 内置 nativeImage 补生成缩略图（零额外依赖）
  function _writeThumb(srcPath, dstPath, size) {
    const { nativeImage } = require('electron')
    const img = nativeImage.createFromPath(srcPath)
    if (img.isEmpty()) return
    const ext = path.extname(dstPath).toLowerCase()
    const { width, height } = img.getSize()
    if (!width || !height) return
    const scale = Math.min(size / width, size / height)
    const tmp = dstPath + '.tmp'
    fs.mkdirSync(path.dirname(dstPath), { recursive: true })
    // 原图比目标尺寸小、或 webp（nativeImage 无法编码 webp）→ 直接复制原图
    if (scale >= 1 || ext === '.webp') {
      fs.copyFileSync(srcPath, tmp)
    } else {
      const out = img.resize({
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
        quality: 'good'
      })
      fs.writeFileSync(tmp, ext === '.png' ? out.toPNG() : out.toJPEG(82))
    }
    fs.renameSync(tmp, dstPath)
  }

  function _scheduleThumbBuild(srcPath, dstPath, size) {
    if (_thumbBuilding.has(dstPath)) return
    _thumbBuilding.add(dstPath)
    setImmediate(() => {
      try {
        _writeThumb(srcPath, dstPath, size)
      } catch {
        // 生成失败不影响本次请求（已回退原图）
      } finally {
        _thumbBuilding.delete(dstPath)
      }
    })
  }

  protocol.handle('thumb', (request) => {
    try {
      const u = new URL(request.url)
      const size = u.hostname
      let filename = ''
      try {
        filename = decodeURIComponent(u.pathname.slice(1))
      } catch {
        return new Response('', { status: 400 })
      }
      if (!/^\d+$/.test(size) || /[/\\]/.test(filename) || filename === '') {
        return new Response('', { status: 400 })
      }
      const fp = path.join(THUMBS_BASE, size, filename)
      if (fs.existsSync(fp)) return _serveImage(fp, true)

      // 缩略图缺失（首次访问 / thumbs 被清理）：回退 covers 原图先保证画面，
      // 同时后台补生成该尺寸缩略图，下次请求即命中。
      const original = path.join(COVERS_BASE, filename)
      if (!fs.existsSync(original)) return new Response('', { status: 404 })
      _scheduleThumbBuild(original, fp, Number(size))
      return _serveImage(original, false)
    } catch {
      return new Response('', { status: 500 })
    }
  })

  // 启动 Flask 后端（生产环境自动启动并等待；开发环境由 start-dev.bat 并行启动，这里等它就绪）
  if (!app.isPackaged) {
    await waitForFlaskReady()
  } else {
    await startFlask()
  }

  // 启动本地 HTTP 音频服务器
  await startAudioServer()

  createWindow()
})

app.on('window-all-closed', () => {
  closeLyricsWindow()
  stopFlask()
  stopAudioServer()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  closeLyricsWindow()
  stopFlask()
  stopAudioServer()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})
