const TARGET_WIDTH = 1280;
const TARGET_HEIGHT = 720;
const TARGET_ASPECT = TARGET_WIDTH / TARGET_HEIGHT;

// Normalization runs once for every monitored frame. Recreating three canvas
// backing stores and two typed arrays on every tick creates a steady stream of
// short-lived multi-megabyte objects and forces Chromium's renderer GC to do
// work even when the game scene is unchanged. Keep one reusable surface per
// role; assigning width/height only when they change still clears the pixels
// before the next frame.
const reusableSurfaces = {
  probe: { canvas: null, context: null, width: 0, height: 0, rows: null, columns: null },
  title: { canvas: null, context: null, width: 0, height: 0 },
  normalized: { canvas: null, context: null, width: 0, height: 0 }
};

function reusableCanvas(surface, width, height, contextOptions = {}) {
  if (typeof document === "undefined") return { canvas: null, context: null };
  if (!surface.canvas) surface.canvas = document.createElement("canvas");
  if (surface.width !== width || surface.height !== height) {
    surface.canvas.width = width;
    surface.canvas.height = height;
    surface.width = width;
    surface.height = height;
    // Resizing a canvas resets its context. Drop the old reference so the
    // browser can expose a context with the requested readback mode.
    surface.context = null;
  }
  if (!surface.context) surface.context = surface.canvas.getContext("2d", contextOptions);
  return { canvas: surface.canvas, context: surface.context };
}

function dimensions(source) {
  return {
    width: source.width || source.videoWidth || source.naturalWidth,
    height: source.height || source.videoHeight || source.naturalHeight
  };
}

function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }

// Returned crop coordinates always refer to the original image. Manual crops are
// relative coordinates so they can be reused for later captures of the same window.
export function selectGameCrop(source, { crop = null, mode = "auto", titleBarHeight = 0 } = {}) {
  const { width, height } = dimensions(source);
  if (!width || !height) throw new Error("图像尺寸无效。");
  if (crop && mode === "manual") {
    const x = clamp(Math.round(crop.x * width), 0, width - 1);
    const y = clamp(Math.round(crop.y * height), 0, height - 1);
    const right = clamp(Math.round((crop.x + crop.width) * width), x + 1, width);
    const bottom = clamp(Math.round((crop.y + crop.height) * height), y + 1, height);
    return { x, y, width: right - x, height: bottom - y, mode: "manual", sourceWidth: width, sourceHeight: height };
  }
  if (mode === "original") return { x: 0, y: 0, width, height, mode: "original", sourceWidth: width, sourceHeight: height };

  const titleBar = clamp(Math.round(titleBarHeight || 0), 0, Math.max(0, height - 1));
  const availableHeight = height - titleBar;
  const aspect = width / availableHeight;
  let cropWidth = width;
  let cropHeight = availableHeight;
  let x = 0;
  let y = titleBar;
  if (aspect > TARGET_ASPECT) {
    cropWidth = Math.round(availableHeight * TARGET_ASPECT);
    x = Math.round((width - cropWidth) / 2);
  } else if (aspect < TARGET_ASPECT) {
    cropHeight = Math.round(width / TARGET_ASPECT);
    // Window captures most often have a title bar at the top. Prefer removing
    // it, but keep the crop inside the source if the difference is substantial.
    const extra = availableHeight - cropHeight;
    y = titleBar + Math.min(extra, Math.max(0, Math.round(extra * .72)));
  }
  return { x, y, width: cropWidth, height: cropHeight, mode: "auto", sourceWidth: width, sourceHeight: height };
}

