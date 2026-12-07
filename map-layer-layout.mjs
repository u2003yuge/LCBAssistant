const DEFAULT_BOUNDS = Object.freeze({
  left: 55,
  right: 845,
  top: 112,
  bottom: 435,
});
const DEFAULT_SINGLE_BOUNDS = Object.freeze({
  left: 118,
  right: 782,
  top: 112,
  bottom: 435,
});
const GRID_CELL_SIZE = 60;
const MAP_EDGE_PADDING = 38;
const MAP_TOP_PADDING = 74;
const MAP_BOTTOM_PADDING = 46;

export function fitMapViewport(width, height, boards, { compact = false } = {}) {
  const left = Math.min(...boards.map((board) => board.x));
  const right = Math.max(...boards.map((board) => board.x + board.width));
  const top = Math.min(...boards.map((board) => board.y));
  const bottom = Math.max(...boards.map((board) => board.y + board.height));
  // Keep room for icons and actors around the fitted board.
  const mapWidth = (compact ? right - left : Math.max(right - left, 7 * GRID_CELL_SIZE)) + 2 * MAP_EDGE_PADDING;
  const mapHeight = (compact ? bottom - top : Math.max(bottom - top, 5 * GRID_CELL_SIZE)) + MAP_TOP_PADDING + MAP_BOTTOM_PADDING;
  const scale = Math.min(width / mapWidth, height / mapHeight);
  return {
    scale,
    centerX: (left + right) / 2,
    centerY: (top + bottom + MAP_BOTTOM_PADDING - MAP_TOP_PADDING) / 2,
  };
}

export function createMainMapCollapseTransform(mainMap, sideMap, {
  viewportWidth = 900,
  combinedWidth = 1250,
  viewportHeight = 510,
  padX = 118,
  padY = 36,
} = {}) {
  const layout = createSharedBackgroundLayout(mainMap, sideMap);
  if (!layout || !mainMap?.nodes?.length) return null;

  const firstColumn = mainMap.nodes.reduce((best, node) => Number(node.column) < Number(best.column) ? node : best, mainMap.nodes[0]);
  const lastColumn = mainMap.nodes.reduce((best, node) => Number(node.column) > Number(best.column) ? node : best, mainMap.nodes[0]);
  const firstRow = mainMap.nodes.reduce((best, node) => Number(node.row) < Number(best.row) ? node : best, mainMap.nodes[0]);
  const lastRow = mainMap.nodes.reduce((best, node) => Number(node.row) > Number(best.row) ? node : best, mainMap.nodes[0]);
  const standaloneLayout = createMapGridLayout(mainMap, {
    left: padX,
    right: viewportWidth - padX,
    top: padY,
    bottom: viewportHeight - padY,
  });
  const standalonePoint = (node) => standaloneLayout.point(node);
  const combinedPoint = (node) => {
    return layout.mainPoint(node);
  };
  const scaleForAxis = (first, last, axis, count) => {
    const firstPoint = standalonePoint(first);
    const lastPoint = standalonePoint(last);
    const sourceDelta = lastPoint[axis] - firstPoint[axis];
    if (count <= 1 || Math.abs(sourceDelta) < 1e-8) return 1;
    return (combinedPoint(last)[axis] - combinedPoint(first)[axis]) / sourceDelta;
  };
  const scaleX = scaleForAxis(firstColumn, lastColumn, "x", Number(mainMap.columns));
  const scaleY = scaleForAxis(firstRow, lastRow, "y", Number(mainMap.rows));
  const firstStandalone = standalonePoint(firstColumn);
  const firstCombined = combinedPoint(firstColumn);
  const firstStandaloneY = standalonePoint(firstRow);
  const firstCombinedY = combinedPoint(firstRow);
  return [
    scaleX,
    0,
    0,
    scaleY,
    firstCombined.x - scaleX * firstStandalone.x,
    firstCombinedY.y - scaleY * firstStandaloneY.y,
  ];
}

function dimension(value, fallback = 1) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

