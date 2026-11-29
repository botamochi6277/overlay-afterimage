import { Box, Button, FormControlLabel, Slider, Switch, Typography } from '@mui/material'

interface Props {
  /** 表示中のフレーム番号（0 始まり）。 */
  frame: number
  /** 再生するフレーム数（every 適用後）。 */
  count: number
  fps: number
  playing: boolean
  loop: boolean
  disabled: boolean
  onTogglePlay: () => void
  onSeek: (frame: number) => void
  onToggleLoop: () => void
}

/** プレビューの下に置く、再生 / 一時停止ボタンとシークバー。 */
export function PlayerBar({
  frame, count, fps, playing, loop, disabled, onTogglePlay, onSeek, onToggleLoop,
}: Props) {
  const max = Math.max(0, count - 1)
  const shown = Math.min(frame, max)
  return (
    <Box
      sx={{
        display: 'flex', alignItems: 'center', gap: 2, px: 2, py: 1,
        borderTop: 1, borderColor: 'divider',
      }}
    >
      <Button size="small" variant="contained" disabled={disabled} onClick={onTogglePlay}
        sx={{ minWidth: 96 }}>
        {playing ? '⏸ Pause' : '▶ Play'}
      </Button>
      <Slider
        size="small"
        aria-label="Seek"
        value={shown}
        min={0}
        max={max}
        step={1}
        disabled={disabled || max === 0}
        onChange={(_, v) => onSeek(v as number)}
        // MUI は つまみ・トラックの移動に 0.15 秒のアニメーションを付ける。再生中は毎コマ更新されるので、
        // つまみが遅れて追いかけ、最後から先頭へ戻るときにバーを逆走して見える。アニメーションは切る。
        sx={{ flex: 1, '& .MuiSlider-thumb, & .MuiSlider-track': { transition: 'none' } }}
      />
      <Typography variant="body2" sx={{ minWidth: 150, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
        {shown + 1} / {count} · {(shown / fps).toFixed(2)} s
      </Typography>
      <FormControlLabel
        label="Loop"
        sx={{ m: 0, whiteSpace: 'nowrap' }}
        control={<Switch size="small" checked={loop} disabled={disabled} onChange={onToggleLoop} />}
      />
    </Box>
  )
}
