import { Button, Divider, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material'
import type { ReactNode } from 'react'
import { MAX_TRAIL } from '../gl/renderer'
import { PRESETS } from '../lib/params'
import type { Params } from '../lib/params'
import { ColorField } from './ColorField'
import { ParamSlider } from './ParamSlider'

interface Props {
  params: Params
  onChange: (patch: Partial<Params>) => void
  /** every 適用後の、使うフレーム数。0 ならまだ読み込んでいない。 */
  usedCount: number
  hasBackgroundImage: boolean
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stack spacing={1}>
      <Divider />
      <Typography variant="subtitle2" color="primary">{title}</Typography>
      {children}
    </Stack>
  )
}

export function Controls({ params, onChange, usedCount, hasBackgroundImage }: Props) {
  const num = (key: keyof Params) => (v: number) => onChange({ [key]: v } as Partial<Params>)
  const str = (key: keyof Params) => (v: string) => onChange({ [key]: v } as Partial<Params>)
  const maxFrame = Math.max(0, usedCount - 1)
  const frame = Math.min(params.frame, maxFrame)

  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        {PRESETS.map((p) => (
          <Button key={p.label} size="small" variant="outlined" onClick={() => onChange(p.values)}>
            {p.label}
          </Button>
        ))}
      </Stack>

      <Section title="Frames">
        <ParamSlider label="Preview frame" value={frame} min={0} max={maxFrame}
          disabled={usedCount === 0} onChange={num('frame')} />
        <ParamSlider label="Use every Nth frame" value={params.every} min={1} max={10}
          onChange={num('every')} />
        <ParamSlider label="Max width (px, processing resolution)" value={params.maxWidth}
          min={320} max={2688} step={32} onChange={num('maxWidth')} />
      </Section>

      <Section title="Background">
        <ToggleButtonGroup size="small" exclusive fullWidth value={params.bgMode}
          onChange={(_, v: Params['bgMode'] | null) => { if (v) onChange({ bgMode: v }) }}>
          <ToggleButton value="estimate">Estimate</ToggleButton>
          <ToggleButton value="image" disabled={!hasBackgroundImage}>Image</ToggleButton>
        </ToggleButtonGroup>
        <ParamSlider label="Percentile (estimate)" value={params.percentile} min={0} max={100}
          disabled={params.bgMode === 'image' && hasBackgroundImage} onChange={num('percentile')} />
        <ParamSlider label="Dim (brightness)" value={params.dim} min={0} max={1} step={0.01}
          onChange={num('dim')} />
        <ColorField label="Dim tint" value={params.dimTint} onChange={str('dimTint')} />
        <ParamSlider label="Vignette" value={params.vignette} min={0} max={1} step={0.01}
          onChange={num('vignette')} />
      </Section>

      <Section title="Subject mask">
        <ParamSlider label="Threshold" value={params.threshold} min={0} max={120}
          onChange={num('threshold')} />
        <ParamSlider label="Softness" value={params.softness} min={1} max={80}
          onChange={num('softness')} />
        <ParamSlider label="Mask blur (px)" value={params.maskBlur} min={0} max={8} step={0.5}
          onChange={num('maskBlur')} />
        <ParamSlider label="Limit to motion (px, 0 = off)" value={params.limitToMotion} min={0}
          max={60} onChange={num('limitToMotion')} />
      </Section>

      <Section title="Afterimage">
        <ParamSlider label="Trail (count)" value={params.trail} min={1} max={MAX_TRAIL}
          onChange={num('trail')} />
        <ParamSlider label="Trail step (frames)" value={params.trailStep} min={1} max={10}
          onChange={num('trailStep')} />
        <ColorField label="Color" value={params.color} onChange={str('color')} />
        <ParamSlider label="Tint" value={params.tint} min={0} max={1} step={0.01}
          onChange={num('tint')} />
        <ParamSlider label="Strength" value={params.strength} min={0} max={1} step={0.01}
          onChange={num('strength')} />
        <ParamSlider label="Fade" value={params.fade} min={0.2} max={4} step={0.1}
          onChange={num('fade')} />
      </Section>

      <Section title="Glow & aura">
        <ParamSlider label="Glow radius (px)" value={params.glow} min={0} max={60}
          onChange={num('glow')} />
        <ParamSlider label="Glow strength" value={params.glowStrength} min={0} max={4} step={0.1}
          onChange={num('glowStrength')} />
        <ParamSlider label="Aura strength" value={params.aura} min={0} max={2} step={0.05}
          onChange={num('aura')} />
        <ParamSlider label="Aura radius (px)" value={params.auraRadius} min={0} max={60}
          onChange={num('auraRadius')} />
      </Section>
    </Stack>
  )
}
