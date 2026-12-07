import { NORMALIZED_REGIONS, confidence, emptyObservation, toPixels, clamp } from "./contracts.mjs";
import { rankConstructions, estimateSeedShift, combineConstructionScores } from "./construction-matcher.mjs";
import { normalizeFrame } from "./frame-normalizer.mjs";
import { classifyHue, matchNodeName, fuseNodeEvidence } from "./node-matcher.mjs";
import { matchFloorTitle } from "./floor-matcher.mjs";
import { expandFixedGridObservation } from "./fixed-grid-recognizer.mjs";
import { sideMapRecognitionRegion } from "./side-construction-state.mjs";
import { normalizeTreeholeCatalog, recognizeTreeholeConstruction, treeholeObservationNodes } from "./treehole-construction-state.mjs";
import { resolveObservationFloor } from "./map-layer-observation.mjs";
import { emberIconSemantic, isEmberEmptyAnchor, rankEmberGrid } from "./ember-grid-recognition.mjs";
import { recognizeFloorTitle, recognizeActionPointsText, recognizeNodeLabel } from "./ocr-adapter.mjs";
import { describeRecognitionPipeline } from "./pipeline/recognition-pipeline.mjs";
import artifactConfig from "../config/artifact-recognition.json" with { type: "json" };
import floorConfig from "../config/floor-recognition.json" with { type: "json" };

function luminance(r, g, b) { return (r * 0.2126 + g * 0.7152 + b * 0.0722) / 255; }
function saturation(r, g, b) { const max = Math.max(r, g, b); const min = Math.min(r, g, b); return max === 0 ? 0 : (max - min) / max; }
function hue(r, g, b) {
  const max = Math.max(r, g, b) / 255; const min = Math.min(r, g, b) / 255; const delta = max - min;
  if (!delta) return 0;
  let value = max === r / 255 ? ((g - b) / 255) / delta : max === g / 255 ? 2 + ((b - r) / 255) / delta : 4 + ((r - g) / 255) / delta;
  value *= 60; return value < 0 ? value + 360 : value;
}

function connectedComponents(image, region, predicate, stride = 2) {
  const { data, width, height } = image; const x0 = Math.max(0, region.x); const y0 = Math.max(0, region.y); const x1 = Math.min(width, region.x + region.width); const y1 = Math.min(height, region.y + region.height);
  const columns = Math.ceil((x1 - x0) / stride); const rows = Math.ceil((y1 - y0) / stride); const mask = new Uint8Array(columns * rows);
  const at = (x, y) => (y * width + x) * 4;
  for (let y = 0; y < rows; y += 1) for (let x = 0; x < columns; x += 1) { const px = Math.min(x1 - 1, x0 + x * stride); const py = Math.min(y1 - 1, y0 + y * stride); const index = at(px, py); if (predicate(data[index], data[index + 1], data[index + 2], data[index + 3])) mask[y * columns + x] = 1; }
  const components = []; const queue = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start]) continue; mask[start] = 0; queue.length = 0; queue.push(start);
    let count = 0; let minX = columns; let maxX = 0; let minY = rows; let maxY = 0; let sumX = 0; let sumY = 0;
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const current = queue[cursor]; const x = current % columns; const y = Math.floor(current / columns); count += 1; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); sumX += x; sumY += y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx; const ny = y + dy; if (nx < 0 || ny < 0 || nx >= columns || ny >= rows) continue; const next = ny * columns + nx; if (mask[next]) { mask[next] = 0; queue.push(next); } }
    }
    components.push({ area: count * stride * stride, x: x0 + (sumX / count) * stride, y: y0 + (sumY / count) * stride, width: (maxX - minX + 1) * stride, height: (maxY - minY + 1) * stride, minX: x0 + minX * stride, minY: y0 + minY * stride });
  }
  return components;
}

function classifyNodeColor(data, width, height, component) {
  const samples = []; const x0 = Math.max(0, Math.round(component.minX)); const y0 = Math.max(0, Math.round(component.minY)); const x1 = Math.min(width, x0 + Math.round(component.width)); const y1 = Math.min(height, y0 + Math.round(component.height));
  for (let y = y0; y < y1; y += 3) for (let x = x0; x < x1; x += 3) { const index = (y * width + x) * 4; const r = data[index]; const g = data[index + 1]; const b = data[index + 2]; if (saturation(r, g, b) > .36 && luminance(r, g, b) > .18) samples.push(hue(r, g, b)); }
  const value = samples.length ? samples.reduce((sum, item) => sum + item, 0) / samples.length : 0;
  const match = classifyHue(value);
  return match.value ? match : { value: null, displayName: "未知彩色节点", semanticType: "unknown", confidence: confidence("candidate", .18, "颜色未命中节点词表") };
}

function mergeNearby(components, distance = 26) {
  const groups = [];
  for (const component of components) {
    const group = groups.find((candidate) => Math.hypot(candidate.x - component.x, candidate.y - component.y) < distance);
    if (group) { const total = group.area + component.area; group.x = (group.x * group.area + component.x * component.area) / total; group.y = (group.y * group.area + component.y * component.area) / total; group.area = total; group.parts.push(component); }
    else groups.push({ x: component.x, y: component.y, area: component.area, parts: [component] });
  }
  return groups;
}

// A colored node's actual painted bounds are more reliable than a generic
// fixed-grid square. Keep a padded ROI so later ORB verification sees the
// icon while excluding neighbouring labels and roads.
function nodeRoi(component, image) {
  const parts = component.parts?.length ? component.parts : [component];
  const left = Math.min(...parts.map((part) => part.minX ?? part.x));
  const top = Math.min(...parts.map((part) => part.minY ?? part.y));
  const right = Math.max(...parts.map((part) => (part.minX ?? part.x) + (part.width || 1)));
  const bottom = Math.max(...parts.map((part) => (part.minY ?? part.y) + (part.height || 1)));
  const side = Math.max(54, Math.min(148, Math.max(right - left, bottom - top) * 1.55));
  const x = Math.round(Math.max(0, Math.min(image.width - side, component.x - side / 2)));
  const y = Math.round(Math.max(0, Math.min(image.height - side, component.y - side / 2)));
  return { x, y, width: Math.round(side), height: Math.round(side), source: "colored-node" };
}

function localLuminance(data, width, height, x, y) {
  let total = 0; let samples = 0;
  for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
    const px = Math.max(0, Math.min(width - 1, x + dx)); const py = Math.max(0, Math.min(height - 1, y + dy)); const index = (py * width + px) * 4;
    total += luminance(data[index], data[index + 1], data[index + 2]); samples += 1;
  }
  return total / samples;
}

function iconRingContrast(image, component) {
  const { data, width, height } = image;
  const cx = Math.round(component.x); const cy = Math.round(component.y);
  const radius = Math.max(5, Math.min(component.width || 12, component.height || 12) * .34);
  const centre = localLuminance(data, width, height, cx, cy);
  let ring = 0; let count = 0;
  for (let index = 0; index < 12; index += 1) {
    const angle = index * Math.PI * 2 / 12;
    ring += localLuminance(data, width, height, Math.round(cx + Math.cos(angle) * radius), Math.round(cy + Math.sin(angle) * radius));
    count += 1;
  }
  return ring / count - centre;
}

function saturationAt(image, component) {
  const x = Math.max(0, Math.min(image.width - 1, Math.round(component.x)));
  const y = Math.max(0, Math.min(image.height - 1, Math.round(component.y)));
  const index = (y * image.width + x) * 4;
  return saturation(image.data[index], image.data[index + 1], image.data[index + 2]);
}

