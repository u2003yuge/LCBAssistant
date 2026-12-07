import assert from "node:assert/strict";
import test from "node:test";
import { normalizeFrame, selectGameCrop } from "../recognition/frame-normalizer.mjs";
import { ObservationStabilizer } from "../recognition/observation-stabilizer.mjs";
import { mergeNativeNodeAttributes } from "../recognition/node-attribute-adapter.mjs";

test("native boss identity updates the displayed and synchronized grid, preserving unknown evidence", () => {
  const nodes = [{ id: "f3-r4-c5", assetKey: "battleBossCadejo" }];
  const observation = { nodes, map: {}, diagnostics: {}, constructionCandidates: [{ grid: nodes }] };
  mergeNativeNodeAttributes(observation, { bosses: [{ nodeId: "node:r4c5", bossId: "shdbjg", status: "confirmed" }] });
  assert.equal(observation.nodes[0].assetKey, "battleMidBossShdbjg");
  assert.equal(observation.constructionCandidates[0].grid[0].bossId, "shdbjg");
  mergeNativeNodeAttributes(observation, { bosses: [{ nodeId: "node:r4c5", bossId: "unknown", status: "ambiguous" }] });
  assert.equal(observation.nodes[0].assetKey, "battleMidBossShdbjg");
});

test("native fixed-grid OCR semantics map node:rNcN results onto formal construction node ids", () => {
  const nodes = [
    { id: "f3-r2-c4", row: 2, column: 4, type: "empty", semanticType: "empty", displayName: "林间空地" },
    { id: "f3-r2-c5", row: 2, column: 5, type: "empty", semanticType: "empty", displayName: "林间空地" }
  ];
  const observation = { nodes, map: {}, diagnostics: {}, constructionCandidates: [{ grid: nodes.map(node => ({ ...node })) }] };
  mergeNativeNodeAttributes(observation, { results: [
    { id: "node:r2c4", text: "不期而遇", confidence: .96, method: "paddle-ctc-node-cascade", decision: "primary", semantic: { accepted: true, confidence: .96, margin: .33 } },
    { id: "node:r2c5", text: "未知节点", confidence: .42, method: "paddle-ctc-node-cascade", decision: "conflicting-ambiguous", semantic: { accepted: false, confidence: .42, margin: .01 } }
  ] });
  assert.equal(observation.nodes[0].semanticType, "event");
  assert.equal(observation.nodes[0].displayName, "不期而遇");
  assert.equal(observation.nodes[0].assetKeySource, "native-node-ocr");
  // A rejected OCR read is negative evidence. The fixed-grid prior remains
  // the highest-confidence result instead of becoming a review placeholder.
  assert.equal(observation.nodes[1].semanticType, "empty");
  assert.equal(observation.nodes[1].displayName, "林间空地");
  assert.equal(observation.nodes[1].semanticRejected, undefined);
  assert.equal(observation.constructionCandidates[0].grid[0].semanticType, "event");
});

test("byte-identical 02/03 marker remains visible as a canonical equivalent", () => {
  const node = { id: "f3-r2-c2", row: 2, column: 2, semanticType: "unknown", type: "unknown" };
  const observation = { nodes: [node], map: {}, diagnostics: {}, constructionCandidates: [{ grid: [node] }] };
  mergeNativeNodeAttributes(observation, { nodeMarkers: { markers: [{
    nodeId: "node:r2c2", status: "ambiguous", markerId: null,
    candidates: ["rogue_6_bubble_02", "rogue_6_bubble_03"], presenceScore: 1.2
  }] } });
  assert.equal(observation.nodes[0].markerId, "rogue_6_bubble_02");
  assert.deepEqual(observation.nodes[0].markerCandidates, ["rogue_6_bubble_02", "rogue_6_bubble_03"]);
});

test("normalizer removes a title-bar-sized strip from a 1280x750 capture", () => {
  const crop = selectGameCrop({ width: 1280, height: 750 });
  assert.equal(crop.width / crop.height, 1280 / 720);
  assert.ok(crop.y > 0);
});

test("normalizer removes a detected title bar before cropping a wide window capture", () => {
  const crop = selectGameCrop({ width: 2052, height: 1127 }, { titleBarHeight: 47 });
  assert.deepEqual(crop, { x: 66, y: 47, width: 1920, height: 1080, mode: "auto", sourceWidth: 2052, sourceHeight: 1127 });
});

test("normalizer respects a manual relative crop", () => {
  const crop = selectGameCrop({ width: 2000, height: 1000 }, { mode: "manual", crop: { x: .1, y: .2, width: .8, height: .6 } });
  assert.deepEqual(crop, { x: 200, y: 200, width: 1600, height: 600, mode: "manual", sourceWidth: 2000, sourceHeight: 1000 });
});

test("browser normalization retains the source pixel budget through scaling and manual padding removal", (t) => {
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: () => ({ getContext: () => ({ fillRect() {}, drawImage() {} }) }) };
  t.after(() => { globalThis.document = originalDocument; });
  const lowres = normalizeFrame({ width: 640, height: 360 }, { mode: "original" });
  const padded = normalizeFrame({ width: 960, height: 540 }, {
    mode: "manual", crop: { x: 1 / 6, y: 1 / 6, width: 2 / 3, height: 2 / 3 }
  });
  for (const normalized of [lowres, padded]) {
    assert.equal(normalized.crop.width / normalized.contentRoi.width, .5);
    assert.equal(normalized.crop.height / normalized.contentRoi.height, .5);
  }
});

test("stabilizer freezes changing observations until three compatible frames", () => {
  const gate = new ObservationStabilizer(3);
  const same = () => ({ player: { point: { x: 200, y: 300 } }, actionPoints: { value: 5 }, constructionCandidates: [{ id: "3a" }], nodes: Array(12) });
  assert.equal(gate.push(same()).stable, false);
  assert.equal(gate.push(same()).stable, false);
  assert.equal(gate.push(same()).stable, true);
  assert.equal(gate.push({ ...same(), player: { point: { x: 600, y: 300 } } }).received, 1);
});
