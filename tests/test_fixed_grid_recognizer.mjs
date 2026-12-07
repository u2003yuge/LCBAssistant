import assert from "node:assert/strict";
import test from "node:test";
import catalog from "../config/map-constructions.json" with { type: "json" };
import { expandFixedGridObservation } from "../recognition/fixed-grid-recognizer.mjs";
import { applyNodeSemantics, fixedConstructionNodeObservation } from "../recognition/node-semantics.mjs";

test("native registered grid controls renderer points and rightmost ROI", () => {
  const construction = catalog.constructions.find((item) => item.id === "5c");
  const seed = [187, 144, 101, 101];
  const result = expandFixedGridObservation(construction, { mapping: [], gridSeed: seed }, [],
    { x: 79, y: 95, width: 1022, height: 504 });
  for (const node of result.nodes) {
    assert.deepEqual(node.point, { x: 187 + (node.column - 1) * 101, y: 144 + (node.row - 1) * 101 });
    assert.ok(Math.abs(node.roi.x + node.roi.width / 2 - node.point.x) <= .5);
    assert.equal(node.roi.source, "native-registered-grid");
  }
  assert.ok(result.nodes.some((node) => node.roi.x + node.roi.width > 1101));
});

test("fixed grid expands partial evidence to every construction node", () => {
  const construction = catalog.constructions.find((item) => item.id === "3c");
  const mapRegion = { x: 100, y: 80, width: 900, height: 500 };
  const first = construction.nodes[0];
  const candidate = { mapping: [{ nodeId: first.id, observed: { x: 100, y: 80 }, observedNode: { type: "empty", semanticType: "empty" } }] };
  const result = expandFixedGridObservation(construction, candidate, [], mapRegion);
  assert.equal(result.nodes.length, construction.nodes.length);
  assert.equal(result.nodes.find((node) => node.id === first.id).observed, true);
  assert.ok(result.nodes.every((node) => Number.isFinite(node.point.x) && Number.isFinite(node.point.y)));
  assert.ok(result.nodes.every((node) => node.roi && node.roi.width > 0 && node.roi.height > 0));
});

test("fixed grid keeps Chinese semantic labels and asset keys", () => {
  const construction = catalog.constructions.find((item) => item.id === "6a");
  const result = expandFixedGridObservation(construction, { mapping: [] }, [], { x: 0, y: 0, width: 1280, height: 720 });
  const battle = result.nodes.find((node) => node.type === "battle_boss");
  assert.equal(battle.displayName, "险路恶敌");
  assert.equal(battle.assetKey, "battleBossShchmr");
});

test("fixed grid preserves observed event and shop semantics", () => {
  const construction = catalog.constructions.find((item) => item.id === "3c");
  const eventNode = construction.nodes[0];
  const shopNode = construction.nodes[1];
  const result = expandFixedGridObservation(construction, {
    mapping: [
      { nodeId: eventNode.id, coordinateSpace: "normalized", observed: { x: 0, y: 0 }, observedNode: { type: "event", semanticType: "event", displayName: "不期而遇", assetKey: "incident" } },
      { nodeId: shopNode.id, coordinateSpace: "normalized", observed: { x: .2, y: 0 }, observedNode: { type: "shop", semanticType: "shop", displayName: "诡意行商", assetKey: "shop" } }
    ]
  }, [], { x: 100, y: 80, width: 900, height: 500 });
  assert.equal(result.nodes.find((node) => node.id === eventNode.id).displayName, "不期而遇");
  assert.equal(result.nodes.find((node) => node.id === eventNode.id).assetKey, "incident");
  assert.equal(result.nodes.find((node) => node.id === shopNode.id).displayName, "诡意行商");
  assert.equal(result.nodes.find((node) => node.id === shopNode.id).assetKey, "shop");
});

test("6b's fixed boss slot cannot be relabeled by a conflicting node read", () => {
  const construction = catalog.constructions.find((item) => item.id === "6b");
  const boss = construction.nodes.find((node) => node.id === "f6-r2-c3");
  const point = { x: 630, y: 290 };
  const light = { type: "light", displayName: "羽瞰点", assetKey: "light", point };
  const resolved = fixedConstructionNodeObservation(light, boss);
  const target = { ...boss, ...light };
  applyNodeSemantics(target, resolved);
  assert.equal(target.type, "battle_boss");
  assert.equal(target.displayName, "险路恶敌");
  assert.equal(target.assetKey, "battleBossShchmr");
  assert.equal(target.typeCode, 3);
  assert.deepEqual(resolved.point, point);
  const sameSlot6a = catalog.constructions.find((item) => item.id === "6a").nodes.find((node) => node.id === boss.id);
  assert.equal(fixedConstructionNodeObservation(light, sameSlot6a), light);
});

test("fixed grid preserves the painted colored-node ROI for CV verification", () => {
  const construction = catalog.constructions.find((item) => item.id === "3c");
  const node = construction.nodes[0];
  const roi = { x: 146, y: 92, width: 78, height: 78, source: "colored-node" };
  const result = expandFixedGridObservation(construction, {
    mapping: [{ nodeId: node.id, coordinateSpace: "normalized", observed: { x: 0, y: 0 }, observedNode: { type: "event", roi } }]
  }, [], { x: 100, y: 80, width: 900, height: 500 });
  assert.deepEqual(result.nodes.find((item) => item.id === node.id).roi, roi);
});
