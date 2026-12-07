import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MOVEMENT_ARTIFACTS, artifactMoveCandidates, artifactMoveTarget } from "../hunters/artifact-movement.mjs";
import { mimicArtifactMoveCommands, B7Hunter, A7Hunter } from "../hunters/AdvancedHunters.mjs";
import { JetHunter } from "../hunters/JetHunter.mjs";
import { createHunter } from "../hunters/index.mjs";
import { applyNodeSemantics } from "../recognition/node-semantics.mjs";
import { matchNodeName } from "../recognition/node-matcher.mjs";

const grid = Array.from({ length: 49 }, (_, index) => ({
  id: `r${Math.floor(index / 7)}c${index % 7}`,
  row: Math.floor(index / 7),
  column: index % 7,
  type: "empty",
}));
const center = "r3c3";
const withNodes = (items) => [...grid, ...items];

test("all 16 movement parts have named rules and local icon files", () => {
  assert.equal(MOVEMENT_ARTIFACTS.length, 16);
  assert.deepEqual(MOVEMENT_ARTIFACTS.map((item) => item.id), Array.from({ length: 16 }, (_, index) => `m${String(index + 1).padStart(2, "0")}`));
  const manifest = JSON.parse(readFileSync(resolve("config/artifact-recognition.json"), "utf8"));
  assert.equal(manifest.templates.length, 16);
  for (const item of manifest.templates) assert.ok(existsSync(resolve("assets", item.path)), item.path);
});

