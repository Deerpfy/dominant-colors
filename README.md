# Dominant Color Extractor

Load a local image and the tool extracts its dominant colors into a swatch palette, showing each color as HEX and RGB with one-click copy (plus a copy-all action for the whole palette). It reads the image into an off-screen canvas, downscales it for speed, and quantizes the pixels into the chosen number of colors (4, 6, 8, or 12) with a hand-written median-cut algorithm.

## Run it

Open `index.html` directly from disk in any modern browser (double-click it, or drag it onto a browser window). There is no build step. Load an image by clicking the drop zone to pick a file, or by dragging an image onto it.

## Offline

The tool is 100% client-side. It runs from the `file://` protocol with no server, no install, and no network request of any kind: the image never leaves your device, and nothing is uploaded.
