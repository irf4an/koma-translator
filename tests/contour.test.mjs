import assert from "node:assert/strict";
import {
  expandInscribedWhiteBox,
  refineBubbleContours,
  shrinkBoxInsideBubbleWalls,
} from "../src/offscreen/contour.js";
import { cleanBubbleText, isLikelySfx, isPlausibleText, tightenClusterToWords } from "../src/offscreen/text-filter.js";

// Build connected-component background labels matching ocr.js (bright pixels lum >= 205).
function buildBgLabels(lums, width, height) {
  const bgId = new Int32Array(width * height);
  const bgArea = [0];
  const q = new Int32Array(width * height);
  let nextId = 1;
  for (let i = 0; i < width * height; i++) {
    if (bgId[i] !== 0 || lums[i] < 205) continue;
    const id = nextId++;
    let head = 0;
    let tail = 0;
    bgId[i] = id;
    q[tail++] = i;
    while (head < tail) {
      const p = q[head++];
      const x = p % width;
      const y = (p - x) / width;
      if (x > 0 && bgId[p - 1] === 0 && lums[p - 1] >= 205) {
        bgId[p - 1] = id;
        q[tail++] = p - 1;
      }
      if (x + 1 < width && bgId[p + 1] === 0 && lums[p + 1] >= 205) {
        bgId[p + 1] = id;
        q[tail++] = p + 1;
      }
      if (y > 0 && bgId[p - width] === 0 && lums[p - width] >= 205) {
        bgId[p - width] = id;
        q[tail++] = p - width;
      }
      if (y + 1 < height && bgId[p + width] === 0 && lums[p + width] >= 205) {
        bgId[p + width] = id;
        q[tail++] = p + width;
      }
    }
    bgArea[id] = tail;
  }
  return { bgId, bgArea };
}

function drawGlyphBlock(lums, width, x0, y0, w, h) {
  const pixels = [];
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      // Draw a few crisp horizontal text bars inside the glyph box.
      if ((y - y0) % 10 < 5 && (x - x0) % 14 < 10) {
        const p = y * width + x;
        lums[p] = 20;
        pixels.push(p);
      }
    }
  }
  return [{ x: x0, y: y0, w, h, pixels: Int32Array.from(pixels) }];
}

function fillPolygonMask(width, height, poly) {
  const inside = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const py = y + 0.5;
    for (let x = 0; x < width; x++) {
      const px = x + 0.5;
      let hit = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i];
        const [xj, yj] = poly[j];
        const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
        if (intersect) hit = !hit;
      }
      if (hit) inside[y * width + x] = 1;
    }
  }
  return inside;
}

function paintBubbleFromMask(lums, width, height, mask, borderThickness = 3) {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (!mask[p]) continue;
      let nearOutside = false;
      for (let dy = -borderThickness; dy <= borderThickness && !nearOutside; dy++) {
        const ny = y + dy;
        for (let dx = -borderThickness; dx <= borderThickness; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height || !mask[ny * width + nx]) {
            nearOutside = true;
            break;
          }
        }
      }
      lums[p] = nearOutside ? 15 : 255;
    }
  }
}

