export const S_PURSUIT_SPEED = 60;
export const S_PURSUIT_CATCH_DISTANCE = 6;
export const S_PURSUIT_COUNTDOWN_MS = 3000;

export function farthestMapNode(entries, target) {
  if (!Array.isArray(entries) || !entries.length || !Number.isFinite(Number(target?.x)) || !Number.isFinite(Number(target?.y))) return null;
  return entries.reduce((farthest, entry) => {
    if (!entry?.point || !Number.isFinite(Number(entry.point.x)) || !Number.isFinite(Number(entry.point.y))) return farthest;
    if (!farthest || pointDistance(entry.point, target) > pointDistance(farthest.point, target)) return entry;
    return farthest;
  }, null);
}

export function pointDistance(from, to) {
  return Math.hypot(Number(to?.x) - Number(from?.x), Number(to?.y) - Number(from?.y));
}

export function bottomAlignedContentCenter(rect, contentWidth, contentHeight) {
  const width = Number(rect?.width);
  const height = Number(rect?.height);
  const sourceWidth = Number(contentWidth);
  const sourceHeight = Number(contentHeight);
  if (![width, height, sourceWidth, sourceHeight].every(Number.isFinite)
    || width <= 0 || height <= 0 || sourceWidth <= 0 || sourceHeight <= 0) return null;
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  const renderedWidth = sourceWidth * scale;
  const renderedHeight = sourceHeight * scale;
  return {
    x: Number(rect.left || 0) + (width - renderedWidth) / 2 + renderedWidth / 2,
    y: Number(rect.top || 0) + height - renderedHeight / 2,
  };
}

export function movePointToward(from, to, distance) {
  const dx = Number(to?.x) - Number(from?.x);
  const dy = Number(to?.y) - Number(from?.y);
  const remaining = Math.hypot(dx, dy);
  if (!Number.isFinite(remaining) || remaining === 0) return { ...from };
  const step = Math.min(remaining, Math.max(0, Number(distance) || 0));
  return { x: Number(from.x) + dx / remaining * step, y: Number(from.y) + dy / remaining * step };
}

export function countdownSeconds(deadline, now) {
  return Math.max(0, Math.ceil((Number(deadline) - Number(now)) / 1000));
}

export function resetContactCountdown(pursuit) {
  if (!pursuit || pursuit.status === "caught") return false;
  const phase = pursuit.status === "paused" ? pursuit.resumeStatus : pursuit.status;
  if (!["grabbing", "countdown"].includes(phase)) return false;
  if (pursuit.status === "paused") pursuit.resumeStatus = "releasing";
  else pursuit.status = "releasing";
  pursuit.countdownEndsAt = 0;
  pursuit.shownSeconds = 0;
  pursuit.lastFrameAt = 0;
  return true;
}

export function beginContactGrab(pursuit) {
  if (!pursuit || pursuit.status !== "chasing") return false;
  pursuit.status = "grabbing";
  pursuit.countdownEndsAt = 0;
  pursuit.lastFrameAt = 0;
  return true;
}

// Advance only when the matching clip ends. Stale callbacks, paused playback
// and repeated redraws cannot skip a phase or start the countdown early.
export function completePursuitAnimation(pursuit, animation, now) {
  if (!pursuit) return false;
  if (pursuit.status === "grabbing" && animation === "grab_begin") {
    pursuit.status = "countdown";
    pursuit.countdownEndsAt = now + S_PURSUIT_COUNTDOWN_MS;
    pursuit.shownSeconds = 3;
  } else if (pursuit.status === "releasing" && animation === "grab_end") {
    pursuit.status = "angry";
  } else if (pursuit.status === "angry" && animation === "angry") {
    pursuit.status = "chasing";
  } else return false;
  pursuit.lastFrameAt = 0;
  return true;
}

export function pursuitAnimation(pursuit) {
  const phase = pursuit?.status === "paused" ? pursuit.resumeStatus : pursuit?.status;
  return ({ grabbing: "grab_begin", countdown: "grab_loop", caught: "grab_loop", releasing: "grab_end", angry: "angry" })[phase] || "idle";
}

export function setPursuitPaused(pursuit, paused) {
  if (!pursuit || pursuit.status === "caught") return false;
  if (paused) {
    if (pursuit.status === "paused") return false;
    pursuit.resumeStatus = pursuit.status === "countdown" ? "grabbing" : pursuit.status;
    pursuit.status = "paused";
    pursuit.countdownEndsAt = 0;
    pursuit.shownSeconds = 0;
    pursuit.lastFrameAt = 0;
    return true;
  }
  if (pursuit.status !== "paused") return false;
  pursuit.status = pursuit.resumeStatus || "chasing";
  delete pursuit.resumeStatus;
  pursuit.countdownEndsAt = 0;
  pursuit.shownSeconds = 0;
  pursuit.lastFrameAt = 0;
  return true;
}
