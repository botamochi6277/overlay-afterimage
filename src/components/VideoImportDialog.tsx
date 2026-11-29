import { useEffect, useRef, useState } from 'react'
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  Slider, Stack, Typography,
} from '@mui/material'
import { MAX_FRAMES } from '../lib/frames'
import { frameCountFor, openVideo } from '../lib/video'
import type { VideoReader } from '../lib/video'
import { ParamSlider } from './ParamSlider'

export interface VideoImportSettings {
  start: number
  end: number
  fps: number
}

interface Props {
  /** null なら閉じている。 */
  file: File | null
  onCancel: () => void
  onImport: (file: File, settings: VideoImportSettings) => void
}

const sec = (t: number) => `${t.toFixed(2)} s`

function Body({ file, onCancel, onImport }: { file: File; onCancel: () => void; onImport: Props['onImport'] }) {
  const [reader, setReader] = useState<VideoReader | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [range, setRange] = useState<[number, number]>([0, 0])
  const [fps, setFps] = useState(10)
  const startCanvas = useRef<HTMLCanvasElement>(null)
  const endCanvas = useRef<HTMLCanvasElement>(null)

  // 動画を開く（メタデータの読み取り）
  useEffect(() => {
    let cancelled = false
    let opened: VideoReader | null = null
    openVideo(file)
      .then((r) => {
        if (cancelled) {
          r.close()
          return
        }
        opened = r
        const { start, end, fps: videoFps } = r.info
        // 初期値: 先頭から 3 秒、動画のフレームレート（30 まで）
        setRange([start, Math.min(end, start + 3)])
        setFps(Math.max(1, Math.min(30, Math.round(videoFps))))
        setReader(r)
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      cancelled = true
      opened?.close()
    }
  }, [file])

  // 範囲の両端のサムネイル（スライダーを止めてから描く）
  useEffect(() => {
    if (!reader) return
    let cancelled = false
    const id = setTimeout(async () => {
      const targets = [[range[0], startCanvas], [range[1], endCanvas]] as const
      for (const [time, ref] of targets) {
        const bitmap = await reader.thumbnail(time).catch(() => null)
        if (!bitmap) continue
        const canvas = ref.current
        if (!cancelled && canvas) {
          canvas.width = bitmap.width
          canvas.height = bitmap.height
          canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
        }
        bitmap.close()
      }
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(id)
    }
  }, [reader, range])

  const count = reader ? frameCountFor(range[0], range[1], fps) : 0
  const tooMany = count > MAX_FRAMES
  const canImport = reader !== null && count >= 2 && !tooMany

  return (
    <>
      <DialogTitle>Import video</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography variant="body2" color="text.secondary" noWrap>{file.name}</Typography>

          {error && <Alert severity="error">{error}</Alert>}
          {!reader && !error && (
            <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
              <CircularProgress size={20} />
              <Typography variant="body2">Reading the video…</Typography>
            </Stack>
          )}

          {reader && (
            <>
              <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                <Chip size="small" label={`${reader.info.width}×${reader.info.height}`} />
                <Chip size="small" label={sec(reader.info.end - reader.info.start)} />
                <Chip size="small" label={`${reader.info.fps.toFixed(2)} fps`} />
                {reader.info.codec && <Chip size="small" label={reader.info.codec} />}
              </Stack>

              <Stack direction="row" spacing={2}>
                {([['Start', range[0], startCanvas], ['End', range[1], endCanvas]] as const).map(
                  ([label, time, ref]) => (
                    <Box key={label} sx={{ flex: 1, minWidth: 0 }}>
                      <canvas ref={ref} style={{ width: '100%', display: 'block', borderRadius: 4, background: '#000' }} />
                      <Typography variant="caption" color="text.secondary">{label}: {sec(time)}</Typography>
                    </Box>
                  ),
                )}
              </Stack>

              <Box>
                <Typography variant="body2">Range to import</Typography>
                <Slider
                  size="small"
                  value={range}
                  min={reader.info.start}
                  max={reader.info.end}
                  step={0.01}
                  disableSwap
                  valueLabelDisplay="auto"
                  valueLabelFormat={sec}
                  onChange={(_, v) => setRange(v as [number, number])}
                />
              </Box>

              <ParamSlider
                label="Frames per second to extract"
                value={fps}
                min={1}
                max={Math.min(60, Math.max(1, Math.ceil(reader.info.fps)))}
                onChange={setFps}
              />

              {tooMany ? (
                <Alert severity="warning">
                  {count} frames is too many. Up to {MAX_FRAMES} can be loaded: shorten the range or lower the frame rate.
                </Alert>
              ) : (
                <Typography variant="body2" color="text.secondary">
                  {count} frames · {sec(range[1] - range[0])}
                </Typography>
              )}
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="contained" disabled={!canImport}
          onClick={() => onImport(file, { start: range[0], end: range[1], fps })}>
          Import
        </Button>
      </DialogActions>
    </>
  )
}

/** 動画ファイルを取り込む前に、範囲とフレームレートを決めるダイアログ。 */
export function VideoImportDialog({ file, onCancel, onImport }: Props) {
  return (
    <Dialog open={file !== null} onClose={onCancel} fullWidth maxWidth="sm">
      {/* file ごとに作り直して、前の動画の状態を持ち越さない */}
      {file && (
        <Body key={`${file.name}:${file.size}:${file.lastModified}`} file={file}
          onCancel={onCancel} onImport={onImport} />
      )}
    </Dialog>
  )
}
