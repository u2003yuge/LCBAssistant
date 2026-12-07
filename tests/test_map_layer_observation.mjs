import assert from "node:assert/strict";
import test from "node:test";
import { applyRecognizedMapLayerState, resolveObservationFloor } from "../recognition/map-layer-observation.mjs";

test("resolves auxiliary-map floor from the selected construction when OCR is absent", () => {
  assert.equal(resolveObservationFloor({ floor: { value: null }, map: { floor: 4 } }), 4);
  assert.equal(resolveObservationFloor({ floor: { value: null }, map: { floor: null }, constructionCandidates: [{ floor: 5 }] }), 5);
  assert.equal(resolveObservationFloor({ floor: { value: "3" }, map: { floor: 4 } }), 3);
  assert.equal(resolveObservationFloor({ floor: { value: null }, map: { floor: null } }), null);
});

test("confirmed second-map evidence reveals the side map without changing the active layer", () => {
  const state = {
    activeMapLayer: "main",
    sideVisible: false,
    treeholeVisible: false,
    sideConstructionIdByFloor: {},
    treeholeConstructionIdByFloor: {},
  };
  assert.deepEqual(applyRecognizedMapLayerState(state, { floor: 4, sideConstructionId: "S4.2" }), {
    layer: "side", changed: true,
  });
  assert.equal(state.sideVisible, true);
  assert.equal(state.activeMapLayer, "main");
  assert.equal(state.sideConstructionIdByFloor[4], "S4.2");
  assert.deepEqual(applyRecognizedMapLayerState(state, { floor: 4, sideConstructionId: "S4.2" }), {
    layer: "side", changed: false,
  });
});

test("confirmed treehole evidence takes precedence and hides the side map", () => {
  const state = {
    activeMapLayer: "main",
    sideVisible: true,
    treeholeVisible: false,
    sideConstructionIdByFloor: { 5: "S5.1" },
    treeholeConstructionIdByFloor: {},
  };
  assert.deepEqual(applyRecognizedMapLayerState(state, {
    floor: 5,
    sideConstructionId: "S5.1",
    treeholeConstructionId: "P2.2",
  }), { layer: "treehole", changed: true });
  assert.equal(state.treeholeVisible, true);
  assert.equal(state.sideVisible, false);
  assert.equal(state.activeMapLayer, "main");
  assert.equal(state.treeholeConstructionIdByFloor[5], "P2.2");
});

test("unconfirmed evidence and invalid floors do not change map visibility", () => {
  const state = { sideVisible: false, treeholeVisible: false, sideConstructionIdByFloor: {}, treeholeConstructionIdByFloor: {} };
  assert.deepEqual(applyRecognizedMapLayerState(state, { floor: 4 }), { layer: null, changed: false });
  assert.deepEqual(applyRecognizedMapLayerState(state, { floor: "unknown", sideConstructionId: "S4.2" }), { layer: null, changed: false });
  assert.equal(state.sideVisible, false);
});
