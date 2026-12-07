import assert from "node:assert/strict";
import test from "node:test";
import { VideoObservationTracker } from "../recognition/video-observation-tracker.mjs";

function observation({ construction = "3j", floor = 3, nodes = [], player = null, playerConfidence = .9, changeClass = "stable", ap = 5 } = {}) {
  return {
    diagnostics: { warnings: [], nativeOcr: { staticCache: { changeClass } } },
    constructionCandidates: [{ id: construction, grid: nodes }],
    floor: { value: floor },
    map: { floor, constructionId: construction, nodes }, nodes,
    currentNode: player,
    player: player ? { point: { x: 10, y: 20 }, nearestNode: { id: player }, confidence: { value: playerConfidence } }
      : { point: null, nearestNode: null, confidence: { value: 0 } },
    actionPoints: { value: ap, confidence: { value: .9 } }
  };
}

const node = (row, column, type, confidence = .85) => ({
  id: `f3-r${row}-c${column}`, row, column, type, semanticType: type,
  displayName: type, observed: true, confidence: { value: confidence }
});

test("video tracker progressively fills nodes without erasing a known node on unknown frames", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 1 });
  tracker.push(observation({ nodes: [node(1, 1, "event")] }));
  const next = tracker.push(observation({ nodes: [node(1, 1, "unknown", 0), node(1, 2, "shop")] }));
  const bySlot = new Map(next.observation.nodes.map((item) => [`${item.row}:${item.column}`, item]));
  assert.equal(bySlot.get("1:1").semanticType, "event");
  assert.equal(bySlot.get("1:2").semanticType, "shop");
  assert.equal(next.knownNodes, 2);
  assert.equal(next.mapUpdated, true);
  const unchanged = tracker.push(observation({ nodes: [node(1, 1, "unknown", 0), node(1, 2, "shop")] }));
  assert.equal(unchanged.mapUpdated, false);
});

test("video tracker prefers the historical highest-confidence node on partial views", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 1 });
  tracker.push(observation({ nodes: [node(1, 1, "event", .98), node(1, 2, "shop", .76)] }));
  const partial = tracker.push(observation({ nodes: [node(1, 1, "unknown", .18)] }));
  const bySlot = new Map(partial.observation.nodes.map((item) => [`${item.row}:${item.column}`, item]));
  assert.equal(bySlot.get("1:1").semanticType, "event");
  assert.equal(bySlot.get("1:2").semanticType, "shop");
  assert.equal(bySlot.get("1:1").temporalEvidence.historicalBestConfidence, .98);
});

test("video tracker requires repeated evidence before replacing a known semantic", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 2 });
  tracker.push(observation({ nodes: [node(1, 1, "event", .95)], player: "f3-r1-c1" }));
  tracker.push(observation({ nodes: [node(1, 1, "event", .95)], player: "f3-r1-c1" }));
  const conflict = tracker.push(observation({ nodes: [node(1, 1, "shop", .7)], player: "f3-r1-c2" }));
  assert.equal(conflict.observation.nodes[0].semanticType, "event");
  const confirmed = tracker.push(observation({ nodes: [node(1, 1, "shop", .7)], player: "f3-r1-c2" }));
  assert.equal(confirmed.observation.nodes[0].semanticType, "event");
  const settled = tracker.push(observation({ nodes: [node(1, 1, "shop", .7)], player: "f3-r1-c2" }));
  assert.equal(settled.observation.nodes[0].semanticType, "shop");
});

test("manual node correction is retained against later lower-confidence OCR", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 1 });
  tracker.push(observation({ nodes: [node(1, 1, "event", .9)] }));
  assert.equal(tracker.recordManualNodeCorrection(node(1, 1, "secret_shop", .95), .95), true);
  const result = tracker.push(observation({ nodes: [node(1, 1, "battle_normal", .84)] }));
  assert.equal(result.observation.nodes[0].semanticType, "secret_shop");
  assert.equal(result.observation.nodes[0].temporalEvidence.manualCorrection, true);
});

