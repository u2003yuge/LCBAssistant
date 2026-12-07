import assert from "node:assert/strict";
import test from "node:test";
import catalog from "../config/map-constructions.json" with { type: "json" };
import { rankConstructions } from "../recognition/construction-matcher.mjs";

test("construction matcher returns ordered, bounded candidates", () => {
  const nodes = Array.from({ length: 18 }, (_item, index) => ({ x: 100 + (index % 5) * 70, y: 80 + Math.floor(index / 5) * 70 }));
  const candidates = rankConstructions(catalog, nodes, { x: 70, y: 70, width: 700, height: 420 });
  assert.ok(candidates.length > 0 && candidates.length <= 3);
  assert.ok(candidates.every((candidate) => candidate.score >= 0 && candidate.score <= 1));
  assert.ok(candidates.every((candidate, index) => index === 0 || candidates[index - 1].score >= candidate.score));
  assert.ok(candidates.every((candidate) => Object.values(candidate.subScores).every((score) => score >= 0 && score <= 1)));
  assert.ok(Number.isFinite(candidates[0].margin));
  assert.equal(typeof candidates[0].ambiguous, "boolean");
});

test("construction matcher does not invent a candidate without visual nodes", () => {
  assert.deepEqual(rankConstructions(catalog, [], { x: 0, y: 0, width: 10, height: 10 }), []);
});

test("construction matcher retains a geometric mapping for a fixed construction", () => {
  const construction = catalog.constructions.find((item) => item.id === "3a");
  const region = { x: 100, y: 80, width: 800, height: 500 };
  const nodes = construction.nodes.map((node) => ({
    x: region.x + (node.column - 1) * region.width / (construction.columns - 1),
    y: region.y + (node.row - 1) * region.height / (construction.rows - 1)
  }));
  const candidate = rankConstructions(catalog, nodes, region).find((item) => item.id === "3a");
  assert.ok(candidate);
  assert.ok(candidate.observed.coverage > .9);
  assert.equal(candidate.mapping.length, nodes.length);
});

test("construction matcher tolerates a translated and cropped map region", () => {
  const construction = catalog.constructions.find((item) => item.id === "3a");
  const region = { x: 240, y: 110, width: 620, height: 360 };
  const nodes = construction.nodes.map((node) => ({
    x: region.x + 70 + (node.column - 1) * 390 / (construction.columns - 1),
    y: region.y + 35 + (node.row - 1) * 260 / (construction.rows - 1)
  }));
  const candidate = rankConstructions(catalog, nodes, region).find((item) => item.id === "3a");
  assert.ok(candidate);
  assert.ok(candidate.observed.coverage > .8);
  assert.equal(new Set(candidate.mapping.map((item) => item.nodeId)).size, candidate.mapping.length);
});
