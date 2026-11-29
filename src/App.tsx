import { useCallback, useEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { Alert, Box, Button, Chip, LinearProgress, Stack, Typography } from '@mui/material'
import { Controls } from './components/Controls'
import { AfterimageRenderer } from './gl/renderer'
import { filesFromDataTransfer } from './lib/dropFiles'
import { decodeFrames, isImageFile, sortByName } from './lib/frames'
import { DEFAULT_PARAMS } from './lib/params'
import type { Params } from './lib/params'

declare global {
  interface Window {
    /** 開発時のみ: ブラウザのコンソール / 自動テストから操作するためのフック。 */
    __oa?: {
      load: (files: File[]) => Promise<void>
      setParams: (patch: Partial<Params>) => void
      setBackground: (file: File | null) => Promise<void>
      /** パラメータを一時的に変えて同期的に描画し、GPU 完了までの ms を返す。 */
      bench: (patch: Partial<Params>) => number
    }
  }
}

type Status =
  | { kind: 'idle' }
  | { kind: 'loading'; done: number; total: number }
  | { kind: 'error'; message: string }

interface Info {
  frames: number
  width: number
  height: number
  thinned: boolean
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<AfterimageRenderer | null>(null)
  const filesRef = useRef<File[]>([])
  const loadSeq = useRef(0)

  const [params, setParams] = useState<Params>(DEFAULT_PARAMS)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [info, setInfo] = useState<Info | null>(null)
  const [hasBg, setHasBg] = useState(false)
  const [bgTick, setBgTick] = useState(0)
  const [dragging, setDragging] = useState(false)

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

  const load = useCallback(async (files: File[], maxWidth: number) => {
    const renderer = rendererRef.current
    if (!renderer) return
    const images = sortByName(files.filter(isImageFile))
    if (images.length < 2) {
      setStatus({ kind: 'error', message: 'Select at least 2 frame images.' })
      return
    }
    const seq = ++loadSeq.current
    setStatus({ kind: 'loading', done: 0, total: images.length })
    try {
      const res = await decodeFrames(images, maxWidth, (done, total) => {
        if (seq === loadSeq.current) setStatus({ kind: 'loading', done, total })
      })
      if (seq !== loadSeq.current) {
        res.bitmaps.forEach((b) => b.close())
        return
      }
      renderer.setFrames(res.bitmaps, res.width, res.height)
      res.bitmaps.forEach((b) => b.close())
      setInfo({ frames: res.bitmaps.length, width: res.width, height: res.height, thinned: res.thinned })
      setStatus({ kind: 'idle' })
    } catch (e) {
      if (seq === loadSeq.current) setStatus({ kind: 'error', message: errorMessage(e) })
    }
  }, [])

  const onFiles = useCallback((files: File[]) => {
    filesRef.current = files
    void load(files, params.maxWidth)
  }, [load, params.maxWidth])

  // 処理解像度を変えたら、保持しているファイルを読み直す
  useEffect(() => {
    if (filesRef.current.length === 0) return
    const id = setTimeout(() => void load(filesRef.current, params.maxWidth), 300)
    return () => clearTimeout(id)
  }, [params.maxWidth, load])

  // パラメータが変わったら再描画（1 フレームにまとめる）
  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer || !info) return
    const id = requestAnimationFrame(() => {
      try {
        renderer.update(params)
      } catch (e) {
        setStatus({ kind: 'error', message: errorMessage(e) })
      }
    })
    return () => cancelAnimationFrame(id)
  }, [params, info, bgTick])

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
    const blob = await renderer.toBlob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'afterimage.png'
    a.click()
    URL.revokeObjectURL(url)
  }, [])

  // 開発時のみ: コンソールから操作するフック
  useEffect(() => {
    if (!import.meta.env.DEV) return
    window.__oa = {
      load: async (files) => {
        filesRef.current = files
        await load(files, params.maxWidth)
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
    }
    return () => {
      delete window.__oa
    }
  }, [load, patch, onBackgroundFile, params])

  const onDrop = async (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    onFiles(await filesFromDataTransfer(e.dataTransfer))
  }

  const usedCount = info ? Math.floor((info.frames - 1) / Math.max(1, Math.round(params.every))) + 1 : 0

  return (
    <Box
      sx={{ display: 'flex', height: '100%', minHeight: 0 }}
      onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => void onDrop(e)}
    >
      <Box
        sx={{
          flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
          p: 2, bgcolor: '#0b0b0d', position: 'relative',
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

      <Box sx={{ width: 360, flexShrink: 0, overflowY: 'auto', p: 2, borderLeft: 1, borderColor: 'divider' }}>
        <Stack spacing={2}>
          <Typography variant="h6">overlay-afterimage</Typography>

          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            <Button component="label" size="small" variant="contained">
              Frames…
              <input hidden type="file" multiple accept="image/*"
                onChange={(e) => { onFiles(Array.from(e.target.files ?? [])); e.target.value = '' }} />
            </Button>
            <Button component="label" size="small" variant="contained">
              Folder…
              <input hidden type="file" multiple
                ref={(el) => { el?.setAttribute('webkitdirectory', '') }}
                onChange={(e) => { onFiles(Array.from(e.target.files ?? [])); e.target.value = '' }} />
            </Button>
            <Button component="label" size="small" variant="outlined">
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

          {status.kind === 'loading' && (
            <Box>
              <Typography variant="caption">Loading {status.done} / {status.total}</Typography>
              <LinearProgress variant="determinate" value={(status.done / status.total) * 100} />
            </Box>
          )}
          {status.kind === 'error' && <Alert severity="error">{status.message}</Alert>}
          {info && (
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              <Chip size="small" label={`${info.frames} frames`} />
              <Chip size="small" label={`${info.width}×${info.height}`} />
              {info.thinned && <Chip size="small" color="warning" label="thinned to fit memory" />}
            </Stack>
          )}

          <Controls params={params} onChange={patch} usedCount={usedCount} hasBackgroundImage={hasBg} />
        </Stack>
      </Box>
    </Box>
  )
}