test("stationary player prevents repeated OCR conflicts from changing a known node", () => {
  const tracker = new VideoObservationTracker({ playerConfirmFrames: 1, nodeConfirmFrames: 2 });
  tracker.push(observation({ nodes: [node(1, 1, "event", .95)], player: "f3-r1-c1" }));
  for (let index = 0; index < 5; index += 1) {
    const result = tracker.push(observation({ nodes: [node(1, 1, "shop", .99)], player: "f3-r1-c1" }));
    assert.equal(result.observation.nodes[0].semanticType, "event");
  }
});

test("a clearly stronger semantic observation repairs a weak stationary result", () => {
  const tracker = new VideoObservationTracker({ playerConfirmFrames: 1, nodeConfirmFrames: 2,
    nodeRepairMinConfidence: .82, nodeRepairMargin: .15 });
  tracker.push(observation({ nodes: [node(1, 1, "event", .55)], player: "f3-r1-c1" }));
  const pending = tracker.push(observation({ nodes: [node(1, 1, "shop", .91)], player: "f3-r1-c1" }));
  assert.equal(pending.observation.nodes[0].semanticType, "event");
  const repaired = tracker.push(observation({ nodes: [node(1, 1, "shop", .91)], player: "f3-r1-c1" }));
  assert.equal(repaired.observation.nodes[0].semanticType, "shop");
});

test("player candidates below the independent confidence floor never replace a tracked position", () => {
  const tracker = new VideoObservationTracker({ playerConfirmFrames: 1, playerMinConfidence: .72 });
  tracker.push(observation({ player: "f3-r1-c1", playerConfidence: .93 }));
  const occluded = tracker.push(observation({ player: "f3-r1-c2", playerConfidence: .71 }));
  assert.equal(occluded.playerEvent, null);
  assert.equal(occluded.observation.currentNode, "f3-r1-c1");
  const accepted = tracker.push(observation({ player: "f3-r1-c2", playerConfidence: .84 }));
  assert.deepEqual(accepted.playerEvent, { type: "player-moved", from: "f3-r1-c1", to: "f3-r1-c2" });
});

test("long-lived hidden semantics can resolve or clear after two fresh frames", () => {
  const tracker = new VideoObservationTracker({ playerConfirmFrames: 1, nodeConfirmFrames: 2 });
  for (let index = 0; index < 20; index += 1) tracker.push(observation({ nodes: [node(1, 1, "unknown_fierce", .95)], player: "f3-r1-c1" }));
  tracker.push(observation({ nodes: [node(1, 1, "battle", .82)], player: "f3-r1-c2" }));
  const resolved = tracker.push(observation({ nodes: [node(1, 1, "battle", .82)], player: "f3-r1-c2" }));
  assert.equal(resolved.observation.nodes[0].semanticType, "battle");
  tracker.push(observation({ nodes: [node(1, 1, "empty", .92)], player: "f3-r1-c3" }));
  const cleared = tracker.push(observation({ nodes: [node(1, 1, "empty", .92)], player: "f3-r1-c3" }));
  assert.equal(cleared.observation.nodes[0].semanticType, "empty");
});

test("player-occluded empty candidates never erase a known non-empty node", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 1 });
  tracker.push(observation({ nodes: [node(1, 1, "unknown_fierce", .95)], player: "f3-r1-c1" }));
  const occluded = tracker.push(observation({
    nodes: [node(1, 1, "empty", 1)], player: null
  }));
  assert.equal(occluded.observation.nodes[0].semanticType, "unknown_fierce");
});

