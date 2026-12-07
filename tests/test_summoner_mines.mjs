import assert from "node:assert/strict";
import test from "node:test";
import { createHunter } from "../hunters/index.mjs";

const nodes = Array.from({ length: 25 }, (_, i) => ({ id: `n${i}`, row: Math.floor(i / 5), column: i % 5 }));
const context = (memory, overrides = {}) => ({ nodes, edges: [], player: "n24", hunter: null, turn: 1, memory, random: () => 0, ...overrides });

test("Summoner keeps revealed numbers and expands zero cells", () => {
  const hunter = createHunter("summoner", null); const memory = {};
  const first = hunter.move(context(memory, { playerMoved: true, playerPath: ["n24", "n24"], player: "n24" })).find((command) => command.effect === "summoner-reveal");
  assert.ok(first);
  const firstCounts = { ...first.counts };
  const second = hunter.move(context(memory, { playerMoved: true, playerPath: ["n24", "n23"], player: "n23", turn: 2 })).find((command) => command.effect === "summoner-reveal");
  assert.ok(second);
  for (const [id, count] of Object.entries(firstCounts)) assert.equal(second.counts[id], count);
  assert.ok(second.nodeIds.length >= Object.keys(firstCounts).length);
});

test("Summoner records zero when no mine is adjacent", () => {
  const hunter = createHunter("summoner", null); const memory = { hiddenMineNodeIds: ["n0", "n4", "n20"] };
  const command = hunter.move(context(memory, { playerMoved: true, playerPath: ["n12", "n12"], player: "n12" })).find((item) => item.effect === "summoner-reveal");
  assert.equal(command.counts.n12, 0);
  assert.ok(command.nodeIds.includes("n12"));
});

test("Summoner waits for the first landing and excludes its square neighborhood", () => {
  const hunter = createHunter("summoner", null);
  const memory = {};
  assert.deepEqual(hunter.move(context(memory, { playerMoved: false })), []);
  assert.equal(memory.hiddenMineNodeIds, undefined);
  // A save created by the previous version may already have mines before the first move.
  memory.hiddenMineNodeIds = ["n0", "n6", "n7", "n12", "n18"];
  const first = context(memory, { player: "n12", playerMoved: true, playerPath: ["n11", "n12"], turn: 3 });
  assert.deepEqual(hunter.attack(first), []);
  const [reveal] = hunter.move(first);
  assert.equal(reveal.counts.n12, 0);
  assert.equal(memory.hiddenMineNodeIds.length, 5);
  assert.ok(memory.hiddenMineNodeIds.every((id) => !["n6", "n7", "n8", "n11", "n12", "n13", "n16", "n17", "n18"].includes(id)));
  const mines = [...memory.hiddenMineNodeIds];
  const second = context(memory, { player: "n0", playerMoved: true, playerPath: ["n12", "n0"], turn: 4 });
  hunter.move(second);
  assert.deepEqual(memory.hiddenMineNodeIds, mines);
  assert.equal(hunter.attack(second)[0].trigger, "hidden-summon");
});

test("Summoner catches only when the player enters a hidden mine", () => {
  const hunter = createHunter("summoner", null); const memory = { hiddenMineNodeIds: ["n12"], summonerLastRevealNode: "n24" };
  assert.equal(hunter.attack(context(memory, { player: "n11" })).length, 0);
  assert.equal(hunter.attack(context(memory, { player: "n12" }))[0].trigger, "hidden-summon");
});
