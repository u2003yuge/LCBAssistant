export const COUNTER_ITEMS = Object.freeze({
  mine: { name: "地雷", count: 10, hint: "追猎者经过地雷时停在该格并眩晕两回合，加工品直线移动也会触发。玩家移动后恰好落在地雷节点时触发地雷并眩晕一回合，路过该节点不会触发。" },
  instinct: { name: "本能的召唤", count: 10, placement: true, hint: "放置后诱导场上所有敌人以此处为目标移动一回合，随后消失。" },
  flash: { name: "闪光弹", count: 5, hint: "使全屏追猎者眩晕两回合，期间暂停敌方回合计数和相关能力。" },
  water: { name: "工程蓄水炮", count: 5, placement: true, hint: "按住方向环拖动瞄准，松手发射水球。水球沿直连道路把第一个追猎者推到断路前的最后一个节点。" },
  millet: { name: "黍泡泡", count: 3, placement: true, hint: "在节点播种田地。第一个追猎者踩入后，离田达到曼哈顿距离 3 时传送回田上，随后失效。" },
  yu: { name: "余泡泡", count: 3, placement: true, hint: "把曼哈顿距离 2 以内的追猎者传送到选定节点，随后消失。" },
  totem: { name: "不死图腾", count: 1, hint: "持有时自动抵消一次追猎，并免疫接下来两个玩家回合的追猎。" },
});

export const COUNTER_SLOTS = 3;
export const COUNTER_TURNS = 2;
export const COUNTER_AIR = "air";

export function createCountermeasures() {
  const pool = Object.fromEntries(Object.entries(COUNTER_ITEMS).map(([id, item]) => [id, item.count]));
  return {
    slots: Array(COUNTER_SLOTS).fill(null),
    pool,
    mines: {},
    stuns: {},
    instinctTarget: null,
    milletFields: {},
    playerRound: 0,
    protectedThrough: null,
  };
}

export function drawCounterItem(counter, random = Math.random, forcedItem = "") {
  if (forcedItem) {
    if (forcedItem === COUNTER_AIR) return COUNTER_AIR;
    const slot = counter.slots.indexOf(null);
    if (slot === -1 || !Object.hasOwn(COUNTER_ITEMS, forcedItem)) return null;
    counter.slots[slot] = forcedItem;
    return forcedItem;
  }
  if (counter.slots.indexOf(null) === -1) return null;
  if (random() < .3) return COUNTER_AIR;
  const available = Object.entries(counter.pool || {}).filter(([, count]) => count > 0);
  const total = available.reduce((sum, [, count]) => sum + count, 0);
  if (!total) return COUNTER_AIR;
  let roll = random() * total;
  for (const [id, count] of available) {
    if (roll < count) {
      const slot = counter.slots.indexOf(null);
      if (slot === -1) return null;
      counter.pool[id] -= 1;
      counter.slots[slot] = id;
      return id;
    }
    roll -= count;
  }
  return COUNTER_AIR;
}

export function counterWaterRoad({ nodes, edges }, origin, direction) {
  const axis = direction === "up" || direction === "down" ? "row" : "column";
  const otherAxis = axis === "row" ? "column" : "row";
  const step = direction === "up" || direction === "left" ? -1 : 1;
  const road = [origin.id];
  let current = origin;
  while (true) {
    const next = nodes.find((node) => !node.disabled && !node.blocked
      && Number(node[otherAxis]) === Number(current[otherAxis])
      && Number(node[axis]) === Number(current[axis]) + step);
    if (!next || !edges.some(([a, b]) => (a === current.id && b === next.id) || (b === current.id && a === next.id))) return road;
    road.push(next.id);
    current = next;
  }
}

export function firstCounterMine(counter, mapKey, enteredNodes) {
  const mines = counter.mines[mapKey];
  return mines ? enteredNodes.find((nodeId) => mines.includes(nodeId)) : undefined;
}

export function firstCounterMineAlongSegment(start, end, mines, pointAt) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (!lengthSquared) return undefined;
  const length = Math.sqrt(lengthSquared);

  let first;
  let nearest = Infinity;
  for (const mine of mines) {
    const point = pointAt(mine);
    const x = point.x - start.x;
    const y = point.y - start.y;
    const progress = (x * dx + y * dy) / lengthSquared;
    const offset = Math.abs(x * dy - y * dx) / length;
    // Map points may contain fractional coordinates. Allow a subpixel error.
    if (progress <= 0 || progress > 1 || offset > .01 || progress >= nearest) continue;
    nearest = progress;
    first = mine;
  }
  return first;
}

export function removeCounterMine(counter, mapKey, nodeId) {
  const mines = counter.mines[mapKey];
  if (!mines?.includes(nodeId)) return false;
  counter.mines[mapKey] = mines.filter((id) => id !== nodeId);
  if (!counter.mines[mapKey].length) delete counter.mines[mapKey];
  return true;
}

export function stunCounterHunter(counter, unitKey, turns = COUNTER_TURNS) {
  counter.stuns[unitKey] = Math.max(counterHunterStun(counter, unitKey), Math.max(0, Math.floor(Number(turns) || 0)));
}

export function counterHunterStun(counter, unitKey) {
  return counter.stuns[unitKey] ?? 0;
}

export function skipStunnedHunterTurn(counter, unitKey) {
  const remaining = counterHunterStun(counter, unitKey);
  if (remaining > 1) counter.stuns[unitKey] = remaining - 1;
  else if (remaining === 1) delete counter.stuns[unitKey];
  return remaining > 0;
}

export function counterProtectionActive(counter) {
  return counter.protectedThrough !== null && counter.playerRound <= counter.protectedThrough;
}

export function blockCounterPursuit(counter) {
  if (counterProtectionActive(counter)) return "protected";
  const slot = counter.slots.indexOf("totem");
  if (slot === -1) return null;
  counter.slots[slot] = null;
  counter.protectedThrough = counter.playerRound + COUNTER_TURNS;
  return "totem";
}
