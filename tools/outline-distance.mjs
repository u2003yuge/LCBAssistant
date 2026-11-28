function edt1d(input, length, output, vertices, boundaries) {
  let firstFinite = -1;
  for (let i = 0; i < length; i += 1) {
    if (Number.isFinite(input[i])) { firstFinite = i; break; }
  }
  if (firstFinite < 0) {
    output.fill(Infinity, 0, length);
    return;
  }

  let k = 0;
  vertices[0] = firstFinite;
  boundaries[0] = -Infinity;
  boundaries[1] = Infinity;
  for (let q = firstFinite + 1; q < length; q += 1) {
    if (!Number.isFinite(input[q])) continue;
    let intersection = ((input[q] + q * q) - (input[vertices[k]] + vertices[k] * vertices[k])) / (2 * q - 2 * vertices[k]);
    while (intersection <= boundaries[k]) {
      k -= 1;
      intersection = ((input[q] + q * q) - (input[vertices[k]] + vertices[k] * vertices[k])) / (2 * q - 2 * vertices[k]);
    }
    k += 1;
    vertices[k] = q;
    boundaries[k] = intersection;
    boundaries[k + 1] = Infinity;
  }

  k = 0;
  for (let q = 0; q < length; q += 1) {
    while (boundaries[k + 1] < q) k += 1;
    const delta = q - vertices[k];
    output[q] = delta * delta + input[vertices[k]];
  }
}

export function opaqueMaskFromRgba(rgba, width, height, threshold = 250) {
  if (rgba.length !== width * height * 4) throw new Error("RGBA 像素数据长度无效。");
  const mask = new Uint8Array(width * height);
  for (let pixel = 0, alpha = 3; pixel < mask.length; pixel += 1, alpha += 4) {
    mask[pixel] = rgba[alpha] > threshold ? 1 : 0;
  }
  return mask;
}

/**
 * Extends a hard-alpha silhouette through a short, connected translucent rim.
 * Detached light/sparkle components are excluded unless they touch the solid
 * subject, and the distance cap prevents a faint alpha halo from becoming part
 * of the outline seed.
 */
export function connectedAlphaSupportMaskFromRgba(rgba, width, height, options = {}) {
  const size = width * height;
  if (rgba.length !== size * 4) throw new Error("RGBA 像素数据长度无效。");
  const lowThreshold = Math.max(0, Math.min(254, Math.floor(Number(options.lowThreshold ?? 32))));
  const highThreshold = Math.max(lowThreshold + 1, Math.min(255, Math.floor(Number(options.highThreshold ?? 250))));
  const maxWeakDistance = Math.max(0, Math.min(64, Math.floor(Number(options.maxWeakDistance ?? 16))));
  const fourConnected = options.connectivity === 4;
  const seedMask = options.seedMask;
  if (seedMask != null && seedMask.length !== size) throw new Error("半透明支撑 mask 尺寸不匹配。");
  const support = new Uint8Array(size);
  const queue = new Uint32Array(size);
  let tail = 0;
  for (let pixel = 0, alpha = 3; pixel < size; pixel += 1, alpha += 4) {
    if (seedMask ? !seedMask[pixel] : rgba[alpha] <= highThreshold) continue;
    support[pixel] = 1;
    queue[tail++] = pixel;
  }
  if (!tail || maxWeakDistance === 0) return support;

  const distance = new Uint8Array(size);
  let head = 0;
  while (head < tail) {
    const pixel = queue[head++];
    const depth = distance[pixel];
    if (depth >= maxWeakDistance) continue;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    for (let dy = -1; dy <= 1; dy += 1) {
      const ny = y + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = -1; dx <= 1; dx += 1) {
        if ((dx === 0 && dy === 0) || (fourConnected && dx !== 0 && dy !== 0)) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= width) continue;
        const neighbor = ny * width + nx;
        if (support[neighbor] || rgba[neighbor * 4 + 3] <= lowThreshold) continue;
        support[neighbor] = 1;
        distance[neighbor] = depth + 1;
        queue[tail++] = neighbor;
      }
    }
  }
  return support;
}

export function removeSmallMaskComponents(mask, width, height, minimumArea = 1) {
  const size = width * height;
  const areaThreshold = Math.max(1, Math.floor(Number(minimumArea) || 1));
  if (mask.length !== size) throw new Error("连通区域过滤 mask 尺寸不匹配。");
  if (areaThreshold <= 1) return mask;
  const visited = new Uint8Array(size);
  const queue = new Uint32Array(size);
  for (let pixel = 0; pixel < size; pixel += 1) {
    if (!mask[pixel] || visited[pixel]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = pixel;
    visited[pixel] = 1;
    while (head < tail) {
      const current = queue[head++];
      const x = current % width;
      const y = Math.floor(current / width);
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const neighbor = ny * width + nx;
          if (!mask[neighbor] || visited[neighbor]) continue;
          visited[neighbor] = 1;
          queue[tail++] = neighbor;
        }
      }
    }
    if (tail < areaThreshold) {
      for (let index = 0; index < tail; index += 1) mask[queue[index]] = 0;
    }
  }
  return mask;
}

/**
 * Hysteresis segmentation for lossy alpha edges. Strong opaque pixels seed a
 * flood fill through adjacent weak-alpha pixels, so small alpha fluctuations
 * around the strong threshold do not create or remove isolated contour bits.
 */
export function alphaHysteresisMaskFromRgba(rgba, width, height, options = {}) {
  const size = width * height;
  if (rgba.length !== size * 4) throw new Error("RGBA 像素数据长度无效。");
  const lowThreshold = Number(options.lowThreshold ?? DEFAULT_ALPHA_HYSTERESIS_LOW);
  const highThreshold = Number(options.highThreshold ?? DEFAULT_ALPHA_HYSTERESIS_HIGH);
  const weakLumaMax = options.weakLumaMax == null ? null : Number(options.weakLumaMax);
  if (!Number.isInteger(lowThreshold) || !Number.isInteger(highThreshold)
    || lowThreshold < 0 || highThreshold > 255 || lowThreshold >= highThreshold) {
    throw new RangeError("Alpha 滞回阈值必须是 0–255 内的整数，且低阈值小于高阈值。");
  }
  if (weakLumaMax != null && (!Number.isFinite(weakLumaMax) || weakLumaMax < 0 || weakLumaMax > 255)) {
    throw new RangeError("弱 Alpha 轮廓亮度阈值必须是 0–255。");
  }
  const result = new Uint8Array(size);
  const queue = new Uint32Array(size);
  let tail = 0;
  for (let pixel = 0, alpha = 3; pixel < size; pixel += 1, alpha += 4) {
    if (rgba[alpha] <= highThreshold) continue;
    result[pixel] = 1;
    queue[tail++] = pixel;
  }
  if (!tail) return result;

  const fourConnected = options.connectivity === 4;
  for (let head = 0; head < tail; head += 1) {
    const pixel = queue[head];
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    for (let dy = -1; dy <= 1; dy += 1) {
      const ny = y + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = -1; dx <= 1; dx += 1) {
        if ((dx === 0 && dy === 0) || (fourConnected && dx !== 0 && dy !== 0)) continue;
        const nx = x + dx;
        if (nx < 0 || nx >= width) continue;
        const neighbor = ny * width + nx;
        if (result[neighbor] || rgba[neighbor * 4 + 3] <= lowThreshold) continue;
        if (weakLumaMax != null) {
          const offset = neighbor * 4;
          const luma = rgba[offset] * 0.2126 + rgba[offset + 1] * 0.7152 + rgba[offset + 2] * 0.0722;
          if (luma > weakLumaMax) continue;
        }
        result[neighbor] = 1;
        queue[tail++] = neighbor;
      }
    }
  }
  return result;
}

export function persistentTransparentMaskFromAlpha(alphaFrames, width, height, options = {}) {
  const size = width * height;
  if (!Array.isArray(alphaFrames) || !alphaFrames.length || alphaFrames.some((frame) => frame.length !== size)) {
    throw new Error("持续透明区域输入尺寸不匹配。");
  }
  const maximumAlpha = Math.max(0, Math.min(254, Math.floor(Number(options.maximumAlpha ?? 16))));
  const minimumPresence = Math.max(1, Math.min(alphaFrames.length, Math.floor(Number(options.minimumPresence ?? Math.ceil(alphaFrames.length / 2)))));
  const mask = new Uint8Array(size);
  for (let pixel = 0; pixel < size; pixel += 1) {
    let transparentCount = 0;
    for (const frame of alphaFrames) {
      if (frame[pixel] <= maximumAlpha) transparentCount += 1;
    }
    mask[pixel] = transparentCount >= minimumPresence ? 1 : 0;
  }
  return mask;
}

/**
 * Extract only the exterior-facing boundary of the opaque subject. Strong
 * alpha and the dark outer contour form a barrier; a four-connected flood
 * from the canvas exterior prevents interior details from becoming outline
 * seeds. Optional persistent transparent holes add their inward-facing edge.
 */
