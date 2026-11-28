import { confidence } from "./contracts.mjs";

function luminance(r, g, b) { return (r * .2126 + g * .7152 + b * .0722) / 255; }
function saturation(r, g, b) { const max = Math.max(r, g, b); const min = Math.min(r, g, b); return max ? (max - min) / max : 0; }

function resizeGray(source, size = 32) {
  const out = new Float32Array(size * size); let mean = 0;
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    const sx = Math.min(source.width - 1, Math.max(0, Math.round((x + .5) / size * source.width - .5)));
    const sy = Math.min(source.height - 1, Math.max(0, Math.round((y + .5) / size * source.height - .5)));
    const i = (sy * source.width + sx) * 4; const a = source.data[i + 3] == null ? 255 : source.data[i + 3] / 255;
    const value = luminance(source.data[i], source.data[i + 1], source.data[i + 2]) * a;
    out[y * size + x] = value; mean += value;
  }
  mean /= out.length; let variance = 0; for (const value of out) variance += (value - mean) ** 2;
  const deviation = Math.sqrt(variance / out.length) || 1; for (let i = 0; i < out.length; i += 1) out[i] = (out[i] - mean) / deviation;
  return out;
}
function correlation(left, right) { let sum = 0; for (let i = 0; i < left.length; i += 1) sum += left[i] * right[i]; return sum / left.length; }
function patchFromImage(image, roi, size = 32) {
  const x = Math.max(0, Math.round(roi.x)); const y = Math.max(0, Math.round(roi.y));
  const width = Math.max(1, Math.min(image.width - x, Math.round(roi.width))); const height = Math.max(1, Math.min(image.height - y, Math.round(roi.height)));
  const data = new Uint8ClampedArray(size * size * 4);
  for (let py = 0; py < size; py += 1) for (let px = 0; px < size; px += 1) {
    const sx = Math.min(image.width - 1, Math.max(0, Math.round(x + (px + .5) / size * width - .5)));
    const sy = Math.min(image.height - 1, Math.max(0, Math.round(y + (py + .5) / size * height - .5)));
    const si = (sy * image.width + sx) * 4; const di = (py * size + px) * 4;
    data[di] = image.data[si]; data[di + 1] = image.data[si + 1]; data[di + 2] = image.data[si + 2]; data[di + 3] = 255;
  }
  return { width: size, height: size, data };
}

// Game node assets are exported on a 260px transparent canvas while the
// on-screen icon occupies only its alpha bounding box. Comparing the whole
// canvas makes every icon correlate with the same dark background. Trim that
// padding once when preparing templates; inference still uses only pixels.
function trimAlpha(source, threshold = 8) {
  if (!source?.data || !source.width || !source.height) return source;
  let left = source.width; let top = source.height; let right = -1; let bottom = -1;
  for (let y = 0; y < source.height; y += 1) for (let x = 0; x < source.width; x += 1) {
    const a = source.data[(y * source.width + x) * 4 + 3] ?? 255;
    if (a > threshold) { left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y); }
  }
  if (right < left) return source;
  const width = right - left + 1; const height = bottom - top + 1;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const si = ((top + y) * source.width + left + x) * 4; const di = (y * width + x) * 4;
    data[di] = source.data[si]; data[di + 1] = source.data[si + 1]; data[di + 2] = source.data[si + 2]; data[di + 3] = source.data[si + 3] ?? 255;
  }
  return { ...source, width, height, data, alphaTrimmed: true };
}

export function prepareIconTemplates(templates, size = 32) {
  return (templates || []).filter((item) => item?.data?.length).map((item) => {
    const trimmed = trimAlpha(item);
    return { ...trimmed, descriptor: resizeGray(trimmed, size), size };
  });
}

