import config from "../config/hunter-artifact-rates.json" with { type: "json" };
import { MOVEMENT_ARTIFACTS } from "./artifact-movement.mjs";

export const BEAST_ARTIFACT_IDS = Object.freeze(MOVEMENT_ARTIFACTS
  .filter((artifact) => !["m10", "m16"].includes(artifact.id)).map((artifact) => artifact.id));
export const BEAST_FOOT = "foot";
export const BEAST_FOOT_PROBABILITY = .3;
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
  return [
    { id: BEAST_FOOT, probability: total > 0 ? BEAST_FOOT_PROBABILITY : 1 },
    ...entries.map((entry) => ({ ...entry, probability: total > 0 ? (1 - BEAST_FOOT_PROBABILITY) * entry.weight / total : 0 })),
  ];
}

export function rollBeastArtifact(random = Math.random, weights = DEFAULT_BEAST_ARTIFACT_WEIGHTS) {
  const sample = Number(random());
  let cursor = Number.isFinite(sample) ? Math.max(0, Math.min(1 - Number.EPSILON, sample)) : 0;
  const entries = beastArtifactProbabilities(weights).filter((entry) => entry.probability > 0);
  for (const entry of entries) {
    cursor -= entry.probability;
    if (cursor < 0) return entry.id;
  }
  return entries.at(-1).id;
}