function normalizedPoint(node, region) {
  return {
    x: (node.x - region.x) / Math.max(1, region.width),
    y: (node.y - region.y) / Math.max(1, region.height)
  };
}

// Score whether a fixed grid cell actually contains a map node.  This is a
// lightweight local feature (colour occupancy + dark-centre/light-rim
// contrast), deliberately independent of filenames and annotations.  It is
// used to distinguish constructions that share the same row/column envelope
// but have different missing cells (for example 3h vs 3j).
function gridCellSignal(image, point) {
  const { data, width, height } = image;
  const cx = Math.round(point.x); const cy = Math.round(point.y);
  let saturated = 0; let samples = 0; let localMin = 1; let localMax = 0;
  for (let y = cy - 24; y <= cy + 24; y += 3) for (let x = cx - 24; x <= cx + 24; x += 3) {
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const index = (y * width + x) * 4;
    const l = luminance(data[index], data[index + 1], data[index + 2]);
    localMin = Math.min(localMin, l); localMax = Math.max(localMax, l);
    if (saturation(data[index], data[index + 1], data[index + 2]) > .24 && l > .12) saturated += 1;
    samples += 1;
  }
  if (!samples) return 0;
  const ring = [];
  for (let i = 0; i < 16; i += 1) {
    const angle = i * Math.PI * 2 / 16;
    const x = Math.round(cx + Math.cos(angle) * 17); const y = Math.round(cy + Math.sin(angle) * 17);
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const index = (y * width + x) * 4; ring.push(luminance(data[index], data[index + 1], data[index + 2]));
  }
  const centre = localLuminance(data, width, height, cx, cy);
  const ringMean = ring.length ? ring.reduce((sum, value) => sum + value, 0) / ring.length : centre;
  return clamp((saturated / samples) * 1.7 + Math.max(0, ringMean - centre) * 1.5 + (localMax - localMin) * .35);
}

function fixedGridPoint(construction, node, mapRegion, shift = { x: 0, y: 0 }) {
  const seeds = {
    "3x5": [438, 242, 101, 101], "4x5": [438, 194, 101, 101],
    "5x7": [337.5, 144, 100.75, 101], "5x8": [286.75, 145, 100.75, 99.5],
    "5x10": [121, 141, 100.75, 100.25]
  };
  const seed = seeds[`${construction.rows}x${construction.columns}`];
  if (seed) return { x: seed[0] + (node.column - 1) * seed[2] + shift.x, y: seed[1] + (node.row - 1) * seed[3] + shift.y };
  return { x: mapRegion.x + (node.column - 1) * mapRegion.width / Math.max(1, construction.columns - 1) + shift.x, y: mapRegion.y + (node.row - 1) * mapRegion.height / Math.max(1, construction.rows - 1) + shift.y };
}

function constructionVisualScore(image, construction, mapRegion, detectedNodes = []) {
  const valid = new Set(construction.nodes.map((node) => `${node.row}:${node.column}`));
  const normalized = detectedNodes.map((node) => normalizedPoint(node, mapRegion));
  const shift = estimateSeedShift(construction, normalized, mapRegion);
  const present = []; const absent = [];
  for (let row = 1; row <= construction.rows; row += 1) for (let column = 1; column <= construction.columns; column += 1) {
    const signal = gridCellSignal(image, fixedGridPoint(construction, { row, column }, mapRegion, { x: shift.x * mapRegion.width, y: shift.y * mapRegion.height }));
    (valid.has(`${row}:${column}`) ? present : absent).push(signal);
  }
  const avg = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const validMean = avg(present); const invalidMean = avg(absent);
  // A valid layout should explain bright/outlined cells while leaving holes
  // in the construction visibly quieter.  Keep a small prior so sparse maps
  // are not rejected when compression or an overlay dims the icons.
  return clamp(.5 + (validMean - invalidMean) * 1.9 + (validMean - .16) * .35);
}

function constructionEdgeVisualScore(image, construction, fingerprint, mapRegion) {
  const seeds = {
    "3x5": [438, 242, 101, 101], "4x5": [438, 194, 101, 101],
    "5x7": [337.5, 144, 100.75, 101], "5x8": [286.75, 145, 100.75, 99.5],
    "5x10": [121, 141, 100.75, 100.25]
  };
  const seed = seeds[`${construction.rows}x${construction.columns}`];
  if (!seed || !image || !construction.edges?.length) return .5;
  const byId = new Map(construction.nodes.map((node) => [node.id, node]));
  const point = (node, dx = 0, dy = 0) => ({
    x: seed[0] + (node.column - 1) * seed[2] + dx,
    y: seed[1] + (node.row - 1) * seed[3] + dy
  });
  const offsets = (fingerprint?.mapping || []).map((item) => {
    const node = byId.get(item.nodeId); const observed = item.observed;
    if (!node || !observed) return null;
    const normalized = observed.x >= -.02 && observed.x <= 1.02 && observed.y >= -.02 && observed.y <= 1.02;
    const actual = normalized ? { x: mapRegion.x + observed.x * mapRegion.width, y: mapRegion.y + observed.y * mapRegion.height } : observed;
    const expected = point(node);
    return { x: actual.x - expected.x, y: actual.y - expected.y };
  }).filter(Boolean);
  const median = (values) => { const sorted = values.slice().sort((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0; };
  const shift = { x: median(offsets.map((item) => item.x)), y: median(offsets.map((item) => item.y)) };
  const pixel = (x, y) => {
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) return 0;
    const index = (Math.round(y) * image.width + Math.round(x)) * 4;
    return luminance(image.data[index], image.data[index + 1], image.data[index + 2]);
  };
  const sample = (first, second) => {
    const dx = second.x - first.x; const dy = second.y - first.y; const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length; const ny = dx / length; let total = 0; let count = 0;
    for (let i = 4; i <= 12; i += 1) {
      const t = i / 16; const x = first.x + dx * t; const y = first.y + dy * t;
      const centre = (pixel(x, y) + pixel(x + nx * 2, y + ny * 2) + pixel(x - nx * 2, y - ny * 2)) / 3;
      const flank = (pixel(x + nx * 13, y + ny * 13) + pixel(x - nx * 13, y - ny * 13)) / 2;
      total += centre - flank; count += 1;
    }
    return count ? total / count : 0;
  };
  const edgeKeys = new Set(construction.edges.map(([from, to]) => [from, to].sort().join("|")));
  const valid = []; const absent = [];
  for (let row = 1; row <= construction.rows; row += 1) for (let column = 1; column <= construction.columns; column += 1) {
    const node = construction.nodes.find((item) => item.row === row && item.column === column); if (!node) continue;
    for (const [dr, dc] of [[0, 1], [1, 0]]) {
      const other = construction.nodes.find((item) => item.row === row + dr && item.column === column + dc); if (!other) continue;
      const value = sample(point(node, shift.x, shift.y), point(other, shift.x, shift.y));
      (edgeKeys.has([node.id, other.id].sort().join("|")) ? valid : absent).push(value);
    }
  }
  const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  // A true layout has brighter road strokes along its declared edges. Clamp
  // the contribution so a title/character overlay cannot dominate ranking.
  return clamp(.5 + (mean(valid) - mean(absent)) * 5.5);
}

// Empty map nodes have a dark centre and a compact light rim. This is not a
// Hough-circle replacement: it deliberately emits only anchor candidates for
// fitting one of the finite map constructions, leaving semantic classification
// to templates/OCR in a later stage.
function detectAnchorNodes(image, region) {
  const { data, width, height } = image; const candidates = [];
  const radius = Math.max(5, Math.round(width / 190)); const step = Math.max(3, Math.round(radius / 2));
  const x0 = Math.max(radius + 1, region.x); const y0 = Math.max(radius + 1, region.y); const x1 = Math.min(width - radius - 1, region.x + region.width); const y1 = Math.min(height - radius - 1, region.y + region.height);
  for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) {
    const centre = localLuminance(data, width, height, x, y);
    if (centre > .34) continue;
    const ring = [[radius, 0], [-radius, 0], [0, radius], [0, -radius]].map(([dx, dy]) => localLuminance(data, width, height, x + dx, y + dy));
    const weakest = Math.min(...ring); const contrast = ring.reduce((sum, value) => sum + value, 0) / ring.length - centre;
    if (weakest > centre + .08 && contrast > .15) candidates.push({ x, y, area: radius * radius, contrast });
  }
  candidates.sort((first, second) => second.contrast - first.contrast);
  const anchors = [];
  for (const item of candidates) {
    if (anchors.some((anchor) => Math.hypot(anchor.x - item.x, anchor.y - item.y) < radius * 2.2)) continue;
    anchors.push(item); if (anchors.length >= 70) break;
  }
  return anchors;
}

