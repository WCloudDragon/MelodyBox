/**
 * 全屏播放页「流体色场」背景渲染器（WebGL2）
 *
 * 视觉与取色管线参考 AMLL（类苹果歌词）的液体背景实现：
 *   1. 封面降采样到 128×128 → 对比度 0.8 / 饱和度 1.5 / 4 遍半径 10 盒式模糊，
 *      得到保留空间分布的模糊色场纹理；
 *   2. 主流体着色器做噪声域扭曲 + 8 次色场采样 + 曝光/色调映射 + gamma；
 *   3. 低分辨率（0.5 渲染精度）渲染到离屏帧缓冲，最终叠加渐变噪声 dither 输出到屏幕；
 *   4. 切歌时新旧封面色场在帧缓冲内交叉淡化。
 *
 * 音频律动不使用 AMLL 的 lowFreqVolume 算法：由组件通过 getRhythm() 传入项目
 * useAudioRhythm 的 { scale, midOpacity, hlOpacity }，映射为 shader 的
 * u_pulse / u_mid / u_hl 三个 uniform。
 */

const ALBUM_TEX_SIZE = 128
const RENDER_SCALE = 0.5
const FLOW_SPEED = 2
const SPRITE_FADE_MS = 200
const BOX_BLUR_RADIUS = 10
const BOX_BLUR_PASSES = 4

const VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec2 a_pos;
out vec2 f_v_coord;

void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
  f_v_coord = (a_pos + 1.0) * 0.5;
}`

// 主流体着色器：算法移植自 AMLL，uniform 改为可读命名并接入项目律动输出
const MAIN_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D u_album;
uniform vec2 u_resolution;
uniform vec2 u_offset;
uniform float u_time;
uniform float u_has_lyric;
uniform float u_warp_boost;
uniform float u_pulse_shift;
uniform float u_zoom;
uniform float u_exposure;
uniform float u_saturation;
uniform float u_out_gain;

out vec4 fragColor;

// 原实现中用 sin/cos 组合构造的旋转矩阵
mat2 rotCosSin(float a) {
  return mat2(cos(a), -sin(a), sin(a), cos(a));
}

float hash(float n) {
  return fract(sin(n) * 43758.5453);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n = i.x + i.y * 57.0;
  return mix(
    mix(hash(n), hash(n + 1.0), f.x),
    mix(hash(n + 57.0), hash(n + 58.0), f.x),
    f.y
  );
}

// 噪声角度 → 采样推进方向；u_warp_boost 为项目律动扭曲增益，无歌词时减弱到约 0.2
vec2 warpDir(vec2 uv, float xCoord) {
  float n = valueNoise(uv * 3.5 + 0.1) * 4.2831
    * mix(0.2, 1.0, u_has_lyric)
    * u_warp_boost;
  n -= xCoord;
  return vec2(cos(n), sin(n));
}

void main() {
  vec2 baseUv = sin(u_time * 0.2) * 0.01 + 0.5 + gl_FragCoord.xy / u_resolution.xy;
  // 当前律动模式：以屏幕中心为锚点轻微缩放色场（呼吸感）；AMLL 模式 u_zoom 固定为 0
  baseUv = (baseUv - 1.0) * (1.0 - u_zoom) + 1.0;

  vec2 uv = baseUv * 0.77 + u_offset;
  uv.x *= u_resolution.x / u_resolution.y;

  float xCoord = gl_FragCoord.x / max(u_resolution.x, u_resolution.y);
  float weightSum = 0.0;
  vec3 color = vec3(0.0);

  // 律动采样偏移：当前律动 = 鼓点脉冲映射；AMLL 模式 = 低频包络 × 0.3（与原实现一致）
  float pulseShift = u_pulse_shift;

  for (int i = 0; i < 8; i++) {
    bool even = (i % 2) == 0;
    vec2 dir = warpDir(uv, xCoord);
    float fi = float(i) / 8.0;

    vec2 sampleOffset = pulseShift * (even ? 1.0 : -1.0)
      * vec2(sin(u_time * 0.2 + 1.5), -cos(u_time * 0.2 + 1.5));
    vec2 sampleUv = -u_time * 0.01
      + 0.8 * (uv * rotCosSin(-u_time * 0.2))
      + sampleOffset;

    color += texture(u_album, sampleUv).xyz;
    weightSum += 4.0 * fi * (1.0 - fi);

    uv += 0.01 * dir * (sin(u_time) * 4.8 + 0.8);
  }

  color /= weightSum;
  // 曝光/饱和度/最终亮度由渲染器按律动模式计算后传入：
  // 当前律动随全频/中频变化；AMLL 模式固定为 1.6 / 1.0 / 0.8（与原实现一致）
  color *= u_exposure;
  color = 1.0 - exp(-color);
  color = pow(color, vec3(2.2));
  float luma = dot(color, vec3(0.299, 0.587, 0.114));
  color = mix(vec3(luma), color, u_saturation);
  color *= u_out_gain;

  fragColor = vec4(color, 1.0);
}`

