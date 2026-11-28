const SVG_NS = "http://www.w3.org/2000/svg";
const MAX_IMAGES = 7;
const MAX_FRAME_SIZE = 160;
const LIFETIME_MS = 440;
const FADE = [
  { opacity: .46, filter: "sepia(.82) saturate(2.4) hue-rotate(120deg) brightness(1.3) drop-shadow(0 0 2px #70e6cf)" },
  { offset: .4, opacity: .27, filter: "sepia(.9) saturate(2.6) hue-rotate(165deg) brightness(1.36) drop-shadow(0 0 2px #80a7f2)" },
  { offset: .72, opacity: .13, filter: "sepia(.9) saturate(2.6) hue-rotate(213deg) brightness(1.36) drop-shadow(0 0 2px #a48bf0)" },
  { opacity: 0, filter: "sepia(.9) saturate(2.6) hue-rotate(218deg) brightness(1.36) drop-shadow(0 0 2px #a48bf0)" },
];

export function createWoodsplitAfterimages(spriteSurface) {
  let canvas;
  let layer;
  let mapKey;

  function clear() {
    layer?.replaceChildren();
    layer?.remove();
    mapKey = undefined;
  }

  function mount(svg, key) {
    if (key !== mapKey) clear();
    if (!layer?.childElementCount) return;
    const actorLayer = svg.querySelector(".actor-layer");
    if (actorLayer && layer.nextElementSibling !== actorLayer) actorLayer.before(layer);
  }

  function capture(svg, key, token) {
    const video = token?.querySelector(".hunter-video-active") || token?.querySelector(".hunter-video:not(.hunter-video-next)");
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false;
    const matrix = svg.getScreenCTM();
    const rect = video.getBoundingClientRect();
    if (!matrix || !rect.width || !rect.height) return false;
    const inverse = matrix.inverse();
    const topLeft = new DOMPoint(rect.left, rect.top).matrixTransform(inverse);
    const bottomRight = new DOMPoint(rect.right, rect.bottom).matrixTransform(inverse);
    const boxWidth = bottomRight.x - topLeft.x;
    const boxHeight = bottomRight.y - topLeft.y;
    const painted = spriteSurface(video);
    if (!painted) return false;
    const facingLeft = video.classList.contains("hunter-facing-left");

    canvas ??= document.createElement("canvas");
    canvas.width = canvas.height = MAX_FRAME_SIZE;
    const ctx = canvas.getContext("2d");
    let frame;
    try {
      if (facingLeft) ctx.setTransform(-1, 0, 0, 1, canvas.width, 0);
      ctx.drawImage(painted, 0, 0, canvas.width, canvas.height);
      frame = canvas.toDataURL();
    } catch {
      // A frame can become unreadable during a decoder switch. Try again on a later tick.
      return false;
    }

    if (key !== mapKey) clear();
    mapKey = key;
    if (!layer) {
      layer = document.createElementNS(SVG_NS, "g");
      layer.classList.add("woodsplit-afterimages");
      layer.setAttribute("aria-hidden", "true");
      layer.setAttribute("pointer-events", "none");
    }
    const image = document.createElementNS(SVG_NS, "image");
    image.setAttribute("href", frame);
    image.setAttribute("x", topLeft.x);
    image.setAttribute("y", topLeft.y);
    image.setAttribute("width", boxWidth);
    image.setAttribute("height", boxHeight);
    image.setAttribute("preserveAspectRatio", "none");
    if (layer.childElementCount >= MAX_IMAGES) layer.firstElementChild.remove();
    layer.append(image);
    mount(svg, key);
    const fade = image.animate(FADE, { duration: LIFETIME_MS, easing: "ease-out", fill: "both" });
    fade.onfinish = () => {
      image.remove();
      if (!layer.childElementCount) layer.remove();
    };
    return true;
  }

  return { capture, mount, clear };
}
