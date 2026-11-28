import config from "../config/hunter-artifact-rates.json" with { type: "json" };
import { MOVEMENT_ARTIFACTS } from "./artifact-movement.mjs";

export const BEAST_ARTIFACT_IDS = Object.freeze(MOVEMENT_ARTIFACTS
  .filter((artifact) => !["m10", "m16"].includes(artifact.id)).map((artifact) => artifact.id));
export const BEAST_ARTIFACT_RARITIES = Object.freeze({ ...config.rarities });
export const DEFAULT_BEAST_ARTIFACT_WEIGHTS = Object.freeze(Object.fromEntries(
  MOVEMENT_ARTIFACTS.filter((artifact) => BEAST_ARTIFACT_IDS.includes(artifact.id)).map((artifact) => [
    artifact.id,
    config.rarityWeights[BEAST_ARTIFACT_RARITIES[artifact.id]] * (config.rangeWeightMultipliers[artifact.range] ?? 1)
  ])
));

export function beastArtifactProbabilities(weights = DEFAULT_BEAST_ARTIFACT_WEIGHTS) {
  const entries = BEAST_ARTIFACT_IDS.map((id) => {
    const value = Number(weights[id] ?? DEFAULT_BEAST_ARTIFACT_WEIGHTS[id]);
    return { id, rarity: BEAST_ARTIFACT_RARITIES[id], weight: Number.isFinite(value) ? Math.max(0, value) : 0 };
  });
  const total = entries.reduce((sum, item) => sum + item.weight, 0);
  return entries.map((entry) => ({ ...entry, probability: total > 0 ? entry.weight / total : 0 }));
}

export function rollBeastArtifact(random = Math.random, weights = DEFAULT_BEAST_ARTIFACT_WEIGHTS) {
  const entries = beastArtifactProbabilities(weights).filter((entry) => entry.weight > 0);
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0);
  if (!total) return null;
  const sample = Number(random());
  let cursor = (Number.isFinite(sample) ? Math.max(0, Math.min(1 - Number.EPSILON, sample)) : 0) * total;
  for (const entry of entries) {
    cursor -= entry.weight;
    if (cursor < 0) return entry.id;
  }
  return entries.at(-1).id;
}
