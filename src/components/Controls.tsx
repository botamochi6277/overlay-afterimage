import {
  Button, Divider, FormControlLabel, Stack, Switch, ToggleButton, ToggleButtonGroup, Typography,
} from '@mui/material'
import type { ReactNode } from 'react'
import { MAX_TRAIL } from '../gl/renderer'
import { PRESET_GROUPS } from '../lib/params'
import type { Params } from '../lib/params'
import { ColorField } from './ColorField'
import { ParamSlider } from './ParamSlider'

interface Props {
  params: Params
  onChange: (patch: Partial<Params>) => void
  hasBackgroundImage: boolean
}

const DETECTION_HINT: Record<Params['detection'], string> = {
  difference: 'The subject is whatever differs from the background. A subject that stands still needs a background image.',
  person:
    'The subject is the person found by MediaPipe: no background needed, but a held object such as a sword is not included. The model is downloaded from Google the first time.',
  hybrid:
    'Person plus difference: the body comes from MediaPipe, a sword and the edges from the difference. The model is downloaded from Google the first time.',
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

export function Controls({ params, onChange, hasBackgroundImage }: Props) {
  const num = (key: keyof Params) => (v: number) => onChange({ [key]: v } as Partial<Params>)
  const str = (key: keyof Params) => (v: string) => onChange({ [key]: v } as Partial<Params>)

  return (
    <Stack spacing={2}>
      <Stack spacing={1.5}>
        <Typography variant="subtitle2" color="primary">Presets (apply recommended settings)</Typography>
        {PRESET_GROUPS.map((group) => (
          <Stack key={group.id} spacing={0.5}>
            <Typography variant="body2">{group.title}</Typography>
            {/* プリセットは値をまとめて適用する操作なので、選択状態を持たない普通のボタンにする */}
            <Stack direction="row" spacing={1}>
              {group.presets.map((p) => (
                <Button key={p.id} size="small" variant="outlined" sx={{ flex: 1 }}
                  onClick={() => onChange(p.values)}>
                  {p.label}
                </Button>
              ))}
            </Stack>
            <Typography variant="caption" color="text.secondary">{group.hint}</Typography>
          </Stack>
        ))}
      </Stack>

      <Section title="Frames">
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
        <ToggleButtonGroup size="small" exclusive fullWidth value={params.detection}
          onChange={(_, v: Params['detection'] | null) => { if (v) onChange({ detection: v }) }}>
          <ToggleButton value="difference">Difference</ToggleButton>
          <ToggleButton value="person">Person</ToggleButton>
          <ToggleButton value="hybrid">Hybrid</ToggleButton>
        </ToggleButtonGroup>
        <Typography variant="caption" color="text.secondary">{DETECTION_HINT[params.detection]}</Typography>
        {params.detection !== 'difference' && (
          <>
            <ToggleButtonGroup size="small" exclusive fullWidth value={params.personModel}
              onChange={(_, v: Params['personModel'] | null) => { if (v) onChange({ personModel: v }) }}>
              <ToggleButton value="selfie">Selfie model</ToggleButton>
              <ToggleButton value="multiclass">Multiclass model</ToggleButton>
            </ToggleButtonGroup>
            <FormControlLabel
              label="Refine edges (detect again on a crop around the person)"
              sx={{ m: 0 }}
              control={<Switch size="small" checked={params.personRefine}
                onChange={(_, v) => onChange({ personRefine: v })} />}
            />
            <ParamSlider label="Person threshold" value={params.personThreshold} min={0.05} max={0.95}
              step={0.05} onChange={num('personThreshold')} />
          </>
        )}
        <ParamSlider label="Threshold" value={params.threshold} min={0} max={120}
          disabled={params.detection === 'person'} onChange={num('threshold')} />
        <ParamSlider label="Softness" value={params.softness} min={1} max={80}
          disabled={params.detection === 'person'} onChange={num('softness')} />
        <ParamSlider label="Mask blur (px)" value={params.maskBlur} min={0} max={8} step={0.5}
          onChange={num('maskBlur')} />
        <ParamSlider label="Limit to motion (px, 0 = off)" value={params.limitToMotion} min={0}
          max={60} disabled={params.detection === 'person'} onChange={num('limitToMotion')} />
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
        <ParamSlider label="Subject tint (body color → Color)" value={params.subjectTint} min={0} max={1}
          step={0.01} onChange={num('subjectTint')} />
        <ParamSlider label="Subject glow" value={params.subjectGlow} min={0} max={0.6} step={0.01}
          onChange={num('subjectGlow')} />
      </Section>
    </Stack>
  )
}
