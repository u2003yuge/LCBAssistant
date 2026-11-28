// Contract shared by the renderer and the optional desktop OpenCV sidecar.
// The renderer only supplies project-relative template paths and small, already
// detected node ROIs. The desktop process validates both before invoking native code.
export const CV_NODE_MATCHER_ENGINE = "opencv-hybrid";
export const CV_NODE_MATCHER_ALGORITHM = "MAA masked multi-scale template matching + ORB/BFMatcher(Hamming)/Lowe/RANSAC fallback";

export function emptyCvMatchResult(reason = "OpenCV ORB matcher runtime unavailable") {
  return {
    available: false,
    engine: "canvas-fallback",
    algorithm: CV_NODE_MATCHER_ALGORITHM,
    elapsedMs: 0,
    templateMatchMs: 0,
    matches: [],
    reason
  };
}

export function nodeTemplateRequests(assetManifest, candidates = []) {
  const nodes = assetManifest?.nodes || {};
  const nodeTemplates = Object.entries(nodes)
    .filter(([assetKey, asset]) => asset?.path && !String(assetKey).toLowerCase().startsWith("player") && !asset.recognitionOnly && /\.(png|webp|jpe?g)$/i.test(asset.path))
    .map(([assetKey, asset]) => ({ id: assetKey, assetKey, path: `assets/${String(asset.path).replace(/^assets[\\/]/, "")}` }));
  const playerTemplates = Object.entries(assetManifest?.recognition?.player || {})
    .filter(([, asset]) => asset?.path && /\.(png|webp|jpe?g)$/i.test(asset.path))
    .map(([key, asset]) => ({ id: `player-${key}`, assetKey: `player${key[0].toUpperCase()}${key.slice(1)}`, path: `assets/${String(asset.path).replace(/^assets[\\/]/, "")}` }));
  // Keep player templates out of the ordinary node request.  Cursor art and
  // the focus ring overlap a node by design; allowing either to compete in
  // node semantic Top-1 is a category error and caused false node labels.
  return {
    templates: nodeTemplates,
    playerTemplates,
    candidates: candidates.map((item) => ({ id: item.id, x: Math.round(item.x), y: Math.round(item.y), width: Math.max(48, Math.round(item.width || 112)), height: Math.max(48, Math.round(item.height || 112)) }))
  };
}
