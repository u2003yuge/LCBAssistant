import assert from "node:assert/strict";
import test from "node:test";
import { createHunter } from "../hunters/index.mjs";
import { joinPursuitMaps } from "../map-layer-runtime.mjs";

const grid = Array.from({ length: 9 }, (_, index) => ({
  id: String(index + 1),
  row: Math.floor(index / 3) + 1,
  column: index % 3 + 1,
  type: "empty",
}));
const edges = grid.flatMap((node) => grid.filter((other) => (
  Math.abs(node.row - other.row) + Math.abs(node.column - other.column) === 1
)).filter((other) => node.id < other.id).map((other) => [node.id, other.id]));
const distances = Object.fromEntries(grid.map((node) => [node.id, Math.abs(node.row - 2) + Math.abs(node.column - 2)]));
const context = (hunter, options = {}) => ({
  nodes: grid, edges, hunter, player: "9", turn: 1, floor: 5, random: () => 0,
  playerMoved: true, playerPath: ["9", "8"], lineDistances: distances,
  memory: {}, units: [], ...options,
});

test("B-1 moves one path step and covers its landing cell and its neighbors with kingdom", () => {
  const memory = {};
  const commands = createHunter("b1", "1").move(context("1", { memory }));
  const move = commands.find((command) => command.type === "move");
  const kingdom = commands.find((command) => command.effect === "kingdom");
  assert.equal(move.to, "2");
  assert.equal(kingdom.centerNodeId, "2");
  assert.deepEqual(kingdom.nodeIds.sort(), ["1", "2", "3", "4", "5", "6"]);
  assert.deepEqual(memory.kingdomNodes, kingdom.nodeIds);
});

test("B-1 still moves one step when the player is inside its kingdom", () => {
  const commands = createHunter("b1", "1").move(context("1", {
    player: "9", turn: 2, memory: { kingdomNodes: ["9"] },
  }));
  assert.equal(commands.filter((command) => command.type === "move").length, 1);
});

test("B-3 clips its twelve-neighbor kingdom at the edge without accelerating for an outside player", () => {
  const nodes = Array.from({ length: 25 }, (_, index) => ({ id: String(index + 1), row: Math.floor(index / 5) + 1, column: index % 5 + 1, type: "empty" }));
  const edges = nodes.flatMap((node) => nodes.filter((other) => Math.abs(node.row - other.row) + Math.abs(node.column - other.column) === 1)
    .filter((other) => node.id < other.id).map((other) => [node.id, other.id]));
  const memory = {};
  const commands = createHunter("b3", "1").move({ nodes, edges, hunter: "1", player: "25", turn: 3, memory, random: () => 0 });
  const kingdom = commands.find((command) => command.effect === "kingdom");
  assert.deepEqual(kingdom.nodeIds.slice().sort(), ["1", "2", "3", "6", "7", "11"].sort());
  assert.equal(commands.filter((command) => command.type === "move").length, 1);
  assert.deepEqual(memory.kingdomNodes, kingdom.nodeIds);
});

test("B-12 selects an artifact and uses that artifact's movement mode", () => {
  const commands = createHunter("beast", "1").move(context("1", { random: () => .3 }));
  assert.equal(commands[0].type, "use-item");
  assert.equal(commands[0].itemId, "m01");
  assert.equal(commands[1].mode, "mimic-m01");
  assert.equal(commands[1].ignorePath, true);
  assert.ok(Math.abs(grid.find((node) => node.id === commands[1].to).column - 1) <= 2);
});

test("B-13 creates three hidden hunters, moves all of them, and attacks on hidden-node contact", () => {
  const hunter = createHunter("corpse", "1");
  const units = hunter.spawnUnits(context("1"));
  assert.equal(units.length + 1, 3);
  assert.ok(units.every((unit) => unit.hidden && unit.role === "hidden-corpse"));
  const live = units.map((unit) => ({ unitId: unit.unitId, hunterId: "corpse", position: unit.position, alive: true, hidden: true }));
  const moves = hunter.move(context("1", { units: live })).filter((command) => command.type === "move");
  assert.deepEqual(new Set(moves.map((command) => command.unitId || "primary")), new Set(["primary", ...live.map((unit) => unit.unitId)]));
  const hiddenUnitHunter = createHunter("corpse", live[0].position);
  assert.equal(hiddenUnitHunter.attack(context(live[0].position, { player: live[0].position }))[0]?.trigger, "same-node");
});

