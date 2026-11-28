const FLASH_DURATION = 2400;
const FLASH_PALETTES = [
  { name: "coral", ray: "255 143 106", core: "255 237 188", wash: "111 73 64" },
  { name: "blue", ray: "91 158 255", core: "209 248 255", wash: "48 62 116" },
  { name: "teal", ray: "102 225 200", core: "250 247 171", wash: "49 88 87" },
  { name: "gold", ray: "255 178 78", core: "255 241 174", wash: "123 87 54" },
  { name: "pink", ray: "244 102 177", core: "255 214 244", wash: "111 43 87" },
];

function flashRayStops(count, spread) {
  const sector = 360 / count;
  return Array.from({ length: count }, (_, index) => {
    const angle = sector * (index + .5 + (Math.random() - .5) * .45);
    const breadth = .3 + Math.random() * sector * spread;
    const opacity = .24 + Math.random() * .72;
    return [
      `transparent ${angle - breadth}deg`,
      `rgb(var(--flash-ray) / ${opacity * .42}) ${angle - breadth * .48}deg`,
      `rgb(var(--flash-ray) / ${opacity}) ${angle}deg`,
      `rgb(var(--flash-ray) / ${opacity * .24}) ${angle + breadth * .62}deg`,
      `transparent ${angle + breadth}deg`,
    ].join(", ");
  }).join(", ");
}

export function createCounterFlash(overlay, mapSvg) {
  let animation = null;
  let origin = null;
  let paletteBag = [];
  let previousPalette = null;

  function nextPalette() {
    if (!paletteBag.length) {
      paletteBag = [...FLASH_PALETTES];
      for (let index = paletteBag.length - 1; index > 0; index -= 1) {
        const other = Math.floor(Math.random() * (index + 1));
        [paletteBag[index], paletteBag[other]] = [paletteBag[other], paletteBag[index]];
      }
      const last = paletteBag.length - 1;
      if (paletteBag[last] === previousPalette) {
        [paletteBag[0], paletteBag[last]] = [paletteBag[last], paletteBag[0]];
      }
    }
    previousPalette = paletteBag.pop();
    return previousPalette;
  }
  const position = () => {
    const matrix = mapSvg.getScreenCTM();
    if (!matrix || !origin) return;
    const point = new DOMPoint(origin.x, origin.y).matrixTransform(matrix);
    const bounds = overlay.getBoundingClientRect();
    overlay.style.setProperty("--flash-x", `${point.x - bounds.left}px`);
    overlay.style.setProperty("--flash-y", `${point.y - bounds.top}px`);
  };
  const observer = new ResizeObserver(position);

  function clear() {
    animation?.cancel();
    animation = null;
    origin = null;
    observer.disconnect();
    window.removeEventListener("scroll", position, true);
    overlay.hidden = true;
  }

  function show(point) {
    clear();
    const palette = nextPalette();
    overlay.dataset.palette = palette.name;
    overlay.style.setProperty("--flash-ray", palette.ray);
    overlay.style.setProperty("--flash-core", palette.core);
    overlay.style.setProperty("--flash-wash", palette.wash);
    overlay.style.setProperty("--flash-rays", flashRayStops(25, .21));
    overlay.style.setProperty("--flash-ray-details", flashRayStops(43, .07));
    overlay.style.setProperty("--flash-angle", `${Math.random() * 360}deg`);
    origin = point;
    overlay.hidden = false;
    position();
    observer.observe(mapSvg);
    observer.observe(overlay);
    window.addEventListener("scroll", position, { capture: true, passive: true });

    const peak = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? .72 : 1;
    animation = overlay.animate([
      { opacity: peak * .2, offset: 0, easing: "ease-out" },
      { opacity: peak, offset: .0125 },
      { opacity: peak, offset: .48, easing: "ease-in" },
      { opacity: peak * .84, offset: .7, easing: "ease-out" },
      { opacity: 0, offset: 1 },
    ], { duration: FLASH_DURATION, fill: "both" });
    animation.onfinish = clear;
  }

  return { show, clear };
}
