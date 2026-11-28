import { HunterBase } from "./HunterBase.mjs";
import { floorLockColumn, floorLockCovers, gridRangeNodes } from "./grid-ranges.mjs";
import { artifactMoveCandidates, artifactMovePlan, MOVEMENT_ARTIFACTS } from "./artifact-movement.mjs";
import { extendFirewallTrail } from "./firewall.mjs";
import { directionStep, diagonalArtilleryNodes, THREAD_DIRECTIONS } from "./thread-control.mjs";
import { cressonFlowerbedCommand } from "../effects/flowerbed.mjs";

/*
 * The original prototype only needed one shortest-path hunter.  The real
 * BlackFlow roster contains several families with small, stateful twists.
 * This module keeps those rules declarative: a hunter receives a snapshot of
 * the map and returns commands; the application remains responsible for
 * changing session state, drawing tokens and applying effects.
 */

function nodesOf(context) { return Array.isArray(context.nodes) ? context.nodes : []; }
function nodeById(context, id) { return nodesOf(context).find((node) => node.id === id) || null; }
function memoryOf(context) { return context.memory && typeof context.memory === "object" ? context.memory : {}; }
function randomOf(context) { return typeof context.random === "function" ? context.random : Math.random; }

function twistedDestination(context, nodeId) {
  const link = (context.twistedLinks || []).find(([from, to]) => from === nodeId || to === nodeId);
  return link ? (link[0] === nodeId ? link[1] : link[0]) : null;
}

function isTwistedPair(context, first, second) {
  return (context.twistedLinks || []).some(([from, to]) =>
    (from === first && to === second) || (from === second && to === first));
}

function adjacency(context, includeTwisted = true) {
  const map = new Map(nodesOf(context).map((node) => [node.id, []]));
  for (const edge of context.edges || []) {
    const [from, to] = edge || [];
    if (map.has(from) && map.has(to)) { map.get(from).push(to); map.get(to).push(from); }
  }
  if (includeTwisted) for (const [from, to] of context.twistedLinks || []) {
    if (map.has(from) && map.has(to)) { map.get(from).push(to); map.get(to).push(from); }
  }
  return map;
}

export function pathBetween(context, start, target, { includeTwisted = true } = {}) {
  if (!start || !target) return [];
  if (start === target) return [start];
  const path = weightedPath(context, start, target, { includeTwisted });
  if (path.length || target !== context.player) return path;
  return context.approachPlayer?.(start, includeTwisted) || path;
}
function weightedPath(context, start, target, { includeTwisted = true } = {}) {
  if (!start || !target) return [];
  const graph = new Map(nodesOf(context).map((node) => [node.id, []]));
  for (const edge of context.edges || []) {
    const [from, to] = edge || [];
    if (graph.has(from) && graph.has(to)) {
      graph.get(from).push({ id: to, weight: 1 });
      graph.get(to).push({ id: from, weight: 1 });
    }
  }
  if (includeTwisted) for (const [from, to] of context.twistedLinks || []) {
    if (graph.has(from) && graph.has(to)) {
      // Entering an endpoint places the unit at the paired endpoint; the
      // portal transition itself consumes no additional movement distance.
      graph.get(from).push({ id: to, weight: 0 });
      graph.get(to).push({ id: from, weight: 0 });
    }
  }
  if (!graph.has(start) || !graph.has(target)) return [];
  const distances = new Map([...graph.keys()].map((id) => [id, Number.MAX_SAFE_INTEGER]));
  const previous = new Map(); const deque = [start]; distances.set(start, 0);
  while (deque.length) {
    const current = deque.shift();
    for (const next of graph.get(current) || []) {
      const distance = distances.get(current) + next.weight;
      if (distance >= distances.get(next.id)) continue;
      distances.set(next.id, distance); previous.set(next.id, current);
      if (next.weight === 0) deque.unshift(next.id); else deque.push(next.id);
    }
  }
  if (!Number.isFinite(distances.get(target)) || distances.get(target) === Number.MAX_SAFE_INTEGER) return [];
  const path = [target]; let cursor = target;
  while (previous.has(cursor)) { cursor = previous.get(cursor); path.unshift(cursor); }
  return path;
}

function pathCost(context, path) {
  let cost = 0;
  for (let index = 0; index < path.length - 1; index += 1) {
    // Crossing is free only when it immediately follows a paid step onto the
    // entrance. Starting the turn on a portal endpoint and choosing to travel
    // through it is itself one movement.
    if (!isTwistedPair(context, path[index], path[index + 1]) || index === 0) cost += 1;
  }
  return cost;
}

