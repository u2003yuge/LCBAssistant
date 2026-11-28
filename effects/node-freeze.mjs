import animation from "../assets/effects/node-freeze/animation.json" with { type: "json" };

export function freezeFrameAt(elapsedMs, reducedMotion = false) {
  const elapsed = Math.max(0, elapsedMs) / 1000;
  const phase = !reducedMotion && elapsed < animation.generation.duration ? "generation" : "idle";
  const spec = animation[phase];
  const time = phase === "generation" ? elapsed : (elapsed - animation.generation.duration + spec.duration) % spec.duration;
  const frame = reducedMotion ? 0 : Math.min(spec.frames - 1, Math.floor(time / spec.duration * spec.frames));
  const frameX = frame % spec.columns * animation.size;
  const frameY = Math.floor(frame / spec.columns) * animation.size;
  return { phase, frame, frameX, frameY, viewBox: `${frameX} ${frameY} ${animation.size} ${animation.size}` };
}

export function frozenNodeMarkup({ point, iconSize, nodeId, stillUrl }) {
  // Match the actual frost veil (radius .605 in the Unity art), not the full
  // outer ice silhouette. The latter includes the raised pedestal and shards;
  // scaling it to the node diameter makes the whole effect visibly oversized.
  // This coefficient maps the veil diameter to the visible node circle while
  // preserving a modest black-ice overhang.
  const size = iconSize * .54 * animation.orthographicSize / animation.nodeRadius;
  const safeId = String(nodeId).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clipId = `c2-freeze-clip-${String(nodeId).replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  const scale = size / animation.size;
  // The atlas supplies the restrained frost mask. Do not add detached
  // perimeter crystals here: they read as unrelated objects around the node.
  const baseTransform = `translate(${point.x} ${point.y}) scale(${scale}) translate(-${animation.size / 2} -${animation.size / 2})`;
  return `<g class="c2-frozen-mark" data-frozen-node="${safeId}" data-base-transform="${baseTransform}" data-overlay-scale="${scale}" transform="${baseTransform}" aria-label="C-2 已冻结" aria-hidden="true"><defs><clipPath id="${clipId}"><rect width="${animation.size}" height="${animation.size}"/></clipPath></defs><image class="c2-freeze-frame" clip-path="url(#${clipId})" href="${stillUrl}" x="0" y="0" width="${animation.size}" height="${animation.size}" preserveAspectRatio="none"/></g>`;
}

export function createFrozenNodePlayer(root, urls) {
  const births = new Map();
  let targets = [], raf = null, loading = null, loaded = false, disposed = false;
  let lastUpdate = -Infinity;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  function draw(now) {
    for (const target of targets) {
      const sample = freezeFrameAt(now - births.get(target.dataset.frozenNode), reducedMotion.matches);
      const image = target.querySelector("image");
      if (target.dataset.phase !== sample.phase) {
        const spec = animation[sample.phase];
        // Keep the outer SVG coordinate system fixed. Moving the atlas image
        // prevents the static lock crystals from jumping with the frame crop.
        image.setAttribute("href", urls[sample.phase]);
        image.setAttribute("width", spec.columns * animation.size);
        image.setAttribute("height", spec.rows * animation.size);
        target.dataset.phase = sample.phase;
      }
      image.setAttribute("x", String(-sample.frameX));
      image.setAttribute("y", String(-sample.frameY));
      if (target.dataset.frame !== String(sample.frame)) {
        target.dataset.frame = String(sample.frame);
      }
    }
  }
  function tick(now) {
    raf = null;
    if (disposed || !targets.length) return;
    if (!document.hidden && now - lastUpdate >= 45) { draw(now); lastUpdate = now; }
    raf = window.requestAnimationFrame(tick);
  }
  function start() {
    if (disposed || !targets.length || !loaded) return;
    draw(performance.now());
    if (raf === null) raf = window.requestAnimationFrame(tick);
  }
  function preload() {
    if (loading) return;
    loading = Promise.all([urls.generation, urls.idle].map(async (url) => {
      const image = new Image(); image.src = url; await image.decode();
    })).then(() => {
      if (disposed) return;
      loaded = true;
      // Don't skip the generation while the two shared atlases are loading.
      for (const id of births.keys()) births.set(id, performance.now());
      start();
    }).catch((error) => console.warn("Frozen-node atlases unavailable; using the static overlay.", error));
  }
  return {
    sync() {
      if (disposed) return;
      targets = [...root.querySelectorAll("[data-frozen-node]")];
      const ids = new Set(targets.map((target) => target.dataset.frozenNode));
      for (const id of births.keys()) if (!ids.has(id)) births.delete(id);
      for (const id of ids) if (!births.has(id)) births.set(id, performance.now());
      if (!targets.length) {
        if (raf !== null) window.cancelAnimationFrame(raf);
        raf = null;
        return;
      }
      preload(); start();
    },
    reset() {
      births.clear(); targets = [];
      if (raf !== null) window.cancelAnimationFrame(raf);
      raf = null;
    },
    dispose() {
      disposed = true; births.clear(); targets = [];
      if (raf !== null) window.cancelAnimationFrame(raf);
      raf = null;
    }
  };
}