export function outerContourBoundaryMaskFromRgba(rgba, width, height, options = {}) {
  const size = width * height;
  if (rgba.length !== size * 4) throw new Error("RGBA 像素数据长度无效。");
  const alphaThreshold = Math.max(0, Math.min(254, Math.floor(Number(options.alphaThreshold ?? 250))));
  const darkAlpha = Math.max(1, Math.min(255, Math.floor(Number(options.darkAlpha ?? 128))));
  const darkLuma = Math.max(0, Math.min(255, Number(options.darkLuma ?? 92)));
  const exteriorBoundaryOutput = options.exteriorBoundaryOutput;
  const exteriorRegionOutput = options.exteriorRegionOutput;
  const interiorBoundaryOutput = options.interiorBoundaryOutput;
  const interiorHoleOutput = options.interiorHoleOutput;
  for (const output of [exteriorBoundaryOutput, exteriorRegionOutput, interiorBoundaryOutput, interiorHoleOutput]) {
    if (output && output.length !== size) throw new Error("内外轮廓输出 mask 尺寸不匹配。");
    output?.fill(0);
  }
  const rawBarrier = new Uint8Array(size);
  const darkContour = new Uint8Array(size);
  const outside = new Uint8Array(size);
  const queue = new Uint32Array(size);
  for (let pixel = 0, offset = 0; pixel < size; pixel += 1, offset += 4) {
    const luma = rgba[offset] * 0.2126 + rgba[offset + 1] * 0.7152 + rgba[offset + 2] * 0.0722;
    darkContour[pixel] = rgba[offset + 3] >= darkAlpha && luma <= darkLuma ? 1 : 0;
    rawBarrier[pixel] = (options.includeOpaqueBarrier !== false && rgba[offset + 3] > alphaThreshold)
      || darkContour[pixel] ? 1 : 0;
  }
  // A one-pixel break in a dark outer contour lets the exterior flood enter
  // the subject, where every nearby opaque detail can be mistaken for a new
  // exterior edge (the cuff "white ball" artifact). Close only that smallest
  // gap before flooding; do not blur or temporally average the contour.
  const barrier = options.closeGaps === false ? rawBarrier : closeMaskGaps3x3(rawBarrier, width, height);
  if (options.persistentGapMask) {
    if (options.persistentGapMask.length !== size) throw new Error("持续透明区域 mask 尺寸不匹配。");
    const gapAlphaMaximum = Math.max(0, Math.min(254, Math.floor(Number(options.gapAlphaMaximum ?? 16))));
    for (let pixel = 0, alpha = 3; pixel < size; pixel += 1, alpha += 4) {
      if (options.persistentGapMask[pixel] && rgba[alpha] <= gapAlphaMaximum) barrier[pixel] = 0;
    }
  }
  let head = 0;
  let tail = 0;
  const enqueue = (pixel) => {
    if (outside[pixel] || barrier[pixel]) return;
    outside[pixel] = 1;
    queue[tail++] = pixel;
  };
  for (let x = 0; x < width; x += 1) {
    enqueue(x);
    enqueue((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    enqueue(y * width);
    enqueue(y * width + width - 1);
  }
  while (head < tail) {
    const pixel = queue[head++];
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    if (x > 0) enqueue(pixel - 1);
    if (x + 1 < width) enqueue(pixel + 1);
    if (y > 0) enqueue(pixel - width);
    if (y + 1 < height) enqueue(pixel + width);
  }
  if (exteriorRegionOutput) exteriorRegionOutput.set(outside);
  const interiorHole = new Uint8Array(size);
  if (options.includeTransparentHoles === true) {
    let holeOutside = outside;
    let holeBarrier = barrier;
    if (options.interiorHoleCloseGaps === false) {
      holeBarrier = rawBarrier;
      holeOutside = new Uint8Array(size);
      head = 0;
      tail = 0;
      const enqueueHoleOutside = (pixel) => {
        if (holeOutside[pixel] || holeBarrier[pixel]) return;
        holeOutside[pixel] = 1;
        queue[tail++] = pixel;
      };
      for (let x = 0; x < width; x += 1) {
        enqueueHoleOutside(x);
        enqueueHoleOutside((height - 1) * width + x);
      }
      for (let y = 1; y < height - 1; y += 1) {
        enqueueHoleOutside(y * width);
        enqueueHoleOutside(y * width + width - 1);
      }
      while (head < tail) {
        const pixel = queue[head++];
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        if (x > 0) enqueueHoleOutside(pixel - 1);
        if (x + 1 < width) enqueueHoleOutside(pixel + 1);
        if (y > 0) enqueueHoleOutside(pixel - width);
        if (y + 1 < height) enqueueHoleOutside(pixel + width);
      }
    }
    const maximumAlpha = Math.max(0, Math.min(254, Math.floor(Number(options.interiorHoleAlphaMaximum ?? 16))));
    const persistentMask = options.interiorHoleUsePersistentMask === false ? null : options.persistentGapMask;
    for (let pixel = 0, alpha = 3; pixel < size; pixel += 1, alpha += 4) {
      if (holeOutside[pixel] || holeBarrier[pixel] || rgba[alpha] > maximumAlpha) continue;
      if (persistentMask && !persistentMask[pixel]) continue;
      interiorHole[pixel] = 1;
    }
    const minimumArea = Math.max(1, Math.floor(Number(options.minimumInteriorHoleArea ?? 1)));
    if (minimumArea > 1) {
      const visited = new Uint8Array(size);
      for (let pixel = 0; pixel < size; pixel += 1) {
        if (!interiorHole[pixel] || visited[pixel]) continue;
        head = 0;
        tail = 0;
        queue[tail++] = pixel;
        visited[pixel] = 1;
        while (head < tail) {
          const current = queue[head++];
          const x = current % width;
          const y = Math.floor(current / width);
          // Exterior flood fill uses 4-connectivity, so use its complementary
          // 8-connectivity here. Diagonally touching parts of one enclosed
          // cavity must not be split into tiny components and discarded.
          for (let dy = -1; dy <= 1; dy += 1) {
            const neighborY = y + dy;
            if (neighborY < 0 || neighborY >= height) continue;
            for (let dx = -1; dx <= 1; dx += 1) {
              if (dx === 0 && dy === 0) continue;
              const neighborX = x + dx;
              if (neighborX < 0 || neighborX >= width) continue;
              const neighbor = neighborY * width + neighborX;
              if (!interiorHole[neighbor] || visited[neighbor]) continue;
              visited[neighbor] = 1;
              queue[tail++] = neighbor;
            }
          }
        }
        if (tail < minimumArea) {
          for (let index = 0; index < tail; index += 1) interiorHole[queue[index]] = 0;
        }
      }
    }
    if (interiorHoleOutput) interiorHoleOutput.set(interiorHole);
  }
  // A dark contour can be a real outer edge or merely an internal dark
  // detail. When requested, require a sufficiently wide ring of pixels that
  // is connected to the canvas exterior before accepting that dark component
  // as a hollow/outer contour. This is deliberately local: it does not lock
  // a coordinate or smooth the animation across frames.
  let hollowDarkContour = darkContour;
  if (options.hollowDarkContour === true) {
    const ringRadius = Math.max(1, Math.min(32, Math.floor(Number(options.hollowDarkContourRadius ?? 4))));
    const minimumTransparent = Math.max(1, Math.floor(Number(options.hollowDarkContourMinimumTransparent ?? Math.max(3, ringRadius * 2))));
    const transparentAlphaMaximum = Math.max(0, Math.min(254, Math.floor(Number(options.hollowDarkContourAlphaMaximum ?? 225))));
    const ringRadiusSquared = ringRadius * ringRadius;
    const innerRadius = Math.max(1, ringRadius - 2);
    const innerRadiusSquared = innerRadius * innerRadius;
    hollowDarkContour = new Uint8Array(size);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const pixel = y * width + x;
        if (!darkContour[pixel]) continue;
        let transparentSupport = 0;
        for (let dy = -ringRadius; dy <= ringRadius; dy += 1) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -ringRadius; dx <= ringRadius; dx += 1) {
            const squared = dx * dx + dy * dy;
            if (squared < innerRadiusSquared || squared > ringRadiusSquared) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            const neighbor = ny * width + nx;
            const alpha = rgba[neighbor * 4 + 3];
            if (alpha <= transparentAlphaMaximum && (outside[neighbor] || interiorHole[neighbor])) transparentSupport += 1;
          }
        }
        if (transparentSupport >= minimumTransparent) hollowDarkContour[pixel] = 1;
      }
    }
  }
  const boundary = new Uint8Array(size);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      const exteriorSeed = options.darkBoundaryOnly === true ? hollowDarkContour[pixel] : barrier[pixel];
      const holeSeed = options.includeTransparentHoles === true
        && (options.interiorHoleCloseGaps === false ? rawBarrier[pixel] : barrier[pixel]);
      if (!exteriorSeed && !holeSeed) continue;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        if (exteriorSeed) {
          boundary[pixel] = 1;
          if (exteriorBoundaryOutput) exteriorBoundaryOutput[pixel] = 1;
        }
        continue;
      }
      let touchesExterior = false;
      let touchesHole = false;
      for (let dy = -1; dy <= 1 && !(touchesExterior && touchesHole); dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const neighbor = (y + dy) * width + x + dx;
          if (exteriorSeed && outside[neighbor]) touchesExterior = true;
          if (holeSeed && interiorHole[neighbor]) touchesHole = true;
        }
      }
      if ((exteriorSeed && touchesExterior) || (holeSeed && touchesHole)) boundary[pixel] = 1;
      if (exteriorBoundaryOutput && exteriorSeed && touchesExterior) exteriorBoundaryOutput[pixel] = 1;
      if (interiorBoundaryOutput && holeSeed && touchesHole) interiorBoundaryOutput[pixel] = 1;
    }
  }
  return boundary;
}

function closeMaskGaps3x3(mask, width, height) {
  const dilated = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!mask[y * width + x]) continue;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          if (nx >= 0 && nx < width) dilated[ny * width + nx] = 1;
        }
      }
    }
  }
  const closed = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let completeNeighborhood = true;
      for (let dy = -1; dy <= 1 && completeNeighborhood; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          if (!dilated[ny * width + nx]) { completeNeighborhood = false; break; }
        }
      }
      closed[y * width + x] = completeNeighborhood ? 1 : 0;
    }
  }
  return closed;
}

export function clearAlphaAtOrBelow(rgba, threshold) {
  if (rgba.length % 4 !== 0) throw new Error("RGBA 像素数据长度无效。");
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 255) {
    throw new RangeError("Alpha 清理阈值必须是 0–255 的整数。");
  }
  let cleared = 0;
  for (let offset = 0; offset < rgba.length; offset += 4) {
    if (rgba[offset + 3] > threshold) continue;
    rgba[offset] = 0;
    rgba[offset + 1] = 0;
    rgba[offset + 2] = 0;
    rgba[offset + 3] = 0;
    cleared += 1;
  }
  return cleared;
}

/**
 * Remove low-alpha compression leakage outside a character's dark contour.
 * The contour is treated as a barrier while transparent exterior pixels are
 * flood-filled from the canvas edges; enclosed source pixels are preserved.
 */