// 1. Smooth oval bubble (tall + wide): must preserve oval shape & contour with zero false shrinkage.
for (const cfg of [
  { name: "tall oval", rx: 100, ry: 135, gx: 355, gy: 335, gw: 90, gh: 130, minW: 165, minH: 220 },
  { name: "wide oval", rx: 150, ry: 68, gx: 320, gy: 365, gw: 160, gh: 70, minW: 255, minH: 108 },
]) {
  const W = 800;
  const H = 800;
  const lums = new Uint8Array(W * H).fill(120); // mid-gray panel background
  const cx = 400;
  const cy = 400;
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = (x - cx) / cfg.rx;
      const dy = (y - cy) / cfg.ry;
      if (dx * dx + dy * dy <= 1) mask[y * W + x] = 1;
    }
  }
  paintBubbleFromMask(lums, W, H, mask, 3);
  const blobs = drawGlyphBlock(lums, W, cfg.gx, cfg.gy, cfg.gw, cfg.gh);
  const { bgId, bgArea } = buildBgLabels(lums, W, H);
  const domBg = bgId[cy * W + (cx - cfg.rx + 15)];
  const cluster = {
    mode: "dark-on-light",
    bgId: domBg,
    isMargin: false,
    x: cfg.gx,
    y: cfg.gy,
    w: cfg.gw,
    h: cfg.gh,
    blobs,
  };
  const bubble = { x: cfg.gx, y: cfg.gy, width: cfg.gw, height: cfg.gh, style: "normal", contour: null, shape: "rect" };
  const accepted = [{ cluster, style: "normal", isOpenPanel: false }];

  refineBubbleContours(lums, bgId, bgArea, W, H, accepted, [bubble]);
  shrinkBoxInsideBubbleWalls(lums, W, H, accepted, [bubble]);

  assert.equal(bubble.shape, "oval", `${cfg.name} must keep oval shape`);
  assert.ok(Array.isArray(bubble.contour) && bubble.contour.length === 9, `${cfg.name} must keep 9-band contour`);
  assert.ok(bubble.width >= cfg.minW, `${cfg.name} expected width >=${cfg.minW}, got ${bubble.width}`);
  assert.ok(bubble.height >= cfg.minH, `${cfg.name} expected height >=${cfg.minH}, got ${bubble.height}`);
}

// 2. Spiky bubble with giant top-left spike shooting over adjacent "DASH" SFX (Slam Dunk case 1).
{
  const W = 800;
  const H = 800;
  const lums = new Uint8Array(W * H).fill(245); // light panel background
  // Draw big black "DASH" SFX block at x = 80..150, y = 130..310.
  for (let y = 130; y <= 310; y++) {
    for (let x = 80; x <= 150; x++) {
      lums[y * W + x] = 10;
    }
  }
  // Spiky bubble polygon on the right (core x=165..365, y=60..295) with giant top-left spike to x=60.
  const poly = [
    [165, 55],
    [365, 55],
    [365, 295],
    [320, 295],
    [290, 340], // bottom spike
    [265, 290],
    [230, 325], // bottom spike 2
    [205, 285],
    [165, 285],
    [165, 195],
    [158, 175], // small middle-left tooth
    [168, 155],
    [168, 130],
    [60, 82], // giant top-left spike above DASH!
    [170, 75],
  ];
  const mask = fillPolygonMask(W, H, poly);
  paintBubbleFromMask(lums, W, H, mask, 3);

  const tight = {
    mode: "dark-on-light",
    x: 195,
    y: 115,
    w: 145,
    h: 115,
    isMargin: false,
    bgId: 0,
  };
  const blobs = drawGlyphBlock(lums, W, tight.x, tight.y, tight.w, tight.h);
  const { bgId, bgArea } = buildBgLabels(lums, W, H);
  tight.bgId = bgId[250 * W + 250];
  const aiBubbleBox = { x: 58, y: 52, w: 310, h: 292 };

  // Layer 1 check: expandInscribedWhiteBox must stay strictly right of DASH (x > 150).
  const inscribed = expandInscribedWhiteBox(lums, bgId, W, H, tight, aiBubbleBox);
  assert.ok(inscribed.x >= 165, `Layer 1 inscribed box bled left onto DASH: x=${inscribed.x}`);
  assert.ok(inscribed.x + inscribed.width <= 363, `Layer 1 bled right: ${inscribed.x + inscribed.width}`);
  assert.ok(inscribed.y + inscribed.height <= 292, `Layer 1 bled into bottom spikes: ${inscribed.y + inscribed.height}`);

  // Layers 2 + 3 check: contour refinement + final wall shrink must NEVER bleed onto DASH (x <= 155).
  const cluster = { ...tight, blobs };
  const bubble = {
    x: inscribed.x,
    y: inscribed.y,
    width: inscribed.width,
    height: inscribed.height,
    style: "normal",
    contour: null,
    shape: "rect",
  };
  const accepted = [{ cluster, style: "normal", isOpenPanel: false }];
  refineBubbleContours(lums, bgId, bgArea, W, H, accepted, [bubble]);
  shrinkBoxInsideBubbleWalls(lums, W, H, accepted, [bubble]);

  assert.ok(bubble.x >= 160, `Final spiky box bled left onto DASH/spike: x=${bubble.x}`);
  assert.ok(bubble.x <= tight.x, `Final spiky box clipped original text on left: x=${bubble.x} > ${tight.x}`);
  assert.ok(bubble.x + bubble.width >= tight.x + tight.w, "Final box must still cover original text width");
}

