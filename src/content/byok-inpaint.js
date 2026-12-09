// Pixel-accurate local bubble cavity detection & inpainting for BYOK Vision results.
// Refines approximate AI bounding boxes to exact speech-bubble interiors (matching local OCR
// inpaint and 9-band [lFrac, rFrac] contour quality) with zero extra API calls.

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function tryFloodFillWhiteCavity(luma, width, height, b) {
  const padX = Math.max(44, Math.round(b.width * 0.78));
  const padY = Math.max(52, Math.round(b.height * 0.88));
  const winX1 = clamp(Math.floor(b.x - padX), 0, width - 1);
  const winY1 = clamp(Math.floor(b.y - padY), 0, height - 1);
  const winX2 = clamp(Math.ceil(b.x + b.width + padX), 0, width - 1);
  const winY2 = clamp(Math.ceil(b.y + b.height + padY), 0, height - 1);
  const winW = winX2 - winX1 + 1;
  const winH = winY2 - winY1 + 1;
  if (winW < 12 || winH < 12) return null;

  // Seed ONLY from the central 60% core inside the AI bounding box so slightly loose AI boxes
  // never accidentally seed outside into the white panel gutter.
  const visited = new Uint8Array(winW * winH);
  const queue = new Int32Array(winW * winH);
  let head = 0;
  let tail = 0;

  const corePadX = Math.max(2, Math.round(b.width * 0.18));
  const corePadY = Math.max(2, Math.round(b.height * 0.18));
  const bx1 = clamp(Math.floor(b.x + corePadX), winX1, winX2);
  const by1 = clamp(Math.floor(b.y + corePadY), winY1, winY2);
  const bx2 = clamp(Math.ceil(b.x + b.width - corePadX), bx1, winX2);
  const by2 = clamp(Math.ceil(b.y + b.height - corePadY), by1, winY2);

  const stepX = Math.max(2, Math.floor((bx2 - bx1) / 10));
  const stepY = Math.max(2, Math.floor((by2 - by1) / 10));
  for (let y = by1; y <= by2; y += stepY) {
    for (let x = bx1; x <= bx2; x += stepX) {
      if (luma[y * width + x] >= 228) {
        const li = (y - winY1) * winW + (x - winX1);
        if (!visited[li]) {
          visited[li] = 1;
          queue[tail++] = li;
        }
      }
    }
  }
  if (tail === 0) return null;

  // Use 212 threshold so thin 1px anti-aliased bubble walls in 500-800px JPEG scans hold tight.
  const WALL_LUMA = 212;
  const rowMinX = new Int32Array(height).fill(width);
  const rowMaxX = new Int32Array(height).fill(-1);
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let touchedLeft = 0;
  let touchedRight = 0;
  let touchedTop = 0;
  let touchedBottom = 0;

  while (head < tail) {
    const li = queue[head++];
    const ly = (li / winW) | 0;
    const lx = li - ly * winW;
    const x = winX1 + lx;
    const y = winY1 + ly;

    if (x < rowMinX[y]) rowMinX[y] = x;
    if (x > rowMaxX[y]) rowMaxX[y] = x;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    if (lx === 0) touchedLeft += 1;
    if (lx === winW - 1) touchedRight += 1;
    if (ly === 0) touchedTop += 1;
    if (ly === winH - 1) touchedBottom += 1;

    if (lx > 0) {
      const ni = li - 1;
      if (!visited[ni] && luma[y * width + (x - 1)] >= WALL_LUMA) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (lx + 1 < winW) {
      const ni = li + 1;
      if (!visited[ni] && luma[y * width + (x + 1)] >= WALL_LUMA) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (ly > 0) {
      const ni = li - winW;
      if (!visited[ni] && luma[(y - 1) * width + x] >= WALL_LUMA) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
    if (ly + 1 < winH) {
      const ni = li + winW;
      if (!visited[ni] && luma[(y + 1) * width + x] >= WALL_LUMA) {
        visited[ni] = 1;
        queue[tail++] = ni;
      }
    }
  }

  // Reject open background leaks: enclosed speech bubbles stay cleanly inside the padded window.
  const borderHits =
    (touchedLeft > 8 ? 1 : 0) +
    (touchedRight > 8 ? 1 : 0) +
    (touchedTop > 8 ? 1 : 0) +
    (touchedBottom > 8 ? 1 : 0);
  if (borderHits >= 2 || tail > winW * winH * 0.72) return null;

  const cavW = maxX - minX + 1;
  const cavH = maxY - minY + 1;
  if (cavW < 16 || cavH < 14 || cavW * cavH > width * height * 0.25) return null;

  // Guard against connected double-bubble leaks where cavity balloons way past the AI box.
  if (cavW > Math.max(b.width * 2.35, b.width + 110) || cavH > Math.max(b.height * 2.45, b.height + 120)) {
    return null;
  }

  return { rowMinX, rowMaxX, minX, maxX, minY, maxY };
}

function sampleLocalBgColor(luma, width, height, box, isDark) {
  if (!luma) return isDark ? "#0c0c0c" : "#ffffff";
  if (isDark) return "#0c0c0c";
  const samples = [];
  const x0 = clamp(box.x, 0, width - 1);
  const y0 = clamp(box.y, 0, height - 1);
  const x1 = clamp(box.x + box.width, 0, width - 1);
  const y1 = clamp(box.y + box.height, 0, height - 1);
  const sx = Math.max(1, Math.floor((x1 - x0) / 14));
  const sy = Math.max(1, Math.floor((y1 - y0) / 14));
  for (let y = y0; y <= y1; y += sy) {
    for (let x = x0; x <= x1; x += sx) {
      samples.push(luma[y * width + x]);
    }
  }
  if (!samples.length) return "#ffffff";
  samples.sort((a, b) => a - b);
  const p78 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.78))];
  if (p78 >= 220) return "#ffffff";
  const v = clamp(p78, 30, 255);
  return `rgb(${v},${v},${v})`;
}