test("A-12 places five hidden mines, reveals nearby counts after player movement, and catches a mine hit", () => {
  const hunter = createHunter("summoner", null);
  const memory = {};
  const opening = hunter.move(context(null, { memory, turn: 1, playerPath: ["8", "9"] }));
  assert.equal(opening[0].counts["9"], 0);
  assert.equal(memory.hiddenMineNodeIds.length, 5);
  assert.equal(new Set(memory.hiddenMineNodeIds).size, 5);
  const mine = memory.hiddenMineNodeIds[0];
  const reveal = hunter.move(context("1", { memory, player: mine, playerPath: ["1", mine], playerMoved: true, turn: 2 }));
  const revealEffect = reveal.find((command) => command.effect === "summoner-reveal");
  assert.ok(revealEffect);
  assert.ok(revealEffect.nodeIds.includes(mine));
  assert.ok(Object.prototype.hasOwnProperty.call(revealEffect.counts, mine));
  assert.equal(revealEffect.persistent, true);
  assert.equal(hunter.attack(context("1", { memory, player: mine }))[0]?.trigger, "hidden-summon");
});

test("A-13 starts fire in the left column on turn one and advances each turn", () => {
  const hunter = createHunter("black-snake", null);
  const memory = {};
  const first = hunter.move(context(null, { memory, turn: 1 }))[0];
  assert.equal(first.effect, "black-snake-fire");
  assert.ok(first.nodeIds.every((id) => grid.find((node) => node.id === id).column === 1));
  const second = hunter.move(context(null, { memory, turn: 2 }))[0];
  assert.ok(second.nodeIds.every((id) => grid.find((node) => node.id === id).column === 2));
  assert.equal(hunter.attack(context(null, { memory, player: second.nodeIds[0] }))[0]?.trigger, "black-snake-fire");
});

test("A-13 fire crosses the gap into the ember map and clears after its right edge", () => {
  const hunter = createHunter("black-snake", null);
  const memory = {};
  const nodes = [
    { id: "m1", column: 1, mapLayer: "main" },
    { id: "m2", column: 2, mapLayer: "main" },
    { id: "e1", column: 4, mapLayer: "ember" },
    { id: "e2", column: 5, mapLayer: "ember" },
  ];
  const joinedContext = (turn) => ({ nodes, edges: [], memory, turn, mapLayer: "joined" });
  const turns = [1, 2, 3, 4].map((turn) => hunter.move(joinedContext(turn))[0]);
  assert.deepEqual(turns.slice(0, 3).map((command) => command.nodeIds), [["m1"], ["m2"], ["e1"]]);
  assert.ok(turns[3].nodeIds.includes("e2"));
  assert.equal(memory.blackSnakeLanes.some((lane) => lane.bornTurn === 1), true);
  const next = hunter.move(joinedContext(5))[0];
  assert.equal(next.nodeIds.includes("e2"), false);
  assert.equal(memory.blackSnakeLanes.some((lane) => lane.bornTurn === 1), false);
});

test("A-13 fire moves and hits while A-13's summon schedule is frozen", () => {
  const hunter = createHunter("black-snake", null);
  const memory = {};
  const nodes = Array.from({ length: 7 }, (_, index) => ({ id: String(index + 1), column: index + 1 }));
  const action = (turn, advanceExistingHazardsOnly = false) =>
    hunter.move({ nodes, memory, turn, advanceExistingHazardsOnly })[0];
  assert.deepEqual(action(1).nodeIds, ["1"]);
  assert.deepEqual(action(2).nodeIds, ["2"]);
  assert.deepEqual(action(3).nodeIds, ["3"]);
  const firstSkip = action(3, true);
  assert.equal(firstSkip.spawned, false);
  assert.deepEqual(firstSkip.nodeIds, ["4"]);
  assert.equal(hunter.attack({ memory, player: "4" })[0]?.trigger, "black-snake-fire");
  const secondSkip = action(3, true);
  assert.equal(secondSkip.spawned, false);
  assert.deepEqual(secondSkip.nodeIds, ["5"]);
  const resumed = action(4);
  assert.equal(resumed.spawned, true);
  assert.deepEqual(resumed.nodeIds, ["1", "6"]);
});

