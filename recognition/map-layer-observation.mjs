export function resolveObservationFloor(observation) {
  const validFloor = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const floor = Number(value);
    return Number.isInteger(floor) && floor >= 1 && floor <= 6 ? floor : null;
  };
  return validFloor(observation?.floor?.value)
    ?? validFloor(observation?.map?.floor)
    ?? validFloor(observation?.constructionCandidates?.[0]?.floor);
}

export function applyRecognizedMapLayerState(state, { floor, sideConstructionId = null, treeholeConstructionId = null } = {}) {
  const floorNumber = Number(floor);
  if (!Number.isInteger(floorNumber)) return { layer: null, changed: false };

  if (treeholeConstructionId) {
    const changed = state.treeholeConstructionIdByFloor?.[floorNumber] !== treeholeConstructionId
      || state.treeholeVisible !== true || state.sideVisible !== false;
    state.treeholeConstructionIdByFloor[floorNumber] = treeholeConstructionId;
    state.treeholeVisible = true;
    state.sideVisible = false;
    return { layer: "treehole", changed };
  }

  if (sideConstructionId) {
    const changed = state.sideConstructionIdByFloor?.[floorNumber] !== sideConstructionId
      || state.sideVisible !== true || state.treeholeVisible !== false;
    state.sideConstructionIdByFloor[floorNumber] = sideConstructionId;
    state.sideVisible = true;
    state.treeholeVisible = false;
    return { layer: "side", changed };
  }

  return { layer: null, changed: false };
}