function expandBoxOverInk(luma, width, height, b, isDark) {
  let x1 = clamp(Math.floor(b.x), 0, width - 1);
  let y1 = clamp(Math.floor(b.y), 0, height - 1);
  let x2 = clamp(Math.ceil(b.x + b.width), 0, width - 1);
  let y2 = clamp(Math.ceil(b.y + b.height), 0, height - 1);
  const maxExpand = clamp(Math.round(Math.min(b.width, b.height) * 0.22), 6, 20);

  const isInk = (v) => (isDark ? v > 140 : v < 130);
  const countInkRow = (y, lx, rx) => {
    let hits = 0;
    for (let x = lx; x <= rx; x += 1) {
      if (isInk(luma[y * width + x])) hits += 1;
    }
    return hits;
  };
  const countInkCol = (x, ty, by) => {
    let hits = 0;
    for (let y = ty; y <= by; y += 1) {
      if (isInk(luma[y * width + x])) hits += 1;
    }
    return hits;
  };
  const isWallRow = (y, lx, rx) => countInkRow(y, lx, rx) > Math.max(12, (rx - lx + 1) * 0.52);
  const isWallCol = (x, ty, by) => countInkCol(x, ty, by) > Math.max(12, (by - ty + 1) * 0.52);
  const rowHasInk = (y, lx, rx) => {
    const c = countInkRow(y, lx, rx);
    return c >= 3 && c <= Math.max(12, (rx - lx + 1) * 0.52);
  };
  const colHasInk = (x, ty, by) => {
    const c = countInkCol(x, ty, by);
    return c >= 3 && c <= Math.max(12, (by - ty + 1) * 0.52);
  };

  for (let step = 0, clean = 0; step < maxExpand && y1 > 0; step += 1) {
    if (isWallRow(y1 - 1, x1, x2)) break;
    if (rowHasInk(y1 - 1, x1, x2)) {
      y1 -= 1;
      clean = 0;
    } else if (++clean >= 3) break;
    else y1 -= 1;
  }
  for (let step = 0, clean = 0; step < maxExpand && y2 < height - 1; step += 1) {
    if (isWallRow(y2 + 1, x1, x2)) break;
    if (rowHasInk(y2 + 1, x1, x2)) {
      y2 += 1;
      clean = 0;
    } else if (++clean >= 3) break;
    else y2 += 1;
  }
  for (let step = 0, clean = 0; step < maxExpand && x1 > 0; step += 1) {
    if (isWallCol(x1 - 1, y1, y2)) break;
    if (colHasInk(x1 - 1, y1, y2)) {
      x1 -= 1;
      clean = 0;
    } else if (++clean >= 3) break;
    else x1 -= 1;
  }
  for (let step = 0, clean = 0; step < maxExpand && x2 < width - 1; step += 1) {
    if (isWallCol(x2 + 1, y1, y2)) break;
    if (colHasInk(x2 + 1, y1, y2)) {
      x2 += 1;
      clean = 0;
    } else if (++clean >= 3) break;
    else x2 += 1;
  }

  const outX = clamp(x1 - 2, 0, width - 1);
  const outY = clamp(y1 - 2, 0, height - 1);
  return {
    x: outX,
    y: outY,
    width: Math.min(width - outX, x2 - x1 + 5),
    height: Math.min(height - outY, y2 - y1 + 5),
  };
}