function countHoles(data, width, component) {
  const w = Math.max(1, Math.round(component.width)); const h = Math.max(1, Math.round(component.height)); if (w * h > 45000) return 0;
  const mask = new Uint8Array(w * h); for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { const index = ((Math.round(component.minY) + y) * width + Math.round(component.minX) + x) * 4; mask[y * w + x] = luminance(data[index], data[index + 1], data[index + 2]) > .72 ? 1 : 0; }
  const seen = new Uint8Array(mask.length); const queue = []; let holes = 0;
  for (let start = 0; start < mask.length; start += 1) { if (mask[start] || seen[start]) continue; seen[start] = 1; queue.length = 0; queue.push(start); let touches = false;
    for (let cursor = 0; cursor < queue.length; cursor += 1) { const current = queue[cursor]; const x = current % w; const y = Math.floor(current / w); if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches = true; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx; const ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue; const next = ny * w + nx; if (!mask[next] && !seen[next]) { seen[next] = 1; queue.push(next); } } }
    if (!touches) holes += 1;
  }
  return holes;
}

function recognizeActionPoints(image, region) {
  const components = connectedComponents(image, region, (r, g, b) => luminance(r, g, b) > .70 && saturation(r, g, b) < .42, 1)
    // At 1280x720 the anti-aliased numeral is typically 28-31 px high;
    // requiring 3.5% (25 px) after a scaled capture dropped the 29 px glyph.
    .filter((item) => item.height >= image.height * .025 && item.area > 35 && item.width < region.width * .88);
  // The action HUD also contains a large circular icon and a refresh glyph.
  // Selecting the largest white component therefore picked the icon on some
  // themes (notably 4a_9). The numeral is anchored to the left half of this
  // fixed ROI and starts below its label; use geometry first, area second.
  const digitCandidates = components.filter((item) => {
    const left = Number(item.minX ?? (item.x - item.width / 2));
    const top = Number(item.minY ?? (item.y - item.height / 2));
    return left >= region.x + region.width * .30 && left <= region.x + region.width * .82 && top >= region.y + region.height * .08 && top <= region.y + region.height * .76 && item.width >= 8 && item.width <= region.width * .38;
  });
  const digit = (digitCandidates.length ? digitCandidates : components).sort((a, b) => b.area - a.area)[0];
  if (!digit) return { value: null, confidence: confidence("unknown", 0, "行动力区域没有可分割的白色数字") };
  const ratio = digit.width / Math.max(1, digit.height); const holes = countHoles(image.data, image.width, digit);
  let leftInk = 0; let rightInk = 0; let ink = 0;
  for (let y = Math.round(digit.minY); y < Math.round(digit.minY + digit.height); y += 1) for (let x = Math.round(digit.minX); x < Math.round(digit.minX + digit.width); x += 1) {
    const index = (y * image.width + x) * 4; if (luminance(image.data[index], image.data[index + 1], image.data[index + 2]) <= .70) continue;
    ink += 1; if (x < digit.minX + digit.width / 3) leftInk += 1; if (x > digit.minX + digit.width * 2 / 3) rightInk += 1;
  }
  const leftRatio = leftInk / Math.max(1, ink); const rightRatio = rightInk / Math.max(1, ink);
  // Zone projections make the three glyphs that occur most often in the
  // BlackFlow HUD robust to glow/anti-aliasing. They are intentionally
  // conservative: ambiguous shapes are returned as unknown instead of being
  // forced into a nearby digit.  7 has a bright top bar and a sparse middle;
  // 4 has a centre crossbar and a persistent right stem; 6 has a broad lower
  // loop with no closed hole after thresholding.
  const binary = [];
  for (let y = Math.round(digit.minY); y < Math.round(digit.minY + digit.height); y += 1) {
    const row = [];
    for (let x = Math.round(digit.minX); x < Math.round(digit.minX + digit.width); x += 1) {
      const index = (y * image.width + x) * 4;
      row.push(luminance(image.data[index], image.data[index + 1], image.data[index + 2]) > .70 && saturation(image.data[index], image.data[index + 1], image.data[index + 2]) < .42 ? 1 : 0);
    }
    binary.push(row);
  }
  // Count enclosed dark islands on the same thresholded glyph.  The previous
  // full-image hole scan can leak through anti-aliased edge pixels; operating
  // on this compact binary mask correctly separates 4 (one hole) and 8 (two)
  // from the open 6/7 glyphs.
  const binaryHoles = (() => {
    const height = binary.length; const width = binary[0]?.length || 0; if (!width || !height) return 0;
    const seen = new Uint8Array(width * height); let holesFound = 0;
    for (let start = 0; start < seen.length; start += 1) {
      const sx = start % width; const sy = Math.floor(start / width); if (binary[sy][sx] || seen[start]) continue;
      const queue = [start]; seen[start] = 1; let touchesEdge = sx === 0 || sy === 0 || sx === width - 1 || sy === height - 1;
      for (let index = 0; index < queue.length; index += 1) {
        const current = queue[index]; const x = current % width; const y = Math.floor(current / width);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx; const ny = y + dy; if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue; const next = ny * width + nx; if (nx === 0 || ny === 0 || nx === width - 1 || ny === height - 1) touchesEdge = true; if (!binary[ny][nx] && !seen[next]) { seen[next] = 1; queue.push(next); } }
      }
      if (!touchesEdge) holesFound += 1;
    }
    return holesFound;
  })();
  const glyphHoles = Math.max(holes, binaryHoles);
  const zone = (from, to) => {
    let sum = 0; let count = 0;
    for (let y = Math.floor(binary.length * from); y < Math.max(Math.floor(binary.length * from) + 1, Math.floor(binary.length * to)); y += 1) for (const bit of binary[y] || []) { sum += bit; count += 1; }
    return sum / Math.max(1, count);
  };
  const topInk = zone(0, .30); const middleInk = zone(.30, .62); const lowerInk = zone(.62, 1);
  const rowPeaks = binary.map((row) => row.reduce((sum, bit) => sum + bit, 0) / Math.max(1, row.length));
  const hasCrossbar = rowPeaks.slice(Math.floor(rowPeaks.length * .42), Math.ceil(rowPeaks.length * .72)).some((value) => value > .62);
  const rightLower = binary.slice(Math.floor(binary.length * .45)).reduce((sum, row) => sum + row.slice(Math.floor(row.length * .55)).reduce((a, bit) => a + bit, 0), 0) / Math.max(1, binary.slice(Math.floor(binary.length * .45)).reduce((sum, row) => sum + Math.ceil(row.length * .45), 0));
  let value = null; let score = .28;
  if (ratio < .67 && topInk > .34 && middleInk < .27 && glyphHoles === 0) { value = 7; score = .86; }
  else if (glyphHoles === 1 && hasCrossbar && rightLower > .28) { value = 4; score = .82; }
  else if (glyphHoles >= 2 && lowerInk > .22) { value = 8; score = .84; }
  else if (ratio >= .64 && lowerInk > .22 && middleInk > .27 && topInk < .32) { value = 6; score = .78; }
  return { value, raw: digit ? { x: digit.x, y: digit.y, width: digit.width, height: digit.height, leftRatio, rightRatio } : null, candidates: value === null ? [] : [value], confidence: confidence(value === null ? "unknown" : "candidate", score, "固定行动力数字 ROI；先排除标题与刷新按钮，再以字形孔洞和左右笔画候选识别") };
}

