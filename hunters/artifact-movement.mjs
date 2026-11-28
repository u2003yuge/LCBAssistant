import { gridRangeNodes } from "./grid-ranges.mjs";

export const MOVEMENT_ARTIFACTS = Object.freeze([
  { id: "m01", number: 1, name: "报废轮子", range: "axis-2", uses: 1, requiresActionPoints: true },
  { id: "m02", number: 2, name: "报废假肢", range: "adjacent-8", uses: 1, requiresActionPoints: true },
  { id: "m03", number: 3, name: "标准引擎", range: "adjacent-8", uses: 3, requiresActionPoints: true },
  { id: "m04", number: 4, name: "重弹簧", range: "nearby-12", uses: 1, requiresActionPoints: false, carryToNextArea: false },
  { id: "m05", number: 5, name: "气垫底座", range: "nearby-12", uses: 2, requiresActionPoints: true },
  { id: "m06", number: 6, name: "试作外骨骼", range: "axis-3", uses: 2, requiresActionPoints: true },
  { id: "m07", number: 7, name: "小八界", range: "random-noncombat", uses: 1, requiresActionPoints: false, carryToNextArea: false },
  { id: "m08", number: 8, name: "一次性喷气背包", range: "any", uses: 1, requiresActionPoints: false },
  { id: "m09", number: 9, name: "老妈妈的融雪", range: "noncombat", uses: 1, requiresActionPoints: true, bonus: { hope: 2 } },
  { id: "m10", number: 10, name: "坎诺特的触须", range: "merchant", uses: 2, requiresActionPoints: true, bonus: { ingots: 4 } },
  { id: "m11", number: 11, name: "结构性原理", range: "any", uses: 3, requiresActionPoints: true },
  { id: "m12", number: 12, name: "“简易遥控器”", range: "adjacent-8", uses: 1, requiresActionPoints: false, bonus: { actionPoints: 3 } },
  { id: "m13", number: 13, name: "紧急逃生座椅", range: "terminal", uses: 1, requiresActionPoints: true, requiresObservedTarget: true },
  { id: "m14", number: 14, name: "力反馈方向盘", range: "row-or-column", uses: 2, requiresActionPoints: true },
  { id: "m15", number: 15, name: "鸣笛", range: "nearby-12-combat", uses: 1, requiresActionPoints: true },
  { id: "m16", number: 16, name: "坎诺特特快", range: "incident-to-merchant", uses: 1, requiresActionPoints: true },
]);

