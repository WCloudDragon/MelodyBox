const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  // 窗口控制
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onMaximizeChange: (callback) => {
    ipcRenderer.on('window:maximizeChange', (_event, value) => callback(value))
  },
  fullscreen: () => ipcRenderer.send('window:fullscreen'),
  isFullscreen: () => ipcRenderer.invoke('window:isFullscreen'),
  onFullscreenChange: (callback) => {
    ipcRenderer.on('window:fullscreenChange', (_event, value) => callback(value))
  },

  // 鼠标侧键 / 系统前进后退命令（主进程 app-command 转发）
  onAppNavigate: (callback) => {
    const listener = (_event, dir) => callback(dir)
    ipcRenderer.on('app:navigate', listener)
    return () => ipcRenderer.removeListener('app:navigate', listener)
  },

  // 文件夹选择
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),
  selectSingleFolder: () => ipcRenderer.invoke('dialog:selectSingleFolder'),
  selectAudioFiles: () => ipcRenderer.invoke('dialog:selectAudioFiles'),
  selectFolderForCloud: () => ipcRenderer.invoke('dialog:selectFolderForCloud'),

  // 音乐扫描（仅返回文件路径）
  scanMusic: (dirPaths) => ipcRenderer.invoke('music:scan', dirPaths),

  // 文件路径转 melodybox:// 协议 URL
  pathToUrl: (filePath) => ipcRenderer.invoke('music:pathToUrl', filePath),

  // 获取音频服务器端口
  getAudioServerPort: () => ipcRenderer.invoke('audio:getPort'),

  // 播放会话持久化（主进程文件，避免开发端口变化导致 localStorage 隔离）
  savePlaybackSession: (data) => ipcRenderer.invoke('session:savePlayback', data),
  loadPlaybackSession: () => ipcRenderer.invoke('session:loadPlayback'),

  // 获取主显示器刷新率（主进程 screen API，准确值）
  getRefreshRate: () => ipcRenderer.invoke('system:getRefreshRate'),

  // Windows 主题色
  getAccentColor: () => ipcRenderer.invoke('system:getAccentColor'),
  onAccentColorChanged: (callback) => {
    ipcRenderer.on('system:accentColorChanged', (_event, color) => callback(color))
  },

  // 桌面歌词窗口控制（主窗口使用）
  lyricsOpen: () => ipcRenderer.send('lyrics:open'),
  lyricsClose: () => ipcRenderer.send('lyrics:close'),
  lyricsUpdate: (data) => ipcRenderer.send('lyrics:update', data),
  onLyricsWindowClosed: (callback) => {
    ipcRenderer.on('lyrics:windowClosed', () => callback())
  },
  onLyricsReady: (callback) => {
    ipcRenderer.on('lyrics:ready', () => callback())
  },
  // 歌词窗口确认已收到结构，主窗口据此停止重发
  lyricsAck: () => ipcRenderer.send('lyrics:ack'),
  onLyricsAck: (callback) => {
    ipcRenderer.on('lyrics:ack', () => callback())
  },
  // 桌面歌词悬浮控件：发送/接收
  lyricsPrev: () => ipcRenderer.send('lyrics:prev'),
  lyricsNext: () => ipcRenderer.send('lyrics:next'),
  lyricsSetViewLines: (n) => ipcRenderer.send('lyrics:viewLines', n),
  onLyricsPrev: (callback) => { ipcRenderer.on('lyrics:prev', () => callback()) },
  onLyricsNext: (callback) => { ipcRenderer.on('lyrics:next', () => callback()) },
  onLyricsViewLines: (callback) => {
    ipcRenderer.on('lyrics:viewLines', (_event, n) => callback(n))
  },
  onLyricsHover: (callback) => {
    ipcRenderer.on('lyrics:hover', (_event, inside) => callback(inside))
  },

  // 桌面歌词数据接收（歌词窗口使用）
  onLyricsData: (callback) => {
    ipcRenderer.on('lyrics:data', (_event, data) => callback(data))
  },
  lyricsResize: (width, height) => ipcRenderer.send('lyrics:resize', { width, height }),

  // 光球律动日志（主窗口使用）
  rhythmOpen: () => ipcRenderer.send('rhythm:open'),
  rhythmClose: () => ipcRenderer.send('rhythm:close'),
  rhythmUpdate: (data) => ipcRenderer.send('rhythm:update', data),

  // 光球律动日志数据接收（日志窗口使用）
  onRhythmData: (callback) => {
    ipcRenderer.on('rhythm:data', (_event, data) => callback(data))
  },

  // 用系统默认浏览器打开外部链接
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url)
})