export function refineByokBubblesAndInpaint(baseSource, width, height, bubbles) {
  if (!bubbles?.length || !width || !height) return { bubbles, inpaintDataUrl: null };

  let luma = null;
  if (baseSource) {
    try {
      const probe = document.createElement("canvas");
      probe.width = width;
      probe.height = height;
      const pctx = probe.getContext("2d", { willReadFrequently: true });
      pctx.drawImage(baseSource, 0, 0, width, height);
      const data = pctx.getImageData(0, 0, width, height).data;
      luma = new Uint8Array(width * height);
      for (let i = 0, p = 0; i < luma.length; i += 1, p += 4) {
        luma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
      }
    } catch {
      luma = null;
    }
  }

  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = width;
  maskCanvas.height = height;
  const mctx = maskCanvas.getContext("2d");
  let painted = 0;

  const refined = bubbles.map((orig) => {
    const b = { ...orig };
    const style = b.style || "normal";
    if (style !== "normal" && style !== "inverted") return b;

    if (luma && style === "normal") {
      const cav = tryFloodFillWhiteCavity(luma, width, height, b);
      if (cav) {
        // Erase the full detected interior cavity (1-2px inset from bubble outline so black border stays crisp).
        mctx.fillStyle = "#ffffff";
        const yStart = cav.minY + 1;
        const yEnd = cav.maxY - 1;
        for (let y = yStart; y <= yEnd; y += 1) {
          const lx = cav.rowMinX[y] + 1;
          const rx = cav.rowMaxX[y] - 1;
          if (rx > lx) {
            mctx.fillRect(lx, y, rx - lx + 1, 1);
          }
        }
        painted += 1;

        // Guard against horizontal side-neck spills into an adjacent connected speech-bubble lobe.
        const leftSamples = [];
        const rightSamples = [];
        for (let y = cav.minY; y <= cav.maxY; y += 1) {
          if (cav.rowMinX[y] <= cav.rowMaxX[y]) {
            leftSamples.push(cav.rowMinX[y]);
            rightSamples.push(cav.rowMaxX[y]);
          }
        }
        let maxSpanW = 0;
        if (leftSamples.length >= 8) {
          leftSamples.sort((a, c) => a - c);
          rightSamples.sort((a, c) => a - c);
          const medL = leftSamples[leftSamples.length >> 1];
          const medR = rightSamples[rightSamples.length >> 1];
          const sideSlack = Math.max(18, Math.round(b.width * 0.34));
          const minLobeL = Math.min(medL - 12, b.x - sideSlack);
          const maxLobeR = Math.max(medR + 12, b.x + b.width + sideSlack);
          for (let y = cav.minY; y <= cav.maxY; y += 1) {
            if (cav.rowMinX[y] > cav.rowMaxX[y]) continue;
            if (cav.rowMinX[y] < minLobeL) cav.rowMinX[y] = Math.min(medL, b.x - 4);
            if (cav.rowMaxX[y] > maxLobeR) cav.rowMaxX[y] = Math.max(medR, b.x + b.width + 4);
            const rw = cav.rowMaxX[y] - cav.rowMinX[y] + 1;
            if (rw > maxSpanW) maxSpanW = rw;
          }
        } else {
          maxSpanW = cav.maxX - cav.minX + 1;
        }

        // Trim narrow speech-bubble tails at top/bottom so text sits comfortably in the main body.
        const minBodyW = Math.max(18, Math.round(maxSpanW * 0.42));
        let bodyTop = cav.minY;
        const midY = (cav.minY + cav.maxY) >> 1;
        while (bodyTop < Math.min(b.y + 4, midY) && cav.rowMaxX[bodyTop] - cav.rowMinX[bodyTop] + 1 < minBodyW) {
          bodyTop += 1;
        }
        let bodyBottom = cav.maxY;
        while (
          bodyBottom > Math.max(b.y + b.height - 4, midY) &&
          cav.rowMaxX[bodyBottom] - cav.rowMinX[bodyBottom] + 1 < minBodyW
        ) {
          bodyBottom -= 1;
        }

        const bodyH = Math.max(14, bodyBottom - bodyTop + 1);
        const padY = Math.min(9, Math.max(3, Math.round(bodyH * 0.06)));
        const padX = Math.min(8, Math.max(3, Math.round(maxSpanW * 0.055)));
        let innerTop = bodyTop + padY;
        let innerBottom = bodyBottom - padY;
        if (innerBottom - innerTop < Math.max(14, b.height * 0.85)) {
          innerTop = Math.min(bodyTop + 2, b.y);
          innerBottom = Math.max(bodyBottom - 2, b.y + b.height);
        }

        const safeLeft = new Int32Array(height).fill(-1);
        const safeRight = new Int32Array(height).fill(-1);
        let boxLeft = width;
        let boxRight = 0;

        for (let y = innerTop; y <= innerBottom; y += 1) {
          const rL = cav.rowMinX[y];
          const rR = cav.rowMaxX[y];
          if (rL > rR) continue;
          const rawW = rR - rL + 1;
          const inset = Math.min(padX, Math.max(2, Math.floor((rawW - 12) / 2)));
          const sL = rL + inset;
          const sR = Math.max(sL + 4, rR - inset);
          safeLeft[y] = sL;
          safeRight[y] = sR;
          if (sL < boxLeft) boxLeft = sL;
          if (sR > boxRight) boxRight = sR;
        }

        const boxW = Math.max(20, boxRight - boxLeft + 1);
        const boxH = Math.max(16, innerBottom - innerTop + 1);

        // Build 9-band contour as [lFrac, rFrac] pairs (exact format expected by typography.js).
        const bandHalf = Math.max(1, Math.round(boxH * 0.03));
        const contour = [];
        for (let bi = 0; bi < 9; bi += 1) {
          const t = (bi + 1) / 10;
          const cy = Math.round(innerTop + t * boxH);
          const y0 = Math.max(innerTop, cy - bandHalf);
          const y1 = Math.min(innerBottom, cy + bandHalf);
          let bL = boxLeft;
          let bR = boxRight;
          let any = false;
          for (let y = y0; y <= y1; y += 1) {
            if (safeLeft[y] < 0) continue;
            if (!any) {
              bL = safeLeft[y];
              bR = safeRight[y];
              any = true;
            } else {
              if (safeLeft[y] > bL) bL = safeLeft[y];
              if (safeRight[y] < bR) bR = safeRight[y];
            }
          }
          if (!any || bR - bL < 10) {
            bL = boxLeft + Math.round(boxW * 0.15);
            bR = boxRight - Math.round(boxW * 0.15);
          }
          const lFrac = clamp((bL - boxLeft) / boxW, 0, 0.42);
          const rFrac = clamp((bR - boxLeft) / boxW, lFrac + 0.18, 1);
          contour.push([+lFrac.toFixed(3), +rFrac.toFixed(3)]);
        }

        const midW =
          (contour[3][1] - contour[3][0] + (contour[4][1] - contour[4][0]) + (contour[5][1] - contour[5][0])) / 3;
        const edgeW = (contour[0][1] - contour[0][0] + (contour[8][1] - contour[8][0])) / 2;
        const shape = midW > 0 && edgeW / midW < 0.88 ? "oval" : "rect";

        b.x = Math.round(boxLeft);
        b.y = Math.round(innerTop);
        b.width = Math.round(boxW);
        b.height = Math.round(boxH);
        b.contour = contour;
        b.shape = shape;
        b.glyphHeight = clamp(Math.round(b.glyphHeight || 14), 10, 17);
        return b;
      }
    }

    // Fallback for inverted dark panels or open/borderless bubbles: expand tightly over clipped ink
    // and sample local background color so gray halftones or dark panels blend cleanly.
    const isDark = style === "inverted";
    const box = luma
      ? expandBoxOverInk(luma, width, height, b, isDark)
      : {
          x: Math.max(0, b.x - 4),
          y: Math.max(0, b.y - 4),
          width: Math.min(width - Math.max(0, b.x - 4), b.width + 8),
          height: Math.min(height - Math.max(0, b.y - 4), b.height + 8),
        };
    const r = Math.min(10, Math.round(Math.min(box.width, box.height) * 0.2));
    mctx.fillStyle = sampleLocalBgColor(luma, width, height, box, isDark);
    mctx.beginPath();
    mctx.roundRect(box.x, box.y, box.width, box.height, r);
    mctx.fill();
    painted += 1;

    b.x = box.x;
    b.y = box.y;
    b.width = box.width;
    b.height = box.height;
    b.contour = null;
    b.glyphHeight = clamp(Math.round(b.glyphHeight || 13), 10, 16);
    return b;
  });

  return {
    bubbles: refined,
    inpaintDataUrl: painted > 0 ? maskCanvas.toDataURL("image/png") : null,
  };
}