function nodeTextForCandidate(source, nodeTexts, index, node = null) {
  const supplied = nodeTexts && typeof nodeTexts === "object" ? nodeTexts : {};
  const direct = node?.id && (supplied[node.id] || source?.ocrText?.nodes?.[node.id] || source?.nodeTexts?.[node.id]);
  if (direct) return direct;
  if (Array.isArray(supplied)) return supplied[index] || "";
  return supplied[index] || source?.ocrText?.nodes?.[index] || source?.nodeTexts?.[index] || "";
}

function enrichNodeSemantics(mapping, construction, { source, nodeTexts = {}, ocrAdapter = null, mapRegion } = {}) {
  return mapping.map((item) => {
    const expectedNode = construction.nodes.find((node) => node.id === item.nodeId);
    if (!expectedNode) return item;
    const normalized = item.coordinateSpace === "normalized" || (item.observed?.x >= -0.02 && item.observed?.x <= 1.02 && item.observed?.y >= -0.02 && item.observed?.y <= 1.02)
      ? item.observed : { x: (item.observed.x - mapRegion.x) / mapRegion.width, y: (item.observed.y - mapRegion.y) / mapRegion.height };
    const point = { x: Math.round(mapRegion.x + normalized.x * mapRegion.width), y: Math.round(mapRegion.y + normalized.y * mapRegion.height) };
    const text = nodeTexts[item.nodeId] || nodeTexts[expectedNode.id] || "";
    const label = recognizeNodeLabel(source, { ocrAdapter, node: expectedNode, text, region: { x: point.x - 70, y: point.y + 18, width: 140, height: 44 } });
    if (!label.text.trim()) return item;
    const semantic = matchNodeName(label.text);
    return { ...item, observedNode: { ...(item.observedNode || {}), type: semantic.semanticType || "unknown", semanticType: semantic.semanticType || "unknown", templateId: semantic.value || null, displayName: semantic.displayName || label.text.trim(), assetKey: semantic.assetKey || "unknown", confidence: semantic.confidence } };
  });
}

function detectArtifacts(image, region, activeRegion, artifactMatcher = null) {
  const candidates = connectedComponents(image, region, (r, g, b) => saturation(r, g, b) > .28 && luminance(r, g, b) > .20, 3).filter((item) => item.area > 110 && item.area < 6000 && item.width > 12 && item.height > 12).sort((first, second) => first.x - second.x);
  const groups = mergeNearby(candidates, 40).filter((item) => item.area > 180).slice(0, 12);
  const active = artifactMatcher?.match ? artifactMatcher.match(image.context, activeRegion) : null;
  return {
    active,
    slots: groups.map((item, index) => ({ index: index + 1, x: Math.round(item.x), y: Math.round(item.y), label: "收藏品候选", confidence: confidence("candidate", .22, "底部收藏品栏的彩色图标；不作为当前装载加工品") })),
    count: active?.templateId ? 1 : 0,
    confidence: active?.confidence || confidence("unknown", 0, "加工品模板尚未加载")
  };
}

export function emberNodesFromMatch(image, match, construction) {
  return match.mapping.map(({ nodeId, observed: point, evidence, anchorType }) => {
    const node = construction.nodes.find((item) => item.id === nodeId);
    const pitch = match.observed.pitch;
    const icon = node.type !== "final" && emberIconSemantic(image, point, pitch);
    if (icon) {
      return { ...node, semanticType: icon.semanticType, assetKey: icon.assetKey, displayName: icon.displayName,
        type: icon.semanticType, point, observed: true,
        confidence: confidence("confirmed", .82, "余径节点颜色") };
    }
    const empty = (anchorType === "empty" && evidence >= .65)
      || (node.type !== "final" && isEmberEmptyAnchor(image, point, pitch));
    if (node.type !== "final" && empty) {
      return { ...node, point, semanticType: "empty", displayName: "林间空地", observed: true,
        confidence: confidence("confirmed", Math.max(.72, evidence), "余径空地圆点") };
    }
    const semanticType = node.type === "final" ? "fate" : "unknown";
    return { ...node, point, semanticType, observed: evidence >= .45 };
  });
}

function recognizeSideConstruction(image, region, sideCatalog, floor, pitch, fullFrame, { zoomed = false } = {}) {
  const constructions = (sideCatalog?.constructions || []).filter((item) => !Number.isInteger(floor) || Number(item.floor) === floor);
  if (!constructions.length || region.width < 100 || region.height < 100) return null;
  const { width } = image;
  const nodeInk = (dim = false) => connectedComponents(image, region, (r, g, b) => {
    const teal = Math.min(g, b) - r >= (dim ? 5 : 9) && g >= b * .80 && g >= (dim ? 16 : 23);
    const purple = b - g >= (dim ? 4 : 7) && r - g >= (dim ? 4 : 6) && r >= b * .60 && b >= (dim ? 16 : 23);
    return teal || purple;
  }, 2);
  const maxNodeSpan = width * (zoomed ? .08 : .048);
  const findNodes = (ink) => mergeNearby(ink.filter((item) => {
    const aspect = item.width / item.height;
    return item.area >= 55 && item.area <= width * 3 && item.width >= 8 && item.width <= maxNodeSpan
      && item.height >= 7 && item.height <= maxNodeSpan && aspect >= .45 && aspect <= 2.7;
  }), 16).filter((item) => item.area >= 92).slice(0, 65);
  const detections = findNodes(nodeInk());
  const nearby = (first, second) => Math.hypot(first.x - second.x, first.y - second.y) < 16;
  const anchors = detectAnchorNodes(image, region).filter((anchor) => !detections.some((node) => nearby(node, anchor)));
  const points = [...detections.map((node) => ({ ...node, strength: 1 })),
    ...anchors.map((node) => ({ ...node, strength: .78, anchorType: "empty" }))];
  let topology = rankEmberGrid(image, region, constructions, points, { pitch, fullFrame });
  if (!topology[0] || topology[0].score < .61) {
    const dim = findNodes(nodeInk(true)).filter((node) => !points.some((point) => nearby(point, node)));
    const review = rankEmberGrid(image, region, constructions,
      [...points, ...dim.map((node) => ({ ...node, strength: .90 }))], { pitch, fullFrame });
    if (review[0] && review[0].score > (topology[0]?.score || 0)) topology = review;
  }
  const match = topology[0];
  const construction = match && constructions.find((item) => item.id === match.id);
  return {
    floor: match?.floor ?? floor,
    region: { ...region },
    constructionId: match && !match.ambiguous ? match.id : null,
    candidates: topology.slice(0, 3),
    nodeCount: match?.mapping.length || 0,
    nodes: match ? emberNodesFromMatch(image, match, construction) : [],
    confidence: match ? confidence(match.ambiguous ? "candidate" : "confirmed", match.score, "余径节点与道路联合匹配")
      : confidence("unknown", 0, "余径网格证据不足"),
  };
}

