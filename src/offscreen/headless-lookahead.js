// The decoded image, OCR output and LaMa canvas stay in this document.
// Only a single-use ticket and numeric timings go back to the worker.
export function createHeadlessLookahead(prepare) {
  let slot = null;

  function matches(ticket) {
    return slot && ticket?.id === slot.id && ticket.pageIndex === slot.pageIndex;
  }

  function detach() {
    const old = slot;
    slot = null;
    clearTimeout(old.expiry);
    old.release(false);
    return old;
  }

  async function discard(ticket) {
    if (!matches(ticket)) return;
    const old = detach();
    await old.task;
    await old.page?.ocr.inpaintRefinePromise?.catch(() => null);
  }

  function reserve(ticket, settings) {
    if (!ticket) return;
    if (slot) void discard(slot);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const current = { ...ticket, gate, release, settings };
    slot = current;
    // Reclaim orphaned work if the extension worker disappears.
    current.expiry = setTimeout(() => { void discard(ticket); }, 180_000);
    return refinement => {
      // Wait outside the exclusive OCR queue. LaMa itself can wait for OCR idle.
      Promise.resolve(refinement).catch(() => null).then(() => release(true));
    };
  }

  async function start(ticket, dataUrl) {
    if (!matches(ticket) || slot.task || !dataUrl) return false;
    const current = slot;
    current.task = (async () => {
      if (!await current.gate || slot !== current) return false;
      current.page = await prepare(dataUrl, current.settings, () => slot === current);
      return !!current.page && slot === current;
    })().catch(() => false);
    const ok = await current.task;
    if (!ok && slot === current) detach();
    return ok;
  }

  function take(ticket, index) {
    if (!matches(ticket) || ticket.pageIndex !== index || !slot.page) return null;
    return detach().page;
  }
  return { reserve, start, take, discard };
}
