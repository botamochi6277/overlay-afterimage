import { hexToRgb } from '../lib/color'
import type { Params } from '../lib/params'
import {
  FRAG_BG,
  FRAG_BLUR,
  FRAG_BOX,
  FRAG_COMPOSITE,
  FRAG_COPY_LAYER,
  FRAG_ENV_BIN,
  FRAG_FINAL,
  FRAG_MASK_FINAL,
  FRAG_MASK_RAW,
  FRAG_MEDIAN3,
  VERT,
} from './shaders'

/** 背景推定に使うフレーム数の上限（シェーダ側の配列サイズと一致させる）。 */
const MAX_BG_SAMPLES = 32
/** 残像枚数の上限（FRAG_COMPOSITE のループ上限と一致させる）。 */
export const MAX_TRAIL = 32

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)
  if (!s) throw new Error('createShader failed')
  gl.shaderSource(s, src)
  gl.compileShader(s)
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s) ?? ''
    gl.deleteShader(s)
    throw new Error(`Shader compile error:\n${log}`)
  }
  return s
}

class Program {
  readonly program: WebGLProgram
  private readonly gl: WebGL2RenderingContext
  private readonly locs = new Map<string, WebGLUniformLocation | null>()

  constructor(gl: WebGL2RenderingContext, frag: string) {
    this.gl = gl
    const p = gl.createProgram()
    if (!p) throw new Error('createProgram failed')
    const vs = compile(gl, gl.VERTEX_SHADER, VERT)
    const fs = compile(gl, gl.FRAGMENT_SHADER, frag)
    gl.attachShader(p, vs)
    gl.attachShader(p, fs)
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`Program link error:\n${gl.getProgramInfoLog(p) ?? ''}`)
    }
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    this.program = p
  }

  use(): this {
    this.gl.useProgram(this.program)
    return this
  }

  loc(name: string): WebGLUniformLocation | null {
    let l = this.locs.get(name)
    if (l === undefined) {
      l = this.gl.getUniformLocation(this.program, name)
      this.locs.set(name, l)
    }
    return l
  }

  i1(name: string, v: number): this {
    this.gl.uniform1i(this.loc(name), v)
    return this
  }
  f1(name: string, v: number): this {
    this.gl.uniform1f(this.loc(name), v)
    return this
  }
  i2(name: string, a: number, b: number): this {
    this.gl.uniform2i(this.loc(name), a, b)
    return this
  }
  f3(name: string, v: [number, number, number]): this {
    this.gl.uniform3f(this.loc(name), v[0], v[1], v[2])
    return this
  }
}

/**
 * 残像エフェクトの WebGL2 レンダラ。
 *
 * フレームは 2D 配列テクスチャに全部載せ、背景推定・マスク生成・合成をすべて GPU で行う。
 * パラメータが変わったときは、影響する段階だけを再計算する
 * （背景 → マスク → 合成、の順に下流ほど軽い）。
 */
export class AfterimageRenderer {
  readonly canvas: HTMLCanvasElement
  private readonly gl: WebGL2RenderingContext
  private readonly fbo: WebGLFramebuffer
  private readonly fboMrt: WebGLFramebuffer

  private readonly pBg: Program
  private readonly pMaskRaw: Program
  private readonly pMedian3: Program
  private readonly pBlur: Program
  private readonly pEnvBin: Program
  private readonly pBox: Program
  private readonly pMaskFinal: Program
  private readonly pCopyLayer: Program
  private readonly pComposite: Program
  private readonly pFinal: Program

  private w = 0
  private h = 0
  private count = 0

  // テクスチャ
  private frames: WebGLTexture | null = null
  private masks: WebGLTexture | null = null
  private bgEst: WebGLTexture | null = null
  private bgImg: WebGLTexture | null = null
  private med: WebGLTexture | null = null
  private tmpA: WebGLTexture | null = null
  private tmpB: WebGLTexture | null = null
  private tmpC: WebGLTexture | null = null // 人物マスクの作業用
  private tmpD: WebGLTexture | null = null
  private personArr: WebGLTexture | null = null // 人物マスク（MediaPipe の信頼度）。フレームごとに 1 層
  private env: WebGLTexture | null = null
  private roi: WebGLTexture | null = null
  private canvasTex: WebGLTexture | null = null
  private glowTex: WebGLTexture | null = null
  private glowB: WebGLTexture | null = null
  private glowC: WebGLTexture | null = null

