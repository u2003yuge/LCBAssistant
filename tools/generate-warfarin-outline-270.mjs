#!/usr/bin/env node
import { resolve } from "node:path";
import { processAsset } from "./process-asset-outline.mjs";

const root = resolve(import.meta.dirname, "..");
const source = resolve(root, "assets/operators/warfarin_holiday/relax.webm");
const output = resolve(root, "outputs/task236-warfarin/relax-270-vp9-fringe-clean.webm");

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
}).then((file) => console.log(file));