export function fixedTwentyNodeRange(context, centerId, { includeCenter = true } = {}) {
  return gridRangeNodes(nodesOf(context), centerId, 20, { includeCenter });
}

function distanceToPlayer(context, id) {
  if (id === context.player) return 0;
  // A supplied distance table is normally produced by the application, but
  // it may predate the current twisted-passage links (for example in a
  // preview or an external rule test). Recompute whenever links exist so a
  // portal is treated as a zero-cost transfer to its paired endpoint.
  if (!(context.twistedLinks || []).length
    && context.lineDistances
    && Number.isFinite(Number(context.lineDistances[id]))) return Number(context.lineDistances[id]);
  const path = pathBetween(context, id, context.player);
  if (path.length) return pathCost(context, path);
  return context.lineDistances && Number.isFinite(Number(context.lineDistances[id]))
    ? Number(context.lineDistances[id])
    : Number.MAX_SAFE_INTEGER;
}

function coordinateDistance(context, id) {
  const effectiveId = twistedDestination(context, id) || id;
  const playerId = twistedDestination(context, context.player) || context.player;
  const node = nodeById(context, effectiveId); const player = nodeById(context, playerId);
  if (!node || !player) return Number.MAX_SAFE_INTEGER;
  return Math.max(Math.abs((node.row ?? 0) - (player.row ?? 0)), Math.abs((node.column ?? 0) - (player.column ?? 0)));
}

function euclideanCoordinateDistance(context, id) {
  const effectiveId = twistedDestination(context, id) || id;
  const playerId = twistedDestination(context, context.player) || context.player;
  const node = nodeById(context, effectiveId); const player = nodeById(context, playerId);
  if (!node || !player) return Number.MAX_SAFE_INTEGER;
  return Math.hypot(Number(node.row ?? 0) - Number(player.row ?? 0), Number(node.column ?? 0) - Number(player.column ?? 0));
}

function cardinalDistance(first, second) {
  if (!first || !second) return Number.MAX_SAFE_INTEGER;
  const rowDelta = Math.abs(Number(first.row ?? 0) - Number(second.row ?? 0));
  const columnDelta = Math.abs(Number(first.column ?? 0) - Number(second.column ?? 0));
  if (rowDelta !== 0 && columnDelta !== 0) return Number.MAX_SAFE_INTEGER;
  return rowDelta + columnDelta;
}

function chooseClosest(context, candidates) {
  return candidates.slice().sort((a, b) => distanceToPlayer(context, a.id) - distanceToPlayer(context, b.id) || coordinateDistance(context, a.id) - coordinateDistance(context, b.id))[0] || null;
}

function pathCommands(context, position, target, budget = 1, unitId = "primary") {
  const path = pathBetween(context, position, target);
  const commands = [];
  const remainingBudget = Math.max(0, Math.floor(Number(budget) || 0)
    - Math.max(0, Math.floor(Number(context.restingPortalCosts?.[unitId] || 0))));
  let index = 0; let from = path[0]; let moves = 0;
  while (from && index < path.length - 1 && moves < remainingBudget) {
    const next = path[index + 1];
    if (isTwistedPair(context, from, next)) {
      if (index === 0 && moves === 0) {
        commands.push({ type: "move", unitId, from, to: next, mode: "portal", consumeMove: true });
        moves += 1;
      }
      from = next; index += 1;
      continue;
    }
    commands.push({ type: "move", unitId, from, to: next, mode: "path", consumeMove: true });
    moves += 1; index += 1; from = next;
    const destination = twistedDestination(context, from);
    if (destination && path[index] === destination) { from = destination; index += 1; }
  }
  return commands;
}

function adjacent8(context, position, { includeCurrent = false } = {}) {
  const current = nodeById(context, position); if (!current) return [];
  return nodesOf(context).filter((node) => (includeCurrent || node.id !== position)
    && Math.max(Math.abs((node.row ?? 0) - (current.row ?? 0)), Math.abs((node.column ?? 0) - (current.column ?? 0))) <= 1);
}

function chebyshevDistance(first, second) {
  if (!first || !second) return Number.POSITIVE_INFINITY;
  return Math.max(
    Math.abs(Number(first.row ?? 0) - Number(second.row ?? 0)),
    Math.abs(Number(first.column ?? 0) - Number(second.column ?? 0)),
  );
}