// 3. Jagged starburst bubble (Slam Dunk cases 2 & 3: multiple sharp spikes on left, right, bottom).
{
  const W = 800;
  const H = 800;
  const lums = new Uint8Array(W * H).fill(150);
  const poly = [
    [130, 50],
    [180, 90],
    [220, 45],
    [260, 90],
    [320, 60],
    [290, 125],
    [355, 160],
    [295, 195],
    [345, 235],
    [288, 265],
    [310, 340],
    [255, 285],
    [210, 355],
    [175, 285],
    [110, 340],
    [138, 255],
    [65, 235],
    [135, 195],
    [72, 160],
    [132, 125],
    [68, 85],
  ];
  const mask = fillPolygonMask(W, H, poly);
  paintBubbleFromMask(lums, W, H, mask, 3);

  const tight = { mode: "dark-on-light", x: 152, y: 128, w: 120, h: 122, isMargin: false, bgId: 0 };
  const blobs = drawGlyphBlock(lums, W, tight.x, tight.y, tight.w, tight.h);
  const { bgId, bgArea } = buildBgLabels(lums, W, H);
  tight.bgId = bgId[190 * W + 210];

  const cluster = { ...tight, blobs };
  const bubble = { x: 80, y: 70, width: 250, height: 250, style: "normal", contour: null, shape: "rect" };
  const accepted = [{ cluster, style: "normal", isOpenPanel: false }];

  refineBubbleContours(lums, bgId, bgArea, W, H, accepted, [bubble]);
  shrinkBoxInsideBubbleWalls(lums, W, H, accepted, [bubble]);

  // Innermost left V-notches sit at x~135; innermost right V-notches sit at x~290.
  assert.ok(bubble.x >= 134, `Starburst left edge crossed jagged notches: x=${bubble.x}`);
  assert.ok(bubble.x + bubble.width <= 296, `Starburst right edge crossed jagged notches: r=${bubble.x + bubble.width}`);
  assert.ok(bubble.y >= 88, `Starburst top edge crossed top spikes: y=${bubble.y}`);
  assert.ok(bubble.y + bubble.height <= 292, `Starburst bottom edge crossed bottom spikes: b=${bubble.y + bubble.height}`);
}

// 4. Direct Layer 3 test: oversized box with clamped contour overlapping dark artwork & spikes.
{
  const W = 320;
  const H = 260;
  const lums = new Uint8Array(W * H).fill(255);
  // Dark artwork/SFX on left (x=40..95) and jagged border below (y=195..220).
  for (let y = 50; y <= 185; y++) {
    for (let x = 40; x <= 95; x++) lums[y * W + x] = 20;
  }
  for (let y = 195; y <= 220; y++) {
    for (let x = 110; x <= 260; x++) lums[y * W + x] = 25;
  }
  const blobs = drawGlyphBlock(lums, W, 125, 75, 115, 90);
  const cluster = { mode: "dark-on-light", x: 125, y: 75, w: 115, h: 90, blobs };
  const bubble = {
    x: 50,
    y: 55,
    width: 215,
    height: 170,
    style: "normal",
    shape: "oval",
    contour: Array.from({ length: 9 }, () => [0.05, 0.95]),
  };
  shrinkBoxInsideBubbleWalls(lums, W, H, [{ cluster, style: "normal", isOpenPanel: false }], [bubble]);

  assert.ok(bubble.x >= 99, `Layer 3 failed to clear left dark obstacle (x=95): got x=${bubble.x}`);
  assert.ok(bubble.y + bubble.height <= 192, `Layer 3 failed to clear bottom dark obstacle (y=195): got b=${bubble.y + bubble.height}`);
  assert.equal(bubble.contour, null, "Significantly shrunken contour must reset to clean rect core");
  assert.equal(bubble.shape, "rect");
}

