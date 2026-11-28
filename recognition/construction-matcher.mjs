import { clamp } from "./contracts.mjs";

function average(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function normalizedPoint(node, region) {
  return {
    x: (node.x - region.x) / Math.max(1, region.width),
    y: (node.y - region.y) / Math.max(1, region.height)
  };
}

function expectedPoint(node, construction, mapRegion = null) {
  const seeds = {
    "3x5": [438, 242, 101, 101], "4x5": [438, 194, 101, 101],
    "5x7": [337.5, 144, 100.75, 101], "5x8": [286.75, 145, 100.75, 99.5],
    "5x6": [387, 145, 101, 100], "5x9": [236, 145, 100.75, 100],
    "5x10": [121, 141, 100.75, 100.25]
  };
  const seed = seeds[`${construction.rows}x${construction.columns}`];
  // The normalized game canvas is 1280 px wide and its map ROI is about
  // 870 px.  The previous >900 guard silently disabled MAA's fixed seeds on
  // the normal canvas, making 5x7/5x8 layouts indistinguishable.  Use the
  // seeds whenever the map ROI is large enough to represent the registered
  // 1280x720 frame.
  if (seed && mapRegion && mapRegion.width >= 700 && mapRegion.height >= 420 && mapRegion.x >= 70 && mapRegion.x <= 260 && mapRegion.y >= 90 && mapRegion.y <= 150) {
    // Seeds already live in the normalized 1280x720 coordinate system. They
    // must not be re-scaled from the current map ROI: wider recognition crops
    // are used specifically to preserve the 5x10 outer columns.
    const absoluteX = seed[0] + (node.column - 1) * seed[2];
    const absoluteY = seed[1] + (node.row - 1) * seed[3];
    return { x: (absoluteX - mapRegion.x) / mapRegion.width, y: (absoluteY - mapRegion.y) / mapRegion.height };
  }
  return {
    x: construction.columns <= 1 ? .5 : (node.column - 1) / (construction.columns - 1),
    y: construction.rows <= 1 ? .5 : (node.row - 1) / (construction.rows - 1)
  };
}

function seedGeometry(construction) {
  const seeds = {
    "3x5": [438, 242, 101, 101], "4x5": [438, 194, 101, 101],
    "5x7": [337.5, 144, 100.75, 101], "5x8": [286.75, 145, 100.75, 99.5],
    "5x6": [387, 145, 101, 100], "5x9": [236, 145, 100.75, 100],
    "5x10": [121, 141, 100.75, 100.25]
  };
  return seeds[`${construction.rows}x${construction.columns}`] || null;
}

function distance(first, second) { return Math.hypot(first.x - second.x, first.y - second.y); }

function median(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

// Fixed MAA grid seeds are expressed in the 1280x720 game canvas. Window
// title bars and auto-crops can shift the effective canvas by a few pixels.
// Estimate that translation from the observed coloured centres for each
// candidate, then use the *same* transform for matching and occupancy.
// This is a compact RANSAC-style consensus: every possible point/cell pairing
// votes for an offset and the densest inlier set wins. It cannot access sample
// names, annotations or retained observations.
function estimateSeedShift(construction, observed, mapRegion) {
  const seed = seedGeometry(construction);
  const fixedFrame = seed && mapRegion && mapRegion.width >= 700 && mapRegion.height >= 420 && mapRegion.x >= 70 && mapRegion.x <= 260 && mapRegion.y >= 90 && mapRegion.y <= 150;
  if (!fixedFrame || !observed?.length) return { x: 0, y: 0, inliers: 0 };
  const expected = construction.nodes.map((node) => ({
    x: (seed[0] + (node.column - 1) * seed[2] - mapRegion.x) / mapRegion.width,
    y: (seed[1] + (node.row - 1) * seed[3] - mapRegion.y) / mapRegion.height
  }));
  const votes = [];
  for (const point of observed) for (const cell of expected) {
    const dx = point.x - cell.x; const dy = point.y - cell.y;
    // A map capture should need a small correction only. Reject pairings that
    // represent another row/column rather than viewport displacement.
    if (Math.abs(dx) <= .085 && Math.abs(dy) <= .085) votes.push({ x: dx, y: dy });
  }
  if (!votes.length) return { x: 0, y: 0, inliers: 0 };
  let best = { x: 0, y: 0, inliers: [] };
  for (const vote of votes) {
    const inliers = votes.filter((candidate) => Math.abs(candidate.x - vote.x) <= .017 && Math.abs(candidate.y - vote.y) <= .017);
    if (inliers.length > best.inliers.length) best = { x: vote.x, y: vote.y, inliers };
  }
  return { x: median(best.inliers.map((item) => item.x)), y: median(best.inliers.map((item) => item.y)), inliers: best.inliers.length };
}

function nearestGridIndex(value, size) {
  if (size <= 1) return 0;
  return Math.max(0, Math.min(size - 1, Math.round(value * (size - 1))));
}

function gridCoordinate(construction, point, mapRegion, shift = { x: 0, y: 0 }) {
  const seed = seedGeometry(construction);
  const fixedFrame = seed && mapRegion && mapRegion.width >= 700 && mapRegion.height >= 420 && mapRegion.x >= 70 && mapRegion.x <= 260 && mapRegion.y >= 90 && mapRegion.y <= 150;
  if (fixedFrame) {
    const originX = (seed[0] - mapRegion.x) / mapRegion.width + shift.x;
    const originY = (seed[1] - mapRegion.y) / mapRegion.height + shift.y;
    return {
      row: Math.max(1, Math.min(construction.rows, Math.round((point.y - originY) / (seed[3] / mapRegion.height)) + 1)),
      column: Math.max(1, Math.min(construction.columns, Math.round((point.x - originX) / (seed[2] / mapRegion.width)) + 1))
    };
  }
  return {
    row: nearestGridIndex(point.y - shift.y, construction.rows) + 1,
    column: nearestGridIndex(point.x - shift.x, construction.columns) + 1
  };
}

function rowColumnPatternScore(construction, mapping) {
  if (!mapping.length) return 0;
  const observedRows = Array.from({ length: construction.rows }, () => 0);
  const expectedRows = Array.from({ length: construction.rows }, () => 0);
  const observedColumns = Array.from({ length: construction.rows }, () => new Set());
  const expectedColumns = Array.from({ length: construction.rows }, () => new Set());
  construction.nodes.forEach((node) => {
    expectedRows[node.row - 1] += 1;
    expectedColumns[node.row - 1].add(node.column);
  });
  mapping.forEach((item) => {
    const expected = construction.nodes.find((node) => node.id === item.nodeId);
    if (!expected) return;
    // Count the painted points by their measured position, not by the node
    // they happened to be greedily mapped to. This makes row occupancy a
    // genuine geometric signal and prevents a wrong construction from
    // validating itself through its own mapping.
    const measured = item.observed || { x: 0, y: 0 };
    const coordinate = gridCoordinate(construction, measured, measured.mapRegion, item.shift);
    observedRows[coordinate.row - 1] += 1;
    observedColumns[coordinate.row - 1].add(coordinate.column);
  });
  const rowScore = average(expectedRows.map((expected, index) => {
    const observed = observedRows[index];
    return 1 - Math.min(1, Math.abs(expected - observed) / Math.max(3, expected));
  }));
  const columnScore = average(expectedColumns.map((expected, index) => {
    if (!expected.size) return 1;
    const overlap = [...observedColumns[index]].filter((column) => expected.has(column)).length;
    const extras = [...observedColumns[index]].filter((column) => !expected.has(column)).length;
    return Math.max(0, (overlap - extras * .5) / expected.size);
  }));
  return rowScore * .62 + columnScore * .38;
}

function observedRowPatternScore(construction, observed, mapRegion) {
  if (!observed.length) return 0;
  const rows = Array.from({ length: construction.rows }, () => []);
  const normalizedObserved = observed.map((point) => Object.assign(normalizedPoint(point, mapRegion), { node: point }));
  const shift = estimateSeedShift(construction, normalizedObserved, mapRegion);
  for (const point of observed) {
    const normalized = normalizedPoint(point, mapRegion);
    const coordinate = gridCoordinate(construction, normalized, mapRegion, shift);
    rows[coordinate.row - 1].push(normalized.x - shift.x);
  }
  const expectedRows = Array.from({ length: construction.rows }, () => []);
  construction.nodes.forEach((node) => expectedRows[node.row - 1].push((node.column - 1) / Math.max(1, construction.columns - 1)));
  let score = 0;
  rows.forEach((values, row) => {
    const expected = expectedRows[row];
    const countScore = expected.length
      ? Math.max(0, 1 - Math.max(0, values.length - expected.length) / expected.length - Math.max(0, expected.length - values.length) / (expected.length * 2))
      : (values.length ? 0 : 1);
    if (!values.length || !expected.length) { score += countScore; return; }
    values.sort((a, b) => a - b);
    const fitted = values.map((value) => Math.max(0, Math.min(1, (value - Math.min(...values)) / Math.max(.001, Math.max(...values) - Math.min(...values)))));
    const target = expected.map((value) => (value - Math.min(...expected)) / Math.max(.001, Math.max(...expected) - Math.min(...expected)));
    const positional = average(fitted.map((value) => Math.min(...target.map((candidate) => Math.abs(candidate - value)))));
    score += countScore * .65 + Math.max(0, 1 - positional * 3.5) * .35;
  });
  return score / construction.rows;
}

function semanticTypeMatches(observedType, expectedType) {
  if (!observedType || observedType === "unknown") return null;
  if (observedType === expectedType) return true;
  if (observedType === "emergency" && expectedType === "battle") return true;
  if (observedType === "portal" || observedType === "event" || observedType === "shop") return expectedType === "empty";
  return false;
}

function matchFingerprint(construction, observed, mapRegion = null) {
  const baseGrid = [];
  for (let row = 1; row <= construction.rows; row += 1) for (let column = 1; column <= construction.columns; column += 1) {
    baseGrid.push({ row, column, point: expectedPoint({ row, column }, construction, mapRegion) });
  }
  // Estimate the screenshot's small translation before assigning semantics.
  // Window captures often retain a title-bar offset (15–25 px) while MAA's
  // registered seeds assume the game viewport starts at y=0. A robust median
  // over nearest full-grid cells corrects this without trusting filenames or
  // annotations and rejects isolated HUD components as outliers.
  const offsets = observed.map((item) => {
    const nearest = baseGrid.slice().sort((a, b) => distance(item, a.point) - distance(item, b.point))[0];
    return nearest ? { x: item.x - nearest.point.x, y: item.y - nearest.point.y, d: distance(item, nearest.point) } : null;
  }).filter((item) => item && item.d < .16);
  const medianValue = (values) => { if (!values.length) return 0; const sorted = values.slice().sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
  const consensusShift = estimateSeedShift(construction, observed, mapRegion);
  const shift = consensusShift.inliers >= 3
    ? { x: consensusShift.x, y: consensusShift.y }
    : { x: medianValue(offsets.map((item) => item.x)), y: medianValue(offsets.map((item) => item.y)) };
  const expected = construction.nodes.map((node) => ({ node, point: { x: expectedPoint(node, construction, mapRegion).x + shift.x, y: expectedPoint(node, construction, mapRegion).y + shift.y } }));
  const tolerance = Math.max(.075, 1.15 / Math.max(construction.rows, construction.columns));
  const mapping = [];
  let distanceTotal = 0;
  const used = new Set();
  const ordered = observed.map((point, index) => ({ point, index })).sort((first, second) => {
    const firstDistance = Math.min(...expected.map((candidate) => distance(first.point, candidate.point)));
    const secondDistance = Math.min(...expected.map((candidate) => distance(second.point, candidate.point)));
    return firstDistance - secondDistance;
  });
  for (const item of ordered) {
    const closest = expected.map((candidate) => ({ ...candidate, distance: distance(item.point, candidate.point) }))
      .filter((candidate) => !used.has(candidate.node.id)).sort((a, b) => a.distance - b.distance)[0];
    if (!closest || closest.distance > tolerance) continue;
    used.add(closest.node.id);
    mapping.push({ observed: { ...item.point, mapRegion }, nodeId: closest.node.id, distance: closest.distance, observedNode: item.node, shift });
    distanceTotal += closest.distance;
  }
  const matched = mapping.length;
  const coverage = matched / Math.max(1, observed.length);
  const occupancy = matched / Math.max(1, construction.nodes.length);
  const positionalScore = matched ? 1 - Math.min(1, (distanceTotal / matched) / tolerance) : 0;
  const uniqueRows = new Set(mapping.map((item) => expected.find((candidate) => candidate.node.id === item.nodeId)?.node.row)).size;
  const uniqueColumns = new Set(mapping.map((item) => expected.find((candidate) => candidate.node.id === item.nodeId)?.node.column)).size;
  return { mapping, matched, coverage, occupancy, positionalScore, uniqueRows, uniqueColumns, shift, shiftInliers: consensusShift.inliers };
}

function gridFingerprint(construction, detectedNodes, mapRegion) {
  const raw = detectedNodes.map((node) => Object.assign(normalizedPoint(node, mapRegion), { node }));
  const xs = raw.map((point) => point.x); const ys = raw.map((point) => point.y);
  const minX = Math.min(...xs); const maxX = Math.max(...xs); const minY = Math.min(...ys); const maxY = Math.max(...ys);
  const spreadX = Math.max(.001, maxX - minX); const spreadY = Math.max(.001, maxY - minY);
  // Screenshots may include a cropped or padded map ROI. Compare both the
  // fixed ROI coordinates and a fitted map bounding box, then retain the
  // stronger geometric explanation for this construction.
  const fitted = raw.map((point) => ({ x: (point.x - minX) / spreadX, y: (point.y - minY) / spreadY, node: point.node }));
  // On the normalized 1280x720 game canvas MAA's registered seeds are already
  // in absolute coordinates.  Comparing a second, bounding-box-fitted copy
  // here mixes coordinate spaces and can make a neighbouring construction win
  // by accident.  Only use the fitted fallback for genuinely cropped/manual
  // map regions where no fixed seed is applicable.
  // The map ROI is widened to retain the outer columns of 5x10 layouts;
  // those captures start near x=90 on the normalized 1280px frame.
  const fixedSeedFrame = mapRegion && mapRegion.width >= 700 && mapRegion.height >= 420 && mapRegion.x >= 70 && mapRegion.x <= 260 && mapRegion.y >= 90 && mapRegion.y <= 150;
  const candidates = fixedSeedFrame ? [matchFingerprint(construction, raw, mapRegion)] : [matchFingerprint(construction, raw, mapRegion), matchFingerprint(construction, fitted, mapRegion)];
  return candidates.sort((first, second) => {
    const firstValue = first.coverage * .5 + first.positionalScore * .35 + first.occupancy * .15;
    const secondValue = second.coverage * .5 + second.positionalScore * .35 + second.occupancy * .15;
    return secondValue - firstValue;
  })[0];
}

function semanticEvidence(construction, mapping) {
  const checks = mapping.map((item) => {
    const expected = construction.nodes.find((node) => node.id === item.nodeId);
    const observedType = item.observedNode?.semanticType || item.observedNode?.type;
    return semanticTypeMatches(observedType, expected?.type);
  }).filter((value) => value !== null);
  if (!checks.length) return { score: .5, matched: 0, total: 0, reason: "没有可用节点语义" };
  return { score: checks.filter(Boolean).length / checks.length, matched: checks.filter(Boolean).length, total: checks.length, reason: "已将中文/图标语义与固定节点类型对齐" };
}

// Compare painted node positions against the full rectangular grid, including
// cells that are absent from a finite construction. Mapping only to the
// construction's valid-node list allowed a wrong layout to "explain" a
// component by assigning it to a neighbouring valid cell. This occupancy
// signal measures the nearest row/column first, then checks whether that cell
// is actually present in the candidate.
function occupancyAlignment(construction, observed, mapRegion) {
  if (!observed?.length) return .5;
  const valid = new Set(construction.nodes.map((node) => `${node.row}:${node.column}`));
  const shift = estimateSeedShift(construction, observed, mapRegion);
  let hit = 0;
  for (const point of observed) {
    const p = normalizedPoint(point, mapRegion);
    const coordinate = gridCoordinate(construction, p, mapRegion, shift);
    if (valid.has(`${coordinate.row}:${coordinate.column}`)) hit += 1;
  }
  return hit / observed.length;
}


// Rank finite constructions using their grid fingerprint. A partial screenshot
// still returns candidates, but the mapping is retained for an explicit UI apply.
export function rankConstructions(catalog, detectedNodes, mapRegion, {
  limit = 3,
  // `visualScore` is retained for callers before the joint scorer existed.
  // New callers should keep occupancy/cell evidence and road evidence separate
  // so a candidate can be inspected instead of being represented by one opaque
  // number.
  visualScore = null,
  validMaskScore = null,
  edgeVisualScore = null,
  specialNodeScore = null,
  ambiguityMargin = .035,
  ambiguityThreshold = .50
} = {}) {
  if (!catalog?.constructions?.length || !mapRegion || mapRegion.width < 100 || mapRegion.height < 100) return [];
  // A dark/occluded capture may contain no vivid connected components at
  // all.  Do not terminate construction recognition in that case: the
  // fixed-grid occupancy and edge callbacks are independent pixel evidence
  // and are specifically intended to recover a layout from empty/dim cells.
  const observations = Array.isArray(detectedNodes) ? detectedNodes : [];
  const xs = observations.map((node) => node.x);
  const ys = observations.map((node) => node.y);
  const spreadX = Math.max(...xs) - Math.min(...xs);
  const spreadY = Math.max(...ys) - Math.min(...ys);
  const observedAspect = spreadY > 2 ? spreadX / spreadY : 1;
  const observedRows = new Set(ys.map((value) => Math.round((value - mapRegion.y) / Math.max(1, mapRegion.height / 5)))).size;
  const observedColumns = new Set(xs.map((value) => Math.round((value - mapRegion.x) / Math.max(1, mapRegion.width / 9)))).size;
  const nodeCount = observations.length;

  const ranked = catalog.constructions.map((construction) => {
    const expectedAspect = construction.columns / Math.max(1, construction.rows);
    const fingerprint = gridFingerprint(construction, observations, mapRegion);
    const countScore = 1 - Math.min(1, Math.abs(nodeCount - construction.nodes.length) / Math.max(10, construction.nodes.length));
    const aspectScore = 1 - Math.min(1, Math.abs(Math.log(Math.max(.1, observedAspect) / expectedAspect)) / 1.25);
    const rowScore = 1 - Math.min(1, Math.abs(observedRows - construction.rows) / Math.max(2, construction.rows));
    const columnScore = 1 - Math.min(1, Math.abs(observedColumns - construction.columns) / Math.max(3, construction.columns));
    const shapeScore = average([fingerprint.coverage, fingerprint.positionalScore, Math.min(1, fingerprint.uniqueRows / Math.max(1, construction.rows)), Math.min(1, fingerprint.uniqueColumns / Math.max(1, construction.columns))]);
    const semantic = semanticEvidence(construction, fingerprint.mapping);
    const pattern = rowColumnPatternScore(construction, fingerprint.mapping);
    const observedPattern = observedRowPatternScore(construction, observations, mapRegion);
    const occupancyAlignmentScore = occupancyAlignment(construction, observations, mapRegion);
    // Optional image evidence samples the expected grid cells after the
    // detector's fitted translation/scale. It is deliberately independent of
    // file names and annotations, and helps reject candidates whose geometry
    // merely overfits background texture.
    const compatibilityVisual = typeof visualScore === "function" ? Number(visualScore(construction, fingerprint)) : .5;
    const cellVisual = typeof validMaskScore === "function" ? Number(validMaskScore(construction, fingerprint)) : compatibilityVisual;
    const edgeVisual = typeof edgeVisualScore === "function" ? Number(edgeVisualScore(construction, fingerprint)) : .5;
    const specialVisual = typeof specialNodeScore === "function" ? Number(specialNodeScore(construction, fingerprint)) : semantic.score;
    // Preserve the previous ranking's relative weight while exposing four
    // independent evidence channels.  Geometry only compares layout shape;
    // validMask separately penalises a candidate whose declared holes contain
    // painted nodes.  Road and special-node evidence are deliberately weak
    // tie breakers because animated map art can obscure either one.
    const geometry = clamp((countScore * .06 + aspectScore * .03 + rowScore * .03 + columnScore * .03 + shapeScore * .16 + pattern * .12 + observedPattern * .22) / .65);
    const validMask = clamp(occupancyAlignmentScore * .78 + clamp(cellVisual) * .22);
    const edges = clamp(edgeVisual);
    const specialNodes = clamp(specialVisual);
    const total = clamp(geometry * .65 + validMask * .25 + edges * .04 + specialNodes * .06);
    return {
      id: construction.id,
      floor: construction.floor,
      score: total,
      jointScore: total,
      subScores: { validMask, geometry, edges, specialNodes },
      mapping: fingerprint.mapping,
      semanticEvidence: semantic,
      visualEvidence: cellVisual,
      edgeEvidence: edgeVisual,
      specialNodeEvidence: specialVisual,
      patternEvidence: pattern,
      observedPatternEvidence: observedPattern,
      occupancyAlignment: occupancyAlignmentScore,
      observed: { nodeCount, observedRows, observedColumns, matched: fingerprint.matched, coverage: fingerprint.coverage, occupancy: fingerprint.occupancy, positionalScore: fingerprint.positionalScore }
    };
  }).sort((first, second) => second.score - first.score);
  const best = ranked[0];
  const runnerUp = ranked[1];
  const margin = best ? best.score - (runnerUp?.score ?? 0) : 0;
  const ambiguous = !best || best.score < ambiguityThreshold || margin < ambiguityMargin;
  return ranked.map((candidate, index) => ({
    ...candidate,
    margin: index === 0 ? margin : candidate.score - (ranked[index + 1]?.score ?? 0),
    marginFromBest: best ? best.score - candidate.score : 0,
    ambiguous: index === 0 ? ambiguous : false
  })).slice(0, Number.isFinite(limit) ? limit : undefined);
}

// Keep construction ranking's final score single-sourced.  Native/MAA
// template hints are an independent evidence channel, so callers can retain
// the geometry score and the hint score while exposing one comparable value.
export function combineConstructionScores(baseScore, templateHint, { baseWeight = .72, hintWeight = .28 } = {}) {
  const base = clamp(Number(baseScore) || 0);
  const hint = clamp(Number(templateHint) || 0);
  return clamp(base * baseWeight + hint * hintWeight);
}

export { estimateSeedShift };