function withinChebyshevRange(context, firstId, secondId, radius = 1) {
  return chebyshevDistance(nodeById(context, firstId), nodeById(context, secondId)) <= radius;
}

function nearestFinal(context, from) {
  const finals = nodesOf(context).filter((node) => ["final", "battle_boss"].includes(node.type) || Number(node.typeCode) === 2);
  return chooseClosest({ ...context, player: from, lineDistances: null }, finals);
}

export function isC5Terminal(context, node) {
  if (!node) return false;
  // Floors III, V and VI end at the dangerous-enemy node rather than the
  // usual "险路尽头" node. The imported fixed maps encode that endpoint as
  // a battle/typeCode 3 node; recognised sessions may expose it as
  // battle_boss or by its formal display name instead.
  const floor = Number(context.floor);
  if ([3, 5, 6].includes(floor)
    && (Number(node.typeCode) === 3 || node.type === "battle")) return true;
  return ["final", "battle_boss"].includes(node.type)
    || Number(node.typeCode) === 2
    || node.displayName === "险路恶敌"
    || node.type === "exit_path"
    || node.displayName === "险路小径";
}

function nearestC5Terminal(context, from) {
  const terminals = nodesOf(context).filter((node) => isC5Terminal(context, node));
  return chooseClosest({ ...context, player: from, lineDistances: null }, terminals);
}

function direction(first, second) {
  const dr = Math.sign((second?.row ?? 0) - (first?.row ?? 0));
  const dc = Math.sign((second?.column ?? 0) - (first?.column ?? 0));
  return `${dr},${dc}`;
}

function straightRoadCommands(context, position, budget = 1, unitId = "primary", { ignorePath = false, distanceMode = "path" } = {}) {
  const current = nodeById(context, position); if (!current) return [];
  const maxSteps = Math.max(0, Math.floor(budget));
  if (!maxSteps) return [];
  const connected = (from, to) => (context.edges || []).some((edge) => edge?.includes(from) && edge?.includes(to));
  const directions = [[0, 1], [0, -1], [1, 0], [-1, 0]];
  const reachable = [];

  // Enumerate every endpoint on each straight ray instead of committing to
  // the closest first step. A-7 may choose any endpoint up to three coordinate
  // cells away; missing intermediate nodes do not block the jump.
  for (const [rowStep, columnStep] of directions) {
    const ray = nodesOf(context).map((node) => {
      const rowDelta = Number(node.row ?? 0) - Number(current.row ?? 0);
      const columnDelta = Number(node.column ?? 0) - Number(current.column ?? 0);
      const step = rowStep ? rowDelta * rowStep : columnDelta * columnStep;
      const onRay = rowStep ? columnDelta === 0 && rowDelta * rowStep > 0 : rowDelta === 0 && columnDelta * columnStep > 0;
      return { node, step, onRay };
    }).filter(({ node, step, onRay }) => node.id !== position && onRay && step <= maxSteps
      && (ignorePath || connected(position, node.id)))
      .sort((first, second) => first.step - second.step || String(first.node.id).localeCompare(String(second.node.id)));
    for (const endpoint of ray) {
      const path = [position, ...ray.filter((candidate) => candidate.step <= endpoint.step).map((candidate) => candidate.node.id)];
      reachable.push({ node: endpoint.node, steps: endpoint.step, direction: `${rowStep},${columnStep}`, path });
    }
  }
  if (!reachable.length) return [];
  const distance = (nodeId) => distanceMode === "euclidean"
    ? euclideanCoordinateDistance(context, nodeId)
    : distanceToPlayer(context, nodeId);
  reachable.sort((first, second) => distance(first.node.id) - distance(second.node.id)
    || euclideanCoordinateDistance(context, first.node.id) - euclideanCoordinateDistance(context, second.node.id)
    || first.steps - second.steps
    || Number(first.node.row ?? 0) - Number(second.node.row ?? 0)
    || Number(first.node.column ?? 0) - Number(second.node.column ?? 0)
    || String(first.node.id).localeCompare(String(second.node.id)));
  const target = reachable[0];
  return target.path.slice(1).map((to, index) => ({
    type: "move",
    unitId,
    from: target.path[index],
    to,
    mode: "line",
    ignorePath,
    range: target.steps,
    consumeMove: true,
  }));
}

