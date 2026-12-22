import assert from "node:assert/strict";
import { buildBubbleInteriorMask, buildFastInpaintPass } from "../src/offscreen/inpaint.js";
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

// 8. Oval white speech bubble surrounded by dark screentone stays "normal" (oval corners excluded)
//    and buildFastInpaintPass preserves curved borders and outside screentone in both normal & halo modes.
{
  const W = 300;
  const H = 300;
  const { data, lums } = makeCanvasBuffers(W, H, [150, 150, 150]);
  const whiteBgId = new Int32Array(W * H);
  const whiteBgArea = new Int32Array(2);
  const cx = 150;
  const cy = 150;
  const rx = 86;
  const ry = 92;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const norm = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      const p = y * W + x;
      const o = p * 4;
      if (norm <= 0.94) {
        data[o] = 255;
        data[o + 1] = 255;
        data[o + 2] = 255;
        lums[p] = 255;
        whiteBgId[p] = 1;
        whiteBgArea[1] += 1;
      } else if (norm <= 1.02) {
        data[o] = 10;
        data[o + 1] = 10;
        data[o + 2] = 10;
        lums[p] = 10;
      }
    }
  }
  // Glyphs stay inside the white oval while the rectangular cluster bbox corners extend outside into screentone.
  const ovalCluster = addGlyphs(data, lums, W, 100, 100, 100, 100, [15, 15, 15]);
  ovalCluster.x = 70;
  ovalCluster.y = 70;
  ovalCluster.w = 160;
  ovalCluster.h = 160;
  ovalCluster.bgId = 1;
  ovalCluster.isMargin = false;
  const bg = inspectNormalBackground(data, lums, W, H, ovalCluster);
  assert.equal(bg.isBusyOrColored, false, "oval white bubble corners must not misclassify interior as busy");
  assert.equal(needsAiInpaint(data, lums, W, H, { cluster: ovalCluster, style: "normal" }), false);

  const prevDoc = globalThis.document;
  try {
    globalThis.document = {
      createElement() {
        return {
          width: 0,
          height: 0,
          getContext() {
            return {
              createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
              putImageData: () => {},
            };
          },
          toDataURL: () => "data:image/png;base64,AA==",
        };
      },
    };
    const borderBlob = { x: 65, y: 60, w: 170, h: 180, pixels: new Int32Array(0) };
    const clusterWithBorderBlob = { ...ovalCluster, blobs: [...ovalCluster.blobs, borderBlob] };
    const normalRes = buildFastInpaintPass(
      data,
      lums,
      W,
      H,
      whiteBgId,
      whiteBgArea,
      null,
      [{ cluster: clusterWithBorderBlob, style: "normal" }],
      { aiInpainting: false, skipDataUrl: true },
    );
    assert.equal(normalRes.inpaintRgba[(70 * W + 70) * 4 + 3], 0, "normal: outside screentone corner must stay untouched");
    assert.equal(normalRes.inpaintRgba[(60 * W + 150) * 4 + 3], 0, "normal: curved black border must stay intact");

    // (ii) Pure-white-surround halo cluster inside the same oval must not paint a full white rectangle.
    const haloCluster = addGlyphs(data, lums, W, 110, 110, 80, 80, [15, 15, 15]);
    haloCluster.bgId = 1;
    haloCluster.isMargin = false;
    // Also test a halo cluster whose outer bbox extends over the oval's curved border & outside screentone.
    const wideHaloCluster = { ...haloCluster, x: 70, y: 70, w: 160, h: 160 };
    const haloRes = buildFastInpaintPass(
      data,
      lums,
      W,
      H,
      whiteBgId,
      whiteBgArea,
      null,
      [{ cluster: wideHaloCluster, style: "halo" }],
      { aiInpainting: false, skipDataUrl: true },
    );
    assert.equal(haloRes.inpaintRgba[(70 * W + 70) * 4 + 3], 0, "halo: outside screentone corner must stay untouched");
    assert.equal(haloRes.inpaintRgba[(60 * W + 150) * 4 + 3], 0, "halo: curved black border must stay intact");
  } finally {
    globalThis.document = prevDoc;
  }
}

