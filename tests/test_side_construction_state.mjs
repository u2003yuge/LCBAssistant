import assert from "node:assert/strict";
import test from "node:test";
import catalog from "../config/side-constructions.json" with { type: "json" };
import assets from "../config/assets.json" with { type: "json" };
import { confirmedSideConstructionId, emberVerticalOffset, normalizeSideCatalog, sideMapRecognitionRegion } from "../recognition/side-construction-state.mjs";

const confirmed = {
  floor: 4,
  constructionId: "S4.2",
  candidates: [{ id: "S4.2", score: .76, margin: .12, ambiguous: false }],
  confidence: { level: "confirmed", value: .76 },
};

test("measures the ember center above or below the main grid in row units", () => {
  const main = { floor: 4, rows: 5, columns: 8, score: .92, gridSeed: [125, 180, 82, 82] };
  const side = (y, x = 863, pitch = 82) => ({ floor: 4, observed: { origin: { x, y }, pitch } });
  assert.equal(emberVerticalOffset(main, side(344), 3), 1);
  assert.equal(emberVerticalOffset(main, side(348), 3), 1);
  assert.equal(emberVerticalOffset(main, side(180), 3), -1);
  assert.equal(emberVerticalOffset(main, side(266), 3), 0);
  assert.equal(emberVerticalOffset(main, side(303), 3), .5);
  assert.equal(emberVerticalOffset(main, side(344, 640), 3), null);
  assert.equal(emberVerticalOffset(main, side(344, 863, 150), 3), null);
  assert.equal(emberVerticalOffset({ ...main, ambiguous: true }, side(344), 3), null);
  assert.equal(emberVerticalOffset(null, side(344), 3), null);
});

test("accepts only a confirmed, non-ambiguous side topology on the selected floor", () => {
  assert.equal(confirmedSideConstructionId(confirmed, catalog, 4), "S4.2");
  assert.equal(confirmedSideConstructionId(confirmed, catalog, 5), null);
  assert.equal(confirmedSideConstructionId({ ...confirmed, constructionId: "S6.1" }, catalog, 4), null);
  assert.equal(confirmedSideConstructionId({ ...confirmed, candidates: [{ ...confirmed.candidates[0], ambiguous: true }] }, catalog, 4), null);
  assert.equal(confirmedSideConstructionId({ ...confirmed, confidence: { level: "candidate", value: .8 } }, catalog, 4), null);
  assert.equal(confirmedSideConstructionId({ ...confirmed, candidates: [{ id: "S4.2", score: .56, margin: .02 }] }, catalog, 4), null);
});

test("locates the side-map ROI only for a complete automatic frame", () => {
  assert.deepEqual(sideMapRecognitionRegion({ width: 1280, height: 720 }), {
    x: 781, y: 65, width: 480, height: 569,
  });
  assert.equal(sideMapRecognitionRegion({ width: 1280, height: 720, cropMode: "manual" }), null);
  assert.equal(sideMapRecognitionRegion({ width: 1280, height: 720, partialMap: true }), null);
});

test("normalizes side grids to matcher-compatible nodes and edges", () => {
  const normalized = normalizeSideCatalog(catalog);
  const item = normalized.constructions.find((entry) => entry.id === "S3.1");
  assert.equal(item.rows, 3);
  assert.equal(item.columns, 3);
  assert.equal(item.nodes.length, 7);
  assert.ok(item.nodes.some((node) => node.type === "final" && node.displayName.includes("命运所指") && node.assetKey === "story"));
  assert.equal(catalog.exitAssetKey, "story");
  assert.equal(assets.nodes[catalog.exitAssetKey].path, "nodes/node_color/icon_story.png");
  assert.ok(item.edges.every(([from, to]) => item.nodes.some((node) => node.id === from) && item.nodes.some((node) => node.id === to)));
});

test("side ROI follows the normalized content rectangle", () => {
  assert.deepEqual(sideMapRecognitionRegion({ width: 1280, height: 720, contentRoi: { x: 80, y: 0, width: 1120, height: 720 } }), {
    x: 763, y: 65, width: 420, height: 569,
  });
});

test("keeps side-map recognition enabled for a full frame with letterbox bars", () => {
  assert.deepEqual(sideMapRecognitionRegion({
    width: 1280,
    height: 720,
    partialMap: true,
    contentRoi: { x: 22, y: 0, width: 1236, height: 720 },
  }), { x: 776, y: 65, width: 463, height: 569 });
  assert.equal(sideMapRecognitionRegion({
    width: 1280,
    height: 720,
    partialMap: true,
    contentRoi: { x: 0, y: 0, width: 820, height: 720 },
  }), null);
  assert.ok(sideMapRecognitionRegion({
    width: 1280,
    height: 720,
    partialMap: true,
    contentRoi: { x: 64, y: 0, width: 1152, height: 720 },
  }));
  assert.equal(sideMapRecognitionRegion({
    width: 1280,
    height: 720,
    sourcePartialMap: true,
    contentRoi: { x: 0, y: 0, width: 1280, height: 720 },
  }), null);
});

test("normalization is idempotent for the complete side catalog", () => {
  const once = normalizeSideCatalog(catalog);
  const twice = normalizeSideCatalog(once);
  for (const item of once.constructions) {
    const repeated = twice.constructions.find((entry) => entry.id === item.id);
    assert.deepEqual(repeated.nodes, item.nodes, item.id);
    assert.deepEqual(repeated.edges, item.edges, item.id);
  }
});