test("node marker movement is confirmed independently from node semantics", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 2 });
  const marked = (column, player) => {
    const nodes = [node(1, 1, "event"), node(1, 2, "shop")];
    nodes[column - 1].markerId = "marker-01";
    nodes[column - 1].nodeMarker = { markerId: "marker-01", status: "confirmed" };
    const value = observation({ nodes, player });
    value.diagnostics.nodeAttributes = { nodeMarkers: { markers: [{ nodeId: `node:r1c${column}`, markerId: "marker-01" }] } };
    return value;
  };
  tracker.push(marked(1, "f3-r1-c1"));
  const acquired = tracker.push(marked(1, "f3-r1-c1"));
  assert.equal(acquired.observation.nodes.find((item) => item.column === 1).markerId, "marker-01");
  const pending = tracker.push(marked(2, "f3-r1-c2"));
  assert.equal(pending.observation.nodes.find((item) => item.column === 1).markerId, "marker-01");
  tracker.push(marked(2, "f3-r1-c2"));
  const moved = tracker.push(marked(2, "f3-r1-c2"));
  assert.equal(moved.observation.nodes.find((item) => item.column === 1).markerId, undefined);
  assert.equal(moved.observation.nodes.find((item) => item.column === 2).markerId, "marker-01");
});

test("same marker identity can persist on three confirmed slots", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 2 });
  const marked = observation({ nodes: [1, 2, 3].map((column) => ({
    ...node(1, column, `event-${column}`), markerId: "marker-purple",
    nodeMarker: { markerId: "marker-purple", status: "confirmed" }
  }) ) });
  marked.diagnostics.nodeAttributes = { nodeMarkers: { markers: [1, 2, 3].map((column) => ({
    nodeId: `node:r1c${column}`, markerId: "marker-purple"
  })) } };
  tracker.push(marked);
  const result = tracker.push(marked);
  const markedNodes = result.observation.nodes.filter((item) => item.markerId === "marker-purple");
  assert.equal(markedNodes.length, 3);
  assert.deepEqual(markedNodes.map((item) => item.column).sort(), [1, 2, 3]);
});

test("a disjoint marker set replaces old slots without requiring a player event", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 2, playerConfirmFrames: 2 });
  const marked = (columns) => {
    const nodes = columns.map((column) => ({
      ...node(1, column, "event"), markerId: "marker-purple",
      nodeMarker: { markerId: "marker-purple", status: "confirmed" }
    }));
    const value = observation({ nodes, player: "f3-r1-c1" });
    value.diagnostics.nodeAttributes = { nodeMarkers: { markers: columns.map((column) => ({
      nodeId: `node:r1c${column}`, markerId: "marker-purple"
    })) } };
    return value;
  };
  tracker.push(marked([1, 2]));
  tracker.push(marked([1, 2]));
  tracker.push(marked([4]));
  const replaced = tracker.push(marked([4]));
  assert.equal(replaced.observation.nodes.find((item) => item.column === 1)?.markerId, undefined);
  assert.equal(replaced.observation.nodes.find((item) => item.column === 2)?.markerId, undefined);
  assert.equal(replaced.observation.nodes.find((item) => item.column === 4)?.markerId, "marker-purple");
  // Transition residue on the old slots must not immediately grow memory back.
  const residue = tracker.push(marked([1, 2, 4]));
  assert.equal(residue.observation.nodes.find((item) => item.column === 1)?.markerId, undefined);
  assert.equal(residue.observation.nodes.find((item) => item.column === 2)?.markerId, undefined);
});

test("a partially overlapping marker layout is committed atomically", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 2, playerConfirmFrames: 2 });
  const marked = (columns) => {
    const nodes = columns.map((column) => ({
      ...node(1, column, "event"), markerId: "marker-purple",
      nodeMarker: { markerId: "marker-purple", status: "confirmed" }
    }));
    const value = observation({ nodes, player: "f3-r1-c1" });
    value.diagnostics.nodeAttributes = { nodeMarkers: { markers: columns.map((column) => ({
      nodeId: `node:r1c${column}`, markerId: "marker-purple"
    })) } };
    return value;
  };
  tracker.push(marked([1, 2]));
  tracker.push(marked([1, 2]));
  const pending = tracker.push(marked([2, 3]));
  assert.deepEqual(Object.keys(pending.observation.nodes.filter((item) => item.markerId)
    .reduce((acc, item) => { acc[item.column] = true; return acc; }, {})).sort(), ["1", "2"]);
  const committed = tracker.push(marked([2, 3]));
  assert.equal(committed.observation.nodes.find((item) => item.column === 1)?.markerId, undefined);
  assert.equal(committed.observation.nodes.find((item) => item.column === 2)?.markerId, "marker-purple");
  assert.equal(committed.observation.nodes.find((item) => item.column === 3)?.markerId, "marker-purple");
});

