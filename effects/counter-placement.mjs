const ASSETS = "assets/player-tools/";
const SIZE = 160;
const WATER_WINDUP_MS = 140;
const WATER_SPEED = .36;

export function counterPlacementSpriteBox(item) {
  const anchorX = item === "instinct" ? .46 : .5;
  const size = item === "instinct" ? 208 : SIZE;
  const anchorY = item === "water" ? .77 : .803;
  return `x="${-size * anchorX}" y="${-size * anchorY}" width="${size}" height="${size}"`;
}
export const WATER_CANNON_POSES = Object.freeze({
  up: { clip: "water-fire-back", mirror: "" },
  down: { clip: "water-fire-back", mirror: "scaleY(-1)" },
  right: { clip: "water-fire-front", mirror: "" },
  left: { clip: "water-fire-front", mirror: "scaleX(-1)" },
});

export function createCounterPlacementEffects(layer) {
  const sprites = new Set();
  let instinct;
  let water;
  let waterShot;

  function position(sprite, point) {
    sprite.group.setAttribute("transform", `translate(${point.x} ${point.y})`);
  }

  function create(item, placement, point) {
    const group = document.createElementNS(layer.namespaceURI, "g");
    group.dataset.counterSprite = item;
    group.dataset.nodeId = placement.nodeId;
    group.innerHTML = `<foreignObject ${counterPlacementSpriteBox(item)}>
      <video xmlns="http://www.w3.org/1999/xhtml" class="counter-placement-video" playsinline></video>
    </foreignObject>`;
    const video = group.querySelector("video");
    video.muted = true;
    video.poster = `${ASSETS}${item}.png`;
    const sprite = { group, video, placement: { ...placement, item } };
    sprites.add(sprite);
    position(sprite, point);
    layer.append(group);
    return sprite;
  }

  function remove(sprite) {
    if (!sprite) return;
    sprite.events?.abort();
    sprite.video.pause();
    sprite.video.removeAttribute("src");
    sprite.video.load();
    sprite.group.remove();
    sprites.delete(sprite);
  }

  function play(sprite, phase, clip, { loop = false, done = () => {} } = {}) {
    const { group, video } = sprite;
    sprite.events?.abort();
    const { signal } = sprite.events = new AbortController();
    const finish = () => {
      if (signal.aborted) return;
      sprite.events.abort();
      done();
    };
    group.dataset.phase = phase;
    video.loop = loop;
    video.addEventListener("ended", finish, { signal });
    video.addEventListener("error", finish, { signal });
    video.src = `${ASSETS}${clip}.webm`;
    video.play().catch(finish);
  }

  function expireInstinct() {
    const sprite = instinct;
    instinct = undefined;
    if (sprite) play(sprite, "end", "instinct-end", { done: () => remove(sprite) });
  }

  function sync(locate, target, pendingWater, startInstinct) {
    for (const sprite of sprites) {
      const point = locate(sprite.placement);
      if (point) position(sprite, point);
      else remove(sprite);
    }
    if (instinct && !sprites.has(instinct)) instinct = undefined;
    if (water && !sprites.has(water)) water = undefined;
    const instinctPoint = target && locate(target);
    if (!target) expireInstinct();
    else if (instinctPoint && !atPlacement(instinct, target)) {
      remove(instinct);
      const sprite = instinct = create("instinct", target, instinctPoint);
      const loop = () => play(sprite, "loop", "instinct-loop", { loop: true });
      if (startInstinct) play(sprite, "start", "instinct-start", { done: loop });
      else loop();
    }
    const waterPoint = pendingWater && locate(pendingWater);
    if (waterPoint && !atPlacement(water, pendingWater)) {
      remove(water);
      water = create("water", pendingWater, waterPoint);
      water.group.dataset.phase = "placed";
    } else if (!waterPoint) {
      remove(water);
      water = undefined;
    }
    if (water) aimWater(pendingWater?.direction || "up");
  }

  function atPlacement(sprite, placement) {
    return sprite?.placement.mapKey === placement.mapKey && sprite.placement.nodeId === placement.nodeId;
  }

  function aimWater(direction) {
    if (!water) return;
    const { mirror, clip } = WATER_CANNON_POSES[direction];
    water.group.dataset.direction = direction;
    water.video.style.transform = mirror;
    if (water.aimClip === clip) {
      water.video.parentElement.removeAttribute("visibility");
      return;
    }
    water.video.parentElement.setAttribute("visibility", "hidden");
    if (water.aimClip !== clip) {
      water.aimClip = clip;
      water.video.removeEventListener("playing", water.showOnAim);
      water.showOnAim = () => {
        if (water && water.aimClip === clip) water.video.parentElement.removeAttribute("visibility");
      };
      water.video.addEventListener("playing", water.showOnAim, { once: true });
      play(water, "aim", clip, { loop: true });
    }
  }

  function fireWater(direction, origin, impact, end, onPush, onFinish) {
    aimWater(direction);
    const sprite = water;
    water = undefined;
    if (sprite) play(sprite, "fire", WATER_CANNON_POSES[direction].clip, { done: () => remove(sprite) });

    const group = document.createElementNS(layer.namespaceURI, "g");
    group.setAttribute("class", "counter-water-ball");
    group.setAttribute("visibility", "hidden");
    group.innerHTML = `<g transform="translate(0 -12)"><path d="M-29 0 Q-19 -8 0 -9 L0 9 Q-19 8 -29 0Z"/>
      <circle r="11"/><path class="counter-water-glint" d="M-5 -4 Q-1 -9 5 -5"/></g>`;
    layer.append(group);
    const dx = end.x - origin.x;
    const dy = end.y - origin.y;
    const distance = Math.hypot(dx, dy);
    const contact = Math.hypot(impact.x - origin.x, impact.y - origin.y) / distance;
    const heading = Math.atan2(dy, dx) * 180 / Math.PI;
    const duration = Math.max(280, distance / WATER_SPEED);
    const startedAt = performance.now();
    const shot = waterShot = { group, frame: 0 };
    const tick = (now) => {
      const elapsed = now - startedAt - WATER_WINDUP_MS;
      if (elapsed >= 0) {
        const progress = Math.min(1, elapsed / duration);
        const point = { x: origin.x + dx * progress, y: origin.y + dy * progress };
        group.removeAttribute("visibility");
        group.setAttribute("transform", `translate(${point.x} ${point.y})`);
        group.firstElementChild.setAttribute("transform", `translate(0 -12) rotate(${heading})`);
        if (progress >= contact) onPush(point);
        if (progress === 1) {
          cancelWaterShot();
          onFinish();
          return;
        }
      }
      shot.frame = requestAnimationFrame(tick);
    };
    shot.frame = requestAnimationFrame(tick);
  }

  function cancelWaterShot() {
    if (!waterShot) return;
    cancelAnimationFrame(waterShot.frame);
    waterShot.group.remove();
    waterShot = undefined;
  }

  return {
    sync,
    aimWater,
    fireWater,
    cancelWaterShot,
    clear() {
      cancelWaterShot();
      sprites.forEach(remove);
      instinct = water = undefined;
    },
  };
}
