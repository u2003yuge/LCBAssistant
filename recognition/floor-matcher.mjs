import defaultConfig from "../config/floor-recognition.json" with { type: "json" };
import { clamp, confidence } from "./contracts.mjs";

export function normalizeOcrText(value) {
  return String(value ?? "").normalize("NFKC").replace(/[\s·•:：|/\\_-]+/g, "").toUpperCase();
}

function matchesAlias(text, alias) {
  const normalizedAlias = normalizeOcrText(alias);
  return normalizedAlias.length > 0 && text.includes(normalizedAlias);
}

export function matchFloorTitle(text, config = defaultConfig) {
  const normalized = normalizeOcrText(text);
  if (!normalized) return { value: null, confidence: confidence("unknown", 0, "标题区域没有 OCR 文本") };
  const matches = (config.templates || []).filter((template) => (template.aliases || [template.name, template.roman]).some((alias) => matchesAlias(normalized, alias)));
  if (!matches.length) return { value: null, confidence: confidence("unknown", 0, "OCR 文本与已配置楼层名称不匹配"), text: String(text) };
  const unique = [...new Map(matches.map((item) => [item.id, item])).values()];
  if (unique.length > 1) return { value: null, candidates: unique.map((item) => item.id), confidence: confidence("candidate", .35, "OCR 文本同时命中多个楼层别名"), text: String(text) };
  const template = unique[0];
  const exactName = matchesAlias(normalized, template.name);
  return { value: template.id, roman: template.roman, name: template.name, context: template.context || null, confidence: confidence(exactName ? "confirmed" : "candidate", exactName ? .94 : .72, exactName ? "中文楼层名称命中" : "楼层编号/别名命中"), text: String(text) };
}

export function floorTemplate(id, config = defaultConfig) {
  return (config.templates || []).find((template) => template.id === id) || null;
}

export { defaultConfig as FLOOR_RECOGNITION_CONFIG };
