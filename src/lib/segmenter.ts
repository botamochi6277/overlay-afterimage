import type { ImageSegmenter, MPMask } from '@mediapipe/tasks-vision'
// ランタイム（WASM）は npm パッケージに同梱されているものを、このサイト自身から配信する。
// ここで読み込むのは URL（文字列）だけで、実際のダウンロードは人物検出を使うときに初めて起きる。
import wasmBinaryUrl from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url'
import wasmLoaderUrl from '@mediapipe/tasks-vision/vision_wasm_internal.js?url'
import type { PersonModel } from './params'

/**
 * モデルファイル (.tflite) は MediaPipe の公式の配信元から、初回に取得する。
 * 自前で配信したいときは、ファイルを public/ に置いて、この URL を差し替える。
 */
const MODEL_URLS: Record<PersonModel, string> = {
  selfie:
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite',
  multiclass:
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** マスクの 50% を超える画素を囲む長方形。小さすぎる（ノイズ程度の）ときは null。 */
function personBox(mask: Uint8Array, w: number, h: number): Rect | null {
  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  let count = 0
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      if (mask[row + x] > 128) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
        count++
      }
    }
  }
  return count < 200 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

/**
 * 人物を囲む長方形から、余白をつけた（ほぼ）正方形の切り出し範囲を作る。
 * 正方形にするのは、モデルの入力 (256×256) に、人物を縦横比を保ったまま入れるため。
 * 画像からはみ出す分は、画像の内側へずらす。
 */
function squareCrop(box: Rect, w: number, h: number): Rect {
  const side = Math.ceil(Math.max(box.w, box.h) * 1.25) + 16
  const cw = Math.min(side, w)
  const ch = Math.min(side, h)
  const cx = box.x + box.w / 2
  const cy = box.y + box.h / 2
  const x = Math.min(Math.max(Math.round(cx - cw / 2), 0), w - cw)
  const y = Math.min(Math.max(Math.round(cy - ch / 2), 0), h - ch)
  return { x, y, w: cw, h: ch }
}

export interface PersonSegmenter {
  /**
   * 画像から人物の信頼度マスク（0..255、画像と同じ大きさ）を作る。
   * refinePasses 回、見つけた人物の周りを正方形に切り出して、検出し直す（0 なら全体を 1 回だけ）。
   * モデルの入力は 256×256 しかなく、全体を入れると、縁が粗く、人物が横に潰れて、誤検出も増えるため。
   * 切り出した範囲の外は 0 にする（人物は 1 人、または近くにまとまっている前提）。
   */
  segment: (image: ImageData, refinePasses?: number) => Uint8Array
  close: () => void
  /** 動作確認用: 使っているモデルの情報。 */
  info: {
    labels: string[]
    maskCount: number | null
    delegate: 'GPU' | 'CPU'
    /** モデルが返したマスクの大きさ（入力画像と違えば拡大している）。 */
    maskSize: { width: number; height: number } | null
    /** 直近の refine で切り出した範囲（動作確認用）。 */
    crop: Rect | null
  }
}

/** マスクを dw×dh に拡大縮小する（モデルの出力が入力画像と違う大きさのとき用）。 */
function resizeMask(src: Uint8Array, sw: number, sh: number, dw: number, dh: number): Uint8Array {
  const from = new OffscreenCanvas(sw, sh)
  const fromCtx = from.getContext('2d')
  const to = new OffscreenCanvas(dw, dh)
  const toCtx = to.getContext('2d', { willReadFrequently: true })
  if (!fromCtx || !toCtx) throw new Error('A 2D canvas is not available in this browser.')
  const rgba = new Uint8ClampedArray(sw * sh * 4)
  for (let i = 0; i < src.length; i++) {
    rgba[i * 4] = src[i]
    rgba[i * 4 + 3] = 255
  }
  fromCtx.putImageData(new ImageData(rgba, sw, sh), 0, 0)
  toCtx.imageSmoothingQuality = 'high'
  toCtx.drawImage(from, 0, 0, dw, dh)
  const out = toCtx.getImageData(0, 0, dw, dh).data
  const result = new Uint8Array(dw * dh)
  for (let i = 0; i < result.length; i++) result[i] = out[i * 4]
  return result
}

