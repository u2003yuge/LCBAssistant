/**
 * Lightweight browser NCC matcher for fixed BlackFlow icon ROIs.
 *
 * It intentionally compares normalized centre patches rather than filenames
 * or fixture ids.  It is complementary to ORB: NCC handles small, stable,
 * same-scale icons while ORB verifies distinctive local geometry.
 */

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`无法读取 NCC 模板：${url}`));
    image.src = url;
  });
}

function imageDataFromSource(source, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "#000"; context.fillRect(0, 0, width, height);
  context.drawImage(source, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

function descriptor(data, size = 24) {
  const values = new Float32Array(size * size);
  let mean = 0;
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const i = (y * size + x) * 4;
    const value = (data.data[i] * .2126 + data.data[i + 1] * .7152 + data.data[i + 2] * .0722) / 255;
    values[y * size + x] = value; mean += value;
  }
  mean /= values.length;
  let variance = 0;
  for (const value of values) variance += (value - mean) ** 2;
  const deviation = Math.sqrt(variance / values.length) || 1;
  for (let i = 0; i < values.length; i += 1) values[i] = (values[i] - mean) / deviation;
  return { values, mean, deviation };
}

function descriptorForImage(image, size) { return descriptor(imageDataFromSource(image, size, size), size); }

function descriptorForRoi(canvas, roi, size) {
  const x = Math.max(0, Math.round(roi.x)); const y = Math.max(0, Math.round(roi.y));
  const width = Math.max(1, Math.min(canvas.width - x, Math.round(roi.width)));
  const height = Math.max(1, Math.min(canvas.height - y, Math.round(roi.height)));
  const patch = document.createElement("canvas"); patch.width = size; patch.height = size;
  const context = patch.getContext("2d", { willReadFrequently: true });
  // The icon is centred in a fixed-grid ROI. Ignore the outer 15% where roads
  // and neighbouring labels can otherwise dominate correlation.
  const insetX = width * .15; const insetY = height * .15;
  context.drawImage(canvas, x + insetX, y + insetY, width - insetX * 2, height - insetY * 2, 0, 0, size, size);
  return descriptor(context.getImageData(0, 0, size, size), size);
}

function correlation(left, right) {
  let total = 0;
  for (let i = 0; i < left.values.length; i += 1) total += left.values[i] * right.values[i];
  return total / left.values.length;
}

export function createBrowserNccMatcher({ basePath = "assets", size = 24, threshold = .68 } = {}) {
  let preparedPromise = null;
  const prepare = async (templates) => {
    if (!preparedPromise) preparedPromise = Promise.all(templates.map(async (template) => ({
      template,
      descriptor: descriptorForImage(await loadImage(template.path.startsWith("assets/") ? template.path : `${basePath.replace(/\/+$/, "")}/${template.path}`), size)
    })));
    return preparedPromise;
  };
  return {
    async status() { return { available: typeof document !== "undefined", engine: "canvas-ncc", algorithm: "normalized cross-correlation on normalized ROI patches" }; },
    async match({ imageDataUrl, templates = [], candidates = [] }) {
      const started = performance.now();
      try {
        const prepared = await prepare(templates);
        const image = await loadImage(imageDataUrl);
        const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
        canvas.getContext("2d", { willReadFrequently: true }).drawImage(image, 0, 0);
        const matches = [];
        for (const candidate of candidates.slice(0, 120)) {
          const scene = descriptorForRoi(canvas, candidate.roi, size);
          let best = null;
          for (const item of prepared) {
            const score = correlation(scene, item.descriptor);
            if (!best || score > best.score) best = { item, score };
          }
          if (best && best.score >= threshold) {
            matches.push({ candidateId: candidate.id, templateId: best.item.template.id, assetKey: best.item.template.assetKey, score: Math.round(best.score * 10000) / 10000, method: "ncc", inliers: 0, matches: 0, x: candidate.roi.x, y: candidate.roi.y, width: candidate.roi.width, height: candidate.roi.height });
          }
        }
        return { available: true, engine: "canvas-ncc", runtime: "browser-canvas", algorithm: "normalized cross-correlation on normalized ROI patches", elapsedMs: Math.round((performance.now() - started) * 100) / 100, templateMatchMs: Math.round((performance.now() - started) * 100) / 100, workers: candidates.length > 1 ? candidates.length : 1, matches };
      } catch (error) {
        return { available: false, engine: "canvas-ncc", runtime: "browser-canvas", algorithm: "normalized cross-correlation on normalized ROI patches", elapsedMs: Math.round((performance.now() - started) * 100) / 100, templateMatchMs: 0, workers: 0, matches: [], reason: error.message };
      }
    },
    dispose() { preparedPromise = null; }
  };
}
