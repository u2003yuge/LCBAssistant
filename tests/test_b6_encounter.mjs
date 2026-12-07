import assert from "node:assert/strict";
import test from "node:test";
import { createHunter } from "../hunters/index.mjs";

const nodes = Array.from({ length: 25 }, (_, i) => ({ id: `n${i}`, row: Math.floor(i / 5), column: i % 5 }));
const edges = nodes.flatMap((a) => nodes.filter((b) => a.id < b.id && Math.abs(a.row - b.row) + Math.abs(a.column - b.column) === 1).map((b) => [a.id, b.id]));
const context = (memory, overrides = {}) => ({ nodes, edges, hunter: null, player: "n24", turn: 0, memory, random: () => 0, ...overrides });

test("B-6 initializes a marked tear on setup without placing a body node", () => {
  const hunter = createHunter("b6", null); const memory = {};
  const commands = hunter.initialCommands(context(memory), 0);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].effect, "summon");
  assert.equal(commands[0].nodeId, "n9");
  assert.equal(commands[0].expiresTurn, 3);
  assert.equal(memory.summonNode, "n9");
});

test("tear uses the 80/20 split at Manhattan distance three and falls back to available nodes", () => {
  const player = { id: "p", row: 0, column: 0 };
  const near = { id: "near", row: 2, column: 1 };
  const far = { id: "far", row: 2, column: 2 };
  const blocked = { id: "blocked", row: 1, column: 0, blocked: true };
  const spawn = (roll, candidates) => createHunter("b6").initialCommands(context({}, {
    player: player.id, nodes: [player, blocked, ...candidates], random: () => roll,
  }))[0]?.nodeId;
  assert.equal(spawn(.799, [near, far]), "near");
  assert.equal(spawn(.8, [near, far]), "far");
  assert.equal(spawn(.9, [near]), "near");
  assert.equal(spawn(.1, [far]), "far");
  assert.equal(spawn(.1, []), undefined);
});

test("reaching the tear prevents transformation and grants two peace turns", () => {
  const hunter = createHunter("b6", null); const memory = { b6Initialized: true, summonNode: "n0", summonUntil: 3 };
  const commands = hunter.move(context(memory, { turn: 2, player: "n0", playerMoved: true, playerPath: ["n24", "n0"] }));
  assert.ok(commands.some((command) => command.effect === "summon-clear"));
  assert.equal(memory.enraged, undefined);
  assert.equal(memory.peaceUntil, 4);
});

test("missing the three-turn deadline creates the monster at the tear node", () => {
  const hunter = createHunter("b6", null); const memory = { b6Initialized: true, summonNode: "n0", summonUntil: 3 };
  const commands = hunter.move(context(memory, { turn: 3 }));
  assert.ok(commands.some((command) => command.effect === "b6-transform" && command.nodeId === "n0"));
  assert.equal(memory.b6MonsterNode, "n0");
  assert.deepEqual(hunter.attack(context(memory, { turn: 4, hunter: "n0", player: "n0" })).map((command) => command.trigger), ["b6-wide-range"]);
});
