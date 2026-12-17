// Contour-aware manga typography engine:
// - Adaptive font sizing combining original cap-height scale AND bubble interior area
// - Outlier-resistant page-wide font size harmony across normal dialogue bubbles
// - Dedicated high-impact SFX & display typography pipeline
// - Knuth-Plass optimal DP line breaking with linguistic phrase cohesion and contour fitting
// - Optical vertical & per-line horizontal centering
// Shared by both live DOM overlay rendering and PNG canvas export.

const CJK = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;

// Glue words (prepositions, conjunctions, particles, pronouns, articles) that feel unnatural
// when stranded at the end of a wrapped line.
const WEAK_LINE_END = new Set([
  // Indonesian
  "di", "ke", "dari", "yang", "dan", "atau", "tapi", "kalau", "jika", "karena",
  "dengan", "untuk", "pada", "seperti", "sudah", "belum", "akan", "bisa", "tidak",
  "tak", "nggak", "ga", "gak", "bukan", "jangan", "ini", "itu", "jadi", "lalu",
  "saat", "ketika", "biar", "agar", "demi", "bagi", "oleh", "tentang", "sang",
  "sangat", "terlalu", "paling", "lebih", "masih", "baru", "hanya", "cuma", "para",
  // English / general Latin
  "the", "a", "an", "to", "of", "in", "on", "at", "for", "with", "and", "or",
  "but", "so", "if", "my", "your", "his", "her", "our", "their", "is", "are",
  "was", "were", "be", "not", "no", "as", "by", "from", "into", "about", "that",
  "this", "what", "when", "where", "who", "how",
]);

let sharedCanvas = null;
let sharedCtx = null;