export function detectBrightTitleBar(source) {
  const { width, height } = dimensions(source);
  if (!width || !height || typeof document === "undefined") return 0;
  const sampleWidth = Math.min(320, width);
  const sampleHeight = Math.min(120, Math.max(1, Math.floor(height / 8)));
  const { canvas, context } = reusableCanvas(reusableSurfaces.title, sampleWidth, sampleHeight, { willReadFrequently: true });
  if (!canvas || !context) return 0;
  try {
    context.drawImage(source, 0, 0, width, sampleHeight, 0, 0, sampleWidth, sampleHeight);
    const pixels = context.getImageData(0, 0, sampleWidth, sampleHeight).data;
    const left = Math.floor(sampleWidth * .1);
    const right = Math.ceil(sampleWidth * .9);
    const bright = [];
    for (let y = 0; y < sampleHeight; y += 1) {
      let luminanceSum = 0;
      let chromaSum = 0;
      for (let x = left; x < right; x += 1) {
        const offset = (y * sampleWidth + x) * 4;
        const r = pixels[offset]; const g = pixels[offset + 1]; const b = pixels[offset + 2];
        luminanceSum += .299 * r + .587 * g + .114 * b;
        chromaSum += Math.max(r, g, b) - Math.min(r, g, b);
      }
      const count = Math.max(1, right - left);
      bright.push(luminanceSum / count > 210 && chromaSum / count < 28);
    }
    if (!bright.slice(0, Math.min(12, bright.length)).some(Boolean)) return 0;
    const start = bright.findIndex(Boolean);
    let lastGood = start;
    let misses = 0;
    for (let row = start; row < bright.length; row += 1) {
      if (bright[row]) { lastGood = row; misses = 0; }
      else if (++misses >= 4) break;
    }
    const detected = lastGood + 1;
    return detected >= 18 && detected <= 100 ? detected : 0;
  } catch {
    return 0;
  }
}

export function normalizeFrame(source, options = {}) {
  // Automatic normalization preserves the complete visible capture. Legacy
  // centre-cropping is still available through selectGameCrop for old callers.
  const automatic = !options.mode || options.mode === "auto";
  const crop = selectGameCrop(source, automatic ? { mode: "original" } : options);
  if (automatic) {
    const probeWidth = Math.min(640, crop.width);
    const probeHeight = Math.max(1, Math.round(crop.height * probeWidth / crop.width));
    const probeSurface = reusableSurfaces.probe;
    const { canvas: probe, context: ctx } = reusableCanvas(probeSurface, probeWidth, probeHeight, { willReadFrequently: true });
    if (!probe || !ctx) throw new Error("鏃犳硶鍒涘缓鍥惧儚鎺㈡祴鐢婚潰銆?");
    ctx.drawImage(source, 0, 0, probe.width, probe.height);
    const pixels = ctx.getImageData(0, 0, probe.width, probe.height).data;
    if (!probeSurface.rows || probeSurface.rows.length !== probe.height) probeSurface.rows = new Uint32Array(probe.height);
    if (!probeSurface.columns || probeSurface.columns.length !== probe.width) probeSurface.columns = new Uint32Array(probe.width);
    const rows = probeSurface.rows; const columns = probeSurface.columns;
    rows.fill(0); columns.fill(0);
    for (let y = 0; y < probe.height; y++) for (let x = 0; x < probe.width; x++) {
      const i = (y * probe.width + x) * 4;
      if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 10) { rows[y]++; columns[x]++; }
    }
    const yy = [...rows.keys()].filter(y => rows[y] / probe.width > .015);
    const xx = [...columns.keys()].filter(x => columns[x] / probe.height > .015);
    if (yy.length && xx.length) {
      const left = xx[0]; const top = yy[0]; const w = xx.at(-1) + 1 - left; const h = yy.at(-1) + 1 - top;
      if (w * h > probe.width * probe.height * .30) {
        crop.x = Math.round(left * crop.sourceWidth / probe.width);
        crop.y = Math.round(top * crop.sourceHeight / probe.height);
        crop.width = Math.round(w * crop.sourceWidth / probe.width);
        crop.height = Math.round(h * crop.sourceHeight / probe.height);
      }
    }
    crop.mode = "auto";
    const titleBar = detectBrightTitleBar(source);
    if (titleBar > crop.y && titleBar < crop.y + crop.height) {
      crop.height -= titleBar - crop.y;
      crop.y = titleBar;
    }
  }
  const { canvas, context } = reusableCanvas(reusableSurfaces.normalized, TARGET_WIDTH, TARGET_HEIGHT, { willReadFrequently: true });
  if (!canvas || !context) throw new Error("鏃犳硶鍒涘缓褰掍竴鍖栧浘鐗囩敾甯冦€?");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const scale = Math.min(TARGET_WIDTH / crop.width, TARGET_HEIGHT / crop.height);
  const width = Math.round(crop.width * scale); const height = Math.round(crop.height * scale);
  const x = Math.floor((TARGET_WIDTH - width) / 2); const y = Math.floor((TARGET_HEIGHT - height) / 2);
  context.fillStyle = "#000";
  context.fillRect(0, 0, TARGET_WIDTH, TARGET_HEIGHT);
  context.drawImage(source, crop.x, crop.y, crop.width, crop.height, x, y, width, height);
  return { canvas, crop, contentRoi: { x, y, width, height }, width: TARGET_WIDTH, height: TARGET_HEIGHT };
}