function straightReachableCommands(context, position, unitId = "primary") {
  const current = nodeById(context, position); if (!current) return [];
  const edges = context.edges || [];
  const connected = (from, to) => edges.some((edge) => edge?.includes(from) && edge?.includes(to));
  const candidates = [];
  const directions = [[0, 1], [0, -1], [1, 0], [-1, 0]];
  for (const [rowStep, columnStep] of directions) {
    let from = position;
    while (true) {
      const fromNode = nodeById(context, from); if (!fromNode) break;
      const next = nodesOf(context).find((node) => Number(node.row ?? 0) - Number(fromNode.row ?? 0) === rowStep
        && Number(node.column ?? 0) - Number(fromNode.column ?? 0) === columnStep
        && connected(from, node.id));
      if (!next) break;
      candidates.push({ node: next, steps: candidates.filter((candidate) => candidate.direction === `${rowStep},${columnStep}`).length + 1, direction: `${rowStep},${columnStep}` });
      from = next.id;
    }
  }
  const target = candidates.sort((a, b) => distanceToPlayer(context, a.node.id) - distanceToPlayer(context, b.node.id)
    || a.steps - b.steps
    || Number(a.node.row ?? 0) - Number(b.node.row ?? 0)
    || Number(a.node.column ?? 0) - Number(b.node.column ?? 0)
    || String(a.node.id).localeCompare(String(b.node.id)))[0];
  if (!target) return [];
  const commands = []; let from = position;
  for (let step = 0; step < target.steps; step += 1) {
    const fromNode = nodeById(context, from); if (!fromNode) break;
    const next = nodesOf(context).find((node) => Number(node.row ?? 0) - Number(fromNode.row ?? 0) === Number(target.direction.split(",")[0])
      && Number(node.column ?? 0) - Number(fromNode.column ?? 0) === Number(target.direction.split(",")[1])
      && connected(from, node.id));
    if (!next) break;
    commands.push({ type: "move", unitId, from, to: next.id, mode: "line", ignorePath: false, consumeMove: true });
    from = next.id;
  }
  return commands;
}

function flightMove(context, position, unitId = "primary", budget = 1, preferCoordinate = false) {
  const commands = []; let from = position;
  for (let step = 0; step < budget; step += 1) {
    const candidates = adjacent8(context, from); const target = (preferCoordinate ? candidates.slice().sort((a, b) => coordinateDistance({ ...context, hunter: from }, a.id) - coordinateDistance({ ...context, hunter: from }, b.id) || distanceToPlayer({ ...context, hunter: from }, a.id) - distanceToPlayer({ ...context, hunter: from }, b.id))[0] : chooseClosest({ ...context, hunter: from }, candidates)); if (!target) break;
    commands.push({ type: "move", unitId, from, to: target.id, mode: "flight", ignorePath: true, range: 1, directions: 8, consumeMove: true }); from = target.id;
  }
  return commands;
}

function rangedAttack(context, range, extra = {}) {
  const distance = distanceToPlayer(context, context.hunter);
  return distance <= range ? [{ type: "attack", target: context.player, range, ...extra }] : [];
}

function spawnCommand(unitId, hunterId, position, extra = {}) {
  return { type: "spawn", unitId, hunterId, position, ...extra };
}

function graphDistance(context, first, second) {
  if (first === second) return 0;
  const path = pathBetween(context, first, second);
  return path.length ? pathCost(context, path) : Number.MAX_SAFE_INTEGER;
}

// Pick far-away nodes while maximizing the distance between selected nodes.
// B-10 starts at the first (primary) node, so keeping the current position as
// the anchor preserves the normal farthest spawn while placing the two extra
// hunters in other corners whenever the map has viable alternatives.
function spreadSpawnPositions(context, count = 3, anchor = context.hunter) {
  const candidates = nodesOf(context).filter((node) => node.id !== context.player);
  if (!candidates.length || count <= 0) return [];
  const ranked = candidates.map((node) => ({
    node,
    playerDistance: distanceToPlayer(context, node.id),
  })).sort((a, b) => b.playerDistance - a.playerDistance
    || Number(a.node.row ?? 0) - Number(b.node.row ?? 0)
    || Number(a.node.column ?? 0) - Number(b.node.column ?? 0)
    || String(a.node.id).localeCompare(String(b.node.id)));
  const poolSize = Math.min(ranked.length, Math.max(count * 5, count));
  const pool = ranked.slice(0, poolSize);
  const selected = [];
  const anchorEntry = pool.find((entry) => entry.node.id === anchor)
    || ranked.find((entry) => entry.node.id === anchor)
    || pool[0];
  if (anchorEntry) selected.push(anchorEntry.node.id);

  while (selected.length < count) {
    const remaining = ranked.filter((entry) => !selected.includes(entry.node.id));
    if (!remaining.length) break;
    const preferred = remaining.filter((entry) => pool.includes(entry));
    const choices = preferred.length ? preferred : remaining;
    const separated = choices.filter((entry) => selected.every((id) => graphDistance(context, entry.node.id, id) > 1));
    const available = separated.length ? separated : choices;
    available.sort((a, b) => {
      const separationA = Math.min(...selected.map((id) => graphDistance(context, a.node.id, id)));
      const separationB = Math.min(...selected.map((id) => graphDistance(context, b.node.id, id)));
      return separationB - separationA
        || b.playerDistance - a.playerDistance
        || Number(a.node.row ?? 0) - Number(b.node.row ?? 0)
        || Number(a.node.column ?? 0) - Number(b.node.column ?? 0)
        || String(a.node.id).localeCompare(String(b.node.id));
    });
    selected.push(available[0].node.id);
  }
  return selected;
}