// Helper: stub document.createElement("canvas") for Node unit tests.
function withMockCanvas(fn) {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement() {
      return {
        width: 0,
        height: 0,
        getContext() {
          return {
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            putImageData: () => {},
          };
        },
        toDataURL: () => "data:image/png;base64,AA==",
      };
    },
  };
  try {
    return fn();
  } finally {
    globalThis.document = prevDoc;
  }
}

function drawScreentone(data, lums, W, H) {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const o = p * 4;
      const dot = (x % 4 === 0 && y % 4 === 0) || (x % 4 === 2 && y % 4 === 2);
      const v = dot ? 90 : 235;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = 255;
      lums[p] = v;
    }
  }
}

// 9. Curved oval bubble on halftone/screentone with non-empty border-arc blob & overhanging lineBoxes:
//    border-arc blob must be skipped, curved outline & screentone preserved, interior glyphs erased.
{
  const W = 320;
  const H = 320;
  const { data, lums } = makeCanvasBuffers(W, H, [255, 255, 255]);
  drawScreentone(data, lums, W, H);
  const cx = 160;
  const cy = 160;
  const rx = 80;
  const ry = 95;
  const borderPixels = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const norm = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      const p = y * W + x;
      const o = p * 4;
      if (norm <= 0.92) {
        data[o] = 255;
        data[o + 1] = 255;
        data[o + 2] = 255;
        lums[p] = 255;
      } else if (norm <= 1.02) {
        data[o] = 12;
        data[o + 1] = 12;
        data[o + 2] = 12;
        lums[p] = 12;
        if (x < 120 && y < 120) borderPixels.push(p);
      }
    }
  }
  const cluster = addGlyphs(data, lums, W, 120, 120, 80, 80, [15, 15, 15]);
  cluster.x = 85;
  cluster.y = 75;
  cluster.w = 150;
  cluster.h = 170;
  cluster.bgId = 1;
  cluster.isMargin = false;
  cluster.blobs.push({ x: 80, y: 70, w: 40, h: 50, pixels: Int32Array.from(borderPixels) });
  const item = {
    cluster,
    style: "normal",
    lineBoxes: [{ x: 80, y: 75, w: 160, h: 28 }, { x: 110, y: 140, w: 100, h: 32 }],
  };
  const interior = buildBubbleInteriorMask(lums, W, H, item, null, data);
  assert.equal(interior.enclosed, true, "oval bubble on screentone must be detected as enclosed");

  withMockCanvas(() => {
    const res = buildFastInpaintPass(data, lums, W, H, new Int32Array(W * H), new Int32Array(2), null, [item], {
      aiInpainting: false,
      skipDataUrl: true,
    });
    const out = res.inpaintRgba;
    let bleedPx = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const norm = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
        if (norm > 0.92 && out[(y * W + x) * 4 + 3] >= 128) bleedPx += 1;
      }
    }
    assert.equal(bleedPx, 0, "oval bubble mask must not bleed onto curved outline or screentone");
    for (const p of cluster.blobs[0].pixels) {
      assert.equal(out[p * 4 + 3], 255, "interior text glyph pixel must be erased");
    }
  });
}

// 10. Thin anti-aliased bubble outline where global whiteBgId leaked outside into panel:
//     local flood-fill seals the thin crack and keeps outside pixels untouched.
{
  const W = 280;
  const H = 280;
  const { data, lums } = makeCanvasBuffers(W, H, [245, 245, 245]);
  const whiteBgId = new Int32Array(W * H).fill(1); // Simulate global whiteBgId leaking everywhere.
  const whiteBgArea = new Int32Array([0, W * H]);
  for (let y = 60; y <= 220; y++) {
    for (let x = 60; x <= 220; x++) {
      const p = y * W + x;
      const o = p * 4;
      const onWall = y === 60 || y === 220 || x === 60 || x === 220;
      const v = onWall ? 40 : 255;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      lums[p] = v;
    }
  }
  // Punch a 1px white crack sandwiched between dark outline walls.
  data[(60 * W + 140) * 4] = 240;
  data[(60 * W + 140) * 4 + 1] = 240;
  data[(60 * W + 140) * 4 + 2] = 240;
  lums[60 * W + 140] = 240;
  const cluster = addGlyphs(data, lums, W, 100, 110, 80, 60, [15, 15, 15]);
  cluster.bgId = 1;
  cluster.isMargin = false;
  const item = { cluster, style: "normal" };
  const interior = buildBubbleInteriorMask(lums, W, H, item, whiteBgId, data);
  assert.equal(interior.enclosed, true, "strict crack-sealing pass must seal 1px outline gap");
  withMockCanvas(() => {
    const res = buildFastInpaintPass(data, lums, W, H, whiteBgId, whiteBgArea, null, [item], {
      aiInpainting: false,
      skipDataUrl: true,
    });
    assert.equal(res.inpaintRgba[(60 * W + 140) * 4 + 3], 0, "wall gap must stay unmasked");
    assert.equal(res.inpaintRgba[(50 * W + 140) * 4 + 3], 0, "outside background must stay untouched");
  });
}

