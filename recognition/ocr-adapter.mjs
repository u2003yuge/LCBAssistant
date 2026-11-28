import { matchFloorTitle } from "./floor-matcher.mjs";

// OCR is deliberately injected: the browser build stays dependency-free while
// Electron/native builds can provide Windows.Media.Ocr, Tesseract or MAA OCR.
export function extractOcrText(source, field) {
  if (!source) return "";
  if (typeof source.ocrText === "string" && field === "floor") return source.ocrText;
  if (source.ocrText && typeof source.ocrText[field] === "string") return source.ocrText[field];
  if (source.ocr && typeof source.ocr[field] === "string") return source.ocr[field];
  return "";
}

export function recognizeFloorTitle(source, { ocrAdapter = null, config } = {}) {
  const supplied = extractOcrText(source, "floor");
  const text = supplied || (typeof ocrAdapter?.recognize === "function" ? ocrAdapter.recognize({ source, region: "title" }) : "");
  return { ...matchFloorTitle(text, config), source: text ? (supplied ? "source-ocr" : "adapter") : "none", region: "title" };
}

export function recognizeActionPointsText(source, { ocrAdapter = null } = {}) {
  const supplied = extractOcrText(source, "actionPoints");
  const text = supplied || (typeof ocrAdapter?.recognize === "function" ? ocrAdapter.recognize({ source, region: "actionPoints" }) : "");
  const value = /^\d{1,2}$/.test(String(text).trim()) ? Number(text) : null;
  return { text: String(text || ""), value, source: text ? (supplied ? "source-ocr" : "adapter") : "none" };
}

/** Read a node label through the injected native OCR adapter. */
export function recognizeNodeLabel(source, { ocrAdapter = null, node = null, region = null, text = "" } = {}) {
  const supplied = text || source?.nodeTexts?.[node?.id] || source?.ocrText?.nodes?.[node?.id] || "";
  const result = supplied || (typeof ocrAdapter?.recognize === "function"
    ? ocrAdapter.recognize({ source, region: { kind: "node-label", ...region }, node })
    : "");
  if (result && typeof result === "object") return { text: String(result.text || ""), box: result.box || null, source: "adapter" };
  return { text: String(result || ""), box: null, source: result ? (supplied ? "source-ocr" : "adapter") : "none" };
}
