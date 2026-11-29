import { GIFEncoder, applyPalette, quantize } from 'gifenc'
import {
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  canEncodeVideo,
} from 'mediabunny'

export type ExportFormat = 'gif' | 'mp4'

/** 書き出し元。draw(t) で t 番目のフレーム（使うフレームの中での番号）を canvas に描く。 */
export interface FrameSource {
  canvas: HTMLCanvasElement
  count: number
  draw: (t: number) => void
}

export interface ExportOptions {
  fps: number
  /** GIF のみ: 出力幅（px）。canvas より大きくはしない。 */
  gifWidth: number
  signal: AbortSignal
  onProgress: (done: number, total: number, phase: string) => void
}

export class ExportCancelled extends Error {
  constructor() {
    super('Export cancelled')
    this.name = 'ExportCancelled'
  }
}

function check(signal: AbortSignal): void {
  if (signal.aborted) throw new ExportCancelled()
}

/** UI が固まらないよう、ときどきブラウザに処理を返す。 */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * GIF を書き出す。
 * 全体で 1 つの 256 色パレットを使う: 数フレームから作ったパレットで全フレームを減色するので、
 * フレームごとにパレットを作る方式で起きる色のちらつきがない。
 */
export async function exportGif(src: FrameSource, opt: ExportOptions): Promise<Blob> {
  const { canvas, count } = src
  const outW = Math.max(2, Math.min(Math.round(opt.gifWidth), canvas.width))
  const outH = Math.max(2, Math.round((canvas.height * outW) / canvas.width))
  const work = new OffscreenCanvas(outW, outH)
  const ctx = work.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('A 2D canvas is not available in this browser.')

  const grab = (t: number): Uint8ClampedArray => {
    src.draw(t)
    ctx.drawImage(canvas, 0, 0, outW, outH)
    return ctx.getImageData(0, 0, outW, outH).data
  }

  // 1. 等間隔の最大 8 フレームから、4 画素に 1 つを集めてパレットを作る
  const nSamples = Math.min(count, 8)
  const parts: Uint8ClampedArray[] = []
  for (let i = 0; i < nSamples; i++) {
    check(opt.signal)
    opt.onProgress(i, nSamples, 'Building GIF palette')
    const data = grab(Math.round((i * (count - 1)) / Math.max(1, nSamples - 1)))
    const pixels = outW * outH
    const sub = new Uint8ClampedArray(Math.ceil(pixels / 4) * 4)
    let k = 0
    for (let p = 0; p < pixels; p += 4) {
      sub[k++] = data[p * 4]
      sub[k++] = data[p * 4 + 1]
      sub[k++] = data[p * 4 + 2]
      sub[k++] = 255
    }
    parts.push(sub.subarray(0, k))
    await yieldToUi()
  }
  const all = new Uint8ClampedArray(parts.reduce((n, a) => n + a.length, 0))
  let offset = 0
  for (const a of parts) {
    all.set(a, offset)
    offset += a.length
  }
  const palette = quantize(all, 256)

  // 2. 全フレームを共通パレットで減色して書き込む
  const gif = GIFEncoder()
  const delay = Math.round(1000 / opt.fps) // GIF の遅延は 10 ms 単位に丸められる
  for (let t = 0; t < count; t++) {
    check(opt.signal)
    const index = applyPalette(grab(t), palette)
    gif.writeFrame(index, outW, outH, t === 0 ? { palette, delay } : { delay })
    opt.onProgress(t + 1, count, 'Encoding GIF')
    if (t % 2 === 1) await yieldToUi()
  }
  gif.finish()
  return new Blob([gif.bytes()], { type: 'image/gif' })
}

async function pickCodec(width: number, height: number, frameRate: number) {
  for (const codec of ['avc', 'vp9', 'av1'] as const) {
    if (await canEncodeVideo(codec, { width, height, frameRate })) return codec
  }
  throw new Error(
    'This browser cannot encode MP4 video (WebCodecs is required). Try Chrome or Edge, or export a GIF.',
  )
}

/** mp4 (H.264) を書き出す。WebCodecs を mediabunny 経由で使う。 */
export async function exportMp4(src: FrameSource, opt: ExportOptions): Promise<Blob> {
  const { canvas, count } = src
  if (canvas.width % 2 !== 0 || canvas.height % 2 !== 0) {
    throw new Error(`Video size must be even, but the frames are ${canvas.width}×${canvas.height}.`)
  }
  const codec = await pickCodec(canvas.width, canvas.height, opt.fps)

  const target = new BufferTarget()
  const output = new Output({ format: new Mp4OutputFormat(), target })
  const source = new CanvasSource(canvas, { codec, quality: QUALITY_HIGH })
  output.addVideoTrack(source, { frameRate: opt.fps })
  await output.start()
  try {
    for (let t = 0; t < count; t++) {
      check(opt.signal)
      src.draw(t)
      // 描いた直後の canvas を 1 フレームとして取り込む。await で符号化側の混雑に合わせて待つ
      await source.add(t / opt.fps, 1 / opt.fps)
      opt.onProgress(t + 1, count, 'Encoding video')
    }
    opt.onProgress(count, count, 'Finalizing')
    await output.finalize()
  } catch (e) {
    await output.cancel().catch(() => undefined)
    throw e
  }
  if (!target.buffer) throw new Error('The video encoder produced no data.')
  return new Blob([target.buffer], { type: 'video/mp4' })
}
