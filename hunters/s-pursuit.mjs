export const S_PURSUIT_SPEED = 20;
export const S_PURSUIT_SLOW_MULTIPLIER = .02;
export const S_PURSUIT_CATCH_DISTANCE = 6;
export const S_PURSUIT_COUNTDOWN_MS = 5000;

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

// Index fingertip keyframes in the 384 × 384 hand clips. These spans include
// poses where another finger extends past the index in the silhouette.
const INDEX_FINGER_TRACKS = {
  grab_begin: { start: 0, interval: .1, points: [
    [195, 231], [171, 225], [147, 219], [147, 219], [153, 181], [154, 156],
    [150, 155], [158, 158], [177, 165], [177, 165], [177, 165], [177, 165],
  ] },
  grab_end: { start: 0, interval: .1, points: [
    [179, 165], [169, 174], [153, 187], [140, 184], [145, 181], [148, 176],
    [145, 181], [146, 220], [141, 237], [165, 243], [189, 243], [207, 243],
    [207, 237], [207, 237], [201, 231], [201, 231], [201, 231],
  ] },
  angry: { start: 0, interval: .1, points: [
    [201, 243], [189, 267], [207, 231], [219, 207], [225, 201], [213, 219],
    [205, 286], [243, 303], [255, 315], [249, 303], [249, 291], [243, 297],
    [255, 309], [231, 291], [207, 285], [201, 225], [207, 225], [201, 231],
    [201, 237],
  ] },
  idle: { start: 15.75, interval: .25, points: [
    [195, 237], [177, 261], [171, 291], [176, 320], [190, 330], [201, 331],
    [195, 307], [201, 313], [201, 309], [189, 291], [201, 287], [183, 231],
    [195, 207], [201, 201], [207, 201], [214, 197], [213, 207], [201, 207],
    [197, 206], [191, 219], [190, 229], [191, 231],
  ] },
};

export function pursuitFingertip(animation, time, pixels, size) {
  const track = INDEX_FINGER_TRACKS[animation];
  time ??= track?.start;
  if (track && (animation !== "idle" || time >= track.start && time <= track.start + track.interval * (track.points.length - 1))) {
    const frame = Math.max(0, Math.min(track.points.length - 1, (time - track.start) / track.interval));
    const index = Math.floor(frame);
    const [x, y] = track.points[index];
    const [nextX, nextY] = track.points[index + 1] || track.points[index];
    const fraction = frame - index;
    return { x: (x + (nextX - x) * fraction) / 384, y: (y + (nextY - y) * fraction) / 384 };
  }
  if (!pixels) return null;
  let tip = null;
  let bestScore = Infinity;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (pixels[(y * size + x) * 4 + 3] < 192) continue;
      const score = x + y * .6;
      if (score >= bestScore) continue;
      bestScore = score;
      tip = { x: (x + .5) / size, y: (y + .5) / size };
    }
  }
  return tip;
}

export function resetContactCountdown(pursuit) {
  if (!pursuit || !["grabbing", "countdown"].includes(pursuit.status)) return false;
  pursuit.status = "releasing";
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

// Advance only when the matching clip ends.
export function completePursuitAnimation(pursuit, animation, now) {
  if (!pursuit) return false;
  if (pursuit.status === "grabbing" && animation === "grab_begin") {
    pursuit.status = "countdown";
    pursuit.countdownEndsAt = now + S_PURSUIT_COUNTDOWN_MS;
    pursuit.shownSeconds = S_PURSUIT_COUNTDOWN_MS / 1000;
  } else if (pursuit.status === "releasing" && animation === "grab_end") {
    pursuit.status = "angry";
  } else if (pursuit.status === "angry" && animation === "angry") {
    pursuit.status = "chasing";
  } else return false;
  pursuit.lastFrameAt = 0;
  return true;
}

export function pursuitAnimation(pursuit) {
  return ({ grabbing: "grab_begin", countdown: "grab_begin", caught: "grab_begin", releasing: "grab_end", angry: "angry" })[pursuit?.status] || "idle";
}

export function restorePursuitClock(pursuit, now) {
  if (!pursuit) return;
  if (pursuit.status === "countdown") pursuit.countdownEndsAt += now;
  if (pursuit.status !== "paused") return;
  pursuit.status = pursuit.resumeStatus === "countdown" ? "grabbing" : pursuit.resumeStatus || "chasing";
  delete pursuit.resumeStatus;
  pursuit.slowed = true;
}