export function resolveMovementArtifact(value) {
  const normalize = (text) => String(text || "").trim().toLowerCase().replace(/[“”\"\s]/g, "").replace("试做", "试作");
  const input = normalize(value);
  return MOVEMENT_ARTIFACTS.find((item) => item.id === input || normalize(item.name) === input) || null;
}

export function isCombatArtifactNode(node) {
  return Boolean(node && (
    ["battle", "battle_normal", "battle_elite", "battle_boss", "final", "dangerous_enemy"].includes(node.type)
    || [2, 3].includes(Number(node.typeCode))
  ));
}

function isMerchantNode(node, memory = {}) {
  return Boolean(node && (
    ["shop", "secret_shop"].includes(node.type)
    || /诡意行商|秘境行商|merchant|shop/i.test(String(node.displayName || ""))
    || (memory.artifactShopNodeIds || []).includes(node.id)
  ) && node.type !== "emergency_aid");
}

function isIncidentNode(node) {
  return Boolean(node && (node.type === "event" || node.type === "incident" || node.displayName === "不期而遇"));
}

export function artifactMoveCandidates({ nodes = [], position, artifact, memory = {} } = {}) {
  const current = nodes.find((node) => node.id === position);
  const definition = MOVEMENT_ARTIFACTS.find((item) => item.id === artifact);
  if (!current || !definition) return [];
  const dr = (node) => Math.abs(Number(node.row) - Number(current.row));
  const dc = (node) => Math.abs(Number(node.column) - Number(current.column));
  const chebyshev = (node) => Math.max(dr(node), dc(node));
  const observed = (node) => node.observed !== false && node.isObserved !== false && node.visible !== false;
  let candidates = nodes.filter((node) => node.id !== position && node.disabled !== true && node.blocked !== true);
  switch (definition.range) {
    case "axis-2":
    case "axis-3": {
      const limit = definition.range === "axis-2" ? 2 : 3;
      candidates = candidates.filter((node) => chebyshev(node) <= limit && (dr(node) === 0 || dc(node) === 0));
      break;
    }
    case "adjacent-8": candidates = candidates.filter((node) => chebyshev(node) <= 1); break;
    case "nearby-12": {
      const rangeIds = new Set(gridRangeNodes(nodes, position, 12, { includeCenter: false }).map((node) => node.id));
      candidates = candidates.filter((node) => rangeIds.has(node.id));
      break;
    }
    case "random-noncombat":
    case "noncombat": candidates = candidates.filter((node) => !isCombatArtifactNode(node)); break;
    case "merchant": candidates = candidates.filter((node) => isMerchantNode(node, memory) && observed(node)); break;
    case "terminal": candidates = candidates.filter((node) => observed(node) && (
      ["final", "exit_path"].includes(node.type)
      || node.displayName === "险路小径"
      || node.displayName === "险路恶敌"
      || Number(node.typeCode) === 3
    )); break;
    case "row-or-column": candidates = candidates.filter((node) => dr(node) === 0 || dc(node) === 0); break;
    case "nearby-12-combat": {
      const rangeIds = new Set(gridRangeNodes(nodes, position, 12, { includeCenter: false }).map((node) => node.id));
      candidates = candidates.filter((node) => rangeIds.has(node.id) && isCombatArtifactNode(node)
        && node.type !== "final" && node.displayName !== "险路尽头");
      break;
    }
    case "incident-to-merchant": candidates = candidates.filter(isIncidentNode); break;
    case "any": break;
    default: return [];
  }
  return candidates;
}

export function artifactMoveTarget(context, position, artifact, candidates, preference = "player") {
  if (!candidates.length) return null;
  if (artifact === "m07" && preference !== "geometry") {
    const random = typeof context.random === "function" ? context.random : Math.random;
    return candidates[Math.min(candidates.length - 1, Math.max(0, Math.floor(random() * candidates.length)))];
  }
  return [...candidates].sort(artifactTargetComparator(context, position, preference))[0];
}

function artifactTargetComparator(context, position, preference) {
  const current = context.nodes.find((node) => node.id === position);
  const manhattan = (node) => Math.abs(Number(node.row) - Number(current.row)) + Math.abs(Number(node.column) - Number(current.column));
  const distances = context.lineDistances || {};
  if (preference === "geometry") {
    const player = context.nodes.find((node) => node.id === context.player);
    const geometricDistance = (node) => Math.hypot(Number(node.row) - Number(player?.row), Number(node.column) - Number(player?.column));
    return (first, second) => geometricDistance(first) - geometricDistance(second)
      || manhattan(first) - manhattan(second) || String(first.id).localeCompare(String(second.id));
  }
  return (first, second) =>
    Number(distances[first.id] ?? Number.MAX_SAFE_INTEGER) - Number(distances[second.id] ?? Number.MAX_SAFE_INTEGER)
    || manhattan(first) - manhattan(second)
    || String(first.id).localeCompare(String(second.id));
}

// Search only the uses still available. Each edge is one legal artifact use,
// so gaps in the map cannot turn an unlimited-use route into a valid shortcut.
export function artifactMovePlan(context, position, artifact, {
  remainingUses = MOVEMENT_ARTIFACTS.find((item) => item.id === artifact)?.uses ?? 0,
  preference = "player", excludedNodeIds = [], stolen = false,
} = {}) {
  if (!Number.isInteger(remainingUses) || remainingUses <= 0) return [];
  const nodes = context.nodes || [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (!byId.has(position)) return [];
  const memory = context.memory || {};
  const excluded = new Set(excludedNodeIds);
  const candidatesByPosition = new Map();
  const candidatesAt = (from) => {
    if (candidatesByPosition.has(from)) return candidatesByPosition.get(from);
    let candidates = artifactMoveCandidates({ nodes, position: from, artifact, memory });
    if (stolen && artifact === "m07") {
      const player = byId.get(context.player);
      candidates = player && player.id !== from ? [player] : [];
    }
    if (stolen && artifact === "m16" && !candidates.length) {
      candidates = artifactMoveCandidates({ nodes, position: from, artifact: "m10", memory });
    }
    candidates = candidates.filter((node) => !excluded.has(node.id));
    candidatesByPosition.set(from, candidates);
    return candidates;
  };
  if (artifact === "m07" && preference !== "geometry") {
    const target = artifactMoveTarget(context, position, artifact, candidatesAt(position), preference);
    return target ? [target] : [];
  }
  const player = byId.get(context.player);
  const distance = preference === "geometry"
    ? (node) => player ? Math.hypot(node.row - player.row, node.column - player.column) : Number.MAX_SAFE_INTEGER
    : (node) => Number(context.lineDistances?.[node.id] ?? Number.MAX_SAFE_INTEGER);
  const plansByUses = new Map();
  const bestPlan = (from, uses) => {
    if (!uses) return [];
    const key = JSON.stringify([from, uses]);
    if (plansByUses.has(key)) return plansByUses.get(key);
    const compareFirst = artifactTargetComparator(context, from, preference);
    const plans = candidatesAt(from).map((next) => [next,
      ...(next.id === context.player ? [] : bestPlan(next.id, uses - 1)),
    ]);
    plans.sort((first, second) => {
      const firstHit = first.at(-1).id === context.player;
      const secondHit = second.at(-1).id === context.player;
      if (firstHit !== secondHit) return firstHit ? -1 : 1;
      if (firstHit) return first.length - second.length || compareFirst(first[0], second[0]);
      return second.length - first.length
        || distance(first.at(-1)) - distance(second.at(-1))
        || compareFirst(first[0], second[0]);
    });
    const result = plans[0] || [];
    plansByUses.set(key, result);
    return result;
  };
  return bestPlan(position, remainingUses);
}
