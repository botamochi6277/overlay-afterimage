/**
 * 残像エフェクトのパラメータ。Python 版 (afterimage.py) のオプションに対応する。
 * px 単位の値は「処理解像度（Max width で縮小した後の画像）」でのピクセル数。
 */
export interface Params {
  // --- frames ---
  /** 処理解像度の最大幅（px）。読み込み時に縮小する。 */
  maxWidth: number
  /** N フレームおきに使う。 */
  every: number
  /** プレビューするフレーム番号（使うフレームの中での 0 始まり）。大きい値は最後に丸められる。 */
  frame: number

  // --- background ---
  bgMode: 'estimate' | 'image'
  /** 背景推定で画素ごとに取る順位（%）。50 = 中央値。 */
  percentile: number
  /** 背景の明るさ倍率。1 = そのまま。 */
  dim: number
  dimTint: string
  vignette: number

  // --- subject ---
  threshold: number
  softness: number
  maskBlur: number
  limitToMotion: number

  // --- afterimage ---
  trail: number
  trailStep: number
  color: string
  tint: number
  strength: number
  fade: number

  // --- glow / aura ---
  glow: number
  glowStrength: number
  aura: number
  auraRadius: number
}

/** 「最後のフレーム」を表す十分大きい値。 */
export const LAST_FRAME = 1e9

/** Python 版の既定値（トランザム赤）。 */
export const DEFAULT_PARAMS: Params = {
  maxWidth: 1280,
  every: 1,
  frame: LAST_FRAME,

  bgMode: 'estimate',
  percentile: 50,
  dim: 1,
  dimTint: '#ffffff',
  vignette: 0,

  threshold: 30,
  softness: 20,
  maskBlur: 1.5,
  limitToMotion: 0,

  trail: 8,
  trailStep: 1,
  color: '#ff3c14',
  tint: 0.8,
  strength: 0.85,
  fade: 1.5,

  glow: 10,
  glowStrength: 2,
  aura: 0.8,
  auraRadius: 8,
}

export interface Preset {
  label: string
  values: Partial<Params>
}

export const PRESETS: Preset[] = [
  {
    label: 'Trans-AM red',
    values: {
      color: DEFAULT_PARAMS.color,
      tint: DEFAULT_PARAMS.tint,
      strength: DEFAULT_PARAMS.strength,
      fade: DEFAULT_PARAMS.fade,
      trail: DEFAULT_PARAMS.trail,
      trailStep: DEFAULT_PARAMS.trailStep,
      glow: DEFAULT_PARAMS.glow,
      glowStrength: DEFAULT_PARAMS.glowStrength,
      aura: DEFAULT_PARAMS.aura,
      auraRadius: DEFAULT_PARAMS.auraRadius,
      threshold: DEFAULT_PARAMS.threshold,
      softness: DEFAULT_PARAMS.softness,
      maskBlur: DEFAULT_PARAMS.maskBlur,
      limitToMotion: DEFAULT_PARAMS.limitToMotion,
      dim: DEFAULT_PARAMS.dim,
      dimTint: DEFAULT_PARAMS.dimTint,
      vignette: DEFAULT_PARAMS.vignette,
    },
  },
  {
    label: 'Blue, dark background',
    values: {
      color: '#3aa0ff',
      tint: 0.9,
      trail: 6,
      trailStep: 3,
      aura: 0.35,
      threshold: 45,
      glow: 10,
      auraRadius: 8,
      maskBlur: 1.5,
      limitToMotion: 30,
      dim: 0.2,
      dimTint: '#9fb8ff',
      vignette: 0.4,
    },
  },
]