class AdvancedHunter extends HunterBase {
  get code() { return ""; }
  get ruleClass() { return "advanced"; }
  spawnPosition(context = {}) { return context.farthestNode || this.position; }
  memory(context) { return memoryOf(context); }
  targetPath(context, position = this.position, target = context.player) { return pathBetween(context, position, target); }
}

export class C6Hunter extends AdvancedHunter {
  get id() { return "c6"; }
  get code() { return "C-6"; }
  get name() { return "“变形者集群”"; }
  get description() { return "每回合沿路线移动1格；第4回合开始时变为一个随机的其他追猎者"; }
  move(context = {}) {
    const memory = this.memory(context);
    if (this.steps >= 4 && !memory.transformed) {
      const pool = context.bossPool || ["a5", "a6", "a7", "a8", "a10", "b6", "b7"];
      const hunterId = pool[Math.floor(randomOf(context)() * pool.length)] || "a10";
      memory.transformed = true; memory.transformedHunterId = hunterId;
      return [{
        type: "transform",
        hunterId,
        animation: "2_die_begin",
        animationDuration: 1000,
        reason: "C-6 第四回合变形"
      }];
    }
    return pathCommands(context, this.position, context.player, 1);
  }
}

export class C7Hunter extends AdvancedHunter {
  get id() { return "c7"; }
  get code() { return "C-7"; }
  get name() { return "“复仇者”"; }
  get description() { return "每回合可使用加工品“报废轮子”进行移动；第5回合开始后每回合可以移动2次"; }
  movesThisTurn() { return Number(this.steps) >= 5 ? 2 : 1; }
  visualStateForTurn({ turn = this.steps, plannedMoveCount = 0 } = {}) {
    const skillMove = Number(turn) >= 5 && plannedMoveCount > 0;
    return { skillMove, preludeBefore: skillMove ? [{ animation: "skill_begin", waitForEnd: true, playbackRate: 1.5 }] : [] };
  }
  animationFor(action, { skillMove = false } = {}) {
    return action === "move" && skillMove ? "skill_loop" : action;
  }
  move(context = {}) {
    const turn = Number(context.turn || this.steps || 0);
    const commandCount = turn >= 5 ? 2 : 1;
    const options = { consumeArtifact: false, targetPreference: "geometry", excludedNodeIds: [this.position] };
    const firstTargets = artifactMoveCandidates({ nodes: nodesOf(context), position: this.position, artifact: "m01" });
    const playerIsDirectTarget = firstTargets.some((node) => node.id === context.player);
    const twoMoveTargets = commandCount > 1 && !playerIsDirectTarget
      ? firstTargets.filter((first) => artifactMoveCandidates({ nodes: nodesOf(context), position: first.id, artifact: "m01" })
        .some((second) => second.id === context.player))
      : [];
    const commands = [];
    let position = this.position;
    for (let index = 0; index < commandCount; index += 1) {
      const moveOptions = index === 0 && twoMoveTargets.length
        ? { ...options, excludedNodeIds: firstTargets.filter((node) => !twoMoveTargets.includes(node)).map((node) => node.id) }
        : options;
      const moves = mimicArtifactMoveCommands(context, position, "m01", "primary", "C-7", {
        ...moveOptions, remainingUses: commandCount - index,
      });
      const move = moves.find((command) => command.type === "move");
      if (!move) break;
      commands.push({ type: "use-item", itemId: "m01", automatic: true, consume: false, reason: "C-7 使用报废轮子" });
      commands.push(move);
      position = move.to;
      if (position === context.player) break;
    }
    return commands;
  }
}

