# overlay-afterimage

English | [日本語](README_ja.md)

A browser app that adds a Trans-AM style (Gundam 00) motion afterimage to a sequence of frames. Everything runs on your machine in the browser — your images are never uploaded — and all image processing is done on the GPU with WebGL2 shaders, so the sliders update the preview interactively.

This is the web port of the Python scripts in `overlay_images` (`afterimage.py`, `make_background.py`). The processing is the same, using classical image processing only (no machine-learning models).

## Features

- Load consecutive frames by drag & drop (files or a whole folder) or with the buttons.
- Load a video file directly (MP4, MOV, WebM, MKV): a dialog shows the first and last frame of the range you pick, and the frames are extracted in the browser at the frame rate you choose.
- Estimate the background from the frames (per-pixel percentile), or use your own background image.
- Extract the moving subject by differencing against the background (soft threshold, 3×3 median, blur).
- Optionally limit the subject to where motion happened, which removes false detections caused by a misaligned background image.
- **Experimental:** detect the person with [MediaPipe](https://ai.google.dev/edge/mediapipe/solutions/vision/image_segmenter) instead of (**Person**) or together with (**Hybrid**) the background difference. A person who stands still is found without a person-free background image.
- Draw fading, tinted afterimages with glow, an aura around the current subject, and a dimmed / tinted / vignetted background.
- Play the preview with a play / pause button and a seek bar under it (with an optional loop), pick recommended settings (presets) for the afterimage and for the background, and save the preview as a PNG.
- Export the whole animation as an MP4 (H.264) or a GIF.

Not yet implemented (planned): transparent (alpha) frame input.

## Quick start

Requires Node.js 20.19 or newer (or 22.12 or newer), as required by Vite 8.

```sh
npm install
npm run dev
```

Open the printed URL (usually http://localhost:5173/). A browser with WebGL2 is required; Chrome or Edge is recommended.

1. Drop a folder of frames (or use **Frames…** / **Folder…**). At least 2 frames, sorted by name (`img2` comes before `img10`). Or drop a video file (or use **Video…**): in the dialog, choose the range (the first and last frame are previewed) and the frames per second to extract, then press **Import**. Up to 120 frames can be loaded.
2. Optionally load a **Background image…** (a shot of the scene without the subject) and pick **Image** under Background.
3. Under **Presets**, press **Blue** in *Afterimage & aura* and **Dark** in *Background* to see the full effect (Dark looks cleanest with a background image), then adjust the sliders. A preset is just a button that applies a set of recommended values once; each group only changes its own settings. Use the play button and the seek bar under the preview to move through the frames; the playback speed is the **Frame rate** from the export section.
4. **Save PNG** writes the current preview.
5. Under **Export animation**, choose MP4 or GIF, set the frame rate (and the width for GIF) and press **Export**. Every frame is rendered with the current settings and the file is downloaded when it is done. You can cancel while it runs.

## Parameters

Most parameters map directly to the options of `afterimage.py`:

| Section | Parameter | `afterimage.py` option |
| --- | --- | --- |
| Frames | Use every Nth frame | `--every` |
| Frames | Max width | `--scale` (here you set the target width instead of a factor) |
| Background | Estimate / Image, Percentile | `--background-image`, `make_background.py --percentile` |
| Background | Dim, Dim tint, Vignette | `--dim`, `--dim-tint`, `--vignette` |
| Subject mask | Difference / Person / Hybrid, model, Person threshold | (web app only: MediaPipe person detection) |
| Subject mask | Threshold, Softness, Mask blur | `--threshold`, `--softness`, `--mask-blur` |
| Subject mask | Limit to motion | `--limit-to-motion` |
| Afterimage | Trail, Trail step, Color, Tint, Strength, Fade | `--trail`, `--trail-step`, `--color`, `--tint`, `--strength`, `--fade` |
| Glow & aura | Glow radius / strength, Aura strength / radius | `--glow`, `--glow-strength`, `--aura`, `--aura-radius` |
| Glow & aura | Subject tint / glow | (web app only: turns the subject itself the Color and makes it glow, as the body does in Trans-AM; on in the Trans-AM red preset, 0 in Blue) |

Pixel values (blur radii, **Limit to motion**) are in pixels of the processing resolution set by **Max width**, which is 1280 by default. The Python scripts count pixels of the full-size image, so a value tuned in the app at 1280 px wide corresponds to about double that value at 2688 px wide.

## How it works

Frames are uploaded to one 2D array texture. Each update only recomputes the stages that changed (background → masks → composite), all on the GPU:

1. **Background**: a fragment shader sorts up to 32 evenly spaced frames per pixel and takes the chosen percentile. (Or the uploaded background image is used.)
2. **Subject masks**: difference from the background → soft threshold → 3×3 median → Gaussian blur, written into a mask array texture, one layer per frame.
3. **Motion area** (optional): per-frame binary differences against the frames' own median, cleaned with a 9×9 majority filter (box mean > 0.5), united over all frames with max-blending, blurred and amplified. Every mask is multiplied by it.
4. **Composite**: one shader draws the dimmed background and the afterimages oldest-first (opacity `mask × strength × (1 − (age−1)/trail)^fade`, tinted), and accumulates a glow source in a second render target.
5. **Final pass**: the blurred glow and the blurred mask of the current frame (aura) are added, then the current subject is composited on top. Its color is blended toward **Color** while keeping its brightness (`color × (0.25 + 1.5 × luma)`, mixed by **Subject tint**) and **Subject glow** adds emission, so the body itself turns red like the machine in Trans-AM; with both at 0 it keeps its original colors.

**Person detection (experimental)** runs MediaPipe's Image Segmenter on every frame in the browser (GPU delegate, with a CPU fallback). The frames are read back from the GPU one by one, the model returns a person confidence mask, and the masks are uploaded into a second array texture. In the mask pass the confidence is blurred like the difference mask and passed through a soft threshold (`smoothstep(t - 0.15, t + 0.15, confidence)`), then the mask is chosen by the mode: *Difference* (only the difference mask), *Person* (only the person mask) or *Hybrid* (the larger of the two per pixel). Until the person masks are ready, the preview keeps using the difference mask. The masks are computed once per loaded frame set and model; changing the mode or the threshold afterwards is instant. Two models are offered: **Selfie** (person / background) and **Multiclass** (hair, skin, clothes, ...; the person is everything that is not background).

The models work on a 256×256 input, so a whole 16:9 frame is squashed into a square and the mask is coarse: on the test frame (1280×724) the edge goes from 10% to 90% over about 8 px (median), in visible 4–5 px steps, thin parts such as fingers are lost, and the bright sword made the model mark a large patch of wall as person. **Refine edges** (on by default) fixes much of this: after the first detection it takes the bounding box of the person, crops a square around it with a margin, detects again, and repeats this once more on the new box. The crop keeps the aspect ratio and gives the person more of the model's input. On the test frame this removed the false patch and brought the median edge width to about 5 px, for about 1.6× the processing time. It assumes one person (or a group close together): everything outside the last crop is set to zero. A third pass did not help.

**Video input** decodes the video with WebCodecs through mediabunny (the same library as the MP4 export). The timestamps `start + i / fps` are decoded in order, each frame is scaled to the processing resolution while decoding, and the rotation stored in the file (for example from a phone held upright) is applied. Unlike seeking a `<video>` element, the frames are exact and it also works when the tab is in the background. The extraction frame rate is also used as the playback and export frame rate. Changing **Max width** later re-extracts the frames from the same video.

**Export** renders each frame in turn on the same canvas:

- **MP4**: each rendered frame is passed to the browser's WebCodecs encoder (through [mediabunny](https://mediabunny.dev/)) as H.264 and muxed into an MP4. The frame size must be even, so the processing resolution is rounded to even numbers.
- **GIF**: [gifenc](https://github.com/mattdesl/gifenc) encodes the frames. One 256-color palette is built from up to 8 evenly spaced frames and used for the whole animation, which avoids the color flicker you get when every frame gets its own palette. GIF delays are in units of 10 ms, so the frame rate is rounded to that.

Both encoders are loaded only when you export, so the first page load stays small.

Measured on one machine with 47 frames at 1280×724: moving the preview frame, or changing color, glow or aura, takes about 25 ms. Changes that recompute the masks (threshold, background, Limit to motion) take about 0.6 s. Exporting all 47 frames took about 3 s for the MP4 (1280×724) and about 3 s for a 480 px wide GIF.

## Notes and limits

- At most 120 frames are loaded; if there are more, they are thinned out evenly. Frames are kept in GPU memory (1280×720 × 4 bytes ≈ 3.7 MB each), so raise **Max width** with care.
- All frames are resized to the size of the first frame.
- With automatic background estimation, a subject that stays in roughly the same place blends into the background (same as the Python version). Build a person-free background image with `make_background.py` (`--percentile 92–96`) and load it.
- Person detection (experimental) needs a network connection the first time: the model file (`.tflite`) is fetched from Google's MediaPipe storage (`storage.googleapis.com`). Your images are not uploaded; only the model is downloaded. The MediaPipe runtime (a 14.7 MB WebAssembly file) is part of this site's own build and is loaded only when you first choose Person or Hybrid. To avoid the Google download, put the model files in `public/` and change `MODEL_URLS` in `src/lib/segmenter.ts`.
- What to expect from person detection, from a test on a cosplay clip (helmet, black hakama, a glowing sword): the **Selfie** model finds the body including the helmet, but it misses the scabbard, and without **Refine edges** it marks a patch of wall around the bright sword as person (that patch then shows up in the afterimages); **Hybrid** adds the scabbard and the sword from the difference mask. The **Multiclass** model missed the helmet. Results depend heavily on the footage, so compare the three modes on your own frames. Roughly 3–5 s for 47 frames at 1280×724 once the model is cached, and about 1.6× that with **Refine edges**.
- Video input also needs WebCodecs, and the video's codec must be decodable by your browser. H.264 (AVC) works almost everywhere; H.265 (HEVC, the default of many phones) depends on the browser and the hardware. If it is not supported you get an error in the dialog: convert the video to H.264 first (for example `ffmpeg -i in.mov -c:v libx264 -pix_fmt yuv420p out.mp4`).
- MP4 export needs a browser with WebCodecs (recent Chrome or Edge; Safari and Firefox support varies). If it is not available, use GIF.
- GIFs have only 256 colors and no dithering, so smooth dark gradients can show banding, and the files get large quickly. Lower the GIF width to shrink them.
- Export dependencies: mediabunny (MPL-2.0) and gifenc (MIT).

## Development

```sh
npm run dev      # dev server
npm run build    # type-check and build to dist/
npm run lint     # oxlint
npm run preview  # serve dist/
```

- Source layout: `src/gl/` (shaders and the WebGL2 renderer), `src/lib/` (parameters, frame loading), `src/components/` (MUI controls), `src/App.tsx`.
- In dev mode only, `window.__oa` exposes `load(files)`, `loadVideo(file, start, end, fps)`, `setParams(patch)`, `setBackground(file)`, `bench(patch)` and `exportTest(format, fps, gifWidth)` (returns the exported Blob without downloading it) for manual testing from the browser console.
- Put local test frames and videos in `public/samples/` (git-ignored). Vite copies everything in `public/` into `dist/`, so a build on your own machine will contain them: never upload a local `dist/` by hand. The GitHub Actions workflow builds from a clean checkout, so it is not affected.

## Deploy to GitHub Pages

`vite.config.ts` uses `base: './'`, so the build works under a sub-path such as `https://<user>.github.io/<repo>/`. The workflow in `.github/workflows/pages.yml` builds and deploys `dist/` on every push to `main`. Enable it once under **Settings → Pages → Source: GitHub Actions**.

## License

Copyright 2026 botamochi6277. Licensed under the [Apache License, Version 2.0](LICENSE).

Third-party software that is bundled into the build:

| Package | License |
| --- | --- |
| React, MUI (Material UI), Emotion | MIT |
| [gifenc](https://github.com/mattdesl/gifenc) | MIT |
| [MediaPipe Tasks Vision](https://mediapipe.dev) (JavaScript and WebAssembly runtime) | Apache-2.0 |
| [mediabunny](https://github.com/Vanilagy/mediabunny) (unmodified; its source is available at that link) | MPL-2.0 |

The MediaPipe model files (`.tflite`) are not part of this repository. They are downloaded from Google's storage the first time you use person detection, under the terms given with the models.
