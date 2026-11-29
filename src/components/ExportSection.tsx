import { useState } from 'react'
import { Box, Button, Divider, LinearProgress, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material'
import type { ExportFormat } from '../lib/exporter'
import { ParamSlider } from './ParamSlider'

export interface ExportProgress {
  done: number
  total: number
  phase: string
}

interface Props {
  /** 書き出すフレーム数（every 適用後）。0 ならまだ読み込んでいない。 */
  frameCount: number
  /** 処理解像度の幅（GIF の幅の上限）。 */
  frameWidth: number
  /** フレームレート。プレビューの再生と書き出しで共通。 */
  fps: number
  onFps: (fps: number) => void
  /** null なら書き出していない。 */
  progress: ExportProgress | null
  onExport: (format: ExportFormat, fps: number, gifWidth: number) => void
  onCancel: () => void
}

export function ExportSection({
  frameCount, frameWidth, fps, onFps, progress, onExport, onCancel,
}: Props) {
  const [format, setFormat] = useState<ExportFormat>('mp4')
  const [gifWidth, setGifWidth] = useState(640)
  const exporting = progress !== null
  const seconds = frameCount / fps

  return (
    <Stack spacing={1}>
      <Divider />
      <Typography variant="subtitle2" color="primary">Export animation</Typography>
      <ToggleButtonGroup size="small" exclusive fullWidth value={format} disabled={exporting}
        onChange={(_, v: ExportFormat | null) => { if (v) setFormat(v) }}>
        <ToggleButton value="mp4">MP4</ToggleButton>
        <ToggleButton value="gif">GIF</ToggleButton>
      </ToggleButtonGroup>
      <ParamSlider label="Frame rate (fps, also for preview playback)" value={fps} min={1} max={60}
        disabled={exporting} onChange={onFps} />
      {format === 'gif' && (
        <ParamSlider label="GIF width (px)" value={Math.min(gifWidth, frameWidth)} min={160}
          max={Math.max(160, frameWidth)} step={16} disabled={exporting} onChange={setGifWidth} />
      )}
      <Typography variant="caption" color="text.secondary">
        {frameCount} frames · {seconds.toFixed(1)} s
        {format === 'gif' ? ' · 256 colors, files get large: lower the width' : ' · H.264'}
      </Typography>

      {exporting ? (
        <Box>
          <Typography variant="caption">
            {progress.phase} {progress.done} / {progress.total}
          </Typography>
          <LinearProgress variant="determinate"
            value={progress.total > 0 ? (progress.done / progress.total) * 100 : 0} />
          <Button size="small" sx={{ mt: 1 }} onClick={onCancel}>Cancel</Button>
        </Box>
      ) : (
        <Button variant="contained" size="small" disabled={frameCount < 2}
          onClick={() => onExport(format, fps, Math.min(gifWidth, frameWidth))}>
          Export {format.toUpperCase()}
        </Button>
      )}
    </Stack>
  )
}
