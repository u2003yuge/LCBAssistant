export const RECOGNITION_VERSION = "0.1.0";

export const NORMALIZED_REGIONS = Object.freeze({
  // The playable BlackFlow map is the central panel. Excluding the left
  // navigation rail, top HUD and right action panel prevents their saturated
  // artwork from becoming fake node candidates and gives construction
  // ranking a stable coordinate frame across screenshots.
  // The widest BlackFlow constructions use the registered 5x10 grid whose
  // outer node centres are at x=121 and x=1028 on the normalized 1280px
  // frame.  The former crop began at x=205, silently removing the first
  // column before the colour/anchor detector and making 5x10 layouts look
  // like their central 5x7 subset.  Keep the gameplay panel, but cover every
  // registered fixed-grid centre and its local template ROI.
  map: { x: 0.07, y: 0.16, width: 0.77, height: 0.68 },
  actionPoints: { x: 0.86, y: 0.10, width: 0.12, height: 0.20 },
  // Kept below the 行动力 label and away from the refresh button.
  // The action counter is the large white numeral to the right of the
  // 行动力 label.  Keep the ROI tight so the adjacent icon, refresh button
  // and blue movement-artifact art cannot be mistaken for digit strokes.
  // The HUD is right-aligned to the captured game viewport.  On narrower
  // 16:9-ish screenshots the counter moves left by ~25 px after normalization;
  // cover that drift while the recognizer's geometry filter excludes the icon.
  actionDigit: { x: 0.840, y: 0.165, width: 0.110, height: 0.145 },
  artifacts: { x: 0.13, y: 0.88, width: 0.58, height: 0.12 }
});

export function clamp(value, minimum = 0, maximum = 1) {
  return Math.max(minimum, Math.min(maximum, value));
}

export function toPixels(region, width, height) {
  return {
    x: Math.round(region.x * width),
    y: Math.round(region.y * height),
    width: Math.max(1, Math.round(region.width * width)),
    height: Math.max(1, Math.round(region.height * height))
  };
}

export function confidence(level, value, reason = "") {
  return { level, value: clamp(value), reason };
}

export function emptyObservation(frame) {
  return {
    version: RECOGNITION_VERSION,
    createdAt: new Date().toISOString(),
    frame,
    regions: {},
    floor: { value: null, confidence: confidence("unknown", 0, "已配置楼层模板，但尚未取得标题 OCR 文本") },
    actionPoints: { value: null, confidence: confidence("unknown", 0, "未找到可确认的行动力数字") },
    player: { point: null, nearestNode: null, confidence: confidence("unknown", 0, "未找到玩家锚点") },
    nodes: [],
    edges: [],
    currentNode: null,
    areaEffect: null,
    map: { floor: null, constructionId: null, nodes: [], edges: [], transform: null, confidence: confidence("unknown", 0, "地图构造尚未确定") },
    artifacts: { active: null, slots: [], count: 0, confidence: confidence("unknown", 0, "未检测到已装载加工品") },
    constructionCandidates: [],
    diagnostics: { warnings: [], nodeCandidates: [], playerCandidates: [], coloredNodeCount: 0, anchorNodeCount: 0 }
  };
}
