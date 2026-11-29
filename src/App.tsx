import { useCallback, useEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { Alert, Backdrop, Box, Button, Chip, LinearProgress, Link, Paper, Stack, Typography } from '@mui/material'
import { Controls } from './components/Controls'
import { PlayerBar } from './components/PlayerBar'
import { ExportSection } from './components/ExportSection'
import type { ExportProgress } from './components/ExportSection'
import { AfterimageRenderer } from './gl/renderer'
import { downloadBlob } from './lib/download'
import { filesFromDataTransfer } from './lib/dropFiles'
import type { ExportFormat, FrameSource } from './lib/exporter'
import { decodeFrames, isImageFile, sortByName } from './lib/frames'
import type { DecodedFrames } from './lib/frames'
import { DEFAULT_PARAMS } from './lib/params'
import type { Params } from './lib/params'
import { isVideoFile, openVideo } from './lib/video'
import { VideoImportDialog } from './components/VideoImportDialog'
import type { VideoImportSettings } from './components/VideoImportDialog'

declare global {
  interface Window {
    /** 開発時のみ: ブラウザのコンソール / 自動テストから操作するためのフック。 */
    __oa?: {
      load: (files: File[]) => Promise<void>
      /** 動画を読み込む（ダイアログは開かず、範囲とフレームレートを直接指定する）。 */
      loadVideo: (file: File, start: number, end: number, fps: number) => Promise<void>
      setParams: (patch: Partial<Params>) => void
      setBackground: (file: File | null) => Promise<void>
      /** パラメータを一時的に変えて同期的に描画し、GPU 完了までの ms を返す。 */
      bench: (patch: Partial<Params>) => number
      /** アニメーションを書き出して Blob を返す（ダウンロードはしない）。 */
      exportTest: (format: ExportFormat, fps?: number, gifWidth?: number) => Promise<Blob | null>
    }
  }
}

type Status =
  | { kind: 'idle' }
  | { kind: 'loading'; label: string; done: number; total: number }
  | { kind: 'error'; message: string }

/** フレームの読み込み元。解像度を変えたときの読み直しのため、直近のものを覚えておく。 */
type LoadSource =
  | { kind: 'images'; files: File[] }
  | { kind: 'video'; file: File; start: number; end: number; fps: number }

interface Info {
  /** 読み込みのたびに増える番号。フレームが入れ替わったことを知るために使う。 */
  id: number
  frames: number
  width: number
  height: number
  thinned: boolean
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

const REPO_URL = 'https://github.com/botamochi6277/overlay-afterimage'

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<AfterimageRenderer | null>(null)
  const sourceRef = useRef<LoadSource | null>(null)
  const loadSeq = useRef(0)
  const infoSeq = useRef(0)
  const segToken = useRef<{ cancelled: boolean } | null>(null) // 進行中の人物検出（打ち切り用）
  const personKeyRef = useRef('') // 人物マスクを作り終えた「フレームの読み込み + モデル」

  const [params, setParams] = useState<Params>(DEFAULT_PARAMS)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [info, setInfo] = useState<Info | null>(null)
  const [hasBg, setHasBg] = useState(false)
  const [bgTick, setBgTick] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [videoFile, setVideoFile] = useState<File | null>(null) // 取り込みダイアログで開いている動画
  const [segNote, setSegNote] = useState<string | null>(null) // 人物マスクを作った結果の表示（モデル・時間）
  const [exporting, setExporting] = useState<ExportProgress | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(true)
  const [fps, setFps] = useState(30)
  const frameRef = useRef(0) // 再生開始時に、いま表示しているフレームを読むための控え

  const patch = useCallback((p: Partial<Params>) => setParams((cur) => ({ ...cur, ...p })), [])

  // レンダラの初期化
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    try {
      rendererRef.current = new AfterimageRenderer(canvas)
    } catch (e) {
      const message = errorMessage(e)
      queueMicrotask(() => setStatus({ kind: 'error', message }))
    }
    return () => {
      rendererRef.current?.dispose()
      rendererRef.current = null
    }
  }, [])

  const load = useCallback(async (source: LoadSource, maxWidth: number) => {
    const renderer = rendererRef.current
    if (!renderer) return
    const images = source.kind === 'images' ? sortByName(source.files.filter(isImageFile)) : []
    if (source.kind === 'images' && images.length < 2) {
      setStatus({ kind: 'error', message: 'Select at least 2 frame images.' })
      return
    }
    const seq = ++loadSeq.current
    const label = 'Loading frames…'
    const onProgress = (done: number, total: number) => {
      if (seq === loadSeq.current) setStatus({ kind: 'loading', label, done, total })
    }
    // 画像は枚数が最初から分かる。動画は開いて調べるまで分からない（total 0 = 不定）
    setStatus({ kind: 'loading', label, done: 0, total: source.kind === 'images' ? images.length : 0 })
    try {
      let res: DecodedFrames
      if (source.kind === 'images') {
        res = await decodeFrames(images, maxWidth, onProgress)
      } else {
        const reader = await openVideo(source.file)
        try {
          res = await reader.decode({
            start: source.start, end: source.end, fps: source.fps, maxWidth, onProgress,
          })
        } finally {
          reader.close()
        }
      }
      if (seq !== loadSeq.current) {
        res.bitmaps.forEach((b) => b.close())
        return
      }
      renderer.setFrames(res.bitmaps, res.width, res.height)
      res.bitmaps.forEach((b) => b.close())
      setInfo({
        id: ++infoSeq.current, frames: res.bitmaps.length, width: res.width, height: res.height,
        thinned: res.thinned,
      })
      setSegNote(null)
      setPlaying(false)
      setStatus({ kind: 'idle' })
    } catch (e) {
      if (seq === loadSeq.current) setStatus({ kind: 'error', message: errorMessage(e) })
    }
  }, [])

  const onFiles = useCallback((files: File[]) => {
    if (exporting) return // 書き出し中はフレームを差し替えない
    // 動画だけが渡されたら、範囲とフレームレートを決めるダイアログを開く
    if (files.length > 0 && files.every(isVideoFile)) {
      setVideoFile(files[0])
      return
    }
    const source: LoadSource = { kind: 'images', files }
    sourceRef.current = source
    void load(source, params.maxWidth)
  }, [load, params.maxWidth, exporting])

  const onVideoImport = useCallback((file: File, s: VideoImportSettings) => {
    setVideoFile(null)
    const source: LoadSource = { kind: 'video', file, start: s.start, end: s.end, fps: s.fps }
    sourceRef.current = source
    setFps(Math.max(1, Math.min(60, Math.round(s.fps)))) // 再生・書き出しの速さを、取り出したフレームレートに合わせる
    void load(source, params.maxWidth)
  }, [load, params.maxWidth])

  // 処理解像度を変えたら、保持している読み込み元（画像 / 動画）から読み直す
  useEffect(() => {
    const source = sourceRef.current
    if (!source) return
    const id = setTimeout(() => void load(source, params.maxWidth), 300)
    return () => clearTimeout(id)
  }, [params.maxWidth, load])

  // 人物マスク（MediaPipe）: person / hybrid が選ばれていて、まだ作っていなければ、全フレームで作る。
  // 作り終わるまでは、レンダラが差分で表示する。
  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer || !info || exporting || params.detection === 'difference') return
    const model = params.personModel
    const refine = params.personRefine
    const key = `${info.id}:${model}:${refine ? 'refined' : 'plain'}`
    if (personKeyRef.current === key) return
    const token = { cancelled: false }
    segToken.current = token
    const frames = info.frames
    // 条件が変わって打ち切られた（次の検出に引き継がれていない）なら、読み込み表示を消す
    const abandon = () => {
      if (segToken.current === token) setStatus({ kind: 'idle' })
    }
    void (async () => {
      const label = 'Detecting people…'
      setStatus({ kind: 'loading', label, done: 0, total: 0 })
      try {
        const t0 = performance.now()
        const { createPersonSegmenter } = await import('./lib/segmenter')
        const segmenter = await createPersonSegmenter(model)
        try {
          const masks: Uint8Array[] = []
          for (let i = 0; i < frames; i++) {
            if (token.cancelled) return abandon()
            masks.push(segmenter.segment(renderer.readFrame(i), refine ? 2 : 0))
            setStatus({ kind: 'loading', label, done: i + 1, total: frames })
            await new Promise<void>((resolve) => setTimeout(resolve, 0)) // 進捗を描画させる
          }
          if (token.cancelled) return abandon()
          renderer.setPersonMasks(masks)
          personKeyRef.current = key
          const seconds = (performance.now() - t0) / 1000
          console.info('[MediaPipe]', {
            model, labels: segmenter.info.labels, maskCount: segmenter.info.maskCount,
            delegate: segmenter.info.delegate, frames, seconds: +seconds.toFixed(2),
          })
          setSegNote(
            `Person masks · ${model}${refine ? ' · refined' : ''} · ${seconds.toFixed(1)} s · ${segmenter.info.delegate}`,
          )
          setStatus({ kind: 'idle' })
          setBgTick((t) => t + 1)
        } finally {
          segmenter.close()
        }
      } catch (e) {
        if (!token.cancelled) {
          setStatus({ kind: 'error', message: `Person detection failed: ${errorMessage(e)}` })
          patch({ detection: 'difference' })
        }
      }
    })()
    return () => {
      token.cancelled = true // 条件が変わったら、進行中の検出を打ち切る
    }
  }, [info, params.detection, params.personModel, params.personRefine, exporting, patch])

  // パラメータが変わったら再描画（1 フレームにまとめる）
  useEffect(() => {
    const renderer = rendererRef.current
    // 書き出し中は書き出し側が canvas を使うので、プレビューは描かない（終わったら再描画される）
    if (!renderer || !info || exporting) return
    const id = requestAnimationFrame(() => {
      try {
        renderer.update(params)
      } catch (e) {
        setStatus({ kind: 'error', message: errorMessage(e) })
      }
    })
    return () => cancelAnimationFrame(id)
  }, [params, info, bgTick, exporting])

  const onBackgroundFile = useCallback(async (file: File | null) => {
    const renderer = rendererRef.current
    if (!renderer) return
    try {
      if (!file) {
        renderer.setBackgroundImage(null)
        setHasBg(false)
        patch({ bgMode: 'estimate' })
      } else {
        renderer.setBackgroundImage(await createImageBitmap(file))
        setHasBg(true)
        patch({ bgMode: 'image' })
      }
      setBgTick((t) => t + 1)
    } catch (e) {
      setStatus({ kind: 'error', message: errorMessage(e) })
    }
  }, [patch])

  const save = useCallback(async () => {
    const renderer = rendererRef.current
    if (!renderer) return
    downloadBlob(await renderer.toBlob(), 'afterimage.png')
  }, [])

  /** 使うフレームすべてを描いてアニメーションにする。失敗・中止なら null。 */
  const runExport = useCallback(async (
    format: ExportFormat, fps: number, gifWidth: number,
  ): Promise<Blob | null> => {
    const renderer = rendererRef.current
    if (!renderer || !info) return null
    const abort = new AbortController()
    abortRef.current = abort
    const count = renderer.usedCount(params.every)
    setStatus({ kind: 'idle' })
    setExporting({ done: 0, total: count, phase: 'Preparing' })
    const src: FrameSource = {
      canvas: renderer.canvas,
      count,
      draw: (t) => renderer.update({ ...params, frame: t }),
    }
    const opt = {
      fps,
      gifWidth,
      signal: abort.signal,
      onProgress: (done: number, total: number, phase: string) => setExporting({ done, total, phase }),
    }
    try {
      // エンコーダ (mediabunny / gifenc) は大きいので、書き出すときに初めて読み込む
      const { exportGif, exportMp4 } = await import('./lib/exporter')
      return format === 'gif' ? await exportGif(src, opt) : await exportMp4(src, opt)
    } catch (e) {
      const cancelled = e instanceof Error && e.name === 'ExportCancelled'
      if (!cancelled) setStatus({ kind: 'error', message: errorMessage(e) })
      return null
    } finally {
      abortRef.current = null
      setExporting(null)
    }
  }, [info, params])

  const onExport = useCallback(async (format: ExportFormat, fps: number, gifWidth: number) => {
    setPlaying(false) // 書き出しは canvas を使うので、再生は止める
    const blob = await runExport(format, fps, gifWidth)
    if (blob) downloadBlob(blob, `afterimage.${format}`)
  }, [runExport])

  // 開発時のみ: コンソールから操作するフック
  useEffect(() => {
    if (!import.meta.env.DEV) return
    window.__oa = {
      load: async (files) => {
        const source: LoadSource = { kind: 'images', files }
        sourceRef.current = source
        await load(source, params.maxWidth)
      },
      loadVideo: async (file, start, end, videoFps) => {
        const source: LoadSource = { kind: 'video', file, start, end, fps: videoFps }
        sourceRef.current = source
        setFps(Math.max(1, Math.min(60, Math.round(videoFps))))
        await load(source, params.maxWidth)
      },
      setParams: patch,
      setBackground: onBackgroundFile,
      bench: (p) => {
        const renderer = rendererRef.current
        if (!renderer) return -1
        const t0 = performance.now()
        renderer.update({ ...params, ...p })
        renderer.sync()
        return performance.now() - t0
      },
      exportTest: (format, fps = 30, gifWidth = 480) => runExport(format, fps, gifWidth),
    }
    return () => {
      delete window.__oa
    }
  }, [load, patch, onBackgroundFile, params, runExport])

  const onDrop = async (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    onFiles(await filesFromDataTransfer(e.dataTransfer))
  }

  const usedCount = info ? Math.floor((info.frames - 1) / Math.max(1, Math.round(params.every))) + 1 : 0
  const loading = status.kind === 'loading' ? status : null
  // 表示中のフレーム番号（大きい値は最後に丸める）
  const currentFrame = Math.min(params.frame, Math.max(0, usedCount - 1))

  useEffect(() => {
    frameRef.current = currentFrame
  }, [currentFrame])

  // 再生: 経過時間から進めるフレーム数を決める（描画が遅れても再生速度は保つ）
  useEffect(() => {
    if (!playing || usedCount < 2 || exporting) return
    const max = usedCount - 1
    let pos = frameRef.current
    let last = performance.now()
    let acc = 0
    let raf = 0
    const tick = (now: number) => {
      acc += (now - last) / 1000
      last = now
      const step = Math.floor(acc * fps)
      if (step >= 1) {
        acc -= step / fps
        pos += step
        if (pos > max) {
          if (loop) {
            pos %= max + 1
          } else {
            patch({ frame: max })
            setPlaying(false)
            return
          }
        }
        patch({ frame: pos })
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, usedCount, exporting, loop, fps, patch])

  const togglePlay = () => {
    // 最後のフレームで再生を押したら、先頭のフレームを表示して先頭から再生し直す（動画プレイヤーと同じ）
    if (!playing && currentFrame >= usedCount - 1) patch({ frame: 0 })
    setPlaying((p) => !p)
  }

  const onSeek = (frame: number) => {
    setPlaying(false)
    patch({ frame })
  }

  return (
    <Box
      sx={{ display: 'flex', height: '100%', minHeight: 0 }}
      onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => void onDrop(e)}
    >
      {/* 読み込み中は、画面中央に大きく進捗を出す */}
      <Backdrop
        open={loading !== null}
        sx={{ zIndex: (theme) => theme.zIndex.modal + 1, bgcolor: 'rgba(0, 0, 0, 0.65)' }}
      >
        {loading && (
          <Paper elevation={8} sx={{ p: 3, width: 'min(420px, 80vw)' }}>
            <Typography variant="h6" gutterBottom>{loading.label}</Typography>
            {/* 総数がまだ分からない間（動画を開いて調べている間）は、不定の進捗にする */}
            <LinearProgress
              variant={loading.total > 0 ? 'determinate' : 'indeterminate'}
              value={loading.total > 0 ? (loading.done / loading.total) * 100 : 0}
              sx={{ height: 10, borderRadius: 5 }}
            />
            <Typography variant="body1" sx={{ mt: 1.5, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
              {loading.total > 0 ? `${loading.done} / ${loading.total}` : 'Reading the video…'}
            </Typography>
          </Paper>
        )}
      </Backdrop>

      <VideoImportDialog file={videoFile} onCancel={() => setVideoFile(null)} onImport={onVideoImport} />

      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', bgcolor: '#0b0b0d' }}>
        <Box
          sx={{
            flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
            p: 2, position: 'relative',
          }}
        >
          <canvas
            ref={canvasRef}
            style={{ maxWidth: '100%', maxHeight: '100%', display: info ? 'block' : 'none' }}
          />
          {!info && (
            <Typography color="text.secondary" align="center">
              Drop a folder of consecutive frames here,<br />or use the buttons on the right.
            </Typography>
          )}
          {dragging && (
            <Box
              sx={{
                position: 'absolute', inset: 8, border: '2px dashed', borderColor: 'primary.main',
                borderRadius: 2, pointerEvents: 'none', bgcolor: 'rgba(100,150,255,0.08)',
              }}
            />
          )}
        </Box>
        <PlayerBar
          frame={currentFrame}
          count={usedCount}
          fps={fps}
          playing={playing}
          loop={loop}
          disabled={!info || exporting !== null}
          onTogglePlay={togglePlay}
          onSeek={onSeek}
          onToggleLoop={() => setLoop((l) => !l)}
        />
      </Box>

      <Box sx={{ width: 360, flexShrink: 0, overflowY: 'auto', p: 2, borderLeft: 1, borderColor: 'divider' }}>
        <Stack spacing={2}>
          <Stack direction="row" sx={{ alignItems: 'baseline', justifyContent: 'space-between' }}>
            <Typography variant="h6">overlay-afterimage</Typography>
            <Link href={REPO_URL} target="_blank" rel="noopener noreferrer" variant="body2">
              GitHub
            </Link>
          </Stack>

          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            <Button component="label" size="small" variant="contained" disabled={exporting !== null}>
              Frames…
              <input hidden type="file" multiple accept="image/*"
                onChange={(e) => { onFiles(Array.from(e.target.files ?? [])); e.target.value = '' }} />
            </Button>
            <Button component="label" size="small" variant="contained" disabled={exporting !== null}>
              Folder…
              <input hidden type="file" multiple
                ref={(el) => { el?.setAttribute('webkitdirectory', '') }}
                onChange={(e) => { onFiles(Array.from(e.target.files ?? [])); e.target.value = '' }} />
            </Button>
            <Button component="label" size="small" variant="contained" disabled={exporting !== null}>
              Video…
              <input hidden type="file" accept="video/*,.mkv"
                onChange={(e) => { onFiles(Array.from(e.target.files ?? [])); e.target.value = '' }} />
            </Button>
            <Button component="label" size="small" variant="outlined" disabled={exporting !== null}>
              Background image…
              <input hidden type="file" accept="image/*"
                onChange={(e) => { void onBackgroundFile(e.target.files?.[0] ?? null); e.target.value = '' }} />
            </Button>
            {hasBg && (
              <Button size="small" onClick={() => void onBackgroundFile(null)}>Clear background</Button>
            )}
            <Button size="small" variant="outlined" disabled={!info} onClick={() => void save()}>
              Save PNG
            </Button>
          </Stack>

          {status.kind === 'error' && <Alert severity="error">{status.message}</Alert>}
          {info && (
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              <Chip size="small" label={`${info.frames} frames`} />
              <Chip size="small" label={`${info.width}×${info.height}`} />
              {info.thinned && <Chip size="small" color="warning" label="thinned to fit memory" />}
              {segNote && <Chip size="small" color="success" label={segNote} />}
            </Stack>
          )}

          <Box sx={{ pointerEvents: exporting ? 'none' : 'auto', opacity: exporting ? 0.5 : 1 }}>
            <Controls params={params} onChange={patch} hasBackgroundImage={hasBg} />
          </Box>

          <ExportSection
            frameCount={usedCount}
            frameWidth={info?.width ?? 0}
            fps={fps}
            onFps={setFps}
            progress={exporting}
            onExport={(f, fps, w) => void onExport(f, fps, w)}
            onCancel={() => abortRef.current?.abort()}
          />
        </Stack>
      </Box>
    </Box>
  )
}
