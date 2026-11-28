export const FULL_RECOGNITION_PIPELINE_VERSION = "canny-maa-v126";

/** Small payload for the high-frequency live gate; it needs no map catalog. */
export function buildFastFrameProbeRequest({
  imageDataUrl = "",
  selectedWindow = "",
  frameCacheKey = ""
} = {}) {
  const sourceKey = String(selectedWindow || "selected");
  const staticCacheKey = /^(?:window|screen):/.test(sourceKey)
    ? sourceKey : `window:${sourceKey}`;
  return {
    pipelineVersion: FULL_RECOGNITION_PIPELINE_VERSION,
    imageDataUrl,
    normalizeFrame: false,
    fastFrameProbe: true,
    staticCacheKey,
    frameCacheKey,
    reuseDecodedFrame: false,
    deferDecodedFrameCache: true
  };
}

const ACTION_POINT_REGIONS = Object.freeze([
  Object.freeze({
    id: "actionPoints",
    withoutDet: true,
    digitOnly: true,
    roi: Object.freeze({ x: 1152, y: 114, width: 58, height: 82 })
  }),
  Object.freeze({
    id: "actionPointsShifted",
    withoutDet: true,
    digitOnly: true,
    roi: Object.freeze({ x: 1119, y: 110, width: 63, height: 64 })
  }),
  Object.freeze({
    id: "actionPointsWindowFrame",
    withoutDet: true,
    digitOnly: true,
    roi: Object.freeze({ x: 1114, y: 126, width: 56, height: 57 })
  })
]);

/** Build the single full-quality request used by browser and Electron flows. */
export function buildFullRecognitionRequest({
  imageDataUrl = "",
  monitored = false,
  sourceScale = 1,
  selectedWindow = "",
  constructions = [],
  nodeLexicon = [],
  playerTemplates = [],
  originalFrame = false
} = {}) {
  return {
    pipelineVersion: FULL_RECOGNITION_PIPELINE_VERSION,
    imageDataUrl,
    normalizeFrame: false,
    nodeIconSourceScale: Number.isFinite(sourceScale) && sourceScale > 0 ? sourceScale : 1,
    recognizeConstruction: true,
    autoNodeSemantics: true,
    recognizeBosses: true,
    recognizeNodeMarkers: true,
    autoPlayerGrid: true,
    playerTemplates,
    playerRegion: { x: 79, y: 95, width: 1022, height: 504 },
    // Independent player-position gate: weak/occluded marker matches are
    // rejected instead of snapping to the next-best grid node.
    playerThreshold: .58,
    reuseStaticRecognition: Boolean(monitored),
    staticCacheKey: monitored ? `window:${selectedWindow || "selected"}` : "",
    // Keep the fixed-grid construction/semantic cache hot for several
    // minutes of monitoring. The fast gate still invalidates it immediately
    // on a scene or node change; the old 30-hit refresh caused needless full
    // construction ranking during long stable streams.
    staticCacheMaxHits: 180,
    constructionCatalog: constructions,
    nodeLexicon,
    batchMaxWidth: 96,
    regions: ACTION_POINT_REGIONS.filter((region) => originalFrame || region.id !== "actionPointsWindowFrame")
      .map((region) => ({ ...region, roi: { ...region.roi } }))
  };
}

export function selectActionPointOcr(results = []) {
  const candidates = results.filter(({ id, text, confidence }) =>
    ACTION_POINT_REGIONS.some((region) => region.id === id)
    && /^\d{1,2}$/.test(String(text || "").trim()) && Number(confidence) >= .82);
  return candidates.sort((first, second) => Number(second.confidence) - Number(first.confidence))[0] || null;
}
