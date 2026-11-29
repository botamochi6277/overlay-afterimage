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

export interface PersonSegmenter {
  /** 画像から人物の信頼度マスク（0..255、画像と同じ大きさ）を作る。 */
  segment: (image: ImageData) => Uint8Array
  close: () => void
  /** 動作確認用: 使っているモデルの情報。 */
  info: { labels: string[]; maskCount: number | null; delegate: 'GPU' | 'CPU' }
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
  const info: PersonSegmenter['info'] = { labels, maskCount: null, delegate }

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

  return {
    info,
    segment(image) {
      const result = segmenter.segment(image)
      try {
        const masks = result.confidenceMasks ?? []
        info.maskCount = masks.length
        const { data, invert, mask } = personConfidence(masks)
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
    },
    close() {
      segmenter.close()
    },
  }
}
