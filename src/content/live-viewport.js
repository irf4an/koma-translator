import { sampleImageReadiness } from "./detect.js";

// One observation per reader element until its next processing attempt.
// IntersectionObserver timestamps use the content document's performance clock.
// Never query layout, request another pump, or retain page URLs in a report.
export function createLiveViewport(now, onPause) {
  const targets = new Map();
  let observer;
  let enabled = true;
  let foreground = true;
  let epoch = 0;
  let scan;
  let watchingImages = false;
  let sources;
  let imageSequence = 0;

  function sample(el, event, time = now()) {
    const item = targets.get(el);
    const record = item?.view.image;
    if (!record || item.bound || item.pick) return;
    if (event === "attribute" || event === "detection") record.token = ++imageSequence;
    const state = sampleImageReadiness(el);
    const last = record.last;
    if (last) {
      const elapsed = Math.max(0, time - record.time);
      record[last.reason] = (record[last.reason] || 0) + elapsed;
      if (last.reason !== "ready") {
        if (last.lazy) record.lazyMs += elapsed;
        if (!last.dimensions) record.noSizeMs += elapsed;
        if (!last.complete) record.incompleteMs += elapsed;
      }
    }
    if (event === "load") record.loads++;
    if (event === "error") record.errors++;
    if (event === "unready") record.checks[state.reason] = (record.checks[state.reason] || 0) + 1;
    if (state.reason === "ready") {
      record.firstReady ??= time;
      record.since ??= time;
      if (last?.reason !== "ready") record.via = event;
    } else {
      record.since = null;
    }
    record.time = time;
    record.last = state;
  }

  function imageEvent(event) {
    if (targets.has(event.target)) sample(event.target, event.type);
  }

  function observeImages() {
    if (watchingImages) return;
    watchingImages = true;
    document.addEventListener("load", imageEvent, true);
    document.addEventListener("error", imageEvent, true);
    if (typeof MutationObserver !== "undefined") {
      sources = new MutationObserver(records => {
        for (const { target } of records) {
          if (targets.has(target)) sample(target, "attribute");
        }
      });
      sources.observe(document.documentElement, { subtree: true, attributes: true,
        attributeFilter: ["src", "srcset", "loading", "data-src", "data-srcset"] });
    }
  }

  function stopImages() {
    if (!watchingImages) return;
    sources?.disconnect();
    sources = null;
    document.removeEventListener("load", imageEvent, true);
    document.removeEventListener("error", imageEvent, true);
    watchingImages = false;
  }

  function update(view, visible, time) {
    // Keep a bounded history of visibility changes so that a delayed
    // refinement reply can be classified at eviction time, even offscreen.
    if (view.history && (!view.history.length || visible !== (view.start != null))) {
      view.history.push({ time, visible, seen: visible || view.first != null });
      if (view.history.length > 32) view.history.shift();
    }
    if (visible === (view.start != null)) return;
    if (visible) {
      if (view.first == null) {
        view.first = time;
        view.firstEpoch = epoch;
      }
      view.start = time;
    } else {
      if (view.stages) {
        // Intersections can arrive late. Intersect their timestamps with
        // completed stages and carry the open stage up to the exit.
        const parts = view.parts ??= {};
        addVisible(parts, view, time);
      }
      view.wait = waitMs(view, time);
      if (view.end == null || time < view.end) view.leftBeforeReady = true;
      view.start = null;
    }
  }
  function consume(entries) {
    for (const entry of entries) {
      const item = targets.get(entry.target);
      if (!item) continue;
      item.inside = entry.isIntersecting && entry.intersectionRatio >= 0.001;
      update(item.view, item.inside && foreground, entry.time);
    }
  }
  function flush() {
    if (observer) consume(observer.takeRecords());
  }
  function visibility() {
    flush();
    const visible = enabled && !document.hidden;
    const time = now();
    if (foreground && !visible) {
      epoch++;
      onPause?.(time);
    }
    foreground = visible;
    for (const item of targets.values()) update(item.view, item.inside && foreground, time);
  }
  function watch(all, trackDrops = false) {
    if (typeof IntersectionObserver === "undefined") return;
    if (!observer) {
      foreground = enabled && !document.hidden;
      observer = new IntersectionObserver(consume, { threshold: 0.001 });
      document.addEventListener("visibilitychange", visibility);
    }
    flush();
    if (trackDrops) {
      const time = now();
      scan = { start: scan?.start ?? time, time, count: (scan?.count || 0) + 1,
        total: all.length, busy: 0, covered: 0, unready: 0 };
    } else stopImages();
    for (const [el, item] of targets) {
      if (el.isConnected) continue;
      update(item.view, false, now());
      observer.unobserve(el);
      targets.delete(el);
    }
    for (const { el, kind } of all) {
      if (targets.has(el)) continue;
      targets.set(el, { inside: false, view: { wait: 0, history: trackDrops ? [] : undefined,
        detected: trackDrops ? scan.time : undefined } });
      if (trackDrops && kind === "img") {
        observeImages();
        targets.get(el).view.image = { checks: {}, loads: 0, errors: 0, lazyMs: 0, noSizeMs: 0, incompleteMs: 0 };
        sample(el, "detection", scan.time);
      }
      observer.observe(el);
    }
  }
  function candidate(el, decision, offset) {
    if (!scan) return;
    const item = targets.get(el);
    if (item?.view.image && !item.bound) sample(el, decision);
    if (decision === "picked") {
      if (item) item.pick = { ...scan, offset, priorUnready: item.unready || 0 };
    } else {
      scan[decision]++;
      if (decision === "unready" && item) item.unready = (item.unready || 0) + 1;
    }
  }
  function select(el, selected) {
    flush();
    const item = targets.get(el);
    if (item && !item.bound) item.view.before = waitMs(item.view, selected);
  }
  function bind(el, selected) {
    flush();
    const item = targets.get(el);
    if (!item) return;
    // A manual retranslation or recycled reader element starts a new wait.
    if (item.bound) {
      update(item.view, false, selected);
      item.view = { wait: 0, history: item.view.history ? [] : undefined };
      if (foreground && item.inside) update(item.view, true, selected);
    }
    item.bound = true;
    item.view.pick = item.pick;
    item.pick = null;
    item.unready = 0;
    item.view.before ??= waitMs(item.view, selected);
    return item.view;
  }
  function disconnect() {
    scan = null;
    stopImages();
    if (!observer) return;
    flush();
    const time = now();
    epoch++;
    onPause?.(time);
    for (const item of targets.values()) update(item.view, false, time);
    targets.clear();
    observer.disconnect();
    observer = null;
    document.removeEventListener("visibilitychange", visibility);
  }
  return {
    watch, candidate, select, bind, disconnect, flush,
    foregroundEpoch: () => foreground ? epoch : null,
    imageToken(el) { return targets.get(el)?.view.image?.token; },
    setEnabled(value) {
      enabled = value;
      if (observer) visibility();
    },
  };
}

