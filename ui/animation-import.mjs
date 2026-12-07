const KNOWN_ACTION = /(?:^|[-_])(?:([abclr])[-_])?((?:skill(?:[-_]\d+)?(?:[-_](?:begin|start|loop|end))?)|(?:default|idle|move|attack|die|death|interact|relax|sit|sleep|special|revive|take[-_]?off|land|start|begin|loop|end|stun|hurt|hit)(?:[-_]\d+)?(?:[-_](?:begin|loop|end))?)$/i;
const NAMED_ACTION = /-([a-z][a-z0-9]*(?:_[a-z0-9]+)*)$/i;

export function animationImportName(fileName) {
  const name = String(fileName).split(/[\\/]/).at(-1).normalize("NFKC").trim();
  const extension = /\.webm(?:\s*\(\d+\))*$/i;
  if (!extension.test(name)) throw new Error(`动画导入需要 WebM 文件：${name}`);
  const stem = name.replace(extension, "").replace(/(?:\s*\(\d+\))*$/, "")
    .replace(/[-_]x\d+(?:\.\d+)?$/i, "");
  const match = stem.match(KNOWN_ACTION) || stem.match(NAMED_ACTION);
  if (!match) throw new Error(`无法从文件名识别动画动作：${name}`);
  const key = (match[2] ? [match[1], match[2]].filter(Boolean).join("_") : match[1])
    .toLowerCase().replace(/-/g, "_").replace(/^take_off/, "takeoff");
  if (/^(?:[abclr]_)?(?:start|die|death)(?:_|$)/.test(key)) {
    throw new Error(`Start 和 Die 动画不参与导入：${name}`);
  }
  return { key, prefix: stem.slice(0, match.index).replace(/[-_]+$/, "") };
}

export function isRandomOperatorAnimation(key) {
  return !/^(?:[abclr]_)?(?:default|idle|relax|move)(?:_\d+)?$/.test(key);
}

function normalizedLabel(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export function classifyOperatorAnimation(file, manifest) {
  const { key, prefix } = animationImportName(file);
  const splitAt = prefix.search(/[-_]/);
  const character = splitAt > 0 ? prefix.slice(0, splitAt).trim() : prefix.trim();
  const skin = splitAt > 0 ? prefix.slice(splitAt + 1).trim().replace(/[-_]+/g, "-") : "默认";
  if (!character || !skin) throw new Error(`无法从文件名判断角色与皮肤：${file}`);

  const normalizedPrefix = normalizedLabel(prefix);
  for (const [id, definition] of Object.entries(manifest.operators || {})) {
    const [name, ...skinParts] = String(definition.displayName || id).split(" · ");
    const characterName = definition.characterName || name;
    const skinName = definition.skinName || skinParts.join(" · ") || "默认";
    if ([id, definition.displayName, characterName + skinName].some(alias => normalizedLabel(alias) === normalizedPrefix)) {
      return { id, key, characterName, skinName };
    }
  }
  const id = `${character}_${skin}`.toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/^[_-]+|[_-]+$/g, "").slice(0, 64);
  if (!id || Object.hasOwn(Object.prototype, id) || id === "prototype") throw new Error("角色或动作名称无效。");
  return { id, key, characterName: character, skinName: skin };
}

export function planAnimationImports(files, classify) {
  const slots = new Map();
  const rejected = [];
  for (const source of files) {
    try {
      const item = classify(typeof source === "string" ? source : source.name);
      slots.set(`${item.id}:${item.key}`, { ...item, source });
    } catch (error) {
      rejected.push(error.message);
    }
  }
  return { planned: [...slots.values()], rejected };
}
