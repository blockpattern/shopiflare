// Makes a thumbnail ("poster") for an uploaded video by grabbing one frame in the browser. The Worker never touches images:
// the frame is encoded as WebP here and uploaded through the normal image path (so it gets the usual width variants).
import { uploadFile } from "./media-picker.js";

const MAX_W = 1280;

function waitFor(el, ok, bad, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => done(new Error("timeout")), ms);
    const done = (err) => { clearTimeout(t); el.removeEventListener(ok, onOk); el.removeEventListener(bad, onBad); err ? reject(err) : resolve(); };
    const onOk = () => done();
    const onBad = () => done(new Error("error"));
    el.addEventListener(ok, onOk, { once: true });
    el.addEventListener(bad, onBad, { once: true });
  });
}

/** Chooses a moment that is rarely a black first frame: a quarter of the way in, at most one second. */
export const frameTime = (duration) => (Number.isFinite(duration) && duration > 0 ? Math.max(0.1, Math.min(1, duration / 4)) : 0.1);

/** Draws one frame of the video at `url` (same origin) and returns a WebP File. Throws an Error with a plain message. */
export async function captureVideoFrame(url, baseName = "video") {
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  v.src = url;
  try {
    try { await waitFor(v, "loadedmetadata", "error", 20000); } catch { throw new Error("This browser can't read that video (it may not be H.264). Choose a thumbnail image instead."); }
    try {
      v.currentTime = frameTime(v.duration);
      await waitFor(v, "seeked", "error", 20000);
    } catch { throw new Error("Couldn't read a frame from the video. Choose a thumbnail image instead."); }
    const w0 = v.videoWidth, h0 = v.videoHeight;
    if (!w0 || !h0) throw new Error("The video has no picture size. Choose a thumbnail image instead.");
    const scale = Math.min(1, MAX_W / w0);
    const c = document.createElement("canvas");
    c.width = Math.round(w0 * scale);
    c.height = Math.round(h0 * scale);
    c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, "image/webp", 0.85));
    if (!blob || blob.type !== "image/webp") throw new Error("This browser can't encode WebP. Try a current Chrome, Edge, Firefox or Safari.");
    return new File([blob], `${String(baseName).replace(/\.[^.]+$/, "") || "video"}-thumbnail.webp`, { type: "image/webp" });
  } finally {
    v.removeAttribute("src");
    v.load();
  }
}

/** Captures a frame and uploads it. Returns the normalised asset ({ r2Key, url, ... }) of the thumbnail. */
export async function makePosterFromVideo(videoUrl, { name = "video", alt = "", onProgress } = {}) {
  const file = await captureVideoFrame(videoUrl, name);
  return uploadFile(file, { kind: "image", alt, onProgress });
}
