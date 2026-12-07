import assert from "node:assert/strict";
import test from "node:test";
import { movementHasDirectionComponent, directionStep, requiredThreadDirection, routeDirection } from "../hunters/thread-control.mjs";

const nodes = [
  { id: "start", row: 2, column: 2 }, { id: "nw", row: 0, column: 0 },
  { id: "ne", row: 0, column: 4 }, { id: "sw", row: 4, column: 0 },
  { id: "se", row: 4, column: 4 }, { id: "left", row: 2, column: 0 },
  { id: "right", row: 2, column: 10 },
];

test("diagonal motion satisfies both of its positive cardinal components", () => {
  for (const [target, accepted] of [["nw", ["up", "left"]], ["ne", ["up", "right"]], ["sw", ["down", "left"]], ["se", ["down", "right"]]]) {
    for (const direction of ["up", "down", "left", "right"]) {
      assert.equal(movementHasDirectionComponent(nodes, "start", target, direction), accepted.includes(direction), `${target}: ${direction}`);
    }
  }
});

test("the complete displacement is authoritative even when the first road goes another way", () => {
  assert.equal(routeDirection(nodes, ["start", "right", "ne"]), "right");
  assert.equal(movementHasDirectionComponent(nodes, "start", "ne", "up"), true);
  assert.equal(movementHasDirectionComponent(nodes, "start", "right", "right"), true);
  for (const [target, direction] of [["right", "up"], ["right", "left"], ["start", "up"], ["missing", "up"], ["ne", "invalid"]]) {
    assert.equal(movementHasDirectionComponent(nodes, "start", target, direction), false);
  }
});

test("Tongue direction steps can use a real road spanning more than one grid unit", () => {
  assert.equal(directionStep(nodes, [["start", "right"]], "start", "right")?.id, "right");
  assert.equal(directionStep(nodes, [], "start", "right"), null);
});

test("the player's displacement needs a component opposite the Tongue's next step", () => {
  const grid = [...nodes, { id: "up", row: 0, column: 2 }, { id: "down", row: 4, column: 2 }];
  for (const [move, required] of [["up", "down"], ["right", "left"], ["down", "up"], ["left", "right"]]) {
    assert.equal(requiredThreadDirection(grid, ["start", move]), required);
  }
  const required = requiredThreadDirection(grid, ["start", "up"]);
  assert.equal(movementHasDirectionComponent(nodes, "start", "se", required), true);
  assert.equal(movementHasDirectionComponent(nodes, "start", "ne", required), false);
  assert.equal(movementHasDirectionComponent(nodes, "start", "right", required), false);
  assert.equal(requiredThreadDirection(grid, ["start"]), null);
});
