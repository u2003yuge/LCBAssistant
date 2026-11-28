function confidenceValue(value) {
  const number = Number(value?.confidence?.value ?? value?.confidence ?? value?.score ?? 0);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : 0;
}

function slotKey(node) {
  if (Number.isFinite(node?.row) && Number.isFinite(node?.column)) return `r${node.row}c${node.column}`;
  const match = String(node?.id || "").match(/r(\d+)[-]?c(\d+)/i);
  return match ? `r${Number(match[1])}c${Number(match[2])}` : null;
}

function semanticKey(node) {
  const type = String(node?.semanticType || node?.type || "unknown");
  if (!type || type === "unknown") return null;
  return `${type}|${String(node?.displayName || "")}|${String(node?.assetKey || "")}`;
}

function isEmptySemantic(node) {
  const value = String(node?.displayName || node?.semanticType || node?.type || "").trim().toLowerCase();
  return new Set(["empty", "empty node", "空节点", "林间空地", "空地"]).has(value);
}

function markerKey(node) {
  return String(node?.markerId || node?.nodeMarker?.markerId || "").trim() || null;
}

function withoutMarkerEvidence(node) {
  const copy = { ...node };
  delete copy.nodeMarker;
  delete copy.markerId;
  delete copy.markerCandidates;
  delete copy.markerStatus;
  delete copy.markerTemporalEvidence;
  return copy;
}

function playerNode(observation) {
  return observation?.currentNode || observation?.player?.nearestNode?.id || null;
}

function cloneObservation(observation) {
  return {
    ...observation,
    diagnostics: { ...(observation?.diagnostics || {}), warnings: [...(observation?.diagnostics?.warnings || [])] },
    nodes: [...(observation?.nodes || [])],
    constructionCandidates: [...(observation?.constructionCandidates || [])]
  };
}

/**
 * Stateful fusion for video/live recognition.
 *
 * It never treats an absent/unknown single-frame result as evidence that an
 * already observed map node vanished. A major scene change starts a new map
 * session; local changes update only affected evidence. Player movement uses
 * its own short confirmation path and is not blocked by map OCR convergence.
 */
export class VideoObservationTracker {
  constructor({ playerConfirmFrames = 2, nodeConfirmFrames = 2, majorConfirmFrames = 2, maxMissingPlayerFrames = 4,
    playerMinConfidence = 0.72, nodeRepairMinConfidence = 0.82, nodeRepairMargin = 0.15,
    maxHypothesesPerNode = 6, hypothesisStaleFrames = 24, maxRememberedMaps = 24 } = {}) {
    this.playerConfirmFrames = Math.max(1, playerConfirmFrames);
    this.nodeConfirmFrames = Math.max(1, nodeConfirmFrames);
    this.majorConfirmFrames = Math.max(1, majorConfirmFrames);
    this.maxMissingPlayerFrames = Math.max(1, maxMissingPlayerFrames);
    this.playerMinConfidence = Math.max(0, Math.min(1, Number(playerMinConfidence)));
    this.nodeRepairMinConfidence = Math.max(0, Math.min(1, Number(nodeRepairMinConfidence)));
    this.nodeRepairMargin = Math.max(0, Number(nodeRepairMargin));
    this.maxHypothesesPerNode = Math.max(2, Math.floor(Number(maxHypothesesPerNode) || 6));
    this.hypothesisStaleFrames = Math.max(4, Math.floor(Number(hypothesisStaleFrames) || 24));
    this.maxRememberedMaps = Math.max(1, Math.floor(Number(maxRememberedMaps) || 24));
    this.mapMemory = new Map();
    this.constructionLocks = new Map();
    this.pendingConstructionLocks = new Map();
    this.reset("initial", { clearMemory: false });
  }

  reset(reason = "manual", { clearMemory = true } = {}) {
    if (clearMemory) {
      this.mapMemory.clear();
      this.constructionLocks.clear();
      this.pendingConstructionLocks.clear();
    }
    this.sessionId = (this.sessionId || 0) + 1;
    this.sessionReason = reason;
    this.frameIndex = 0;
    this.constructionId = null;
    this.pendingConstruction = null;
    this.pendingFloor = null;
    this.nodes = new Map();
    this.markerSlots = new Map();
    this.pendingMarkers = new Map();
    // A marker layout is a *set* of slots for one marker identity.  During a
    // node/shop transition the set must be committed atomically: confirming
    // additions one by one turns `{a,b} -> {b,c}` into `{a,b,c}` forever.
    // Keeping the prospective set separate also means the public map never
    // flashes a half-old/half-new layout while the transition is settling.
    this.pendingMarkerLayouts = new Map();
    // Identity-level relocation confirmation.  A marker may occur on several
    // slots at once, so relocation is tracked by the complete slot set rather
    // than by marker identity alone.
    this.pendingMarkerRelocations = new Map();
    // A short quarantine prevents transition residue from immediately adding
    // back slots that were just retired by a confirmed marker-set replacement.
    this.retiredMarkerSlots = new Map();
    this.markerRetireCooldown = 0;
    this.player = null;
    this.playerObservation = null;
    this.pendingPlayer = null;
    this.pendingMajor = null;
    this.semanticMutationFramesRemaining = 0;
    this.markerMutationFramesRemaining = 0;
    this.playerMissingFrames = 0;
    this.actionPoints = null;
    this.revision = 0;
    this.restoredMemory = null;
    this.lastMemoryRevision = -1;
  }