export function matchIconTemplate(image, roi, templates, { threshold = .45, size = 32 } = {}) {
  if (!image || !roi || !templates?.length) return null;
  // Search a small set of centered windows. This tolerates a detector ROI
  // that contains the label/glow around an icon and is still bounded to the
  // candidate cell, unlike a full-map template sweep.
  const windows = [];
  for (const scale of [.52, .66, .80, .94]) {
    const w = Math.max(12, Math.round(roi.width * scale)); const h = Math.max(12, Math.round(roi.height * scale));
    windows.push({ x: roi.x + (roi.width - w) / 2, y: roi.y + (roi.height - h) / 2, width: w, height: h });
  }
  let best = null;
  for (const item of templates) {
    const descriptor = item.descriptor || resizeGray(item, size);
    for (const window of windows) {
      const scene = resizeGray(patchFromImage(image, window, size), size);
      const score = correlation(scene, descriptor);
      if (!best || score > best.score) best = { ...item, score };
    }
  }
  return best && best.score >= threshold ? { templateId: best.id, assetKey: best.assetKey, score: Math.round(best.score * 10000) / 10000, confidence: confidence("candidate", Math.min(.95, Math.max(.25, best.score)), "图标局部归一化灰度相关匹配") } : null;
}

function grayAt(image, x, y) {
  const i = (y * image.width + x) * 4;
  return luminance(image.data[i], image.data[i + 1], image.data[i + 2]);
}

function templateDescriptor(template) {
  const values = new Float32Array(template.width * template.height); let mean = 0;
  for (let y = 0; y < template.height; y += 1) for (let x = 0; x < template.width; x += 1) { const value = grayAt(template, x, y); values[y * template.width + x] = value; mean += value; }
  mean /= values.length; let variance = 0; for (const value of values) variance += (value - mean) ** 2; const deviation = Math.sqrt(variance / values.length) || 1; for (let i = 0; i < values.length; i += 1) values[i] = (values[i] - mean) / deviation;
  return { values, width: template.width, height: template.height };
}

function nccAt(image, template, x, y) {
  const width = template.width; const height = template.height; if (x < 0 || y < 0 || x + width > image.width || y + height > image.height) return -1;
  const sampleStep = width > 58 || height > 58 ? 2 : 1;
  let mean = 0; const values = []; for (let py = 0; py < height; py += sampleStep) for (let px = 0; px < width; px += sampleStep) { const value = grayAt(image, x + px, y + py); values.push(value); mean += value; }
  mean /= values.length; let variance = 0; for (const value of values) variance += (value - mean) ** 2; const deviation = Math.sqrt(variance / values.length) || 1;
  let score = 0; let index = 0; for (let py = 0; py < height; py += sampleStep) for (let px = 0; px < width; px += sampleStep) { const value = values[index++]; score += ((value - mean) / deviation) * template.descriptor.values[py * template.width + px]; }
  return score / values.length;
}

/** MAA-compatible local template matching: normalized correlation in a
 * bounded ROI with non-maximum selection. Templates are the 50x40/67x66
 * crops shipped by MAA, so this avoids the scale ambiguity of generic icon
 * descriptors while retaining a pure pixel-only API. */
export function matchMaaTemplate(image, roi, templates, { threshold = .58, searchRadius = 18 } = {}) {
  if (!image || !roi || !templates?.length) return null; let best = null;
  const cx = Math.round(roi.x + roi.width / 2); const cy = Math.round(roi.y + roi.height / 2);
  for (const item of templates) {
    if (!item.descriptor) item.descriptor = templateDescriptor(item);
    const left = Math.max(0, cx - Math.round(item.width / 2) - searchRadius); const top = Math.max(0, cy - Math.round(item.height / 2) - searchRadius);
    const right = Math.min(image.width - item.width, cx - Math.round(item.width / 2) + searchRadius); const bottom = Math.min(image.height - item.height, cy - Math.round(item.height / 2) + searchRadius);
    for (let y = top; y <= bottom; y += 4) for (let x = left; x <= right; x += 4) { const score = nccAt(image, item, x, y); if (!best || score > best.score) best = { item, score, x, y }; }
  }
  if (!best || best.score < threshold) return null;
  return { templateId: best.item.id, assetKey: best.item.assetKey, score: Math.round(best.score * 10000) / 10000, x: best.x, y: best.y, width: best.item.width, height: best.item.height, confidence: confidence("confirmed", Math.min(.98, Math.max(.55, best.score)), "MAA 固定模板局部归一化相关匹配") };
}

