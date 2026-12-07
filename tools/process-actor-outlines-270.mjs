#!/usr/bin/env node
import { resolve } from "node:path";
import { processAsset } from "./process-asset-outline.mjs";

const root = resolve(import.meta.dirname, "..");
const assets = [
  ...["interact", "move", "relax", "sit", "sleep", "special"].map((name) => ({ group: "operators/warfarin_holiday", name })),
  ...["idle", "move", "attack", "die"].map((name) => ({ group: "enemies/proto", name })),
];

for (const asset of assets) {
  const source = resolve(root, `assets/${asset.group}/${asset.name}.webm`);
  const output = resolve(root, `assets/${asset.group}/${asset.name}_outlined_270.webm`);
  await processAsset(source, output, {
    lossless: true,
    outlineMode: "uniform-distance",
    uniformDistanceAlphaThreshold: 16,
    uniformDistanceRadius: 8,
    uniformDistanceTemporalOptions: {
      backgroundThreshold: 0,
      foregroundThreshold: 16,
      motionRadius: 2,
      maxMotionPixels: 8,
      minimumPresence: 3,
    },
    preserveAlphaAbove: 0,
    cleanupDarkFringeAlpha: 24,
    cleanupDarkFringeLuma: 96,
    transparentRgbPadding: 4,
  });
  console.log(`${asset.group}/${asset.name}: ${output}`);
}
