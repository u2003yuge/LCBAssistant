import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { buildHunterCatalog, cleanHunterDisplayName, createHunter, HUNTER_DEFINITIONS } from "../hunters/index.mjs";
import { hunterAllowedForFloor, rollHunterForFloor } from "../hunters/floor-selection.mjs";

const config = JSON.parse(readFileSync("config/hunter.json", "utf8"));
const ratesForTests = JSON.parse(readFileSync("config/hunter-rates.json", "utf8"));
const require = createRequire(import.meta.url);
const { readHunterConfig } = require("../desktop/hunter-config.cjs");

test("editable grades sort every hunter and number each grade in file order", () => {
  const catalog = buildHunterCatalog(config);
  const expected = Object.entries(config.hunters).sort((a, b) =>
    ["S", "A", "B", "C"].indexOf(a[1].grade) - ["S", "A", "B", "C"].indexOf(b[1].grade))
    .filter(([id]) => !config.excludedHunterIds.includes(id));
  assert.deepEqual(catalog.map((item) => item.id), expected.map(([id]) => id));
  const counts = {};
  for (const item of catalog) assert.equal(item.code, `${item.grade}-${counts[item.grade] = (counts[item.grade] || 0) + 1}`);
  assert.equal(catalog.length, HUNTER_DEFINITIONS.length - config.excludedHunterIds.length);
});

test("moving a hunter to another grade renumbers both grades and keeps its behavior and identity", () => {
  const modified = structuredClone(config);
  modified.hunters.a1.grade = " c ";
  modified.hunters.a1.displayName = "自定义猎手";
  const catalog = buildHunterCatalog(modified);
  const a1 = catalog.find((item) => item.id === "a1");
  assert.equal(a1.code, "C-1");
  assert.equal(a1.displayName, "自定义猎手");
  assert.equal(catalog.find((item) => item.id === "a2").code, "A-2");
  assert.equal(createHunter(a1.id).id, "a1");
  const result = rollHunterForFloor(catalog.filter((item) => item.id === "a1"), { defaultRates: { C: 1 } }, 2, () => 0);
  assert.equal(result.definition.id, "a1");
  assert.equal(result.rarity, "C");
});

test("same grade follows config order; missing and invalid entries fall back safely", () => {
  const catalog = buildHunterCatalog({ hunters: {
    b4: { grade: "A" }, a1: { grade: "A" }, a2: { grade: "invalid" },
    notARealHunter: { grade: "S" }
  } });
  assert.deepEqual(catalog.filter((item) => item.grade === "A").slice(0, 3).map((item) => item.id), ["b4", "a1", "a2"]);
  assert.equal(catalog.find((item) => item.id === "a2").grade, "A");
  assert.equal(catalog.length, HUNTER_DEFINITIONS.length);
  assert.equal(buildHunterCatalog(null).length, HUNTER_DEFINITIONS.length);
  assert.equal(buildHunterCatalog({ hunters: [] }).length, HUNTER_DEFINITIONS.length);
});

test("desktop migrates old names, preserves the new editable file, and backs up invalid JSON", () => {
  const directory = mkdtempSync(join(tmpdir(), "lcb-hunter-config-"));
  try {
    const defaultsPath = join(directory, "defaults.json");
    writeFileSync(defaultsPath, JSON.stringify(config));
    writeFileSync(join(directory, "hunter-copy.json"), JSON.stringify({ hunters: { a1: { displayName: "旧名称" } } }));
    const migrated = readHunterConfig({ defaultsPath, configDirectory: directory });
    assert.equal(migrated.config.hunters.a1.displayName, "旧名称");
    assert.equal(migrated.config.hunters.a1.grade, "A");
    assert.equal(existsSync(join(directory, "hunter-copy.json")), true);
    migrated.config.hunters.a1.grade = "B";
    writeFileSync(migrated.path, JSON.stringify(migrated.config));
    assert.equal(readHunterConfig({ defaultsPath, configDirectory: directory }).config.hunters.a1.grade, "B");
    writeFileSync(migrated.path, "invalid JSON");
    const restored = readHunterConfig({ defaultsPath, configDirectory: directory });
    assert.ok(restored.warning.includes(".invalid-"));
    assert.deepEqual(restored.config, config);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("desktop upgrades old catalogs to current descriptions while preserving user grades and names", () => {
  const directory = mkdtempSync(join(tmpdir(), "lcb-hunter-season-migration-"));
  try {
    const defaultsPath = join(directory, "defaults.json");
    writeFileSync(defaultsPath, JSON.stringify(config));
    const old = structuredClone(config);
    old.schemaVersion = 2;
    old.hunters.c5 = { ...old.hunters.c5, displayName: "A-1 · 杰斯顿·威廉姆斯", grade: "A", description: "用户自定义" };
    old.hunters.a10 = undefined;
    writeFileSync(join(directory, "hunter.json"), JSON.stringify(old));
    const migrated = readHunterConfig({ defaultsPath, configDirectory: directory });
    assert.equal(migrated.config.schemaVersion, config.schemaVersion);
    assert.equal(migrated.config.hunters.c5.grade, "A");
    assert.equal(migrated.config.hunters.c5.description, config.hunters.c5.description);
    assert.equal(migrated.config.hunters.c5.displayName, "杰斯顿·威廉姆斯");
    assert.equal(migrated.config.hunters.a10.displayName, config.hunters.a10.displayName);
    assert.deepEqual(migrated.config.excludedHunterIds, config.excludedHunterIds);
    assert.match(migrated.warning, /当前赛季/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("draw lighting always matches the chosen grade even when a configured group is empty", () => {
  const pool = [{ id: "b", grade: "B", code: "B-1" }];
  const result = rollHunterForFloor(pool, { defaultRates: { A: 1 } }, 2, () => 0);
  assert.equal(result.rarity, "B");
  assert.equal(rollHunterForFloor([{ id: "s", grade: "S", code: "S-1" }], { defaultRates: { S: 1 } }, 2, () => 0).rarity, "S");
});

test("visible hunter labels remove legacy rank prefixes", () => {
  for (const value of ["A-2 · 杰斯顿·威廉姆斯", "S-1: 三侠客", "B-3 皇帝的利刃"]) {
    assert.doesNotMatch(cleanHunterDisplayName(value), /^[SABC](?:-\d+)?/i);
  }
  assert.equal(cleanHunterDisplayName("杰斯顿·威廉姆斯"), "杰斯顿·威廉姆斯");
});

test("old floor snapshots are valid only for the matching numbered source pool", () => {
  assert.equal(hunterAllowedForFloor("c5", ratesForTests, 2), true);
  assert.equal(hunterAllowedForFloor("c5", ratesForTests, 3), false);
  assert.equal(hunterAllowedForFloor("c5", ratesForTests, 4), false);
  assert.equal(hunterAllowedForFloor("c5", ratesForTests, 5), false);
  assert.equal(hunterAllowedForFloor("proto", ratesForTests, 1), false);
  assert.equal(hunterAllowedForFloor("proto", ratesForTests, 6), true);
});
