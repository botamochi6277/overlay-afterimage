const IMAGE_EXT = /\.(png|jpe?g|webp|bmp|gif|avif)$/i

export function isImageFile(f: File): boolean {
  return f.type.startsWith('image/') || IMAGE_EXT.test(f.name)
}

/** 名前順（数字は数として比較: img2 < img10）。 */
export function sortByName(files: File[]): File[] {
  return [...files].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
}

export interface DecodedFrames {
  bitmaps: ImageBitmap[]
  width: number
  height: number
  /** 読み込んだ枚数が上限を超えたため間引いた場合 true。 */
  thinned: boolean
}

/** GPU に載せるフレーム数の上限（メモリのため）。 */
export const MAX_FRAMES = 120

/**
 * 画像を maxWidth を超えないように縮小して全部デコードする。
 * すべて最初の画像と同じ縦横比・大きさに揃える。
 */
export async function decodeFrames(
  files: File[],
  maxWidth: number,
  onProgress: (done: number, total: number) => void,
): Promise<DecodedFrames> {
  let picked = files
  let thinned = false
  if (files.length > MAX_FRAMES) {
    thinned = true
    picked = Array.from({ length: MAX_FRAMES }, (_, i) =>
      files[Math.round((i * (files.length - 1)) / (MAX_FRAMES - 1))])
  }

  const first = await createImageBitmap(picked[0])
  const scale = Math.min(1, maxWidth / first.width)
  // H.264 (mp4) は幅・高さが偶数でないと符号化できないので、偶数に揃える
  const even = (v: number) => Math.max(2, 2 * Math.round(v / 2))
  const width = even(first.width * scale)
  const height = even(first.height * scale)
  first.close()

  const bitmaps: ImageBitmap[] = []
  try {
    for (let i = 0; i < picked.length; i++) {
      bitmaps.push(await createImageBitmap(picked[i], {
        resizeWidth: width,
        resizeHeight: height,
        resizeQuality: 'high',
      }))
      onProgress(i + 1, picked.length)
    }
  } catch (e) {
    bitmaps.forEach((b) => b.close())
    throw e
  }
  return { bitmaps, width, height, thinned }
}