// 11. Panel-clipped bubble (open on right edge, dark outline + screentone on 3 sides) & stacked bubbles:
//     enclosed remains true (sidesHit <= 2), outline stays intact, un-targeted sibling region stays untouched.
{
  const W = 300;
  const H = 260;
  const { data, lums } = makeCanvasBuffers(W, H, [255, 255, 255]);
  drawScreentone(data, lums, W, H);
  // White bubble open to right ROI edge (x = 120..299), closed top/bottom/left by black lines.
  for (let y = 70; y <= 190; y++) {
    for (let x = 90; x < W; x++) {
      const p = y * W + x;
      const o = p * 4;
      const onWall = y === 70 || y === 190 || x === 90;
      const v = onWall ? 15 : 255;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      lums[p] = v;
    }
  }
  const cluster = addGlyphs(data, lums, W, 115, 100, 90, 60, [15, 15, 15]);
  cluster.bgId = 1;
  cluster.isMargin = false;
  const item = { cluster, style: "normal" };
  const interior = buildBubbleInteriorMask(lums, W, H, item, null, data);
  assert.equal(interior.enclosed, true, "panel-clipped bubble touching 1 edge must be recognized");
  withMockCanvas(() => {
    const res = buildFastInpaintPass(data, lums, W, H, new Int32Array(W * H), new Int32Array(2), null, [item], {
      aiInpainting: false,
      skipDataUrl: true,
    });
    assert.equal(res.inpaintRgba[(70 * W + 140) * 4 + 3], 0, "top wall must stay intact");
    assert.equal(res.inpaintRgba[(60 * W + 140) * 4 + 3], 0, "outside screentone above wall must stay untouched");
    assert.equal(res.inpaintRgba[(130 * W + 260) * 4 + 3], 0, "far right sibling space must stay untouched");
  });
}

// 12. Borderless dark text over halftone/screentone: returns enclosed=false and never paints a white rectangle.
{
  const W = 260;
  const H = 260;
  const { data, lums } = makeCanvasBuffers(W, H, [255, 255, 255]);
  drawScreentone(data, lums, W, H);
  const cluster = addGlyphs(data, lums, W, 80, 90, 100, 80, [15, 15, 15]);
  cluster.bgId = 0;
  cluster.isMargin = true;
  const item = { cluster, style: "normal" };
  const interior = buildBubbleInteriorMask(lums, W, H, item, null, data);
  assert.equal(interior.enclosed, false, "borderless text over screentone must not be marked enclosed");
  withMockCanvas(() => {
    const res = buildFastInpaintPass(data, lums, W, H, new Int32Array(W * H), new Int32Array(2), null, [item], {
      aiInpainting: false,
      skipDataUrl: true,
    });
    // Ensure a gap pixel between glyphs was NOT overwritten with a pure-white rectangle.
    const gapO = (100 * W + 88) * 4;
    const isPureWhite =
      res.inpaintRgba[gapO + 3] >= 128 &&
      res.inpaintRgba[gapO] === 255 &&
      res.inpaintRgba[gapO + 1] === 255 &&
      res.inpaintRgba[gapO + 2] === 255;
    assert.equal(isPureWhite, false, "borderless text on screentone must not get a pure white rectangle fill");
  });
}

console.log("inpaint tests passed (12 scenarios)");