  getConstructionLock() {
    if (this.pendingFloor) return null;
    const key = Number.isFinite(Number(this.floor)) ? String(Number(this.floor)) : null;
    const lock = key ? this.constructionLocks.get(key) : null;
    return lock ? { floor: lock.floor, constructionId: lock.constructionId,
      confirmations: lock.confirmations } : null;
  }

  /** Record a user correction as durable, high-confidence evidence. */
  recordManualNodeCorrection(node, confidence = .95) {
    const slot = slotKey(node);
    const semantic = semanticKey(node);
    if (!slot || !semantic) return false;
    const value = Math.max(.71, Math.min(.99, Number(confidence) || .95));
    const corrected = { ...withoutMarkerEvidence(node), confidence: {
      level: "confirmed", value, reason: "用户手动修正（视频记忆）"
    }, temporalEvidence: { confirmations: this.nodeConfirmFrames,
      manualCorrection: true } };
    const memory = this.nodes.get(slot) || { hypotheses: new Map(), lastSeen: this.frameIndex,
      winner: null, highestConfidence: null };
    memory.hypotheses = new Map([[semantic, { semantic, score: value * 2,
      confirmations: this.nodeConfirmFrames, node: corrected, lastSeen: this.frameIndex }]]);
    memory.winner = corrected;
    memory.highestConfidence = { node: structuredClone(corrected), value, frame: this.frameIndex };
    memory.manualCorrection = { semantic, value, frame: this.frameIndex };
    memory.lastSeen = this.frameIndex;
    memory.pendingSemantic = null;
    this.nodes.set(slot, memory);
    this.revision += 1;
    return true;
  }