export function createSharedBackgroundLayout(mainMap, sideMap, { sideVerticalOffset = 0, ...bounds } = {}) {
  if (!mainMap || !sideMap) return null;
  const area = { ...DEFAULT_BOUNDS, ...bounds };
  const mainColumns = dimension(mainMap.columns);
  const sideColumns = dimension(sideMap.columns);
  const mainRows = dimension(mainMap.rows);
  const sideRows = dimension(sideMap.rows);
  const sideOffset = Number(sideVerticalOffset) || 0;
  const mainRowOffset = 0;
  const sideRowOffset = (mainRows - sideRows) / 2 + sideOffset;
  const topRow = Math.min(0, sideRowOffset);
  const bottomRow = Math.max(mainRows - 1, sideRowOffset + sideRows - 1);
  const totalColumns = mainColumns + 1 + sideColumns;
  const firstColumn = (1 - totalColumns) / 2;
  const top = (area.top + area.bottom) / 2 - ((topRow + bottomRow) / 2) * GRID_CELL_SIZE;
  const layoutLeft = (area.left + area.right) / 2 + firstColumn * GRID_CELL_SIZE;

  return {
    mainColumns,
    sideColumns,
    columnStep: GRID_CELL_SIZE,
    rowStep: GRID_CELL_SIZE,
    gapCenterX: layoutLeft + (mainColumns - 1) * GRID_CELL_SIZE + GRID_CELL_SIZE,
    sideStartX: layoutLeft + (mainColumns + 1) * GRID_CELL_SIZE,
    sideCenterX: layoutLeft + (mainColumns + 1 + (sideColumns - 1) / 2) * GRID_CELL_SIZE,
    mainPoint(node) {
      if (!node) return { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 };
      return {
        x: layoutLeft + (Number(node.column) - 1) * GRID_CELL_SIZE,
        y: top + (mainRowOffset + Number(node.row) - 1) * GRID_CELL_SIZE,
      };
    },
    sidePoint(node) {
      if (!node) return { x: this.sideCenterX, y: top + (sideRowOffset + (sideRows - 1) / 2) * GRID_CELL_SIZE };
      return {
        x: this.sideStartX + (Number(node.column) - 1) * GRID_CELL_SIZE,
        y: top + (sideRowOffset + Number(node.row) - 1) * GRID_CELL_SIZE,
      };
    },
  };
}

export function createMapGridLayout(map, { spreadColumns = false, ...bounds } = {}) {
  const area = { ...DEFAULT_SINGLE_BOUNDS, ...bounds };
  const columns = dimension(map?.columns);
  const rows = dimension(map?.rows);
  const columnStep = spreadColumns ? GRID_CELL_SIZE * 1.2 : GRID_CELL_SIZE;
  const centerX = (area.left + area.right) / 2;
  const centerY = (area.top + area.bottom) / 2;
  return {
    columns,
    rows,
    columnStep,
    rowStep: GRID_CELL_SIZE,
    point(node) {
      if (!node) return { x: centerX, y: centerY };
      return {
        x: centerX + (Number(node.column) - (columns + 1) / 2) * columnStep,
        y: centerY + (Number(node.row) - (rows + 1) / 2) * GRID_CELL_SIZE,
      };
    },
  };
}

export function mapGridCells(map) {
  const nodes = new Map(map.nodes.map((node) => [`${node.row}:${node.column}`, node]));
  return Array.from({ length: map.rows * map.columns }, (_, index) => {
    const row = Math.floor(index / map.columns) + 1;
    const column = index % map.columns + 1;
    const key = `${row}:${column}`;
    return { row, column, key, node: nodes.get(key) };
  });
}

export function mapGridBounds(map, pointAt, { columnStep, rowStep }) {
  const first = pointAt({ row: 1, column: 1 });
  const last = pointAt({ row: map.rows, column: map.columns });
  const width = columnStep || rowStep || 76;
  const height = rowStep || columnStep || 76;
  return { x: first.x - width / 2, y: first.y - height / 2,
    width: last.x - first.x + width, height: last.y - first.y + height };
}

export function requiresTreeholeTransition(previousLayer, nextLayer) {
  return previousLayer !== nextLayer && (previousLayer === "treehole" || nextLayer === "treehole");
}

export function requiresConstructionTransition(previousFloor, nextFloor, previousLayer) {
  return Number(previousFloor) !== Number(nextFloor) || previousLayer === "treehole";
}
