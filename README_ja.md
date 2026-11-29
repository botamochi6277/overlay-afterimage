# overlay-afterimage

[English](README.md) | 日本語

連番フレームに、ガンダム00のトランザム風の動きの残像を付けるブラウザアプリです。処理はすべて手元のブラウザの中で行うので、画像はアップロードされません。画像処理は WebGL2 のシェーダで GPU が行うため、スライダーを動かすとプレビューがその場で変わります。

`overlay_images` フォルダの Python スクリプト（`afterimage.py`、`make_background.py`）の Web 版です。処理の中身は同じで、古典的な画像処理だけを使います（機械学習モデルは使いません）。

## 機能（現在のマイルストーン: 静止画プレビュー）

- 連番フレームをドラッグ＆ドロップ（ファイルまたはフォルダごと）か、ボタンで読み込む。
- 背景をフレームから推定する（画素ごとの百分位）か、自分で用意した背景画像を使う。
- 背景との差分で動く被写体を抜き出す（なだらかなしきい値、3×3 メディアン、ぼかし）。
- 動きのあった範囲の内側だけを被写体にする（任意）。背景画像のずれによる誤検出を消せます。
- だんだん薄くなる色付きの残像、発光、現在の被写体の周りのオーラ、暗く・色味付き・周辺減光つきの背景を描く。
- プレビューの下の再生 / 一時停止ボタンとシークバー（ループの切り替えつき）、2 つのプリセット、プレビューの PNG 保存。
- アニメーション全体を MP4（H.264）または GIF で書き出す。

未実装（予定）: 動画ファイルの入力、透過（アルファ）フレームの入力。

## 使い方

Node.js 20.19 以降（または 22.12 以降）が必要です（Vite 8 の要件です）。

```sh
npm install
npm run dev
```

表示された URL（通常 http://localhost:5173/）を開きます。WebGL2 が使えるブラウザが必要で、Chrome か Edge をおすすめします。

1. フレームのフォルダをドロップします（または **Frames…** / **Folder…**）。2 枚以上、名前順（`img2` は `img10` より前）で並べます。
2. 必要なら **Background image…** で、被写体のいない場面の画像を読み込み、Background で **Image** を選びます。
3. プリセット **Blue, dark background** を押すと全体の効果が分かります。そこからスライダーで調整します。プレビューの下の再生ボタンとシークバーでフレームを動かせます。再生の速さは、書き出し欄の **Frame rate** です。
4. **Save PNG** で現在のプレビューを保存します。
5. **Export animation** で MP4 か GIF を選び、フレームレート（GIF は幅も）を決めて **Export** を押します。現在の設定で全フレームを描画し、終わるとファイルがダウンロードされます。途中でキャンセルもできます。

## パラメータ

ほとんどのパラメータは、`afterimage.py` のオプションにそのまま対応します。

| セクション | パラメータ | `afterimage.py` のオプション |
| --- | --- | --- |
| Frames | Use every Nth frame | `--every` |
| Frames | Max width | `--scale`（倍率の代わりに、目標の幅を指定します） |
| Background | Estimate / Image、Percentile | `--background-image`、`make_background.py --percentile` |
| Background | Dim、Dim tint、Vignette | `--dim`、`--dim-tint`、`--vignette` |
| Subject mask | Threshold、Softness、Mask blur | `--threshold`、`--softness`、`--mask-blur` |
| Subject mask | Limit to motion | `--limit-to-motion` |
| Afterimage | Trail、Trail step、Color、Tint、Strength、Fade | `--trail`、`--trail-step`、`--color`、`--tint`、`--strength`、`--fade` |
| Glow & aura | Glow radius / strength、Aura strength / radius | `--glow`、`--glow-strength`、`--aura`、`--aura-radius` |

px 単位の値（ぼかし半径、**Limit to motion**）は、**Max width** で決まる処理解像度（既定 1280）の画素数です。Python 版は元の大きさの画素数で数えるので、アプリで幅 1280 で決めた値は、幅 2688 では約 2 倍の値に当たります。

## 処理の流れ

フレームは 1 つの 2D 配列テクスチャに載せます。更新のたびに、変わった段階（背景 → マスク → 合成）だけを GPU で再計算します。

