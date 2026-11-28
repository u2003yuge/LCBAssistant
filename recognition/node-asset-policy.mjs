export const FLOOR_THREE_BOSS_ASSETS = Object.freeze([
  "battleMidBossShdbjg",
  "battleMidBossShsgzd",
  "battleMidBossShwksc"
]);

const BOSS_ASSETS = new Set([
  ...FLOOR_THREE_BOSS_ASSETS,
  "battleBossCadejo",
  "battleBossShchmr",
  "battleBossShorbb"
]);

const NODE_ASSET_BY_TYPE = Object.freeze({
  empty: "empty",
  battle: "battleNormal",
  battle_normal: "battleNormal",
  battle_elite: "battleElite",
  final: "final",
  door: "door",
  portal: "door",
  event: "incident",
  shop: "shop",
  secret_shop: "scrapShop",
  rest: "rest",
  light: "light",
  wish: "wish",
  loss_gain: "sacrifice",
  wonderland: "portal",
  emergency_aid: "employ",
  resident: "battleSavage",
  scout: "expedition",
  fate: "story",
  unknown_fierce: "hideBattle",
  unknown_occult: "hideInvisible",
  unknown: "unknown",
  duel: "duel",
  exit_path: "evacuate"
});

function stableIndex(seed, size) {
  let hash = 0;
  for (const character of String(seed || "")) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return hash % Math.max(1, size);
}

export function bossAssetForFloor(floor, seed = "") {
  if (Number(floor) === 3) return FLOOR_THREE_BOSS_ASSETS[stableIndex(seed, FLOOR_THREE_BOSS_ASSETS.length)];
  if (Number(floor) === 5) return "battleBossCadejo";
  if (Number(floor) === 6) return "battleBossShchmr";
  return "battleBossCadejo";
}

export function resolveNodeAssetKey(node, floor) {
  const type = node?.semanticType || node?.type;
  const fixedBoss = type === "battle_boss" || (type === "battle" && Number(node?.typeCode) === 3);
  if (fixedBoss) {
    if ((node?.assetKeySource === "cv-template" || node?.assetKeySource === "manual-boss-option") && BOSS_ASSETS.has(node.assetKey)) return node.assetKey;
    return bossAssetForFloor(floor, node?.id);
  }
  // Semantic type is the source of truth for the displayed icon. Previously a
  // stale template assetKey could override it, causing e.g. “失与得” and
  // “命运所指” to render as “得偿所愿”. Keep aliases only where they are
  // truly the same node concept (battle/battle_normal and door/portal).
  return NODE_ASSET_BY_TYPE[type] || "unknown";
}