const MAA_GRID_SEEDS = {
  "3x5": [438, 242, 101, 101],
  "4x5": [438, 194, 101, 101],
  "5x7": [337.5, 144, 100.75, 101],
  "5x8": [286.75, 145, 100.75, 99.5],
  "5x10": [121, 141, 100.75, 100.25]
};

const maaConstructionAtlas = new WeakMap();

function constructionAtlas(image, construction, templates, cellSize, searchRadius) {
  let cache = maaConstructionAtlas.get(image);
  if (!cache) { cache = new Map(); maaConstructionAtlas.set(image, cache); }
  const family = `${construction.rows}x${construction.columns}`;
  const key = `${family}:${cellSize}:${searchRadius}`;
  if (cache.has(key)) return cache.get(key);
  const seed = MAA_GRID_SEEDS[family];
  // `empty` is deliberately included here.  A BlackFlow construction is
  // defined as much by its ordinary empty-node cells as by special icons;
  // excluding MAA's compact empty-node template made a valid cell and a
  // construction hole nearly indistinguishable on sparse maps.  The current
  // player marker remains excluded because it is not map occupancy evidence.
  const semanticTemplates = templates.filter((item) => !/current_marker/i.test(String(item.id || item.assetKey || "")));
  const cellScores = [];
  for (let row = 1; row <= construction.rows; row += 1) for (let column = 1; column <= construction.columns; column += 1) {
    const cx = seed[0] + (column - 1) * seed[2]; const cy = seed[1] + (row - 1) * seed[3];
    const match = matchMaaTemplate(image, { x: cx - cellSize / 2, y: cy - cellSize / 2, width: cellSize, height: cellSize }, semanticTemplates, { threshold: 0, searchRadius });
    cellScores.push({ key: `${row}:${column}`, row, column, score: Math.max(0, Number(match?.score || 0)) });
  }
  cache.set(key, cellScores);
  return cellScores;
}

/**
 * Rank a finite construction using MAA's fixed-cell templates. This is an
 * optional geometry hint: semantic templates are scored at every rectangular
 * grid cell, then evidence on cells declared valid by the candidate is
 * compared with evidence on its holes. It remains stateless and pixel-only.
 */
export function scoreConstructionWithMaaTemplates(image, construction, templates, { cellSize = 102, threshold = .48, searchRadius = 4 } = {}) {
  const seed = MAA_GRID_SEEDS[`${construction.rows}x${construction.columns}`];
  if (!seed || !image || !templates?.length) return { score: 0, present: 0, total: 0 };
  const valid = new Set(construction.nodes.map((node) => `${node.row}:${node.column}`));
  const cellScores = constructionAtlas(image, construction, templates, cellSize, searchRadius);
  const present = cellScores.filter((item) => item.score >= threshold);
  const validScores = cellScores.filter((item) => valid.has(item.key)).map((item) => item.score);
  const invalidScores = cellScores.filter((item) => !valid.has(item.key)).map((item) => item.score);
  const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const validMean = mean(validScores); const invalidMean = mean(invalidScores);
  const explained = present.filter((item) => valid.has(item.key)).length / Math.max(1, present.length);
  const truePositive = present.filter((item) => valid.has(item.key)).length;
  const falsePositive = present.length - truePositive;
  const falseNegative = Math.max(0, valid.size - truePositive);
  const occupancyF1 = (2 * truePositive) / Math.max(1, 2 * truePositive + falsePositive + falseNegative);
  const edgeColumns = new Set([1, construction.columns]);
  const edgePresent = present.filter((item) => edgeColumns.has(item.column)).length;
  const edgeTotal = cellScores.filter((item) => edgeColumns.has(item.column)).length;
  // A hard threshold is useful for diagnostics, but it is too brittle for
  // screenshots with brightness/scale changes. Convert each cell score into a
  // soft occupancy likelihood, then compare valid cells with construction
  // holes. This keeps the evidence continuous and still exposes the legacy
  // TP/FP/FN values for reports.
  const softLikelihood = (value) => Math.max(0, Math.min(1, (Number(value || 0) - .22) / .48));
  const validLikelihood = mean(cellScores.filter((item) => valid.has(item.key)).map((item) => softLikelihood(item.score)));
  const invalidLikelihood = mean(cellScores.filter((item) => !valid.has(item.key)).map((item) => softLikelihood(item.score)));
  const contrast = Math.max(0, Math.min(1, .5 + (validLikelihood - invalidLikelihood) * 1.8));
  const softOccupancy = Math.max(0, Math.min(1, contrast * .62 + validLikelihood * .28 + explained * .10));
  const score = Math.max(0, Math.min(1, softOccupancy * .72 + occupancyF1 * .20 + (edgePresent / Math.max(1, edgeTotal)) * .08));
  return { score, softOccupancy, occupancyF1, validMean, invalidMean, validLikelihood, invalidLikelihood, contrast, explained, present: present.length, total: cellScores.length, truePositive, falsePositive, falseNegative, edgeCoverage: edgePresent / Math.max(1, edgeTotal) };
}

