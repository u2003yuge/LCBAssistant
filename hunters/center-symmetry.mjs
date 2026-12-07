const layerOf = (node) => node.mapLayer || "main";
const localRow = (node) => Number(node.localRow ?? node.row);
const localColumn = (node) => Number(node.localColumn ?? node.column);

// Virtual points describe actor locations without adding to the road graph.
function nodeAt(nodes, mapLayer, row, column) {
  return nodes.find((node) => !node.virtual && layerOf(node) === mapLayer
    && localRow(node) === row && localColumn(node) === column)
    || { id: "death-will:" + (mapLayer === "ember" ? "ember:" : "") + row + ":" + column,
      row, column, mapLayer, virtual: true };
}

export function centerSymmetricNode(nodes, sourceId) {
  const valid = (nodes || []).filter((node) => !node.virtual && Number.isFinite(Number(node.row)) && Number.isFinite(Number(node.column)));
  const source = valid.find((node) => node.id === sourceId);
  if (!source) return null;
  const layer = layerOf(source);
  const localNodes = valid.filter((node) => layerOf(node) === layer);
  const rows = localNodes.map(localRow);
  const columns = localNodes.map(localColumn);
  const row = Math.min(...rows) + Math.max(...rows) - localRow(source);
  const column = Math.min(...columns) + Math.max(...columns) - localColumn(source);
  return nodeAt(localNodes, layer, row, column);
}

export function oppositePlayerMovementNode(nodes, hunterId, playerPath, playerNodes = nodes) {
  if (!playerPath || playerPath.length < 2 || playerPath[0] === playerPath.at(-1)) return null;
  const from = playerNodes.find((node) => node.id === playerPath[0]);
  const to = playerNodes.find((node) => node.id === playerPath.at(-1));
  const current = nodes.find((node) => node.id === hunterId) || deathWillVirtualNode(hunterId);
  if (!from || !to || !current) return null;
  const rowDelta = Number(to.row) - Number(from.row);
  const columnDelta = Number(to.column) - Number(from.column);
  if ((!rowDelta && !columnDelta) || !Number.isFinite(rowDelta) || !Number.isFinite(columnDelta)) return null;
  return nodeAt(nodes, layerOf(current), localRow(current) - rowDelta, localColumn(current) - columnDelta);
}

export function deathWillVirtualNode(id) {
  const match = /^death-will:(?:(ember):)?(-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?)$/.exec(id);
  if (!match) return null;
  return { id, mapLayer: match[1] || "main", row: Number(match[2]), column: Number(match[3]), virtual: true };
}