const BLEND_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D u_src;
uniform float u_lerp;
in vec2 f_v_coord;
out vec4 fragColor;

void main() {
  vec4 c = texture(u_src, f_v_coord);
  fragColor = mix(vec4(c.rgb, 0.0), c, u_lerp);
}`

const DITHER_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D u_src;
in vec2 f_v_coord;
out vec4 fragColor;

// Gradient noise from Jorge Jimenez's presentation
float gradientNoise(in vec2 uv) {
  return fract(52.9829189 * fract(dot(uv, vec2(0.06711056, 0.00583715))));
}

void main() {
  vec4 color = texture(u_src, f_v_coord);
  float dither = (1.0 / 255.0) * gradientNoise(gl_FragCoord.xy) - (0.5 / 255.0);
  color.rgb += dither;
  fragColor = vec4(color.rgb, 1.0);
}`

function clamp01(v) {
  return Math.max(0, Math.min(1, v))
}

class ShaderProgram {
  constructor(gl, vertexSource, fragmentSource, label) {
    this.gl = gl
    this.label = label
    this.vertexShader = this.compile(gl.VERTEX_SHADER, vertexSource)
    this.fragmentShader = this.compile(gl.FRAGMENT_SHADER, fragmentSource)
    this.program = gl.createProgram()
    if (!this.program) throw new Error('Failed to create program')
    gl.attachShader(this.program, this.vertexShader)
    gl.attachShader(this.program, this.fragmentShader)
    gl.bindAttribLocation(this.program, 0, 'a_pos')
    gl.linkProgram(this.program)
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(this.program)
      this.dispose()
      throw new Error(`Failed to link program "${label}": ${info}`)
    }
    this.uniforms = new Map()
  }

  compile(type, source) {
    const gl = this.gl
    const shader = gl.createShader(type)
    if (!shader) throw new Error('Failed to create shader')
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader)
      gl.deleteShader(shader)
      throw new Error(`Failed to compile shader "${this.label}": ${info}`)
    }
    return shader
  }

  use() {
    this.gl.useProgram(this.program)
  }

  loc(name) {
    if (!this.uniforms.has(name)) {
      this.uniforms.set(name, this.gl.getUniformLocation(this.program, name))
    }
    return this.uniforms.get(name)
  }

  set1i(name, value) {
    this.gl.uniform1i(this.loc(name), value)
  }

  set1f(name, value) {
    this.gl.uniform1f(this.loc(name), value)
  }

  set2f(name, x, y) {
    this.gl.uniform2f(this.loc(name), x, y)
  }

  dispose() {
    const gl = this.gl
    if (this.program) gl.deleteProgram(this.program)
    if (this.vertexShader) gl.deleteShader(this.vertexShader)
    if (this.fragmentShader) gl.deleteShader(this.fragmentShader)
    this.program = null
    this.vertexShader = null
    this.fragmentShader = null
  }
}

class RenderTarget {
  constructor(gl, useFloat) {
    this.gl = gl
    this.useFloat = useFloat
    this.fb = gl.createFramebuffer()
    this.tex = gl.createTexture()
    if (!this.fb || !this.tex) throw new Error('Failed to create render target')
    this.width = 0
    this.height = 0
  }