// 5. Staggered double spiky bubble sibling clearance (lower-left box must never intrude into upper-right text).
{
  const W = 300;
  const H = 320;
  const lums = new Uint8Array(W * H).fill(255);
  const topBlobs = drawGlyphBlock(lums, W, 111, 57, 88, 106); // I AIMED FOR THE CENTER OF THE BASKET-
  const botBlobs = drawGlyphBlock(lums, W, 67, 187, 50, 83);  // JUST LIKE YOU SAID!
  const cTop = { mode: "dark-on-light", x: 111, y: 57, w: 88, h: 106, blobs: topBlobs };
  const cBot = { mode: "dark-on-light", x: 67, y: 187, w: 50, h: 83, blobs: botBlobs };
  const bTop = { x: 100, y: 45, width: 110, height: 126, style: "normal", contour: null, shape: "rect" };
  // Oversized lower-left box intruding up into CENTER / OF THE / BASKET-
  const bBot = { x: 55, y: 92, width: 112, height: 185, style: "normal", contour: null, shape: "rect" };
  shrinkBoxInsideBubbleWalls(
    lums,
    W,
    H,
    [
      { cluster: cTop, style: "normal", isOpenPanel: false },
      { cluster: cBot, style: "normal", isOpenPanel: false },
    ],
    [bTop, bBot],
  );
  assert.ok(bBot.y >= 165, `Lower-left bubble still intruded into upper-right text: y=${bBot.y}`);
}

// 6. Leading single-digit spike artifact cleaning (e.g. "4 THE FLY SWATTER !!" -> "THE FLY SWATTER !!").
{
  const makeWords = (lines) =>
    lines.flatMap((line, li) =>
      line.split(/\s+/).map((text, wi) => ({ line: `0:0:${li + 1}`, word: wi + 1, x: wi * 20, y: li * 20, text })),
    );
  assert.equal(cleanBubbleText(makeWords(["4", "THE", "FLY", "SWAT-", "TER", "!!"])), "THE FLY SWATTER !!");
  assert.equal(cleanBubbleText(makeWords(["4 THE FLY", "SWATTER!!"])), "THE FLY SWATTER!!");
  assert.equal(cleanBubbleText(makeWords(["2 MORE", "BASKETS!"])), "2 MORE BASKETS!");
  assert.equal(cleanBubbleText(makeWords(["4 SECONDS", "LEFT!"])), "4 SECONDS LEFT!");
}

// 7. Adjacent face/lips/finger artwork blob touching near right edge of bubble text must NEVER stretch tight or block shrinking.
{
  const W = 260;
  const H = 320;
  const lums = new Uint8Array(W * H).fill(255);
  const textBlobs = drawGlyphBlock(lums, W, 24, 40, 120, 220); // dialogue ends at x=144
  // Character's lips & finger jutting in right next to dialogue at x=150..186
  const artPixels = [];
  for (let y = 175; y <= 265; y++) {
    for (let x = 150; x <= 186; x++) {
      lums[y * W + x] = 15;
      artPixels.push(y * W + x);
    }
  }
  const artBlob = { x: 150, y: 175, w: 37, h: 91, pixels: Int32Array.from(artPixels) };
  const cluster = {
    mode: "dark-on-light",
    x: 24,
    y: 40,
    w: 163,
    h: 226,
    medH: 20,
    blobs: [...textBlobs, artBlob],
  };
  const words = [
    { x: 0, y: 0, width: 120, height: 220, text: "THE" },
  ];
  const tight = tightenClusterToWords(cluster, words, 0, 1);
  assert.ok(tight.x + tight.w <= 148, `tightenClusterToWords stretched onto adjacent lips/finger: r=${tight.x + tight.w}`);
  assert.equal(tight.blobs.length, 1, "Adjacent face/finger artwork blob must be excluded from tight.blobs");

  // Even when eraseCluster keeps cluster.blobs for inpainting, shrinkBoxInsideBubbleWalls uses glyphBlobs (tight.blobs).
  const eraseCluster = { ...tight, blobs: cluster.blobs };
  const bubble = { x: 18, y: 36, width: 170, height: 235, style: "normal", contour: null, shape: "rect" };
  shrinkBoxInsideBubbleWalls(
    lums,
    W,
    H,
    [{ cluster: eraseCluster, glyphBlobs: tight.blobs, style: "normal", isOpenPanel: false }],
    [bubble],
  );
  assert.ok(bubble.x + bubble.width <= 148, `shrinkBoxInsideBubbleWalls failed to stop before lips/finger (x=150): r=${bubble.x + bubble.width}`);
}

