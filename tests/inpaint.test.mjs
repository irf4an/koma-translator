import assert from "node:assert/strict";
import {
  buildTightAiMask,
  inspectNormalBackground,
  needsAiInpaint,
  planLamaCrops,
} from "../src/offscreen/lama-inpaint.js";

function makeCanvasBuffers(width, height, fillRgb = [255, 255, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  const lums = new Uint8Array(width * height);
  const lum = (fillRgb[0] * 77 + fillRgb[1] * 150 + fillRgb[2] * 29) >> 8;
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    data[o] = fillRgb[0];
    data[o + 1] = fillRgb[1];
    data[o + 2] = fillRgb[2];
    data[o + 3] = 255;
    lums[i] = lum;
  }
  return { data, lums };
}

function addGlyphs(data, lums, width, x0, y0, w, h, rgb = [15, 15, 15]) {
  const pixels = [];
  const lum = (rgb[0] * 77 + rgb[1] * 150 + rgb[2] * 29) >> 8;
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      if ((y - y0) % 12 < 5 && (x - x0) % 10 < 6) {
        const p = y * width + x;
        const o = p * 4;
        data[o] = rgb[0];
        data[o + 1] = rgb[1];
        data[o + 2] = rgb[2];
        lums[p] = lum;
        pixels.push(p);
      }
    }
  }
  return { x: x0, y: y0, w, h, medH: 18, blobs: [{ x: x0, y: y0, w, h, pixels: Int32Array.from(pixels) }] };
}

// 1. Clean white speech bubble stays on instant fast fill (no AI overhead).
{
  const W = 400;
  const H = 400;
  const { data, lums } = makeCanvasBuffers(W, H, [255, 255, 255]);
  const cluster = addGlyphs(data, lums, W, 120, 120, 100, 60);
  const bg = inspectNormalBackground(data, lums, W, H, cluster);
  assert.equal(bg.isBusyOrColored, false);
  assert.equal(needsAiInpaint(data, lums, W, H, { cluster, style: "normal" }), false);
}

// 2. Colored manhwa/manhua bubble misclassified as "normal" is promoted to AI inpainting.
{
  const W = 400;
  const H = 400;
  const { data, lums } = makeCanvasBuffers(W, H, [255, 210, 190]);
  const cluster = addGlyphs(data, lums, W, 120, 120, 100, 60);
  const bg = inspectNormalBackground(data, lums, W, H, cluster);
  assert.equal(bg.isBusyOrColored, true);
  assert.equal(needsAiInpaint(data, lums, W, H, { cluster, style: "normal" }), true);
}

// 3. Busy screentone / hatched panel misclassified as "normal" is promoted to AI inpainting.
{
  const W = 400;
  const H = 400;
  const { data, lums } = makeCanvasBuffers(W, H, [255, 255, 255]);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if ((x + y) % 3 === 0) {
        const p = y * W + x;
        const o = p * 4;
        data[o] = 110;
        data[o + 1] = 110;
        data[o + 2] = 110;
        lums[p] = 110;
      }
    }
  }
  const cluster = addGlyphs(data, lums, W, 120, 120, 100, 60);
  assert.equal(needsAiInpaint(data, lums, W, H, { cluster, style: "normal" }), true);
}

// 4. Solid black narration panel ("halo" over pure black OR "inverted") stays on instant dark fill.
{
  const W = 400;
  const H = 400;
  const { data, lums } = makeCanvasBuffers(W, H, [10, 10, 10]);
  const cluster = addGlyphs(data, lums, W, 120, 120, 100, 60, [245, 245, 245]);
  assert.equal(needsAiInpaint(data, lums, W, H, { cluster, style: "inverted" }), false);
  assert.equal(needsAiInpaint(data, lums, W, H, { cluster, style: "halo" }), false);
}

// 5. Floating halo/outlined text over mid-tone artwork routes to AI inpainting with tight mask.
{
  const W = 600;
  const H = 600;
  const { data, lums } = makeCanvasBuffers(W, H, [150, 150, 150]);
  const cluster = addGlyphs(data, lums, W, 200, 200, 120, 80);
  const item = { cluster, style: "halo" };
  assert.equal(needsAiInpaint(data, lums, W, H, item), true);

  const tight = buildTightAiMask(data, lums, W, H, item);
  assert.ok(tight.maskedPixels > 0, "tight mask should mark glyph strokes");
  assert.ok(tight.maskedPixels < tight.lw * tight.lh, "tight mask should preserve gaps inside bbox");
}

// 6. Nearby AI blocks are packed into a single 1:1 512x512 crop; distant blocks split & obey maxCrops.
{
  const e1 = { item: { id: 1 }, x0: 60, y0: 60, lw: 100, lh: 80, mask: new Uint8Array(8000), maskedPixels: 2500 };
  const e2 = { item: { id: 2 }, x0: 210, y0: 140, lw: 90, lh: 70, mask: new Uint8Array(6300), maskedPixels: 1800 };
  const e3 = { item: { id: 3 }, x0: 800, y0: 900, lw: 120, lh: 100, mask: new Uint8Array(12000), maskedPixels: 3200 };
  const e4 = { item: { id: 4 }, x0: 50, y0: 1100, lw: 80, lh: 60, mask: new Uint8Array(4800), maskedPixels: 900 };

  const crops = planLamaCrops([e1, e2, e3, e4], 1000, 1400, { maxCrops: 2 });
  assert.equal(crops.length, 2, "should cap crops at maxCrops=2");
  // e1 + e2 merge into one 512x512 crop (total 4300 masked px), e3 gets second crop (3200 px), e4 falls back.
  assert.equal(crops[0].winSize, 512, "merged small blocks run at native 1:1 512px scale");
  assert.equal(crops[0].entries.length, 2, "nearby blocks share one 512x512 inference");
  assert.equal(crops[1].entries.length, 1);
  assert.equal(crops[1].entries[0].item.id, 3);
}

// 7. Textured starry dark inverted panels route to LaMa, while pure-white halo panels stay instant.
{
  const W = 400;
  const H = 400;
  const { data, lums } = makeCanvasBuffers(W, H, [12, 14, 30]);
  // Sprinkle realistic 3x3 star dots in outer surround so dark sky is non-uniform/textured.
  for (let y = 100; y < 200; y += 9) {
    for (let x = 100; x < 240; x += 11) {
      for (let dy = 0; dy < 3; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          const p = (y + dy) * W + (x + dx);
          const o = p * 4;
          data[o] = 240;
          data[o + 1] = 240;
          data[o + 2] = 250;
          lums[p] = 241;
        }
      }
    }
  }
  const starCluster = addGlyphs(data, lums, W, 120, 120, 100, 60, [255, 255, 255]);
  assert.equal(needsAiInpaint(data, lums, W, H, { cluster: starCluster, style: "inverted" }), true);

  const whiteBuf = makeCanvasBuffers(W, H, [255, 255, 255]);
  const whiteCluster = addGlyphs(whiteBuf.data, whiteBuf.lums, W, 120, 120, 100, 60, [20, 20, 20]);
  assert.equal(needsAiInpaint(whiteBuf.data, whiteBuf.lums, W, H, { cluster: whiteCluster, style: "halo" }), false);
}

console.log("inpaint tests passed (7 scenarios)");