export function waitMs(view, time) {
  return view.wait + (view.start == null ? 0 : Math.max(0, Math.min(time, view.end ?? time) - view.start));
}

export function visibilityAtDrop(view, timestamp) {
  if (!Number.isFinite(timestamp)) return "unknown";
  const time = timestamp - performance.timeOrigin;
  const state = view?.history?.findLast(entry => entry.time <= time);
  return !state ? "unknown" : state.visible ? "visible" : state.seen ? "left" : "unseen";
}

// Intersect observed visibility before selection with the recorded stages of
// earlier automatic attempts. Overlap is evidence of activity, not causation.
export function describeStartup(group, labels, seconds, engine = "Google") {
  const picks = group.filter(r => r.view?.pick && r.role !== "manual");
  if (!picks.length) return [];
  const startup = picks.filter(r => r.id <= 5);
  const waits = picks.filter(r => r.view.before > 0).sort((a, b) => b.view.before - a.view.before).slice(0, 3);
  if (!startup.length && !waits.length) return [];
  const lines = ["", engine + " startup selection · first five attempts + longest pre-selection waits",
    "Since first reader scan · detected / first visible / selected / visible wait before selection",
    "Image readiness is sampled. Lazy, incomplete and missing dimensions can overlap."];
  for (const r of new Set([...startup, ...waits])) {
    const v = r.view, p = v.pick;
    const relative = t => t == null ? "—" : seconds(t - p.start);
    lines.push("#" + r.id + " · " + r.role + " · offset " + p.offset + " · " +
      [relative(v.detected), relative(v.first), relative(r.selected), seconds(v.before || 0)].join(" / "),
      "  Scan " + p.count + " · targets " + p.total + " · skipped busy / covered / unready " +
      [p.busy, p.covered, p.unready].join(" / ") + " · prior unready checks " + p.priorUnready);
    const img = v.image;
    if (img) {
      const reasons = ["placeholder", "loading", "missing", "small", "detached"];
      const ready = img.since;
      lines.push("  First ready / latest ready / ready to pick  " +
        [relative(img.firstReady), relative(ready), ready == null ? "—" : seconds(Math.max(0, r.selected - ready))].join(" / ") +
        " · via " + (img.via || "unknown") + " · load / error " + img.loads + " / " + img.errors,
        "  Unready checks · placeholder / loading / no size / too small / detached  " +
        reasons.map(k => img.checks[k] || 0).join(" / "),
        "  Time by reason  " + reasons.map(k => seconds(img[k] || 0)).join(" / "),
        "  While unready · incomplete / no dimensions / lazy hint  " +
        [img.incompleteMs, img.noSizeMs, img.lazyMs].map(seconds).join(" / "));
    }
    if (!v.before) continue;
    const parts = {};
    let readyBusy = 0, visibleReady = 0;
    const since = img?.since ?? Infinity;
    for (let i = 0; i < v.history.length; i++) {
      const event = v.history[i];
      if (event.visible) visibleReady += Math.max(0, Math.min(r.selected, v.history[i+1]?.time ?? r.selected) - Math.max(since, event.time));
    }
    for (const other of picks) {
      if (other.selected >= r.selected) continue;
      for (let i = 0; i < v.history.length; i++) {
        const event = v.history[i];
        if (!event.visible || event.time >= r.selected) continue;
        const end = Math.min(r.selected, v.history[i + 1]?.time ?? r.selected);
        for (const stage of other.view.stages || []) {
          const duration = Math.min(end, stage.end) - Math.max(event.time, stage.start);
          const key = "#" + other.id + " " + labels[stage.key];
          if (duration > 0) {
            parts[key] = (parts[key] || 0) + duration;
            readyBusy += Math.max(0, Math.min(end, stage.end) - Math.max(event.time, stage.start, since));
          }
        }
      }
    }
    const entries = Object.entries(parts).sort((a, b) => b[1] - a[1]);
    if (img && Number.isFinite(since)) lines.push("  Visible before pick · ready / ready during earlier work / ready outside earlier work  " +
      [visibleReady, readyBusy, Math.max(0, visibleReady - readyBusy)].map(seconds).join(" / "));
    const rest = Math.max(0, v.before - entries.reduce((n, [, ms]) => n + ms, 0));
    lines.push("  Overlap with earlier attempts · " + [...entries.slice(0, 4), ["Unattributed", rest]]
      .map(([k, ms]) => k + " " + seconds(ms)).join(" · "));
  }
  return lines;
}

