import test from "node:test";
import assert from "node:assert/strict";
import { ObservationStabilizer } from "../recognition/observation-stabilizer.mjs";

function frame(type) {
  return {
    player: { point: { x: 100, y: 100 } },
    actionPoints: { value: 5 },
    constructionCandidates: [{ id: "3j" }],
    nodes: [{ id: "f3-r1-c1", semanticType: type, row: 1, column: 1 }]
  };
}

test("stabilizer rejects same-count frames with changed node semantics", () => {
  const stabilizer = new ObservationStabilizer(2);
  assert.equal(stabilizer.push(frame("event")).stable, false);
  assert.equal(stabilizer.push(frame("shop")).stable, false);
  assert.equal(stabilizer.push(frame("shop")).stable, true);
});