function estimateSpecialGridShift(construction, observedNodes = [], mapRegion = null) {
  const seed = MAA_GRID_SEEDS[`${construction.rows}x${construction.columns}`];
  if (!seed || !Array.isArray(observedNodes) || !observedNodes.length) return { x: 0, y: 0, inliers: 0 };
  const cells = [];
  for (let row = 1; row <= construction.rows; row += 1) for (let column = 1; column <= construction.columns; column += 1) {
    cells.push({ x: seed[0] + (column - 1) * seed[2], y: seed[1] + (row - 1) * seed[3] });
  }
  const offsets = [];
  for (const observed of observedNodes) {
    let x = Number(observed?.x); let y = Number(observed?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    // Construction matching normally receives absolute 1280x720 pixels. Keep
    // compatibility with adapters that still pass normalized map coordinates.
    if (mapRegion && x >= -0.02 && x <= 1.02 && y >= -0.02 && y <= 1.02) {
      x = mapRegion.x + x * mapRegion.width; y = mapRegion.y + y * mapRegion.height;
    }
    const nearest = cells.map((cell) => ({ cell, distance: Math.hypot(x - cell.x, y - cell.y) }))
      .sort((a, b) => a.distance - b.distance)[0];
    if (nearest && nearest.distance <= 72) offsets.push({ x: x - nearest.cell.x, y: y - nearest.cell.y });
  }
  if (!offsets.length) return { x: 0, y: 0, inliers: 0 };
  const med = (values) => { const sorted = values.slice().sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
  const x0 = med(offsets.map((item) => item.x)); const y0 = med(offsets.map((item) => item.y));
  const inliers = offsets.filter((item) => Math.abs(item.x - x0) <= 18 && Math.abs(item.y - y0) <= 18);
  return { x: med(inliers.map((item) => item.x)), y: med(inliers.map((item) => item.y)), inliers: inliers.length };
}

export function scoreConstructionSpecialTemplates(image, construction, templates, { observedNodes = [], mapRegion = null } = {}) {
  const seed = MAA_GRID_SEEDS[`${construction.rows}x${construction.columns}`];
  if (!seed) return { score: 0, hits: 0 };
  const shift = estimateSpecialGridShift(construction, observedNodes, mapRegion);
  const special = templates.filter((item) => /boss|battle_mid|final|evacuate/i.test(String(item.id || item.assetKey || "")));
  const cells = construction.nodes.filter((node) => node.type !== "empty");
  let score = 0; let hits = 0; const details = [];
  for (const node of cells) {
    const cx = seed[0] + (node.column - 1) * seed[2] + shift.x; const cy = seed[1] + (node.row - 1) * seed[3] + shift.y;
    const match = matchMaaTemplate(image, { x: cx - 48, y: cy - 48, width: 96, height: 96 }, special, { threshold: 0, searchRadius: 8 });
    details.push({ row: node.row, column: node.column, score: Number(match?.score || 0), assetKey: match?.assetKey || null });
    if (match?.score > .46) { score += match.score; hits += 1; }
  }
  return { score: score / Math.max(1, cells.length), hits, shift, total: cells.length, details };
}
