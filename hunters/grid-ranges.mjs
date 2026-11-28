// The joined map inserts a display-only column before the ember map.
export function floorLockColumn(node, offset = 0) {
  return Number(node?.column) + offset - Number(node?.mapLayer === "ember");
}

export function floorLockCovers(effect, node, offset = 0) {
  return Boolean(effect && node
    && (effect.columns?.includes(floorLockColumn(node, offset)) || effect.nodeIds?.includes(node.id)));
}

// Coordinate masks are independent of missing nodes, node order and roads.
// "Surrounding 20" is the 5x5 square without its four corners or center.
// Including the center therefore covers 21 cells when all map nodes exist.
export function gridRangeNodes(nodes, centerId, surrounding = 20, { includeCenter = true } = {}) {
  const center = nodes?.find((node) => node.id === centerId);
  if (!center || ![Number(center.row), Number(center.column)].every(Number.isFinite)) return [];
  if (![8, 12, 20].includes(surrounding)) throw new RangeError("Unsupported grid range");
  return nodes.filter((node) => {
    const dr = Math.abs(Number(node.row) - Number(center.row));
    const dc = Math.abs(Number(node.column) - Number(center.column));
    if (![dr, dc].every(Number.isFinite) || !Number.isInteger(dr) || !Number.isInteger(dc)) return false;
    if (dr === 0 && dc === 0) return includeCenter;
    if (surrounding === 8) return Math.max(dr, dc) <= 1;
    if (surrounding === 12) return dr + dc <= 2;
    return Math.max(dr, dc) <= 2 && !(dr === 2 && dc === 2);
  });
}