  resize(width, height) {
    if (this.width === width && this.height === height) return
    this.width = width
    this.height = height
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb)
    gl.bindTexture(gl.TEXTURE_2D, this.tex)
    if (this.useFloat) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null)
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex, 0)
  }

  bind() {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, this.fb)
  }

  active(unit = this.gl.TEXTURE0) {
    this.gl.activeTexture(unit)
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.tex)
  }

  dispose() {
    const gl = this.gl
    if (this.fb) gl.deleteFramebuffer(this.fb)
    if (this.tex) gl.deleteTexture(this.tex)
    this.fb = null
    this.tex = null
  }
}

function createWebGL2Context(canvas) {
  try {
    return canvas.getContext('webgl2', {
      alpha: true,
      depth: false,
      stencil: false,
      antialias: false,
      premultipliedAlpha: false,
      powerPreference: 'low-power'
    })
  } catch {
    return null
  }
}

export function isLiquidBackgroundSupported() {
  try {
    const canvas = document.createElement('canvas')
    const gl = createWebGL2Context(canvas)
    if (!gl) return false
    const ext = gl.getExtension('WEBGL_lose_context')
    if (ext) ext.loseContext()
    return true
  } catch {
    return false
  }
}

// 封面预处理：对比度 0.8 → 饱和度 1.5 → 4 遍半径 10 盒式模糊
function preprocessAlbumImage(image) {
  const canvas = document.createElement('canvas')
  canvas.width = ALBUM_TEX_SIZE
  canvas.height = ALBUM_TEX_SIZE
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.clearRect(0, 0, ALBUM_TEX_SIZE, ALBUM_TEX_SIZE)
  ctx.drawImage(image, 0, 0, image.naturalWidth || image.width, image.naturalHeight || image.height, 0, 0, ALBUM_TEX_SIZE, ALBUM_TEX_SIZE)
  const imageData = ctx.getImageData(0, 0, ALBUM_TEX_SIZE, ALBUM_TEX_SIZE)
  const data = imageData.data

  // 对比度围绕 128 收缩
  for (let i = 0; i < data.length; i += 4) {
    data[i] = (data[i] - 128) * 0.8 + 128
    data[i + 1] = (data[i + 1] - 128) * 0.8 + 128
    data[i + 2] = (data[i + 2] - 128) * 0.8 + 128
  }

  // 饱和度 ×1.5
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]
    const g = data[i + 1]
    const b = data[i + 2]
    const luma = r * 0.3 + g * 0.59 + b * 0.11
    data[i] = luma * (1 - 1.5) + r * 1.5
    data[i + 1] = luma * (1 - 1.5) + g * 1.5
    data[i + 2] = luma * (1 - 1.5) + b * 1.5
  }

  boxBlurRgba(data, ALBUM_TEX_SIZE, ALBUM_TEX_SIZE, BOX_BLUR_RADIUS, BOX_BLUR_PASSES)
  return imageData
}

function boxBlurRgba(data, width, height, radius, passes) {
  const tmp = new Uint8ClampedArray(data.length)
  const kernel = radius * 2 + 1
  for (let pass = 0; pass < passes; pass++) {
    // 横向
    for (let y = 0; y < height; y++) {
      const row = y * width * 4
      for (let x = 0; x < width; x++) {
        let r = 0, g = 0, b = 0, a = 0
        for (let k = -radius; k <= radius; k++) {
          const sx = Math.max(0, Math.min(width - 1, x + k))
          const idx = row + sx * 4
          r += data[idx]
          g += data[idx + 1]
          b += data[idx + 2]
          a += data[idx + 3]
        }
        const out = row + x * 4
        tmp[out] = r / kernel
        tmp[out + 1] = g / kernel
        tmp[out + 2] = b / kernel
        tmp[out + 3] = a / kernel
      }
    }
    // 纵向
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let r = 0, g = 0, b = 0, a = 0
        for (let k = -radius; k <= radius; k++) {
          const sy = Math.max(0, Math.min(height - 1, y + k))
          const idx = (sy * width + x) * 4
          r += tmp[idx]
          g += tmp[idx + 1]
          b += tmp[idx + 2]
          a += tmp[idx + 3]
        }
        const out = (y * width + x) * 4
        data[out] = r / kernel
        data[out + 1] = g / kernel
        data[out + 2] = b / kernel
        data[out + 3] = a / kernel
      }
    }
  }
}

