function normalizedOperatorLabel(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function classifyOperatorAnimation(file, manifest, normalizeAnimationKey, pathApi = require("node:path")) {
  const key = normalizeAnimationKey(file);
  const supported = /^(?:default|idle|move|attack|die|interact|relax|sit|sleep|special|revive|takeoff|take_off|land|start|begin|loop|end)(?:_\d+)?$/.test(key)
    || /^skill(?:_\d+)?(?:_(?:begin|loop|end))?$/.test(key)
    || /^[abc]_(?:default|idle|move|attack|die|interact|relax|sit|sleep|special|revive|takeoff|land)(?:_\d+)?$/.test(key);
  if (!supported) throw new Error(`无法从文件名识别动画类型：${pathApi.basename(file)}`);
  const stem = pathApi.basename(file, pathApi.extname(file)).replace(/[-_]x\d+$/i, "");
  const prefix = stem.replace(/[-_](?:skill(?:[-_]\d+)?(?:[-_](?:begin|loop|end))?|default|idle|move|attack|die|interact|relax|sit|sleep|special|revive|take_?off|takeoff|land|start|begin|loop|end)(?:[-_]\d+)?$/i, "").replace(/[-_]+$/, "");
  const entries = Object.entries(manifest.operators || {}).map(([id, definition]) => {
    const display = String(definition.displayName || id);
    const split = display.split(" · ");
    const characterName = definition.characterName || split[0];
    const skinName = definition.skinName || split.slice(1).join(" · ") || "默认";
    return { id, definition, characterName, skinName, aliases: [id, display, `${characterName}${skinName}`, `${characterName}-${skinName}`, `${characterName}_${skinName}`] };
  });
  const normalizedPrefix = normalizedOperatorLabel(prefix);
  const existing = entries
    .filter((entry) => entry.aliases.some((alias) => normalizedOperatorLabel(alias) === normalizedPrefix))
    .sort((a, b) => Math.max(...b.aliases.map((alias) => normalizedOperatorLabel(alias).length)) - Math.max(...a.aliases.map((alias) => normalizedOperatorLabel(alias).length)))[0];
  if (existing) return { ...existing, key, prefix };
  const splitAt = prefix.search(/[-_]/);
  const characterName = splitAt > 0 ? prefix.slice(0, splitAt) : prefix;
  const skinName = splitAt > 0 ? prefix.slice(splitAt + 1).replace(/[-_]+/g, "-") : "默认";
  const id = `${characterName}_${skinName}`.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^[_-]+|[_-]+$/g, "").slice(0, 64);
  if (!id) throw new Error(`无法从文件名判断角色与皮肤：${pathApi.basename(file)}`);
  return { id, definition: null, characterName, skinName, key, prefix };
}

module.exports = { classifyOperatorAnimation, normalizedOperatorLabel };
