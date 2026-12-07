"use strict";

// A worker (started by bookmarks.js, "Card images, shrunk to the size they're shown at"): shrinks an
// image to `width` pixels wide, keeping its shape, off the page's thread. Decoding big photos at full
// size while scrolling is what made the card grids stall.
// Gets { id, blob, width, transparent }; answers { id, blob } (JPEG, or WebP when the source can be
// transparent) or { id, error } when the image can't be decoded here (the page then shows the file itself).

self.onmessage = async ({ data: { id, blob, width, transparent } }) => {
  try {
    // resizeWidth lets the decoder skip most of the work (a JPEG decodes straight to 1/2, 1/4, 1/8 size).
    const bitmap = await createImageBitmap(blob, { resizeWidth: width, resizeQuality: "high", imageOrientation: "from-image" });
    // A browser that ignored resizeWidth (or applied it before turning the image upright): scale here.
    const scale = Math.min(1, width / bitmap.width);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    // JPEG has no transparency. (A browser that can't write WebP writes PNG.)
    const out = await canvas.convertToBlob(transparent ? { type: "image/webp", quality: 0.86 } : { type: "image/jpeg", quality: 0.86 });
    self.postMessage({ id, blob: out });
  } catch (e) {
    self.postMessage({ id, error: String((e && e.message) || e) });
  }
};