/**
 * MediaPipe の Image Segmenter を作る。GPU が使えなければ CPU にする。
 * 人物の信頼度は、モデルによって次のどれかから求める:
 *   - ラベルに "person" があればその信頼度
 *   - "background" があれば 1 - その信頼度（髪・顔・服などに分けるモデル）
 *   - マスクが 1 枚だけならそれを人物とみなす
 */
export async function createPersonSegmenter(model: PersonModel): Promise<PersonSegmenter> {
  const { ImageSegmenter: Segmenter } = await import('@mediapipe/tasks-vision')
  const fileset = { wasmLoaderPath: wasmLoaderUrl, wasmBinaryPath: wasmBinaryUrl }
  const make = (delegate: 'GPU' | 'CPU') =>
    Segmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URLS[model], delegate },
      runningMode: 'IMAGE',
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    })

  let segmenter: ImageSegmenter
  let delegate: 'GPU' | 'CPU' = 'GPU'
  try {
    segmenter = await make('GPU')
  } catch (e) {
    console.warn('MediaPipe: the GPU delegate is not available, falling back to the CPU.', e)
    delegate = 'CPU'
    segmenter = await make('CPU')
  }

  const labels = segmenter.getLabels()
  const personIdx = labels.findIndex((l) => l.toLowerCase() === 'person')
  const backgroundIdx = labels.findIndex((l) => l.toLowerCase() === 'background')
  const info: PersonSegmenter['info'] = { labels, maskCount: null, delegate, maskSize: null, crop: null }

  const personConfidence = (masks: MPMask[]): { data: Float32Array; invert: boolean; mask: MPMask } => {
    if (personIdx >= 0 && masks[personIdx]) {
      return { data: masks[personIdx].getAsFloat32Array(), invert: false, mask: masks[personIdx] }
    }
    if (backgroundIdx >= 0 && masks[backgroundIdx]) {
      return { data: masks[backgroundIdx].getAsFloat32Array(), invert: true, mask: masks[backgroundIdx] }
    }
    if (masks.length === 1) return { data: masks[0].getAsFloat32Array(), invert: false, mask: masks[0] }
    if (masks.length > 1) return { data: masks[0].getAsFloat32Array(), invert: true, mask: masks[0] } // 先頭 = 背景とみなす
    throw new Error('The model returned no confidence masks.')
  }

  /** 1 回の検出。モデルが返したマスクが画像と違う大きさなら、画像の大きさに拡大して返す。 */
  const segmentOnce = (image: ImageData): Uint8Array => {
    const result = segmenter.segment(image)
    try {
      const masks = result.confidenceMasks ?? []
      info.maskCount = masks.length
      const { data, invert, mask } = personConfidence(masks)
      info.maskSize = { width: mask.width, height: mask.height }
      const out = new Uint8Array(data.length)
      for (let i = 0; i < data.length; i++) {
        const v = invert ? 1 - data[i] : data[i]
        out[i] = Math.max(0, Math.min(255, Math.round(v * 255)))
      }
      return mask.width === image.width && mask.height === image.height
        ? out
        : resizeMask(out, mask.width, mask.height, image.width, image.height)
    } finally {
      result.close()
    }
  }

  // 切り出し用の作業用キャンバス（フレームごとに作り直さない）
  let scratch: OffscreenCanvas | null = null
  const crop = (image: ImageData, r: Rect): ImageData => {
    if (!scratch || scratch.width !== image.width || scratch.height !== image.height) {
      scratch = new OffscreenCanvas(image.width, image.height)
    }
    const ctx = scratch.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('A 2D canvas is not available in this browser.')
    ctx.putImageData(image, 0, 0)
    return ctx.getImageData(r.x, r.y, r.w, r.h)
  }

  return {
    info,
    segment(image, refinePasses = 0) {
      const { width: w, height: h } = image
      let mask = segmentOnce(image)
      info.crop = null
      for (let pass = 0; pass < refinePasses; pass++) {
        const box = personBox(mask, w, h)
        if (!box) break // 人物が見つからなかった: 切り出しても仕方がない
        const r = squareCrop(box, w, h)
        const part = segmentOnce(crop(image, r))
        // 切り出した範囲の結果だけを残す（外は 0）。次の反復は、この結果の範囲でさらに寄る
        mask = new Uint8Array(w * h)
        for (let y = 0; y < r.h; y++) {
          mask.set(part.subarray(y * r.w, (y + 1) * r.w), (r.y + y) * w + r.x)
        }
        info.crop = r
      }
      return mask
    },
    close() {
      segmenter.close()
    },
  }
}
