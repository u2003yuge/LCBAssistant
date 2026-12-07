import assert from "node:assert/strict";
import test from "node:test";
import { createHunter } from "../hunters/index.mjs";
import { beastArtifactProbabilities, BEAST_ARTIFACT_IDS, BEAST_FOOT, DEFAULT_BEAST_ARTIFACT_WEIGHTS, rollBeastArtifact } from "../hunters/artifact-random.mjs";
import { artifactMoveCandidates, artifactMovePlan, artifactMoveTarget, resolveMovementArtifact } from "../hunters/artifact-movement.mjs";
import { mimicArtifactMoveCommands } from "../hunters/AdvancedHunters.mjs";

const nodes = Array.from({ length: 49 }, (_, i) => ({ id: `n${i}`, row: Math.floor(i / 7), column: i % 7, type: "empty" }));
const ctx = (memory = {}, overrides = {}) => ({ nodes, hunter: "n0", player: "n48", turn: 4, memory, random: () => 0, edges: [], ...overrides });

test("beast weights strongly reduce unrestricted parts and never include Cannots", () => {
  const rates = beastArtifactProbabilities();
  assert.equal(rates.length, 15);
  assert.ok(!BEAST_ARTIFACT_IDS.includes("m10") && !BEAST_ARTIFACT_IDS.includes("m16"));
  const probability = (id) => rates.find((item) => item.id === id).probability;
  for (const id of ["m07", "m08", "m09", "m11", "m13", "m14"]) assert.ok(probability(id) <= probability("m01") / 10, id);
  assert.ok(Math.abs(rates.reduce((sum, item) => sum + item.probability, 0) - 1) < 1e-12);
  assert.equal(probability(BEAST_FOOT), .3);
  assert.equal(rollBeastArtifact(() => .299999), BEAST_FOOT);
  assert.equal(rollBeastArtifact(() => .3), "m01");
  const total = BEAST_ARTIFACT_IDS.reduce((sum, id) => sum + DEFAULT_BEAST_ARTIFACT_WEIGHTS[id], 0);
  for (const id of BEAST_ARTIFACT_IDS) assert.equal(probability(id), .7 * DEFAULT_BEAST_ARTIFACT_WEIGHTS[id] / total);
});

test("beast custom weights apply to the rule engine; zero total does not silently pick a part", () => {
  const weights = Object.fromEntries(BEAST_ARTIFACT_IDS.map((id) => [id, 0]));
  assert.equal(rollBeastArtifact(() => .9, weights), BEAST_FOOT);
  assert.deepEqual(createHunter("beast", "n0").move(ctx({}, { artifactWeights: weights })), []);
  weights.m11 = 100;
  for (const sample of [.3, .5, .999]) {
    assert.equal(rollBeastArtifact(() => sample, { ...weights, m10: 1e9, m16: 1e9 }), "m11");
    const memory = {};
    createHunter("beast", "n0").move(ctx(memory, { artifactWeights: weights, random: () => sample }));
    assert.equal(memory.lastRandomArtifact, "m11");
  }
  const memory = {};
  createHunter("beast", "n0").move(ctx(memory, { mimicArtifact: "m16", artifactWeights: weights, random: () => .3 }));
  assert.equal(memory.lastRandomArtifact, "m11", "excluded items cannot be injected as manual choices");
  assert.equal(DEFAULT_BEAST_ARTIFACT_WEIGHTS.m01, 20);
});

test("beast uses its announced result without rerolling, including a one-road-step foot turn", () => {
  const edges = [["n0", "n1"], ["n1", "n2"]];
  const random = () => { throw new Error("unexpected reroll"); };
  const hunter = createHunter("beast", "n0");
  const foot = hunter.move(ctx({ beastNextArtifact: BEAST_FOOT }, { player: "n2", edges, random }));
  assert.deepEqual(foot.map(({ type, to }) => [type, to]), [["move", "n1"]]);
  const part = hunter.move(ctx({ beastNextArtifact: "m01" }, { player: "n2", edges, random }));
  assert.equal(part[0].itemId, "m01");
});

