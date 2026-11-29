/**
 * GLSL ES 3.00 シェーダ。Python 版 (afterimage.py) の処理に対応する。
 *
 * 規約: すべての中間テクスチャは「0 行目 = 画像の上端」で持つ。
 * 画面に出す最後のパスだけ y を反転する（uFlip）。
 * 同サイズのパスでは texelFetch(gl_FragCoord) で画素をそのまま読む。
 */

export const VERT = `#version 300 es
layout(location = 0) in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
`

/** 背景推定: 選んだフレームの画素ごとの百分位（50% = 中央値）。 */
export const FRAG_BG = HEAD + `
uniform sampler2DArray uFrames;
uniform int uCount;
uniform int uIdx[32];
uniform float uPct;
out vec4 o;

void sortArr(inout float a[32], int n) {
  for (int i = 1; i < 32; i++) {
    if (i >= n) break;
    float v = a[i];
    int j = i - 1;
    while (j >= 0) {
      if (a[j] <= v) break;
      a[j + 1] = a[j];
      j--;
    }
    a[j + 1] = v;
  }
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float r[32]; float g[32]; float b[32];
  for (int i = 0; i < 32; i++) {
    if (i >= uCount) break;
    vec3 c = texelFetch(uFrames, ivec3(p, uIdx[i]), 0).rgb;
    r[i] = c.r; g[i] = c.g; b[i] = c.b;
  }
  sortArr(r, uCount); sortArr(g, uCount); sortArr(b, uCount);
  int k = int(floor(uPct * float(uCount - 1) + 0.5));
  o = vec4(r[k], g[k], b[k], 1.0);
}
`

/** 被写体マスク（生）: 背景との差の最大チャンネルを、しきい値でなだらかに 0..1 にする。 */
export const FRAG_MASK_RAW = HEAD + `
uniform sampler2DArray uFrames;
uniform sampler2D uBg;
uniform int uLayer;
uniform float uThr;   // 0..1 に正規化したしきい値
uniform float uSoft;  // 同 なだらかさ
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 f = texelFetch(uFrames, ivec3(p, uLayer), 0).rgb;
  vec3 b = texelFetch(uBg, p, 0).rgb;
  vec3 d = abs(f - b);
  float diff = max(d.r, max(d.g, d.b));
  float m = clamp((diff - uThr) / max(uSoft, 1e-3), 0.0, 1.0);
  o = vec4(m, 0.0, 0.0, 1.0);
}
`

/** 3x3 メディアンフィルタ（点ノイズ除去）。R チャンネルのみ。 */
export const FRAG_MEDIAN3 = HEAD + `
uniform sampler2D uTex;
uniform ivec2 uSize;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float v[9];
  int c = 0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      v[c] = texelFetch(uTex, clamp(p + ivec2(dx, dy), ivec2(0), uSize - 1), 0).r;
      c++;
    }
  }
  for (int i = 1; i < 9; i++) {
    float x = v[i];
    int j = i - 1;
    while (j >= 0) {
      if (v[j] <= x) break;
      v[j + 1] = v[j];
      j--;
    }
    v[j + 1] = x;
  }
  o = vec4(v[4], 0.0, 0.0, 1.0);
}
`

/** 分離型ガウスぼかし（端は延長）。RGBA / R どちらにも使う。 */
export const FRAG_BLUR = HEAD + `
uniform sampler2D uTex;
uniform ivec2 uSize;
uniform ivec2 uDir;
uniform float uSigma;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int R = min(int(ceil(uSigma * 3.0)), 200);
  float inv = 1.0 / (2.0 * uSigma * uSigma);
  vec4 acc = vec4(0.0);
  float ws = 0.0;
  for (int i = -200; i <= 200; i++) {
    if (abs(i) > R) continue;
    float w = exp(-float(i * i) * inv);
    acc += w * texelFetch(uTex, clamp(p + uDir * i, ivec2(0), uSize - 1), 0);
    ws += w;
  }
  o = acc / ws;
}
`

/** 動いた範囲（1/3）: 中央値背景との差が threshold を超えたら 1。 */
export const FRAG_ENV_BIN = HEAD + `
uniform sampler2DArray uFrames;
uniform sampler2D uMed;
uniform int uLayer;
uniform float uThr;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 f = texelFetch(uFrames, ivec3(p, uLayer), 0).rgb;
  vec3 m = texelFetch(uMed, p, 0).rgb;
  vec3 d = abs(f - m);
  float diff = max(d.r, max(d.g, d.b));
  o = vec4(diff > uThr ? 1.0 : 0.0, 0.0, 0.0, 1.0);
}
`

/**
 * 動いた範囲（2/3）: 箱型平均（半径 4 = 9 画素幅）。uCut > 0 なら平均が uCut を超えたら 1。
 * 2 値画像の 9x9 メディアンは「9x9 の平均が 0.5 を超えるか」と等しい。
 */
export const FRAG_BOX = HEAD + `
uniform sampler2D uTex;
uniform ivec2 uSize;
uniform ivec2 uDir;
uniform float uCut;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float s = 0.0;
  for (int i = -4; i <= 4; i++) {
    s += texelFetch(uTex, clamp(p + uDir * i, ivec2(0), uSize - 1), 0).r;
  }
  s /= 9.0;
  if (uCut > 0.0) s = s > uCut ? 1.0 : 0.0;
  o = vec4(s, 0.0, 0.0, 1.0);
}
`

