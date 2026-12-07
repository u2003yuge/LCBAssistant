import assert from "node:assert/strict";
import test from "node:test";
import { COUNTER_AIR, blockCounterPursuit, counterHunterStun, counterProtectionActive, counterWaterRoad, createCountermeasures, drawCounterItem, firstCounterMine, firstCounterMineAlongSegment, removeCounterMine, skipStunnedHunterTurn, stunCounterHunter } from "../player-countermeasures.mjs";

test("water follows consecutive straight edges and stops before a gap even if a detour exists", () => {
  const start = { id: "start", row: 1, column: 1 };
  const middle = { id: "middle", row: 1, column: 2 };
  const end = { id: "end", row: 1, column: 3 };
  const map = {
    nodes: [start, middle, end, { id: "lower-middle", row: 2, column: 2 }, { id: "lower-end", row: 2, column: 3 }],
    edges: [["middle", "start"], ["middle", "lower-middle"], ["lower-middle", "lower-end"], ["lower-end", "end"], ["start", "end"]],
  };
  assert.deepEqual(counterWaterRoad(map, start, "right"), ["start", "middle"]);
  assert.deepEqual(counterWaterRoad(map, end, "left"), ["end"]);
  assert.deepEqual(counterWaterRoad(map, end, "down"), ["end", "lower-end"]);
  map.edges.push(["middle", "end"]);
  assert.deepEqual(counterWaterRoad(map, start, "right"), ["start", "middle", "end"]);
});

test("countermeasure draws include air and consume a finite item pool", () => {
  const counter = createCountermeasures();
  assert.equal(drawCounterItem(counter, () => 0.29), COUNTER_AIR);
  assert.equal(counter.slots.every((slot) => slot === null), true);
  const drawn = drawCounterItem(counter, () => 0.31);
  assert.ok(Object.hasOwn(counter.pool, drawn));
  assert.ok(counter.pool[drawn] < 10 || drawn !== "mine");
  counter.slots[0] = null;
  counter.slots[0] = null;
  assert.ok(drawCounterItem(counter, () => 0.31));
});

test("a mine is found in traversal order, scoped to its map and removed once", () => {
  const counter = createCountermeasures();
  counter.mines.main = ["exit", "entrance"];
  assert.equal(firstCounterMine(counter, "side", ["entrance", "exit"]), undefined);
  assert.equal(firstCounterMine(counter, "main", ["entrance", "exit"]), "entrance");
  assert.equal(removeCounterMine(counter, "main", "entrance"), true);
  assert.equal(removeCounterMine(counter, "main", "entrance"), false);
  assert.equal(firstCounterMine(counter, "main", ["entrance", "exit"]), "exit");
});

test("a straight move hits the first mine on its segment, including the destination", () => {
  const start = { x: 0, y: 0 };
  const end = { x: 30, y: 40 };
  const near = { x: 6, y: 8 };
  const far = { x: 18, y: 24 };
  const offLine = { x: 4, y: 7 };
  const beyondEnd = { x: 36, y: 48 };
  const pointAt = (point) => point;
  assert.equal(firstCounterMineAlongSegment(start, end, [end, far, offLine, start, near], pointAt), near);
  assert.equal(firstCounterMineAlongSegment(end, start, [near, end, far], pointAt), far);
  assert.equal(firstCounterMineAlongSegment(start, end, [beyondEnd, end], pointAt), end);
  assert.equal(firstCounterMineAlongSegment(start, end, [start, offLine, beyondEnd], pointAt), undefined);
});

test("specified items can be received when their pool stock is exhausted and still require an inventory slot", () => {
  const counter = createCountermeasures();
  counter.pool.totem = 0;
  const originalPool = { ...counter.pool };
  const unexpectedRoll = () => assert.fail("a forced draw must not roll");
  assert.equal(drawCounterItem(counter, unexpectedRoll, "invalid"), null);
  assert.equal(drawCounterItem(counter, unexpectedRoll, "flash"), "flash");
  assert.equal(drawCounterItem(counter, unexpectedRoll, "totem"), "totem");
  assert.equal(drawCounterItem(counter, unexpectedRoll, "mine"), "mine");
  assert.equal(drawCounterItem(counter, unexpectedRoll, "totem"), null);
  assert.deepEqual(counter.slots, ["flash", "totem", "mine"]);
  assert.deepEqual(counter.pool, originalPool);
});

test("probability draws exhaust each configured quantity", () => {
  const counter = createCountermeasures();
  for (const [id, quantity] of Object.entries(counter.pool)) {
    for (let index = 0; index < quantity; index += 1) {
      const rolls = [0.31, 0];
      assert.equal(drawCounterItem(counter, () => rolls.shift()), id);
      counter.slots[0] = null;
    }
    assert.equal(counter.pool[id], 0);
  }
  assert.equal(drawCounterItem(counter, () => 0.31), COUNTER_AIR);
});

test("hunter stun counts down independently for each unit", () => {
  const counter = createCountermeasures();
  stunCounterHunter(counter, "primary");
  assert.equal(counterHunterStun(counter, "primary"), 2);
  assert.equal(skipStunnedHunterTurn(counter, "partner"), false);
  assert.equal(skipStunnedHunterTurn(counter, "primary"), true);
  assert.equal(counterHunterStun(counter, "primary"), 1);
  stunCounterHunter(counter, "primary");
  stunCounterHunter(counter, "primary");
  assert.equal(counterHunterStun(counter, "primary"), 2);
  assert.equal(skipStunnedHunterTurn(counter, "primary"), true);
  assert.equal(skipStunnedHunterTurn(counter, "primary"), true);
  assert.equal(skipStunnedHunterTurn(counter, "primary"), false);
});

test("a totem absorbs the triggering pursuit and two more player rounds before consuming a spare", () => {
  const counter = createCountermeasures();
  counter.slots = ["totem", "totem", null];
  counter.playerRound = 5;
  assert.equal(blockCounterPursuit(counter), "totem");
  counter.playerRound = 6;
  assert.equal(blockCounterPursuit(counter), "protected");
  counter.playerRound = 7;
  assert.equal(blockCounterPursuit(counter), "protected");
  assert.deepEqual(counter.slots, [null, "totem", null]);
  counter.playerRound = 8;
  assert.equal(counterProtectionActive(counter), false);
  assert.equal(blockCounterPursuit(counter), "totem");
});
