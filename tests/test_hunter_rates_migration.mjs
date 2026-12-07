import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { mergeHunterRatesConfig } = require("../desktop/hunter-rates-config.cjs");
const defaults = JSON.parse(readFileSync("config/hunter-rates.json", "utf8"));

test("desktop refreshes old floor pools while retaining user probabilities and disabled hunters", () => {
  const stored = {
    schemaVersion: 1,
    defaultRates: { C: 0.2, B: 0.3, A: 0.5 },
    floorRates: { "2": { C: 0.1, B: 0.2, A: 0.7 } },
    disabledHunterIds: ["s"],
    floorPools: { "2": ["c5", "a2"], "3": ["c5"] },
  };
  const result = mergeHunterRatesConfig(stored, defaults);
  assert.equal(result.migrated, true);
  assert.deepEqual(result.config.floorPools, defaults.floorPools);
  assert.deepEqual(result.config.defaultRates, stored.defaultRates);
  assert.deepEqual(result.config.floorRates, stored.floorRates);
  assert.deepEqual(result.config.disabledHunterIds, ["s"]);
  assert.equal(result.config.schemaVersion, defaults.schemaVersion);
});

test("desktop leaves current floor configuration untouched", () => {
  const stored = structuredClone(defaults);
  stored.floorRates["2"].C = 0.01;
  const result = mergeHunterRatesConfig(stored, defaults);
  assert.equal(result.migrated, false);
  assert.equal(result.config.floorRates["2"].C, 0.01);
});
