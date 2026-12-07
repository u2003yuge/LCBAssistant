#!/usr/bin/env node
import { resolve } from "node:path";
import { processAsset } from "./process-asset-outline.mjs";

const root = resolve(import.meta.dirname, "..");
const source = resolve(root, "assets/operators/warfarin_holiday/relax.webm");
const output = resolve(root, "outputs/task236-warfarin/relax-263-tracked-small-holes.webm");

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
    hollowDarkContour: true,
    hollowDarkContourRadius: 5,
    hollowDarkContourMinimumTransparent: 12,
    hollowDarkContourAlphaMaximum: 225,
  },
  temporalMaskMode: "motion-gated-state",
  temporalStateOptions: { strongAlpha: 250, clearAlpha: 16, stableFrames: 2 },
  preservePersistentGaps: true,
  persistentGapOptions: { maximumAlpha: 16, minimumPresence: 3 },
  includeTransparentHoles: true,
  interiorHoleAlphaMaximum: 225,
  interiorHoleUsePersistentMask: false,
  minimumInteriorHoleArea: 1,
  interiorHoleCloseGaps: false,
  interiorHoleComponentStateOptions: {
    enabled: true,
    maximumArea: 96,
    stableFrames: 2,
    maximumDisplacement: 3,
    maximumMissingFrames: 1,
  },
  interiorHoleTemporalMode: "motion-gated-median",
  interiorHoleTemporalOptions: {
    backgroundThreshold: 225,
    foregroundThreshold: 250,
    motionRadius: 1,
    maxMotionPixels: 4,
    minimumPresence: 2,
    coherentMotionOnly: true,
  },
  interiorHoleRadius: 8,
  interiorHoleDrawOptions: { closeRegionGaps: false, opaqueAlphaGuard: 250 },
  distanceOnly: true,
}).then((file) => console.log(file));
