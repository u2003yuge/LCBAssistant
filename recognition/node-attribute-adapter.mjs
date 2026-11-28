import { matchNodeName } from "./node-matcher.mjs";

const bossAssets = Object.freeze({ shdbjg: "battleMidBossShdbjg", shsgzd: "battleMidBossShsgzd",
  shwksc: "battleMidBossShwksc", cadejo: "battleBossCadejo", shchmr: "battleBossShchmr", shorbb: "battleBossShorbb" });

export function recognitionSlotKey(value) {
  if (Number.isFinite(value?.row) && Number.isFinite(value?.column)) return `${Number(value.row)}:${Number(value.column)}`;
  const id = typeof value === "object" ? value?.id || value?.nodeId : value;
  const match = String(id || "").match(/r(\d+)-?c(\d+)$/i);
  return match ? `${Number(match[1])}:${Number(match[2])}` : null;
}

function nativeSemantic(result) {
  const bySlot = new Map();
  for (const item of result?.results || []) {
    if (!String(item?.id || "").startsWith("node:")) continue;
    const key = recognitionSlotKey(item.id);
    if (key) bySlot.set(key, item);
  }
  return bySlot;
}

function semanticUpdate(node, item) {
  if (!item) return node;
  const native = item.semantic || {};
  const text = String(item.text || native.prediction || "").trim();
  const accepted = native.accepted !== false && text && text !== "未知节点";
  const score = Number(item.confidence ?? native.confidence ?? 0);
  const detail = {
    id: item.id,
    text: text || "未知节点",
    rawText: item.rawText || native.raw || "",
    accepted,
    decision: item.decision || null,
    method: item.method || "maa-paddleocr",
    confidence: Number.isFinite(score) ? score : 0,
    margin: Number(native.margin ?? item.margin ?? 0),
    runnerUp: native.runnerUp || null,
    roi: item.roi || null,
    boxes: item.boxes || [],
    sourceTextBounds: item.sourceTextBounds || null,
    textEvidence: item.textEvidence || null
  };
  if (!accepted) {
    // A rejected OCR read is negative evidence, not a new node class. Keep
    // the strongest semantic already present in the fixed-grid/color result;
    // older versions replaced it with “待人工确认”, producing review nodes
    // on almost every animated or partially occluded frame.
    return { ...node, nativeSemantic: detail,
      evidence: node.evidence || "maa-paddleocr-rejected-retained-best",
      confidence: node.confidence || { level: "candidate", value: detail.confidence,
        reason: `OCR 未通过接受条件，沿用当前最高置信度结果${detail.decision ? `：${detail.decision}` : ""}` } };
  }
  const label = text === "空节点" ? "林间空地" : text;
  const matched = matchNodeName(label);
  return {
    ...node,
    type: matched.semanticType || "unknown",
    semanticType: matched.semanticType || "unknown",
    templateId: matched.value || node.templateId || null,
    displayName: matched.displayName || label,
    assetKey: matched.assetKey || node.assetKey,
    assetKeySource: "native-node-ocr",
    nativeSemantic: detail,
    semanticRejected: false,
    evidence: "maa-paddleocr-fixed-grid",
    confidence: {
      level: detail.confidence >= .8 ? "confirmed" : "candidate",
      value: detail.confidence,
      reason: `固定网格节点 OCR${detail.decision ? `：${detail.decision}` : ""}`
    }
  };
}

// Marker 02 and 03 use byte-identical artwork.  The native classifier keeps
// the honest result as an ambiguous 02/03 pair; for state tracking we still
// need a stable identity so the visible badge is not discarded.  Preserve
// the candidate list on the marker while using 02 as the canonical equivalent
// class (renderers can show the candidates as needed).
function canonicalMarker(marker) {
  if (!marker) return null;
  if (marker.markerId) return marker;
  const candidates = (marker.candidates || []).map(value => String(value || "").trim());
  if (marker.status === "ambiguous" && candidates.includes("rogue_6_bubble_02")
      && candidates.includes("rogue_6_bubble_03")) {
    return { ...marker, markerId: "rogue_6_bubble_02", displayName: marker.displayName || "未知标记（02/03）" };
  }
  return marker;
}

export function mergeNativeNodeAttributes(observation, result) {
  const semantics = nativeSemantic(result);
  const bosses = new Map((result?.bosses || []).map(item => [recognitionSlotKey(item.nodeId), item]));
  const markers = new Map((result?.nodeMarkers?.markers || []).map(item => [recognitionSlotKey(item.nodeId), canonicalMarker(item)]));
  const update = node => {
    const key = recognitionSlotKey(node);
    const boss = bosses.get(key);
    const marker = markers.get(key);
    let updated = semanticUpdate(node, semantics.get(key));
    if (marker) updated = { ...updated, nodeMarker: marker, markerId: marker.markerId || null,
      markerCandidates: marker.candidates || [], markerStatus: marker.status };
    if (!boss) return updated;
    if (boss.status !== "confirmed" || !bossAssets[boss.bossId]) return { ...updated, bossEvidence: boss };
    return { ...updated, bossId: boss.bossId, bossEvidence: boss, assetKey: bossAssets[boss.bossId], assetKeySource: "cv-template" };
  };
  observation.nodes = (observation.nodes || []).map(update);
  if (observation.map) observation.map.nodes = observation.nodes;
  observation.constructionCandidates = (observation.constructionCandidates || []).map(candidate => ({
    ...candidate,
    grid: Array.isArray(candidate.grid) ? candidate.grid.map(update) : candidate.grid
  }));
  observation.diagnostics.nodeAttributes = { bosses: result?.bosses || [], core: result?.coreDetection || null,
    nodeMarkers: result?.nodeMarkers || null, semanticResults: [...semantics.values()] };
  return observation;
}