export class B3Hunter extends AdvancedHunter {
  get id() { return "b3"; }
  get code() { return "B-3"; }
  get name() { return "“皇帝的利刃”，追猎者"; }
  get description() { return "每回合沿路线移动1格<br />每第3回合随机选择一个地块并在其周围12格覆盖“国度”，玩家处于国度地块内时无法使用加工品进行移动，且皇帝的利刃改为移动6格。"; }
  move(context = {}) {
    const memory = this.memory(context); const kingdom = new Set(memory.kingdomNodes || []);
    const turn = Number(context.turn || this.steps || 0);
    const commands = [];
    let castKingdom = false;
    if (turn > 0 && turn % 3 === 0) {
      const candidates = nodesOf(context).filter((node) => !node.disabled && !node.blocked);
      const random = randomOf(context);
      const center = candidates.length ? candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))] : null;
      if (center) {
        const covered = gridRangeNodes(nodesOf(context), center.id, 12).map((node) => node.id);
        kingdom.clear(); covered.forEach((id) => kingdom.add(id));
        memory.kingdomCenter = center.id;
        castKingdom = true;
      }
    }
    // The player's current cell controls the bonus, regardless of where the
    // hunter starts or which cells it crosses during its movement.
    const movementBudget = kingdom.has(context.player) ? 6 : 1;
    const suppliedBudget = Number(context.moveBudget);
    const configuredBudget = Number.isFinite(suppliedBudget) && suppliedBudget !== 1
      ? Math.min(movementBudget, Math.floor(suppliedBudget))
      : movementBudget;
    const budget = Math.max(0, configuredBudget
      - Math.max(0, Math.floor(Number(context.restingPortalCosts?.primary || 0))));
    const path = pathBetween(context, this.position, context.player);
    let index = 0; let moves = 0;
    while (index < path.length - 1 && moves < budget) {
      const from = path[index]; const to = path[index + 1];
      if (isTwistedPair(context, from, to)) {
        // If the turn starts on the endpoint, choosing to transfer spends one
        // movement. A transfer immediately following a paid step onto the
        // endpoint is automatic and remains part of that same step.
        if (index === 0 && moves === 0) {
          commands.push({ type: "move", from, to, mode: "portal", consumeMove: true });
          moves += 1;
        }
        index += 1;
        continue;
      }
      commands.push({ type: "move", from, to, mode: "path", consumeMove: true });
      moves += 1;
      index += 1;
    }
    memory.kingdomNodes = [...kingdom];
    if (kingdom.size) commands.unshift({ type: "effect", effect: "kingdom", nodeIds: [...kingdom], centerNodeId: memory.kingdomCenter, castKingdom, itemMovement: "foot-only-inside", persistent: true });
    return commands;
  }
}

export class B5Hunter extends AdvancedHunter {
  get id() { return "b5"; }
  get code() { return "B-5"; }
  get name() { return "无垠回荡克雷松"; }
  get description() { return "每回合移动到场上随机一格；在高层级出现时获得额外能力：每次移动后在落点留下十字范围5格“花圃”地块，玩家进入花圃地块时，克雷松立即连续移动3次"; }
  attack(context = {}) {
    const position = context.hunter === undefined ? this.position : context.hunter;
    return position && position === context.player
      ? [{ type: "attack", target: context.player, trigger: "same-node" }]
      : [];
  }
  move(context = {}) {
    const candidates = nodesOf(context).filter((node) => node.id !== this.position && !node.disabled && !node.blocked);
    if (!candidates.length) return [];
    const target = candidates[Math.floor(randomOf(context)() * candidates.length)];
    const commands = [{ type: "move", from: this.position, to: target.id, mode: "random-global", random: true, ignorePath: true, consumeMove: true }];
    const flowerbed = cressonFlowerbedCommand(nodesOf(context), target.id, context.floor);
    if (flowerbed) commands.push(flowerbed);
    return commands;
  }
}