  #memoryKey(floor, constructionId) {
    const normalizedFloor = floor !== null && floor !== undefined && Number.isFinite(Number(floor)) ? Number(floor) : "?";
    return constructionId ? `${normalizedFloor}:${constructionId}` : null;
  }

  #observeConstruction(floor, candidate) {
    if (!Number.isFinite(Number(floor)) || !candidate?.id) return null;
    const key = String(Number(floor));
    const locked = this.constructionLocks.get(key);
    if (locked) return locked;
    const previous = this.pendingConstructionLocks.get(key);
    const pending = previous?.constructionId === candidate.id
      ? { ...previous, confirmations: previous.confirmations + 1, candidate: structuredClone(candidate) }
      : { floor: Number(floor), constructionId: candidate.id, confirmations: 1,
        candidate: structuredClone(candidate) };
    this.pendingConstructionLocks.set(key, pending);
    if (pending.confirmations < 2) return null;
    this.constructionLocks.set(key, pending);
    this.pendingConstructionLocks.delete(key);
    return pending;
  }

  #pinConstruction(observation, lock) {
    if (!lock?.constructionId) return;
    const candidates = observation.constructionCandidates || [];
    const current = candidates.find((candidate) => candidate.id === lock.constructionId);
    const pinned = current || structuredClone(lock.candidate);
    if (pinned) observation.constructionCandidates = [pinned,
      ...candidates.filter((candidate) => candidate.id !== lock.constructionId)];
    if (observation.map) observation.map = { ...observation.map,
      floor: lock.floor, constructionId: lock.constructionId };
  }

  #archiveSession() {
    const key = this.#memoryKey(this.floor, this.constructionId);
    if (!key || !this.nodes.size) return;
    this.#rememberMapMemory(key, {
      floor: this.floor, constructionId: this.constructionId,
      nodes: structuredClone(this.nodes), markerSlots: structuredClone(this.markerSlots),
      savedAtFrame: this.frameIndex, savedRevision: this.revision
    });
    while (this.mapMemory.size > this.maxRememberedMaps) this.mapMemory.delete(this.mapMemory.keys().next().value);
  }

  #rememberMapMemory(key, value) {
    if (!key || !value) return;
    // Refresh insertion order so the bounded map behaves as an LRU cache when
    // the player revisits a previously seen floor/construction.
    this.mapMemory.delete(key);
    this.mapMemory.set(key, value);
    while (this.mapMemory.size > this.maxRememberedMaps) {
      const oldest = this.mapMemory.keys().next().value;
      if (oldest === undefined) break;
      this.mapMemory.delete(oldest);
    }
  }

  #startSession(reason, constructionId = null, floor = null, { restore = true } = {}) {
    this.#archiveSession();
    this.reset(reason, { clearMemory: false });
    this.constructionId = constructionId;
    this.floor = Number.isFinite(Number(floor)) ? Number(floor) : null;
    const remembered = restore ? this.mapMemory.get(this.#memoryKey(this.floor, constructionId)) : null;
    if (remembered) {
      this.nodes = structuredClone(remembered.nodes);
      this.markerSlots = structuredClone(remembered.markerSlots);
      this.revision += 1;
      this.restoredMemory = {
        key: this.#memoryKey(this.floor, constructionId),
        knownNodes: [...this.nodes.values()].filter((item) => item.winner).length,
        savedAtFrame: remembered.savedAtFrame
      };
    } else this.restoredMemory = null;
  }

  #updateNode(node, { allowTransition = false, allowEmptyTransition = false } = {}) {
    const slot = slotKey(node);
    const semantic = semanticKey(node);
    if (!slot || !semantic || node?.observed === false) return;
    const weight = Math.max(.15, confidenceValue(node));
    let memory = this.nodes.get(slot);
    if (!memory) memory = { hypotheses: new Map(), lastSeen: this.frameIndex, winner: null, highestConfidence: null };
    const previousSemantic = semanticKey(memory.winner);
    const candidateConfidence = confidenceValue(node);
    // Keep an explicit historical best. This is independent of the decaying
    // consensus scores below, so a partially visible/low-confidence frame can
    // never replace the strongest evidence already accepted for this slot.
    if (semantic && (!memory.highestConfidence
      || candidateConfidence > confidenceValue(memory.highestConfidence.node) + .01)) {
      memory.highestConfidence = {
        node: { ...withoutMarkerEvidence(node) },
        value: candidateConfidence,
        frame: this.frameIndex
      };
    }
    const previousConfidence = confidenceValue(memory.winner);
    // A manual correction is a durable evidence record. Normal live OCR may
    // refine it only with a materially stronger result, never with a noisy
    // candidate or an empty/unknown frame.
    if (memory.manualCorrection && semantic !== memory.manualCorrection.semantic
      && candidateConfidence <= Number(memory.manualCorrection.value || .95) + .01) {
      memory.lastSeen = this.frameIndex;
      this.nodes.set(slot, memory);
      return;
    }
    // Fixed-grid expansion can emit inferred empty cells when the player or
    // a transition panel occludes the actual icon.  They are not evidence
    // that a previously known semantic became empty.  Require real observed
    // evidence and a stricter confidence floor before allowing an empty
    // candidate to enter or replace global memory.
    const emptyCandidate = isEmptySemantic(node);
    if (emptyCandidate && node?.observed === false) return;
    if (emptyCandidate && candidateConfidence < .92) {
      if (memory.winner) { this.nodes.set(slot, memory); return; }
      return;
    }
    if (memory.winner && !isEmptySemantic(memory.winner) && emptyCandidate && !allowEmptyTransition) {
      this.nodes.set(slot, memory);
      return;
    }
    const highConfidenceRepair = Boolean(memory.winner && previousSemantic && semantic !== previousSemantic
      && candidateConfidence >= this.nodeRepairMinConfidence
      && candidateConfidence >= previousConfidence + this.nodeRepairMargin);
    if (memory.winner && previousSemantic && semantic !== previousSemantic && !allowTransition && !highConfidenceRepair) {
      // Stationary frames may fill unknown slots, but cannot mutate a known
      // node type. Do not accumulate conflicting OCR evidence while idle.
      memory.pendingSemantic = null;
      this.nodes.set(slot, memory);
      return;
    }
    for (const hypothesis of memory.hypotheses.values()) hypothesis.score *= .72;
    let hypothesis = memory.hypotheses.get(semantic);
    if (!hypothesis) hypothesis = { semantic, score: 0, confirmations: 0, node: null, lastSeen: 0 };
    hypothesis.score = Math.min(2.5, hypothesis.score + weight);
    hypothesis.confirmations += 1;
    hypothesis.lastSeen = this.frameIndex;
    hypothesis.node = { ...withoutMarkerEvidence(node), temporalEvidence: { confirmations: hypothesis.confirmations } };
    memory.hypotheses.set(semantic, hypothesis);
    // OCR can emit many transient semantic strings for one slot over a long
    // session. Retain the current and winning hypotheses plus a small number
    // of recent alternatives; otherwise every noisy frame grows the tracker
    // and every map snapshot clones that growth.
    const winnerSemantic = semanticKey(memory.winner);
    const retained = [...memory.hypotheses.values()]
      .filter((item) => item.semantic === semantic || item.semantic === winnerSemantic
        || this.frameIndex - Number(item.lastSeen || 0) <= this.hypothesisStaleFrames)
      .sort((first, second) => second.score - first.score || second.lastSeen - first.lastSeen)
      .slice(0, this.maxHypothesesPerNode);
    memory.hypotheses = new Map(retained.map((item) => [item.semantic, item]));
    memory.lastSeen = this.frameIndex;
    const ranked = [...memory.hypotheses.values()].sort((a, b) => b.score - a.score);
    const best = ranked[0];
    const margin = best.score - (ranked[1]?.score || 0);
    if (memory.winner && previousSemantic && semantic !== previousSemantic) {
      if (memory.pendingSemantic?.semantic === semantic) memory.pendingSemantic.frames += 1;
      else memory.pendingSemantic = { semantic, frames: 1 };
    } else memory.pendingSemantic = null;
    const transitionConfirmed = memory.pendingSemantic?.semantic === semantic
      && (memory.pendingSemantic.frames >= this.nodeConfirmFrames || confidenceValue(node) >= .98);
    if (!memory.winner || transitionConfirmed || (best.semantic === previousSemantic
      && (best.confirmations >= this.nodeConfirmFrames || confidenceValue(best.node) >= .9))) {
      const selected = transitionConfirmed ? hypothesis : best;
      memory.winner = { ...selected.node, temporalEvidence: {
        confirmations: selected.confirmations, score: Math.round(selected.score * 1000) / 1000,
        margin: Math.round(margin * 1000) / 1000, lastSeenFrame: this.frameIndex
      } };
      if (!memory.highestConfidence || candidateConfidence >= Number(memory.highestConfidence.value || 0)) {
        memory.highestConfidence = { node: { ...withoutMarkerEvidence(memory.winner) }, value: candidateConfidence, frame: this.frameIndex };
      }
      if (transitionConfirmed) memory.pendingSemantic = null;
      if (semanticKey(memory.winner) !== previousSemantic) this.revision += 1;
    }
    this.nodes.set(slot, memory);
  }

  #updateMarkers(observation, { allowRelocation = false } = {}) {
    const markerScan = observation?.diagnostics?.nodeAttributes?.nodeMarkers;
    const observed = new Map();
    if (markerScan && Array.isArray(markerScan.markers)) {
      for (const node of observation.nodes || []) {
        const marker = markerKey(node); const slot = slotKey(node);
        const retired = this.retiredMarkerSlots.get(marker);
        if (marker && slot && !(retired?.has(slot) && this.markerRetireCooldown > 0)) {
          observed.set(`${marker}|${slot}`, { identity: marker, slot, node });
        }
      }
    }
    const observedSlotsByIdentity = new Map();
    for (const next of observed.values()) {
      const slots = observedSlotsByIdentity.get(next.identity) || new Set();
      slots.add(next.slot);
      observedSlotsByIdentity.set(next.identity, slots);
    }
    // Snapshot confirmed slots before incorporating this frame.  This lets us
    // distinguish a newly added same-class marker from a marker that moved.
    const previousSlotsByIdentity = new Map();
    for (const value of this.markerSlots.values()) {
      const slots = previousSlotsByIdentity.get(value.identity) || new Set();
      slots.add(value.slot);
      previousSlotsByIdentity.set(value.identity, slots);
    }
    const observedNodesByMarkerSlot = new Map(observed);
    const layoutChangeByIdentity = new Map();
    for (const [identity, nextSlots] of observedSlotsByIdentity) {
      const previousSlots = previousSlotsByIdentity.get(identity) || new Set();
      const missing = [...previousSlots].filter((slot) => !nextSlots.has(slot));
      const additions = [...nextSlots].filter((slot) => !previousSlots.has(slot));
      if (missing.length || additions.length) layoutChangeByIdentity.set(identity, { missing, additions });
    }
    // A player transition authorizes an all-clear layout too: a badge can
    // legitimately disappear without a replacement.  Pixel evidence still
    // has to repeat before state is changed.
    if (allowRelocation) for (const [identity, previousSlots] of previousSlotsByIdentity) {
      if (!layoutChangeByIdentity.has(identity)) {
        const nextSlots = observedSlotsByIdentity.get(identity) || new Set();
        if (nextSlots.size !== previousSlots.size) {
          layoutChangeByIdentity.set(identity, {
            missing: [...previousSlots].filter((slot) => !nextSlots.has(slot)),
            additions: [...nextSlots].filter((slot) => !previousSlots.has(slot))
          });
        }
      }
    }
    // A non-empty layout delta itself is a transition signal.  Crucially this
    // covers partial overlap (`{a,b,c} -> {b,d}`), not only disjoint sets.
    const hasObservedLayoutChange = [...layoutChangeByIdentity.entries()].some(([identity, change]) =>
      (observedSlotsByIdentity.get(identity)?.size || 0) > 0 && (change.missing.length || change.additions.length));
    const disjointLayoutChange = [...observedSlotsByIdentity.entries()].some(([identity, slots]) => {
      const previous = previousSlotsByIdentity.get(identity);
      return previous?.size && slots.size && [...previous].every((slot) => !slots.has(slot));
    });
    // Any observed layout delta can be a real in-node marker change.  The
    // complete set still needs two identical frames, so a one-frame detector
    // miss cannot erase memory; partial overlap is handled atomically too.
    const allowMarkerLayoutReplacement = allowRelocation || hasObservedLayoutChange;
    const layoutCommitIdentities = new Set(layoutChangeByIdentity.keys());
    const heldLayoutIdentities = new Set();
    if (allowMarkerLayoutReplacement) {
      for (const identity of layoutCommitIdentities) {
        const nextSlots = observedSlotsByIdentity.get(identity) || new Set();
        const previousSlots = previousSlotsByIdentity.get(identity) || new Set();
        const signature = [...nextSlots].sort().join(",");
        // Do not turn an ordinary first-ever badge discovery into a
        // replacement transaction: it remains the normal per-slot path.
        if (!previousSlots.size && !allowMarkerLayoutReplacement) continue;
        const prior = this.pendingMarkerLayouts.get(identity);
        const pending = prior?.signature === signature
          ? { ...prior, frames: prior.frames + 1 }
          : { signature, frames: 1, slots: new Set(nextSlots) };
        this.pendingMarkerLayouts.set(identity, pending);
        heldLayoutIdentities.add(identity);
        if (pending.frames < this.nodeConfirmFrames) continue;
        // Commit the complete confirmed snapshot in one operation.  This
        // removes vanished slots even when some old/new slots overlap.
        for (const [key, value] of [...this.markerSlots.entries()]) {
          if ((value.identity || key.split("|", 1)[0]) !== identity) continue;
          if (!nextSlots.has(value.slot)) {
            this.markerSlots.delete(key);
            const retired = this.retiredMarkerSlots.get(identity) || new Set();
            retired.add(value.slot); this.retiredMarkerSlots.set(identity, retired);
          }
        }
        for (const slot of nextSlots) {
          const next = observedNodesByMarkerSlot.get(`${identity}|${slot}`);
          if (next) this.markerSlots.set(`${identity}|${slot}`, next);
        }
        this.markerRetireCooldown = Math.max(this.markerRetireCooldown, this.nodeConfirmFrames * 3);
        this.pendingMarkerLayouts.delete(identity);
        this.pendingMarkerRelocations.delete(identity);
        this.revision += 1;
      }
    }
    // A missed detection cannot remove a marker. The only valid mutation is
    // a repeatedly observed relocation of that marker identity.
    for (const [markerKeyValue, next] of observed) {
      const identity = next.identity;
      // A marker being considered as part of an atomic layout replacement is
      // deliberately hidden from the incremental-add path until its complete
      // two-frame layout has been committed.
      if (heldLayoutIdentities.has(identity)) continue;
      const previous = this.markerSlots.get(markerKeyValue) || null;
      const signature = next.slot;
      const pending = this.pendingMarkers.get(markerKeyValue);
      if (previous?.slot === signature) {
        this.pendingMarkers.delete(markerKeyValue);
        this.markerSlots.set(markerKeyValue, next);
        continue;
      }
      const current = pending?.signature === signature
        ? { ...pending, frames: pending.frames + 1, value: next }
        : { signature, frames: 1, value: next };
      this.pendingMarkers.set(markerKeyValue, current);
      if (current.frames < this.nodeConfirmFrames) continue;
      this.markerSlots.set(markerKeyValue, next);
      this.pendingMarkers.delete(markerKeyValue);
      this.revision += 1;
    }
    // A marker identity may legitimately appear on several nodes.  Do not
    // delete an old slot on the first frame where a new slot is seen: that is
    // commonly an occlusion/transition.  Only a complete observed slot set
    // repeated for nodeConfirmFrames is treated as a relocation.  If the
    // observed set is a superset of the old set, it is an addition and all
    // confirmed slots remain visible.
    const disjointReplacement = disjointLayoutChange;
    // A complete non-overlapping set of confirmed same-class badges is an
    // independent transition signal. It covers entering a shop when the player
    // template is hidden and hence cannot emit player-moved.
    const allowMarkerRetirement = (allowRelocation || disjointReplacement)
      && !hasObservedLayoutChange;
    const relocationIdentities = new Set(observedSlotsByIdentity.keys());
    if (allowMarkerRetirement) for (const identity of previousSlotsByIdentity.keys()) relocationIdentities.add(identity);
    for (const identity of relocationIdentities) {
      const observedSlots = observedSlotsByIdentity.get(identity) || new Set();
      const previousSlots = previousSlotsByIdentity.get(identity) || new Set();
      const missing = [...previousSlots].filter((slot) => !observedSlots.has(slot));
      const additions = [...observedSlots].filter((slot) => !previousSlots.has(slot));
      const signature = [...observedSlots].sort().join(",");
      const prior = this.pendingMarkerRelocations.get(identity);
      // After the first relocation frame the newly confirmed target is part of
      // previousSlots. Continue counting the same target set even though there
      // are no new additions on the following frame.
      if (allowMarkerRetirement && missing.length && !additions.length && prior?.signature === signature) {
        const pending = { ...prior, frames: prior.frames + 1 };
        this.pendingMarkerRelocations.set(identity, pending);
        if (pending.frames >= this.nodeConfirmFrames) {
          for (const [key, value] of [...this.markerSlots.entries()]) {
            if ((value.identity || key.split("|", 1)[0]) === identity && !observedSlots.has(value.slot)) {
              this.markerSlots.delete(key);
              const retired = this.retiredMarkerSlots.get(identity) || new Set();
              retired.add(value.slot); this.retiredMarkerSlots.set(identity, retired);
            }
          }
          this.markerRetireCooldown = Math.max(this.markerRetireCooldown, this.nodeConfirmFrames * 3);
          this.pendingMarkerRelocations.delete(identity);
        }
        continue;
      }
      const confirmedDisappearance = allowMarkerRetirement && missing.length && observedSlots.size === 0;
      if (!missing.length || (!additions.length && !allowMarkerRetirement && !confirmedDisappearance)) {
        this.pendingMarkerRelocations.delete(identity);
        continue;
      }
      const pending = prior?.signature === signature
        ? { ...prior, frames: prior.frames + 1 }
        : { signature, frames: 1 };
      this.pendingMarkerRelocations.set(identity, pending);
      if (pending.frames < this.nodeConfirmFrames) continue;
      for (const [key, value] of [...this.markerSlots.entries()]) {
        if ((value.identity || key.split("|", 1)[0]) === identity && !observedSlots.has(value.slot)) {
          this.markerSlots.delete(key);
          const retired = this.retiredMarkerSlots.get(identity) || new Set();
          retired.add(value.slot); this.retiredMarkerSlots.set(identity, retired);
        }
      }
      this.markerRetireCooldown = Math.max(this.markerRetireCooldown, this.nodeConfirmFrames * 3);
      this.pendingMarkerRelocations.delete(identity);
    }
    if (this.markerRetireCooldown > 0) this.markerRetireCooldown -= 1;
    const bySlot = new Map();
    for (const [markerKeyValue, value] of this.markerSlots.entries()) {
      const identity = value.identity || markerKeyValue.split("|", 1)[0];
      const current = bySlot.get(value.slot) || [];
      current.push({ identity, ...value });
      bySlot.set(value.slot, current);
    }
    observation.nodes = (observation.nodes || []).map((node) => {
      const tracked = bySlot.get(slotKey(node));
      if (tracked?.length) return { ...node,
        nodeMarker: tracked[0].node.nodeMarker, markerId: tracked[0].identity,
        markerIds: tracked.map((item) => item.identity),
        markerCandidates: tracked[0].node.markerCandidates || [], markerStatus: "confirmed",
        markerTemporalEvidence: { confirmations: this.nodeConfirmFrames } };
      if (!markerKey(node)) return node;
      const copy = { ...node };
      delete copy.nodeMarker; delete copy.markerId; delete copy.markerCandidates; delete copy.markerStatus;
      return copy;
    });
  }

  #mergeNodes(observation) {
    const bySlot = new Map((observation.nodes || []).map((node) => [slotKey(node), node]));
    for (const [slot, memory] of this.nodes) {
      if (!memory.winner) continue;
      const current = bySlot.get(slot);
      // `winner` is already protected by the temporal consensus. Prefer the
      // recorded historical best only when the current winner is weaker; this
      // is what makes partial-view frames fill from the strongest prior node
      // without suppressing a confirmed high-confidence semantic transition.
      const historical = memory.highestConfidence?.node;
      const currentSemantic = semanticKey(current);
      // Historical evidence is a fallback for a partial/unknown frame.  It
      // must never overwrite a currently visible semantic candidate: a
      // confirmed high-confidence transition is allowed to replace the old
      // historical winner and should remain visible immediately.
      const useHistorical = Boolean(historical && (!current || !currentSemantic)
        && confidenceValue(historical) > confidenceValue(memory.winner));
      const winner = withoutMarkerEvidence(useHistorical ? historical : memory.winner);
      const rememberedMarkers = [...this.markerSlots.entries()]
        .filter(([, value]) => value?.slot === slot);
      const markerEvidence = rememberedMarkers.length ? {
        nodeMarker: rememberedMarkers[0][1].node.nodeMarker,
        markerId: rememberedMarkers[0][1].identity || rememberedMarkers[0][0].split("|", 1)[0],
        markerIds: rememberedMarkers.map(([key, value]) => value.identity || key.split("|", 1)[0]),
        markerCandidates: rememberedMarkers[0][1].node.markerCandidates || [],
        markerStatus: "confirmed",
        markerTemporalEvidence: { confirmations: this.nodeConfirmFrames }
      } : {};
      bySlot.set(slot, { ...(current || winner), ...winner, ...markerEvidence,
        id: current?.id || memory.winner.id,
        point: current?.point || memory.winner.point,
        temporalEvidence: { ...memory.winner.temporalEvidence,
          historicalBestConfidence: Number(memory.highestConfidence?.value || confidenceValue(memory.winner)),
          staleFrames: this.frameIndex - memory.lastSeen } });
    }
    observation.nodes = [...bySlot.values()].filter(Boolean);
    const fused = new Map(observation.nodes.map((node) => [slotKey(node), node]));
    observation.constructionCandidates = (observation.constructionCandidates || []).map((candidate) => ({
      ...candidate,
      grid: Array.isArray(candidate.grid) ? candidate.grid.map((node) => fused.get(slotKey(node)) || node) : candidate.grid
    }));
    if (observation.map?.nodes) observation.map = { ...observation.map, nodes: observation.nodes };
  }

  #updatePlayer(observation, { actionPointsDropped = false } = {}) {
    const candidate = playerNode(observation);
    const candidateConfidence = confidenceValue(observation.player);
    if (!candidate || candidateConfidence < this.playerMinConfidence) {
      this.playerMissingFrames += 1;
      return this.playerMissingFrames >= this.maxMissingPlayerFrames ? { type: "player-uncertain", from: this.player, to: null } : null;
    }
    this.playerMissingFrames = 0;
    if (candidate === this.player) {
      this.playerObservation = structuredClone(observation.player);
      this.pendingPlayer = null;
      return { type: "player-stationary", from: this.player, to: this.player };
    }
    if (this.pendingPlayer?.nodeId === candidate) this.pendingPlayer.frames += 1;
    else this.pendingPlayer = { nodeId: candidate, frames: 1, confidence: candidateConfidence };
    this.pendingPlayer.confidence = Math.max(this.pendingPlayer.confidence, candidateConfidence);
    // Spending AP is strong evidence that a move happened, so a location that
    // already clears the independent player confidence floor can be committed
    // on this frame instead of waiting for a second sample. AP alone never
    // supplies a destination and cannot move the token to a weak candidate.
    if (this.pendingPlayer.frames < this.playerConfirmFrames
      && this.pendingPlayer.confidence < .96
      && !(actionPointsDropped && this.pendingPlayer.confidence >= this.playerMinConfidence)) return null;
    const previous = this.player;
    this.player = candidate;
    this.playerObservation = structuredClone(observation.player);
    this.pendingPlayer = null;
    this.revision += 1;
    return { type: previous ? "player-moved" : "player-acquired", from: previous, to: candidate };
  }

  push(sourceObservation, { changeClass } = {}) {
    const startingRevision = this.revision;
    let observation = cloneObservation(sourceObservation);
    const candidateConstruction = observation.constructionCandidates?.[0]?.id || observation.map?.constructionId || null;
    const rawCandidateFloor = observation.floor?.value ?? observation.map?.floor;
    const candidateFloor = rawCandidateFloor !== null && rawCandidateFloor !== undefined
      && Number.isFinite(Number(rawCandidateFloor)) ? Number(rawCandidateFloor) : null;
    const nativeChange = changeClass || observation.diagnostics?.nativeOcr?.staticCache?.changeClass || "initial";
    let sessionChanged = false;
    let transitionPending = false;
    let floorChanged = false;
    if (!this.constructionId) {
      this.constructionId = candidateConstruction;
      this.floor = candidateFloor;
    }
    if (this.floor !== null && candidateFloor !== null && candidateFloor !== this.floor) {
      const signature = `${candidateFloor}:${candidateConstruction || "?"}`;
      this.pendingFloor = this.pendingFloor?.signature === signature
        ? { ...this.pendingFloor, frames: this.pendingFloor.frames + 1 }
        : { signature, floor: candidateFloor, constructionId: candidateConstruction, frames: 1 };
      transitionPending = true;
      floorChanged = this.pendingFloor.frames >= this.majorConfirmFrames;
    } else this.pendingFloor = null;
    const observedLock = this.#observeConstruction(candidateFloor, observation.constructionCandidates?.[0]);
    const activeLock = this.constructionLocks.get(String(Number(this.floor))) ||
      (candidateFloor === this.floor ? observedLock : null);
    const constructionConflict = Boolean(activeLock && candidateFloor === this.floor
      && candidateConstruction && candidateConstruction !== activeLock.constructionId);
    if (nativeChange === "major-pending") {
      this.pendingMajor = { frames: 1 };
      transitionPending = true;
    } else if (nativeChange === "major") {
      if (this.pendingMajor) this.pendingMajor.frames += 1;
      else this.pendingMajor = { frames: this.majorConfirmFrames };
      if (!this.pendingFloor) transitionPending = false;
    } else this.pendingMajor = null;
    if (floorChanged) {
      const nextLock = this.constructionLocks.get(String(Number(candidateFloor)));
      const nextConstruction = nextLock?.constructionId || candidateConstruction;
      this.#startSession("floor-change", nextConstruction, candidateFloor, { restore: true });
      sessionChanged = true;
      transitionPending = false;
    } else if (constructionConflict) {
      transitionPending = true;
      observation.nodes = [];
    } else if (activeLock) {
      this.constructionId = activeLock.constructionId;
    }
    const effectiveLock = this.constructionLocks.get(String(Number(this.floor)));
    this.#pinConstruction(observation, effectiveLock);
    this.frameIndex += 1;
    const actionPointsDropped = Number.isInteger(observation.actionPoints?.value)
      && Number.isInteger(this.actionPoints?.value)
      && observation.actionPoints.value < this.actionPoints.value;
    const playerEvent = transitionPending ? null : this.#updatePlayer(observation, { actionPointsDropped });
    if (playerEvent?.type === "player-moved") {
      this.semanticMutationFramesRemaining = Math.max(this.semanticMutationFramesRemaining, this.nodeConfirmFrames);
      // A confirmed player move is an explicit map-state transition.  It is
      // the only time a repeatedly absent marker may be retired.
      this.markerMutationFramesRemaining = Math.max(this.markerMutationFramesRemaining, this.nodeConfirmFrames);
    }
    const allowSemanticTransition = this.semanticMutationFramesRemaining > 0;
    const allowEmptyTransition = Boolean(playerNode(observation)
      || playerEvent?.type === "player-moved");
    if (!transitionPending) {
      for (const node of observation.nodes || []) this.#updateNode(node, {
        allowTransition: allowSemanticTransition, allowEmptyTransition
      });
      if (this.semanticMutationFramesRemaining > 0) this.semanticMutationFramesRemaining -= 1;
    }
    // Marker motion must use raw current-frame evidence.  Merging map memory
    // first would reattach old markers to the frame and make a relocation
    // indistinguishable from an additional same-class marker.
    if (!transitionPending) {
      this.#updateMarkers(observation, { allowRelocation: this.markerMutationFramesRemaining > 0 });
      if (this.markerMutationFramesRemaining > 0) this.markerMutationFramesRemaining -= 1;
    }
    this.#mergeNodes(observation);
    if (this.player && (!playerNode(observation) || playerNode(observation) !== this.player)) {
      observation.currentNode = this.player;
      observation.player = { ...(this.playerObservation || observation.player || {}), nearestNode: {
        ...(this.playerObservation?.nearestNode || observation.player?.nearestNode || {}), id: this.player
      }, temporalPending: this.pendingPlayer ? { ...this.pendingPlayer } : null };
    }
    if (!transitionPending && Number.isInteger(observation.actionPoints?.value)) {
      if (observation.actionPoints.value !== this.actionPoints?.value) this.revision += 1;
      this.actionPoints = observation.actionPoints;
    }
    else if (this.actionPoints) observation.actionPoints = this.actionPoints;
    const total = Math.max(observation.nodes.length, observation.constructionCandidates?.[0]?.grid?.length || 0);
    const known = observation.nodes.filter((node) => semanticKey(node)).length;
    const coverage = total ? known / total : 0;
    // A marker-only transition is still a map update.  Previously a frame
    // with no accepted semantic OCR and no currently visible player was
    // treated as non-publishable, so confirmed marker additions/removals could
    // never reach the UI.  The fixed-grid/node evidence (or retained map
    // memory) is sufficient to publish such an incremental update.
    const markerEvidence = observation.nodes.some((node) => Boolean(node.markerId || node.nodeMarker));
    const publishable = Boolean(!transitionPending && this.constructionId
      && (known > 0 || this.player || markerEvidence || this.nodes.size > 0));
    const temporal = {
      sessionId: this.sessionId, sessionReason: this.sessionReason, frameIndex: this.frameIndex,
      changeClass: nativeChange, sessionChanged, constructionId: this.constructionId,
      rawConstructionId: candidateConstruction,
      constructionLocked: Boolean(effectiveLock),
      ignoredConstructionId: constructionConflict ? candidateConstruction : null,
      knownNodes: known, totalNodes: total, coverage: Math.round(coverage * 10000) / 10000,
      transitionPending,
      pendingMajorFrames: this.pendingMajor?.frames || 0,
      player: this.player, pendingPlayer: this.pendingPlayer ? { ...this.pendingPlayer } : null,
      playerEvent, semanticMutationFramesRemaining: this.semanticMutationFramesRemaining, publishable,
      mapMemory: {
        rememberedMaps: this.mapMemory.size,
        activeKey: this.#memoryKey(this.floor, this.constructionId),
        restored: this.restoredMemory ? { ...this.restoredMemory } : null,
        retainedNodes: [...this.nodes.values()].filter((item) => item.winner).length
      }
    };
    temporal.revision = this.revision;
    temporal.mapUpdated = Boolean(sessionChanged || this.revision !== startingRevision);
    observation.diagnostics.videoTracking = temporal;
    // Deep-copying the complete map on every probe frame is both expensive and
    // a source of long-session GC pressure. The live map is unchanged unless
    // revision/session state changed; archive only those meaningful updates.
    const memoryKey = this.#memoryKey(this.floor, this.constructionId);
    if (memoryKey && this.nodes.size && (sessionChanged || this.revision !== startingRevision || !this.mapMemory.has(memoryKey))) {
      this.mapMemory.delete(memoryKey);
      this.mapMemory.set(memoryKey, {
        floor: this.floor, constructionId: this.constructionId,
        nodes: structuredClone(this.nodes), markerSlots: structuredClone(this.markerSlots),
        savedAtFrame: this.frameIndex, savedRevision: this.revision
      });
      while (this.mapMemory.size > this.maxRememberedMaps) this.mapMemory.delete(this.mapMemory.keys().next().value);
    }
    return { observation, ...temporal };
  }
}