test("self-powered hunter movement profiles use the specified item, range and cadence", () => {
  const source = readFileSync(resolve("config/hunter.json"), "utf8");
  for (const [id, itemId] of [["jet", "m08"], ["c7", "m01"], ["b7", "m05"], ["a7", "m06"]]) {
    const start = source.indexOf(`"${id}"`);
    assert.notEqual(start, -1, `${id} config present`);
    assert.ok(["hunters/JetHunter.mjs", "hunters/AdvancedHunters.mjs"].some((path) => {
      const hunterSource = readFileSync(resolve(path), "utf8");
      return hunterSource.includes(`itemId: "${itemId}"`);
    }), `${id} invokes ${itemId}`);
  }
  const a8 = readFileSync(resolve("hunters/AdvancedHunters.mjs"), "utf8");
  assert.match(a8, /context\.mimicArtifact \|\| context\.playerItemUse/);
  const roster = readFileSync(resolve("hunters/RosterHunter.mjs"), "utf8");
  assert.match(roster, /rollBeastArtifact\(randomOf\(context\), context\.artifactWeights\)/);
  assert.match(roster, /if \(profile\.randomArtifact\)/);
  const app = readFileSync(resolve("app.js"), "utf8");
  assert.match(app, /const movement = playerKingdomMovement\(\)/);
  assert.match(app, /movement\.artifactsBlocked/);
  assert.match(app, /function playerArtifactTargetIds\(/);
  assert.match(app, /playerArtifactCandidates\(artifactMap, playerOrigin, artifactMoveId\)/);
  assert.match(app, /if \(artifact\.id === "m16"\) \{\s*const shopNodes/);
  assert.match(app, /player-artifact-reachable/);
});

test("range rules distinguish lines, eight-neighbor, twelve-neighbor and unrestricted destinations", () => {
  const candidates = (artifact) => artifactMoveCandidates({ nodes: grid, position: center, artifact });
  assert.deepEqual(candidates("m01").map((node) => node.id).sort(), ["r1c3", "r2c3", "r3c1", "r3c2", "r3c4", "r3c5", "r4c3", "r5c3"].sort());
  assert.equal(candidates("m02").length, 8);
  assert.equal(candidates("m03").length, 8);
  assert.equal(candidates("m04").length, 12);
  assert.equal(candidates("m05").length, 12);
  assert.equal(candidates("m06").length, 12);
  assert.equal(candidates("m08").length, 48);
  assert.equal(candidates("m11").length, 48);
  assert.equal(candidates("m12").length, 8);
  assert.equal(candidates("m14").length, 12);
});

test("small compass picks a random destination from the first available priority tier", () => {
  const locations = [
    { id: "battle", row: 3, column: 4, type: "battle_normal", typeCode: 2 },
    { id: "elite", type: "battle_elite" },
    { id: "boss", type: "battle_boss" },
    { id: "fierce", type: "unknown_fierce" },
    { id: "camp", type: "resident" },
    { id: "occupied-event", type: "event", nodeMarker: { markerId: "rogue_6_bubble_01" } },
    { id: "occupied-occult", type: "unknown_occult", markerId: "rogue_6_bubble_01" },
    { id: "occupied-clearing", type: "empty", markerId: "rogue_6_bubble_01" },
    { id: "unidentified", type: "unknown" },
    { id: "disabled-occult", type: "unknown_occult", disabled: true },
    { id: "event-one", row: 3, column: 5, type: "event" },
    { id: "event-two", row: 4, column: 4, type: "event" },
    { id: "occult-one", semanticType: "unknown_occult" },
    { id: "occult-two", type: "unknown", assetKey: "hideInvisible" },
  ];
  const nodes = [{ id: center, type: "empty" }, { id: "clearing", type: "empty" }, ...locations];
  const candidates = (excludedNodeIds = []) => artifactMoveCandidates({ nodes, position: center, artifact: "m07", excludedNodeIds });
  assert.deepEqual(candidates().map(node => node.id), ["occult-one", "occult-two"]);
  assert.equal(artifactMoveTarget({ nodes, random: () => 0 }, center, "m07", candidates(), "geometry").id, "occult-one");
  assert.equal(artifactMoveTarget({ nodes, random: () => .9999 }, center, "m07", candidates()).id, "occult-two");
  const occultIds = ["occult-one", "occult-two"];
  assert.deepEqual(candidates(occultIds).map(node => node.id), ["event-one", "event-two"]);
  const nonCombatIds = [...occultIds, "event-one", "event-two"];
  assert.deepEqual(candidates(nonCombatIds).map(node => node.id), ["clearing"]);
  assert.deepEqual(candidates([...nonCombatIds, "clearing"]), []);
});

test("combat, non-combat, observed, terminal, merchant and incident filters follow the item catalog", () => {
  const nodes = withNodes([
    { id: "combat", row: 3, column: 4, type: "battle_normal", typeCode: 2 },
    { id: "boss", row: 3, column: 5, type: "battle_boss", typeCode: 3, displayName: "险路恶敌" },
    { id: "hidden-boss", row: 3, column: 6, type: "battle_boss", typeCode: 3, visible: false },
    { id: "shop", row: 4, column: 4, type: "shop", displayName: "诡意行商" },
    { id: "secret-shop", row: 4, column: 5, type: "secret_shop", displayName: "秘境行商" },
    { id: "aid", row: 4, column: 6, type: "emergency_aid", displayName: "应急助力" },
    { id: "event", row: 2, column: 2, type: "event", displayName: "不期而遇" },
    { id: "terminal", row: 1, column: 3, type: "final", displayName: "险路尽头" },
    { id: "path", row: 5, column: 3, type: "exit_path", displayName: "险路小径" },
  ]);
  const candidates = (artifact, memory = {}) => artifactMoveCandidates({ nodes, position: center, artifact, memory });
  assert.ok(!candidates("m07").some((node) => ["combat", "boss"].includes(node.id)));
  assert.ok(!candidates("m09").some((node) => ["combat", "boss"].includes(node.id)));
  assert.ok(candidates("m09").some((node) => node.id === "terminal"));
  assert.deepEqual(candidates("m10").map((node) => node.id).sort(), ["secret-shop", "shop"].sort());
  assert.deepEqual(candidates("m13").map((node) => node.id).sort(), ["boss", "path", "terminal"].sort());
  assert.deepEqual(candidates("m15").map((node) => node.id).sort(), ["boss", "combat"].sort());
  assert.deepEqual(candidates("m16").map((node) => node.id), ["event"]);
  assert.deepEqual(candidates("m10", { artifactShopNodeIds: ["event"] }).map((node) => node.id).sort(), ["event", "shop", "secret-shop"].sort());
  assert.deepEqual(candidates("m16", { artifactShopNodeIds: ["event"] }), []);
});

test("combat and noncombat items agree on recognized nodes and roaming residents", () => {
  const recognized = (id, label, row, column) => {
    const node = { id, row, column };
    applyNodeSemantics(node, matchNodeName(label));
    return node;
  };
  const nodes = [
    { id: center, row: 3, column: 3, type: "empty" },
    recognized("normal", "作战", 3, 4),
    recognized("elite", "紧急作战", 2, 3),
    recognized("fierce", "未知的凶戾", 2, 4),
    recognized("resident", "“居民”据点", 3, 2),
    recognized("occult", "未知的诡秘", 4, 3),
    recognized("clearing", "林间空地", 4, 4),
    { id: "occupied", row: 4, column: 2, type: "empty", nodeMarker: { markerId: "rogue_6_bubble_01" } },
    { id: "far-battle", row: 3, column: 6, type: "battle_normal" },
    { id: "legacy-boss", row: 1, column: 3, type: "battle", typeCode: 3 },
    { id: "icon-boss", row: 3, column: 5, type: "unknown", assetKey: "battleBossShchmr" },
    { id: "legacy-end", row: 3, column: 1, typeCode: 2 },
    { id: "unrecognized", row: 2, column: 2, type: "unknown" },
  ];
  const targets = (artifact) => artifactMoveCandidates({ nodes, position: center, artifact }).map(({ id }) => id);
  assert.deepEqual(targets("m09"), ["occult", "clearing", "legacy-end"]);
  assert.deepEqual(targets("m15"), ["normal", "elite", "fierce", "resident", "occupied", "legacy-boss", "icon-boss"]);
  assert.deepEqual(targets("m13"), ["legacy-boss", "icon-boss", "legacy-end"]);
  const context = { nodes, hunter: center, player: "occupied", lineDistances: { occupied: 0, clearing: 1 } };
  const [use, move] = mimicArtifactMoveCommands(context, center, "m09");
  assert.equal(use.bonus.hope, 2);
  assert.equal(move.to, "clearing");
  assert.equal(mimicArtifactMoveCommands(context, center, "m15").at(-1).to, "occupied");
});

test("artifact use emits icon-ready ids, bonuses and node conversion metadata", () => {
  const eligibleNodes = withNodes([
    { id: "incident", row: 2, column: 3, type: "event" },
    { id: "shop", row: 3, column: 5, type: "shop" },
    { id: "battle", row: 3, column: 4, type: "battle_normal", typeCode: 2 },
    { id: "terminal", row: 3, column: 6, type: "final" },
    { id: "path", row: 3, column: 1, type: "exit_path" },
  ]);
  for (const artifact of MOVEMENT_ARTIFACTS) {
    const commands = mimicArtifactMoveCommands({ nodes: eligibleNodes, hunter: center, player: "r6c6", lineDistances: {}, memory: {}, random: () => .5 }, center, artifact.id);
    assert.ok(commands.some((command) => command.type === "move"), `${artifact.id} should find an eligible grid node`);
    assert.ok(commands.some((command) => command.type === "use-item" && command.itemId === artifact.id), `${artifact.id} icon signal`);
    assert.ok(commands.find((command) => command.type === "move").artifactId === artifact.id);
  }
  assert.deepEqual(mimicArtifactMoveCommands({ nodes: withNodes([{ id: "event", row: 2, column: 2, type: "event" }]), hunter: center, player: "event", memory: {} }, center, "m16").find((command) => command.type === "move").convertTo, "shop");
  const melt = mimicArtifactMoveCommands({ nodes: grid, hunter: center, player: "r6c6", lineDistances: {}, memory: {} }, center, "m09")[0];
  assert.deepEqual(melt.bonus, { hope: 2 });
  const tendrils = mimicArtifactMoveCommands({ nodes: withNodes([{ id: "shop", row: 3, column: 4, type: "shop" }]), hunter: center, player: "shop", memory: {} }, center, "m10")[0];
  assert.deepEqual(tendrils.bonus, { ingots: 4 });
  const controller = mimicArtifactMoveCommands({ nodes: grid, hunter: center, player: "r6c6", lineDistances: {}, memory: {} }, center, "m12")[0];
  assert.deepEqual(controller.bonus, { actionPoints: 3 });
  assert.equal(mimicArtifactMoveCommands({ nodes: grid, hunter: center, player: "r6c6", lineDistances: {}, memory: {} }, center, "m03").filter((command) => command.type === "move").length, 1);
  assert.equal(mimicArtifactMoveCommands({ nodes: grid, hunter: center, player: "r6c6", lineDistances: {}, memory: {} }, center, "m05").filter((command) => command.type === "move").length, 1);
});

test("self-powered hunters use artifact moves without appearing to equip a selected item", () => {
  const jet = new JetHunter(center).move({ nodes: grid, turn: 3, random: () => .5 });
  assert.equal(jet[0].type, "use-item");
  assert.equal(jet[0].itemId, "m08");
  assert.equal(jet[1].artifactId, "m08");
  const a7 = new A7Hunter(center).move({ nodes: grid, hunter: center, player: "r6c6", lineDistances: {}, memory: {} });
  assert.equal(a7.find((command) => command.type === "move").artifactId, "m06");
  const b7 = new B7Hunter(center).move({ nodes: grid, hunter: center, player: "r6c6", lineDistances: {}, memory: {} });
  assert.equal(b7.find((command) => command.type === "move").artifactId, "m05");
  const beastNodes = [...grid,
    { id: "incident", row: 2, column: 3, type: "event" },
    { id: "shop", row: 3, column: 5, type: "shop" },
    { id: "battle", row: 3, column: 4, type: "battle_normal", typeCode: 2 },
    { id: "terminal", row: 3, column: 6, type: "final" },
    { id: "path", row: 3, column: 1, type: "exit_path" },
  ];
  const beast = createHunter("beast", center).move({ nodes: beastNodes, hunter: center, player: "r6c6", lineDistances: {}, memory: {}, random: () => .99 });
  assert.ok(beast.some((command) => command.type === "use-item" && command.itemId === "m15"));
  const source = readFileSync(resolve("app.js"), "utf8");
  assert.match(source, /function showHunterArtifactIcon\(/);
  assert.match(source, /showHunterArtifactIcon\(unitId, command\.itemId\)/);
});
