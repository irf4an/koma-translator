import { t } from "../shared/i18n.js";
import { saveCover, MAX_COVER_BYTES } from "../shared/yomichi-covers.js";
import { thumbnail } from "../shared/yomichi-thumbnail.js";
import { coverInitials } from "./history-covers.js";
import { el } from "./ui.js";

const BATCH = 8;
const MAX_IMAGE = 4 * 1024 * 1024;

// Only request AniList's image CDN. Never put an external URL in the shelf DOM.
async function fetchPreview(url, signal) {
  const target = new URL(url);
  if (target.origin !== "https://s4.anilist.co" || !target.pathname.startsWith("/file/anilistcdn/media/manga/cover/"))
    throw Error("Unknown cover URL");
  const response = await fetch(target, { credentials: "omit", referrerPolicy: "no-referrer",
    redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
  const type = response.headers.get("content-type")?.split(";")[0];
  if (!response.ok || !["image/jpeg", "image/webp", "image/png"].includes(type) ||
      Number(response.headers.get("content-length")) > MAX_IMAGE) {
    await response.body?.cancel();
    throw Error("Invalid image");
  }
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_IMAGE) {
      await reader.cancel();
      throw Error("Image too large");
    }
    parts.push(value);
  }
  const bitmap = await createImageBitmap(new Blob(parts, { type }));
  try {
    const blob = await thumbnail(bitmap, bitmap.width, bitmap.height);
    if (!blob?.size || blob.size > MAX_COVER_BYTES || blob.type !== "image/webp") throw Error("Invalid cover");
    return blob;
  } finally { bitmap.close(); }
}