  private bgImage: ImageBitmap | null = null
  private bgImageVersion = 0
  private frameVersion = 0
  private bgKey = ''
  private maskKey = ''
  private bgActive: WebGLTexture | null = null
  private personReady = false // 人物マスクが載っているか
  private personVersion = 0

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false })
    if (!gl) throw new Error('WebGL2 is not available in this browser.')
    this.gl = gl

    this.pBg = new Program(gl, FRAG_BG)
    this.pMaskRaw = new Program(gl, FRAG_MASK_RAW)
    this.pMedian3 = new Program(gl, FRAG_MEDIAN3)
    this.pBlur = new Program(gl, FRAG_BLUR)
    this.pEnvBin = new Program(gl, FRAG_ENV_BIN)
    this.pBox = new Program(gl, FRAG_BOX)
    this.pMaskFinal = new Program(gl, FRAG_MASK_FINAL)
    this.pCopyLayer = new Program(gl, FRAG_COPY_LAYER)
    this.pComposite = new Program(gl, FRAG_COMPOSITE)
    this.pFinal = new Program(gl, FRAG_FINAL)

    const fbo = gl.createFramebuffer()
    const fboMrt = gl.createFramebuffer()
    const vao = gl.createVertexArray()
    const vbo = gl.createBuffer()
    if (!fbo || !fboMrt || !vao || !vbo) throw new Error('WebGL resource allocation failed')
    this.fbo = fbo
    this.fboMrt = fboMrt

    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.BLEND)
  }

  // ------------------------------------------------------------ 資源 ---

  private tex2D(fmt: number): WebGLTexture {
    const gl = this.gl
    const t = gl.createTexture()
    if (!t) throw new Error('createTexture failed')
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, this.w, this.h)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return t
  }

  private texArray(fmt: number, layers: number): WebGLTexture {
    const gl = this.gl
    const t = gl.createTexture()
    if (!t) throw new Error('createTexture failed')
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, fmt, this.w, this.h, layers)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return t
  }

  private disposeTextures(): void {
    const gl = this.gl
    for (const t of [
      this.frames, this.masks, this.bgEst, this.bgImg, this.med, this.tmpA, this.tmpB,
      this.tmpC, this.tmpD, this.personArr,
      this.env, this.roi, this.canvasTex, this.glowTex, this.glowB, this.glowC,
    ]) {
      if (t) gl.deleteTexture(t)
    }
    this.frames = this.masks = this.bgEst = this.bgImg = this.med = null
    this.tmpA = this.tmpB = this.tmpC = this.tmpD = this.personArr = this.env = this.roi = null
    this.canvasTex = this.glowTex = this.glowB = this.glowC = null
    this.bgActive = null
    this.personReady = false
  }

  /** フレーム（すべて w×h に揃えた ImageBitmap）を GPU に載せる。bitmap は呼び出し側で閉じてよい。 */
  setFrames(bitmaps: ImageBitmap[], w: number, h: number): void {
    const gl = this.gl
    this.disposeTextures()
    this.w = w
    this.h = h
    this.count = bitmaps.length
    this.canvas.width = w
    this.canvas.height = h

    this.frames = this.texArray(gl.RGBA8, bitmaps.length)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.frames)
    bitmaps.forEach((bm, i) => {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, bm)
    })
    this.masks = this.texArray(gl.R8, bitmaps.length)
    this.bgEst = this.tex2D(gl.RGBA8)
    this.bgImg = this.tex2D(gl.RGBA8)
    this.med = this.tex2D(gl.RGBA8)
    this.tmpA = this.tex2D(gl.R8)
    this.tmpB = this.tex2D(gl.R8)
    this.tmpC = this.tex2D(gl.R8)
    this.tmpD = this.tex2D(gl.R8)
    this.personArr = this.texArray(gl.R8, bitmaps.length)
    this.env = this.tex2D(gl.R8)
    this.roi = this.tex2D(gl.R8)
    this.canvasTex = this.tex2D(gl.RGBA8)
    this.glowTex = this.tex2D(gl.RGBA8)
    this.glowB = this.tex2D(gl.RGBA8)
    this.glowC = this.tex2D(gl.RGBA8)

    this.frameVersion++
    this.bgKey = ''
    this.maskKey = ''
    if (this.bgImage) this.uploadBgImage()
  }

  /**
   * layer 番目のフレームを CPU に読み出す（人物の検出に渡すため）。
   * テクスチャの 0 行目 = 画像の上端なので、反転はいらない。
   */
  readFrame(layer: number): ImageData {
    const gl = this.gl
    if (!this.frames) throw new Error('No frames are loaded.')
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.frames, 0, layer)
    const data = new Uint8ClampedArray(this.w * this.h * 4)
    gl.readPixels(0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, data)
    return new ImageData(data, this.w, this.h)
  }

  /**
   * 人物マスク（フレームごとの 0..255 の信頼度、w×h）を載せる。null で解除。
   * 載るまでは、detection が person / hybrid でも差分で表示する。
   */
  setPersonMasks(masks: Uint8Array[] | null): void {
    const gl = this.gl
    if (!masks || !this.personArr) {
      this.personReady = false
      this.maskKey = ''
      return
    }
    if (masks.length !== this.count) {
      throw new Error(`Expected ${this.count} person masks, got ${masks.length}.`)
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.personArr)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1) // R8 は幅が 4 の倍数でない場合がある
    masks.forEach((m, i) => {
      if (m.length !== this.w * this.h) throw new Error('A person mask has the wrong size.')
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, this.w, this.h, 1, gl.RED, gl.UNSIGNED_BYTE, m)
    })
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    this.personReady = true
    this.personVersion++
    this.maskKey = ''
  }

  /** 背景画像（被写体のいない画像）を設定する。null で解除。 */
  setBackgroundImage(bitmap: ImageBitmap | null): void {
    this.bgImage?.close()
    this.bgImage = bitmap
    this.bgImageVersion++
    if (bitmap && this.bgImg) this.uploadBgImage()
  }

  private uploadBgImage(): void {
    const gl = this.gl
    if (!this.bgImage || !this.bgImg) return
    // フレームと同じ大きさに引き伸ばして上書きする
    const c = new OffscreenCanvas(this.w, this.h)
    const ctx = c.getContext('2d')
    if (!ctx) return
    ctx.drawImage(this.bgImage, 0, 0, this.w, this.h)
    gl.bindTexture(gl.TEXTURE_2D, this.bgImg)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, c)
  }

  // ---------------------------------------------------------- 描画補助 ---

  private target(tex: WebGLTexture, layer?: number): void {
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    if (layer === undefined) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    } else {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, layer)
    }
    gl.viewport(0, 0, this.w, this.h)
  }

  private bind(unit: number, target: number, tex: WebGLTexture | null): void {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(target, tex)
  }

  private draw(): void {
    this.gl.drawArrays(this.gl.TRIANGLE_STRIP, 0, 4)
  }

  private blurPass(src: WebGLTexture, dst: WebGLTexture, dx: number, dy: number, sigma: number): void {
    const gl = this.gl
    this.target(dst)
    this.pBlur.use().i1('uTex', 0).i2('uSize', this.w, this.h).i2('uDir', dx, dy).f1('uSigma', sigma)
    this.bind(0, gl.TEXTURE_2D, src)
    this.draw()
  }

  /** src → (横) → tmp → (縦) → dst。dst は src と同じでもよい（tmp とは別にすること）。 */
  private blur(src: WebGLTexture, tmp: WebGLTexture, dst: WebGLTexture, sigma: number): void {
    this.blurPass(src, tmp, 1, 0, sigma)
    this.blurPass(tmp, dst, 0, 1, sigma)
  }

  private usedLayers(every: number): number[] {
    const n = Math.floor((this.count - 1) / every) + 1
    return Array.from({ length: n }, (_, i) => i * every)
  }

  private sampleLayers(used: number[]): number[] {
    if (used.length <= MAX_BG_SAMPLES) return used
    return Array.from({ length: MAX_BG_SAMPLES }, (_, i) =>
      used[Math.round((i * (used.length - 1)) / (MAX_BG_SAMPLES - 1))])
  }

  // ------------------------------------------------------------ 段階 ---

  /** 選んだフレームの画素ごとの百分位を target に書く。 */
  private runBackground(used: number[], pct: number, target: WebGLTexture): void {
    const gl = this.gl
    const idx = this.sampleLayers(used)
    const arr = new Int32Array(MAX_BG_SAMPLES)
    arr.set(idx)
    this.target(target)
    this.pBg.use().i1('uFrames', 0).i1('uCount', idx.length).f1('uPct', pct)
    gl.uniform1iv(this.pBg.loc('uIdx'), arr)
    this.bind(0, gl.TEXTURE_2D_ARRAY, this.frames)
    this.draw()
  }

  private computeBackground(used: number[], p: Params, useImage: boolean): void {
    if (useImage) {
      this.bgActive = this.bgImg
    } else {
      if (!this.bgEst) return
      this.runBackground(used, Math.min(Math.max(p.percentile, 0), 100) / 100, this.bgEst)
      this.bgActive = this.bgEst
    }
  }

  /** mode: 0 = 差分のみ、1 = 人物のみ、2 = 両方（大きいほう）。 */
  private computeMasks(used: number[], p: Params, mode: 0 | 1 | 2): void {
    const gl = this.gl
    const { frames, masks, tmpA, tmpB, tmpC, tmpD, personArr, env, roi, med, bgActive } = this
    if (!frames || !masks || !tmpA || !tmpB || !tmpC || !tmpD || !personArr || !env || !roi || !med || !bgActive) {
      return
    }
    const thr = p.threshold / 255
    const useRoi = p.limitToMotion > 0 && mode !== 1 // 人物のみのときは差分を使わない

    // 動いた範囲 (roi)
    if (useRoi) {
      this.runBackground(used, 0.5, med)
      this.target(env)
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      for (const layer of used) {
        this.target(tmpA)
        this.pEnvBin.use().i1('uFrames', 0).i1('uMed', 1).i1('uLayer', layer).f1('uThr', thr)
        this.bind(0, gl.TEXTURE_2D_ARRAY, frames)
        this.bind(1, gl.TEXTURE_2D, med)
        this.draw()

        this.target(tmpB)
        this.pBox.use().i1('uTex', 0).i2('uSize', this.w, this.h).i2('uDir', 1, 0).f1('uCut', 0)
        this.bind(0, gl.TEXTURE_2D, tmpA)
        this.draw()

        // 縦方向の平均 > 0.5 を env に最大値で足し込む（全フレームの和集合）
        this.target(env)
        gl.enable(gl.BLEND)
        gl.blendEquation(gl.MAX)
        this.pBox.use().i1('uTex', 0).i2('uSize', this.w, this.h).i2('uDir', 0, 1).f1('uCut', 0.5)
        this.bind(0, gl.TEXTURE_2D, tmpB)
        this.draw()
        gl.disable(gl.BLEND)
        gl.blendEquation(gl.FUNC_ADD)
      }
      this.blur(env, tmpA, roi, Math.min(p.limitToMotion, 60))
    }

    // フレームごとのマスク
    for (const layer of used) {
      // 差分マスク（人物のみのときは作らない）。結果は tmpB
      if (mode !== 1) {
        this.target(tmpA)
        this.pMaskRaw.use().i1('uFrames', 0).i1('uBg', 1).i1('uLayer', layer)
          .f1('uThr', thr).f1('uSoft', p.softness / 255)
        this.bind(0, gl.TEXTURE_2D_ARRAY, frames)
        this.bind(1, gl.TEXTURE_2D, bgActive)
        this.draw()

        this.target(tmpB)
        this.pMedian3.use().i1('uTex', 0).i2('uSize', this.w, this.h)
        this.bind(0, gl.TEXTURE_2D, tmpA)
        this.draw()

        if (p.maskBlur > 0) this.blur(tmpB, tmpA, tmpB, p.maskBlur)
      }

      // 人物マスク（差分のみのときは作らない）。MediaPipe の信頼度を写してぼかす。結果は tmpC
      if (mode !== 0) {
        this.target(tmpC)
        this.pCopyLayer.use().i1('uArr', 0).i1('uLayer', layer)
        this.bind(0, gl.TEXTURE_2D_ARRAY, personArr)
        this.draw()
        if (p.maskBlur > 0) this.blur(tmpC, tmpD, tmpC, p.maskBlur)
      }

      // 仕上げ: モードに応じて選ぶ / 合わせる。使わないほうは、ダミーのテクスチャを結んでおく
      this.target(masks, layer)
      this.pMaskFinal.use().i1('uTex', 0).i1('uRoi', 1).i1('uPerson', 2)
        .i1('uUseRoi', useRoi ? 1 : 0).i1('uMode', mode).f1('uPThr', p.personThreshold)
      this.bind(0, gl.TEXTURE_2D, mode === 1 ? tmpA : tmpB)
      this.bind(1, gl.TEXTURE_2D, roi)
      this.bind(2, gl.TEXTURE_2D, mode === 0 ? tmpA : tmpC)
      this.draw()
    }
  }

  private render(p: Params, usedCount: number, every: number): void {
    const gl = this.gl
    const { frames, masks, bgActive, canvasTex, glowTex, glowB, glowC, tmpA, tmpB } = this
    if (!frames || !masks || !bgActive || !canvasTex || !glowTex || !glowB || !glowC || !tmpA || !tmpB) return

    const t = Math.min(Math.max(Math.round(p.frame), 0), usedCount - 1)
    const layer = t * every
    const color = hexToRgb(p.color)
    const trail = Math.min(Math.max(Math.round(p.trail), 1), MAX_TRAIL)
    const step = Math.max(1, Math.round(p.trailStep))

    // 1. 背景（暗く）+ 残像、発光の元
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboMrt)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, canvasTex, 0)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, glowTex, 0)
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1])
    gl.viewport(0, 0, this.w, this.h)
    this.pComposite.use()
      .i1('uFrames', 0).i1('uMasks', 1).i1('uBg', 2)
      .i2('uSize', this.w, this.h).i1('uT', t).i1('uEvery', every)
      .i1('uTrail', trail).i1('uStep', step).f1('uFade', p.fade).f1('uStrength', p.strength)
      .f1('uTint', p.tint).f3('uColor', color)
      .f1('uDim', p.dim).f3('uDimTint', hexToRgb(p.dimTint)).f1('uVignette', p.vignette)
    this.bind(0, gl.TEXTURE_2D_ARRAY, frames)
    this.bind(1, gl.TEXTURE_2D_ARRAY, masks)
    this.bind(2, gl.TEXTURE_2D, bgActive)
    this.draw()
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0)

    // 2. 発光のぼかし
    let glowFinal = glowTex
    if (p.glow > 0) {
      this.blur(glowTex, glowB, glowC, Math.min(p.glow, 60))
      glowFinal = glowC
    }

    // 3. オーラ: 現在フレームのマスクをぼかす
    this.target(tmpA)
    this.pCopyLayer.use().i1('uArr', 0).i1('uLayer', layer)
    this.bind(0, gl.TEXTURE_2D_ARRAY, masks)
    this.draw()
    if (p.auraRadius > 0) this.blur(tmpA, tmpB, tmpA, Math.min(p.auraRadius, 60))

    // 4. 画面へ（y 反転）
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, this.w, this.h)
    this.pFinal.use()
      .i1('uCanvas', 0).i1('uGlow', 1).i1('uAura', 2).i1('uFrames', 3).i1('uMasks', 4)
      .i2('uSize', this.w, this.h).i1('uLayer', layer).i1('uFlip', 1)
      .f1('uGlowStrength', p.glowStrength).f1('uAuraStrength', p.aura).f3('uColor', color)
      .f1('uSubjectTint', p.subjectTint).f1('uSubjectGlow', p.subjectGlow)
    this.bind(0, gl.TEXTURE_2D, canvasTex)
    this.bind(1, gl.TEXTURE_2D, glowFinal)
    this.bind(2, gl.TEXTURE_2D, tmpA)
    this.bind(3, gl.TEXTURE_2D_ARRAY, frames)
    this.bind(4, gl.TEXTURE_2D_ARRAY, masks)
    this.draw()
  }

  // --------------------------------------------------------- 公開 API ---

  /** 使うフレーム数（every 適用後）。 */
  usedCount(every: number): number {
    if (!this.count) return 0
    return Math.floor((this.count - 1) / Math.max(1, Math.round(every))) + 1
  }

  /** パラメータを反映して再描画する。変わった段階（背景 → マスク → 合成）だけ再計算する。 */
  update(p: Params): void {
    if (!this.frames) return
    const every = Math.max(1, Math.round(p.every))
    const used = this.usedLayers(every)
    const useImage = p.bgMode === 'image' && this.bgImage !== null

    const bgKey = JSON.stringify([
      this.frameVersion, every, useImage ? `img${this.bgImageVersion}` : `est${p.percentile}`,
    ])
    if (bgKey !== this.bgKey) {
      this.computeBackground(used, p, useImage)
      this.bgKey = bgKey
      this.maskKey = ''
    }
    // 人物マスクがまだ載っていない間は、person / hybrid でも差分で表示する
    const wantPerson = p.detection === 'person' || p.detection === 'hybrid'
    const mode: 0 | 1 | 2 = !wantPerson || !this.personReady ? 0 : p.detection === 'person' ? 1 : 2
    const maskKey = JSON.stringify([
      bgKey, p.threshold, p.softness, p.maskBlur, p.limitToMotion,
      mode, mode === 0 ? 0 : this.personVersion, mode === 0 ? 0 : p.personThreshold,
    ])
    if (maskKey !== this.maskKey) {
      this.computeMasks(used, p, mode)
      this.maskKey = maskKey
    }
    this.render(p, used.length, every)
  }

  /** GPU の処理完了まで待つ（時間計測用）。 */
  sync(): void {
    // gl.finish() は待たないブラウザがあるので、1 画素を読み戻して強制的に同期する
    const gl = this.gl
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
  }

  /** 現在の表示を PNG にする。 */
  toBlob(): Promise<Blob> {
    return new Promise((resolve, reject) => {
      this.canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png')
    })
  }

  dispose(): void {
    this.disposeTextures()
    this.bgImage?.close()
    this.bgImage = null
  }
}
