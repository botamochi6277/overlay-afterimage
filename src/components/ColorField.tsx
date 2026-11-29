import type { ChangeEvent } from 'react'
import { Box, Stack, Typography } from '@mui/material'

interface Props {
  label: string
  value: string
  onChange: (value: string) => void
}

export function ColorField({ label, value, onChange }: Props) {
  return (
    <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
      <Typography variant="body2">{label}</Typography>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Typography variant="body2" color="text.secondary">{value}</Typography>
        <Box
          component="input"
          type="color"
          value={value}
          onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
          sx={{ width: 40, height: 28, p: 0, border: 0, bgcolor: 'transparent', cursor: 'pointer' }}
        />
      </Stack>
    </Stack>
  )
}