function getMeasureCtx() {
  if (sharedCtx) return sharedCtx;
  if (typeof document !== "undefined") {
    sharedCanvas = document.createElement("canvas");
    sharedCanvas.width = 4;
    sharedCanvas.height = 4;
    sharedCtx = sharedCanvas.getContext("2d");
  }
  return sharedCtx;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function cleanToken(word) {
  return word.toLowerCase().replace(/^["'(\[“‘]+|["')\]”’.,!?…:;—\-~]+$/g, "");
}

function endsWithPause(word) {
  return /[.,!?…:;—]$/.test(word);
}

// Sample horizontal usable span [left, right] in px at normalized yFrac in [0, 1].
export function sampleContourAt(contour, shape, yFrac, boxW) {
  const t = clamp(yFrac, 0, 1);
  if (Array.isArray(contour) && contour.length >= 3) {
    const n = contour.length;
    // Contour bands are sampled at t = 0.1 .. 0.9 (indices 0 .. n-1).
    const pos = clamp(t * (n + 1) - 1, 0, n - 1);
    const i0 = Math.floor(pos);
    const i1 = Math.min(n - 1, i0 + 1);
    const frac = pos - i0;
    const lFrac = contour[i0][0] * (1 - frac) + contour[i1][0] * frac;
    const rFrac = contour[i0][1] * (1 - frac) + contour[i1][1] * frac;
    const left = lFrac * boxW;
    const right = rFrac * boxW;
    return {
      left,
      right,
      width: Math.max(8, right - left),
      centerX: (left + right) / 2,
    };
  }
  if (shape === "oval") {
    const dy = (t - 0.5) * 2;
    const half = 0.5 * Math.sqrt(Math.max(0.32, 1 - 0.62 * dy * dy));
    const left = (0.5 - half) * boxW;
    const right = (0.5 + half) * boxW;
    return { left, right, width: Math.max(8, right - left), centerX: boxW / 2 };
  }
  return { left: 0, right: boxW, width: Math.max(8, boxW), centerX: boxW / 2 };
}

// Balanced horizontal span across a text line's vertical thickness [yFrac - halfH, yFrac + halfH].
// Blends the center span with the tighter top/bottom edge so curved ovals stay safe without
// over-squeezing jagged or star-shaped speech bubbles on a single pointed notch.
function sampleBandSafe(contour, shape, yFrac, halfHFrac, boxW) {
  const a = sampleContourAt(contour, shape, yFrac - halfHFrac, boxW);
  const b = sampleContourAt(contour, shape, yFrac, boxW);
  const c = sampleContourAt(contour, shape, yFrac + halfHFrac, boxW);
  const tightLeft = Math.max(a.left, b.left, c.left);
  const tightRight = Math.min(a.right, b.right, c.right);
  // Narrow/spiky bubbles lose too much usable room if heavily clamped to jagged notch peaks.
  const centerWeight = boxW <= 95 ? 0.72 : 0.45;
  const tightWeight = 1 - centerWeight;
  const left = b.left * centerWeight + tightLeft * tightWeight;
  const right = b.right * centerWeight + tightRight * tightWeight;
  if (right - left >= 10) {
    return { left, right, width: right - left, centerX: (left + right) / 2 };
  }
  return b;
}

// Area-weighted optical vertical center of the bubble contour (in [0.43, 0.57]).
export function contourOpticalCenterY(contour) {
  if (!Array.isArray(contour) || contour.length < 3) return 0.5;
  let wSum = 0;
  let ySum = 0;
  const n = contour.length;
  for (let i = 0; i < n; i++) {
    const t = (i + 1) / (n + 1);
    const spanW = Math.max(0, contour[i][1] - contour[i][0]);
    wSum += spanW;
    ySum += spanW * t;
  }
  if (wSum <= 0) return 0.5;
  return clamp(ySum / wSum, 0.43, 0.57);
}

// Estimate usable interior area (px^2) from the bubble contour so font sizing reflects actual room.
export function contourUsableArea(contour, shape, boxW, boxH) {
  if (Array.isArray(contour) && contour.length >= 3) {
    let fracSum = 0;
    for (const band of contour) {
      fracSum += Math.max(0.15, band[1] - band[0]);
    }
    return (fracSum / contour.length) * boxW * boxH;
  }
  return (shape === "oval" ? 0.78 : 0.94) * boxW * boxH;
}

// Split CJK text into atomic breakable units while splitting space-delimited Latin/Indonesian
// words cleanly across existing internal hyphens (e.g. "LAKI-LAKI" -> ["LAKI-", "LAKI"]).
export function tokenizeText(text) {
  const normalized = String(text || "").replace(/\s+/g, " ").trim();
  if (!normalized) return { tokens: [], joiner: " ", isCjk: false };
  if (CJK.test(normalized) && !/\s/.test(normalized)) {
    const chars = [...normalized];
    const units = [];
    for (const ch of chars) {
      if (/[、。！？）」』.,!?…]/.test(ch) && units.length) {
        units[units.length - 1] += ch;
      } else {
        units.push(ch);
      }
    }
    return { tokens: units, joiner: "", isCjk: true };
  }
  const raw = normalized.split(" ").filter(Boolean);
  const tokens = [];
  for (const word of raw) {
    if (word.includes("-") && !word.startsWith("-") && !word.endsWith("-")) {
      const parts = word.split("-");
      if (parts.length >= 2 && parts.every((p) => p.length >= 2)) {
        for (let i = 0; i < parts.length; i++) {
          tokens.push(i < parts.length - 1 ? `${parts[i]}-` : parts[i]);
        }
        continue;
      }
    }
    tokens.push(word);
  }
  return { tokens, joiner: " ", isCjk: false };
}

function attachesWithoutSpace(tok) {
  return tok.length >= 2 && /[A-Za-zÀ-ÿ0-9]-$/.test(tok);
}

function joinLineTokens(slice, joiner) {
  if (!slice.length) return "";
  if (!joiner) return slice.join("");
  let out = slice[0];
  for (let i = 1; i < slice.length; i++) {
    out += attachesWithoutSpace(slice[i - 1]) ? slice[i] : joiner + slice[i];
  }
  return out;
}

// Optimal DP line breaking over `tokens` into `lineCount` lines matching per-line `bandWidths`.
export function breakLinesOptimal(
  tokens,
  joiner,
  isCjk,
  lineCount,
  measureText,
  bandWidths,
  shape,
  { isTallNarrow = false } = {},
) {
  const n = tokens.length;
  if (n === 0 || lineCount < 1 || lineCount > n) return null;

  const spaceW = joiner ? measureText(joiner) : 0;
  const tokW = tokens.map((tok) => measureText(tok));
  const prefix = new Float64Array(n + 1);
  const gapPrefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    prefix[i + 1] = prefix[i] + tokW[i];
    const gap = i < n - 1 && joiner && !attachesWithoutSpace(tokens[i]) ? spaceW : 0;
    gapPrefix[i + 1] = gapPrefix[i] + gap;
  }

  const lineWidth = (i, j) => prefix[j] - prefix[i] + (j > i + 1 ? gapPrefix[j - 1] - gapPrefix[i] : 0);

  const INF = 1e12;
  const dp = Array.from({ length: lineCount + 1 }, () => new Float64Array(n + 1).fill(INF));
  const prev = Array.from({ length: lineCount + 1 }, () => new Int32Array(n + 1).fill(-1));
  dp[0][0] = 0;
  const isTwoWordStack = !isCjk && n === 2 && lineCount === 2;

  for (let l = 1; l <= lineCount; l++) {
    const targetW = bandWidths[l - 1];
    const isLast = l === lineCount;
    const minJ = l;
    const maxJ = isLast ? n : n - (lineCount - l);

    for (let j = minJ; j <= maxJ; j++) {
      for (let i = l - 1; i < j; i++) {
        if (dp[l - 1][i] >= INF * 0.5) continue;
        const w = lineWidth(i, j);
        // Hard fit check: never overflow the bubble contour band.
        if (w > targetW + 0.5) continue;

        const fill = w / Math.max(1, targetW);
        // Target ~88% horizontal band fill for natural diamond/oval manga lettering rhythm.
        const slack = Math.max(0, 0.88 - fill);
        let cost = slack * slack * (isTwoWordStack ? 1.4 : shape === "oval" ? 4.4 : 5.4);

        const wordCount = j - i;
        if (!isCjk) {
          // Penalize awkward 1-word-per-line stacks when multi-word phrasing fits,
          // but relax for tall narrow vertical manga bubbles where stacked words are natural.
          if (n >= 4 && wordCount === 1 && fill < 0.66) {
            cost += isTallNarrow ? (isLast ? 0.16 : 0.22) : isLast ? 0.55 : 0.78;
          }
          // Penalize short orphan final line on 3+ line bubbles.
          if (isLast && lineCount >= 3 && fill < 0.36 && tokens[j - 1].length <= 5) {
            cost += 0.62;
          }
          // Linguistic break quality at the end of non-final lines (skip forced 2-word stacks like "KE / SEKOCI!").
          if (!isLast && !isTwoWordStack) {
            const endWord = tokens[j - 1];
            if (endsWithPause(endWord)) {
              cost -= 0.4;
            } else if (WEAK_LINE_END.has(cleanToken(endWord))) {
              cost += isTallNarrow ? 0.24 : 0.56;
            }
            if (fill < 0.38) cost += isTallNarrow ? 0.25 : 0.68;
          }
        } else if (!isLast && fill < 0.45) {
          cost += 0.5;
        }

        const total = dp[l - 1][i] + Math.max(0, cost + 0.35);
        if (total < dp[l][j]) {
          dp[l][j] = total;
          prev[l][j] = i;
        }
      }
    }
  }

  if (dp[lineCount][n] >= INF * 0.5) return null;

  const lines = new Array(lineCount);
  const widths = new Array(lineCount);
  let cur = n;
  for (let l = lineCount; l >= 1; l--) {
    const start = prev[l][cur];
    if (start < 0) return null;
    lines[l - 1] = joinLineTokens(tokens.slice(start, cur), joiner);
    widths[l - 1] = lineWidth(start, cur);
    cur = start;
  }

  // Reward visually balanced line widths (matching oval/rect contour proportions without jagged zigzags).
  let balanceCost = 0;
  if (lineCount >= 2) {
    const ratios = widths.map((w, idx) => w / Math.max(1, bandWidths[idx]));
    for (let idx = 1; idx < ratios.length; idx++) {
      const diff = Math.abs(ratios[idx] - ratios[idx - 1]);
      const weight = isTwoWordStack ? 0.2 : idx === ratios.length - 1 ? 0.48 : 1.0;
      balanceCost += diff * diff * (shape === "rect" ? 1.9 : 1.2) * weight;
    }
  }

  return {
    lines,
    widths,
    cost: dp[lineCount][n] / lineCount + balanceCost,
  };
}

const VOWELS = /[aeiouAEIOU]/;

// Syllable-aware hyphenation for long words that exceed a narrow bubble width at readable sizes,
// preferring natural CV / CC boundaries (e.g. "PEREM- / PUAN.", "PERHA- / TIKAN", "TEN- / ANG!").
function hyphenateLongWord(word, maxWidth, measureText) {
  const letters = word.replace(/[^A-Za-zÀ-ÿ0-9]/g, "");
  if (measureText(word) <= maxWidth || letters.length < 5) return [word];
  const minLeft = letters.length <= 6 ? 2 : Math.max(3, Math.floor(letters.length * 0.34));
  // Count trailing punctuation so we never leave a 1-2 letter orphan like "N." on the next line.
  const trailingPunct = word.length - word.replace(/[.,!?…:;”’"')]+$/, "").length;
  const minRight = (letters.length <= 6 ? 2 : Math.max(3, Math.floor(letters.length * 0.34))) + trailingPunct;
  if (minLeft > word.length - minRight) return [word];
  let bestSplit = Math.floor((word.length - trailingPunct) / 2);
  let bestScore = Infinity;
  for (let split = minLeft; split <= word.length - minRight; split++) {
    const left = `${word.slice(0, split)}-`;
    const right = word.slice(split);
    const lw = measureText(left);
    const rw = measureText(right);
    const overflow = Math.max(0, lw - maxWidth) + Math.max(0, rw - maxWidth);
    const balance = Math.abs(lw - rw) * 0.14;
    const prevCh = word[split - 1];
    const nextCh = word[split];
    const prevIsV = VOWELS.test(prevCh);
    const nextIsV = VOWELS.test(nextCh);
    // Prefer splitting after a vowel before a consonant (CV|CV) or between two consonants (C|C).
    let syllableBonus = 0;
    if (prevIsV && !nextIsV) syllableBonus = -4.0;
    else if (!prevIsV && !nextIsV && prevCh !== nextCh) syllableBonus = -3.0;
    else if (!prevIsV && nextIsV) syllableBonus = 2.0;
    const score = overflow * 12 + balance + syllableBonus;
    if (score < bestScore) {
      bestScore = score;
      bestSplit = split;
    }
  }
  const left = `${word.slice(0, bestSplit)}-`;
  const right = word.slice(bestSplit);
  const out = [];
  if (measureText(left) > maxWidth + 1 && bestSplit >= 7) {
    out.push(...hyphenateLongWord(word.slice(0, bestSplit), maxWidth, measureText));
    out[out.length - 1] = `${out[out.length - 1]}-`;
  } else {
    out.push(left);
  }
  const rightLetters = right.replace(/[^A-Za-zÀ-ÿ0-9]/g, "").length;
  if (measureText(right) > maxWidth + 1 && rightLetters >= 7) {
    out.push(...hyphenateLongWord(right, maxWidth, measureText));
  } else {
    out.push(right);
  }
  return out;
}

export function resolveBubbleTypographyStyle(entry) {
  const style = entry.style || "normal";
  const weight = entry.weight || "normal";
  const isSfx = style === "sfx";
  const isDisplay = isSfx || style === "outlined" || style === "inverted" || Boolean(entry.isLarge);
  const fontWeight =
    isSfx || style === "outlined" || weight === "heavy"
      ? 800
      : style === "inverted" || weight === "bold" || entry.emphasisUpper
        ? 700
        : 400;
  const fontStyle = entry.italic && !isDisplay ? "italic" : "normal";
  const lineHeight = isSfx
    ? 1.04
    : isDisplay || weight === "heavy"
      ? 1.08
      : fontWeight >= 700
        ? 1.15
        : 1.18;
  return { isDisplay, isSfx, fontWeight, fontStyle, lineHeight };
}

// Compute a page-wide baseline dialogue font size from cap-height estimates across normal bubbles.
export function computePageBaseFontPx(entries, { fontSizeOverride = "auto" } = {}) {
  const manualPx =
    typeof fontSizeOverride === "number" && Number.isFinite(fontSizeOverride) && fontSizeOverride >= 8
      ? Math.round(fontSizeOverride)
      : 0;
  if (manualPx) return { pageBasePx: manualPx, manualPx };

  const origEstimates = [];
  for (const entry of entries) {
    const style = entry.style || "normal";
    if (style === "sfx" || style === "outlined" || style === "inverted" || entry.isLarge) continue;
    const glyphH = Number(entry.glyphHeight) || 0;
    // glyphHeight represents cap-height (p85 of letter blobs); CSS em is ~capHeight / 0.72.
    if (glyphH > 0) origEstimates.push(glyphH / 0.72);
  }
  origEstimates.sort((a, b) => a - b);
  // Use upper-middle quantile (60th percentile) so one small sub-bubble or footnote
  // never drags down the page's primary dialogue font size.
  const medOrig = origEstimates.length
    ? origEstimates[Math.min(origEstimates.length - 1, Math.floor(origEstimates.length * 0.6))]
    : 16;
  return { pageBasePx: clamp(medOrig, 13, 36), manualPx: 0 };
}

export function layoutBubble(
  entry,
  {
    ctx = getMeasureCtx(),
    fontFamily = '"MT CC Wild Words", "Trebuchet MS", sans-serif',
    pageBasePx = 16,
    manualPx = 0,
    maxFontCap = 0,
    padX = 4,
    padY = 3,
  } = {},
) {
  const text = String(entry.translated || entry.text || "").trim();
  const boxW = Math.max(16, Number(entry.width) || 20);
  const boxH = Math.max(14, Number(entry.height) || 16);
  const contour = Array.isArray(entry.contour) && entry.contour.length >= 3 ? entry.contour : null;
  const shape = entry.shape || (contour ? "oval" : "rect");
  const { isDisplay, isSfx, fontWeight, fontStyle, lineHeight } = resolveBubbleTypographyStyle(entry);

  if (!text || !ctx) {
    return {
      fontSize: Math.round(pageBasePx),
      lineHeight,
      fontWeight,
      fontStyle,
      lines: text ? [{ text, centerOffsetPx: 0 }] : [],
      opticalCenterY: 0.5,
      midWordBroken: false,
    };
  }

  const { tokens, joiner, isCjk } = tokenizeText(text);
  const availH = Math.max(10, boxH - padY * 2);
  const glyphH = Number(entry.glyphHeight) || 0;
  const origPx = glyphH > 0 ? glyphH / 0.72 : 0;

  const style = entry.style || "normal";
  const isFloating = style === "halo" || style === "outlined" || style === "inverted";
  const isTightSingleLine = !isDisplay && !isSfx && origPx > 0 && origPx > availH * 0.78 && boxH <= origPx * 1.65;

  let idealPx;
  let maxPx;
  let minPx;
  if (isSfx) {
    // Dedicated SFX hierarchy: punchy, bold lettering scaled generously to original SFX impact.
    const baseSfx = Math.max((origPx || 18) * 1.14, Math.round(boxH * 0.66), 17);
    idealPx = manualPx ? clamp((baseSfx * manualPx) / 16, 13, 120) : clamp(baseSfx, 16, 120);
    maxPx = Math.min(120, Math.max(Math.round(idealPx * 1.15), Math.round(boxH * 0.85)));
    minPx = 12;
  } else if (isDisplay) {
    // Anchor display/narration text to the original lettering cap-height (origPx) so multi-line
    // floating narration matches the source scale instead of inflating to 62% of total block height.
    const baseDisplay = origPx > 0 ? origPx * 1.02 : Math.max(Math.round(boxH * 0.62), 16);
    idealPx = manualPx ? clamp((baseDisplay * manualPx) / 14, 10, 120) : clamp(baseDisplay, 14, 120);
    maxPx = Math.min(
      120,
      Math.max(Math.round(idealPx * 1.15), origPx > 0 ? Math.round(origPx * 1.16) : Math.round(boxH * 0.85)),
    );
    minPx = 9;
  } else {
    // Blend original lettering scale (pageBasePx + per-bubble origPx) with bubble interior capacity
    // so generous speech bubbles render full, readable manga lettering instead of shrinking unnecessarily.
    const usableArea = contourUsableArea(contour, shape, Math.max(12, boxW - padX * 2), availH);
    const effectiveChars = Math.max(5, text.length);
    const areaFillPx = Math.sqrt((usableArea * 0.58) / (effectiveChars * (isCjk ? 1.05 : 0.72)));
    const scaleBase = origPx > 0 ? (isFloating ? origPx : pageBasePx * 0.45 + origPx * 0.55) : pageBasePx;
    const areaBoosted =
      areaFillPx > scaleBase
        ? scaleBase * 0.72 + Math.min(areaFillPx, scaleBase * 1.32) * 0.28
        : scaleBase;
    const emphasisBoost = entry.weight === "bold" || entry.emphasisUpper ? 1.05 : 1.0;
    const autoUpper = origPx > 0
      ? isFloating
        ? origPx * 1.16
        : Math.min(pageBasePx * 1.24, origPx * 1.28)
      : pageBasePx * 1.24;

    idealPx = manualPx
      ? manualPx * emphasisBoost
      : clamp(areaBoosted * emphasisBoost, Math.min(scaleBase * 0.88, autoUpper), autoUpper);
    const heightCap = isFloating || isTightSingleLine
      ? Math.max(Math.round(availH * 0.98), origPx > 0 ? Math.round(origPx * 1.12) : Math.round(availH * 0.92))
      : Math.round(availH * 0.78);
    maxPx = manualPx
      ? Math.max(10, Math.round(idealPx))
      : Math.min(120, Math.min(heightCap, Math.max(12, Math.round(idealPx * 1.16))));
    if (maxFontCap > 0) maxPx = Math.min(maxPx, Math.round(maxFontCap));
    minPx = Math.max(8, Math.min(10, Math.round(pageBasePx * 0.56)));
  }
  maxPx = Math.max(minPx, maxPx);

  const effectiveLineHeight =
    isFloating && boxH <= (origPx || 24) * 1.85
      ? Math.min(lineHeight, 1.08)
      : !isDisplay && !isSfx && boxW <= 95
        ? Math.min(lineHeight, 1.12)
        : lineHeight;
  const opticalY = contourOpticalCenterY(contour);
  // Small safety margin for bold/italic overhang so live DOM never clips unexpectedly.
  const weightBoost = isSfx ? 1.03 : fontWeight >= 700 ? 1.02 : 1.0;
  const italicBoost = fontStyle === "italic" ? 1.02 : 1.0;
  const widthSafetyFactor = weightBoost * italicBoost;

  const makeMeasure = (fontSize) => {
    ctx.font = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`;
    const cache = new Map();
    return (str) => {
      let w = cache.get(str);
      if (w === undefined) {
        w = ctx.measureText(str).width * widthSafetyFactor;
        cache.set(str, w);
      }
      return w;
    };
  };

  const comfortableFloor = isSfx
    ? 14
    : manualPx
      ? Math.max(12, Math.round(manualPx * 0.84))
      : Math.max(12, Math.round(pageBasePx * 0.76));
  // For SFX and floating non-bubble titles/narrations, allow modest slack past the tight text box
  // because CSS ascender/descender leading exceeds cap-height and there is no enclosing bubble wall.
  const widthBonus = isSfx
    ? Math.max(14, Math.round(boxW * 0.26))
    : manualPx
      ? Math.min(14, Math.round(boxW * 0.14))
      : isFloating
        ? Math.min(28, Math.max(8, Math.round(boxW * 0.08)))
        : 0;
  const heightSlack = manualPx
    ? Math.min(10, Math.round(boxH * 0.12))
    : isFloating
      ? Math.max(6, Math.round((origPx || 18) * 0.28))
      : isTightSingleLine
        ? Math.max(5, Math.round((origPx || 18) * 0.22))
        : 2;

  const searchLayout = (startFs, endFs, { allowHyphenate = false, lhScale = 1 } = {}) => {
    let best = null;
    const baseLh = Math.max(1.04, effectiveLineHeight * lhScale);
    for (let fs = Math.round(startFs); fs >= endFs; fs--) {
      const lineH = fs * baseLh;
      const measure = makeMeasure(fs);

      let workTokens = tokens;
      let broke = false;
      let hyphenCount = 0;
      if (allowHyphenate && !isCjk) {
        const midBand = sampleContourAt(contour, shape, opticalY, boxW);
        const maxWordW = Math.max(12, midBand.width - padX * 2 + widthBonus);
        const expanded = [];
        for (const tok of tokens) {
          if (measure(tok) > maxWordW + 0.5 && tok.length >= 5) {
            const parts = hyphenateLongWord(tok, maxWordW, measure);
            if (parts.length > 1) {
              broke = true;
              hyphenCount += parts.length - 1;
            }
            expanded.push(...parts);
          } else {
            expanded.push(tok);
          }
        }
        if (!broke) continue;
        workTokens = expanded;
      }

      const maxLines = Math.max(1, Math.min(workTokens.length, Math.floor((availH + heightSlack) / lineH)));
      for (let k = 1; k <= maxLines; k++) {
        const blockH = k * lineH;
        if (blockH > availH + heightSlack) continue;

        const bandWidths = new Array(k);
        const bandCenters = new Array(k);
        const halfHFrac = (lineH * 0.42) / boxH;

        for (let i = 0; i < k; i++) {
          const yFrac = opticalY + ((i - (k - 1) / 2) * lineH) / boxH;
          const band = sampleBandSafe(contour, shape, yFrac, halfHFrac, boxW);
          const usableW = Math.max(8, band.width - padX * 2 + widthBonus);
          bandWidths[i] = usableW;
          bandCenters[i] = band.centerX;
        }

        const isTallNarrow = boxH > boxW * 1.35;
        const dp = breakLinesOptimal(workTokens, joiner, isCjk, k, measure, bandWidths, shape, { isTallNarrow });
        if (!dp) continue;

        const sizeDev = (fs - idealPx) / Math.max(8, idealPx);
        // Strongly prefer staying close to idealPx rather than shrinking into tiny text.
        const sizeCost = sizeDev < 0 ? sizeDev * sizeDev * 16.0 : sizeDev * sizeDev * 3.8;
        const tinyPenalty = fs < comfortableFloor ? Math.pow((comfortableFloor - fs) * 1.35, 2) : 0;

        const occY = blockH / availH;
        let shapePenalty = 0;
        if (occY > 0.92) shapePenalty += 0.45;
        if (!isCjk && !isSfx && workTokens.length >= 4 && boxH > boxW * 1.05 && occY < 0.28) {
          shapePenalty += (0.28 - occY) * 4.5;
        }
        if (!isCjk && workTokens.length >= 4 && k === 1 && boxH > boxW * 0.9) shapePenalty += 0.65;
        if (!isCjk && !allowHyphenate && workTokens.length >= 4 && k === workTokens.length) shapePenalty += 6.0;
        if (isSfx && k > 1 && workTokens.length <= 2) shapePenalty += 1.4;
        const hyphenPenalty = hyphenCount * 1.45;

        const score = sizeCost + tinyPenalty + dp.cost + shapePenalty + hyphenPenalty;
        if (!best || score < best.score) {
          const maxShift = isSfx ? 0 : Math.min(10, boxW * 0.12);
          const rawOffsets = bandCenters.map((cx) => clamp(cx - boxW / 2, -maxShift, maxShift));
          const smoothedOffsets = rawOffsets.map((off, idx) => {
            let sum = off * 2;
            let wt = 2;
            if (idx > 0) {
              sum += rawOffsets[idx - 1];
              wt += 1;
            }
            if (idx + 1 < rawOffsets.length) {
              sum += rawOffsets[idx + 1];
              wt += 1;
            }
            return Math.round((sum / wt) * 10) / 10;
          });

          best = {
            score,
            fontSize: fs,
            lineHeight: baseLh,
            fontWeight,
            fontStyle,
            lines: dp.lines.map((lineText, idx) => ({
              text: lineText,
              centerOffsetPx: smoothedOffsets[idx],
            })),
            opticalCenterY: opticalY,
            midWordBroken: broke,
          };
        }
      }
    }
    return best;
  };

  // Pass A: un-hyphenated layout across [maxPx .. minPx].
  const bestClean = searchLayout(maxPx, minPx, { allowHyphenate: false });

  // Pass B: if un-hyphenated layout failed OR was forced significantly below idealPx
  // by a single long word inside a tall/narrow bubble (e.g. "MENDENGARKAN?" shrinking a 25px
  // shouting bubble down to 12px), retry with clean syllable-aware hyphenation from idealPx down.
  // Never needlessly split a single-word bubble that already fits cleanly at >= 11px (e.g. "HACHI.").
  const readableFloor = isSfx
    ? 14
    : manualPx
      ? Math.max(12, Math.round(manualPx * 0.82))
      : Math.max(12, Math.round(idealPx * 0.74));
  const skipSingleWordHyphen = !manualPx && tokens.length === 1 && bestClean && bestClean.fontSize >= 11;

  if (!skipSingleWordHyphen && (!bestClean || bestClean.fontSize < readableFloor)) {
    const startHyphenFs = Math.min(maxPx, Math.round(Math.max(idealPx, maxPx * 0.94)));
    const minHyphenFs = bestClean ? bestClean.fontSize + 2 : Math.max(8, minPx - 1);
    const bestHyphen =
      startHyphenFs >= minHyphenFs
        ? searchLayout(startHyphenFs, minHyphenFs, { allowHyphenate: true, lhScale: 0.96 })
        : null;
    if (bestHyphen && (!bestClean || bestHyphen.fontSize >= bestClean.fontSize + 2)) {
      return bestHyphen;
    }
  }

  if (bestClean) return bestClean;

  // Final fallback for extremely tight micro-bubbles: compact line-height + hyphenation down to 7px.
  const microFallback = searchLayout(Math.max(9, minPx), 7, { allowHyphenate: true, lhScale: 0.92 });
  if (microFallback) return microFallback;

  return {
    fontSize: 8,
    lineHeight: 1.05,
    fontWeight,
    fontStyle,
    lines: [{ text, centerOffsetPx: 0 }],
    opticalCenterY: opticalY,
    midWordBroken: true,
  };
}

// 2-pass page-wide layout: Pass 1 fits every bubble along its contour; Pass 2 gently harmonizes
// oversized normal dialogue bubbles using the median of typical speech bubbles (ignoring tiny
// outliers and SFX/display elements) so one tight/jagged bubble never drags the whole page down.
export function layoutPageBubbles(
  entries,
  { ctx = getMeasureCtx(), fontFamily, fontSizeOverride = "auto", getPad } = {},
) {
  const { pageBasePx, manualPx } = computePageBaseFontPx(entries, { fontSizeOverride });
  const layouts = entries.map((entry, idx) => {
    const pad = getPad ? getPad(entry, idx) : { padX: 3, padY: 2 };
    return layoutBubble(entry, {
      ctx,
      fontFamily,
      pageBasePx,
      manualPx,
      padX: pad.padX,
      padY: pad.padY,
    });
  });

  if (manualPx) return layouts;

  const normalEntries = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const style = e.style || "normal";
    const isSpecial = style === "sfx" || style === "outlined" || style === "inverted" || Boolean(e.isLarge);
    if (!isSpecial && layouts[i]?.fontSize > 0) {
      normalEntries.push({
        idx: i,
        fs: layouts[i].fontSize,
        area: Math.max(1, (Number(e.width) || 20) * (Number(e.height) || 16)),
      });
    }
  }

  if (normalEntries.length >= 2) {
    // Ignore tiny sub-bubbles (< 25% of largest bubble area) when anchoring page harmony so small
    // bubbles never pull primary speech bubbles down below the original manga's lettering size.
    const maxArea = Math.max(...normalEntries.map((n) => n.area));
    const mainEntries = normalEntries.filter((n) => n.area >= maxArea * 0.25);
    const pool = mainEntries.length >= 2 ? mainEntries : normalEntries;
    const sortedSizes = pool.map((n) => n.fs).sort((a, b) => a - b);
    const p25 = sortedSizes.length >= 4 ? sortedSizes[Math.floor(sortedSizes.length * 0.25)] : sortedSizes[0];
    const medNormal = sortedSizes[sortedSizes.length >> 1];
    const harmonyCap = Math.max(
      14,
      Math.round(pageBasePx * 0.92),
      Math.min(Math.round(medNormal * 1.18), Math.round(p25 * 1.55), Math.round(pageBasePx * 1.14)),
    );

    for (const item of normalEntries) {
      if (layouts[item.idx].fontSize <= harmonyCap) continue;
      const e = entries[item.idx];
      const pad = getPad ? getPad(e, item.idx) : { padX: 3, padY: 2 };
      layouts[item.idx] = layoutBubble(e, {
        ctx,
        fontFamily,
        pageBasePx: Math.min(pageBasePx, harmonyCap),
        manualPx: 0,
        maxFontCap: harmonyCap,
        padX: pad.padX,
        padY: pad.padY,
      });
    }
  }

  return layouts;
}