1. **背景**: フラグメントシェーダが、等間隔に選んだ最大 32 フレームを画素ごとに並べ替え、指定した百分位の値を取ります（背景画像を読み込んだ場合はそれを使います）。
2. **被写体マスク**: 背景との差分 → なだらかなしきい値 → 3×3 メディアン → ガウスぼかし。結果はマスク配列テクスチャに、フレームごとに 1 層ずつ書きます。
3. **動きのあった範囲**（任意）: フレーム自身の中央値との 2 値差分をフレームごとに作り、9×9 の多数決（箱型平均が 0.5 超）で掃除し、最大値ブレンドで全フレーム分を和集合にして、ぼかして増幅します。すべてのマスクにこれを掛けます。
4. **合成**: 1 つのシェーダで、暗くした背景と、残像を古い順に描きます（不透明度は `mask × strength × (1 − (age−1)/trail)^fade`、色付き）。発光の元は 2 つ目の出力に足し込みます。
5. **最終パス**: ぼかした発光と、現在フレームのマスクをぼかしたもの（オーラ）を加算し、現在の被写体を元の色で最前面に重ねます。

**書き出し**は、同じ canvas に 1 フレームずつ順に描いて取り込みます。

- **MP4**: 描いたフレームを、[mediabunny](https://mediabunny.dev/) 経由でブラウザの WebCodecs エンコーダ（H.264）に渡し、MP4 にまとめます。H.264 は幅・高さが偶数でないと符号化できないので、処理解像度は偶数に丸めます。
- **GIF**: [gifenc](https://github.com/mattdesl/gifenc) でエンコードします。等間隔に選んだ最大 8 フレームから 256 色のパレットを 1 つ作り、アニメーション全体で使います。フレームごとにパレットを作ると起きる色のちらつきを避けるためです。GIF の遅延は 10 ms 単位なので、フレームレートはそれに丸められます。

どちらのエンコーダも書き出すときに初めて読み込むので、最初のページの読み込みは軽いままです。

ある 1 台の環境で、1280×724、47 フレームのとき、プレビューのフレーム移動や、色・発光・オーラの変更は約 25 ms でした。マスクの再計算が入る変更（しきい値、背景、Limit to motion）は約 0.6 秒です。全 47 フレームの書き出しは、MP4（1280×724）で約 3 秒、幅 480 px の GIF で約 3 秒でした。

## 注意と制限

- 読み込むのは最大 120 フレームで、それを超えると等間隔に間引きます。フレームは GPU メモリに載せます（1280×720 × 4 バイト ≈ 3.7 MB / 枚）。**Max width** を上げるときは注意してください。
- すべてのフレームは、最初のフレームの大きさに揃えます。
- 背景を自動推定すると、ほぼ同じ位置に居続ける被写体は背景に混ざります（Python 版と同じです）。`make_background.py`（`--percentile 92〜96`）で人物のいない背景画像を作って読み込んでください。
- MP4 の書き出しには WebCodecs が使えるブラウザ（最近の Chrome / Edge。Safari と Firefox は対応が揃っていません）が必要です。使えない場合は GIF を使ってください。
- GIF は 256 色でディザなしなので、暗いなめらかなグラデーションで縞が出ることがあり、ファイルもすぐ大きくなります。小さくするには GIF の幅を下げてください。
- 書き出しの依存ライブラリ: mediabunny（MPL-2.0）と gifenc（MIT）。

## 開発

```sh
npm run dev      # 開発サーバー
npm run build    # 型チェックして dist/ にビルド
npm run lint     # oxlint
npm run preview  # dist/ を配信
```

- ソース構成: `src/gl/`（シェーダと WebGL2 レンダラ）、`src/lib/`（パラメータ、フレームの読み込み）、`src/components/`（MUI の操作部品）、`src/App.tsx`。
- 開発モードのときだけ、`window.__oa` が `load(files)`、`setParams(patch)`、`setBackground(file)`、`bench(patch)`、`exportTest(format, fps, gifWidth)`（ダウンロードせずに書き出した Blob を返す）を公開します。ブラウザのコンソールから手動で試すためのものです。
- 手元のテスト用フレームは `public/samples/` に置いてください（git の管理対象外です）。

## GitHub Pages への公開

`vite.config.ts` は `base: './'` なので、`https://<ユーザー名>.github.io/<リポジトリ名>/` のようなサブパスでも動きます。`.github/workflows/pages.yml` のワークフローが、`main` への push のたびに `dist/` をビルドして公開します。最初に一度、**Settings → Pages → Source: GitHub Actions** を有効にしてください。
