import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DEMO_HUNTER_IDS } from "../hunters/demo-roster.mjs";
import { configureHunterCatalog } from "../hunters/index.mjs";

const hunterConfig = JSON.parse(readFileSync(new URL("../config/hunter.json", import.meta.url), "utf8"));

test("demo edition exposes exactly the requested sixteen hunter identities", () => {
  assert.deepEqual(DEMO_HUNTER_IDS, [
    "jet", "b5", "b1", "b10", "c6", "proto", "charger", "knight",
    "dice", "beast", "c7", "a1", "b3", "a7", "a6", "a5",
  ]);
  assert.equal(new Set(DEMO_HUNTER_IDS).size, 16);
  try {
    const demo = configureHunterCatalog(hunterConfig, { allowedIds: DEMO_HUNTER_IDS });
    assert.deepEqual(new Set(demo.map(({ id }) => id)), new Set(DEMO_HUNTER_IDS));
  } finally {
    configureHunterCatalog(hunterConfig);
  }
});
