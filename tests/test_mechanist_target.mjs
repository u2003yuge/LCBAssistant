import assert from "node:assert/strict";
import test from "node:test";
import { createHunter } from "../hunters/index.mjs";

const nodes = Array.from({ length: 25 }, (_, i) => ({ id: `n${i}`, row: Math.floor(i / 5), column: i % 5 }));
const context = (memory, turn, overrides = {}) => ({ nodes, edges: [], player: "n24", hunter: "n12", memory, turn, random: () => .01, ...overrides });

test("Mechanist warns on turns 1, 3 and 5 and resolves each marked cell on the following turn", () => {
  const hunter = createHunter("mechanist", "n12"); const memory = {};
  for (const turn of [1, 3, 5]) {
    const warning = hunter.move(context(memory, turn)).find((command) => command.effect === "mechanist-star");
    assert.equal(warning.active, false);
    assert.equal(memory.mechanistDueTurn, turn + 1);
    const marked = warning.nodeId;
    const attack = hunter.move(context(memory, turn + 1)).find((command) => command.effect === "mechanist-star");
    assert.equal(attack.active, true);
    assert.equal(attack.nodeId, marked);
    assert.equal(memory.mechanistTarget, null);
  }
});

test("Mechanist attacks the stored target's row and column, and never attacks during the warning turn", () => {
  const hunter = createHunter("mechanist", "n12");
  const memory = { mechanistTarget: "n6", mechanistDueTurn: 2 };
  for (const player of ["n6", "n5", "n9", "n1", "n21"]) {
    assert.deepEqual(hunter.attack(context(memory, 1, { player })), []);
    assert.ok(hunter.attack(context(memory, 2, { player })).some((command) => command.trigger === "mechanist-engineering-star"));
  }
  assert.deepEqual(hunter.attack(context(memory, 2, { player: "n24" })), []);
  assert.equal(memory.mechanistTarget, "n6", "player movement never shifts the stored center");
});

test("Mechanist randomly marks any valid node, including but not preferring the player's cell", () => {
  const hunter = createHunter("mechanist", "n12");
  for (let index = 0; index < nodes.length; index += 1) {
    const memory = {};
    const commands = hunter.move(context(memory, 1, { random: () => (index + .1) / nodes.length }));
    const warning = commands.find((command) => command.effect === "mechanist-star");
    assert.equal(warning.nodeId, nodes[index].id);
    assert.equal(memory.mechanistTarget, nodes[index].id);
  }
  const memory = {};
  hunter.move(context(memory, 1, { nodes: [{ id: "disabled", disabled: true }, { id: "blocked", blocked: true }, ...nodes] }));
  assert.equal(memory.mechanistTarget, "n0");
});