test("confirmed marker changes publish a map update even when the player is stationary", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 2, playerConfirmFrames: 1 });
  const marked = (column) => {
    const nodes = [1, 2, 3].map((item) => ({ ...node(1, item, "event") }));
    nodes[column - 1].markerId = "marker-purple";
    nodes[column - 1].nodeMarker = { markerId: "marker-purple", status: "confirmed" };
    const value = observation({ nodes, player: "f3-r1-c3" });
    value.diagnostics.nodeAttributes = { nodeMarkers: { markers: [{
      nodeId: `node:r1c${column}`, markerId: "marker-purple"
    }] } };
    return value;
  };
  tracker.push(marked(1));
  tracker.push(marked(1));
  const pending = tracker.push(marked(2));
  assert.equal(pending.playerEvent?.type, "player-stationary");
  assert.equal(pending.mapUpdated, false);
  const committed = tracker.push(marked(2));
  assert.equal(committed.mapUpdated, true);
  assert.equal(committed.observation.nodes.find((item) => item.column === 1)?.markerId, undefined);
  assert.equal(committed.observation.nodes.find((item) => item.column === 2)?.markerId, "marker-purple");
});

test("a player move allows a fully vanished marker layout to retire after two frames", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 2, playerConfirmFrames: 1 });
  const marked = (columns, player) => {
    const nodes = [1, 2, 3].map((column) => ({ ...node(1, column, "event") }));
    for (const column of columns) {
      nodes[column - 1].markerId = "marker-purple";
      nodes[column - 1].nodeMarker = { markerId: "marker-purple", status: "confirmed" };
    }
    const value = observation({ nodes, player });
    value.diagnostics.nodeAttributes = { nodeMarkers: { markers: columns.map((column) => ({
      nodeId: `node:r1c${column}`, markerId: "marker-purple"
    })) } };
    return value;
  };
  tracker.push(marked([1, 2, 3], "f3-r1-c1"));
  tracker.push(marked([1, 2, 3], "f3-r1-c1"));
  const pending = tracker.push(marked([], "f3-r1-c2"));
  assert.equal(pending.observation.nodes.filter((item) => item.markerId === "marker-purple").length, 3);
  const retired = tracker.push(marked([], "f3-r1-c2"));
  assert.equal(retired.observation.nodes.filter((item) => item.markerId === "marker-purple").length, 0);
});

test("a confirmed node marker persists through repeated missed detections", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 2 });
  const marked = observation({ nodes: [{ ...node(1, 1, "event"), markerId: "marker-01",
    nodeMarker: { markerId: "marker-01", status: "confirmed" } }] });
  marked.diagnostics.nodeAttributes = { nodeMarkers: { markers: [{ nodeId: "node:r1c1", markerId: "marker-01" }] } };
  tracker.push(marked);
  tracker.push(marked);
  for (let index = 0; index < 5; index += 1) {
    const missed = observation({ nodes: [node(1, 1, "event")] });
    missed.diagnostics.nodeAttributes = { nodeMarkers: { markers: [] } };
    const result = tracker.push(missed);
    assert.equal(result.observation.nodes[0].markerId, "marker-01");
  }
});

