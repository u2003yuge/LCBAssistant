// A foot action may cross empty road cells before reaching its destination.
// Occupied or special intermediate nodes require a separate action.
export function kingdomPlayerMovement({ hunterId, player, kingdomNodes = [], nodes = [], edges = [], twistedLinks = [], activeLayer = "main", started = true } = {}) {
  const artifactsBlocked = started && activeLayer === "main" && ["b1", "b3"].includes(hunterId) && kingdomNodes.includes(player);
  const footOnly = artifactsBlocked && hunterId === "b1";
  if (!footOnly) return { artifactsBlocked, footOnly, allowedNodeIds: [] };
  const valid = new Map(nodes.filter((node) => node?.id && !node.disabled && !node.blocked).map((node) => [node.id, node]));
  const roads = new Map([...valid.keys()].map((id) => [id, []]));
  for (const [first, second] of edges) {
    if (!roads.has(first) || !roads.has(second)) continue;
    roads.get(first).push(second);
    roads.get(second).push(first);
  }
  const routes = new Map([[player, [player]]]);
  const queue = [player];
  const tunnelEndpoints = new Set(twistedLinks.flat());
  for (const current of queue) {
    for (const next of roads.get(current) || []) {
      if (routes.has(next)) continue;
      routes.set(next, [...routes.get(current), next]);
      const node = valid.get(next);
      if ((node.semanticType || node.type) === "empty" && !tunnelEndpoints.has(next)) queue.push(next);
    }
  }
  routes.delete(player);
  return { artifactsBlocked, footOnly, allowedNodeIds: [...routes.keys()], routes };
}