export function clearAlphaOutsideDarkContour(rgba, width, height, threshold, options = {}) {
  if (rgba.length !== width * height * 4) throw new Error("RGBA 像素数据长度无效。");
  if (!Number.isInteger(threshold) || threshold < 0 || threshold > 255) {
    throw new RangeError("Alpha 清理阈值必须是 0–255 的整数。");
  }
  const darkAlpha = Math.max(1, Math.min(255, Math.floor(Number(options.darkAlpha ?? Math.min(160, threshold)))));
  const darkLuma = Math.max(0, Math.min(255, Number(options.darkLuma ?? 84)));
  const size = width * height;
  const outside = new Uint8Array(size);
  const queue = new Uint32Array(size);
  let head = 0;
  let tail = 0;
  const isBarrier = (pixel) => {
    const offset = pixel * 4;
    if (rgba[offset + 3] > threshold) return true;
    if (rgba[offset + 3] < darkAlpha) return false;
    return (rgba[offset] * 0.2126 + rgba[offset + 1] * 0.7152 + rgba[offset + 2] * 0.0722) <= darkLuma;
  };
  const enqueue = (pixel) => {
    if (outside[pixel] || isBarrier(pixel)) return;
    outside[pixel] = 1;
    queue[tail++] = pixel;
  };
  for (let x = 0; x < width; x += 1) {
    enqueue(x);
    enqueue((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    enqueue(y * width);
    enqueue(y * width + width - 1);
  }
  while (head < tail) {
    const pixel = queue[head++];
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    if (x > 0) enqueue(pixel - 1);
    if (x + 1 < width) enqueue(pixel + 1);
    if (y > 0) enqueue(pixel - width);
    if (y + 1 < height) enqueue(pixel + width);
  }
  let cleared = 0;
  for (let pixel = 0, offset = 0; pixel < size; pixel += 1, offset += 4) {
    if (!outside[pixel] || rgba[offset + 3] === 0 || rgba[offset + 3] > threshold) continue;
    rgba[offset] = 0;
    rgba[offset + 1] = 0;
    rgba[offset + 2] = 0;
    rgba[offset + 3] = 0;
    cleared += 1;
  }
  return { cleared, enclosed: size - tail };
}

/**
 * Clear all pixels outside a closed dark outer stroke. If the stroke is too
 * open and the flood escapes into substantial opaque content, fall back to
 * the conservative alpha-plus-dark-contour cleanup instead of damaging the
 * subject.
 */
export function clearAlphaOutsideBlackContour(rgba, width, height, threshold, options = {}) {
  if (rgba.length !== width * height * 4) throw new Error("RGBA 像素数据长度无效。");
  const size = width * height;
  const darkAlpha = Math.max(1, Math.min(255, Math.floor(Number(options.darkAlpha ?? 96))));
  const darkLuma = Math.max(0, Math.min(255, Number(options.darkLuma ?? 112)));
  const foregroundAlpha = Math.max(1, Math.min(255, Math.floor(Number(options.foregroundAlpha ?? threshold ?? 225))));
  const dark = new Uint8Array(size);
  for (let pixel = 0, offset = 0; pixel < size; pixel += 1, offset += 4) {
    const luma = rgba[offset] * 0.2126 + rgba[offset + 1] * 0.7152 + rgba[offset + 2] * 0.0722;
    dark[pixel] = rgba[offset + 3] >= darkAlpha && luma <= darkLuma ? 1 : 0;
  }
  const barrier = options.closeGaps === false ? dark : closeMaskGaps3x3(dark, width, height);
  const outside = new Uint8Array(size);
  const queue = new Uint32Array(size);
  let head = 0;
  let tail = 0;
  const enqueue = (pixel) => {
    if (outside[pixel] || barrier[pixel]) return;
    outside[pixel] = 1;
    queue[tail++] = pixel;
  };
  for (let x = 0; x < width; x += 1) {
    enqueue(x);
    enqueue((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    enqueue(y * width);
    enqueue(y * width + width - 1);
  }
  while (head < tail) {
    const pixel = queue[head++];
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    if (x > 0) enqueue(pixel - 1);
    if (x + 1 < width) enqueue(pixel + 1);
    if (y > 0) enqueue(pixel - width);
    if (y + 1 < height) enqueue(pixel + width);
  }
  let strongPixels = 0;
  let outsideStrongPixels = 0;
  for (let pixel = 0, offset = 3; pixel < size; pixel += 1, offset += 4) {
    if (rgba[offset] < foregroundAlpha) continue;
    strongPixels += 1;
    if (outside[pixel]) outsideStrongPixels += 1;
  }
  const leakLimit = Math.max(2, Math.floor(strongPixels * Number(options.maxLeakRatio ?? 0.005)));
  if (outsideStrongPixels > leakLimit) {
    return {
      ...clearAlphaOutsideDarkContour(rgba, width, height, threshold, { darkAlpha, darkLuma }),
      method: "fallback-alpha-barrier",
      outsideStrongPixels,
      leakLimit,
    };
  }
  let cleared = 0;
  for (let pixel = 0, offset = 0; pixel < size; pixel += 1, offset += 4) {
    if (!outside[pixel] || rgba[offset + 3] === 0) continue;
    rgba[offset] = 0;
    rgba[offset + 1] = 0;
    rgba[offset + 2] = 0;
    rgba[offset + 3] = 0;
    cleared += 1;
  }
  return { cleared, enclosed: size - tail, method: "black-contour", outsideStrongPixels, leakLimit };
}

/**
 * Collapse the lossy WebM alpha fringe into one stable coverage value.
 * This is intentionally value-based and frame-wide: no coordinates or actor
 * specific regions are involved. Pixels outside the band remain untouched.
 */
export function normalizeAlphaBand(rgba, lower, upper, value) {
  if (rgba.length % 4 !== 0) throw new Error("RGBA 像素数据长度无效。");
  const low = Number(lower); const high = Number(upper); const target = Number(value);
  if (![low, high, target].every(Number.isFinite) || ![low, high, target].every(Number.isInteger)
    || low < 0 || high > 255 || low > high || target < low || target > high) {
    throw new RangeError("Alpha 稳定带必须是 0–255 内的整数范围。");
  }
  let normalized = 0;
  for (let offset = 3; offset < rgba.length; offset += 4) {
    if (rgba[offset] < low || rgba[offset] > high || rgba[offset] === target) continue;
    rgba[offset] = target;
    normalized += 1;
  }
  return normalized;
}

export function majorityMask(previous, current, next) {
  const result = new Uint8Array(current.length);
  for (let i = 0; i < result.length; i += 1) result[i] = previous[i] + current[i] + next[i] >= 2 ? 1 : 0;
  return result;
}

export function endpointConsensusMask(previous, current, next) {
  if (previous.length !== current.length || current.length !== next.length) throw new Error("时域描边 mask 尺寸不匹配。");
  const result = new Uint8Array(current.length);
  for (let i = 0; i < result.length; i += 1) {
    result[i] = previous[i] === next[i] ? previous[i] : current[i];
  }
  return result;
}

/**
 * Five-sample endpoint consensus. A transient one- or two-frame seed change
 * is rejected only when both temporal sides agree; otherwise the center frame
 * is retained so a moving contour is never delayed by the filter.
 */
export function endpointConsensusWindowMask(frames) {
  if (!Array.isArray(frames) || frames.length < 3 || frames.length % 2 === 0
    || frames.some((frame) => !(frame instanceof Uint8Array) || frame.length !== frames[0].length)) {
    throw new Error("五帧端点共识输入尺寸不匹配。");
  }
  const centerIndex = Math.floor(frames.length / 2);
  const result = new Uint8Array(frames[centerIndex].length);
  for (let pixel = 0; pixel < result.length; pixel += 1) {
    let agree = true;
    const endpoint = frames[0][pixel];
    for (let frame = 1; frame < frames.length; frame += 1) {
      if (frame === centerIndex) continue;
      if (frames[frame][pixel] !== endpoint) { agree = false; break; }
    }
    result[pixel] = agree ? endpoint : frames[centerIndex][pixel];
  }
  return result;
}

/**
 * Median-filter alpha only where high-confidence foreground/background
 * occupancy is locally unchanged. Pixels on a moving silhouette keep the
 * current frame, so the filter cannot drag an old contour into a new pose.
 */
export function applyMotionGatedAlphaMedian(alphaFrames, currentRgba, width, height, options = {}) {
  const size = width * height;
  if (!Array.isArray(alphaFrames) || alphaFrames.length < 3 || alphaFrames.length > 9 || alphaFrames.length % 2 === 0
    || alphaFrames.some((frame) => frame.length !== size) || currentRgba.length !== size * 4) {
    throw new Error("时域 Alpha 输入尺寸不匹配。");
  }
  const centerIndex = Math.floor(alphaFrames.length / 2);
  const centerAlpha = alphaFrames[centerIndex];
  const backgroundThreshold = Math.max(0, Math.min(254, Number(options.backgroundThreshold ?? 16)));
  const foregroundThreshold = Math.max(1, Math.min(255, Number(options.foregroundThreshold ?? 250)));
  if (backgroundThreshold >= foregroundThreshold) throw new RangeError("运动检测的透明与不透明置信区间无效。");
  const alphaBand = options.alphaBand;
  const maxTemporalRange = options.maxTemporalRange == null
    ? Infinity
    : Math.max(0, Math.min(255, Number(options.maxTemporalRange)));
  if (alphaBand != null && (!Array.isArray(alphaBand) || alphaBand.length !== 2
    || !alphaBand.every((value) => Number.isFinite(value) && value >= 0 && value <= 255)
    || alphaBand[0] > alphaBand[1])) {
    throw new RangeError("Alpha 时域稳定范围必须是有效的 [最小值, 最大值]。");
  }
  // A zero-radius guard is useful for experiments: only the pixel with
  // high-confidence silhouette motion is exempt from temporal consensus.
  // Treat zero as an intentional value rather than falling back to radius 3.
  const radius = Math.max(0, Math.min(16, Math.floor(Number(options.motionRadius ?? 3))));
  const maxMotionPixels = Math.max(0, Math.floor(Number(options.maxMotionPixels ?? 1)));
  const integralWidth = width + 1;
  const motionIntegral = new Uint32Array(integralWidth * (height + 1));
  const classes = new Int8Array(alphaFrames.length);
  const sampleValues = new Uint8Array(alphaFrames.length);
  const classify = (alpha) => alpha <= backgroundThreshold ? 0 : alpha >= foregroundThreshold ? 1 : -1;

  for (let y = 0; y < height; y += 1) {
    let rowMotion = 0;
    const rowOffset = y * width;
    const integralRow = (y + 1) * integralWidth;
    const previousIntegralRow = y * integralWidth;
    for (let x = 0; x < width; x += 1) {
      const pixel = rowOffset + x;
      for (let frame = 0; frame < alphaFrames.length; frame += 1) classes[frame] = classify(alphaFrames[frame][pixel]);
      let moving = false;
      for (let frame = 1; frame < classes.length; frame += 1) {
        if (classes[frame - 1] >= 0 && classes[frame] >= 0 && classes[frame - 1] !== classes[frame]) {
          moving = true;
          break;
        }
      }
      rowMotion += moving ? 1 : 0;
      motionIntegral[integralRow + x + 1] = motionIntegral[previousIntegralRow + x + 1] + rowMotion;
    }
  }

  let stabilizedPixels = 0;
  let motionGuardedPixels = 0;
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width, x + radius + 1);
      const topLeft = y0 * integralWidth + x0;
      const topRight = y0 * integralWidth + x1;
      const bottomLeft = y1 * integralWidth + x0;
      const bottomRight = y1 * integralWidth + x1;
      const motionPixels = motionIntegral[bottomRight] - motionIntegral[topRight]
        - motionIntegral[bottomLeft] + motionIntegral[topLeft];
      const pixel = y * width + x;
      const currentClass = classify(centerAlpha[pixel]);
      const beforeClass = classify(alphaFrames[centerIndex - 1][pixel]);
      const afterClass = classify(alphaFrames[centerIndex + 1][pixel]);
      const centerMoving = (beforeClass >= 0 && currentClass >= 0 && beforeClass !== currentClass)
        || (currentClass >= 0 && afterClass >= 0 && currentClass !== afterClass);
      const targetOffset = pixel * 4 + 3;
      if ((options.coherentMotionOnly !== true && centerMoving) || motionPixels > maxMotionPixels) {
        currentRgba[targetOffset] = centerAlpha[pixel];
        motionGuardedPixels += 1;
        continue;
      }
      let minimumAlpha = 255;
      let maximumAlpha = 0;
      for (let frame = 0; frame < alphaFrames.length; frame += 1) {
        const value = alphaFrames[frame][pixel];
        sampleValues[frame] = value;
        minimumAlpha = Math.min(minimumAlpha, value);
        maximumAlpha = Math.max(maximumAlpha, value);
      }
      if ((alphaBand && (centerAlpha[pixel] < alphaBand[0] || centerAlpha[pixel] > alphaBand[1]))
        || maximumAlpha - minimumAlpha > maxTemporalRange) {
        currentRgba[targetOffset] = centerAlpha[pixel];
        motionGuardedPixels += 1;
        continue;
      }
      for (let i = 1; i < sampleValues.length; i += 1) {
        const value = sampleValues[i];
        let j = i - 1;
        while (j >= 0 && sampleValues[j] > value) {
          sampleValues[j + 1] = sampleValues[j];
          j -= 1;
        }
        sampleValues[j + 1] = value;
      }
      currentRgba[targetOffset] = sampleValues[centerIndex];
      stabilizedPixels += 1;
    }
  }
  return { stabilizedPixels, motionGuardedPixels };
}

function dilateSmallMaskComponents(mask, width, height, radius, maximumArea) {
  const size = width * height;
  const expanded = new Uint8Array(size);
  const visited = new Uint8Array(size);
  const queue = new Uint32Array(size);
  for (let pixel = 0; pixel < size; pixel += 1) {
    if (!mask[pixel] || visited[pixel]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = pixel;
    visited[pixel] = 1;
    while (head < tail) {
      const current = queue[head++];
      const x = current % width;
      const y = Math.floor(current / width);
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const neighbor = ny * width + nx;
          if (!mask[neighbor] || visited[neighbor]) continue;
          visited[neighbor] = 1;
          queue[tail++] = neighbor;
        }
      }
    }
    if (tail > maximumArea) continue;
    for (let index = 0; index < tail; index += 1) {
      const source = queue[index];
      const x = source % width;
      const y = Math.floor(source / width);
      for (let dy = -radius; dy <= radius; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -radius; dx <= radius; dx += 1) {
          const nx = x + dx;
          if (nx >= 0 && nx < width) expanded[ny * width + nx] = 1;
        }
      }
    }
  }
  return expanded;
}

