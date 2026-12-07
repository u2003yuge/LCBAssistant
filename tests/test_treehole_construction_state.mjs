import assert from "node:assert/strict";
import test from "node:test";
import config from "../config/treehole-constructions.json" with { type: "json" };
import { applyTreeholeNodeObservations, confirmedTreeholeConstructionId, nearestTreeholeNode, normalizeTreeholeCatalog, recognizeTreeholeConstruction, treeholeConstructionsForFloor, treeholeObservationNodes } from "../recognition/treehole-construction-state.mjs";

const catalog = normalizeTreeholeCatalog(config);

test("expands the nine authoritative templates to all 17 floor-specific variants", () => {
  assert.equal(catalog.constructions.length, 17);
  assert.deepEqual([3, 4, 5].map((floor) => treeholeConstructionsForFloor(catalog, floor).length), [5, 6, 6]);
  assert.deepEqual(treeholeConstructionsForFloor(catalog, 1), []);
});

test("converts source [x,y] slots to one-based row/column and preserves starts", () => {
  const p22 = catalog.constructions.find((item) => item.id === "P2.2");
  assert.equal(p22.nodes.find((node) => node.isStart).id, "P2.2-r4-c4");
  assert.equal(p22.start, "P2.2-r4-c4");
  assert.equal(p22.nodes.find((node) => node.isStart).row, 4);
  assert.equal(p22.nodes.find((node) => node.isStart).column, 4);
  assert.equal(p22.nodes.find((node) => node.isStart).displayName, "树洞节点");
  assert.equal(catalog.constructions.find((item) => item.id === "P4.1").nodes.length, 9);
});

test("keeps the fixed settlement and both source-specific road exclusions", () => {
  const p63 = catalog.constructions.find((item) => item.id === "P6.3");
  const settlement = p63.nodes.find((node) => node.type === "settlement");
  assert.equal(settlement.id, "P6.3-r3-c3");
  assert.ok(p63.edges.some(([a, b]) => [a, b].includes(settlement.id)));

  const p72 = catalog.constructions.find((item) => item.id === "P7.2");
  assert.equal(p72.edges.some(([a, b]) => new Set([a, b]).size === 2 && [a, b].includes("P7.2-r2-c3") && [a, b].includes("P7.2-r2-c4")), false);
  const p9 = catalog.constructions.find((item) => item.id === "P9");
  assert.equal(p9.edges.some(([a, b]) => [a, b].includes("P9-r2-c2") && [a, b].includes("P9-r1-c2")), false);
  assert.equal(p9.edges.some(([a, b]) => [a, b].includes("P9-r2-c2") && [a, b].includes("P9-r3-c2")), false);
});

test("accepts only a confident, unambiguous match on the matching treehole floor", () => {
  const result = {
    floor: 5,
    constructionId: "P2.2",
    candidates: [{ id: "P2.2", score: .78, margin: .09, ambiguous: false }],
    confidence: { level: "confirmed", value: .78 },
  };
  assert.equal(confirmedTreeholeConstructionId(result, catalog, 5), "P2.2");
  assert.equal(confirmedTreeholeConstructionId(result, catalog, 4), null);
  assert.equal(confirmedTreeholeConstructionId({ ...result, candidates: [{ ...result.candidates[0], margin: .02 }] }, catalog, 5), null);
  assert.equal(confirmedTreeholeConstructionId({ ...result, active: false }, catalog, 5), null);
});

test("maps a recognized player point to the nearest fitted treehole slot", () => {
  const map = catalog.constructions.find((item) => item.id === "P2.2");
  const region = { x: 100, y: 80, width: 600, height: 400 };
  const candidate = {
    mapping: map.nodes.map((node) => ({
      nodeId: node.id,
      observed: {
        x: region.x + (0.15 + (node.column - 1) * 0.2) * region.width,
        y: region.y + (0.1 + (node.row - 1) * 0.22) * region.height,
      },
    })),
  };
  const target = map.nodes.find((node) => node.row === 4 && node.column === 4);
  const result = nearestTreeholeNode(map, candidate, region, {
    x: region.x + (0.15 + (target.column - 1) * 0.2) * region.width + 8,
    y: region.y + (0.1 + (target.row - 1) * 0.22) * region.height - 10,
  });
  assert.equal(result.nodeId, target.id);
  assert.equal(nearestTreeholeNode(map, candidate, region, { x: 5, y: 5 }), null);
});

test("selects the floor-specific treehole grid and projects every slot onto the capture", () => {
  const region = { x: 0, y: 0, width: 1280, height: 720 };
  const image = { ...region, data: new Uint8ClampedArray(region.width * region.height * 4) };
  for (const map of catalog.constructions) {
    const centers = map.nodes.map((node, index) => ({
      id: `color-${index}`, type: "shop", confidence: { value: .9 },
      x: 265 + (node.column - 1) * 108, y: 139 + (node.row - 1) * 108,
    }));
    const result = recognizeTreeholeConstruction(image, region, catalog, map.floor, centers);
    assert.equal(confirmedTreeholeConstructionId(result, catalog, map.floor), map.id);
    const projected = treeholeObservationNodes(map, result.candidates[0], region, centers);
    assert.deepEqual(projected.map(({ id }) => id), map.nodes.map(({ id }) => id));
    projected.forEach(({ point, type }, index) => {
      const center = centers[index];
      assert.ok(Math.hypot(point.x - center.x, point.y - center.y) < 1, map.id);
      assert.equal(type, "shop");
    });
  }
});

test("treehole sync applies the latest usable observation over an older node type", () => {
  const map = {
    nodes: [{ id: "n1", type: "empty", displayName: "林间空地", recognitionConfidence: { value: .82 } }],
  };
  const updated = applyTreeholeNodeObservations(map, { mapping: [
    { nodeId: "n1", observedNode: { type: "shop", semanticType: "shop", displayName: "诡意行商", confidence: { value: .69 } } },
  ] });
  assert.equal(updated, 0);
  assert.equal(map.nodes[0].type, "empty");

  const strong = applyTreeholeNodeObservations(map, { mapping: [
    { nodeId: "n1", observedNode: { type: "shop", semanticType: "shop", displayName: "诡意行商", confidence: { value: .8 }, evidence: "icon-template" } },
  ] });
  assert.equal(strong, 1);
  assert.equal(map.nodes[0].type, "shop");
  assert.equal(map.nodes[0].displayName, "诡意行商");
  assert.equal(map.nodes[0].recognitionEvidence, "icon-template");
});