test("Fang plans with the user's remaining charges and consumes one charge per action", () => {
  const memory = { fangArtifact: { id: "m06", remainingUses: 2 } };
  const hunter = createHunter("fang", "n0");
  const commands = hunter.move(ctx(memory, { playerItems: [] }));
  const movement = commands.find((command) => command.type === "move");
  assert.equal(commands[0].itemId, "m06");
  assert.ok(movement.ignorePath);
  const player = nodes.find((node) => node.id === "n48");
  const distance = (node) => Math.hypot(node.row - player.row, node.column - player.column);
  const nearest = Math.min(...artifactMoveCandidates({ nodes, position: "n0", artifact: "m06" }).map(distance));
  assert.equal(distance(nodes.find((node) => node.id === movement.to)), nearest);
  assert.equal(memory.fangArtifact.remainingUses, 1);
  hunter.position = movement.to;
  hunter.move(ctx(memory, { hunter: movement.to, turn: 5 }));
  assert.equal(memory.fangArtifact.remainingUses, 0);
  const fallback = hunter.move(ctx(memory, { turn: 7, path: [hunter.position, "n48"], edges: [[hunter.position, "n48"]] }));
  assert.ok(fallback.some((command) => command.mode === "path"));
  assert.ok(!fallback.some((command) => command.type === "use-item"));
});

const finiteFixtures = [
  { artifact: "m03", uses: 3, ids: [0, 1, 6, 7, 8, 14, 16, 18, 21, 27, 40, 43, 45, 48] },
  { artifact: "m05", uses: 2, ids: [0, 1, 8, 13, 18, 27, 33, 34, 36, 45, 48] },
  { artifact: "m06", uses: 2, ids: [0, 6, 7, 9, 12, 13, 14, 21, 27, 30, 31, 33, 37, 40, 41, 44, 48] },
  { artifact: "m14", uses: 2, ids: [0, 8, 14, 17, 21, 22, 32, 38, 43, 48] },
];

for (const { artifact, uses, ids } of finiteFixtures) {
  test(artifact + " can take a farther first step to finish closer after its finite uses", () => {
    const sparse = nodes.filter((node) => ids.includes(Number(node.id.slice(1))));
    const context = ctx({}, { nodes: sparse });
    const options = { remainingUses: uses, preference: "geometry" };
    const plan = artifactMovePlan(context, "n0", artifact, options);
    const greedy = artifactMoveTarget(context, "n0", artifact,
      artifactMoveCandidates({ nodes: sparse, position: "n0", artifact }), "geometry");
    const greedyFinish = artifactMovePlan(context, greedy.id, artifact, { ...options, remainingUses: uses - 1 }).at(-1) || greedy;
    const distance = (node) => Math.hypot(node.row - 6, node.column - 6);
    assert.equal(plan.length, uses);
    assert.ok(distance(plan[0]) > distance(greedy));
    assert.ok(distance(plan.at(-1)) < distance(greedyFinish));
    let from = "n0";
    for (const node of plan) {
      assert.ok(artifactMoveCandidates({ nodes: sparse, position: from, artifact }).some((candidate) => candidate.id === node.id));
      from = node.id;
    }
    const commands = mimicArtifactMoveCommands(context, "n0", artifact, "primary", "test", {
      targetPreference: "geometry", remainingUses: uses,
    });
    assert.deepEqual(commands.filter((command) => command.type === "move").map((command) => command.to), [plan[0].id]);
  });
}

test("Fang replans from the current player position and the remaining charge count", () => {
  const fixture = finiteFixtures.find(({ artifact }) => artifact === "m06");
  const sparse = nodes.filter((node) => fixture.ids.includes(Number(node.id.slice(1))));
  const memory = { fangArtifact: { id: "m06", remainingUses: 2 } };
  const hunter = createHunter("fang", "n0");
  const first = hunter.move(ctx(memory, { nodes: sparse })).find((command) => command.type === "move");
  assert.equal(first.to, "n7");
  assert.equal(memory.fangArtifact.remainingUses, 1);
  hunter.position = first.to;
  const second = hunter.move(ctx(memory, { nodes: sparse, hunter: first.to, player: "n14", turn: 5 })).find((command) => command.type === "move");
  assert.equal(second.to, "n14");
  assert.equal(memory.fangArtifact.remainingUses, 0);
  const lastCharge = { fangArtifact: { id: "m06", remainingUses: 1 } };
  const lastMove = createHunter("fang", "n0").move(ctx(lastCharge, { nodes: sparse })).find((command) => command.type === "move");
  assert.equal(lastMove.to, "n21");
});

