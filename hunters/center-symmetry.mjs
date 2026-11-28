// A 180-degree turn around the map's center. Virtual points describe actor
// locations only: callers must never add them to the playable road graph.
export function centerSymmetricNode(nodes, sourceId) {
  const valid = (nodes || []).filter((node) => !node.virtual && Number.isFinite(Number(node.row)) && Number.isFinite(Number(node.column)));
  const source = valid.find((node) => node.id === sourceId);
  if (!source) return null;
  const layer = source.mapLayer;
  const localNodes = valid.filter((node) => node.mapLayer === layer);
  const rows = localNodes.map((node) => Number(node.localRow ?? node.row));
  const columns = localNodes.map((node) => Number(node.localColumn ?? node.column));
  const row = Math.min(...rows) + Math.max(...rows) - Number(source.localRow ?? source.row);
  const column = Math.min(...columns) + Math.max(...columns) - Number(source.localColumn ?? source.column);
  return localNodes.find((node, index) => rows[index] === row && columns[index] === column)
    || { id: "death-will:" + (layer === "ember" ? "ember:" : "") + row + ":" + column, row, column, mapLayer: layer, virtual: true };
}

export function deathWillVirtualNode(id) {
  const match = /^death-will:(?:(ember):)?(-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?)$/.exec(id);
  if (!match) return null;
  return { id, mapLayer: match[1] || "main", row: Number(match[2]), column: Number(match[3]), virtual: true };
}
