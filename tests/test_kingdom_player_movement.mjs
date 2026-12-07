import assert from "node:assert/strict";
import test from "node:test";
import { kingdomPlayerMovement } from "../hunters/kingdom-movement.mjs";

const nodes = [
  { id: "start", row: 0, column: 0 }, { id: "neighbor", row: 0, column: 1 },
  { id: "two-steps", row: 0, column: 2 }, { id: "diagonal", row: 1, column: 1 },
  { id: "long-edge", row: 0, column: 5 }, { id: "blocked", blocked: true }, { id: "disabled", disabled: true },
];
const base = { hunterId: "b1", player: "start", kingdomNodes: ["start"], nodes,
  edges: [["start", "neighbor"], ["neighbor", "two-steps"], ["long-edge", "start"], ["start", "blocked"], ["start", "disabled"], ["start", "missing"]] };

test("inside B-1 aura road actions cannot cross an intermediate special node", () => {
  const movement = kingdomPlayerMovement(base);
  assert.equal(movement.artifactsBlocked, true);
  assert.equal(movement.footOnly, true);
  assert.deepEqual(movement.allowedNodeIds.sort(), ["long-edge", "neighbor"]);
  assert.ok(!movement.allowedNodeIds.includes("diagonal"), "nearby geometry is not a road");
  assert.ok(!movement.allowedNodeIds.includes("two-steps"));
});

test("B-1 foot movement crosses consecutive empty cells up to the first exit from the aura", () => {
  const movement = kingdomPlayerMovement({
    ...base,
    kingdomNodes: ["start"],
    nodes: [...nodes.map((node) => ({ ...node, type: "empty" })), { id: "past-exit", type: "empty" }],
    edges: [...base.edges, ["two-steps", "past-exit"]],
  });
  assert.deepEqual(movement.routes.get("two-steps"), ["start", "neighbor", "two-steps"]);
  assert.ok(movement.allowedNodeIds.includes("past-exit"));
});

test("the destination may leave the kingdom; the restriction depends on the starting node", () => {
  const first = kingdomPlayerMovement(base);
  assert.ok(first.allowedNodeIds.includes("neighbor"));
  const afterLeaving = kingdomPlayerMovement({ ...base, player: "neighbor" });
  assert.equal(afterLeaving.footOnly, false);
  assert.equal(afterLeaving.artifactsBlocked, false);
});

test("main-map kingdom cannot affect a side map, treehole, preparation or another hunter", () => {
  for (const overrides of [{ activeLayer: "ember" }, { activeLayer: "treehole" }, { started: false }, { hunterId: "proto" }]) {
    assert.deepEqual(kingdomPlayerMovement({ ...base, ...overrides }), { artifactsBlocked: false, footOnly: false, allowedNodeIds: [] });
  }
});

test("B-3 restricts artifacts and allows normal foot movement", () => {
  assert.deepEqual(kingdomPlayerMovement({ ...base, hunterId: "b3" }), { artifactsBlocked: true, footOnly: false, allowedNodeIds: [] });
});
