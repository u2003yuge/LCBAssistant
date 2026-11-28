// A fixed model-space foot anchor avoids frame-by-frame alignment jitter.
// The regular padded video ends at y=36 in its node's local coordinate space.
export function hunterSpriteScale(asset) {
  if (Number.isFinite(asset?.spriteScale) && asset.spriteScale > 0) return asset.spriteScale;
  return asset?.outlineProcessed ? .84 : 1;
}
export function hunterGroundOffset(definition, asset, { bottom = 36, displayScale } = {}) {
  const anchor = asset?.groundAnchor || definition?.groundAnchor;
  if (!anchor || ![anchor.x, anchor.y, anchor.width, anchor.height].every(Number.isFinite)
    || anchor.width <= 0 || anchor.height <= 0) return { x: 0, y: 0 };
  const modelScale = displayScale ?? hunterSpriteScale(asset);
  const scale = Math.min(160 / anchor.width, 160 / anchor.height) * modelScale;
  return {
    x: (anchor.x - anchor.width / 2) * scale,
    y: (anchor.height - anchor.y) * scale - bottom,
  };
}

const viewportCache = new WeakMap();
export function hunterViewport(definition) {
  const clips = definition?.animations;
  if (!clips) return 'x="-180" y="-180" width="360" height="360"';
  if (viewportCache.has(clips)) return viewportCache.get(clips);
  let radius = 180;
  for (const clip of Object.values(clips)) {
    const scale = hunterSpriteScale(clip);
    const offset = hunterGroundOffset(definition, clip);
    radius = Math.max(radius, 80 * scale + Math.abs(offset.x), Math.abs(36 + offset.y), Math.abs(36 + offset.y - 160 * scale));
  }
  radius = Math.ceil(radius + 4);
  const box = 'x="-' + radius + '" y="-' + radius + '" width="' + 2 * radius + '" height="' + 2 * radius + '"';
  viewportCache.set(clips, box);
  return box;
}
