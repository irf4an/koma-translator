import { readCovers, saveCover } from "../shared/yomichi-covers.js";
import { thumbnail } from "../shared/yomichi-thumbnail.js";
import { t } from "../shared/i18n.js";
import { el } from "./ui.js";

export function coverInitials(title) {
  const words = title.split(/\s+/).map(word => word.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[1]].map(word => [...word][0]) :
    [...(words[0] || "?")].slice(0, 2);
  return [...letters.join("").toUpperCase()].slice(0, 2).join("");
}

export function coverLoader() {
  const pending = new Map();
  function release(node) {
    const entry = pending.get(node);
    if (entry?.url) URL.revokeObjectURL(entry.url);
    pending.delete(node);
    node.querySelector("img")?.remove();
  }
  // One transaction per intersection batch, even when the rail and
  // detail pane both display the same cover.
  const observer = new IntersectionObserver(async changes => {
    const batch = [];
    for (const { target, isIntersecting } of changes) {
      if (!isIntersecting || !target.isConnected) release(target);
      else if (!pending.has(target)) {
        const entry = { node: target };
        pending.set(target, entry);
        batch.push(entry);
      }
    }
    if (!batch.length) return;
    const blobs = await readCovers(batch.map(entry => entry.node.dataset.cover)).catch(() => null);
    for (const entry of batch) {
      const { node } = entry;
      if (pending.get(node) !== entry) continue;
      const blob = blobs?.get(node.dataset.cover);
      if (!(blob instanceof Blob) || !node.isConnected) {
        release(node);
        continue;
      }
      entry.url = URL.createObjectURL(blob);
      const img = el("img", { alt: "", decoding: "async", src: entry.url });
      img.onerror = () => { if (pending.get(node) === entry) release(node); };
      img.onload = () => {
        if (entry.url) URL.revokeObjectURL(entry.url);
        entry.url = null;
      };
      node.append(img);
    }
  }, { rootMargin: "240px" });
  function observe(root) {
    for (const node of root.querySelectorAll("[data-cover]")) observer.observe(node);
  }
  function clear(root) {
    for (const node of root.querySelectorAll("[data-cover]")) {
      observer.unobserve(node);
      release(node);
    }
  }
  function reset() {
    observer.disconnect();
    for (const node of pending.keys()) release(node);
  }
  return { observe, clear, reset };
}

export function coverControls(source, exists, { action, finish, report }) {
  const { key, latest } = source;
  const save = async blob => {
    if (!await saveCover(key, latest.lastReadAt, blob)) return report("shelfCoverError");
    await finish(blob ? "shelfCoverSaved" : "shelfCoverRemoved", key);
  };
  const picker = el("input", { type: "file", hidden: true, accept: "image/png,image/jpeg,image/webp",
    onchange: async () => {
      const file = picker.files[0];
      picker.value = "";
      if (!file) return;
      let bitmap;
      try {
        if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size >= 10 * 1024 * 1024)
          return report("shelfCoverError");
        bitmap = await createImageBitmap(file);
        const blob = await thumbnail(bitmap, bitmap.width, bitmap.height);
        if (!blob) return report("shelfCoverError");
        if (picker.isConnected) await save(blob);
      } catch { report("shelfCoverError"); }
      finally { bitmap?.close(); }
    } });
  return [picker, action(t("shelfCover") + " · " + source.host, () => picker.click(), "history-text-button cover-pick"),
    exists ? action(t("shelfRemoveCover") + " · " + source.host, () => save(null), "history-text-button cover-remove") : null];
}