function keepSmallMaskComponents(mask, width, height, maximumArea) {
  const size = width * height;
  const selected = new Uint8Array(size);
  const visited = new Uint8Array(size);
  const queue = new Uint32Array(size);
  for (let pixel = 0; pixel < size; pixel += 1) {
    if (!mask[pixel] || visited[pixel]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = pixel;
    visited[pixel] = 1;
    while (head < tail) {
      const current = queue[head++];
      const x = current % width;
      const y = Math.floor(current / width);
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const neighbor = ny * width + nx;
          if (!mask[neighbor] || visited[neighbor]) continue;
          visited[neighbor] = 1;
          queue[tail++] = neighbor;
        }
      }
    }
    if (tail <= maximumArea) {
      for (let index = 0; index < tail; index += 1) selected[queue[index]] = 1;
    }
  }
  return selected;
}

export function stabilizeSmallMaskComponents(mask, width, height, state, options = {}) {
  const size = width * height;
  if (mask.length !== size || (state && (state.mask.length !== size
    || state.pendingTarget.length !== size || state.pendingCount.length !== size))) {
    throw new Error("小型区域的时域状态输入尺寸不匹配。");
  }
  const maximumArea = Math.max(1, Math.floor(Number(options.maximumArea ?? 64)));
  const stableFrames = Math.max(1, Math.min(5, Math.floor(Number(options.stableFrames ?? 2))));
  const candidateMask = keepSmallMaskComponents(mask, width, height, maximumArea);
  const nextState = state || {
    mask: new Uint8Array(size),
    pendingTarget: new Uint8Array(size),
    pendingCount: new Uint8Array(size),
  };
  const previousMask = keepSmallMaskComponents(nextState.mask, width, height, maximumArea);
  const output = mask.slice();
  for (let pixel = 0; pixel < size; pixel += 1) {
    const candidate = candidateMask[pixel] ? 1 : 0;
    const current = previousMask[pixel] ? 1 : 0;
    if (mask[pixel] && !candidate) {
      nextState.mask[pixel] = 0;
      nextState.pendingTarget[pixel] = 0;
      nextState.pendingCount[pixel] = 0;
      output[pixel] = 1;
      continue;
    }
    if (candidate === current) {
      nextState.mask[pixel] = current;
      nextState.pendingTarget[pixel] = 0;
      nextState.pendingCount[pixel] = 0;
      output[pixel] = current;
      continue;
    }
    if (!candidate && !current) {
      nextState.mask[pixel] = 0;
      nextState.pendingTarget[pixel] = 0;
      nextState.pendingCount[pixel] = 0;
      output[pixel] = 0;
      continue;
    }
    const target = candidate + 1;
    if (nextState.pendingTarget[pixel] === target) {
      nextState.pendingCount[pixel] = Math.min(stableFrames, nextState.pendingCount[pixel] + 1);
    } else {
      nextState.pendingTarget[pixel] = target;
      nextState.pendingCount[pixel] = 1;
    }
    if (nextState.pendingCount[pixel] >= stableFrames) {
      nextState.mask[pixel] = candidate;
      nextState.pendingTarget[pixel] = 0;
      nextState.pendingCount[pixel] = 0;
    } else {
      nextState.mask[pixel] = current;
    }
    output[pixel] = nextState.mask[pixel];
  }
  return { mask: output, state: nextState };
}

export function stabilizeSmallHoleComponents(mask, width, height, state, options = {}) {
  const size = width * height;
  if (mask.length !== size || (state && (state.visited.length !== size || state.queue.length !== size))) {
    throw new Error("小空洞组件的时域状态输入尺寸不匹配。");
  }
  const maximumArea = Math.max(1, Math.min(size, Math.floor(Number(options.maximumArea ?? 96))));
  const stableFrames = Math.max(1, Math.min(5, Math.floor(Number(options.stableFrames ?? 2))));
  const maximumDisplacement = Math.max(0, Math.min(16, Number(options.maximumDisplacement ?? 3)));
  const maximumMissingFrames = Math.max(0, Math.min(3, Math.floor(Number(options.maximumMissingFrames ?? 1))));
  const nextState = state || {
    tracks: [],
    visited: new Uint8Array(size),
    queue: new Uint32Array(size),
  };
  nextState.visited.fill(0);
  const components = [];
  for (let pixel = 0; pixel < size; pixel += 1) {
    if (!mask[pixel] || nextState.visited[pixel]) continue;
    let head = 0;
    let tail = 0;
    nextState.queue[tail++] = pixel;
    nextState.visited[pixel] = 1;
    let sumX = 0;
    let sumY = 0;
    while (head < tail) {
      const current = nextState.queue[head++];
      const x = current % width;
      const y = Math.floor(current / width);
      sumX += x;
      sumY += y;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const neighbor = ny * width + nx;
          if (!mask[neighbor] || nextState.visited[neighbor]) continue;
          nextState.visited[neighbor] = 1;
          nextState.queue[tail++] = neighbor;
        }
      }
    }
    if (tail <= maximumArea) {
      components.push({
        pixels: Array.from(nextState.queue.subarray(0, tail)),
        area: tail,
        x: sumX / tail,
        y: sumY / tail,
      });
    }
  }

  const output = mask.slice();
  for (const component of components) for (const pixel of component.pixels) output[pixel] = 0;
  const matchedTracks = new Set();
  const currentTracks = [];
  const maxDistanceSquared = maximumDisplacement * maximumDisplacement;
  for (const component of components) {
    let bestTrack = null;
    let bestDistance = Infinity;
    for (const track of nextState.tracks) {
      if (matchedTracks.has(track) || track.missingFrames > maximumMissingFrames) continue;
      const dx = component.x - track.x;
      const dy = component.y - track.y;
      const distance = dx * dx + dy * dy;
      if (distance <= maxDistanceSquared && distance < bestDistance) {
        bestTrack = track;
        bestDistance = distance;
      }
    }
    const track = bestTrack || {
      confirmed: false,
      presenceFrames: 0,
      missingFrames: 0,
      pixels: [],
      x: component.x,
      y: component.y,
    };
    if (!bestTrack) track.presenceFrames = 0;
    track.presenceFrames += 1;
    track.missingFrames = 0;
    track.x = component.x;
    track.y = component.y;
    track.pixels = component.pixels;
    track.confirmed ||= track.presenceFrames >= stableFrames;
    if (track.confirmed) for (const pixel of component.pixels) output[pixel] = 1;
    matchedTracks.add(track);
    currentTracks.push(track);
  }

  for (const track of nextState.tracks) {
    if (matchedTracks.has(track)) continue;
    track.missingFrames += 1;
    if (track.confirmed && track.missingFrames <= maximumMissingFrames) {
      for (const pixel of track.pixels) output[pixel] = 1;
      currentTracks.push(track);
    }
  }
  nextState.tracks = currentTracks;
  return { mask: output, state: nextState };
}

