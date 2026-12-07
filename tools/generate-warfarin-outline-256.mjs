#!/usr/bin/env node
import { resolve } from "node:path";
import { processAsset } from "./process-asset-outline.mjs";

const root = resolve(import.meta.dirname, "..");
const source = resolve(root, "assets/operators/warfarin_holiday/relax.webm");
const output = resolve(root, "outputs/task236-warfarin/relax-256-loop-motion-consensus.webm");

await processAsset(source, output, {
  radius: 8,
  crf: 18,
  alphaCutoff: 225,
  alphaCutoffMode: "outside-black-contour",
  seedMode: "outer-contour-boundary",
  outerContourAlphaThreshold: 250,
  darkContourOptions: {
    darkAlpha: 96,
    darkLuma: 112,
    closeGaps: true,
    includeOpaqueBarrier: true,
    darkBoundaryOnly: true,
  },
  temporalMaskMode: "motion-gated-state",
  temporalStateOptions: {
    strongAlpha: 250,
    clearAlpha: 16,
    stableFrames: 2,
  },
  preservePersistentGaps: true,
  persistentGapOptions: {
    maximumAlpha: 16,
    minimumPresence: 3,
  },
  includeTransparentHoles: true,
  interiorHoleAlphaMaximum: 16,
  interiorHoleUsePersistentMask: false,
  minimumInteriorHoleArea: 1,
  interiorHoleCloseGaps: false,
  interiorHoleTemporalMode: "motion-gated-median",
  interiorHoleTemporalOptions: {
    backgroundThreshold: 16,
    foregroundThreshold: 250,
    motionRadius: 3,
    maxMotionPixels: 8,
    minimumPresence: 3,
  },
  interiorHoleRadius: 8,
  interiorHoleDrawOptions: {
    closeRegionGaps: false,
    opaqueAlphaGuard: 250,
  },
  distanceOnly: true,
}).then((file) => console.log(file));