// 8. Tightly-kerned comic English word joins & whispered SFX filtering.
{
  const makeWords = (lines) =>
    lines.flatMap((line, li) =>
      line.split(/\s+/).map((text, wi) => ({ line: `0:0:${li + 1}`, word: wi + 1, x: wi * 20, y: li * 20, text })),
    );
  assert.equal(cleanBubbleText(makeWords(["I'MA", "SHOO-IN"])), "I'M A SHOO-IN");
  assert.equal(cleanBubbleText(makeWords(["I'M", "INA", "COMPLETELY", "DIFFERENT", "LEAGUE"])), "I'M IN A COMPLETELY DIFFERENT LEAGUE");
  assert.equal(cleanBubbleText(makeWords(["I'MINA", "HURRY!"])), "I'M IN A HURRY!");
  assert.equal(cleanBubbleText(makeWords(["LET", "ITGO", "HANA-", "MICHI!"])), "LET IT GO HANAMICHI!");
  assert.equal(cleanBubbleText(makeWords(["5o THAT'S", "THE GUARDIAN"])), "SO THAT'S THE GUARDIAN");
  assert.equal(cleanBubbleText(makeWords(["I'M GLAD I", "GOT THE KILL!)"])), "I'M GLAD I GOT THE KILL!");
  assert.equal(cleanBubbleText(makeWords(["I'M GLAD", "(REALLY!)"])), "I'M GLAD (REALLY!)");
  assert.equal(isLikelySfx("PSST", false), true);
  assert.equal(isLikelySfx("LET IT GO HANA MICHI!", true), false);
}

// Scenario 9: Short English contractions ("I CAN'T...", "DON'T!", "IT'S!", "I'M...") must pass
// isPlausibleText instead of splitting "'T"/"'S"/"'M" into stray single-letter noise.
{
  for (const phrase of ["I CAN'T...", "DON'T!", "WON'T!", "IT'S!", "I'M...", "HE'S?", "I'D..."]) {
    assert.equal(isPlausibleText(phrase, 90, false, "normal", 0), true, `expected plausible: ${phrase}`);
  }
  assert.equal(isPlausibleText("K B X", 90, false, "normal", 0), false);
  assert.equal(isPlausibleText("OY :- NI", 90, false, "normal", 0), false);
}

// Scenario 10: tightenClusterToWords must never shrink smaller than recognized OCR word bounds
// when glowing/edge letters were missed by blob extraction, and SFX/gibberish filters reject
// empty-bubble hallucinations ("cYanmaYellowb"), clipped edge SFX ("—OcK"), and "WHACK".
{
  const cluster = {
    mode: "light-on-dark",
    x: 150,
    y: 510,
    w: 500,
    h: 230,
    medH: 30,
    // Simulate blobs only captured in top-middle sub-region while words span all 4 lines.
    blobs: [{ x: 260, y: 530, w: 120, h: 30, pixels: Int32Array.from([0]) }],
  };
  const words = [
    { x: 134, y: 18, width: 229, height: 30, text: "IT DOESN'T" },
    { x: 17, y: 71, width: 463, height: 30, text: "MATTER IF YOU AREN'T" },
    { x: 127, y: 178, width: 242, height: 29, text: "NIGHT SKY..." },
  ];
  const tight = tightenClusterToWords(cluster, words, 0, 1);
  assert.ok(tight.x <= 167, `expected full left coverage <= 167, got ${tight.x}`);
  assert.ok(tight.x + tight.w >= 630, `expected full right coverage >= 630, got ${tight.x + tight.w}`);
  assert.ok(tight.y + tight.h >= 717, `expected full bottom coverage >= 717, got ${tight.y + tight.h}`);
  assert.equal(isPlausibleText("cYanmaYellowb", 90, false, "normal", 0), false);
  assert.equal(isPlausibleText("—OcK", 73, false, "halo", 0), false);
  assert.equal(isLikelySfx("WHACK", false), true);
}

console.log("PASS contour spiky-bubble unit tests");
