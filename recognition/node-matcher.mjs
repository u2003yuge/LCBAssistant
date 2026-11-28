import defaultConfig from "../config/node-recognition.json" with { type: "json" };
import { confidence } from "./contracts.mjs";

export function normalizeNodeText(value) {
  return String(value ?? "").normalize("NFKC").replace(/[\s·•:：|/\\_-]+/g, "").toUpperCase();
}

export function matchNodeName(text, config = defaultConfig) {
  const normalized = normalizeNodeText(text);
  if (!normalized) return { value: null, confidence: confidence("unknown", 0, "节点名称区域没有 OCR 文本") };
  const matches = (config.templates || []).map((template) => ({ template, length: Math.max(0, ...(template.aliases || [template.displayName]).filter((alias) => normalized.includes(normalizeNodeText(alias))).map((alias) => normalizeNodeText(alias).length)) })).filter((item) => item.length > 0).sort((a, b) => b.length - a.length);
  if (!matches.length) return { value: null, displayName: String(text).trim(), semanticType: "unknown", assetKey: "unknown", confidence: confidence("candidate", .42, "OCR 已读到中文，但未命中节点词表"), text: String(text) };
  const topLength = matches[0].length;
  const top = matches.filter((item) => item.length === topLength);
  if (top.length !== 1) return { value: null, candidates: top.map((item) => item.template.id), confidence: confidence("candidate", .35, "节点名称命中多个同长度语义"), text: String(text) };
  const template = top[0].template;
  return { value: template.id, displayName: template.displayName, semanticType: template.semanticType, assetKey: template.assetKey, confidence: confidence("confirmed", .9, "中文节点名称命中白名单"), text: String(text) };
}

export function classifyHue(hue, config = defaultConfig) {
  const templates = (config.templates || []).filter((template) => template.hue);
  const match = templates.find((template) => {
    const ranges = Array.isArray(template.hue[0]) ? template.hue : [template.hue];
    return ranges.some(([min, max]) => hue >= min && hue <= max);
  });
  if (!match) return { value: null, confidence: confidence("unknown", 0, "颜色不在节点模板范围") };
  return { value: match.id, displayName: match.displayName, semanticType: match.semanticType, assetKey: match.assetKey, confidence: confidence("candidate", .45, "颜色模板命中，等待中文名称或图标模板复核") };
}

// Combine independent evidence without allowing a weak colour guess to
// overwrite a confirmed OCR/template result.  This is intentionally exported
// so desktop OCR bridges and regression tests can use the same policy.
export function fuseNodeEvidence({ ocr = null, icon = null, expected = null, rejectOnConflict = false } = {}) {
  const ocrKnown = Boolean(ocr?.semanticType && ocr.semanticType !== "unknown");
  const iconKnown = Boolean(icon?.semanticType && icon.semanticType !== "unknown");
  const expectedKnown = Boolean(expected && expected !== "unknown");
  if (ocrKnown && iconKnown && ocr.semanticType !== icon.semanticType) {
    const ocrConfirmed = ocr.confidence?.level === "confirmed" || Number(ocr.confidence?.value) >= .86;
    const iconStrong = icon.confidence?.level === "confirmed" || Number(icon.confidence?.value) >= .82;
    if (rejectOnConflict && ocrConfirmed && iconStrong) return { value: null, semanticType: "unknown", type: "unknown", displayName: "待人工确认", confidence: confidence("unknown", 0, "OCR 与图标强证据冲突，已拒识"), evidence: "ocr-icon-conflict-rejected", conflict: true, rejected: true };
    if (ocrConfirmed && !iconStrong) return { ...ocr, evidence: "ocr-over-icon", conflict: true };
    if (iconStrong && !ocrConfirmed) return { ...icon, evidence: "icon-over-ocr", conflict: true };
    if (rejectOnConflict) return { value: null, semanticType: "unknown", type: "unknown", displayName: "待人工确认", confidence: confidence("unknown", 0, "OCR 与图标语义冲突，已拒识"), evidence: "ocr-icon-conflict-rejected", conflict: true, rejected: true };
    // When both are usable, retain the stronger score instead of converting
    // an ordinary disagreement into an artificial review/unknown state.
    const ocrScore = Number(ocr.confidence?.value || 0);
    const iconScore = Number(icon.confidence?.value || 0);
    return ocrScore >= iconScore
      ? { ...ocr, evidence: "ocr-over-icon-score", conflict: true }
      : { ...icon, evidence: "icon-over-ocr-score", conflict: true };
  }
  if (ocrKnown) return { ...ocr, evidence: iconKnown ? "ocr+icon" : "ocr", conflict: false };
  if (iconKnown) return { ...icon, evidence: expectedKnown && icon.semanticType === expected ? "icon+construction" : "icon", conflict: false };
  if (expectedKnown) return { semanticType: expected, type: expected, evidence: "construction", conflict: false };
  return { value: null, semanticType: "unknown", type: "unknown", evidence: "none", conflict: false };
}

export { defaultConfig as NODE_RECOGNITION_CONFIG };
