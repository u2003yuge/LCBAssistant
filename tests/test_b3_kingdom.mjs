import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createHunter } from "../hunters/index.mjs";
import { kingdomPlayerMovement } from "../hunters/kingdom-movement.mjs";

const nodes = Array.from({ length: 12 }, (_, column) => ({ id: `n${column}`, row: 0, column }));
const edges = nodes.slice(1).map((node, index) => [nodes[index].id, node.id]);
const context = (memory = {}, overrides = {}) => ({ nodes, edges, hunter: "n0", player: "n11", turn: 1, memory, random: () => 0, ...overrides });
const moves = (commands) => commands.filter((command) => command.type === "move");
const text = "每回合沿路线移动1格<br />每第3回合随机选择一个地块并在其周围12格覆盖“国度”，玩家处于国度地块内时无法使用加工品进行移动，且皇帝的利刃改为移动6格。";

test("B-3 preserves the requested description verbatim", () => {
  const config = JSON.parse(readFileSync(new URL("../config/hunter.json", import.meta.url), "utf8"));
  assert.equal(createHunter("b3").description, text);
  assert.equal(config.hunters.b3.description, text);
});

test("B-3 has no kingdom and takes one road step during turns one and two", () => {
  for (const turn of [1, 2]) {
    const memory = {};
    const commands = createHunter("b3", "n0").move(context(memory, { turn }));
    assert.deepEqual(moves(commands).map((command) => command.to), ["n1"]);
    assert.deepEqual(memory.kingdomNodes, []);
    assert.equal(commands.some((command) => command.effect === "kingdom"), false);
  }
});

test("B-3 third-turn kingdom rolls may choose the player's own cell and grant six steps", () => {
  for (const turn of [3, 6, 9]) {
    const memory = {};
    const commands = createHunter("b3", "n0").move(context(memory, { turn, random: () => .999 }));
    assert.equal(memory.kingdomCenter, "n11");
    assert.ok(memory.kingdomNodes.includes("n11"));
    assert.equal(moves(commands).length, 6);
    assert.equal(commands.find((command) => command.effect === "kingdom").castKingdom, true);
  }
});

test("B-3 does not get a third-turn bonus when the player is outside the new kingdom", () => {
  const memory = {};
  const commands = createHunter("b3", "n0").move(context(memory, { turn: 3 }));
  assert.equal(memory.kingdomCenter, "n0");
  assert.equal(moves(commands).length, 1);
});

test("B-3 movement follows the player's kingdom membership, never the hunter's", () => {
  const hunter = createHunter("b3", "n0");
  assert.equal(moves(hunter.move(context({ kingdomNodes: ["n0"] }, { turn: 4 }))).length, 1);
  assert.equal(moves(hunter.move(context({ kingdomNodes: ["n11"] }, { turn: 4 }))).length, 6);
  const memory = { kingdomNodes: ["n10", "n11"] };
  const ongoing = hunter.move(context(memory, { turn: 4 }));
  assert.equal(moves(ongoing).length, 6);
  assert.equal(ongoing.find((command) => command.effect === "kingdom").castKingdom, false);
  assert.equal(moves(hunter.move(context(memory, { turn: 5, player: "n9" }))).length, 1);
  assert.deepEqual(memory.kingdomNodes, ["n10", "n11"]);
});

test("B-3 follows the lure using the real player's kingdom movement budget", () => {
  const hunter = createHunter("b3", "n0");
  const move = (kingdomNodes) => moves(hunter.move(
    context({ kingdomNodes }, { turn: 4, player: "n10" }), { player: "n11" },
  )).map(({ to }) => to);
  assert.deepEqual(move(["n11"]), ["n1", "n2", "n3", "n4", "n5", "n6"]);
  assert.deepEqual(move(["n10"]), ["n1"]);
});

test("B-3 artifact restrictions agree with the same player-inside condition", () => {
  for (const player of ["n11", "n9"]) {
    const movement = kingdomPlayerMovement({ hunterId: "b3", player, kingdomNodes: ["n11"], nodes, edges });
    assert.equal(movement.artifactsBlocked, player === "n11");
    assert.equal(movement.footOnly, false);
  }
});