test("A-14 reverses the player's displacement and spawns a proto after two completed rounds", () => {
  const hunter = createHunter("death-will", "9");
  const commands = hunter.move(context("9", { turn: 3, player: "8", playerPath: ["9", "8"] }));
  assert.equal(commands.find((command) => command.type === "move")?.to, "death-will:3:4");
  assert.equal(commands.find((command) => command.type === "spawn")?.hunterId, "proto");
});

test("A-15 launches an information wave from the top row every three rounds", () => {
  const hunter = createHunter("terminal", null);
  const memory = {};
  const first = hunter.move(context(null, { memory, turn: 1 }))[0];
  assert.equal(first.effect, "terminal-wave");
  assert.ok(first.nodeIds.every((id) => grid.find((node) => node.id === id).row === 1));
  const second = hunter.move(context(null, { memory, turn: 2 }))[0];
  assert.ok(second.nodeIds.every((id) => grid.find((node) => node.id === id).row === 2));
  assert.equal(hunter.attack(context(null, { memory, player: second.nodeIds[0] }))[0]?.trigger, "terminal-wave");
});

test("A-15 shares the main grid's wave rows with vertically offset Ember nodes", () => {
  const board = (rows, prefix) => ({ rows, columns: 1, edges: [], nodes: Array.from({ length: rows }, (_, index) =>
    ({ id: `${prefix}${index + 1}`, row: index + 1, column: 1 })) });
  const main = board(5, "m");
  const side = board(3, "e");
  const hunter = createHunter("terminal", null);
  for (const [offset, firstEmberNode, secondEmberNode] of [
    [-1, "e1", "e2"], [0, null, "e1"], [.35, null, "e1"], [.65, null, null], [1, null, null],
  ]) {
    const map = joinPursuitMaps(main, side, { sideVerticalOffset: offset });
    const memory = {};
    const context = { nodes: map.nodes, memory, hazardRows: main.rows };
    const first = hunter.move({ ...context, turn: 1 })[0];
    assert.deepEqual(first.nodeIds, firstEmberNode ? ["m1", firstEmberNode] : ["m1"]);
    const second = hunter.move({ ...context, turn: 2 })[0];
    assert.deepEqual(second.nodeIds, secondEmberNode ? ["m2", secondEmberNode] : ["m2"]);
    for (const node of map.nodes) {
      assert.equal(Boolean(hunter.attack({ ...context, player: node.id }).length), second.nodeIds.includes(node.id));
    }
    const shifted = joinPursuitMaps(main, side, { sideVerticalOffset: 1 });
    assert.deepEqual(hunter.attack({ ...context, nodes: shifted.nodes, player: "e1" }), []);
  }
});

test("column fire and row waves cross gaps with no playable nodes", () => {
  const nodes = [{ id: "near", row: 2, column: 2 }, { id: "far", row: 4, column: 4 }];
  for (const id of ["black-snake", "terminal"]) {
    const hunter = createHunter(id, null);
    const memory = {};
    const action = (turn, advanceExistingHazardsOnly = false) =>
      hunter.move({ nodes, memory, turn, hazardColumns: 4, hazardRows: 4, advanceExistingHazardsOnly })[0];
    assert.deepEqual(action(1).nodeIds, []);
    assert.deepEqual(action(2).nodeIds, ["near"]);
    const empty = action(3);
    assert.deepEqual(empty.nodeIds, []);
    assert.equal(empty.lanes[0].position, 3);
    assert.deepEqual(hunter.attack({ memory, player: "near" }), []);
    assert.deepEqual(action(3, true).nodeIds, ["far"]);
    assert.deepEqual(action(3, true).lanes, []);
  }
});