function hasTreeholeBackground(image, region) {
  let red = 0;
  let samples = 0;
  for (let y = region.y + 8; y < region.y + region.height; y += 24) {
    for (let x = region.x + 8; x < region.x + region.width; x += 24) {
      const offset = (y * image.width + x) * 4;
      const [r, g, b] = image.data.subarray(offset, offset + 3);
      if (r >= 23 && r > g * 1.6 && b > g * 1.25 && r > b * 1.2) red += 1;
      samples += 1;
    }
  }
  return samples > 0 && red / samples >= .38;
}

export function analyzeBlackFlowImage(source, { catalog, sideCatalog = null, treeholeCatalog = null, crop, cropMode = "auto", partialMap = false, floorText = "", mapLayer = "auto", mapFloor = null, nodeTexts = {}, ocrAdapter = null, artifactMatcher = null, nodeTemplateMatcher = null, constructionRanking = null } = {}) {
  const startedAt = performance.now();
  const focusedMapLayer = ["main", "ember", "treehole"].includes(mapLayer) ? mapLayer : "auto";
  const focusedSideMap = focusedMapLayer === "ember";
  const focusedTreehole = focusedMapLayer === "treehole";
  const rankingEvidence = focusedMapLayer === "auto" || focusedMapLayer === "main" ? constructionRanking : null;
  const normalized = normalizeFrame(source, { crop, mode: cropMode });
  const normalizationMs = performance.now() - startedAt;
  const canvas = normalized.canvas; const context = canvas.getContext("2d", { willReadFrequently: true }); const image = context.getImageData(0, 0, canvas.width, canvas.height); image.context = context;
  const frame = { width: normalized.crop.sourceWidth, height: normalized.crop.sourceHeight, analysisWidth: canvas.width, analysisHeight: canvas.height, crop: normalized.crop, contentRoi: normalized.contentRoi };
  const observation = emptyObservation(frame); Object.entries(NORMALIZED_REGIONS).forEach(([name, region]) => { observation.regions[name] = toPixels(region, canvas.width, canvas.height); });
  observation.regions.movementArtifact = toPixels(artifactConfig.activeRegion, canvas.width, canvas.height);
  const registeredMapRoi = rankingEvidence?.candidates?.[0]?.mapRoi;
  if (Array.isArray(registeredMapRoi) && registeredMapRoi.length === 4 && registeredMapRoi.every(Number.isFinite)) {
    const [x, y, width, height] = registeredMapRoi;
    if (x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= canvas.width && y + height <= canvas.height)
      observation.regions.map = { x, y, width, height };
  }
  const suppliedFloorText = floorText || source?.floorText || source?.ocrText?.floor || "";
  observation.floor = suppliedFloorText ? matchFloorTitle(suppliedFloorText, floorConfig) : recognizeFloorTitle(source, { ocrAdapter, config: floorConfig });
  // A manually selected/partial screenshot has no reliable relationship to
  // the full HUD-registered map ROI. Treat the visible content rectangle as
  // the matching frame so the construction matcher can fit translation and
  // scale from the nodes that are actually present instead of clipping the
  // right/outer columns against the normal full-screen ROI.
  if (cropMode === "manual" || partialMap === true || source?.partialMap === true) {
    const content = normalized.contentRoi;
    const insetX = Math.round(content.width * .015); const insetY = Math.round(content.height * .015);
    observation.regions.map = {
      x: content.x + insetX, y: content.y + insetY,
      width: Math.max(1, content.width - insetX * 2),
      height: Math.max(1, content.height - insetY * 2)
    };
    observation.diagnostics.partialMap = true;
  }
  if (focusedTreehole) observation.regions.map = { ...normalized.contentRoi };
  const mapRegion = observation.regions.map;
  // Dark teal/purple node art is common in BlackFlow screenshots.  Requiring
  // a bright pixel here dropped event/rest/shop icons entirely, so luminance
  // is only a weak floor and geometry remains the main noise filter.
  // Use two complementary passes. Bright saturated icons are easy to find,
  // while dark teal/purple and anti-aliased edges need a lower saturation
  // threshold. Merging the passes preserves recall without duplicating ROIs.
  const vividComponents = connectedComponents(image, mapRegion, (r, g, b) => saturation(r, g, b) > .30 && luminance(r, g, b) > .07, 2);
  const darkComponents = connectedComponents(image, mapRegion, (r, g, b) => saturation(r, g, b) > .18 && luminance(r, g, b) > .16, 3);
  const semanticConflicts = [];
  const colorComponents = [...vividComponents, ...darkComponents]
    // Map icons are compact, approximately square connected regions.  Large
    // background wisps and long road segments have a very low fill ratio or a
    // strongly elongated bounding box; admitting them was the main source of
    // false node anchors and wrong finite-construction rankings.
    .filter((item) => {
      const boxArea = Math.max(1, item.width * item.height);
      const fill = item.area / boxArea;
      const aspect = item.width / Math.max(1, item.height);
      const ringContrast = iconRingContrast(image, item);
      return item.area >= 72 && item.area <= 9000
        && item.width >= 12 && item.height >= 12
        && item.width < canvas.width * .115 && item.height < canvas.height * .14
        && fill >= .16 && aspect >= .42 && aspect <= 2.4
        // A node icon normally has a luminous rim around a darker centre.
        // Permit very saturated centres as a fallback for boss artwork, but
        // reject broad background texture without radial contrast.
        && (ringContrast > .025 || saturationAt(image, item) > .58);
    });
  const coloredNodes = mergeNearby(colorComponents, Math.max(24, canvas.width * .022))
    .filter((item) => item.area >= 90).slice(0, 120).map((item, index) => {
    const semantic = classifyNodeColor(image.data, image.width, image.height, item.parts[0]);
    const ocr = matchNodeName(nodeTextForCandidate(source, nodeTexts, index, item));
    const iconEvidence = semantic.value ? semantic : { ...semantic, semanticType: semantic.semanticType || "unknown" };
    // The fixed-grid result must remain usable on live/partial frames. When
    // OCR and icon evidence disagree, fuseNodeEvidence keeps the stronger
    // candidate instead of manufacturing a “待人工确认” node.
    const fused = fuseNodeEvidence({ ocr, icon: iconEvidence, rejectOnConflict: false });
    if (fused.conflict) semanticConflicts.push({ candidateId: `color-${index + 1}`, ocr: ocr.displayName || ocr.text || null, icon: semantic.displayName || null, retained: fused.displayName || fused.semanticType || "unknown", evidence: fused.evidence });
    const resolvedType = fused.semanticType || "unknown";
    const resolvedConfidence = fused.confidence || confidence("candidate", clamp(.22 + Math.min(item.area, 2500) / 5000 + (semantic.value ? .08 : 0)), semantic.value ? "颜色模板候选；可用中文节点名称复核" : "颜色与尺寸候选，未命中节点模板");
    return { id: `color-${index + 1}`, x: Math.round(item.x), y: Math.round(item.y), area: item.area, width: item.width, height: item.height, roi: nodeRoi(item, image), type: resolvedType, semanticType: resolvedType, templateId: fused.value || null, displayName: fused.displayName || ocr.text?.trim() || "未知彩色节点", confidence: resolvedConfidence, evidence: fused.evidence };
  });
  const anchorNodes = detectAnchorNodes(image, mapRegion).filter((anchor) => !coloredNodes.some((node) => Math.hypot(node.x - anchor.x, node.y - anchor.y) < 30)).map((anchor, index) => ({ id: `anchor-${index + 1}`, x: Math.round(anchor.x), y: Math.round(anchor.y), type: "empty", semanticType: "empty", templateId: "empty", displayName: "林间空地", confidence: confidence("candidate", clamp(.16 + anchor.contrast * .5), "暗中心与亮边缘的圆点候选，等待固定构造网格验证") }));
  const detectedNodes = [...coloredNodes, ...anchorNodes].slice(0, 140);
  observation.nodes = detectedNodes;
  observation.diagnostics.nodeCandidates = detectedNodes;
  observation.diagnostics.coloredNodeCount = coloredNodes.length;
  observation.diagnostics.coloredRois = coloredNodes.map((node) => ({ id: node.id, ...node.roi }));
  observation.diagnostics.semanticConflicts = semanticConflicts;
  observation.diagnostics.anchorNodeCount = anchorNodes.length;
  const playerComponents = connectedComponents(image, mapRegion, (r, g, b) => luminance(r, g, b) > .84 && saturation(r, g, b) < .28, 2).filter((item) => item.area > 45 && item.area < 3400 && item.height > 10 && item.height < canvas.height * .15 && item.width < canvas.width * .10).map((item) => {
    const nearestDistance = detectedNodes.length ? Math.min(...detectedNodes.map((node) => Math.hypot(node.x - item.x, node.y - item.y))) : Infinity;
    const aspect = item.height / Math.max(1, item.width);
    const playerScore = item.height * Math.sqrt(item.area) * (1 + Math.min(2.5, aspect) * .16) / (1 + nearestDistance / 28);
    return { ...item, nearestDistance, playerScore };
  }).filter((item) => item.nearestDistance <= 90);
  const playerCandidate = playerComponents.sort((a, b) => b.playerScore - a.playerScore)[0];
  if (playerCandidate) { const nearest = detectedNodes.slice().sort((a, b) => Math.hypot(a.x - playerCandidate.x, a.y - playerCandidate.y) - Math.hypot(b.x - playerCandidate.x, b.y - playerCandidate.y))[0]; observation.player = { point: { x: Math.round(playerCandidate.x), y: Math.round(playerCandidate.y) }, nearestNode: nearest ? { id: nearest.id, distance: Math.round(Math.hypot(nearest.x - playerCandidate.x, nearest.y - playerCandidate.y)) } : null, confidence: confidence("candidate", .34, "由高亮人形/射线的白色区域估计；需要连续帧稳定") }; observation.diagnostics.playerCandidates = playerComponents.slice(0, 5); }
  const actionText = recognizeActionPointsText(source, { ocrAdapter });
  observation.actionPoints = actionText.value === null ? recognizeActionPoints(image, observation.regions.actionDigit) : { value: actionText.value, rawText: actionText.text, candidates: [actionText.value], confidence: confidence("confirmed", .96, "固定行动力 ROI 的 OCR 白名单命中") };
  observation.artifacts = detectArtifacts(image, observation.regions.artifacts, observation.regions.movementArtifact, artifactMatcher);
  const recognizedFloor = Number(observation.floor?.value);
  const selectedMapFloor = Number.isInteger(Number(mapFloor)) && Number(mapFloor) > 0 ? Number(mapFloor) : null;
  if (selectedMapFloor && focusedMapLayer !== "auto") {
    const selected = catalog?.floors?.find((item) => Number(item.id) === selectedMapFloor);
    observation.floor = { value: selectedMapFloor, roman: selected?.roman || "", name: selected?.name || "", confidence: confidence("confirmed", .98, "使用当前选定楼层限制地图图层候选"), source: "selected-map-layer" };
  }
  const layerFloor = selectedMapFloor || (recognizedFloor > 0 ? recognizedFloor : null);
  const floorConstructions = Number.isInteger(layerFloor)
    ? catalog?.constructions?.filter((construction) => construction.floor === layerFloor)
    : catalog?.constructions;
  const rankingCatalog = focusedSideMap || focusedTreehole
    ? { ...catalog, constructions: [] }
    : floorConstructions?.length ? { ...catalog, constructions: floorConstructions } : catalog;
  // Construction identity should be inferred from painted icon evidence.
  // Empty-node anchors are intentionally excluded here: they are generated by
  // a generic rim detector and are useful only after a finite grid has been
  // selected. Including them made layouts with many empty cells look alike and
  // consistently biased the rank toward the densest construction.
  // Construction identity uses a different evidence channel from node
  // semantics.  The detector's colored components are sparse and can be
  // shifted by glow/labels; inspect every fixed grid cell as a layout
  // occupancy signal so neighbouring constructions with the same envelope
  // (for example 3c/3f/3j or 4a/4i) are ranked by the actual screenshot
  // texture as well as component geometry.
  // Semantics are intentionally inferred only from painted coloured icons,
  // but construction geometry also needs the dark empty-node anchors.  Wide
  // 5x10 maps otherwise lose most outer-column evidence and can be fitted by
  // a smaller central grid. Anchors remain geometry-only: they never supply
  // a semantic label or template result.
  // Rank from painted node centers only. Empty-node anchors are used after
  // selection to complete the finite grid; their generic rim detector is too
  // noisy to identify the construction family reliably.
  let ranked = Array.isArray(rankingEvidence?.candidates) && rankingEvidence.candidates.length
    ? rankingEvidence.candidates.map((item) => ({
      ...item,
      mapping: [],
      jointScore: Number(item.score || 0),
      subScores: {
        node: Number(item.nodeScore || 0),
        road: Number(item.roadScore || 0),
        roadPresence: Number(item.roadPresence || 0),
        colorSeparation: Number(item.colorSeparation || 0)
      },
      externalEvidence: rankingEvidence.algorithm || "external construction ranking"
    }))
    : rankConstructions(rankingCatalog, coloredNodes, mapRegion, {
    // Keep a wider geometry shortlist for the independent template pass.
    // Similar layouts can differ only by one special/Boss cell, and the
    // correct candidate may initially rank fourth or fifth on colour alone.
    limit: typeof nodeTemplateMatcher?.constructionHint === "function" ? Infinity : 8,
    validMaskScore: (construction) => constructionVisualScore(image, construction, mapRegion, coloredNodes),
    edgeVisualScore: (construction, fingerprint) => constructionEdgeVisualScore(image, construction, fingerprint, mapRegion)
    });
  if (typeof nodeTemplateMatcher?.constructionHint === "function" && ranked.length) {
    // Keep the expensive special-template pass bounded to the geometric
    // shortlist. This preserves the independent construction evidence while
    // keeping interactive recognition responsive.
    const shortlist = ranked.map((item) => catalog?.constructions?.find((candidate) => candidate.id === item.id)).filter(Boolean);
    // Pass the measured coloured node centres into the template adapter.  The
    // MAA seed grid is registered in the normalized frame, while screenshots
    // can have a small viewport translation; adapters use these observations
    // to estimate that residual before sampling special-node templates.
    const hints = nodeTemplateMatcher.constructionHint(image, shortlist, mapRegion, coloredNodes) || new Map();
    const specialScores = shortlist.map((construction) => {
      const record = hints.get(construction.id) || {};
      return { id: construction.id, floor: construction.floor, rows: construction.rows, columns: construction.columns, score: Number(record.special?.score || 0) };
    });
    ranked = ranked.map((item) => {
      const hintRecord = hints.get(item.id) || {};
      const hint = hintRecord.reliable ? Number(hintRecord.score || 0) : null;
      const specialScore = Number(hintRecord.special?.score || 0);
      const specialHits = Number(hintRecord.special?.hits || 0);
      const itemShape = shortlist.find((candidate) => candidate.id === item.id);
      const shapePeers = specialScores.filter((candidate) => candidate.id !== item.id && candidate.rows === itemShape?.rows && candidate.columns === itemShape?.columns);
      const competingSpecial = shapePeers.map((candidate) => candidate.score);
      const nextSpecial = competingSpecial.length ? Math.max(...competingSpecial) : 0;
      // Sparse final/boss cells are useful only when a real template hit is
      // present and clearly stronger than the same probe on other layouts.
      const lowPeerSpecial = shapePeers.some((candidate) => candidate.score < .12);
      const specialReliable = shapePeers.length > 0 && lowPeerSpecial && specialHits > 0 && specialScore >= .22;
      const specialBoost = specialReliable ? Math.min(.14, specialScore * .42) : 0;
      const jointScore = (hint !== null ? combineConstructionScores(item.score, hint) : item.score) + specialBoost;
      return {
        ...item,
        rawScore: item.score,
        templateGeometryEvidence: hint === null ? null : Math.max(0, Math.min(1, hint)),
        templateGeometryHits: Number(hintRecord.hits || 0),
        specialTemplateScore: Number(hintRecord.special?.score || 0),
        specialTemplateHits: Number(hintRecord.special?.hits || 0),
        specialTemplateShift: hintRecord.special?.shift || null,
        templateGeometryReliable: Boolean(hintRecord.reliable || specialReliable),
        specialTemplateReliable: specialReliable,
        jointScore,
        score: jointScore
      };
    }).sort((a, b) => b.jointScore - a.jointScore);
    const best = ranked[0];
    const runnerUp = ranked[1];
    const margin = best ? best.jointScore - (runnerUp?.jointScore || 0) : 0;
    ranked = ranked.map((item, index) => ({
      ...item,
      margin: index === 0 ? margin : item.jointScore - (ranked[index + 1]?.jointScore || 0),
      marginFromBest: best ? best.jointScore - item.jointScore : 0,
      ambiguous: index === 0 ? (!best || best.jointScore < .50 || margin < .035) : false
    })).slice(0, 3);
  }
  if (ranked.length > 3) ranked = ranked.slice(0, 3);
  if (rankingEvidence && ranked[0] && !ranked[0].ambiguous && !ranked[0].floorConflict) {
    const inferredFloor = catalog?.floors?.find((item) => Number(item.id) === Number(ranked[0].floor));
    if (inferredFloor) {
      observation.floor = {
        value: Number(inferredFloor.id), roman: inferredFloor.roman, name: inferredFloor.name,
        confidence: confidence("confirmed", Math.min(.98, .72 + Number(ranked[0].margin || 0)),
          "由固定网格 Canny 道路与节点占用构造候选确定"),
        source: "native-construction-ranking"
      };
    }
  }
  // Attach OCR/template semantics to the grid mapping before it reaches the
  // UI.  The fixed construction remains the source of coordinates; labels are
  // merely overlaid on the nearest mapped cell.
  ranked = ranked.map((item, index) => {
    const construction = catalog?.constructions?.find((candidate) => candidate.id === item.id);
    const mapping = construction ? enrichNodeSemantics(item.mapping, construction, { source, nodeTexts, ocrAdapter, mapRegion }) : item.mapping;
    if (rankingEvidence && !item.ambiguous && !item.floorConflict) {
      const confirmed = index === 0 && item.score >= .82 && item.margin >= .075;
      return { ...item, mapping, confidence: confidence(confirmed ? "confirmed" : "candidate",
        confirmed ? item.score : item.score * .65, "原生固定网格节点与道路拓扑联合评分") };
    }
    return { ...item, mapping, confidence: confidence(!item.ambiguous && item.score > .72 ? "candidate" : "unknown", item.score * .65, item.ambiguous ? `构造候选分差不足（${Math.round((item.margin || 0) * 1000) / 10}%），等待 OCR/连续帧复核` : (item.semanticEvidence ? `几何、节点语义与固定构造联合评分（语义 ${Math.round(item.semanticEvidence.score * 100)}%）` : "仅用节点候选空间排名；必须人工确认构造")) };
  });
  if (ranked[0]) {
    // The finite construction catalog is the geometry source of truth. Expand
    // the best candidate before ORB so every real cell receives one stable ROI
    // and template results can be written back to formal node IDs.
    const construction = catalog?.constructions?.find((item) => item.id === ranked[0].id);
    if (construction) {
      const expanded = expandFixedGridObservation(construction, ranked[0], detectedNodes, mapRegion);
      const textEnrichedNodes = expanded.nodes.map((node) => {
        const text = nodeTexts?.[node.id];
        if (!String(text || "").trim()) return node;
        const semantic = matchNodeName(String(text));
        return {
          ...node,
          type: semantic.semanticType || "unknown",
          semanticType: semantic.semanticType || "unknown",
          templateId: semantic.value || null,
          displayName: semantic.displayName || String(text).trim(),
          assetKey: semantic.assetKey || node.assetKey,
          assetKeySource: "native-node-ocr",
          confidence: semantic.confidence
        };
      });
      const candidate = { ...ranked[0], mapping: expanded.mapping, grid: textEnrichedNodes };
      ranked = [candidate, ...ranked.slice(1)];
      observation.nodes = textEnrichedNodes;
      // Optional icon-template evidence is injected after geometry is fixed,
      // so every valid cell receives the same ROI.  The matcher is a pure
      // pixel function supplied by browser/desktop/test adapters and cannot
      // access filenames, annotations or persistent state.
      if (typeof nodeTemplateMatcher === "function") {
        observation.nodes = observation.nodes.map((node) => {
          // Empty/inferred cells have no painted evidence; running a full
          // template sweep on them only adds false positives and latency.
          const match = node.observed ? nodeTemplateMatcher(image, node.roi, node) : null;
          if (!match) return node;
          return { ...node, templateId: match.templateId || node.templateId, assetKey: match.assetKey || node.assetKey, displayName: match.displayName || node.displayName, semanticType: match.semanticType || node.semanticType, type: match.semanticType || node.type, confidence: match.confidence || node.confidence, evidence: "icon-template" };
        });
        observation.map.nodes = observation.nodes;
      }
      observation.diagnostics.nodeCandidates = expanded.nodes;
      observation.edges = construction.edges.map(([from, to]) => [from, to]);
      observation.map = {
        floor: construction.floor,
        constructionId: construction.id,
        nodes: expanded.nodes,
        edges: observation.edges,
        transform: expanded.transform,
        confidence: candidate.confidence
      };
      if (observation.player?.point) {
        const nearest = expanded.nodes.map((node) => ({
          node,
          distance: Math.hypot(node.point.x - observation.player.point.x, node.point.y - observation.player.point.y)
        })).sort((first, second) => first.distance - second.distance)[0];
        if (nearest) {
          observation.player.nearestNode = { id: nearest.node.id, distance: Math.round(nearest.distance) };
          observation.currentNode = nearest.node.id;
        }
      }
    }
  }
  observation.constructionCandidates = ranked;
  const inferredConstructionFloor = focusedSideMap || focusedTreehole ? null : resolveObservationFloor({
    map: observation.map,
    constructionCandidates: rankingEvidence?.candidates || observation.constructionCandidates,
  });
  const sideFloor = resolveObservationFloor({ floor: observation.floor, map: observation.map,
    constructionCandidates: rankingEvidence?.candidates || observation.constructionCandidates }) || inferredConstructionFloor;
  const mainRegistration = rankingEvidence?.candidates?.[0];
  const [originX, , horizontalPitch] = mainRegistration?.gridSeed || [];
  const content = normalized.contentRoi;
  const contentRight = content.x + content.width;
  const sideLeft = Math.round(originX + (mainRegistration?.columns + .25) * horizontalPitch);
  const registeredSide = !mainRegistration?.ambiguous && horizontalPitch > 0
    && sideLeft >= content.x && contentRight - sideLeft >= horizontalPitch * 2
    ? { ...content, x: sideLeft, width: contentRight - sideLeft }
    : null;
  const fullFrameSideRegion = sideMapRecognitionRegion({
    width: canvas.width, height: canvas.height, contentRoi: content,
    cropMode, partialMap, sourcePartialMap: source?.partialMap === true,
  });
  const sideOnlyCapture = focusedSideMap && (partialMap || source?.partialMap === true);
  // In a combined screenshot, locate Ember only from a registered main-grid
  // boundary. The fixed right-side fallback also covers the outer columns of
  // wide main maps, which can then be mis-ranked as a compact Ember layout.
  const sideRegion = focusedTreehole ? null : sideOnlyCapture ? content
    : registeredSide || (focusedSideMap ? fullFrameSideRegion || content : null);
  observation.regions.sideMap = sideRegion;
  const emberFloor = focusedSideMap ? layerFloor : sideFloor;
  const emptySideMap = { floor: emberFloor, constructionId: null, candidates: [], nodeCount: 0, confidence: confidence("unknown", 0, "余径构造证据不足") };
  observation.sideMap = (sideRegion && recognizeSideConstruction(
    image, sideRegion, sideCatalog, emberFloor, registeredSide && horizontalPitch, !sideOnlyCapture && Boolean(registeredSide || fullFrameSideRegion),
  )) || emptySideMap;
  if (focusedSideMap && fullFrameSideRegion && (observation.sideMap.candidates[0]?.score || 0) < .61) {
    // A zoomed-in viewport can bring the island to the centre of the frame.
    const left = Math.round(content.x + content.width * .37);
    const widerRegion = { ...fullFrameSideRegion, x: left, width: fullFrameSideRegion.x + fullFrameSideRegion.width - left };
    const zoomed = recognizeSideConstruction(image, widerRegion, sideCatalog, emberFloor, null, true, { zoomed: true });
    if (zoomed?.confidence.value >= .69 && zoomed.confidence.value - observation.sideMap.confidence.value >= .14) {
      observation.sideMap = zoomed;
      observation.regions.sideMap = widerRegion;
    }
  }
  const normalizedTreeholeCatalog = treeholeCatalog?.constructions?.length
    ? treeholeCatalog
    : treeholeCatalog?.templates?.length ? normalizeTreeholeCatalog(treeholeCatalog) : null;
  const treeholeScene = normalizedTreeholeCatalog && !focusedSideMap
    && (focusedTreehole || ((!mainRegistration || mainRegistration.ambiguous || mainRegistration.score < .78)
      && hasTreeholeBackground(image, content)));
  if (focusedSideMap) {
    observation.nodes = observation.sideMap.nodes || [];
    observation.player = { point: null, nearestNode: null, confidence: confidence("unknown", 0, "余径玩家位置待专用模板确认") };
  }
  observation.treehole = treeholeScene
    ? recognizeTreeholeConstruction(image, content, normalizedTreeholeCatalog, layerFloor, detectedNodes)
    : { floor: sideFloor, constructionId: null, candidates: [], nodeCount: 0, active: false, confidence: confidence("unknown", 0, "树洞构造目录尚未加载") };
  if (treeholeScene) {
    observation.regions.treehole = { ...content };
    const tree = normalizedTreeholeCatalog.constructions.find((item) => item.id === observation.treehole.constructionId);
    observation.nodes = treeholeObservationNodes(tree, observation.treehole.candidates[0], content, detectedNodes);
    observation.edges = (tree?.edges || []).filter(([from, to]) =>
      observation.nodes.some((node) => node.id === from) && observation.nodes.some((node) => node.id === to));
    observation.treehole.nodeCount = observation.nodes.length || observation.treehole.nodeCount;
    ranked = [];
    observation.constructionCandidates = [];
    observation.map = emptyObservation(frame).map;
    observation.map = { ...observation.map, floor: observation.treehole.floor, constructionId: tree?.id || null,
      nodes: observation.nodes, edges: observation.edges, confidence: observation.treehole.confidence };
  }
  if (!observation.edges.length && observation.constructionCandidates[0]) {
    const top = catalog?.constructions?.find((item) => item.id === observation.constructionCandidates[0].id);
    if (top) observation.edges = top.edges.map(([from, to]) => [from, to]);
  }
  observation.currentNode = observation.player?.nearestNode?.id || null;
  observation.mapLayer = treeholeScene ? "treehole" : focusedMapLayer;
  if (!observation.map.constructionId) {
    const top = observation.constructionCandidates[0];
    observation.map = { floor: observation.floor.value, constructionId: top?.id || null, nodes: observation.nodes, edges: observation.edges, transform: top?.transform || null, confidence: top?.confidence || confidence("unknown", 0, "地图构造尚未确定") };
  }
  // Once the finite construction is known, expose a stable ROI for every
  // valid node separately. Keep `coloredRois` as the detector's raw painted
  // bounds; conflating the two made every diagnostic box appear offset from
  // the actual colored icon.
  observation.diagnostics.gridRois = observation.nodes
    .filter((node) => node.roi)
    .map((node) => ({ id: node.id, ...node.roi, source: node.roi.source || "fixed-grid" }));
  if (normalized.crop.mode === "auto" && (frame.width / frame.height < 1.74 || frame.width / frame.height > 1.82)) observation.diagnostics.warnings.push("已自动裁为 16:9 游戏区域；直播画面请使用手动框选复核。");
  if (!observation.floor.value) observation.diagnostics.warnings.push("楼层标题未识别：已配置顶部标题区域与中文白名单；请在桌面版启用 OCR 适配器或调整游戏区域裁切。");
  if (coloredNodes.length < 4) observation.diagnostics.warnings.push(`彩色图标候选偏少（${coloredNodes.length} 个）：可能是游戏区域裁切、缩放、遮挡或节点颜色不明显；这不代表地图没有节点，空地锚点会另行统计。`);
  if (detectedNodes.length < 4) observation.diagnostics.warnings.push("节点候选总数过少；空地节点与道路拓扑尚未稳定识别。");
  observation.diagnostics.warnings.push("当前版本不读取游戏输入，也不会向窗口发送控制操作。");
  observation.diagnostics.timing = {
    engine: "canvas-fallback",
    normalizationMs: Math.round(normalizationMs * 100) / 100,
    heuristicMs: Math.round((performance.now() - startedAt - normalizationMs) * 100) / 100,
    templateMatchMs: 0,
    totalMs: Math.round((performance.now() - startedAt) * 100) / 100
  };
  observation.diagnostics.pipeline = describeRecognitionPipeline();
  return observation;
}