test("a confirmed node marker is reattached when its node is outside the current view", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 2 });
  const marked = observation({ nodes: [{ ...node(1, 1, "event"), markerId: "marker-01",
    nodeMarker: { markerId: "marker-01", status: "confirmed" } }] });
  marked.diagnostics.nodeAttributes = { nodeMarkers: { markers: [{ nodeId: "node:r1c1", markerId: "marker-01" }] } };
  tracker.push(marked);
  tracker.push(marked);
  const hidden = tracker.push(observation({ nodes: [] }));
  const restored = hidden.observation.nodes.find((item) => item.row === 1 && item.column === 1);
  assert.equal(restored?.markerId, "marker-01");
  assert.equal(restored?.markerStatus, "confirmed");
});

test("major scene change on the same confirmed floor keeps its construction and memory", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 1 });
  tracker.push(observation({ nodes: [node(1, 1, "event")] }));
  tracker.push(observation({ nodes: [node(1, 1, "event")] }));
  const pending = tracker.push(observation({ nodes: [node(2, 2, "shop")], changeClass: "major-pending" }));
  assert.equal(pending.transitionPending, true);
  assert.equal(pending.publishable, false);
  const changed = tracker.push(observation({ nodes: [node(2, 2, "shop")], changeClass: "major" }));
  assert.equal(changed.sessionChanged, false);
  assert.equal(changed.changeClass, "major");
  assert.equal(changed.constructionId, "3j");
  assert.equal(changed.observation.nodes.some((item) => item.semanticType === "event"), true);
});

test("one-frame major change is treated as a transition flash", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 1 });
  const first = tracker.push(observation({ nodes: [node(1, 1, "event")] }));
  const flash = tracker.push(observation({ nodes: [node(2, 2, "shop")], changeClass: "major-pending" }));
  const recovered = tracker.push(observation({ nodes: [node(1, 1, "unknown", 0)], changeClass: "stable" }));
  assert.equal(flash.publishable, false);
  assert.equal(recovered.sessionId, first.sessionId);
  assert.equal(recovered.observation.nodes.some((item) => item.semanticType === "event"), true);
  assert.equal(recovered.observation.nodes.some((item) => item.semanticType === "shop"), false);
});

test("confirmed construction remains locked despite repeated same-floor top-1 changes", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 1 });
  tracker.push(observation({ construction: "3j", nodes: [node(1, 1, "event")] }));
  const first = tracker.push(observation({ construction: "3j", nodes: [node(1, 1, "event")] }));
  const noisy = tracker.push(observation({ construction: "3i", nodes: [node(1, 1, "unknown", 0)] }));
  assert.equal(noisy.sessionId, first.sessionId);
  assert.equal(noisy.sessionChanged, false);
  assert.equal(noisy.observation.nodes[0].semanticType, "event");
  const confirmed = tracker.push(observation({ construction: "3i", nodes: [node(2, 2, "shop")] }));
  assert.equal(confirmed.sessionChanged, false);
  assert.equal(confirmed.constructionId, "3j");
  assert.equal(confirmed.constructionLocked, true);
  assert.equal(confirmed.ignoredConstructionId, "3i");
  assert.equal(confirmed.observation.nodes.some((item) => item.semanticType === "shop"), false);
});

test("a repeatedly observed new floor starts a new locked map session", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 1, majorConfirmFrames: 2 });
  tracker.push(observation({ construction: "3j", floor: 3, nodes: [node(1, 1, "event")] }));
  tracker.push(observation({ construction: "3j", floor: 3, nodes: [node(1, 1, "event")] }));
  const pending = tracker.push(observation({ construction: "4a", floor: 4,
    nodes: [node(2, 1, "battle")], changeClass: "major" }));
  assert.equal(pending.transitionPending, true);
  assert.equal(tracker.getConstructionLock(), null);
  const changed = tracker.push(observation({ construction: "4a", floor: 4,
    nodes: [node(2, 1, "battle")], changeClass: "major" }));
  assert.equal(changed.sessionChanged, true);
  assert.equal(changed.constructionId, "4a");
  assert.equal(changed.observation.nodes.some((item) => item.semanticType === "event"), false);
});

