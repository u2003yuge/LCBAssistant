import assert from "node:assert/strict";
import test from "node:test";
import { createHunter } from "../hunters/index.mjs";
import { centerSymmetricNode } from "../hunters/center-symmetry.mjs";
import { createMapGridLayout } from "../map-layer-layout.mjs";
import { joinPursuitMaps } from "../map-layer-runtime.mjs";

const nodes = [
  { id: "tl", row: 1, column: 1 }, { id: "tr", row: 1, column: 5 },
  { id: "bl", row: 5, column: 1 }, { id: "br", row: 5, column: 5 },
  { id: "gap-opposite", row: 2, column: 3 },
];
const base = { nodes, edges: [["tl", "tr"], ["tr", "br"], ["br", "bl"]], player: "tr", playerPath: ["tl", "tr"], turn: 1, memory: {}, units: [] };

test("death-will spawns opposite the player and reverses each move from its own position", () => {
  assert.equal(centerSymmetricNode(nodes, "tr").id, "bl");
  assert.equal(centerSymmetricNode(nodes, "tl").id, "br");
  const hunter = createHunter("death-will", "br");
  assert.equal(hunter.spawnPosition({ ...base, player: "tl" }), "br");
  const move = hunter.move(base).find((command) => command.type === "move");
  assert.equal(move.to, "bl");
  assert.equal(move.mode, "center-symmetry");
});

test("death-will can move to a missing node and return to a real node without altering the board", () => {
  const before = structuredClone(nodes);
  const hunter = createHunter("death-will", "br");
  const commands = hunter.move({ ...base, player: "tr", playerPath: ["tl", "gap-opposite", "tr"] });
  const moves = commands.filter((command) => command.type === "move");
  assert.deepEqual(moves.map((command) => command.to), ["bl"]);
  const [intoGap] = hunter.move({ ...base, player: "gap-opposite", playerPath: ["tl", "gap-opposite"] });
  assert.equal(intoGap.to, "death-will:4:3");
  assert.equal(intoGap.ignorePath, true);
  const fromGap = createHunter("death-will", intoGap.to);
  assert.equal(fromGap.move({ ...base, playerPath: ["gap-opposite", "tr"] })[0].to, "bl");
  assert.deepEqual(nodes, before);
  const layout = createMapGridLayout({ rows: 5, columns: 5, nodes });
  const player = layout.point(nodes.find((node) => node.id === "gap-opposite"));
  const opposite = layout.point(intoGap.toPoint);
  assert.equal(player.x + opposite.x, 900);
  assert.equal(player.y + opposite.y, 547);
});

test("death-will keeps its offset when moved and uses only the current action after stun", () => {
  for (const position of ["tr", "bl"]) {
    const hunter = createHunter("death-will", position);
    assert.deepEqual(hunter.move({ ...base, primaryStunned: true }), []);
    assert.deepEqual(hunter.move({ ...base, playerMoved: false }), []);
    assert.deepEqual(hunter.move({ ...base, playerPath: ["tr"] }), []);
    assert.deepEqual(hunter.move({ ...base, playerPath: ["tr", "tl", "tr"] }), []);
    const [move] = hunter.move({ ...base, player: "gap-opposite", playerPath: ["tr", "gap-opposite"] });
    assert.equal(move.from, position);
    assert.equal(move.to, position === "tr" ? "death-will:0:7" : "death-will:4:3");
  }
});

test("death-will resolves real and virtual positions in the hunter's map layer", () => {
  const ember = { rows: 3, columns: 3, nodes: [
    { id: "ember-start", row: 1, column: 1 },
    { id: "ember-hunter", row: 2, column: 2 },
    { id: "ember-player", row: 2, column: 1 },
  ], edges: [] };
  const map = joinPursuitMaps({ rows: 5, columns: 5, nodes, edges: [] }, ember);
  const context = { ...base, nodes: map.nodes, player: "ember-player", playerPath: ["ember-start", "ember-player"] };
  const [move] = createHunter("death-will", "ember-hunter").move(context);
  assert.equal(move.to, "death-will:ember:1:2");
  assert.equal(move.toPoint.mapLayer, "ember");
  const [back] = createHunter("death-will", move.to).move({ ...context, playerPath: [...context.playerPath].reverse() });
  assert.equal(back.to, "ember-hunter");
  assert.equal(createHunter("death-will", "br").move(context)[0].to, "death-will:4:5");
});

test("death-will's proto starts pursuing on the next turn after spawning and keeps moving", () => {
  const hunter = createHunter("death-will", "br"); const memory = {};
  const spawn = hunter.move({ ...base, memory, turn: 3 }).find((command) => command.type === "spawn");
  assert.equal(spawn.hunterId, "proto");
  let position = "bl";
  for (const [turn, expected] of [[4, "br"], [5, "tr"]]) {
    const commands = hunter.move({ ...base, memory, turn, playerPath: [], units: [{ unitId: "death-will-proto", hunterId: "proto", position, alive: true }] });
    const dogMove = commands.find((command) => command.type === "move" && command.unitId === "death-will-proto");
    assert.equal(dogMove.to, expected);
    assert.equal(commands.some((command) => command.type === "spawn"), false);
    position = dogMove.to;
  }
  const dog = createHunter("proto", position);
  assert.equal(dog.attack({ ...base, hunter: position })[0].target, "tr");
});

test("a standalone proto continues taking one normal road step per turn", () => {
  const dog = createHunter("proto", "bl");
  assert.deepEqual(dog.move({ ...base, hunter: "bl", path: ["bl", "br", "tr"], moveBudget: dog.beginTurn() }).map((command) => command.to), ["br"]);
});
