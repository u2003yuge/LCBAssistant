#!/usr/bin/env node
import { resolve } from "node:path";
import { processAsset } from "./process-asset-outline.mjs";

const root = resolve(import.meta.dirname, "..");
const source = resolve(root, "assets/operators/warfarin_holiday/relax.webm");
const output = resolve(root, "outputs/task236-warfarin/relax-253-coherent-motion-consensus.webm");

await processAsset(source, output, {
  radius: 8,
  crf: 20,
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
  temporalMaskMode: "motion-gated-median",
  temporalMaskOptions: {
    backgroundThreshold: 16,
    foregroundThreshold: 250,
    motionRadius: 2,
    maxMotionPixels: 1,
    minimumPresence: 3,
    coherentMotionOnly: true,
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
  interiorHoleTemporalMode: "motion-gated-median",
  interiorHoleTemporalOptions: {
    backgroundThreshold: 16,
    foregroundThreshold: 250,
    motionRadius: 3,
    maxMotionPixels: 1,
    minimumPresence: 3,
    coherentMotionOnly: true,
  },
  interiorHoleRadius: 8,
  interiorHoleDrawOptions: {
    closeRegionGaps: true,
    opaqueAlphaGuard: 250,
  },
  distanceOnly: true,
}).then((file) => console.log(file));
