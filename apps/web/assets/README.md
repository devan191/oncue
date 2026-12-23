`backdrops` holds the originals of the built-in backgrounds. `node scripts/backdrops.mjs` makes the small AVIF files from
them that the app uses.

Two networks find the person in a camera picture, for backgrounds and blur. Both run in the browser.

`portrait.json` and `portrait.bin` are [MODNet](https://github.com/ZHKKKe/MODNet) by Zhanghan Ke et al. (Apache 2.0, see
`LICENSE-MODNet`), for computers with a graphics card that can keep up. The weights are unchanged, stored as 16-bit floats.
`tools/convert-portrait.py` made them from the published ONNX file.

`selfie_segmenter.tflite` finds the person in a camera picture, for background blur. It is
[MediaPipe Selfie Segmentation](https://www.npmjs.com/package/@mediapipe/selfie_segmentation) by Google (Apache 2.0).
The network is unchanged; only metadata describing its input range was added, which the current MediaPipe runtime needs.
