// Regression test suite for the manga typography & adaptive layout engine.
// Covers: small/large bubbles, long/short dialogue, multi-line natural wrapping,
// irregular oval contours, rectangular narration boxes, SFX hierarchy,
// outlier-resistant page harmony, CJK vertical/char wrapping, and multi-resolution scaling.
import assert from "node:assert/strict";
import {
  computePageBaseFontPx,
  contourOpticalCenterY,
  contourUsableArea,
  layoutBubble,
  layoutPageBubbles,
  resolveBubbleTypographyStyle,
  sampleContourAt,
} from "../src/content/typography.js";

// Deterministic mock Canvas2D context for headless Node regression testing.
// Approximates MT CC Wild Words uppercase character widths with weight & italic factors.
function createMockCtx() {
  return {
    font: "normal 400 16px sans-serif",
    measureText(str) {
      const m = this.font.match(/(\d+(?:\.\d+)?)px/);
      const fs = m ? Number(m[1]) : 16;
      const isBold = /\b[789]00\b/.test(this.font);
      const isItalic = /\bitalic\b/.test(this.font);
      const factor = (isBold ? 1.05 : 1.0) * (isItalic ? 1.02 : 1.0);
      let units = 0;
      for (const ch of String(str)) {
        if (ch === " ") units += 0.32;
        else if (/[.,!?:;'’|iIl1]/.test(ch)) units += 0.34;
        else if (/[MWmw]/.test(ch)) units += 0.84;
        else if (/[\u3000-\u9fff\uac00-\ud7af]/.test(ch)) units += 1.0;
        else units += 0.62;
      }
      return { width: units * fs * factor };
    },
  };
}

const OVAL_CONTOUR = [
  [0.17, 0.83],
  [0.08, 0.92],
  [0.03, 0.97],
  [0.01, 0.99],
  [0.0, 1.0],
  [0.01, 0.99],
  [0.04, 0.96],
  [0.09, 0.91],
  [0.18, 0.82],
];

const ctx = createMockCtx();
let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

test("large oval speech bubble scales up generously with balanced multi-line wrapping", () => {
  const layout = layoutBubble(
    {
      translated: "Ayahku mengirim ini dari Prancis.",
      width: 125,
      height: 170,
      glyphHeight: 15,
      shape: "oval",
      contour: OVAL_CONTOUR,
    },
    { ctx, pageBasePx: 20, padX: 2, padY: 1 },
  );
  assert.ok(layout.fontSize >= 15, `expected readable font >= 15px, got ${layout.fontSize}px`);
  assert.ok(layout.lines.length >= 3 && layout.lines.length <= 5, `expected 3-5 balanced lines, got ${layout.lines.length}`);
  assert.equal(layout.midWordBroken, false);
});

test("long dialogue in large oval fits without clipping or mid-word breaks", () => {
  const layout = layoutBubble(
    {
      translated: "Ini cokelat yang tidak bisa kamu beli di Jepang...",
      width: 131,
      height: 171,
      glyphHeight: 15,
      shape: "oval",
      contour: OVAL_CONTOUR,
    },
    { ctx, pageBasePx: 20, padX: 2, padY: 1 },
  );
  assert.ok(layout.fontSize >= 13, `expected >= 13px, got ${layout.fontSize}px`);
  assert.ok(layout.lines.length >= 4 && layout.lines.length <= 6);
  assert.equal(layout.midWordBroken, false);
  // Avoid stranding weak glue words if natural breaks exist.
  for (let i = 0; i < layout.lines.length - 1; i++) {
    assert.ok(layout.lines[i].text.trim().length > 0);
  }
});

test("small tight bubble adapts down gracefully without mid-word breaks", () => {
  const layout = layoutBubble(
    {
      translated: "Himegawa memberinya cokelat",
      width: 72,
      height: 85,
      glyphHeight: 10,
      shape: "oval",
      contour: OVAL_CONTOUR,
    },
    { ctx, pageBasePx: 19, padX: 2, padY: 1 },
  );
  assert.ok(layout.fontSize >= 9 && layout.fontSize <= 14, `unexpected small bubble fontSize ${layout.fontSize}`);
  assert.equal(layout.midWordBroken, false);
});

test("short exclamation dialogue fills bubble confidently", () => {
  const layout = layoutBubble(
    {
      translated: "Apa...",
      width: 105,
      height: 118,
      glyphHeight: 14,
      shape: "oval",
      contour: OVAL_CONTOUR,
    },
    { ctx, pageBasePx: 19, padX: 2, padY: 1 },
  );
  assert.ok(layout.fontSize >= 16, `expected short dialogue >= 16px, got ${layout.fontSize}px`);
  assert.equal(layout.lines.length, 1);
});

test("rectangular narration box aligns evenly across full width", () => {
  const layout = layoutBubble(
    {
      translated: "Jadi mereka tidak akan menganggap itu aneh.",
      width: 96,
      height: 145,
      glyphHeight: 12,
      shape: "rect",
      contour: null,
    },
    { ctx, pageBasePx: 16, padX: 3, padY: 2 },
  );
  assert.ok(layout.fontSize >= 11);
  assert.equal(layout.midWordBroken, false);
  assert.equal(layout.opticalCenterY, 0.5);
});

test("SFX uses separate heavy typography and stronger visual hierarchy than dialogue", () => {
  const sfxStyle = resolveBubbleTypographyStyle({ style: "sfx", weight: "heavy" });
  assert.equal(sfxStyle.isSfx, true);
  assert.equal(sfxStyle.fontWeight, 800);
  assert.equal(sfxStyle.fontStyle, "normal");

  const entries = [
    { translated: "Ayahku mengirim ini dari Prancis.", width: 125, height: 170, glyphHeight: 14, style: "normal", shape: "oval", contour: OVAL_CONTOUR },
    { translated: "GUMAM", width: 81, height: 34, glyphHeight: 13, style: "sfx", weight: "heavy", angleDeg: -11 },
  ];
  const layouts = layoutPageBubbles(entries, { ctx });
  assert.ok(layouts[1].fontSize >= layouts[0].fontSize, `expected SFX (${layouts[1].fontSize}px) >= dialogue (${layouts[0].fontSize}px)`);
  assert.equal(layouts[1].lines.length, 1);
});

test("outlier tiny bubble does NOT drag down page-wide harmony of normal speech bubbles", () => {
  const entries = [
    { translated: "Ayahku mengirim ini dari Prancis.", width: 125, height: 170, glyphHeight: 14, style: "normal", shape: "oval", contour: OVAL_CONTOUR },
    { translated: "Ini cokelat yang tidak bisa kamu beli di Jepang...", width: 131, height: 171, glyphHeight: 14, style: "normal", shape: "oval", contour: OVAL_CONTOUR },
    { translated: "Apa...", width: 105, height: 118, glyphHeight: 14, style: "normal", shape: "oval", contour: OVAL_CONTOUR },
    // Tiny jagged/footnote outlier
    { translated: "Himegawa memberinya cokelat", width: 64, height: 72, glyphHeight: 9, style: "normal", shape: "oval", contour: OVAL_CONTOUR },
  ];
  const layouts = layoutPageBubbles(entries, { ctx });
  assert.ok(layouts[0].fontSize >= 16, `outlier crushed Bubble 0 to ${layouts[0].fontSize}px`);
  assert.ok(layouts[1].fontSize >= 14, `outlier crushed Bubble 1 to ${layouts[1].fontSize}px`);
  assert.ok(layouts[2].fontSize <= layouts[0].fontSize * 1.25, `short bubble (${layouts[2].fontSize}px) ballooned past harmony cap`);
});

test("CJK text wraps cleanly without spaces", () => {
  const layout = layoutBubble(
    {
      translated: "これは日本で買えないチョコレートだよ。",
      width: 110,
      height: 150,
      glyphHeight: 15,
      shape: "oval",
      contour: OVAL_CONTOUR,
    },
    { ctx, pageBasePx: 18, padX: 2, padY: 1 },
  );
  assert.ok(layout.fontSize >= 13);
  assert.ok(layout.lines.length >= 2);
  assert.equal(layout.midWordBroken, false);
});

test("multi-resolution scaling preserves proportional font sizes (600px vs 1200px)", () => {
  const makePage = (scale) => [
    {
      translated: "Ayahku mengirim ini dari Prancis.",
      width: Math.round(125 * scale),
      height: Math.round(170 * scale),
      glyphHeight: Math.round(14 * scale),
      style: "normal",
      shape: "oval",
      contour: OVAL_CONTOUR,
    },
  ];
  const small = layoutPageBubbles(makePage(0.75), { ctx })[0];
  const large = layoutPageBubbles(makePage(1.5), { ctx })[0];
  assert.ok(large.fontSize > small.fontSize * 1.5, `expected large (${large.fontSize}px) to scale proportionally over small (${small.fontSize}px)`);
});

test("contour helpers compute optical center and usable area accurately", () => {
  const topHeavy = [
    [0.0, 1.0], [0.0, 1.0], [0.05, 0.95], [0.1, 0.9], [0.2, 0.8],
    [0.25, 0.75], [0.3, 0.7], [0.35, 0.65], [0.4, 0.6],
  ];
  const oy = contourOpticalCenterY(topHeavy);
  assert.ok(oy < 0.48, `expected top-heavy optical center < 0.48, got ${oy}`);
  const ovalArea = contourUsableArea(OVAL_CONTOUR, "oval", 100, 100);
  const rectArea = contourUsableArea(null, "rect", 100, 100);
  assert.ok(ovalArea < rectArea && ovalArea > 7000);
  const mid = sampleContourAt(OVAL_CONTOUR, "oval", 0.5, 100);
  assert.ok(mid.width >= 98);
});

test("computePageBaseFontPx respects manual override", () => {
  const res = computePageBaseFontPx([], { fontSizeOverride: 18 });
  assert.equal(res.pageBasePx, 18);
  assert.equal(res.manualPx, 18);
});

test("narrow tall bubble with long Indonesian words stays readable without 1-letter orphans", () => {
  const spikyContour = [
    [0.18, 0.84], [0.18, 0.84], [0.14, 0.84], [0.12, 0.84], [0.14, 0.85],
    [0.15, 0.84], [0.15, 0.84], [0.13, 0.87], [0.24, 0.86],
  ];
  const layout = layoutBubble(
    {
      translated: "LOMPAT KE KAPAL, ANAK LAKI-LAKI DAN PEREMPUAN.",
      width: 85,
      height: 211,
      glyphHeight: 14,
      style: "normal",
      shape: "rect",
      contour: spikyContour,
    },
    { ctx, pageBasePx: 19, padX: 0, padY: 0 },
  );
  assert.ok(layout.fontSize >= 13, `expected narrow tall bubble >= 13px (not 9px collapse), got ${layout.fontSize}px`);
  for (const ln of layout.lines) {
    const letters = ln.text.replace(/[^A-Za-z]/g, "");
    assert.ok(letters.length >= 2, `unexpected 1-letter orphan line "${ln.text}"`);
  }
});

test("manual fontSizeOverride visibly scales tight and normal bubbles", () => {
  const bubbles = [
    {
      translated: "PERINTAHNYA APA, PAK?",
      width: 110,
      height: 202,
      glyphHeight: 14,
      style: "normal",
      shape: "oval",
      contour: OVAL_CONTOUR,
    },
    {
      translated: "KE SEKOCI!",
      width: 87,
      height: 94,
      glyphHeight: 14,
      style: "normal",
      shape: "oval",
      contour: OVAL_CONTOUR,
    },
  ];
  const small = layoutPageBubbles(bubbles, { ctx, fontSizeOverride: 11 });
  const large = layoutPageBubbles(bubbles, { ctx, fontSizeOverride: 20 });
  assert.ok(large[0].fontSize > small[0].fontSize + 4, `expected bubble 0 manual 20 (${large[0].fontSize}px) >> manual 11 (${small[0].fontSize}px)`);
  assert.ok(large[1].fontSize > small[1].fontSize + 4, `expected bubble 1 manual 20 (${large[1].fontSize}px) >> manual 11 (${small[1].fontSize}px)`);
});

test("large tall shouting bubble with one long word scales up via hyphenation while short 1-word bubble stays intact", () => {
  const tallRect = [
    [0.06, 0.92], [0.03, 0.96], [0.03, 0.98], [0.03, 0.97], [0.03, 0.97],
    [0.03, 0.92], [0.03, 0.88], [0.05, 0.86], [0.05, 0.86],
  ];
  const entries = [
    {
      translated: "APA KAMU MENDENGARKAN?",
      width: 125,
      height: 270,
      glyphHeight: 22,
      italic: true,
      style: "normal",
      shape: "rect",
      contour: tallRect,
    },
    {
      translated: "HACHI.",
      width: 75,
      height: 120,
      glyphHeight: 14,
      style: "normal",
      shape: "oval",
      contour: OVAL_CONTOUR,
    },
  ];
  const layouts = layoutPageBubbles(entries, { ctx });
  assert.ok(layouts[0].fontSize >= 20, `expected large shouting bubble >= 20px (not 12px squeeze), got ${layouts[0].fontSize}px`);
  assert.equal(layouts[1].midWordBroken, false, "1-word bubble HACHI. must not be hyphenated");
  assert.ok(layouts[1].fontSize >= 14, `expected HACHI. >= 14px, got ${layouts[1].fontSize}px`);
});

test("single-line floating halo title and multi-line inverted narration match original lettering scale", () => {
  const titleLayout = layoutBubble(
    {
      translated: "SANG PENJUDI",
      width: 311,
      height: 46,
      glyphHeight: 31,
      style: "halo",
      shape: "rect",
    },
    { ctx, pageBasePx: 30, padX: 2, padY: 2 },
  );
  assert.ok(
    titleLayout.fontSize >= 38 && titleLayout.fontSize <= 48,
    `expected 1-line floating title near origPx (~43px), got ${titleLayout.fontSize}px`,
  );

  const narrationLayout = layoutBubble(
    {
      translated: "TIDAK MASALAH JIKA KAU TIDAK BERADA TINGGI DI LANGIT MALAM...",
      width: 465,
      height: 202,
      glyphHeight: 31,
      style: "inverted",
      isLarge: true,
      shape: "rect",
    },
    { ctx, pageBasePx: 30, padX: 2, padY: 2 },
  );
  assert.ok(
    narrationLayout.fontSize >= 32 && narrationLayout.fontSize <= 46,
    `expected multi-line inverted narration near origPx (~36-44px), got ${narrationLayout.fontSize}px`,
  );
  assert.ok(narrationLayout.lines.length >= 2, "multi-line narration should wrap cleanly");
});

console.log(`\nALL ${passed}/${passed} typography regression tests PASSED`);