export function findCovers(shell, sources, finish) {
  if (!sources.length || shell.querySelector("dialog[open]")) return;
  const controller = new AbortController();
  const { signal } = controller;
  const previews = new Map();
  const status = el("div", { role: "status" });
  const cancel = el("button", { type: "button", className: "history-text-button", onclick: () => dialog.close() }, t("cancel"));
  const search = el("button", { type: "submit", className: "btn btn-primary cover-query" }, t("shelfCoverSearch"));
  const save = el("button", { type: "button", className: "btn btn-primary cover-save", onclick: persist });
  let busy = false, saving = false;
  const rows = sources.slice(0, BATCH).map(source => {
    const title = source.title.slice(0, 180).trim().replace(/\s+[·•|]+\s*$/u, "");
    const input = el("input", { type: "search", value: title, maxLength: 180, "aria-label": title + " · " + source.host });
    const check = el("input", { type: "checkbox", "aria-label": t("shelfCoverUse") + " · " + title + " · " + source.host,
      disabled: true, onchange: update });
    const preview = el("div", { className: "cover-preview", "data-initials": coverInitials(title), "aria-hidden": "true" });
    const note = el("small");
    const select = el("select", { hidden: true, "aria-label": t("shelfCoverOptions") + " · " + title });
    const row = { source, input, check, preview, note, select };
    input.oninput = () => {
      clear(row);
      update();
    };
    select.onchange = async () => {
      busy = true;
      update();
      await display(row, true);
      busy = false;
      update();
      if (dialog.open && document.activeElement === document.body) select.focus();
    };
    row.node = el("div", { className: "shelf-cover-choice" }, [
      preview, el("div", {}, [el("strong", { dir: "auto" }, source.title), el("small", {}, source.host), input, select, note]), check,
    ]);
    return row;
  });
  const dialog = el("dialog", { className: "history-dialog cover-finder", "aria-labelledby": "cover-heading",
    oncancel: event => { if (saving) event.preventDefault(); },
    onclose: () => {
      controller.abort();
      for (const row of rows) clear(row);
      dialog.remove();
    } }, el("form", { onsubmit: run }, [
    el("h2", { id: "cover-heading" }, t("shelfFindCovers")),
    el("p", {}, t("shelfCoverPrivacy").replace("{n}", BATCH)),
    el("div", { className: "shelf-cover-choices" }, rows.map(row => row.node)),
    el("footer", {}, [status, cancel, search, save]),
  ]));
  shell.append(dialog);
  update();
  dialog.showModal();

  function clear(row) {
    if (row.url) URL.revokeObjectURL(row.url);
    row.url = row.blob = null;
    row.preview.replaceChildren();
    row.check.checked = false;
    row.check.disabled = true;
    row.note.textContent = "";
    row.select.hidden = true;
  }
  function update() {
    let count = 0;
    for (const row of rows) {
      row.input.readOnly = busy;
      row.select.disabled = busy;
      row.check.disabled = busy || !row.blob;
      if (row.check.checked) count++;
    }
    cancel.disabled = saving;
    search.disabled = busy || !rows.some(row => row.input.value.trim().length >= 2 && !row.blob);
    search.hidden = search.disabled && !busy && rows.some(row => row.blob);
    save.hidden = !rows.some(row => row.blob);
    save.disabled = busy || !count;
    save.textContent = t("shelfCoverSave").replace("{n}", count);
    if (!busy) status.textContent = save.hidden ? "" : t("shelfCoverCheck");
  }
  async function display(row, checked) {
    const candidate = row.candidates[row.select.selectedIndex];
    clear(row);
    row.select.hidden = row.candidates.length < 2;
    row.note.textContent = t("shelfCoverLoading");
    try {
      const url = candidate.coverUrl;
      if (!previews.has(url)) previews.set(url, fetchPreview(url, signal));
      const blob = await previews.get(url);
      if (!dialog.open) return;
      row.blob = blob;
      row.url = URL.createObjectURL(blob);
      row.preview.append(el("img", { src: row.url, alt: candidate.title }));
      row.note.textContent = row.select.hidden ? row.select.value : "";
      row.check.checked = checked;
    } catch {
      previews.delete(candidate.coverUrl);
      row.note.textContent = t("shelfCoverUnavailable");
    }
  }
  async function run(event) {
    event.preventDefault();
    if (busy || search.disabled) return;
    busy = true;
    update();
    status.textContent = t("shelfCoverLoading");
    const results = new Map();
    let attempted = false;
    try {
      const { searchOfficialCoverCandidates } = await import("../shared/cover-fetcher.js");
      for (const row of rows) {
        const query = row.input.value.trim();
        if (!dialog.open) return;
        if (query.length < 2 || row.blob) continue;
        try {
          if (!results.has(query)) {
            if (attempted) await new Promise(resolve => setTimeout(resolve, 500));
            attempted = true;
            if (!dialog.open) return;
            results.set(query, await searchOfficialCoverCandidates(query, { signal, aniListOnly: true }));
          }
          if (!dialog.open) return;
          row.candidates = results.get(query);
          if (!row.candidates.length) {
            row.note.textContent = t("shelfCoverNoMatch");
            continue;
          }
          row.select.replaceChildren(...row.candidates.map(c => el("option", {},
            [c.title, c.year, c.meta.storyAuthors[0]].filter(Boolean).join(" · "))));
          // Only suggest a unique exact title/alias. Saving always needs confirmation.
          const exact = row.candidates.filter(c => c.titles.some(s => s.trim().toLowerCase() === query.toLowerCase()));
          row.select.selectedIndex = exact.length === 1 ? row.candidates.indexOf(exact[0]) : 0;
          await display(row, exact.length === 1);
        } catch { row.note.textContent = t("shelfCoverUnavailable"); }
      }
    } finally {
      busy = false;
      update();
      if (dialog.open && document.activeElement === document.body)
        (rows.find(row => row.blob)?.check ?? rows[0].input).focus();
    }
  }
  async function persist() {
    if (busy || !dialog.open) return;
    busy = saving = true;
    update();
    let failed = false;
    for (const { check, source, blob } of rows) {
      if (!dialog.open) break;
      if (!check.checked || !blob) continue;
      const ok = await saveCover(source.key, source.latest.lastReadAt, blob, null, { onlyMissing: true }).catch(() => false);
      if (!ok) failed = true;
    }
    dialog.close();
    await finish(failed ? "shelfCoverPartial" : "shelfCoverSaved");
    if (shell.querySelector(".find-covers")?.hidden && document.activeElement === document.body)
      shell.querySelector("[data-mode=grid]")?.focus();
  }
}
