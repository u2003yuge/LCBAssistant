export const COUNTER_ITEMS = Object.freeze({
  mine: { name: "地雷", weight: 60, hint: "部署到空闲节点。玩家或追猎者踩中后停在该格，眩晕两回合。" },
  flash: { name: "闪光弹", weight: 30, hint: "使自身城防炮范围内的追猎者眩晕两回合。" },
  totem: { name: "不死图腾", weight: 10, hint: "持有时自动抵消一次追猎，并免疫接下来两个玩家回合的追猎。" },
});

export const COUNTER_SLOTS = 3;
export const COUNTER_TURNS = 2;

export function createCountermeasures() {
  return { slots: Array(COUNTER_SLOTS).fill(null), mines: {}, stuns: {}, playerStun: 0, playerRound: 0, protectedThrough: null };
}

export function drawCounterItem(counter, random = Math.random, forcedItem = "") {
  const slot = counter.slots.indexOf(null);
  if (slot === -1) return null;
  if (forcedItem) {
    if (!Object.hasOwn(COUNTER_ITEMS, forcedItem)) return null;
    counter.slots[slot] = forcedItem;
    return forcedItem;
  }
  let roll = random() * 100;
  for (const [id, item] of Object.entries(COUNTER_ITEMS)) {
    if (roll < item.weight) {
      counter.slots[slot] = id;
      return id;
    }
    roll -= item.weight;
  }
  return null;
}

export function firstCounterMine(counter, mapKey, enteredNodes) {
  const mines = counter.mines[mapKey];
  return mines ? enteredNodes.find((nodeId) => mines.includes(nodeId)) : undefined;
}

export function removeCounterMine(counter, mapKey, nodeId) {
  const mines = counter.mines[mapKey];
  if (!mines?.includes(nodeId)) return false;
  counter.mines[mapKey] = mines.filter((id) => id !== nodeId);
  if (!counter.mines[mapKey].length) delete counter.mines[mapKey];
  return true;
}

export function stunCounterHunter(counter, unitKey, turn) {
  counter.stuns[unitKey] = Math.max(counter.stuns[unitKey] ?? -1, turn + COUNTER_TURNS);
}

export function counterHunterStun(counter, unitKey, turn) {
  return Math.max(0, (counter.stuns[unitKey] ?? -1) - turn);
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
