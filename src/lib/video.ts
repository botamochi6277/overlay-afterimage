import type { InputVideoTrack } from 'mediabunny'
import { MAX_FRAMES } from './frames'
import type { DecodedFrames } from './frames'

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv)$/i

export function isVideoFile(f: File): boolean {
  return f.type.startsWith('video/') || VIDEO_EXT.test(f.name)
}

export interface VideoInfo {
  /** 回転などを反映した、表示上の大きさ（px）。 */
  width: number
  height: number
  /** 先頭のフレームの時刻と、トラックの終わりの時刻（秒）。 */
  start: number
  end: number
  /** 推定したフレームレート。 */
  fps: number
  codec: string | null
}

export interface DecodeOptions {
  /** 取り出す範囲（秒）。 */
  start: number
  end: number
  /** 1 秒あたりに取り出すフレーム数。 */
  fps: number
  /** 処理解像度の最大幅（px）。 */
  maxWidth: number
  onProgress: (done: number, total: number) => void
}

export interface VideoReader {
  info: VideoInfo
  /** 指定時刻のフレームを、プレビュー用に縮小した ImageBitmap で返す。 */
  thumbnail: (time: number) => Promise<ImageBitmap | null>
  /** 範囲から等間隔にフレームを取り出す。 */
  decode: (opts: DecodeOptions) => Promise<DecodedFrames>
  close: () => void
}

/** 範囲と fps から取り出すフレーム数を決める（両端を含む）。 */
export function frameCountFor(start: number, end: number, fps: number): number {
  return Math.max(0, Math.floor((end - start) * fps + 1e-6) + 1)
}

/**
 * 動画ファイルを開く。デコードは mediabunny（WebCodecs）で行うので、時刻を指定して
 * フレームを正確に取り出せ、<video> のシークと違ってタブが裏にあっても動く。
 * 端末の回転情報は反映される。mediabunny は大きいので、使うときに初めて読み込む。
 */
export async function openVideo(file: File): Promise<VideoReader> {
  const { ALL_FORMATS, BlobSource, CanvasSink, Input } = await import('mediabunny')
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS })
  try {
    const track: InputVideoTrack | null = await input.getPrimaryVideoTrack()
    if (!track) throw new Error('No video track was found in this file.')
    const codec = await track.getCodec()
    if (!(await track.canDecode())) {
      throw new Error(
        `This browser cannot decode this video${codec ? ` (codec: ${codec})` : ''}. ` +
        'Try Chrome or Edge, or convert the video to H.264 (MP4).',
      )
    }
    const [width, height, start, end, rate] = await Promise.all([
      track.getDisplayWidth(),
      track.getDisplayHeight(),
      track.getFirstTimestamp(),
      track.computeDuration(),
      track.computeFrameRateMetrics(),
    ])
    const info: VideoInfo = { width, height, start, end, fps: rate.bestGuessFrameRate, codec }
    const thumbSink = new CanvasSink(track, { width: 320, fit: 'fill' })

    return {
      info,

      async thumbnail(time) {
        const t = Math.min(Math.max(time, start), Math.max(start, end - 1e-3))
        const wrapped = await thumbSink.getCanvas(t)
        return wrapped ? createImageBitmap(wrapped.canvas) : null
      },

      async decode({ start: from, end: to, fps, maxWidth, onProgress }) {
        const total = frameCountFor(from, to, fps)
        if (total < 2) throw new Error('Select a longer range or a higher frame rate (at least 2 frames).')
        if (total > MAX_FRAMES) {
          throw new Error(`Too many frames (${total}). Up to ${MAX_FRAMES} can be loaded: shorten the range or lower the frame rate.`)
        }
        // H.264 (mp4) の書き出しのため、幅・高さは偶数にそろえる
        const even = (v: number) => Math.max(2, 2 * Math.round(v / 2))
        const scale = Math.min(1, maxWidth / width)
        const w = even(width * scale)
        const h = even(height * scale)
        const sink = new CanvasSink(track, { width: w, height: h, fit: 'fill' })

        function* timestamps() {
          for (let i = 0; i < total; i++) yield from + i / fps
        }

        const bitmaps: ImageBitmap[] = []
        try {
          for await (const wrapped of sink.canvasesAtTimestamps(timestamps())) {
            if (wrapped) {
              bitmaps.push(await createImageBitmap(wrapped.canvas))
            } else if (bitmaps.length > 0) {
              bitmaps.push(await createImageBitmap(bitmaps[bitmaps.length - 1])) // 取れない時刻は直前のフレームで埋める
            }
            onProgress(bitmaps.length, total)
          }
        } catch (e) {
          bitmaps.forEach((b) => b.close())
          throw e
        }
        if (bitmaps.length < 2) {
          bitmaps.forEach((b) => b.close())
          throw new Error('Could not decode frames from the selected range.')
        }
        return { bitmaps, width: w, height: h, thinned: false }
      },

      close() {
        input.dispose()
      },
    }
  } catch (e) {
    input.dispose()
    throw e
  }
}
