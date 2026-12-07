const MINE_ATTACK = "assets/player-tools/mine-trigger.webm";
const MINE_DIE = "assets/player-tools/mine-spent.webm";
const MINE_BURST = "assets/player-tools/mine-burst.webp";
const BURST_DURATION = 580;

export function createCounterMineEffects(layer) {
  const active = new Set();

  function play({ x, y }, reveal = null) {
    const effect = document.createElementNS(layer.namespaceURI, "g");
    effect.setAttribute("class", "counter-mine-effect");
    effect.setAttribute("transform", `translate(${x} ${y})`);
    const box = reveal?.box || { x: -155, y: -234.4, width: 310, height: 310 };
    const burstSize = 150 * (reveal?.burstScale ?? 1);
    effect.innerHTML = `
      <foreignObject x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}">
        <video xmlns="http://www.w3.org/1999/xhtml" class="counter-mine-video" muted playsinline></video>
      </foreignObject>
      <image class="counter-mine-burst" href="${MINE_BURST}" x="${-burstSize / 2}" y="${-burstSize * .745}" width="${burstSize}" height="${burstSize}"/>
    `;
    const video = effect.querySelector("video");
    let clipTimer;
    let burstTimer;
    let burstComplete = false;
    let videoComplete = false;
    let clip;

    function dispose() {
      clip?.abort();
      window.clearTimeout(clipTimer);
      window.clearTimeout(burstTimer);
      video.pause();
      video.removeAttribute("src");
      video.load();
      effect.remove();
      active.delete(dispose);
    }

    function playClip(phase, url, timeout, done) {
      effect.dataset.phase = phase;
      const events = new AbortController();
      clip = events;
      const advance = () => {
        if (events.signal.aborted) return;
        events.abort();
        window.clearTimeout(clipTimer);
        done();
      };
      video.addEventListener("ended", advance, { signal: events.signal });
      video.addEventListener("error", advance, { signal: events.signal });
      clipTimer = window.setTimeout(advance, timeout);
      video.src = url;
      video.play().catch(advance);
    }

    function playBurst() {
      effect.classList.add("is-bursting");
      burstTimer = window.setTimeout(() => {
        burstComplete = true;
        if (videoComplete) dispose();
      }, BURST_DURATION);
    }

    function finishVideo() {
      videoComplete = true;
      video.hidden = true;
      video.pause();
      if (burstComplete) dispose();
    }

    function playBurstAndDie() {
      playBurst();
      playClip("die", MINE_DIE, 950, finishVideo);
    }

    active.add(dispose);
    layer.append(effect);
    video.muted = true;
    if (reveal) {
      const explode = () => {
        effect.dataset.phase = "burst";
        finishVideo();
        playBurst();
      };
      if (reveal.url) playClip("reveal", reveal.url, 2400, explode);
      else explode();
    } else playClip("attack", MINE_ATTACK, 3200, playBurstAndDie);
  }

  return {
    play,
    clear: () => active.forEach((dispose) => dispose()),
  };
}