test("finite artifact planning captures an immediately reachable player and does not mutate inventory", () => {
  const memory = { artifactShopNodeIds: ["n1"] };
  const before = structuredClone(memory);
  assert.deepEqual(artifactMovePlan(ctx(memory, { player: "n1" }), "n0", "m03").map((node) => node.id), ["n1"]);
  assert.deepEqual(artifactMovePlan(ctx(memory), "n0", "m03", { remainingUses: 0 }), []);
  assert.deepEqual(memory, before);
});

test("Fang preserves charges if no legal node exists, and a pending demand stops movement", () => {
  const memory = { fangArtifact: { id: "m10", remainingUses: 2 } };
  assert.deepEqual(createHunter("fang", "n0").move(ctx(memory)), []);
  assert.equal(memory.fangArtifact.remainingUses, 2);
  const pending = { fangItemDemandPending: true, fangArtifact: { id: "m11", remainingUses: 3 } };
  assert.deepEqual(createHunter("fang", "n0").move(ctx(pending)), []);
  assert.equal(pending.fangArtifact.remainingUses, 3);
});

test("Fang waits for the next theft after a horn finds no combat node", () => {
  const memory = { fangArtifact: { id: "m15", remainingUses: 1 }, fangDemandTurn: 3 };
  const hunter = createHunter("fang", "n0");
  assert.equal(hunter.move(ctx(memory, { turn: 3 }))[0]?.effect, "fang-horn-stalled");
  const combatNodes = nodes.map((node) => node.id === "n1" ? { ...node, type: "battle_normal" } : node);
  for (const turn of [4, 5]) assert.deepEqual(hunter.move(ctx(memory, { nodes: combatNodes, turn })), []);
  assert.equal(memory.fangArtifact.remainingUses, 1);
  assert.equal(hunter.move(ctx(memory, { turn: 6 }))[0]?.effect, "fang-steal-demand");
});

test("Fang uses the express on an incident first and falls back to a shop when none exist", () => {
  const hunter = createHunter("fang", "n0");
  const run = (nodes) => hunter.move(ctx({ fangArtifact: { id: "m16", remainingUses: 1 } }, { nodes }))
    .find((command) => command.type === "move");
  const shop = { id: "shop", type: "shop", row: 0, column: 1 };
  const incident = { id: "incident", type: "event", row: 0, column: 2 };
  assert.equal(run([nodes[0], shop, incident])?.convertTo, "shop");
  const fallback = run([nodes[0], shop]);
  assert.equal(fallback?.to, "shop");
  assert.equal(fallback?.convertTo, undefined);
});

test("Fang pauses movement and preserves the stolen part on a theft round", () => {
  const memory = { fangArtifact: { id: "m11", remainingUses: 2 } };
  const commands = createHunter("fang", "n0").move(ctx(memory, { turn: 6, path: ["n0", "n1", "n2"], edges: [["n0", "n1"], ["n1", "n2"]] }));
  assert.ok(commands.some((command) => command.effect === "fang-steal-demand"));
  assert.deepEqual(commands.filter((command) => command.type === "move"), []);
  assert.equal(memory.fangArtifact.remainingUses, 2);
});

test("Fang's stolen small compass still chooses randomly within the legal tier", () => {
  const memory = { fangArtifact: { id: "m07", remainingUses: 1 } };
  const commands = createHunter("fang", "n0").move(ctx(memory, { random: () => 0 }));
  assert.equal(commands.find((command) => command.type === "move").to, "n1");
  assert.equal(resolveMovementArtifact("试做外骨骼").id, "m06");
  assert.equal(resolveMovementArtifact("简易遥控器").id, "m12");
  assert.equal(resolveMovementArtifact("  m11 ").name, "结构性原理");
  assert.equal(resolveMovementArtifact("无效名称"), null);
});
