function pointDistance(first, second) {
  if (!first || !second) return Infinity;
  return Math.hypot(first.x - second.x, first.y - second.y);
}

function key(observation) {
  const player = observation?.player?.point;
  return {
    player: player ? { x: Math.round(player.x / 14), y: Math.round(player.y / 14) } : null,
    actionPoints: observation?.actionPoints?.value ?? null,
    construction: observation?.constructionCandidates?.[0]?.id ?? null,
    nodeBucket: Math.round((observation?.nodes?.length || 0) / 3),
    // A stable node count alone is insufficient: two frames can contain the
    // same number of cells but different semantics. Include the fixed-grid
    // identity/type summary so monitor mode only publishes a genuinely stable
    // map observation.
    nodeSignature: (observation?.nodes || []).map((node) => `${node.id}:${node.semanticType || node.type || "unknown"}`).sort().join("|")
  };
}

function compatible(first, second) {
  if (!first.player || !second.player) return false;
  if (pointDistance(first.player, second.player) > 1.5) return false;
  if (first.actionPoints !== null && second.actionPoints !== null && first.actionPoints !== second.actionPoints) return false;
  if (first.construction && second.construction && first.construction !== second.construction) return false;
  if (first.nodeSignature && second.nodeSignature && first.nodeSignature !== second.nodeSignature) return false;
  return Math.abs(first.nodeBucket - second.nodeBucket) <= 2;
}

// A deliberately conservative gate. It publishes a new snapshot only after the
// requested number of compatible frames; movement detection remains a later step.
export class ObservationStabilizer {
  constructor(requiredFrames = 3) { this.requiredFrames = Math.max(2, requiredFrames); this.history = []; }
  reset() { this.history = []; }
  push(observation) {
    const candidate = key(observation);
    const previous = this.history.at(-1);
    if (!previous || compatible(previous, candidate)) this.history.push(candidate);
    else this.history = [candidate];
    if (this.history.length > this.requiredFrames) this.history.shift();
    const stable = this.history.length >= this.requiredFrames;
    return { stable, received: this.history.length, required: this.requiredFrames, observation: stable ? observation : null };
  }
}
