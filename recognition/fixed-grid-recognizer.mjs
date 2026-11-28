import { clamp, confidence } from "./contracts.mjs";
import { resolveNodeAssetKey } from "./node-asset-policy.mjs";

const MAA_GRID_SEEDS = {
  "3x5": [438, 242, 101, 101],
  "4x5": [438, 194, 101, 101],
  "5x7": [337.5, 144, 100.75, 101],
  "5x8": [286.75, 145, 100.75, 99.5],
  "5x10": [121, 141, 100.75, 100.25]
};

function usesMaaGrid(construction, mapRegion) {
  return Boolean(MAA_GRID_SEEDS[`${construction.rows}x${construction.columns}`]
    && mapRegion?.width >= 700 && mapRegion?.height >= 420
    // The map crop intentionally includes the left-most 5x10 column (centre
    // x=121 on the normalized frame), so its left edge is now around 90px.
    // Accept both that full-grid crop and older central-panel crops.
    && mapRegion.x >= 70 && mapRegion.x <= 260
    && mapRegion.y >= 90 && mapRegion.y <= 150);
}

// All stages that touch the map must share this geometry.  A previous version
// ranked constructions on MAA's registered grid, then expanded the winner on
// a uniform bounding box.  That displaced semantic ROIs by as much as one
// cell on 5x7/5x8 maps and made template matching appear random.
function expectedPoint(node, construction, mapRegion = null) {
  const seed = MAA_GRID_SEEDS[`${construction.rows}x${construction.columns}`];
  if (seed && usesMaaGrid(construction, mapRegion)) {
    return {
      x: (seed[0] + (node.column - 1) * seed[2] - mapRegion.x) / mapRegion.width,
      y: (seed[1] + (node.row - 1) * seed[3] - mapRegion.y) / mapRegion.height
    };
  }
  return {
    x: construction.columns <= 1 ? .5 : (node.column - 1) / (construction.columns - 1),
    y: construction.rows <= 1 ? .5 : (node.row - 1) / (construction.rows - 1)
  };
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function mappingPoint(item, mapRegion) {
  // Construction matching works in normalized map coordinates, while
  // detector/OCR adapters may provide absolute pixels.  Older candidates did
  // not carry coordinateSpace, so retain a bounded-value compatibility check.
  if (item.coordinateSpace === "normalized") return item.observed;
  if (item?.observed && item.observed.x >= -0.02 && item.observed.x <= 1.02 && item.observed.y >= -0.02 && item.observed.y <= 1.02) return item.observed;
  return { x: (item.observed.x - mapRegion.x) / Math.max(1, mapRegion.width), y: (item.observed.y - mapRegion.y) / Math.max(1, mapRegion.height) };
}

function gridNodeRoi(point, node, construction, mapRegion) {
  // Keep every fixed-grid cell inspectable, including dark/empty icons that
  // do not produce a color connected component. The size follows the actual
  // grid spacing so diagnostics and ORB receive comparable patches.
  const seed = MAA_GRID_SEEDS[`${construction.rows}x${construction.columns}`];
  const columnSpacing = seed && usesMaaGrid(construction, mapRegion)
    ? seed[2] : mapRegion.width / Math.max(1, construction.columns - 1);
  const rowSpacing = seed && usesMaaGrid(construction, mapRegion)
    ? seed[3] : mapRegion.height / Math.max(1, construction.rows - 1);
  const side = Math.round(Math.max(52, Math.min(132, Math.min(columnSpacing || 96, rowSpacing || 96) * .78)));
  return {
    x: Math.round(Math.max(0, Math.min(mapRegion.x + mapRegion.width - side, point.x - side / 2))),
    y: Math.round(Math.max(0, Math.min(mapRegion.y + mapRegion.height - side, point.y - side / 2))),
    width: side,
    height: side,
    source: "fixed-grid"
  };
}

const NODE_DEFAULTS = Object.freeze({
  empty: { displayName: "林间空地", assetKey: "empty", semanticType: "empty" },
  battle: { displayName: "险路恶敌", assetKey: null, semanticType: "battle_boss" },
  battle_normal: { displayName: "作战", assetKey: "battleNormal", semanticType: "battle" },
  battle_elite: { displayName: "紧急作战", assetKey: "battleElite", semanticType: "battle_elite" },
  battle_boss: { displayName: "险路恶敌", assetKey: null, semanticType: "battle_boss" },
  final: { displayName: "险路尽头", assetKey: "final", semanticType: "final" },
  event: { displayName: "不期而遇", assetKey: "incident", semanticType: "event" },
  shop: { displayName: "诡意行商", assetKey: "shop", semanticType: "shop" },
  secret_shop: { displayName: "秘境行商", assetKey: "scrapShop", semanticType: "secret_shop" },
  wonderland: { displayName: "误入奇境", assetKey: "portal", semanticType: "wonderland" },
  rest: { displayName: "安全的角落", assetKey: "rest", semanticType: "rest" },
  light: { displayName: "羽瞰点", assetKey: "light", semanticType: "light" },
  portal: { displayName: "曲折密道", assetKey: "door", semanticType: "portal" },
  unknown: { displayName: "未知节点", assetKey: "unknown", semanticType: "unknown" }
});

function nodeDefaults(type) { return NODE_DEFAULTS[type] || NODE_DEFAULTS.unknown; }

function fitTransform(construction, mapping, mapRegion) {
  const pairs = mapping.map((item) => ({ expected: expectedPoint(item.expectedNode, construction, mapRegion), observed: mappingPoint(item, mapRegion) }));
  // The normalizer has already scaled a game viewport to 1280x720.  Registered
  // MAA points therefore require translation only; fitting an independent
  // scale from sparse coloured icons makes missing-node layouts drift.
  if (usesMaaGrid(construction, mapRegion)) {
    return {
      scaleX: 1,
      scaleY: 1,
      offsetX: median(pairs.map((pair) => pair.observed.x - pair.expected.x)),
      offsetY: median(pairs.map((pair) => pair.observed.y - pair.expected.y))
    };
  }
  const sx = median(pairs.map((pair) => pair.expected.x === 0 ? NaN : pair.observed.x / pair.expected.x));
  const sy = median(pairs.map((pair) => pair.expected.y === 0 ? NaN : pair.observed.y / pair.expected.y));
  const scaleX = Number.isFinite(sx) && sx > .05 ? sx : 1;
  const scaleY = Number.isFinite(sy) && sy > .05 ? sy : 1;
  return {
    scaleX,
    scaleY,
    offsetX: median(pairs.map((pair) => pair.observed.x - pair.expected.x * scaleX)),
    offsetY: median(pairs.map((pair) => pair.observed.y - pair.expected.y * scaleY))
  };
}

/** Expand a partial detector result to the finite grid known by the catalog. */
export function expandFixedGridObservation(construction, candidate, detectedNodes, mapRegion) {
  if (!construction) return { nodes: [], mapping: [], coverage: 0, confidence: confidence("unknown", 0, "没有固定构造") };
  const registeredSeed = Array.isArray(candidate?.gridSeed) && candidate.gridSeed.length === 4
    && candidate.gridSeed.every(Number.isFinite) && candidate.gridSeed[2] > 0 && candidate.gridSeed[3] > 0
    ? candidate.gridSeed : null;
  const rawMapping = (candidate?.mapping || []).map((item) => {
    const expectedNode = construction.nodes.find((node) => node.id === item.nodeId);
    return expectedNode ? { ...item, expectedNode } : null;
  }).filter(Boolean);
  const transform = fitTransform(construction, rawMapping, mapRegion);
  const byId = new Map(rawMapping.map((item) => [item.nodeId, item]));
  const nodes = construction.nodes.map((node) => {
    const match = byId.get(node.id);
    const normalized = match ? mappingPoint(match, mapRegion) : {
      x: transform.offsetX + expectedPoint(node, construction, mapRegion).x * transform.scaleX,
      y: transform.offsetY + expectedPoint(node, construction, mapRegion).y * transform.scaleY
    };
    const point = registeredSeed ? {
      x: Math.round(registeredSeed[0] + (node.column - 1) * registeredSeed[2]),
      y: Math.round(registeredSeed[1] + (node.row - 1) * registeredSeed[3])
    } : { x: Math.round(mapRegion.x + normalized.x * mapRegion.width), y: Math.round(mapRegion.y + normalized.y * mapRegion.height) };
    const registeredSide = registeredSeed ? Math.round(Math.min(...registeredSeed.slice(2)) * .78) : 0;
    const observed = match?.observedNode;
    // Preserve OCR text even when the label is not in the whitelist. Unknown
    // is still meaningful evidence and must not collapse back to an empty cell.
    const semantic = observed && (observed.type !== "unknown" || observed.displayName) ? observed : null;
    const fallback = nodeDefaults(node.type);
    const semanticType = semantic?.semanticType || semantic?.type || fallback.semanticType;
    const assetKeySource = semantic?.assetKeySource || null;
    return {
      id: node.id,
      row: node.row,
      column: node.column,
      type: semanticType,
      semanticType,
      templateId: semantic?.templateId || null,
      displayName: semantic?.displayName || fallback.displayName,
      assetKey: resolveNodeAssetKey({ ...node, type: semanticType, semanticType, assetKey: semantic?.assetKey || fallback.assetKey, assetKeySource }, construction.floor),
      assetKeySource,
      point,
      // Retain the detector's painted-icon ROI. It has priority over the
      // inferred grid square when the CV stage performs semantic matching.
      roi: match?.observedNode?.roi || (registeredSeed ? {
        x: Math.round(point.x - registeredSide / 2), y: Math.round(point.y - registeredSide / 2),
        width: registeredSide, height: registeredSide, source: "native-registered-grid"
      } : gridNodeRoi(point, node, construction, mapRegion)),
      // Once a finite construction has been selected, every catalog cell is
      // a real map node (including dark empty nodes).  Treat the fixed-grid
      // placement as an observation so downstream template/OCR stages can
      // inspect all cells instead of only vivid connected components.
      observed: true,
      confidence: semantic?.confidence || confidence(match ? "candidate" : "inferred", match ? .86 : .52, match ? "固定网格位置与节点证据匹配" : "由固定构造网格推断，等待节点模板/OCR复核")
    };
  });
  const matched = rawMapping.length;
  return {
    nodes,
    mapping: rawMapping,
    transform,
    coverage: matched / Math.max(1, construction.nodes.length),
    confidence: confidence(matched >= construction.nodes.length * .72 ? "candidate" : "unknown", clamp(.35 + matched / Math.max(1, construction.nodes.length) * .6), "有限构造网格展开；节点语义由图标/OCR证据覆盖")
  };
}