export class B10Hunter extends AdvancedHunter {
  get id() { return "b10"; }
  get code() { return "B-10"; }
  get name() { return "三侠客"; }
  get description() { return "首回合只有炭长矛；经过2回合后在场上随机位置召唤枣大刀，经过4回合后在场上随机位置召唤玉双剑；每回合已出场的追猎者各沿路线移动1格"; }
  spawnUnits() { return []; }
  spawnCompanion(context, unitId, role) {
    const occupied = new Set([context.player, context.hunter, ...(context.units || [])
      .filter((unit) => unit?.alive !== false).map((unit) => unit.position)].filter(Boolean));
    const candidates = nodesOf(context).filter((node) => !occupied.has(node.id));
    if (!candidates.length) return null;
    const random = randomOf(context);
    const position = candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))].id;
    return spawnCommand(unitId, "b10", position, { role });
  }
  move(context = {}) {
    const memory = this.memory(context); const commands = [];
    const turn = Number(context.turn || 1);
    const liveUnitIds = new Set((context.units || []).filter((unit) => unit?.alive !== false).map((unit) => unit.unitId));
    // `turn` is the number of completed hunter actions.  The season wording
    // says "after two/four rounds", so companions appear on actions 3 and 5.
    if (turn >= 3 && !memory.b10ZaoSpawned && !liveUnitIds.has("b10-zao")) {
      const spawn = this.spawnCompanion(context, "b10-zao", "枣大刀");
      if (spawn) { commands.push(spawn); memory.b10ZaoSpawned = true; }
    }
    if (turn >= 5 && !memory.b10YuSpawned && !liveUnitIds.has("b10-yu")) {
      const spawn = this.spawnCompanion(context, "b10-yu", "玉双剑");
      if (spawn) { commands.push(spawn); memory.b10YuSpawned = true; }
    }
    commands.push(...pathCommands(context, this.position, context.player, 1));
    for (const unit of context.units || []) {
      if (unit.hunterId !== "b10" || unit.alive === false || !unit.unitId || unit.unitId === "primary") continue;
      commands.push(...pathCommands(context, unit.position, context.player, 1, unit.unitId));
    }
    return commands;
  }
}

export class A1Hunter extends AdvancedHunter {
  get id() { return "a1"; }
  get code() { return "A-1"; }
  get name() { return "“木裂”埃克提尔尼尔"; }
  get description() { return "每回合可沿路线直线移动无限格"; }
  movesThisTurn() { return 99; }
  visualStateForTurn({ phase = 1, mode = "01", plannedMoveCount = 0 } = {}) {
    // Keep the planned route length in the visual state so the renderer can
    // choose A-1's short or long movement clip.
    return { phase, mode, plannedMoveCount, prelude: [] };
  }
  animationFor(action, { plannedMoveCount = 0 } = {}) {
    // Move_B is reserved for routes longer than two cells; Move_A remains the
    // normal movement clip for shorter routes.
    if (action === "move") return Number(plannedMoveCount) >= 3 ? "move_b" : "move_a";
    return action;
  }
  move(context = {}) { return straightReachableCommands(context, this.position, "primary"); }
}

export function a4FootBlockers({ nodes = [], mapEffects = [] }, stonePositions) {
  const locks = mapEffects.filter((effect) => effect.effect === "floor-lock");
  return new Set([...stonePositions, ...nodes.filter((node) => node.disabled || node.blocked
    || locks.some((effect) => floorLockCovers(effect, node)))
    .map((node) => node.id)]);
}

export function a4PlayerTrapped(context, blocked) {
  if (!nodeById(context, context.player)) return false;
  return !(context.edges || []).some(([from, to]) => {
    const next = from === context.player ? to : to === context.player ? from : null;
    if (!next || next === context.player || !nodeById(context, next) || blocked.has(next)) return false;
    const portalLanding = twistedDestination(context, next);
    return !portalLanding || !blocked.has(portalLanding);
  });
}

export class A5Hunter extends AdvancedHunter {
  get id() { return "a5"; }
  get code() { return "A-5"; }
  get name() { return "特雷西斯，黑冠尊主"; }
  get description() { return "每回合沿路线移动1格；玩家任意时刻与特雷西斯处于同行或同列时，视为被追猎"; }
  attack(context = {}) {
    const rawPosition = Object.prototype.hasOwnProperty.call(context, "hunter") ? context.hunter : this.position;
    const playerId = twistedDestination(context, context.player) || context.player;
    const hunter = nodeById(context, twistedDestination(context, rawPosition) || rawPosition); const player = nodeById(context, playerId);
    if (hunter && player && (hunter.row === player.row || hunter.column === player.column)) return [{ type: "attack", target: context.player, trigger: "same-row-or-column", lethal: true }];
    return [];
  }
  move(context = {}) {
    // The player acts before A-5. If the player enters its same-row or
    // same-column attack lane, resolve the lethal attack and keep A-5 in
    // place for this turn instead of moving afterward.
    if (this.attack(context).length) return [];
    return super.move(context);
  }
}