export function motionGatedMaskMedian(maskFrames, alphaFrames, width, height, options = {}) {
  const size = width * height;
  if (!Array.isArray(maskFrames) || !Array.isArray(alphaFrames) || maskFrames.length !== alphaFrames.length
    || alphaFrames.length < 3 || alphaFrames.length > 9 || alphaFrames.length % 2 === 0
    || maskFrames.some((frame) => frame.length !== size) || alphaFrames.some((frame) => frame.length !== size)) {
    throw new Error("时域描边 mask/Alpha 输入尺寸不匹配。");
  }
  const centerIndex = Math.floor(alphaFrames.length / 2);
  const backgroundThreshold = Math.max(0, Math.min(254, Number(options.backgroundThreshold ?? 16)));
  const foregroundThreshold = Math.max(1, Math.min(255, Number(options.foregroundThreshold ?? 250)));
  if (backgroundThreshold >= foregroundThreshold) throw new RangeError("运动检测的透明与不透明置信区间无效。");
  const radius = Math.max(0, Math.min(16, Math.floor(Number(options.motionRadius ?? 3))));
  const maxMotionPixels = Math.max(0, Math.floor(Number(options.maxMotionPixels ?? 1)));
  const minimumPresence = Math.max(1, Math.min(maskFrames.length, Math.floor(Number(options.minimumPresence ?? (centerIndex + 1)))));
  const continuityRadius = Math.max(0, Math.min(2, Math.floor(Number(options.spatialContinuityRadius ?? 0))));
  const continuityMaximumArea = Math.max(0, Math.floor(Number(options.spatialContinuityMaximumArea ?? 0)));
  const continuityFrames = continuityRadius && continuityMaximumArea
    ? maskFrames.map((mask) => dilateSmallMaskComponents(mask, width, height, continuityRadius, continuityMaximumArea))
    : null;
  let activeBounds = null;
  if (options.cropToMaskBounds === true && !continuityFrames) {
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < height; y += 1) {
      const rowStart = y * width;
      let rowLeft = width;
      let rowRight = -1;
      for (const mask of maskFrames) {
        const row = mask.subarray(rowStart, rowStart + width);
        const first = row.indexOf(1);
        if (first < 0) continue;
        rowLeft = Math.min(rowLeft, first);
        rowRight = Math.max(rowRight, row.lastIndexOf(1));
      }
      if (rowRight < 0) continue;
      left = Math.min(left, rowLeft);
      top = Math.min(top, y);
      right = Math.max(right, rowRight);
      bottom = y;
    }
    if (bottom < 0) return { mask: new Uint8Array(size), stabilizedPixels: 0, motionGuardedPixels: 0 };
    activeBounds = { left, top, right, bottom };
  }
  const motionLeft = activeBounds ? Math.max(0, activeBounds.left - radius) : 0;
  const motionTop = activeBounds ? Math.max(0, activeBounds.top - radius) : 0;
  const motionRight = activeBounds ? Math.min(width - 1, activeBounds.right + radius) : width - 1;
  const motionBottom = activeBounds ? Math.min(height - 1, activeBounds.bottom + radius) : height - 1;
  const motionWidth = motionRight - motionLeft + 1;
  const motionHeight = motionBottom - motionTop + 1;
  const integralWidth = motionWidth + 1;
  const motionIntegral = new Uint32Array(integralWidth * (motionHeight + 1));
  const classify = (alpha) => alpha <= backgroundThreshold ? 0 : alpha >= foregroundThreshold ? 1 : -1;
  const classes = new Int8Array(alphaFrames.length);

  for (let localY = 0; localY < motionHeight; localY += 1) {
    const y = motionTop + localY;
    let rowMotion = 0;
    const rowOffset = y * width;
    const integralRow = (localY + 1) * integralWidth;
    const previousIntegralRow = localY * integralWidth;
    for (let localX = 0; localX < motionWidth; localX += 1) {
      const x = motionLeft + localX;
      const pixel = rowOffset + x;
      for (let frame = 0; frame < alphaFrames.length; frame += 1) classes[frame] = classify(alphaFrames[frame][pixel]);
      let moving = false;
      for (let frame = 1; frame < classes.length; frame += 1) {
        if (classes[frame - 1] >= 0 && classes[frame] >= 0 && classes[frame - 1] !== classes[frame]) {
          moving = true;
          break;
        }
      }
      rowMotion += moving ? 1 : 0;
      motionIntegral[integralRow + localX + 1] = motionIntegral[previousIntegralRow + localX + 1] + rowMotion;
    }
  }

  const result = new Uint8Array(size);
  let stabilizedPixels = 0;
  let motionGuardedPixels = 0;
  const outputLeft = activeBounds?.left ?? 0;
  const outputTop = activeBounds?.top ?? 0;
  const outputRight = activeBounds?.right ?? width - 1;
  const outputBottom = activeBounds?.bottom ?? height - 1;
  for (let y = outputTop; y <= outputBottom; y += 1) {
    const y0 = Math.max(0, y - radius) - motionTop;
    const y1 = Math.min(height, y + radius + 1) - motionTop;
    for (let x = outputLeft; x <= outputRight; x += 1) {
      const x0 = Math.max(0, x - radius) - motionLeft;
      const x1 = Math.min(width, x + radius + 1) - motionLeft;
      const topLeft = y0 * integralWidth + x0;
      const topRight = y0 * integralWidth + x1;
      const bottomLeft = y1 * integralWidth + x0;
      const bottomRight = y1 * integralWidth + x1;
      const motionPixels = motionIntegral[bottomRight] - motionIntegral[topRight]
        - motionIntegral[bottomLeft] + motionIntegral[topLeft];
      const pixel = y * width + x;
      if (continuityFrames) {
        let nearbyHoleFrames = 0;
        for (const mask of continuityFrames) nearbyHoleFrames += mask[pixel] ? 1 : 0;
        if (nearbyHoleFrames > 0) {
          result[pixel] = nearbyHoleFrames >= minimumPresence ? 1 : 0;
          stabilizedPixels += 1;
          continue;
        }
      }
      const before = classify(alphaFrames[centerIndex - 1][pixel]);
      const center = classify(alphaFrames[centerIndex][pixel]);
      const after = classify(alphaFrames[centerIndex + 1][pixel]);
      const centerMoving = (before >= 0 && center >= 0 && before !== center)
        || (center >= 0 && after >= 0 && center !== after);
      if ((options.coherentMotionOnly !== true && centerMoving) || motionPixels > maxMotionPixels) {
        result[pixel] = maskFrames[centerIndex][pixel] ? 1 : 0;
        motionGuardedPixels += 1;
        continue;
      }
      let present = 0;
      for (const mask of maskFrames) present += mask[pixel] ? 1 : 0;
      result[pixel] = present >= minimumPresence ? 1 : 0;
      stabilizedPixels += 1;
    }
  }
  return { mask: result, stabilizedPixels, motionGuardedPixels };
}

function dilateBinaryMask(mask, width, height, radius) {
  if (radius <= 0) return mask.slice();
  const horizontal = new Uint8Array(mask.length);
  const result = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let active = 0;
    for (let x = 0; x <= Math.min(radius, width - 1); x += 1) active += mask[row + x];
    for (let x = 0; x < width; x += 1) {
      if (x > 0) {
        const add = x + radius;
        const remove = x - radius - 1;
        if (add < width) active += mask[row + add];
        if (remove >= 0) active -= mask[row + remove];
      }
      horizontal[row + x] = active > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < width; x += 1) {
    let active = 0;
    for (let y = 0; y <= Math.min(radius, height - 1); y += 1) active += horizontal[y * width + x];
    for (let y = 0; y < height; y += 1) {
      if (y > 0) {
        const add = y + radius;
        const remove = y - radius - 1;
        if (add < height) active += horizontal[add * width + x];
        if (remove >= 0) active -= horizontal[remove * width + x];
      }
      result[y * width + x] = active > 0 ? 1 : 0;
    }
  }
  return result;
}

/**
 * Find local movement from only high-contrast alpha occupancy changes. Values
 * wobbling near the contour cutoff cannot mark themselves as motion, while a
 * real opaque/transparent silhouette transition releases nearby edge pixels.
 */
export function buildOpacityMotionSupport(alphaFrames, width, height, options = {}) {
  const size = width * height;
  if (!Array.isArray(alphaFrames) || alphaFrames.length < 1 || alphaFrames.some((frame) => frame.length !== size)) {
    throw new Error("时域 Alpha 运动输入尺寸不匹配。");
  }
  const transparentThreshold = Math.max(0, Math.min(64, Math.floor(Number(options.transparentThreshold ?? 16))));
  const opaqueThreshold = Math.max(191, Math.min(255, Math.floor(Number(options.opaqueThreshold ?? 250))));
  if (transparentThreshold >= opaqueThreshold) throw new RangeError("运动检测的 Alpha 置信区间无效。");
  const motionAlphaDelta = options.motionAlphaDelta == null
    ? Number.POSITIVE_INFINITY
    : Math.max(0, Math.min(255, Number(options.motionAlphaDelta)));
  const radiusDefault = Math.max(1, Math.round(Math.min(width, height) * 0.006));
  const radius = Math.max(0, Math.min(32, Math.floor(Number(options.motionSupportRadius ?? radiusDefault))));
  const minimumMotionNeighbors = Math.max(1, Math.min(9, Math.floor(Number(options.minimumMotionNeighbors ?? 1))));
  const changes = new Uint8Array(size);
  // A single frame contains no temporal transition. Treat it as static rather
  // than rejecting the window; this also keeps edge windows deterministic.
  if (alphaFrames.length < 2) return changes;
  for (let pixel = 0; pixel < size; pixel += 1) {
    let sawTransparent = false;
    let sawOpaque = false;
    let minimumAlpha = 255;
    let maximumAlpha = 0;
    for (const alpha of alphaFrames) {
      const value = alpha[pixel];
      minimumAlpha = Math.min(minimumAlpha, value);
      maximumAlpha = Math.max(maximumAlpha, value);
      if (value <= transparentThreshold) sawTransparent = true;
      if (value >= opaqueThreshold) sawOpaque = true;
      if ((sawTransparent && sawOpaque) || maximumAlpha - minimumAlpha >= motionAlphaDelta) break;
    }
    changes[pixel] = (sawTransparent && sawOpaque) || maximumAlpha - minimumAlpha >= motionAlphaDelta ? 1 : 0;
  }
  if (minimumMotionNeighbors === 1) return dilateBinaryMask(changes, width, height, radius);
  const coherentChanges = new Uint8Array(size);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      if (!changes[pixel]) continue;
      let neighbors = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          if (nx >= 0 && nx < width && changes[ny * width + nx]) neighbors += 1;
        }
      }
      if (neighbors >= minimumMotionNeighbors) coherentChanges[pixel] = 1;
    }
  }
  return dilateBinaryMask(coherentChanges, width, height, radius);
}

/**
 * Debounce only ambiguous contour-mask changes in locally static regions.
 * Strong alpha evidence and nearby silhouette motion are accepted immediately
 * so moving parts do not leave a delayed outline or a temporal after-image.
 */
