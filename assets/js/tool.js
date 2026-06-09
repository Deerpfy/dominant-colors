/* Dominant Color Extractor - tool.js
   Classic script (no modules, no imports), runs fully offline on file://.

   Pipeline: file -> FileReader(data URL) -> Image -> downscaled off-screen
   canvas -> getImageData -> median-cut quantize -> swatch palette.

   A data: URL is used (not an object URL) because it keeps the canvas
   same-origin clean, so getImageData() works under the file:// protocol. */

(function () {
  "use strict";

  /* ---- Configuration ---- */
  var MAX_EDGE = 200;         // longest edge of the work canvas; keeps extraction fast
  var ALPHA_CUTOFF = 128;     // pixels below this alpha are treated as transparent and skipped
  var COPIED_RESET_MS = 1300; // how long a copied confirmation stays before reverting

  /* ---- Icons (single stroke family, sized via the .icon class) ---- */
  var ICON_COPY = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
  var ICON_CHECK = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><polyline points="20 6 9 17 4 12"></polyline></svg>';
  var SWATCH_COPY_DEFAULT = ICON_COPY + '<span class="btn__label">Copy</span>';

  /* ---- Element references ---- */
  var dropzone = document.getElementById("dropzone");
  var fileInput = document.getElementById("fileInput");
  var notice = document.getElementById("notice");
  var countGroup = document.getElementById("countGroup");
  var countButtons = countGroup.querySelectorAll(".segmented__btn");
  var previewSection = document.getElementById("previewSection");
  var previewImg = document.getElementById("previewImg");
  var resultsSection = document.getElementById("resultsSection");
  var swatches = document.getElementById("swatches");
  var copyAllBtn = document.getElementById("copyAll");
  var emptyState = document.getElementById("emptyState");

  var copyAllDefault = copyAllBtn.innerHTML; // captured so the copied state can revert

  /* Off-screen work canvas (never added to the DOM). */
  var canvas = document.createElement("canvas");
  var ctx = canvas.getContext("2d");

  var state = { image: null, count: 6 };

  /* ===========================================================
     Median-cut quantizer
     =========================================================== */

  /* Of a pixel list, find the color channel (0=R, 1=G, 2=B) with the widest
     spread and return it together with that spread. Splitting along the widest
     channel is what makes median cut converge on the dominant colors. */
  function widestChannel(pixels) {
    var rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
    for (var i = 0; i < pixels.length; i++) {
      var p = pixels[i];
      if (p[0] < rMin) rMin = p[0];
      if (p[0] > rMax) rMax = p[0];
      if (p[1] < gMin) gMin = p[1];
      if (p[1] > gMax) gMax = p[1];
      if (p[2] < bMin) bMin = p[2];
      if (p[2] > bMax) bMax = p[2];
    }
    var channel = 0, range = rMax - rMin;
    if (gMax - gMin > range) { channel = 1; range = gMax - gMin; }
    if (bMax - bMin > range) { channel = 2; range = bMax - bMin; }
    return { channel: channel, range: range };
  }

  /* Reduce a list of [r,g,b] pixels to at most maxColors representative colors,
     each with the population (pixel count) of the box it came from. */
  function medianCut(pixels, maxColors) {
    var boxes = [pixels];

    while (boxes.length < maxColors) {
      // Pick the splittable box whose widest channel spans the most; that box
      // holds the most color variation and yields the most useful split.
      var target = -1, bestRange = -1, splitChannel = 0;
      for (var i = 0; i < boxes.length; i++) {
        if (boxes[i].length < 2) continue; // a single pixel cannot be split
        var w = widestChannel(boxes[i]);
        if (w.range > bestRange) { bestRange = w.range; target = i; splitChannel = w.channel; }
      }
      // Stop when nothing is splittable, or the best box is a single uniform color
      // (splitting a zero-range box would only produce duplicate swatches).
      if (target === -1 || bestRange <= 0) break;

      var box = boxes[target];
      box.sort(function (a, b) { return a[splitChannel] - b[splitChannel]; });
      var mid = box.length >> 1; // split at the median so each half holds ~half the pixels
      var left = box.slice(0, mid);
      var right = box.slice(mid);
      boxes.splice(target, 1, left, right);
    }

    // Average each box (weighted naturally by how many pixels it contains).
    var colors = [];
    for (var b = 0; b < boxes.length; b++) {
      var px = boxes[b];
      var rSum = 0, gSum = 0, bSum = 0;
      for (var j = 0; j < px.length; j++) {
        rSum += px[j][0];
        gSum += px[j][1];
        bSum += px[j][2];
      }
      var n = px.length;
      colors.push({
        r: Math.round(rSum / n),
        g: Math.round(gSum / n),
        b: Math.round(bSum / n),
        population: n
      });
    }

    // Most-used color first.
    colors.sort(function (a, b) { return b.population - a.population; });
    return colors;
  }

  /* ===========================================================
     Extraction
     =========================================================== */

  function extract() {
    var img = state.image;
    if (!img) return;

    // Downscale so even very large images stay responsive to process.
    var scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    var cw = Math.max(1, Math.round(img.naturalWidth * scale));
    var ch = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.width = cw;
    canvas.height = ch;
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);

    var data;
    try {
      data = ctx.getImageData(0, 0, cw, ch).data;
    } catch (err) {
      setNotice("This image could not be processed in the browser.", "error");
      return;
    }

    var pixels = [];
    for (var i = 0; i < data.length; i += 4) {
      if (data[i + 3] < ALPHA_CUTOFF) continue; // skip transparent and near-transparent pixels
      pixels.push([data[i], data[i + 1], data[i + 2]]);
    }

    if (pixels.length === 0) {
      renderEmptyResult();
      setNotice("No colors found. The image looks fully transparent.", "info");
      return;
    }

    var colors = medianCut(pixels, state.count);
    renderSwatches(colors);
    setNotice(colors.length + (colors.length === 1 ? " color" : " colors") + ", sorted by coverage.", "info");
  }

  /* ===========================================================
     Rendering
     =========================================================== */

  function renderSwatches(colors) {
    swatches.innerHTML = "";
    for (var i = 0; i < colors.length; i++) {
      swatches.appendChild(buildSwatch(colors[i], i));
    }
    resultsSection.classList.remove("is-hidden");
    emptyState.classList.add("is-hidden");
  }

  function buildSwatch(color, index) {
    var hex = rgbToHex(color.r, color.g, color.b);
    var rgb = "rgb(" + color.r + ", " + color.g + ", " + color.b + ")";

    var article = document.createElement("article");
    article.className = "swatch";
    article.style.animationDelay = Math.min(index * 35, 280) + "ms"; // brief staggered reveal

    var chip = document.createElement("div");
    chip.className = "swatch__chip";
    chip.style.background = hex;
    chip.setAttribute("aria-hidden", "true");

    var body = document.createElement("div");
    body.className = "swatch__body";

    var codes = document.createElement("div");
    codes.className = "swatch__codes";

    var hexEl = document.createElement("span");
    hexEl.className = "swatch__hex";
    hexEl.textContent = hex;

    var rgbEl = document.createElement("span");
    rgbEl.className = "swatch__rgb";
    rgbEl.textContent = rgb;

    codes.appendChild(hexEl);
    codes.appendChild(rgbEl);

    var copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "swatch__copy";
    copyBtn.setAttribute("aria-label", "Copy HEX " + hex);
    copyBtn.innerHTML = SWATCH_COPY_DEFAULT;
    copyBtn.addEventListener("click", function () {
      copyText(hex).then(function (ok) {
        flashButton(copyBtn, ok, SWATCH_COPY_DEFAULT, "Copy failed. Select the value and copy it manually.");
      });
    });

    body.appendChild(codes);
    body.appendChild(copyBtn);
    article.appendChild(chip);
    article.appendChild(body);
    return article;
  }

  function renderEmptyResult() {
    swatches.innerHTML = "";
    resultsSection.classList.add("is-hidden");
    emptyState.classList.remove("is-hidden");
  }

  /* ===========================================================
     Clipboard
     =========================================================== */

  /* Resolves to true on success. navigator.clipboard is unavailable in an
     insecure context such as file://, so fall back to a hidden textarea
     plus execCommand('copy'). */
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return fallbackCopy(text); }
      );
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    ta.style.fontSize = "16px"; // avoids an iOS focus-zoom flash during the copy

    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function flashButton(btn, ok, restoreHTML, failMsg) {
    if (!ok) { setNotice(failMsg, "error"); return; }
    btn.innerHTML = ICON_CHECK + '<span class="btn__label">Copied</span>';
    btn.classList.add("is-copied");
    window.clearTimeout(btn._copyTimer);
    btn._copyTimer = window.setTimeout(function () {
      btn.innerHTML = restoreHTML;
      btn.classList.remove("is-copied");
    }, COPIED_RESET_MS);
  }

  /* ===========================================================
     File handling
     =========================================================== */

  function handleFiles(files) {
    var file = files && files[0];
    if (!file) return;
    fileInput.value = ""; // reset so re-selecting the same file still fires 'change'

    if (!/^image\//.test(file.type)) {
      setNotice("That file is not an image. Try a PNG, JPG, GIF, or WebP.", "error");
      return;
    }

    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        state.image = img;
        showPreview(reader.result, img);
        extract(); // re-loading a new image replaces any previous result
      };
      img.onerror = function () { setNotice("Sorry, that image could not be read.", "error"); };
      img.src = reader.result;
    };
    reader.onerror = function () { setNotice("Sorry, that file could not be read.", "error"); };
    reader.readAsDataURL(file);
  }

  function showPreview(dataUrl, img) {
    previewImg.src = dataUrl;
    // Explicit dimensions give the thumbnail a stable aspect ratio (no layout shift).
    previewImg.width = img.naturalWidth;
    previewImg.height = img.naturalHeight;
    previewSection.classList.remove("is-hidden");
  }

  /* ===========================================================
     Count selector
     =========================================================== */

  function setCount(n, fromUser) {
    state.count = n;
    for (var i = 0; i < countButtons.length; i++) {
      var btn = countButtons[i];
      var active = Number(btn.getAttribute("data-count")) === n;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    if (fromUser && state.image) extract();
  }

  /* ===========================================================
     Helpers
     =========================================================== */

  function rgbToHex(r, g, b) {
    return ("#" + toHex(r) + toHex(g) + toHex(b)).toUpperCase();
  }

  function toHex(v) {
    var h = (v & 0xff).toString(16);
    return h.length === 1 ? "0" + h : h;
  }

  function setNotice(msg, kind) {
    notice.textContent = msg || "";
    notice.className = "notice" + (msg ? " notice--" + (kind || "info") : "");
  }

  /* ===========================================================
     Wiring
     =========================================================== */

  // Open the file picker by clicking or keyboard-activating the drop zone.
  dropzone.addEventListener("click", function () { fileInput.click(); });
  dropzone.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
      e.preventDefault();
      fileInput.click();
    }
  });
  // Stop the programmatic input click from bubbling back and re-opening the dialog.
  fileInput.addEventListener("click", function (e) { e.stopPropagation(); });
  fileInput.addEventListener("change", function () { handleFiles(fileInput.files); });

  // Drag-and-drop onto the zone.
  dropzone.addEventListener("dragover", function (e) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    dropzone.classList.add("is-drag");
  });
  dropzone.addEventListener("dragleave", function (e) {
    if (e.relatedTarget && dropzone.contains(e.relatedTarget)) return; // ignore moves over children
    dropzone.classList.remove("is-drag");
  });
  dropzone.addEventListener("drop", function (e) {
    e.preventDefault();
    dropzone.classList.remove("is-drag");
    if (e.dataTransfer) handleFiles(e.dataTransfer.files);
  });

  // A drop that misses the zone should not navigate the browser away from the tool.
  window.addEventListener("dragover", function (e) { e.preventDefault(); });
  window.addEventListener("drop", function (e) { e.preventDefault(); });

  // Count selector.
  for (var c = 0; c < countButtons.length; c++) {
    countButtons[c].addEventListener("click", function () {
      setCount(Number(this.getAttribute("data-count")), true);
    });
  }

  // Copy-all writes the palette as newline-separated HEX values.
  copyAllBtn.addEventListener("click", function () {
    var nodes = swatches.querySelectorAll(".swatch__hex");
    if (!nodes.length) return;
    var hexes = [];
    for (var i = 0; i < nodes.length; i++) hexes.push(nodes[i].textContent);
    copyText(hexes.join("\n")).then(function (ok) {
      flashButton(copyAllBtn, ok, copyAllDefault, "Copy failed. Try the per-color copy buttons.");
    });
  });

  // Sync the default selection.
  setCount(6, false);
})();
