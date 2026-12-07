"use strict";

function collectAssetPaths(value, result = new Set()) {
  if (Array.isArray(value)) {
    value.forEach((item) => collectAssetPaths(item, result));
    return result;
  }
  if (!value || typeof value !== "object") return result;

  for (const [key, item] of Object.entries(value)) {
    if (key === "path" && typeof item === "string") {
      result.add(item.replaceAll("\\", "/").replace(/^\/+/, ""));
    } else if (item && typeof item === "object") {
      collectAssetPaths(item, result);
    }
  }
  return result;
}

module.exports = { collectAssetPaths };
