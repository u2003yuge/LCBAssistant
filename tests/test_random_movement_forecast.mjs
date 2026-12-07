import assert from "node:assert/strict";
import test from "node:test";
import { createHunter } from "../hunters/index.mjs";
import { mimicArtifactMoveCommands } from "../hunters/AdvancedHunters.mjs";

const nodes = Array.from({ length: 25 }, (_, index) => ({ id: `n${index}`, row: Math.floor(index / 5), column: index % 5, type: "event" }));
const context = { nodes, edges: [["n0", "n1"], ["n1", "n2"]], path: ["n0", "n1", "n2"], hunter: "n0", player: "n2", turn: 3, memory: {}, lineDistances: { n1: 1, n2: 0 }, random: () => .7 };

test("jetpack rounds advertise random legal landings while ordinary jet movement remains fixed", () => {
  const jet = createHunter("jet", "n0");
  const ordinary = jet.move({ ...context, turn: 2 }).filter((command) => command.type === "move");
  assert.ok(ordinary.length > 0);
  assert.ok(ordinary.every((command) => !command.random));
  const invalidNodes = [...nodes, { id: "blocked", blocked: true }, { id: "disabled", disabled: true }];
  const choices = [0, .4, .99].map((sample) => jet.move({ ...context, nodes: invalidNodes, random: () => sample }).find((command) => command.type === "move"));
  assert.ok(choices.every((command) => command.random && nodes.some((node) => node.id === command.to && node.id !== "n0")));
  assert.equal(new Set(choices.map((command) => command.to)).size, 3);
});

test("a random artifact draw remains uncertain; a specified deterministic artifact does not", () => {
  const beast = createHunter("beast", "n0");
  const random = beast.move({ ...context, memory: {}, random: () => .3 }).find((command) => command.type === "move");
  assert.equal(random.artifactId, "m01");
  assert.equal(random.random, true);
  const specified = beast.move({ ...context, memory: {}, mimicArtifact: "m01" }).find((command) => command.type === "move");
  assert.equal(specified.to, random.to);
  assert.ok(!specified.random);
});

test("small compass teleports randomly even when Fang has a geometric preference", () => {
  const rolls = [0, .5, .99].map((sample) => mimicArtifactMoveCommands({ ...context, random: () => sample }, "n0", "m07").find((command) => command.type === "move"));
  assert.ok(rolls.every((command) => command.random));
  assert.equal(new Set(rolls.map((command) => command.to)).size, 3);
  const stolen = [0, .5, .99].map((sample) => mimicArtifactMoveCommands({ ...context, random: () => sample }, "n0", "m07", "primary", "Fang", { targetPreference: "geometry", stolen: true }).find((command) => command.type === "move"));
  assert.deepEqual(stolen, rolls);
});
