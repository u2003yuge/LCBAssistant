const ACTION_VARIANTS = Object.freeze(["a_", "b_"]);

function hasAnimation(animations, name) {
  return Boolean(name && animations?.[name]?.path);
}

export function resolveHunterAnimationName(animations, requestedName) {
  const requested = String(requestedName || "idle");
  if (hasAnimation(animations, requested)) return requested;

  if (["idle", "move", "attack", "die"].includes(requested)) {
    for (const prefix of ACTION_VARIANTS) {
      const variant = `${prefix}${requested}`;
      if (hasAnimation(animations, variant)) return variant;
    }
    for (const suffix of ["_a", "_b"]) {
      const variant = `${requested}${suffix}`;
      if (hasAnimation(animations, variant)) return variant;
    }
  }

  if (requested === "idle") {
    for (const name of ["default", "a_default", "b_default"]) {
      if (hasAnimation(animations, name)) return name;
    }
  }
  for (const name of ["idle", "a_idle", "b_idle", "default", "a_default", "b_default"]) {
    if (hasAnimation(animations, name)) return name;
  }
  return Object.keys(animations || {})[0] || requested;
}

// Forecasts and cards use the same resting form as the hunter's rule class.
// In particular, "idle" for the Last Knight is its mounted Move_2 clip.
export function resolveHunterRestAnimation(hunter, animations, visual = {}) {
  const requested = hunter?.id === "a3" ? "skill_idle_a"
    : hunter?.animationFor?.("idle", visual) || "idle";
  return resolveHunterAnimationName(animations, requested);
}