export function stabilizeAlphaSeedState(seed, alpha, motionSupport, state, options = {}) {
  const size = seed.length;
  if (alpha.length !== size || motionSupport.length !== size || (state && (state.mask.length !== size
    || state.pendingTarget.length !== size || state.pendingCount.length !== size))) {
    throw new Error("Alpha 稳定状态输入尺寸不匹配。");
  }
  const strongAlpha = Math.max(1, Math.min(255, Math.floor(Number(options.strongAlpha ?? 250))));
  const clearAlpha = Math.max(0, Math.min(254, Math.floor(Number(options.clearAlpha ?? 16))));
  if (clearAlpha >= strongAlpha) throw new RangeError("Alpha 稳定状态的置信区间无效。");
  const stableFrames = Math.max(1, Math.min(5, Math.floor(Number(options.stableFrames ?? 2))));
  const nextState = state || {
    mask: seed.slice(),
    pendingTarget: new Uint8Array(size),
    pendingCount: new Uint8Array(size),
  };
  const output = new Uint8Array(size);
  let heldPixels = 0;
  let motionReleasedPixels = 0;
  for (let pixel = 0; pixel < size; pixel += 1) {
    const candidate = seed[pixel] ? 1 : 0;
    const current = nextState.mask[pixel] ? 1 : 0;
    if (motionSupport[pixel]) {
      if (candidate !== current) motionReleasedPixels += 1;
      nextState.mask[pixel] = candidate;
      nextState.pendingTarget[pixel] = 0;
      nextState.pendingCount[pixel] = 0;
    } else if (options.confirmAllChanges !== true
      && ((candidate && alpha[pixel] >= strongAlpha) || (!candidate && alpha[pixel] <= clearAlpha))) {
      nextState.mask[pixel] = candidate;
      nextState.pendingTarget[pixel] = 0;
      nextState.pendingCount[pixel] = 0;
    } else if (candidate === current) {
      nextState.pendingTarget[pixel] = 0;
      nextState.pendingCount[pixel] = 0;
    } else {
      const target = candidate + 1;
      if (nextState.pendingTarget[pixel] === target) {
        nextState.pendingCount[pixel] = Math.min(stableFrames, nextState.pendingCount[pixel] + 1);
      } else {
        nextState.pendingTarget[pixel] = target;
        nextState.pendingCount[pixel] = 1;
      }
      if (nextState.pendingCount[pixel] >= stableFrames) {
        nextState.mask[pixel] = candidate;
        nextState.pendingTarget[pixel] = 0;
        nextState.pendingCount[pixel] = 0;
      } else heldPixels += 1;
    }
    output[pixel] = nextState.mask[pixel] ? 1 : 0;
  }
  return { mask: output, state: nextState, heldPixels, motionReleasedPixels };
}

export function majorityFilterMask3x3(mask, width, height) {
  if (mask.length !== width * height) throw new Error("轮廓 mask 尺寸不匹配。");
  const result = new Uint8Array(mask.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let opaqueNeighbors = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const neighborY = y + dy;
        if (neighborY < 0 || neighborY >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const neighborX = x + dx;
          if (neighborX >= 0 && neighborX < width && mask[neighborY * width + neighborX]) opaqueNeighbors += 1;
        }
      }
      result[y * width + x] = opaqueNeighbors >= 5 ? 1 : 0;
    }
  }
  return result;
}

export function temporalMask(previous, current, next, width, height, options = {}) {
  if (previous.length !== current.length || current.length !== next.length) throw new Error("时域描边 mask 尺寸不匹配。");
  if (width * height !== current.length) throw new Error("时域描边 mask 尺寸不匹配。");
  if (options.mode === "endpoint-consensus") return endpointConsensusMask(previous, current, next);
  const radius = Math.max(1, Math.min(48, Number(options.radius) || DEFAULT_TEMPORAL_RADIUS));
  const minimumOverlap = Math.max(0.5, Math.min(1, Number(options.minimumOverlap) || 0.97));
  const mismatchFraction = Math.max(0, Math.min(0.25, Number(options.mismatchFraction ?? 0.02)));
  const integralWidth = width + 1;
  const intersectionIntegral = new Uint32Array(integralWidth * (height + 1));
  const unionIntegral = new Uint32Array(integralWidth * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let rowIntersection = 0;
    let rowUnion = 0;
    const rowOffset = y * width;
    const integralRow = (y + 1) * integralWidth;
    const previousIntegralRow = y * integralWidth;
    for (let x = 0; x < width; x += 1) {
      const pixel = rowOffset + x;
      rowIntersection += previous[pixel] && next[pixel] ? 1 : 0;
      rowUnion += previous[pixel] || next[pixel] ? 1 : 0;
      intersectionIntegral[integralRow + x + 1] = intersectionIntegral[previousIntegralRow + x + 1] + rowIntersection;
      unionIntegral[integralRow + x + 1] = unionIntegral[previousIntegralRow + x + 1] + rowUnion;
    }
  }

  const output = new Uint8Array(current.length);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width, x + radius + 1);
      const topLeft = y0 * integralWidth + x0;
      const topRight = y0 * integralWidth + x1;
      const bottomLeft = y1 * integralWidth + x0;
      const bottomRight = y1 * integralWidth + x1;
      const intersection = intersectionIntegral[bottomRight] - intersectionIntegral[topRight] - intersectionIntegral[bottomLeft] + intersectionIntegral[topLeft];
      const union = unionIntegral[bottomRight] - unionIntegral[topRight] - unionIntegral[bottomLeft] + unionIntegral[topLeft];
      const pixel = y * width + x;
      const area = (x1 - x0) * (y1 - y0);
      const stableNeighborhood = options.mode === "local-motion-guard"
        ? union - intersection <= Math.max(1, Math.floor(area * mismatchFraction))
        : union && intersection / union >= minimumOverlap;
      output[pixel] = stableNeighborhood
        ? (previous[pixel] + current[pixel] + next[pixel] >= 2 ? 1 : 0)
        : current[pixel];
    }
  }
  return output;
}

export function distanceTransformSquared(mask, width, height) {
  const size = width * height;
  const intermediate = new Float32Array(size);
  const output = new Float32Array(size);
  const maxDimension = Math.max(width, height);
  const inputLine = new Float64Array(maxDimension);
  const outputLine = new Float64Array(maxDimension);
  const vertices = new Int32Array(maxDimension);
  const boundaries = new Float64Array(maxDimension + 1);

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x += 1) inputLine[x] = mask[rowOffset + x] ? 0 : Infinity;
    edt1d(inputLine, width, outputLine, vertices, boundaries);
    for (let x = 0; x < width; x += 1) intermediate[rowOffset + x] = outputLine[x];
  }

  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) inputLine[y] = intermediate[y * width + x];
    edt1d(inputLine, height, outputLine, vertices, boundaries);
    for (let y = 0; y < height; y += 1) output[y * width + x] = outputLine[y];
  }
  return output;
}

export function applyWhiteOutline(rgba, width, height, opaqueMask, options = {}) {
  const radius = Math.max(1, Math.min(16, Number(options.radius) || 10));
  if (options.distanceOnly === true) return applyPureDistanceOutline(rgba, width, height, opaqueMask, radius, options);
  const feather = Math.max(0.5, Math.min(4, Number(options.feather) || DEFAULT_OUTLINE_FEATHER));
  const scanRadius = Math.max(0, Math.min(2, Number(options.edgeScanRadius ?? DEFAULT_OUTLINE_SCAN_RADIUS)));
  const scanBlend = Math.max(0, Math.min(1, Number(options.edgeScanBlend ?? DEFAULT_OUTLINE_SCAN_BLEND)));
  const outlineMask = options.maskMedian3x3 === true ? majorityFilterMask3x3(opaqueMask, width, height) : opaqueMask;
  const supersampleScale = Math.max(1, Math.min(4, Math.round(Number(options.supersampleScale) || 1)));
  if (opaqueMask.length !== width * height || rgba.length !== width * height * 4) {
    throw new Error("描边输入尺寸不匹配。");
  }
  let hasSeed = false;
  for (let i = 0; i < outlineMask.length; i += 1) {
    if (outlineMask[i]) { hasSeed = true; break; }
  }
  if (!hasSeed) return rgba;

  if (supersampleScale > 1) {
    return applySupersampledOutline(rgba, width, height, outlineMask, radius, feather, supersampleScale, options);
  }

  const distances = distanceTransformSquared(outlineMask, width, height);
  const radiusSquared = radius * radius;
  const outerRadius = radius + feather;
  const outerRadiusSquared = outerRadius * outerRadius;
  for (let pixel = 0, offset = 0; pixel < opaqueMask.length; pixel += 1, offset += 4) {
    const squaredDistance = distances[pixel];
    if (squaredDistance > outerRadiusSquared) continue;
    const distance = Math.sqrt(squaredDistance);
    const rawAlpha = edgeAlphaFromDistance(distance, radius, outerRadius, feather);
    let scannedAlpha = rawAlpha;
    // Scan only the narrow antialiased shell. The opaque rim and source image
    // remain untouched; this is a local contour pass, not a frame-wide blur.
    if (scanRadius && scanBlend > 0 && squaredDistance > radiusSquared) {
      let weightedAlpha = 0;
      let totalWeight = 0;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      for (let dy = -scanRadius; dy <= scanRadius; dy += 1) {
        const neighborY = y + dy;
        if (neighborY < 0 || neighborY >= height) continue;
        for (let dx = -scanRadius; dx <= scanRadius; dx += 1) {
          const neighborX = x + dx;
          if (neighborX < 0 || neighborX >= width) continue;
          const neighborDistance = Math.sqrt(distances[neighborY * width + neighborX]);
          const weight = dx === 0 && dy === 0 ? 4 : 1;
          weightedAlpha += edgeAlphaFromDistance(neighborDistance, radius, outerRadius, feather) * weight;
          totalWeight += weight;
        }
      }
      if (totalWeight) {
        const windowAlpha = weightedAlpha / totalWeight;
        scannedAlpha = rawAlpha * (1 - scanBlend) + windowAlpha * scanBlend;
      }
    }
    const outlineAlpha = scannedAlpha;
    if (outlineAlpha <= 0) continue;
    if (options.preserveSourcePixels && rgba[offset + 3] > 0) continue;

    const sourceAlpha = rgba[offset + 3] / 255;
    const whiteContribution = outlineAlpha * (1 - sourceAlpha);
    const resultAlpha = sourceAlpha + whiteContribution;
    if (resultAlpha <= 0) continue;
    rgba[offset] = Math.round((rgba[offset] * sourceAlpha + 255 * whiteContribution) / resultAlpha);
    rgba[offset + 1] = Math.round((rgba[offset + 1] * sourceAlpha + 255 * whiteContribution) / resultAlpha);
    rgba[offset + 2] = Math.round((rgba[offset + 2] * sourceAlpha + 255 * whiteContribution) / resultAlpha);
    rgba[offset + 3] = Math.round(resultAlpha * 255);
  }
  return rgba;
}

/**
 * Hard-threshold Euclidean-distance outline for controlled experiments.
 * This intentionally has no antialiasing, feather, spatial filtering,
 * supersampling, scan pass, or temporal stabilization. Pixels outside the
 * fully-opaque seed mask within `radius` pixels of its outer boundary are
 * filled white. This also clears low-alpha leakage from lossy WebM alpha.
 */