/** マスクの仕上げ: 動いた範囲 (roi) を掛けて、マスク配列の 1 層に書く。 */
export const FRAG_MASK_FINAL = HEAD + `
uniform sampler2D uTex;      // 差分マスク（ぼかし済み）
uniform sampler2D uRoi;
uniform sampler2D uPerson;   // 人物マスク = MediaPipe の信頼度（ぼかし済み）
uniform int uUseRoi;
uniform int uMode;           // 0: 差分のみ / 1: 人物のみ / 2: 両方（大きいほう）
uniform float uPThr;         // 人物の信頼度のしきい値
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float d = 0.0;
  if (uMode != 1) {
    d = texelFetch(uTex, p, 0).r;
    if (uUseRoi == 1) d *= clamp(texelFetch(uRoi, p, 0).r * 6.0, 0.0, 1.0);
  }
  float pm = 0.0;
  if (uMode != 0) pm = smoothstep(uPThr - 0.15, uPThr + 0.15, texelFetch(uPerson, p, 0).r);
  float m = uMode == 0 ? d : (uMode == 1 ? pm : max(d, pm));
  o = vec4(m, 0.0, 0.0, 1.0);
}
`

/** マスク配列の 1 層を 2D テクスチャへ写す（オーラ用）。 */
export const FRAG_COPY_LAYER = HEAD + `
uniform sampler2DArray uArr;
uniform int uLayer;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  o = vec4(texelFetch(uArr, ivec3(p, uLayer), 0).r, 0.0, 0.0, 1.0);
}
`

/**
 * 合成パス（2 出力）:
 *   0: 暗くした背景 + 残像（古い順にアルファ合成）
 *   1: 発光の元（色 × 不透明度 の合計）
 */
export const FRAG_COMPOSITE = HEAD + `
uniform sampler2DArray uFrames;
uniform sampler2DArray uMasks;
uniform sampler2D uBg;
uniform ivec2 uSize;
uniform int uT;        // 現在フレーム（使うフレームの中での番号）
uniform int uEvery;    // 使うフレームの番号 → 読み込んだフレームの層 = 番号 * uEvery
uniform int uTrail;
uniform int uStep;
uniform float uFade;
uniform float uStrength;
uniform float uTint;
uniform vec3 uColor;
uniform float uDim;
uniform vec3 uDimTint;
uniform float uVignette;
layout(location = 0) out vec4 oCanvas;
layout(location = 1) out vec4 oGlow;

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 canvas = texelFetch(uBg, p, 0).rgb * uDim * uDimTint;

  // 周辺減光（中央 1.0、四隅 1 - uVignette）
  vec2 half_ = vec2(uSize) * 0.5;
  vec2 q = (vec2(p) - half_) / half_;
  canvas *= 1.0 - uVignette * clamp(dot(q, q) * 0.5, 0.0, 1.0);

  vec3 glow = vec3(0.0);
  for (int age = 32; age >= 1; age--) {
    if (age > uTrail) continue;
    int j = uT - age * uStep;
    if (j < 0) continue;
    int layer = j * uEvery;
    float m = texelFetch(uMasks, ivec3(p, layer), 0).r;
    vec3 src = texelFetch(uFrames, ivec3(p, layer), 0).rgb;
    float fade = pow(1.0 - float(age - 1) / float(uTrail), uFade);
    float lum = (src.r + src.g + src.b) / 3.0;
    vec3 tinted = mix(src, clamp(uColor * (0.5 + lum), 0.0, 1.0), uTint);
    float a = m * fade * uStrength;
    canvas = canvas * (1.0 - a) + tinted * a;
    glow += uColor * a;
  }
  oCanvas = vec4(canvas, 1.0);
  oGlow = vec4(clamp(glow, 0.0, 1.0), 1.0);
}
`

/** 最終合成: 発光とオーラを加算し、現在の被写体を元の色で最前面に重ねる。画面へ出す。 */
export const FRAG_FINAL = HEAD + `
uniform sampler2D uCanvas;
uniform sampler2D uGlow;
uniform sampler2D uAura;
uniform sampler2DArray uFrames;
uniform sampler2DArray uMasks;
uniform ivec2 uSize;
uniform int uLayer;
uniform int uFlip;
uniform float uGlowStrength;
uniform float uAuraStrength;
uniform vec3 uColor;
uniform float uSubjectTint;
uniform float uSubjectGlow;
out vec4 o;
void main() {
  int y = int(gl_FragCoord.y);
  if (uFlip == 1) y = uSize.y - 1 - y;
  ivec2 p = ivec2(int(gl_FragCoord.x), y);

  vec3 c = texelFetch(uCanvas, p, 0).rgb;
  c += texelFetch(uGlow, p, 0).rgb * uGlowStrength;
  c += texelFetch(uAura, p, 0).r * uAuraStrength * uColor;

  float m = texelFetch(uMasks, ivec3(p, uLayer), 0).r;
  vec3 f = texelFetch(uFrames, ivec3(p, uLayer), 0).rgb;
  // 被写体自身の色: 明るさ（輝度）を残したまま uColor に寄せ、さらに発光分を足す
  float l = dot(f, vec3(0.299, 0.587, 0.114));
  vec3 tinted = uColor * (0.25 + 1.5 * l);
  f = mix(f, tinted, uSubjectTint) + uColor * uSubjectGlow * (0.4 + l);
  c = c * (1.0 - m) + f * m;
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`
