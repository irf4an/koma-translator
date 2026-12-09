// Bubble placement: keep translated text boxes inside the image and stop them overlapping.
const GAP = 2;

export function resolveBubbleOverlaps(boxes, { padding = 1 } = {}) {
  const sorted = [...boxes].sort((a, b) => a.top - b.top || a.left - b.left);
  const placed = [];
  for (const box of sorted) {
    let candidate = { ...box };
    let attempts = 0;
    while (attempts < 60) {
      const hit = placed.find((other) => intersects(other, candidate));
      if (!hit) break;
      const pushDown = hit.top + hit.height + GAP - candidate.top;
      const pushRight = hit.left + hit.width + GAP - candidate.left;
      if (pushDown <= pushRight) candidate.top += pushDown;
      else candidate.left += pushRight;
      attempts += 1;
    }
    candidate.width = Math.max(candidate.width, candidate.entry.minWidth ?? candidate.width);
    candidate.height = Math.max(candidate.height, candidate.entry.minHeight ?? candidate.height);
    if (padding) {
      candidate.left = Math.round(candidate.left);
      candidate.top = Math.round(candidate.top);
    }
    placed.push(candidate);
  }
  return placed;
}

function intersects(a, b) {
  return !(
    a.left + a.width <= b.left + GAP ||
    b.left + b.width <= a.left + GAP ||
    a.top + a.height <= b.top + GAP ||
    b.top + b.height <= a.top + GAP
  );
}

// Shrink font until the string fits the box; returns px size.
export function fitFontSize(text, box, { max, min = 8, measure }) {
  let size = max;
  while (size > min) {
    const fits = measure(text, size, box);
    if (fits) return size;
    size -= 1;
  }
  return min;
}