export function applyPureDistanceOutline(rgba, width, height, opaqueMask, radius = 10, options = {}) {
  if (opaqueMask.length !== width * height || rgba.length !== width * height * 4) {
    throw new Error("描边输入尺寸不匹配。");
  }
  const clampedRadius = Math.max(0, Math.min(64, Number(radius) || 10));
  // The experiment is defined from the *outer contour* pixels, not every
  // opaque pixel. This makes the implementation equivalent to drawing a
  // radius-sized Euclidean disk from each boundary pixel and taking their
  // union. Interior opaque pixels therefore cannot affect transparent holes.
  const boundaryMask = new Uint8Array(opaqueMask.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      if (!opaqueMask[pixel]) continue;
      let boundary = false;
      for (let dy = -1; dy <= 1 && !boundary; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) { boundary = true; break; }
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          if (nx < 0 || nx >= width || !opaqueMask[ny * width + nx]) { boundary = true; break; }
        }
      }
      if (boundary) boundaryMask[pixel] = 1;
    }
  }
  const distances = distanceTransformSquared(boundaryMask, width, height);
  const radiusSquared = clampedRadius * clampedRadius;
  const drawMask = options.drawMask;
  if (drawMask && drawMask.length !== opaqueMask.length) throw new Error("描边限制 mask 尺寸不匹配。");
  for (let pixel = 0, offset = 0; pixel < opaqueMask.length; pixel += 1, offset += 4) {
    if (opaqueMask[pixel] || (drawMask && !drawMask[pixel]) || distances[pixel] > radiusSquared) continue;
    if (options.preserveSourcePixels && rgba[offset + 3] > 0) continue;
    rgba[offset] = 255;
    rgba[offset + 1] = 255;
    rgba[offset + 2] = 255;
    rgba[offset + 3] = 255;
  }
  return rgba;
}

/**
 * Draw a geometric, component-local rim. Each 8-connected opaque component
 * is copied as a white silhouette, scaled around its pixel centroid, and put
 * behind the source pixels. Unlike a distance field this keeps narrow gaps
 * and concavities tied to the original component topology.
 */
export function applyCentroidScaledOutline(rgba, width, height, opaqueMask, scale = 1.08, options = {}) {
  const size = width * height;
  if (opaqueMask.length !== size || rgba.length !== size * 4) {
    throw new Error("重心缩放描边输入尺寸不匹配。");
  }
  const factor = Math.max(1, Math.min(2, Number(scale) || 1.08));
  const labels = new Int32Array(size);
  labels.fill(-1);
  const queue = new Uint32Array(size);
  const components = [];
  let componentId = 0;
  for (let pixel = 0; pixel < size; pixel += 1) {
    if (!opaqueMask[pixel] || labels[pixel] >= 0) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = pixel;
    labels[pixel] = componentId;
    let sumX = 0;
    let sumY = 0;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    while (head < tail) {
      const current = queue[head++];
      const x = current % width;
      const y = Math.floor(current / width);
      sumX += x;
      sumY += y;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const neighbor = ny * width + nx;
          if (!opaqueMask[neighbor] || labels[neighbor] >= 0) continue;
          labels[neighbor] = componentId;
          queue[tail++] = neighbor;
        }
      }
    }
    components.push({
      id: componentId,
      centerX: sumX / tail,
      centerY: sumY / tail,
      minX,
      minY,
      maxX,
      maxY,
    });
    componentId += 1;
  }
  const drawLabels = new Int32Array(size);
  drawLabels.fill(-1);
  for (const component of components) {
    const minX = Math.max(0, Math.floor(component.centerX + (component.minX - component.centerX) * factor - 2));
    const maxX = Math.min(width - 1, Math.ceil(component.centerX + (component.maxX - component.centerX) * factor + 2));
    const minY = Math.max(0, Math.floor(component.centerY + (component.minY - component.centerY) * factor - 2));
    const maxY = Math.min(height - 1, Math.ceil(component.centerY + (component.maxY - component.centerY) * factor + 2));
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const sourceX = Math.round(component.centerX + (x - component.centerX) / factor);
        const sourceY = Math.round(component.centerY + (y - component.centerY) / factor);
        if (sourceX < 0 || sourceX >= width || sourceY < 0 || sourceY >= height) continue;
        if (labels[sourceY * width + sourceX] === component.id) drawLabels[y * width + x] = component.id;
      }
    }
  }
  // A scaled silhouette alone leaves narrow internal gaps untouched. Dilate
  // each component locally with a Euclidean disk so both outer and inner
  // sides receive the same continuous backing without joining components.
  const dilationRadius = Math.max(0, Math.min(16, Math.floor(Number(options.centroidDilationRadius ?? 2))));
  if (dilationRadius > 0) {
    const expanded = drawLabels.slice();
    const radiusSquared = dilationRadius * dilationRadius;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const pixel = y * width + x;
        if (drawLabels[pixel] >= 0) continue;
        let selected = -1;
        for (let dy = -dilationRadius; dy <= dilationRadius && selected < 0; dy += 1) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -dilationRadius; dx <= dilationRadius; dx += 1) {
            if (dx * dx + dy * dy > radiusSquared) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            if (drawLabels[ny * width + nx] >= 0) {
              selected = drawLabels[ny * width + nx];
              break;
            }
          }
        }
        if (selected >= 0) expanded[pixel] = selected;
      }
    }
    drawLabels.set(expanded);
  }
  const opaqueAlphaGuard = Math.max(1, Math.min(255, Math.floor(Number(options.opaqueAlphaGuard ?? 250))));
  for (let pixel = 0, offset = 0; pixel < size; pixel += 1, offset += 4) {
    if (drawLabels[pixel] < 0 || opaqueMask[pixel] || rgba[offset + 3] >= opaqueAlphaGuard) continue;
    if (options.preserveSourcePixels && rgba[offset + 3] > 0) continue;
    rgba[offset] = 255;
    rgba[offset + 1] = 255;
    rgba[offset + 2] = 255;
    rgba[offset + 3] = 255;
  }
  const smoothRadius = Math.max(0, Math.min(3, Number(options.centroidSmoothRadius ?? 1)));
  if (smoothRadius > 0) {
    const smoothRadiusSquared = smoothRadius * smoothRadius;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const pixel = y * width + x;
        if (drawLabels[pixel] >= 0 || opaqueMask[pixel]) continue;
        let nearest = Infinity;
        for (let dy = -Math.ceil(smoothRadius); dy <= Math.ceil(smoothRadius); dy += 1) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -Math.ceil(smoothRadius); dx <= Math.ceil(smoothRadius); dx += 1) {
            if (dx * dx + dy * dy > smoothRadiusSquared) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= width || drawLabels[ny * width + nx] < 0) continue;
            nearest = Math.min(nearest, Math.hypot(dx, dy));
          }
        }
        if (!Number.isFinite(nearest) || rgba[pixel * 4 + 3] >= opaqueAlphaGuard) continue;
        const alpha = Math.round(255 * Math.max(0.2, 1 - nearest / (smoothRadius + 1)));
        const offset = pixel * 4;
        rgba[offset] = 255; rgba[offset + 1] = 255; rgba[offset + 2] = 255;
        rgba[offset + 3] = Math.max(rgba[offset + 3], alpha);
      }
    }
  }
  return rgba;
}

/**
 * Build a uniform white rim from the Euclidean distance to the source
 * silhouette. This avoids centroid scaling's shape-dependent thickness and
 * leaves every source pixel intact; only fully transparent pixels are drawn.
 */
export function applyUniformDistanceOutline(rgba, width, height, opaqueMask, radius = 8, options = {}) {
  const size = width * height;
  if (opaqueMask.length !== size || rgba.length !== size * 4) {
    throw new Error("均匀距离描边输入尺寸不匹配。");
  }
  const thickness = Math.max(1, Math.min(32, Number(radius) || 8));
  const fullThickness = Math.max(0, thickness - 0.75);
  const outerThickness = thickness + 0.75;
  const fullSquared = fullThickness * fullThickness;
  const outerSquared = outerThickness * outerThickness;
  const padding = Math.max(0, Math.min(8, Math.floor(Number(options.transparentRgbPadding ?? 0))));
  const searchMargin = Math.ceil(outerThickness + padding);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (!opaqueMask[row + x]) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (maxX < 0) return rgba;

  // Only pixels within the outline and hidden-RGB padding can change. Restrict
  // the exact Euclidean distance transform to that expanded subject box.
  const left = Math.max(0, minX - searchMargin);
  const top = Math.max(0, minY - searchMargin);
  const right = Math.min(width - 1, maxX + searchMargin);
  const bottom = Math.min(height - 1, maxY + searchMargin);
  const roiWidth = right - left + 1;
  const roiHeight = bottom - top + 1;
  const roiMask = new Uint8Array(roiWidth * roiHeight);
  for (let y = 0; y < roiHeight; y += 1) {
    const sourceStart = (top + y) * width + left;
    roiMask.set(opaqueMask.subarray(sourceStart, sourceStart + roiWidth), y * roiWidth);
  }
  const distances = distanceTransformSquared(roiMask, roiWidth, roiHeight);
  const supportBaseMask = options.supportBaseMask;
  if (supportBaseMask != null && supportBaseMask.length !== size) {
    throw new Error("描边支撑基准 mask 尺寸不匹配。");
  }
  const supportUnderlayMaximum = Math.max(0, Math.min(254, Math.floor(Number(options.supportUnderlayAlphaMaximum ?? 0))));
  const preserveAlphaAbove = Math.max(0, Math.min(255, Math.floor(Number(options.preserveAlphaAbove ?? 0))));
  const partialAlphaOutlineMaximum = Math.max(0, Math.min(255, Math.floor(Number(options.partialAlphaOutlineMaximum ?? 0))));
  const fringeAlphaMaximum = Math.max(0, Math.min(255, Math.floor(Number(options.cleanupDarkFringeAlpha ?? 0))));
  const fringeLumaMaximum = Math.max(0, Math.min(255, Number(options.cleanupDarkFringeLuma ?? 96)));
  for (let y = 0; y < roiHeight; y += 1) {
    for (let x = 0; x < roiWidth; x += 1) {
      const roiPixel = y * roiWidth + x;
      const pixel = (top + y) * width + left + x;
      if (opaqueMask[pixel]) {
        const offset = pixel * 4;
        const sourceAlpha = rgba[offset + 3];
        const supportOnly = supportBaseMask && !supportBaseMask[pixel];
        if (!supportOnly || !supportUnderlayMaximum || sourceAlpha === 0 || sourceAlpha > supportUnderlayMaximum) continue;
        const sourceOpacity = sourceAlpha / 255;
        const whiteOpacity = 1 - sourceOpacity;
        rgba[offset] = Math.round(rgba[offset] * sourceOpacity + 255 * whiteOpacity);
        rgba[offset + 1] = Math.round(rgba[offset + 1] * sourceOpacity + 255 * whiteOpacity);
        rgba[offset + 2] = Math.round(rgba[offset + 2] * sourceOpacity + 255 * whiteOpacity);
        rgba[offset + 3] = 255;
        continue;
      }
      const squaredDistance = distances[roiPixel];
      if (squaredDistance > outerSquared) continue;
      const offset = pixel * 4;
      const sourceAlpha = rgba[offset + 3];
      const coverPartialSource = partialAlphaOutlineMaximum > 0 && sourceAlpha > 0 && sourceAlpha <= partialAlphaOutlineMaximum;
      if (sourceAlpha > preserveAlphaAbove) {
        const luma = rgba[offset] * 0.2126 + rgba[offset + 1] * 0.7152 + rgba[offset + 2] * 0.0722;
        if (!coverPartialSource && (!fringeAlphaMaximum || sourceAlpha > fringeAlphaMaximum || luma > fringeLumaMaximum)) continue;
      }
      let alpha = 255;
      if (squaredDistance > fullSquared) {
        const distance = Math.sqrt(squaredDistance);
        const t = Math.max(0, Math.min(1, (outerThickness - distance) / (outerThickness - fullThickness)));
        alpha = Math.round(255 * t * t * (3 - 2 * t));
      }
      if (coverPartialSource) {
        const sourceOpacity = sourceAlpha / 255;
        const outlineOpacity = alpha / 255;
        const compositeOpacity = sourceOpacity + outlineOpacity * (1 - sourceOpacity);
        if (compositeOpacity <= 0) continue;
        const whiteOpacity = outlineOpacity * (1 - sourceOpacity);
        rgba[offset] = Math.round((rgba[offset] * sourceOpacity + 255 * whiteOpacity) / compositeOpacity);
        rgba[offset + 1] = Math.round((rgba[offset + 1] * sourceOpacity + 255 * whiteOpacity) / compositeOpacity);
        rgba[offset + 2] = Math.round((rgba[offset + 2] * sourceOpacity + 255 * whiteOpacity) / compositeOpacity);
        rgba[offset + 3] = Math.round(compositeOpacity * 255);
        continue;
      }
      rgba[offset] = 255;
      rgba[offset + 1] = 255;
      rgba[offset + 2] = 255;
      rgba[offset + 3] = Math.max(rgba[offset + 3], alpha);
    }
  }
  // VP9's 4:2:0 chroma can pull black RGB from fully transparent pixels into
  // the visible white rim. A white hidden-color matte prevents that bleed
  // without changing the alpha silhouette or visible source pixels.
  if (padding > 0) {
    const paddedSquared = (outerThickness + padding) * (outerThickness + padding);
    for (let y = 0; y < roiHeight; y += 1) {
      for (let x = 0; x < roiWidth; x += 1) {
        const roiPixel = y * roiWidth + x;
        const pixel = (top + y) * width + left + x;
        const offset = pixel * 4;
        if (opaqueMask[pixel] || rgba[offset + 3] !== 0 || distances[roiPixel] > paddedSquared) continue;
        rgba[offset] = 255;
        rgba[offset + 1] = 255;
        rgba[offset + 2] = 255;
      }
    }
  }
  return rgba;
}