function addVisible(parts, view, time) {
  if (view.start == null) return;
  for (const { key, start, end } of view.stages) {
    const ms = Math.min(time, end) - Math.max(view.start, start);
    if (ms > 0) parts[key] = (parts[key] || 0) + ms;
  }
}

export function describeViewport(group, time, seconds, labels) {
  const eligible = group.filter(r => r.outcome === "translated" || r.outcome === "cached");
  const seen = eligible.filter(r => r.view?.first != null);
  const ready = seen.filter(r => r.end <= r.view.first);
  const waiting = seen.filter(r => r.end > r.view.first);
  const early = waiting.filter(r => r.view.first < r.selected);
  const ahead = seen.filter(r => r.role === "ahead");
  const fresh = seen.filter(r => r.outcome === "translated");
  const pending = group.filter(r => !r.outcome && r.view?.start != null);
  const waits = seen.map(r => waitMs(r.view, time)).sort((a, b) => a - b);
  const percent = (n, all) => all ? (100 * n / all).toFixed(1) + "%" : "—";
  const lines = [
    "", "Reading · translated + cached overlays",
    "Seen / unseen or unobserved  " + seen.length + " / " + (eligible.length - seen.length),
    "Ready on entry  " + ready.length + " / " + seen.length + " (" + percent(ready.length, seen.length) + ")",
    "Fresh ready / seen  " + fresh.filter(r => r.end <= r.view.first).length + " / " + fresh.length,
    "Entered before selection / during processing  " + early.length + " / " + (waiting.length - early.length),
    "Ahead ready / seen / processed  " + ready.filter(r => r.role === "ahead").length + " / " +
      ahead.length + " / " + eligible.filter(r => r.role === "ahead").length,
  ];
  if (seen.length) {
    const total = waits.reduce((a, b) => a + b, 0);
    const before = early.reduce((n, r) => n + r.view.before, 0);
    lines.push("Visible wait · total  " + seconds(total),
      "Before selection / processing  " + seconds(before) + " / " + seconds(Math.max(0, total - before)),
      "Avg / P50 / P95 / max  " + [total / seen.length, waits[Math.ceil(.5 * seen.length) - 1],
        waits[Math.ceil(.95 * seen.length) - 1], waits.at(-1)].map(seconds).join(" / "),
      "Waited / visibility interrupted  " + waiting.length + " / " + waiting.filter(r => r.view.leftBeforeReady).length);
    const slow = waiting.map(r => ({ id: r.id, ms: waitMs(r.view, time), view: r.view })).sort((a, b) => b.ms - a.ms);
    if (slow.length) lines.push("Longest visible waits  " + slow.slice(0, 5).map(r => "#" + r.id + " " + seconds(r.ms)).join(" · "));
    if (labels && slow.length) {
      lines.push("Visible time by stage · longest waits");
      for (const { id, view } of slow.slice(0, 5)) {
        if (!view.stages) continue;
        const parts = { ...view.parts };
        addVisible(parts, view, time);
        const items = [["Before selection", view.before], ...Object.entries(labels).map(([k, label]) => [label, parts[k]])];
        lines.push("#" + id + " · " + items.filter(([, ms]) => ms > 0).sort((a, b) => b[1] - a[1])
          .map(([label, ms]) => label + " " + seconds(ms)).join(" · "));
      }
    }
  }
  for (const r of pending) lines.push("Visible pending #" + r.id + "  " + seconds(waitMs(r.view, time)));
  lines.push("Foreground intersections only. Simultaneous page waits overlap.");
  return lines;
}
