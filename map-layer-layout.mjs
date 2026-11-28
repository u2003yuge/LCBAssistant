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

export function resolveMapViewportWidth() {
  return 900;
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
  // Use one cell size on both axes so the map remains a square grid.
  // Reserve one full column interval with no nodes between the main and side maps.
  const totalIntervals = Math.max(1, mainColumns + sideColumns);
  const totalRows = Math.max(mainRows, sideRows);
  const mainRowOffset = (totalRows - mainRows) / 2;
  const sideRowOffset = (totalRows - sideRows) / 2 + sideVerticalOffset;
  const topRow = Math.min(0, sideRowOffset);
  const bottomRow = Math.max(totalRows - 1, sideRowOffset + sideRows - 1);
  const verticalIntervals = bottomRow - topRow;
  const columnStep = (area.right - area.left) / totalIntervals;
  const rowStep = verticalIntervals > 0 ? (area.bottom - area.top) / verticalIntervals : columnStep;
  const layoutLeft = area.left;
  const layoutTop = area.top - topRow * rowStep;

  return {
    mainColumns,
    sideColumns,
    columnStep,
    rowStep,
    gapCenterX: layoutLeft + mainColumns * columnStep,
    sideStartX: layoutLeft + (mainColumns + 1) * columnStep,
    sideCenterX: layoutLeft + (mainColumns + 1 + (sideColumns - 1) / 2) * columnStep,
    mainPoint(node) {
      if (!node) return { x: (area.left + area.right) / 2, y: (area.top + area.bottom) / 2 };
      return {
        x: layoutLeft + (Number(node.column) - 1) * columnStep,
        y: layoutTop + (mainRowOffset + Number(node.row) - 1) * rowStep,
      };
    },
    sidePoint(node) {
      if (!node) return { x: this.sideCenterX, y: layoutTop + (sideRowOffset + (sideRows - 1) / 2) * rowStep };
      return {
        x: this.sideStartX + (Number(node.column) - 1) * columnStep,
        y: layoutTop + (sideRowOffset + Number(node.row) - 1) * rowStep,
      };
    },
  };
}

export function createMapGridLayout(map, bounds = {}) {
  const area = { ...DEFAULT_SINGLE_BOUNDS, ...bounds };
  const columns = dimension(map?.columns);
  const rows = dimension(map?.rows);
  const horizontalIntervals = columns - 1;
  const verticalIntervals = rows - 1;
  const horizontalStep = horizontalIntervals > 0 ? (area.right - area.left) / horizontalIntervals : Infinity;
  const verticalStep = verticalIntervals > 0 ? (area.bottom - area.top) / verticalIntervals : Infinity;
  const finiteColumnStep = Number.isFinite(horizontalStep) ? horizontalStep : 0;
  const finiteRowStep = Number.isFinite(verticalStep) ? verticalStep : finiteColumnStep;
  const centerX = (area.left + area.right) / 2;
  const centerY = (area.top + area.bottom) / 2;
  return {
    columns,
    rows,
    columnStep: finiteColumnStep,
    rowStep: finiteRowStep,
    point(node) {
      if (!node) return { x: centerX, y: centerY };
      return {
        x: centerX + (Number(node.column) - (columns + 1) / 2) * finiteColumnStep,
        y: centerY + (Number(node.row) - (rows + 1) / 2) * finiteRowStep,
      };
    },
  };
}

export function requiresTreeholeTransition(previousLayer, nextLayer) {
  return previousLayer !== nextLayer && (previousLayer === "treehole" || nextLayer === "treehole");
}

export function requiresConstructionTransition(previousFloor, nextFloor, previousLayer) {
  return Number(previousFloor) !== Number(nextFloor) || previousLayer === "treehole";
}
