const selector = [
  ".operator-video", ".hunter-video", ".hunter-preview-video", ".b6-body-video",
  ".offmap-example-video", ".offmap-previous", ".s-pursuit-video", "#wangHunterVideo", ".wang-pending",
].join(",");
const frames = new WeakMap();
const sampleSize = 64;
const layoutProperties = ["position", "left", "top", "width", "height", "max-width", "max-height",
  "transform", "transform-origin", "translate", "scale", "opacity", "visibility", "filter", "z-index"];

function isWhiteFrame(pixels) {
  let solid = 0;
  let white = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index + 3] < 160) continue;
    solid += 1;
    if (pixels[index] >= 230 && pixels[index + 1] >= 230 && pixels[index + 2] >= 230) white += 1;
  }
  // A nearly all-white silhouette or backing rectangle has lost its color plane.
  // Normal highlights and transparent white RGB do not meet this threshold.
  return solid >= 12 && white >= solid * .96;
}

function syncSurface(video, surface) {
  const style = getComputedStyle(video);
  for (const property of layoutProperties) {
    surface.style.setProperty(property, style.getPropertyValue(property));
  }
  surface.hidden = style.display === "none";
  return style;
}

// Keep video as the playback clock and display only a buffered, validated RGBA frame.
export function guardSpriteVideo(video, onPaint) {
  const existing = frames.get(video);
  if (existing) {
    if (onPaint && existing.onPaint !== onPaint) {
      existing.onPaint = onPaint;
      existing.paint(true);
    }
    return;
  }
  if (!video.matches(selector)) return;
  const isOperator = video.classList.contains("operator-video");
  const defaultPaintSize = isOperator ? 512 : 256;
  const surface = document.createElement("canvas");
  surface.className = "sprite-frame";
  surface.setAttribute("aria-hidden", "true");
  surface.width = surface.height = defaultPaintSize;
  const output = surface.getContext("2d");
  const buffer = document.createElement("canvas");
  buffer.width = buffer.height = defaultPaintSize;
  const staging = buffer.getContext("2d");
  const sample = document.createElement("canvas");
  sample.width = sample.height = sampleSize;
  const analysis = sample.getContext("2d", { willReadFrequently: true });
  let onFrame;
  let callback = null;
  let retry = null;
  let lastTime = -1;
  let lastSource = "";
  let stopped = false;
  let posted = false;
  let boxWidth = 0;
  let boxHeight = 0;
  let bottomAligned = false;
  const events = ["loadeddata", "seeked", "playing", "play", "pause", "ended"];

  function updateLayout() {
    const style = syncSurface(video, surface);
    boxWidth = parseFloat(style.width);
    boxHeight = parseFloat(style.height);
    bottomAligned = style.objectPosition.endsWith("100%");
  }

  const handle = {
    surface,
    onPaint,
    onVisibility: refresh,
    onFrame(listener) {
      onFrame = listener;
      refresh();
    },
    paint(force = false) {
      if (!video.isConnected) return false;
      if (surface.previousElementSibling !== video) {
        video.after(surface);
        updateLayout();
      }
      if (video.readyState < 2 || video.seeking || !video.videoWidth || (!onFrame && !video.getClientRects().length)) return false;
      if (!boxWidth || !boxHeight) updateLayout();
      const source = video.currentSrc;
      if (!force && video.currentTime === lastTime && source === lastSource) return false;
      if (!boxWidth || !boxHeight) return false;
      // The map magnifies this sprite after painting. Keep its decoded detail.
      const paintSize = video.closest(".hunter-foreign-colossal")
        ? Math.max(video.videoWidth, video.videoHeight)
        : defaultPaintSize;
      if (buffer.width !== paintSize) buffer.width = buffer.height = paintSize;
      const fit = Math.min(boxWidth / video.videoWidth, boxHeight / video.videoHeight);
      const width = video.videoWidth * fit / boxWidth * paintSize;
      const height = video.videoHeight * fit / boxHeight * paintSize;
      const y = bottomAligned ? paintSize - height : (paintSize - height) / 2;
      let pixels;
      try {
        staging.clearRect(0, 0, paintSize, paintSize);
        staging.drawImage(video, (paintSize - width) / 2, y, width, height);
        analysis.clearRect(0, 0, sampleSize, sampleSize);
        analysis.drawImage(buffer, 0, 0, sampleSize, sampleSize);
        pixels = analysis.getImageData(0, 0, sampleSize, sampleSize).data;
        if (isWhiteFrame(pixels)) return false;
        // A transparent decode can arrive mid-clip, including during a loop.
        if (isOperator && !pixels.some((alpha, index) => index % 4 === 3 && alpha >= 112)) return false;
        if (surface.width !== paintSize) surface.width = surface.height = paintSize;
        output.globalCompositeOperation = "copy";
        output.drawImage(buffer, 0, 0);
        lastTime = video.currentTime;
        lastSource = source;
      } catch {
        // Keep the last validated frame while a decoder is temporarily unreadable.
        return false;
      }
      posted = true;
      const listener = onFrame;
      onFrame = null;
      listener?.();
      handle.onPaint?.(video, pixels, sampleSize);
      return true;
    },
    stop() {
      stopped = true;
      if (callback !== null) video.cancelVideoFrameCallback?.(callback);
      window.clearTimeout(retry);
      events.forEach(event => video.removeEventListener(event, refresh));
      attributes.disconnect();
      sizeObserver.disconnect();
      surface.remove();
    },
    get painted() { return posted; },
  };
  function schedule() {
    if (stopped || callback !== null || retry !== null || (!onFrame && !video.getClientRects().length)) return;
    if (typeof video.requestVideoFrameCallback === "function") {
      callback = video.requestVideoFrameCallback(() => {
        callback = null;
        window.clearTimeout(retry);
        retry = null;
        handle.paint();
        if (!video.paused || onFrame) schedule();
      });
    }
    // Some Chromium builds suppress frame callbacks for detached or clipped media.
    retry = window.setTimeout(() => {
      retry = null;
      if (callback !== null) video.cancelVideoFrameCallback?.(callback);
      callback = null;
      handle.paint();
      if (!video.paused || onFrame) schedule();
    }, 40);
  }
  function refresh() {
    handle.paint(true);
    schedule();
  }
  const attributes = new MutationObserver(updateLayout);
  const sizeObserver = new ResizeObserver(() => {
    updateLayout();
    refresh();
  });
  frames.set(video, handle);
  video.after(surface);
  updateLayout();
  attributes.observe(video, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
  sizeObserver.observe(video);
  events.forEach(event => video.addEventListener(event, refresh));
  refresh();
}

export function watchSpriteVideos(root, onPaint) {
  const guard = video => guardSpriteVideo(video, onPaint);
  const visit = (node, apply) => {
    if (!(node instanceof Element)) return;
    if (node.matches(selector)) apply(node);
    node.querySelectorAll(selector).forEach(apply);
  };
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes") {
        if (record.target.matches(".sprite-frame")) continue;
        visit(record.target, video => frames.get(video)?.onVisibility());
        continue;
      }
      for (const node of record.removedNodes) visit(node, video => {
        if (!root.contains(video)) releaseSpriteVideo(video);
      });
      for (const node of record.addedNodes) visit(node, video => {
        if (!root.contains(video)) return;
        guard(video);
        frames.get(video)?.paint();
      });
    }
  });
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["display", "hidden"] });
  visit(root, guard);
  return () => {
    observer.disconnect();
    visit(root, releaseSpriteVideo);
  };
}

export function releaseSpriteVideo(video) {
  frames.get(video)?.stop();
  frames.delete(video);
}

export function spriteSurface(video) {
  const frame = frames.get(video);
  return frame?.painted ? frame.surface : null;
}

export function onSpriteFrame(video, listener) {
  guardSpriteVideo(video);
  frames.get(video)?.onFrame(listener);
}