export class A6Hunter extends AdvancedHunter {
  get id() { return "a6"; }
  get code() { return "A-6"; }
  get name() { return "“阿米娅”，炉芯终曲"; }
  get description() { return "不移动；第5回合开始后，每回合从左至右依次封印一列地块；玩家进入被封印的地块时视为被追猎"; }
  spawnPosition(context = {}) {
    const nodes = nodesOf(context); const maxColumn = Math.max(...nodes.map((node) => Number(node.column || 0)), 0); const rows = nodes.map((node) => Number(node.row || 0)); const middle = (Math.min(...rows) + Math.max(...rows)) / 2;
    return nodes.filter((node) => Number(node.column) === maxColumn).sort((a, b) => Math.abs(a.row - middle) - Math.abs(b.row - middle))[0]?.id || this.position;
  }
  movesThisTurn() { return 0; }
  move(context = {}) {
    if (Number(context.turn || this.steps) < 5) return [];
    const memory = this.memory(context);
    const columns = nodesOf(context).filter((node) => node.mapLayer !== "treehole").map((node) => floorLockColumn(node));
    const maxColumn = Math.max(0, ...columns.filter(Number.isFinite));
    const nextColumn = Math.min(maxColumn, Number(memory.lockedThroughColumn || 0) + 1);
    if (nextColumn > Number(memory.lockedThroughColumn || 0)) { memory.floorLock = true; memory.lockedThroughColumn = nextColumn; return [{ type: "effect", effect: "floor-lock", columns: Array.from({ length: nextColumn }, (_, index) => index + 1), lethal: true }]; }
    return [];
  }
}

export class A7Hunter extends AdvancedHunter {
  get id() { return "a7"; }
  get code() { return "A-7"; }
  get name() { return "假想敌：铳"; }
  get description() { return "每回合可使用加工品“试作外骨骼”进行移动"; }
  move(context = {}) {
    const moves = mimicArtifactMoveCommands(context, this.position, "m06", "primary", "A-7", { consumeArtifact: false, targetPreference: "geometry" });
    return moves.length ? [{ type: "use-item", itemId: "m06", automatic: true, reason: "A-7 使用试做外骨骼" }, ...moves] : [];
  }
}

export function mimicArtifactMoveCommands(context, position, artifact, unitId = "primary", source = "A-8", { consumeArtifact = true, targetPreference = "player", excludedNodeIds = [], stolen = false, remainingUses } = {}) {
  if (!artifact) return [];
  const current = nodeById(context, position);
  if (!current) return [];
  const definition = MOVEMENT_ARTIFACTS.find((item) => item.id === artifact);
  if (!definition) return [];
  const nodes = nodesOf(context);
  const memory = context.memory || {};
  let convertToShop = artifact === "m16";
  if (stolen && artifact === "m16" && !artifactMoveCandidates({ nodes, position, artifact, memory }).length) {
    convertToShop = false;
  }
  const targetContext = artifact === "m16" && !convertToShop ? { ...context, player: position } : context;
  const [target] = artifactMovePlan(targetContext, position, artifact, {
    remainingUses, preference: targetPreference, excludedNodeIds, stolen,
  });
  if (!target) return [];
  const distance = Math.max(Math.abs(Number(target.row ?? 0) - Number(current.row ?? 0)), Math.abs(Number(target.column ?? 0) - Number(current.column ?? 0)));
  return [
    ...(consumeArtifact ? [{ type: "use-item", itemId: artifact, mimic: true, consume: false, bonus: definition.bonus, reason: `${source} 复制加工品 ${artifact}` }] : []),
    { type: "move", from: position, to: target.id, unitId, mode: `mimic-${artifact}`, ...(artifact === "m07" && targetPreference !== "geometry" ? { random: true } : {}), ignorePath: true, range: distance, consumeMove: true, artifactId: artifact, ...(convertToShop ? { convertTo: "shop" } : {}) },
  ];
}

export const ADVANCED_HUNTER_CLASSES = Object.freeze([
  C6Hunter, C7Hunter, B3Hunter, B5Hunter, B10Hunter, A1Hunter, A5Hunter, A6Hunter, A7Hunter
]);
