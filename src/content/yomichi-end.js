// Sample only the active image and its controls, never fetch or mount pages.
export function endSample(layout, ready) {
  const { anchor, view } = layout;
  const fire = layout.adapter === "fire";
  const image = fire ? anchor.querySelector("img.reader-page__image") : anchor;
  if (!ready(image)) return null;
  const rect = image.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || rect.top >= view.top + view.height ||
      rect.bottom <= view.top) return null;
  let index, total;
  if (fire) {
    index = layout.activePage;
    total = layout.total;
    if (index === total && !document.querySelector(
      'button.reader-progress__segment[aria-label="Page ' + index + ' of ' + total + '"]')) return null;
  } else {
    const parent = image.parentElement;
    if (parent?.id !== "_imageList" || !/^\d+$/.test(image.dataset.imageIndex)) return null;
    total = Number(parent.dataset.imageCount);
    index = Number(image.dataset.imageIndex) + 1;
    if (parent.childElementCount !== total || parent.children[index - 1] !== image) return null;
  }
  if (!Number.isSafeInteger(total) || total < 2 || index < 1 || index > total) return null;
  const bottom = rect.bottom <= view.top + view.height + 1 && rect.bottom >= view.top + Math.min(80, rect.height);
  // Virtual readers may reuse the same node with a different image.
  // This identity lives only for the dwell timer, never in a stored position.
  return { image, source: image.currentSrc || image.src, imageId: image.dataset.imageId, index, total, end: index === total && bottom,
    geometry: [rect.left, rect.top, rect.width, rect.height, view.height, view.top].join("/") };
}

export function sameEnd(a, b) {
  return !!a?.end && !!b?.end && a.image === b.image && a.source === b.source &&
    a.imageId === b.imageId && a.index === b.index &&
    a.total === b.total && a.geometry === b.geometry;
}