test("player position confirms independently and emits a movement event", () => {
  const tracker = new VideoObservationTracker({ playerConfirmFrames: 2 });
  assert.equal(tracker.push(observation({ player: "f3-r1-c1" })).playerEvent, null);
  assert.equal(tracker.push(observation({ player: "f3-r1-c1" })).playerEvent.type, "player-acquired");
  const pending = tracker.push(observation({ player: "f3-r1-c2" }));
  assert.equal(pending.playerEvent, null);
  assert.equal(pending.observation.currentNode, "f3-r1-c1");
  assert.deepEqual(pending.observation.player.point, { x: 10, y: 20 });
  const moved = tracker.push(observation({ player: "f3-r1-c2" }));
  assert.deepEqual(moved.playerEvent, { type: "player-moved", from: "f3-r1-c1", to: "f3-r1-c2" });
  assert.equal(moved.mapUpdated, true);
});

test("an action-point decrease confirms a confident detected move without waiting for another frame", () => {
  const tracker = new VideoObservationTracker({ playerConfirmFrames: 2, playerMinConfidence: .72 });
  tracker.push(observation({ player: "f3-r1-c1", playerConfidence: .9, ap: 5 }));
  tracker.push(observation({ player: "f3-r1-c1", playerConfidence: .9, ap: 5 }));
  const moved = tracker.push(observation({ player: "f3-r1-c2", playerConfidence: .78, ap: 4 }));
  assert.deepEqual(moved.playerEvent, { type: "player-moved", from: "f3-r1-c1", to: "f3-r1-c2" });
  assert.equal(moved.mapUpdated, true);
});

test("an action-point decrease does not promote a below-threshold player candidate", () => {
  const tracker = new VideoObservationTracker({ playerConfirmFrames: 2, playerMinConfidence: .72 });
  tracker.push(observation({ player: "f3-r1-c1", playerConfidence: .9, ap: 5 }));
  tracker.push(observation({ player: "f3-r1-c1", playerConfidence: .9, ap: 5 }));
  const uncertain = tracker.push(observation({ player: "f3-r1-c2", playerConfidence: .71, ap: 4 }));
  assert.equal(uncertain.playerEvent, null);
  assert.equal(uncertain.observation.currentNode, "f3-r1-c1");
});

test("returning to a known floor construction restores nodes that are currently outside the visible evidence", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 1 });
  tracker.push(observation({ construction: "3j", floor: 3,
    nodes: [node(1, 1, "event"), node(1, 2, "shop")] }));
  tracker.push(observation({ construction: "4a", floor: 4,
    nodes: [node(2, 1, "battle")] }));
  tracker.push(observation({ construction: "4a", floor: 4,
    nodes: [node(2, 1, "battle")] }));
  tracker.push(observation({ construction: "3j", floor: 3,
    nodes: [node(1, 1, "unknown", 0)] }));
  const restored = tracker.push(observation({ construction: "3j", floor: 3,
    nodes: [node(1, 1, "unknown", 0)] }));
  const semantics = new Set(restored.observation.nodes.map((item) => item.semanticType));
  assert.equal(restored.sessionChanged, true);
  assert.equal(restored.mapMemory.restored.knownNodes, 2);
  assert.equal(semantics.has("event"), true);
  assert.equal(semantics.has("shop"), true);
});

test("video tracker bounds remembered map snapshots for long live sessions", () => {
  const tracker = new VideoObservationTracker({ nodeConfirmFrames: 1, majorConfirmFrames: 1, maxRememberedMaps: 2 });
  const visit = (floor, construction) => {
    tracker.push(observation({ floor, construction, nodes: [node(floor, 1, "event")] }));
    tracker.push(observation({ floor, construction, nodes: [node(floor, 1, "event")] }));
  };
  visit(1, "1a"); visit(2, "2a"); visit(3, "3a");
  assert.equal(tracker.mapMemory.size <= 2, true);
  assert.equal([...tracker.mapMemory.keys()].some((key) => key.endsWith(":3a")), true);
});
