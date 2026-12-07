import { applySpriteOutline } from "../tools/outline-distance.mjs";
import { removeFlatSpriteBackground } from "./sprite-background.mjs";

let writerPromise;
function webmWriter() {
  writerPromise ||= (async () => {
    for (const file of ["ArrayBufferDataStream","BlobBuffer","WebMWriter"]) {
      await import("../node_modules/webm-writer/"+file+".js");
    }
    return window.WebMWriter;
  })().catch(error => { writerPromise = null; throw error; });
  return writerPromise;
}

function mediaEvent(video, name, change) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener(name, done);
      video.removeEventListener("error", failed);
    };
    const done = () => { cleanup(); resolve(); };
    const failed = () => { cleanup(); reject(Error("无法解码 WebM 动画。")); };
    const timer = setTimeout(failed, 20000);
    video.addEventListener(name, done);
    video.addEventListener("error", failed);
    change();
  });
}

// WebP converts black/white RGB grayscale to video-range Y (16..235).
// WebM alpha stores literal Y values (0..255). Encode that plane directly.
function alphaEncoder(width, height) {
  const size = width * height;
  const plane = new Uint8Array(size + 2 * Math.ceil(width/2) * Math.ceil(height/2));
  plane.fill(128, size);
  let output, failure;
  const encoder = new VideoEncoder({
    output(chunk) {
      const bytes = new Uint8Array(20 + chunk.byteLength + (chunk.byteLength % 2));
      const header = new DataView(bytes.buffer);
      bytes.set([82,73,70,70],0); header.setUint32(4,bytes.length-8,true);
      bytes.set([87,69,66,80,86,80,56,32],8); header.setUint32(16,chunk.byteLength,true);
      chunk.copyTo(bytes.subarray(20,20+chunk.byteLength));
      let binary="";
      for (let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
      output="data:image/webp;base64,"+btoa(binary);
    },
    error(error) { failure=error; }
  });
  encoder.configure({codec:"vp8",width,height,bitrate:Math.max(1000000,width*height*15),framerate:30,latencyMode:"realtime"});
  return {
    async next(timestamp) {
      const frame = new VideoFrame(plane,{format:"I420",codedWidth:width,codedHeight:height,timestamp});
      try { encoder.encode(frame,{keyFrame:true}); } finally { frame.close(); }
      await encoder.flush();
      if (failure) throw failure;
      return output;
    },
    plane,
    close() { if (encoder.state!=="closed") encoder.close(); }
  };
}

export async function encodeOutlinedWebm(file, radius, onProgress) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    throw Error("当前浏览器无法编码透明动画。请用新版 Edge 或 Chrome 在本机预览地址打开，或在桌面版导入。");
  }
  const Writer = await webmWriter();
  let alpha;
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "auto"; video.muted = true;
  try {
    await mediaEvent(video, "loadeddata", () => { video.src = url; });
    if (!Number.isFinite(video.duration)) {
      await mediaEvent(video,"seeked", () => { video.currentTime = Number.MAX_SAFE_INTEGER; });
    }
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) throw Error("无法读取动画时长。");
    const width = video.videoWidth, height = video.videoHeight;
    const surface = (alpha) => {
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      return canvas.getContext("2d", { alpha, willReadFrequently: true });
    };
    const original = surface(true), color = surface(false);
    alpha = alphaEncoder(width,height);
    const writer = new Writer({frameRate:30, transparent:true, quality:.94, alphaQuality:.99});
    const frames = Math.max(1, Math.ceil(duration*30));
    for (let i=0; i<frames; i++) {
      const time = i/30;
      if (Math.abs(video.currentTime-time) > .00001) await mediaEvent(video,"seeked", () => { video.currentTime=time; });
      original.clearRect(0,0,width,height);
      original.drawImage(video,0,0);
      const pixels = original.getImageData(0,0,width,height);
      removeFlatSpriteBackground(pixels.data, width, height);
      applySpriteOutline(pixels.data,width,height,radius);
      for (let j=0; j<pixels.data.length; j+=4) {
        const opacity=pixels.data[j+3];
        alpha.plane[j/4]=opacity;
        pixels.data[j+3]=255;
      }
      color.putImageData(pixels,0,0);
      writer.addFrame(color.canvas,await alpha.next(Math.round(time*1000000)),1000*Math.min(1/30,duration-time));
      onProgress?.((i+1)/frames);
    }
    return await writer.complete();
  } finally { alpha?.close(); video.removeAttribute("src"); video.load(); URL.revokeObjectURL(url); }
}
