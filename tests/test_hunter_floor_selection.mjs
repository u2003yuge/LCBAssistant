import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { rollHunterForFloor, rollIntrusiveCall } from "../hunters/floor-selection.mjs";

const config = JSON.parse(readFileSync(new URL("../config/hunter-rates.json", import.meta.url), "utf8"));
const definitions = [
  { id: "proto", code: "C-0", pendingName: false },
  { id: "b1", code: "B-1", pendingName: false },
  { id: "a1", code: "A-1", pendingName: false },
  { id: "pending", code: "A-3", pendingName: true },
  { id: "s", code: "A-99", pendingName: false },
];

test("floor one always has no hunter and does not roll", () => {
  assert.equal(rollHunterForFloor(definitions, config, 1, () => { throw new Error("must not draw"); }), null);
});

test("floor rates select the configured rarity and then one available hunter", () => {
  const result = rollHunterForFloor(definitions, { ...config, disabledHunterIds: [], floorRates: { 4: { C: 0, B: 0, A: 1 } } }, 4, () => 0);
  assert.deepEqual(result, { definition: definitions[2], rarity: "A" });
});

test("pending and disabled hunters are never selected", () => {
  const result = rollHunterForFloor(definitions, { defaultRates: { A: 1 }, disabledHunterIds: ["a1", "s"] }, 3, () => 0);
  assert.equal(result.definition.id, "proto");
  assert.notEqual(result.definition.id, "pending");
  assert.notEqual(result.definition.id, "s");
});

test("Intrusive Call takes exactly the first 1% of rolls when in the pool", () => {
  const pool = [definitions[2], definitions[4]];
  const count = Array.from({ length: 10000 }, (_, i) => rollIntrusiveCall(pool, () => i / 10000)).filter(Boolean).length;
  assert.equal(count, 100);
  assert.equal(rollIntrusiveCall(pool, () => .009999)?.id, "s");
  assert.equal(rollIntrusiveCall(pool, () => .01), null);
  assert.equal(rollIntrusiveCall([definitions[2]], () => 0), null);
  assert.equal(rollIntrusiveCall([definitions[4]], () => 0), null);
});