test("A-16 moves its structure companion with a growing budget and resolves the warned cross", () => {
  const hunter = createHunter("mechanist", "1");
  const spawn = hunter.spawnUnits(context("1"))[0];
  assert.equal(spawn.unitId, "mechanist-partner");
  const memory = {};
  const units = [{ unitId: spawn.unitId, hunterId: "mechanist", position: spawn.position, alive: true }];
  const turn1 = hunter.move(context("1", { memory, turn: 1, units }));
  assert.ok(turn1.some((command) => command.effect === "mechanist-star" && command.active === false));
  const target = memory.mechanistTarget;
  const targetNode = grid.find((node) => node.id === target);
  const sameRowPlayer = grid.find((node) => node.row === targetNode.row && node.id !== target);
  assert.equal(memory.mechanistDueTurn, 2);
  const hit = hunter.attack(context("1", { memory, turn: 2, player: sameRowPlayer.id }));
  assert.equal(hit[0]?.trigger, "mechanist-engineering-star");
  const longNodes = Array.from({ length: 8 }, (_, index) => ({ id: String(index + 1), row: 1, column: index + 1, type: "empty" }));
  const longEdges = longNodes.slice(0, -1).map((node, index) => [node.id, longNodes[index + 1].id]);
  const longContext = { nodes: longNodes, edges: longEdges, player: "8", turn: 4, memory: {}, units: [{ ...units[0], position: "2" }] };
  const turn4 = hunter.move({ ...longContext, hunter: "1", random: () => 0, lineDistances: Object.fromEntries(longNodes.map((node) => [node.id, 8 - Number(node.id)])) });
  assert.equal(turn4.filter((command) => command.type === "move" && command.unitId === spawn.unitId).length, 3);
  const stunned = hunter.move({ ...longContext, turn: 5, stunnedUnits: new Set([spawn.unitId]) });
  assert.equal(stunned.some((command) => command.unitId === spawn.unitId), false);
  assert.equal(longContext.memory.mechanistPartnerTurns, 4);
  const recovered = hunter.move({ ...longContext, turn: 6 });
  assert.equal(recovered.filter((command) => command.type === "move" && command.unitId === spawn.unitId).length, 4);
});

test("B-4 only opens the 16-12 challenge choice on same-cell contact", () => {
  const hunter = createHunter("b4", "1");
  const adjacent = hunter.attack(context("1", { player: "2", memory: {} }));
  assert.deepEqual(adjacent, []);
  const memory = {};
  const contact = hunter.attack(context("1", { player: "1", hunter: "1", memory }));
  assert.equal(contact[0]?.effect, "b4-challenge-demand");
  assert.equal(memory.b4ChallengePending, true);
  assert.deepEqual(hunter.move(context("1", { player: "1", hunter: "1", memory })), []);
});

test("C-9 advances on its route without selecting or storing an operator secret", () => {
  const hunter = createHunter("zuba", "1");
  const memory = {};
  const operators = [{ id: "secret", name: "Archetto" }, { id: "other", name: "Amiya" }];
  const commands = hunter.move(context("1", { memory, operatorNames: operators, random: () => 0, turn: 1, path: ["1", "2", "3", "6", "9"] }));
  assert.ok(commands.some((command) => command.type === "move"));
  assert.deepEqual(memory, {});
  const caught = hunter.attack(context("1", { memory, player: "9", ap: 0 }));
  assert.equal(caught[0]?.trigger, "zuba-failed-guess");
  assert.deepEqual(hunter.move(context("1", { memory, ap: 0 })), []);
});

test("C-9 controls record an externally determined correct or incorrect answer", async () => {
  const app = (await import("node:fs/promises")).readFile;
  const source = await app(new URL("../app.js", import.meta.url), "utf8");
  const html = (await app(new URL("../index.html", import.meta.url), "utf8"));
  assert.match(source, /function recordZubaAnswer\(correct\)/);
  assert.match(source, /memory\.zubaGuessesLeft = Number\(memory\.zubaGuessesLeft \?\? 3\) - 1/);
  assert.match(html, /id="zubaCorrectButton"/);
  assert.match(html, /id="zubaIncorrectButton"/);
  assert.doesNotMatch(source, /zubaSecretId|zubaSecretName|operatorNames/);
  assert.doesNotMatch(html, /zubaQuestion|zubaGuessButton|id="zubaGuess"/);
});

test("C-9 same-node contact and the opening state do not trigger pursuit", () => {
  const hunter = createHunter("zuba", "1");
  assert.deepEqual(hunter.attack(context("1", { player: "1", turn: 1, ap: 8 })), []);
  assert.deepEqual(hunter.attack(context("1", { player: "1", turn: 0, ap: 0 })), []);
  assert.equal(hunter.attack(context("1", { memory: { zubaGuessesLeft: 0 } }))[0]?.trigger, "zuba-failed-guess");
  assert.deepEqual(hunter.attack(context("1", { ap: 0, memory: { pursuitTriggered: true } })), []);
});
