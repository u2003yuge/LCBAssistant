export function normalizeSideCatalog(value) {
  const source = Array.isArray(value?.constructions) ? value.constructions : [];
  const constructions = source.map((item) => {
    const grid = Array.isArray(item.grid) ? item.grid.map((row) => String(row)) : [];
    const rows = grid.length || Number(item.rows) || 1;
    const columns = Math.max(1, ...grid.map((row) => row.length), Number(item.columns) || 1);
    const exitAssetKey = value?.exitAssetKey || item.exitAssetKey || "story";
    if (Array.isArray(item.nodes) && Array.isArray(item.edges)) {
      const nodes = item.nodes.map((node) => {
        const isExit = node.type === "final" || node.semanticType === "fate" || node.displayName === "命运所指";
        return isExit
          ? { ...node, semanticType: "fate", assetKey: exitAssetKey, displayName: node.displayName || "命运所指" }
          : node;
      });
      return { ...item, rows, columns, nodes };
    }

    const nodes = [];
    for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
      if (grid[row]?.[column] !== "#") continue;
      const isExit = Array.isArray(item.exit) && item.exit[0] === row + 1 && item.exit[1] === column + 1;
      nodes.push({
        id: `${item.id}-r${row + 1}-c${column + 1}`,
        row: row + 1,
        column: column + 1,
        type: isExit ? "final" : "empty",
        semanticType: isExit ? "fate" : "empty",
        assetKey: isExit ? exitAssetKey : "empty",
        displayName: isExit ? "命运所指" : "余烬节点",
      });
    }
    const nodeIdAt = new Map(nodes.map((node) => [`${node.row - 1}:${node.column - 1}`, node.id]));
    const edges = Array.isArray(item.edges)
      ? item.edges.map(([from, to]) => [nodeIdAt.get(String(from)), nodeIdAt.get(String(to))]).filter(([from, to]) => from && to)
      : nodes.flatMap((node) => [[0, 1], [1, 0]].flatMap(([dr, dc]) => {
        const next = nodes.find((candidate) => candidate.row === node.row + dr && candidate.column === node.column + dc);
        return next ? [[node.id, next.id]] : [];
      }));
    return { ...item, rows, columns, nodes, edges, start: nodes[0]?.id || `${item.id}-r1-c1` };
  });
  return { ...value, constructions };
}

export function sideMapRecognitionRegion({ width, height, contentRoi, cropMode = "auto", partialMap = false, sourcePartialMap = false }) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 400 || height < 240) return null;
  const hasContentRoi = Boolean(contentRoi && contentRoi.width > 0 && contentRoi.height > 0);
  const content = hasContentRoi
    ? contentRoi
    : { x: 0, y: 0, width, height };
  // Auto-normalization preserves full game windows by letterboxing unusual
  // aspect ratios. Small black bars must not make a complete frame look like
  // a manually cropped map and disable side-map recognition.
  const fillsViewport = hasContentRoi
    && content.width >= width * .90
    && content.height >= height * .80
    && content.x <= width * .05
    && content.y <= height * .05;
  if (cropMode === "manual" || sourcePartialMap || (partialMap && !fillsViewport)) return null;
  const y = Math.round(content.y + content.height * .09);
  const bottom = Math.round(content.y + content.height * .88);
  const x = Math.round(content.x + content.width * .61);
  const right = Math.round(content.x + content.width * .985);
  if (right - x < 100 || bottom - y < 100) return null;
  return { x, y, width: right - x, height: bottom - y };
}

export function confirmedSideConstructionId(sideMap, sideCatalog, floor) {
  const floorNumber = Number(floor);
  if (!Number.isInteger(floorNumber) || !sideMap || Number(sideMap.floor) !== floorNumber) return null;
  if (sideMap.confidence?.level !== "confirmed" || Number(sideMap.confidence?.value) < .52) return null;

  const id = sideMap.constructionId;
  const candidate = sideMap.candidates?.[0];
  const margin = candidate?.observed?.pitch ? .022 : .04;
  if (!id || candidate?.id !== id || candidate.ambiguous || Number(candidate.score) < .52 || Number(candidate.margin) < margin) return null;
  return (sideCatalog?.constructions || []).some((item) => item.id === id && Number(item.floor) === floorNumber) ? id : null;
}

export function emberVerticalOffset(main, side, sideRows) {
  const [x, y, columnStep, rowStep] = main?.gridSeed || [];
  const origin = side?.observed?.origin;
  const pitch = side?.observed?.pitch;
  if (main?.ambiguous || main?.floorConflict || !(main?.score >= .78)
    || Number(main.floor) !== Number(side?.floor) || side?.ambiguous) return null;
  if (![x, y, columnStep, rowStep, origin?.x, origin?.y, pitch, main.rows, main.columns, sideRows].every(Number.isFinite)
    || columnStep <= 0 || rowStep <= 0 || Math.abs(pitch / rowStep - 1) > .25) return null;

  // A close pitch and a distinct grid to the right are required to relate
  // the two positions. An enlarged or isolated island has no main-map datum.
  const mainRight = x + (main.columns - 1) * columnStep;
  const gap = (origin.x - mainRight) / columnStep;
  if (!(gap >= 1.25 && gap <= 3)) return null;

  const mainCenter = y + (main.rows - 1) * rowStep / 2;
  const sideCenter = origin.y + (sideRows - 1) * pitch / 2;
  const offset = (sideCenter - mainCenter) / rowStep;
  // Stabilize near-integer alignment without rounding away fractional shifts.
  const nearestRow = Math.round(offset);
  return Math.abs(offset - nearestRow) < .1 ? nearestRow || 0 : Math.round(offset * 20) / 20;
}

export function confirmEmberWithFateLabel(sideMap, sideCatalog, fatePoint) {
  const top = sideMap?.candidates?.[0];
  if (!top || top.score < .70 || !fatePoint) return null;
  const nearby = sideMap.candidates.filter((candidate) => top.score - candidate.score <= .065);
  const matching = nearby.filter((candidate) => {
    if (candidate.observed.nodes < 3.6 || candidate.roadHits < 3) return false;
    const construction = sideCatalog.constructions.find((item) => item.id === candidate.id);
    const exit = construction?.nodes.find((node) => node.type === "final");
    const point = candidate.mapping.find((node) => node.nodeId === exit?.id)?.observed;
    return point && Math.hypot(point.x - fatePoint.x, point.y - fatePoint.y) <= candidate.observed.pitch * .25;
  });
  if (nearby.length < 2 || matching.length !== 1) return null;
  const winner = matching[0];
  if (winner === top && !top.ambiguous) return null;
  const reordered = [
    { ...winner, ambiguous: false, margin: Math.max(.04, winner.margin), fateConfirmed: true },
    ...sideMap.candidates.filter((candidate) => candidate !== winner),
  ];
  return { match: winner, candidates: reordered };
}
