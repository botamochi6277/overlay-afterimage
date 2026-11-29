export type Detection = 'difference' | 'person' | 'hybrid'
export type PersonModel = 'selfie' | 'multiclass'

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
  /** 被写体の見つけ方。difference = 背景との差分 / person = MediaPipe の人物切り抜き / hybrid = 両方。 */
  detection: Detection
  /** 人物切り抜きに使う MediaPipe のモデル。 */
  personModel: PersonModel
  /** 人物の信頼度がこの値を超えたら被写体とみなす（0〜1）。 */
  personThreshold: number
  /** 見つけた人物の周りを正方形に切り出して、検出し直す（縁が細かくなり、誤検出が減る。時間は約 1.5 倍）。 */
  personRefine: boolean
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
  /** 現在の被写体自身を「Color」に染める度合い（0 = 元の色）。輝度は残す。 */
  subjectTint: number
  /** 現在の被写体を「Color」で発光させる量。 */
  subjectGlow: number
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

  detection: 'difference',
  personModel: 'selfie',
  personThreshold: 0.5,
  personRefine: true,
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
  subjectTint: 0,
  subjectGlow: 0,
}

// ---------------------------------------------------------------- プリセット ---
//
// プリセットは「推奨設定」で、目的ごとのグループに分ける。1 つのグループは、その目的に
// 関わるパラメータだけを書き換える（残像の見た目を選んでも、背景の暗さは変わらない）。
// プリセットは「押すと値をまとめて適用する」だけの操作で、選択状態は持たない。

export interface Preset {
  id: string
  label: string
  /** 押したときに書き換える値。 */
  values: Partial<Params>
}

export interface PresetGroup {
  id: string
  title: string
  /** グループの説明（何が変わるか）。 */
  hint: string
  presets: Preset[]
}

export const PRESET_GROUPS: PresetGroup[] = [
  {
    id: 'afterimage',
    title: 'Afterimage & aura',
    hint: 'Color, trail length, glow and aura of the afterimage.',
    presets: [
      {
        id: 'trans-am-red',
        label: 'Trans-AM red',
        values: {
          color: '#ff3c14', tint: 0.8, strength: 0.85, fade: 1.5,
          trail: 8, trailStep: 1,
          glow: 10, glowStrength: 2, aura: 0.8, auraRadius: 8,
          subjectTint: 0.7, subjectGlow: 0.15,
        },
      },
      {
        id: 'blue',
        label: 'Blue',
        values: {
          color: '#3aa0ff', tint: 0.9, strength: 0.85, fade: 1.5,
          trail: 6, trailStep: 3,
          glow: 10, glowStrength: 2, aura: 0.35, auraRadius: 8,
          subjectTint: 0, subjectGlow: 0,
        },
      },
    ],
  },
  {
    id: 'background',
    title: 'Background',
    hint: 'Dark dims everything except the subject, and also sets the mask threshold and Limit to motion. It looks cleanest with a background image loaded.',
    presets: [
      {
        id: 'original',
        label: 'Original',
        values: {
          dim: 1, dimTint: '#ffffff', vignette: 0,
          threshold: 30, softness: 20, maskBlur: 1.5, limitToMotion: 0,
        },
      },
      {
        id: 'dark',
        label: 'Dark',
        values: {
          dim: 0.2, dimTint: '#9fb8ff', vignette: 0.4,
          threshold: 45, softness: 20, maskBlur: 1.5, limitToMotion: 30,
        },
      },
    ],
  },
]