export class LiquidBackgroundRenderer {
  constructor({ canvas, getRhythm, getHasLyrics, getFps }) {
    if (!canvas) throw new Error('Liquid background canvas is missing')
    const gl = createWebGL2Context(canvas)
    if (!gl) throw new Error('WebGL2 not supported')

    this.canvas = canvas
    this.gl = gl
    this.getRhythm = typeof getRhythm === 'function' ? getRhythm : () => null
    this.getHasLyrics = typeof getHasLyrics === 'function' ? getHasLyrics : () => true
    this.getFps = typeof getFps === 'function' ? getFps : () => 60

    this.maxFpsOverride = 0
    this.paused = false
    this.disposed = false
    this.rafId = 0
    this.lastTickTime = 0
    this.playTime = Math.random() * 1e5
    this.flowSpeed = FLOW_SPEED
    this.offset = [-1.3, -0.9]
    this.hasLyricValue = 1
    this.pulse = 0
    this.mid = 0.28
    this.hl = 0.38
    this.rhythmStyle = 'classic'
    this.sprites = []
    this.currentCoverUrl = ''
    this.loadSeq = 0
    this.albumCanvas = document.createElement('canvas')
    this.albumCanvas.width = ALBUM_TEX_SIZE
    this.albumCanvas.height = ALBUM_TEX_SIZE
    this.pixelSize = [0, 0]
    this.renderSize = [0, 0]

    gl.enable(gl.BLEND)
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
    gl.disable(gl.DEPTH_TEST)
    gl.getExtension('EXT_color_buffer_float')
    gl.getExtension('EXT_float_blend')
    gl.getExtension('OES_texture_float_linear')
    this.useFloatFbo = !!gl.getExtension('EXT_color_buffer_float')

    this.mainProgram = new ShaderProgram(gl, VERTEX_SHADER, MAIN_FRAGMENT_SHADER, 'main')
    this.blendProgram = new ShaderProgram(gl, VERTEX_SHADER, BLEND_FRAGMENT_SHADER, 'blend')
    this.ditherProgram = new ShaderProgram(gl, VERTEX_SHADER, DITHER_FRAGMENT_SHADER, 'dither')

    this.vertexBuffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    this.indexBuffer = gl.createBuffer()
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 1, 2, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)

    this.fb = [
      new RenderTarget(gl, this.useFloatFbo),
      new RenderTarget(gl, this.useFloatFbo)
    ]