export function applyInteriorRegionOutline(rgba, width, height, regionMask, radius = 8, options = {}) {
  const size = width * height;
  if (regionMask.length !== size || rgba.length !== size * 4) {
    throw new Error("内侧透明区域描边输入尺寸不匹配。");
  }
  const clampedRadius = Math.max(0, Math.min(64, Number(radius) || 8));
  const region = options.closeRegionGaps === true
    ? closeMaskGaps3x3(regionMask, width, height)
    : regionMask;
  const boundary = new Uint8Array(size);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      if (!region[pixel]) continue;
      let edge = false;
      for (let dy = -1; dy <= 1 && !edge; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) { edge = true; break; }
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          if (nx < 0 || nx >= width || !region[ny * width + nx]) { edge = true; break; }
        }
      }
      if (edge) boundary[pixel] = 1;
    }
  }
  const distances = distanceTransformSquared(boundary, width, height);
  const radiusSquared = clampedRadius * clampedRadius;
  const opaqueAlphaGuard = Math.max(0, Math.min(255, Math.floor(Number(options.opaqueAlphaGuard ?? 250))));
  for (let pixel = 0, offset = 0; pixel < size; pixel += 1, offset += 4) {
    if (!region[pixel] || distances[pixel] > radiusSquared || rgba[offset + 3] >= opaqueAlphaGuard) continue;
    rgba[offset] = 255;
    rgba[offset + 1] = 255;
    rgba[offset + 2] = 255;
    rgba[offset + 3] = 255;
  }
  return rgba;
}

function applySupersampledOutline(rgba, width, height, mask, radius, feather, scale, options = {}) {
  const highWidth = width * scale;
  const highHeight = height * scale;
  const highMask = new Uint8Array(highWidth * highHeight);
  for (let y = 0; y < highHeight; y += 1) {
    const sourceRow = Math.floor(y / scale) * width;
    const targetRow = y * highWidth;
    for (let x = 0; x < highWidth; x += 1) highMask[targetRow + x] = mask[sourceRow + Math.floor(x / scale)];
  }
  const distances = distanceTransformSquared(highMask, highWidth, highHeight);
  const outerRadius = radius + feather;
  const outerRadiusSquared = outerRadius * outerRadius;
  const scaleSquared = scale * scale;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let coverage = 0;
      for (let sy = 0; sy < scale; sy += 1) {
        const highRow = (y * scale + sy) * highWidth;
        for (let sx = 0; sx < scale; sx += 1) {
          const squaredDistance = distances[highRow + x * scale + sx];
          if (squaredDistance <= outerRadiusSquared * scaleSquared) {
            coverage += edgeAlphaFromDistance(Math.sqrt(squaredDistance) / scale, radius, outerRadius, feather);
          }
        }
      }
      const offset = (y * width + x) * 4;
      if (options.preserveSourcePixels && rgba[offset + 3] > 0) continue;
      const sourceAlpha = rgba[offset + 3] / 255;
      const whiteContribution = (coverage / scaleSquared) * (1 - sourceAlpha);
      const resultAlpha = sourceAlpha + whiteContribution;
      if (whiteContribution <= 0 || resultAlpha <= 0) continue;
      rgba[offset] = Math.round((rgba[offset] * sourceAlpha + 255 * whiteContribution) / resultAlpha);
      rgba[offset + 1] = Math.round((rgba[offset + 1] * sourceAlpha + 255 * whiteContribution) / resultAlpha);
      rgba[offset + 2] = Math.round((rgba[offset + 2] * sourceAlpha + 255 * whiteContribution) / resultAlpha);
      rgba[offset + 3] = Math.round(resultAlpha * 255);
    }
  }
  return rgba;
}

function edgeAlphaFromDistance(distance, radius, outerRadius, feather) {
  if (distance <= radius) return 1;
  if (distance >= outerRadius) return 0;
  const t = Math.max(0, Math.min(1, (outerRadius - distance) / feather));
  return t * t * (3 - 2 * t);
}

// Transparent RGB never contributes to the support used for a sprite rim.
export function applySpriteOutline(rgba, width, height, radius = 10) {
  const size = width * height;
  if (rgba.length !== size * 4) throw Error("素材帧尺寸不匹配。");
  const r = Math.min(16, Math.max(1, Math.round(Number(radius) || 10)));
  const eroded = new Uint8Array(size), seed = new Uint8Array(size);
  let present = false;
  for (let y=1; y<height-1; y++) for (let x=1; x<width-1; x++) {
    const i=y*width+x, j=i*4+3;
    eroded[i]=Math.min(rgba[j],rgba[j-4],rgba[j+4],rgba[j-4*width],rgba[j+4*width]);
    if (eroded[i]>8) present=true;
  }
  if (!present) return rgba;
  for (let i=0; i<size; i++) {
    const x=i%width;
    seed[i]=Math.max(eroded[i],x?eroded[i-1]:0,x+1<width?eroded[i+1]:0,eroded[i-width]||0,eroded[i+width]||0);
  }
  const expanded=new Uint8Array(size), rowMax=new Uint8Array(size), queue=new Int32Array(width);
  // A disk is a stack of horizontal intervals. A monotone queue computes
  // each row maximum in linear time, independent of interval width.
  let previousSpan=-1;
  for (let dy=0; dy<=r; dy++) {
    const span=Math.floor(Math.sqrt(r*r-dy*dy));
    if (span!==previousSpan) {
      for (let y=0; y<height; y++) {
        const start=y*width;
        let head=0, tail=0, next=0;
        for (let x=0; x<width; x++) {
          while (head<tail && queue[head]<x-span) head++;
          while (next<width && next<=x+span) {
            while (head<tail && seed[start+queue[tail-1]]<=seed[start+next]) tail--;
            queue[tail++]=next++;
          }
          rowMax[start+x]=seed[start+queue[head]];
        }
      }
      previousSpan=span;
    }
    const offset=dy*width;
    for (let i=0; i<size; i++) expanded[i]=Math.max(expanded[i],rowMax[i-offset]||0,rowMax[i+offset]||0);
  }
  for (let i=0; i<size; i++) {
    const j=i*4, alpha=rgba[j+3]/255;
    if (alpha===1) continue;
    const x=i%width;
    const coverage=(4*expanded[i]+(x?expanded[i-1]:0)+(x+1<width?expanded[i+1]:0)+(expanded[i-width]||0)+(expanded[i+width]||0))/8;
    const underlay=Math.max(0,(coverage-8)/247)*(1-alpha);
    if (!underlay) continue;
    const opacity=alpha+underlay;
    for (let c=0; c<3; c++) rgba[j+c]=Math.round((rgba[j+c]*alpha+255*underlay)/opacity);
    rgba[j+3]=Math.round(opacity*255);
  }
  return rgba;
}

export const DEFAULT_OUTLINE_FEATHER = 2.5;
export const DEFAULT_OUTLINE_SCAN_RADIUS = 0;
export const DEFAULT_OUTLINE_SCAN_BLEND = 0.5;
export const DEFAULT_TEMPORAL_RADIUS = 16;
export const DEFAULT_ALPHA_HYSTERESIS_LOW = 225;
export const DEFAULT_ALPHA_HYSTERESIS_HIGH = 250;
export const TASK_215_OUTLINE_OPTIONS = Object.freeze({
  feather: 1.5,
  edgeScanRadius: 1,
  edgeScanBlend: 0.5,
  temporalRadius: 8,
});
export const TASK_216_SUPERSAMPLE_OPTIONS = Object.freeze({ supersampleScale: 2 });
export const TASK_216_MEDIAN_OPTIONS = Object.freeze({ maskMedian3x3: true });
export const TASK_216_COMBINED_OPTIONS = Object.freeze({ supersampleScale: 2, maskMedian3x3: true });
export const TASK_227_LOCAL_MOTION_GUARD_OPTIONS = Object.freeze({ temporalRadius: 3, temporalMode: "local-motion-guard" });

export function resolveOutlineOptions(options = {}) {
  const profiles = {
    task215: TASK_215_OUTLINE_OPTIONS,
    "task216-supersample": TASK_216_SUPERSAMPLE_OPTIONS,
    "task216-median": TASK_216_MEDIAN_OPTIONS,
    "task216-combined": TASK_216_COMBINED_OPTIONS,
    "task227-local-motion-guard": TASK_227_LOCAL_MOTION_GUARD_OPTIONS,
  };
  if (options.profile === "sprite-import") return { ...options, lossless: false, crf: 18 };
  const profileOptions = profiles[options.profile] || {};
  return { ...profileOptions, ...options };
}

