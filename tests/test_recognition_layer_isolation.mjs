import assert from "node:assert/strict";
import test from "node:test";
import mainCatalog from "../config/map-constructions.json" with { type: "json" };
import sideSource from "../config/side-constructions.json" with { type: "json" };
import treeholeSource from "../config/treehole-constructions.json" with { type: "json" };
import { normalizeSideCatalog } from "../recognition/side-construction-state.mjs";
import { normalizeTreeholeCatalog } from "../recognition/treehole-construction-state.mjs";
import { rankCompactMapTopology } from "../recognition/compact-map-topology.mjs";
import { analyzeBlackFlowImage } from "../recognition/blackflow-recognizer.mjs";

class TestCanvasContext {
  constructor(canvas) { this.canvas = canvas; }

  fillRect(x, y, width, height) {
    for (let row = y; row < y + height; row += 1) {
      for (let column = x; column < x + width; column += 1) {
        this.canvas.data[(row * this.canvas.width + column) * 4 + 3] = 255;
      }
    }
  }

  drawImage(source, ...args) {
    const [sx, sy, sw, sh, dx, dy, dw, dh] = args.length === 4
      ? [0, 0, source.width, source.height, ...args]
      : args;
    const sourceData = source.data || source._data;
    for (let row = 0; row < dh; row += 1) {
      for (let column = 0; column < dw; column += 1) {
        const sourceX = Math.max(0, Math.min(source.width - 1, Math.round(sx + (column + .5) * sw / dw - .5)));
        const sourceY = Math.max(0, Math.min(source.height - 1, Math.round(sy + (row + .5) * sh / dh - .5)));
        const sourceIndex = (sourceY * source.width + sourceX) * 4;
        const targetIndex = ((dy + row) * this.canvas.width + dx + column) * 4;
        this.canvas.data.set(sourceData.subarray(sourceIndex, sourceIndex + 4), targetIndex);
      }
    }
  }

  getImageData(x = 0, y = 0, width = this.canvas.width, height = this.canvas.height) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row += 1) {
      for (let column = 0; column < width; column += 1) {
        const sourceIndex = ((y + row) * this.canvas.width + x + column) * 4;
        data.set(this.canvas.data.subarray(sourceIndex, sourceIndex + 4), (row * width + column) * 4);
      }
    }
    return { data, width, height };
  }
}

class TestCanvas {
  constructor() {
    this._width = 300;
    this._height = 150;
    this.context = new TestCanvasContext(this);
    this.reset();
  }

  get width() { return this._width; }
  set width(value) { this._width = Number(value); this.reset(); }
  get height() { return this._height; }
  set height(value) { this._height = Number(value); this.reset(); }
  getContext() { return this.context; }
  reset() { this.data = new Uint8ClampedArray(this._width * this._height * 4); }
}

globalThis.document = { createElement: () => new TestCanvas() };

const image = {
  width: 320,
  height: 180,
  data: new Uint8ClampedArray(320 * 180 * 4),
  partialMap: true,
};
for (let index = 3; index < image.data.length; index += 4) image.data[index] = 255;

const catalogs = {
  catalog: mainCatalog,
  sideCatalog: normalizeSideCatalog(sideSource),
  treeholeCatalog: normalizeTreeholeCatalog(treeholeSource),
  partialMap: true,
  cropMode: "auto",
};

function drawRoads(construction) {
  const width = 300;
  const height = 300;
  const step = 90;
  const centers = construction.nodes.map((node) => ({
    node,
    x: 60 + (node.column - 1) * step,
    y: 60 + (node.row - 1) * step,
  }));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 3; index < data.length; index += 4) data[index] = 255;
  for (const [from, to] of construction.edges) {
    const first = centers.find((item) => item.node.id === from);
    const second = centers.find((item) => item.node.id === to);
    const distance = Math.hypot(second.x - first.x, second.y - first.y);
    for (let offset = 0; offset <= distance; offset += 1) {
      const x = Math.round(first.x + (second.x - first.x) * offset / distance);
      const y = Math.round(first.y + (second.y - first.y) * offset / distance);
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
        const pixel = ((y + dy) * width + x + dx) * 4;
        data[pixel] = 245;
        data[pixel + 1] = 245;
        data[pixel + 2] = 245;
      }
    }
  }
  return { width, height, data };
}

test("focused ember recognition excludes the main and treehole construction catalogs", () => {
  const result = analyzeBlackFlowImage(image, { ...catalogs, mapLayer: "ember", mapFloor: 4 });
  assert.equal(result.mapLayer, "ember");
  assert.equal(result.floor.value, 4);
  assert.deepEqual(result.constructionCandidates, []);
  assert.deepEqual(result.treehole.candidates, []);
  assert.equal(result.sideMap.floor, 4);
});

test("focused treehole recognition excludes the main and side construction catalogs", () => {
  const result = analyzeBlackFlowImage(image, { ...catalogs, mapLayer: "treehole", mapFloor: 5 });
  assert.equal(result.mapLayer, "treehole");
  assert.equal(result.floor.value, 5);
  assert.deepEqual(result.constructionCandidates, []);
  assert.deepEqual(result.sideMap.candidates, []);
  assert.equal(result.treehole.floor, 5);
});

test("side and treehole road graphs are ranked against their own catalogs", () => {
  const sideMap = catalogs.sideCatalog.constructions.find((item) => item.id === "S3.2");
  const sideRanking = rankCompactMapTopology(drawRoads(sideMap), { x: 0, y: 0, width: 300, height: 300 }, [sideMap], { floor: 3 });
  assert.equal(sideRanking[0].id, "S3.2");
  assert.equal(sideRanking[0].ambiguous, false);

  const treehole = catalogs.treeholeCatalog.constructions.find((item) => item.id === "P4.1");
  const treeholeRanking = rankCompactMapTopology(drawRoads(treehole), { x: 0, y: 0, width: 300, height: 300 }, [treehole], { floor: 5 });
  assert.equal(treeholeRanking[0].id, "P4.1");
  assert.equal(treeholeRanking[0].ambiguous, false);
});