    this.requestTick()
  }

  resize(cssWidth, cssHeight) {
    if (this.disposed) return
    const dpr = window.devicePixelRatio || 1
    const pixelW = Math.max(1, Math.round(cssWidth * dpr))
    const pixelH = Math.max(1, Math.round(cssHeight * dpr))
    const renderW = Math.max(1, Math.round(cssWidth * dpr * RENDER_SCALE))
    const renderH = Math.max(1, Math.round(cssHeight * dpr * RENDER_SCALE))
    if (this.pixelSize[0] === pixelW && this.pixelSize[1] === pixelH
      && this.renderSize[0] === renderW && this.renderSize[1] === renderH) {
      return
    }
    this.pixelSize = [pixelW, pixelH]
    this.renderSize = [renderW, renderH]
    this.canvas.width = pixelW
    this.canvas.height = pixelH
    this.fb[0].resize(renderW, renderH)
    this.fb[1].resize(renderW, renderH)
    this.requestTick()
  }

  setMaxFps(fps) {
    const n = Number(fps)
    this.maxFpsOverride = Number.isFinite(n) && n > 0 ? n : 0
  }

  pause() {
    this.paused = true
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.lastTickTime = 0
  }

  resume() {
    if (this.disposed) return
    this.paused = false
    this.lastTickTime = 0
    this.requestTick()
  }

  requestTick() {
    if (this.disposed || this.paused || this.rafId) return
    this.rafId = requestAnimationFrame((now) => this.onTick(now))
  }

  onTick(now) {
    this.rafId = 0
    if (this.disposed || this.paused) return
    const fps = this.maxFpsOverride || Number(this.getFps()) || 60
    const elapsed = this.lastTickTime ? now - this.lastTickTime : 0
    if (this.lastTickTime && elapsed < 1000 / Math.max(1, fps)) {
      this.requestTick()
      return
    }
    const delta = this.lastTickTime ? Math.min(Math.max(now - this.lastTickTime, 1), 100) : 16
    this.lastTickTime = now

    this.updateRhythm(delta)
    const hasLyrics = this.getHasLyrics() !== false
    this.hasLyricValue += ((hasLyrics ? 1 : 0) - this.hasLyricValue) / 20
    this.playTime += delta * this.flowSpeed * 0.2 * this.hasLyricValue

    this.renderFrame(delta)
    this.requestTick()
  }

  updateRhythm(delta) {
    const rhythm = this.getRhythm() || {}
    const style = rhythm.style === 'amll' ? 'amll' : 'classic'
    this.rhythmStyle = style
    const hasLyrics = this.getHasLyrics() !== false
    let targetPulse = 0
    let targetMid = 0
    let targetHl = 0
    if (style === 'amll') {
      // 接近 AMLL：只用 useAudioRhythm 计算好的低频包络，无歌词时与原实现一致归零
      const lowFreq = Number(rhythm.lowFreq)
      targetPulse = hasLyrics && Number.isFinite(lowFreq) ? clamp01(lowFreq) : 0
    } else {
      const scale = Number(rhythm.scale)
      const midOpacity = Number(rhythm.midOpacity)
      const hlOpacity = Number(rhythm.hlOpacity)
      targetPulse = clamp01(((Number.isFinite(scale) ? scale : 1) - 1) / 0.5)
      targetMid = clamp01(((Number.isFinite(midOpacity) ? midOpacity : 0.7) - 0.6) / 0.35)
      targetHl = clamp01(((Number.isFinite(hlOpacity) ? hlOpacity : 0.7) - 0.55) / 0.4)
    }
    // 轻量平滑，避免音频分析帧与渲染帧错位时参数跳变
    const k = Math.min(1, delta / 80)
    this.pulse += (targetPulse - this.pulse) * k
    this.mid += (targetMid - this.mid) * k
    this.hl += (targetHl - this.hl) * k
  }

  loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.decoding = 'async'
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('cover load failed'))
      img.src = url
    })
  }

  async loadImageWithRetry(url, tries = 5) {
    let lastErr = null
    for (let i = 0; i < tries; i++) {
      if (this.disposed) return null
      try {
        return await this.loadImage(url)
      } catch (err) {
        lastErr = err
      }
    }
    throw lastErr || new Error('cover load failed')
  }

  async setAlbumImage(url) {
    if (this.disposed || !url || typeof url !== 'string') return
    if (url === this.currentCoverUrl) return
    this.currentCoverUrl = url
    const seq = ++this.loadSeq
    try {
      const img = await this.loadImageWithRetry(url, 5)
      if (!img || this.disposed || seq !== this.loadSeq) return
      const imageData = preprocessAlbumImage(img)
      if (!imageData || this.disposed || seq !== this.loadSeq) return
      const texture = this.createAlbumTexture(imageData)
      if (!texture) return
      this.sprites.push({ texture, alpha: 0 })
      this.playTime = Math.random() * 1e5
      const variant = Math.floor(Math.random() * 3)
      this.offset = variant === 1 ? [-1.1, -0.9] : [-1.3, -0.9]
      this.requestTick()
    } catch {
      if (seq === this.loadSeq) this.currentCoverUrl = ''
    }
  }

  createAlbumTexture(imageData) {
    const gl = this.gl
    const tex = gl.createTexture()
    if (!tex) return null
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, imageData)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT)
    return tex
  }

  drawQuad() {
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer)
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0)
  }

  renderFrame(delta) {
    const gl = this.gl
    if (!this.pixelSize[0] || !this.pixelSize[1]) return

    // 无封面时清空为深色底，避免残留旧帧
    if (!this.sprites.length) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, this.pixelSize[0], this.pixelSize[1])
      gl.clearColor(0.03, 0.03, 0.03, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      return
    }

    for (const sprite of this.sprites) {
      sprite.alpha = Math.min(1, sprite.alpha + delta / SPRITE_FADE_MS)
    }

    const [renderW, renderH] = this.renderSize
    const [pixelW, pixelH] = this.pixelSize

    // 累积帧缓冲清空
    this.fb[1].bind()
    gl.viewport(0, 0, renderW, renderH)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)

    const t = this.playTime / 1000
    this.mainProgram.use()
    this.mainProgram.set2f('u_resolution', renderW, renderH)
    this.mainProgram.set2f('u_offset', this.offset[0], this.offset[1])
    this.mainProgram.set1f('u_time', t)
    this.mainProgram.set1f('u_has_lyric', this.hasLyricValue)
    if (this.rhythmStyle === 'amll') {
      // 接近 AMLL：只随低频做轻微采样偏移；曝光/亮度/饱和度固定为 AMLL 基准，无缩放与额外扭曲
      this.mainProgram.set1f('u_warp_boost', 1.0)
      this.mainProgram.set1f('u_pulse_shift', this.pulse * 0.3)
      this.mainProgram.set1f('u_zoom', 0)
      this.mainProgram.set1f('u_exposure', 1.6)
      this.mainProgram.set1f('u_saturation', 1.0)
      this.mainProgram.set1f('u_out_gain', 0.8)
    } else {
      // 当前律动：三通道映射（脉冲 → 扭曲/偏移/缩放；中频 → 饱和度；全频 → 曝光/亮度）
      this.mainProgram.set1f('u_warp_boost', 1.0 + 0.35 * this.pulse)
      this.mainProgram.set1f('u_pulse_shift', 0.06 + 0.36 * this.pulse)
      this.mainProgram.set1f('u_zoom', 0.025 * this.pulse)
      this.mainProgram.set1f('u_exposure', 1.15 + 0.7 * this.hl)
      this.mainProgram.set1f('u_saturation', 0.95 + 0.23 * this.mid)
      this.mainProgram.set1f('u_out_gain', 0.72 + 0.16 * this.hl)
    }
    this.mainProgram.set1i('u_album', 0)

    for (const sprite of this.sprites) {
      // 当前封面的流体画面 → fb[0]
      this.fb[0].bind()
      gl.viewport(0, 0, renderW, renderH)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      this.mainProgram.use()
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, sprite.texture)
      this.drawQuad()

      // 按 alpha 混入累积帧缓冲 fb[1]
      this.fb[1].bind()
      gl.viewport(0, 0, renderW, renderH)
      this.blendProgram.use()
      gl.activeTexture(gl.TEXTURE0)
      this.fb[0].active(gl.TEXTURE0)
      this.blendProgram.set1i('u_src', 0)
      this.blendProgram.set1f('u_lerp', sprite.alpha)
      this.drawQuad()
    }

    // 最终全屏输出 + dither 防色带
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, pixelW, pixelH)
    this.ditherProgram.use()
    gl.activeTexture(gl.TEXTURE0)
    this.fb[1].active(gl.TEXTURE0)
    this.ditherProgram.set1i('u_src', 0)
    this.drawQuad()

    // 新封面完全淡入后释放旧封面纹理
    if (this.sprites.length > 1 && this.sprites[this.sprites.length - 1].alpha >= 1) {
      const old = this.sprites.splice(0, this.sprites.length - 1)
      for (const sprite of old) gl.deleteTexture(sprite.texture)
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    const gl = this.gl
    for (const sprite of this.sprites) {
      if (sprite.texture) gl.deleteTexture(sprite.texture)
    }
    this.sprites = []
    for (const fb of this.fb) fb.dispose()
    this.mainProgram.dispose()
    this.blendProgram.dispose()
    this.ditherProgram.dispose()
    if (this.vertexBuffer) gl.deleteBuffer(this.vertexBuffer)
    if (this.indexBuffer) gl.deleteBuffer(this.indexBuffer)
    const lose = gl.getExtension('WEBGL_lose_context')
    if (lose) lose.loseContext()
  }
}
