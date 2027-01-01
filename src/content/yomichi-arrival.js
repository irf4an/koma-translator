import { UI_THEMES } from "../shared/ui-theme.js";
import { seriesCover } from "./yomichi-cover.js";
import { listAdapter } from "../shared/yomichi-capabilities.js";
import { MESSAGE } from "../shared/consts.js";
import { t, uiLang } from "../shared/i18n.js";
import { isResumePage } from "../shared/site-features.js";
import { resolveResume } from "../shared/yomichi-resume.js";
import { readingUrl } from "../shared/yomichi-history.js";

function suggestion(scan, hint) {
  if (hint.choose || !scan?.sourceKey || scan.status !== "scanned") return {};
  const { entries, origin, complete, order, generic } = scan;
  const reference = { chapterLabel: hint.label };
  const input = { entries, origin, complete, order, generic, reference };
  const saved = hint.anchor;
  const match = saved ? entries.find(e => e.url === saved.url && (e.language || null) === saved.language &&
    (e.edition || null) === saved.edition) : resolveResume(input).candidate;
  if (!match) return {};
  const decision = resolveResume({ ...input, confirmedUrl: match.url });
  return { match, next: decision.status === "ready" ? decision.next : null, key: scan.sourceKey };
}

function node(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

export function createArrival(active, site) {
  let url, timer, closeTimer, card, version = 0, dismissed;
  let observer, expiry, debounce, checked, coverBusy, coverSent;
  function disconnect() {
    observer?.disconnect();
    observer = null;
    clearTimeout(expiry);
    clearTimeout(debounce);
  }
  function observeList(seq) {
    if (observer || checked || !valid(seq)) return;
    const container = document.querySelector(".chapter-list,#chapters,#_listUl,.chapters,[data-chapter-number]")?.parentElement
      || document.querySelector("main") || document.body;
    if (!container) return;
    let attempts = 0;
    observer = new MutationObserver(changes => {
      if (!valid(seq)) return disconnect();
      if (!changes.some(c => Array.from(c.addedNodes).some(n => n.nodeType === 1 &&
          (n.matches("a[href]") || n.querySelector("a[href]"))))) return;
      clearTimeout(debounce);
      debounce = setTimeout(async () => {
        if (!valid(seq) || checked) return disconnect();
        if (++attempts >= 3) disconnect();
        const data = await inspect(seq, true).catch(() => null);
        if (data && valid(seq)) show(seq, data);
      }, 250);
    });
    observer.observe(container, { childList: true, subtree: true });
    expiry = setTimeout(disconnect, 15000);
  }
  const valid = seq => version === seq && url === location.href && active() && !dismissed;
  function hide() {
    disconnect();
    version++;
    clearTimeout(closeTimer);
    clearTimeout(timer);
    timer = null;
    card?.remove();
    card = null;
  }
  function reset() {
    hide();
    checked = false;
    coverBusy = coverSent = null;
    url = null;
    dismissed = false;
  }
  const ask = payload => chrome.runtime.sendMessage({ target: "background", type: MESSAGE.YOMICHI_ARRIVAL,
    payload: { ...payload, url } }).catch(() => null);
  const titleOfPage = () => site.title(url);
  const candidate = url => isResumePage(url) || site.eligible(url);

  function show(seq, data) {
    if (!valid(seq)) return;
    card?.remove();
    clearTimeout(closeTimer);
    const { title, hint, match, next, sample, merged } = data;
    card = document.createElement("div");
    card.className = "koma-yomichi-arrival";
    const root = card.attachShadow({ mode: "closed" });
    const panel = node("section", "");
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", "Yomichi");
    panel.setAttribute("aria-live", "polite");
    root.append(node("style", `
      :host{all:initial!important;position:fixed!important;bottom:18px!important;right:16px!important;
        width:min(340px,calc(100vw - 32px))!important;z-index:2147483646!important}
      section{box-sizing:border-box;background:#fffdf6;color:#201e19;border:2px solid;border-radius:16px;
        padding:16px;box-shadow:4px 4px #171610;font:14px/1.45 system-ui,sans-serif;overflow-wrap:anywhere;
        max-height:75vh;overflow:auto;color-scheme:light}
      strong{display:block;font-size:18px;margin:6px 0}small{font-weight:700;color:#725007}
      button{font:inherit;color:inherit;cursor:pointer;background:transparent;border:0;text-decoration:underline;
        padding:6px 0;margin-right:12px}button:hover{opacity:.75}button:focus-visible{outline:3px solid #386ae8}
      .close{float:right;text-decoration:none;font-size:22px;line-height:1;padding:0 4px;margin:0}
      .next{display:block;background:#ffda61;border:1.5px solid;border-radius:9px;font-weight:700;
        margin:10px 0 3px;text-decoration:none;padding:8px 12px;width:100%}
    `), panel);
    function dismiss() { dismissed = true; hide(); }
    function button(text, fn, css = "") {
      const b = node("button", text);
      b.className = css;
      b.onclick = async e => {
        if (!e.isTrusted || !valid(seq) || b.disabled) return;
        b.disabled = true;
        try { await fn(); } finally { b.disabled = false; }
      };
      panel.append(b);
      return b;
    }
    button("×", dismiss, "close").setAttribute("aria-label", t("arrivalDismiss"));
    panel.onkeydown = e => { if (e.key === "Escape") dismiss(); };
    if (merged) {
      panel.setAttribute("role", "status");
      const host = location.hostname.replace(/^www\./, "");
      panel.append(node("small", "Yomichi"), node("strong", title + " · " + t("arrivalMerged")),
        node("div", merged.count > 2 ? t("arrivalAdded").replace("{host}", host).replace("{n}", merged.count)
          : merged.host + " + " + host));
      let remaining = 10000, started = Date.now(), hovering = false, done = false;
      function countdown() {
        if (done || !panel.isConnected) return;
        clearTimeout(closeTimer);
        const now = Date.now();
        if (started) remaining -= now - started;
        started = hovering || root.activeElement ? 0 : now;
        closeTimer = setTimeout(dismiss, Math.min(merged.until - now, started ? remaining : Infinity));
      }
      panel.onmouseenter = () => { hovering = true; countdown(); };
      panel.onmouseleave = () => { hovering = false; countdown(); };
      panel.onfocusin = countdown;
      panel.onfocusout = () => queueMicrotask(countdown);
      button(t("arrivalUndo"), async () => {
        if (done || Date.now() >= merged.until) return dismiss();
        done = true;
        clearTimeout(closeTimer);
        const undone = await ask({ undo: merged.id });
        if (!valid(seq)) return;
        panel.replaceChildren(node("small", "Yomichi"),
          node("div", t(undone ? "historyUndone" : "historyUndoFailed")));
        closeTimer = setTimeout(dismiss, 4000);
      });
      document.documentElement.append(card);
      countdown();
      return;
    }
    if (hint.choose) {
      const description = (key, item) => node("div", t(key) + " · " + item.label + " · " + item.host);
      panel.append(node("small", "Yomichi"), node("strong", title),
        description("shelfMain", hint.main), description("shelfOther", hint.recent));
      button(t("shelfChoose"), () => ask({ title, sample, history: true }), "next");
    } else {
      const date = new Date(hint.stamp).toLocaleDateString(uiLang() === "id" ? "id-ID" : "en-US",
        { day: "numeric", month: "short", year: "numeric" });
      panel.append(node("small", hint.linked || next ? "Yomichi" : "Yomichi · " + t("arrivalPossible")),
        node("strong", title), node("div", hint.host === location.hostname.replace(/^www\./, "") ? hint.label : t("arrivalFrom") + " " + hint.host + " · " + hint.label + " · " + date));
      if (match && !next && !hint.linked) panel.append(node("div", t("arrivalHere") + " · " + match.label));
      function offer(target, action, style) {
        const label = [target.label, target.language?.toUpperCase(), target.edition].filter(Boolean).join(" · ");
        button(action + " " + label, async () => {
          const fresh = await inspect(seq);
          if (!valid(seq)) return;
          if (!fresh) return hide();
          if (JSON.stringify(fresh) !== JSON.stringify(data)) return show(seq, fresh);
          if (readingUrl(target.url) !== target.url || new URL(target.url).origin !== location.origin) return;
          if (target === next && !hint.linked) {
            const reply = await ask({ title, sample, follow: { match, next, key: data.key,
              host: hint.host, stamp: hint.stamp, label: hint.label } });
            const now = valid(seq) && suggestion(site.scan(url), hint);
            if (!reply?.ok || !now || titleOfPage() !== title || now.key !== data.key ||
                JSON.stringify([now.match, now.next]) !== JSON.stringify([match, next])) {
              if (reply?.id) void ask({ cancel: reply.id });
              if (valid(seq)) { hide(); navigate(); }
              return;
            }
          }
          location.assign(target.url);
        }, style);
      }
      if (next) offer(next, t("resumeNext"), "next");
      if (match) offer(match, t("arrivalOpen"), next ? "" : "next");
    }
    if (data.watchOffer) {
      const auto = data.watchOffer.command === "automatic";
      panel.append(node("div", location.hostname + " · " +
        (auto ? t("watchConsent") + " " + t("watchSeparate") : t("watchTab"))));
      button(t(auto ? "watchAuto" : "watchHere"), async () => {
        const scan = site.scan(url);
        const ok = await ask({ visit: { scan, offer: true, consent: data.watchOffer.token } });
        if (!valid(seq)) return;
        if (ok && auto) return dismiss();
        const fresh = await inspect(seq);
        if (fresh) show(seq, fresh);
        else hide();
      });
    }
    if (!hint.choose) button(t("arrivalHistory"), () => ask({ title, sample, history: true }));
    document.documentElement.append(card);
  }

  async function captureCover(seq, title, target, getScan) {
    if (coverBusy || coverSent === title) return;
    const token = coverBusy = {};
    try {
      const image = await seriesCover(document, url, title);
      if (!image || !valid(seq) || title !== titleOfPage()) return;
      let links = [];
      if (location.hostname === "weebcentral.com") {
        for (const a of document.querySelectorAll("#chapter-list a[href*='/chapters/']")) {
          if (links.length >= 1000) break;
          if (a.origin === location.origin && /^\/chapters\/[\w-]+$/.test(a.pathname)) links.push(a.href);
        }
        if (!links.length) return;
      } else if (!isResumePage(url) || target.key?.includes("|title|") ||
          (!target.key && site.eligible(url) && !listAdapter(location.hostname) && location.hostname !== "comix.li")) {
        const scan = getScan();
        if (scan.status === "scanned" && scan.sourceKey && (!scan.title || scan.title === title))
          links = scan.entries.map(e => e.url).slice(0, 500);
        if (!isResumePage(url) && !links.length) return;
      }
      coverSent = title;
      await ask({ cover: { ...target, ...image, title, links } });
    } finally {
      if (coverBusy === token) coverBusy = null;
    }
  }

  async function inspect(seq, retry = false) {
    await site.ready();
    if (!valid(seq)) return null;
    const title = titleOfPage();
    if (!title) return null;
    const possible = await ask({ title, probe: true });
    if (possible == null || !valid(seq) || title !== titleOfPage()) return null;
    // Reuse list evidence across the reminder and cover for this probe only.
    let mounted;
    const getScan = () => mounted ??= site.scan(url);
    if (possible?.cover) {
      void captureCover(seq, title, possible.cover, getScan).catch(() => {});
      if (possible.onlyCover && !site.needsLearning(url)) return null;
    }
    if (!possible && !site.needsLearning(url)) return null;
    const scan = getScan();
    if (!retry && possible?.tickets && !scan.entries?.length) observeList(seq);
    if (!possible || possible.onlyCover || (!isResumePage(url) && !scan.sourceKey) ||
        (site.eligible(url) && scan.title && scan.title !== title)) return null;
    const first = scan.entries?.[0];
    const sample = first && { readerUrl: first.url, chapterLabel: first.label };
    const hint = await ask({ title, sample });
    if (!valid(seq) || title !== titleOfPage()) return null;
    const ticket = possible?.tickets?.find(t => t.sourceKey === scan.sourceKey);
    if (!checked && ticket && scan.status === "scanned") {
      checked = true;
      const saved = await ask({ visit: { scan, revision: ticket.revision, visibleCard: !!hint } });
      if (!valid(seq)) return null;
      if (saved) disconnect();
      else {
        checked = false;
        if (!retry) observeList(seq);
      }
    }
    if (!hint) return null;
    // Re-read the mounted list after asynchronous checks on a click.
    const watchOffer = listAdapter(location.hostname) && scan.status === "scanned"
      ? await ask({ visit: { scan, offer: true } }) : null;
    const actions = suggestion(card ? site.scan(url) : scan, hint);
    if (hint.linked && !hint.choose && !actions.match && !watchOffer) return null;
    return { title, hint, sample, watchOffer, ...actions };
  }

  function navigate() {
    if (url !== location.href) { reset(); url = location.href; }
    if (dismissed || card || timer || !candidate(url) || !active()) return;
    const seq = ++version;
    async function check(attempt) {
      if (!valid(seq)) return;
      const data = await inspect(seq).catch(() => null);
      if (!valid(seq)) return;
      if (data) show(seq, data);
      if (!checked && !data?.hint.choose && (!data || !data.match) && attempt < 2)
        timer = setTimeout(() => check(attempt + 1), attempt ? 2600 : 1000);
      else timer = null;
    }
    timer = setTimeout(() => check(0), 450);
  }
  function reader(chapter, merged, theme) {
    if (!active() || isResumePage(location.href) || readingUrl(location.href) !== chapter.readerUrl) return;
    if (url !== location.href) reset();
    url = location.href;
    if (dismissed || card) return;
    if (merged) return show(version, { title: chapter.title, merged });
    const palette = UI_THEMES.find(t => t.id === theme) || UI_THEMES[0];
    card = document.createElement("div");
    card.className = "koma-yomichi-saved";
    const root = card.attachShadow({ mode: "closed" });
    const panel = node("section", "");
    panel.setAttribute("role", "status");
    panel.setAttribute("aria-atomic", "true");
    root.append(node("style", `
      :host{all:initial!important;position:fixed!important;right:16px!important;bottom:18px!important;
        width:min(288px,calc(100vw - 32px))!important;pointer-events:none!important;z-index:2147483646!important}
      section{background:${palette.paper};color:#201e19;border:2px solid;border-radius:12px;
        padding:11px 14px;box-shadow:3px 3px #171610;font:14px/1.4 system-ui,sans-serif;color-scheme:light}
      strong{display:flex;align-items:baseline;gap:6px}
      bdi{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
      span{flex:none;max-width:72%;overflow-wrap:anywhere}
      small{display:block;margin-top:3px;color:${palette.strong};font-size:13px;font-weight:600}
    `), panel);
    document.documentElement.append(card);
    const line = node("strong", "");
    line.append(node("bdi", chapter.title), node("span", "· " + chapter.chapterLabel));
    panel.append(line, node("small", "✓ " + t("arrivalSaved")));
    closeTimer = setTimeout(hide, 3000);
  }
  // A chapter tab may mount its list long after the initial checks end,
  // without changing the URL. Reuse the bounded retries on a trusted click.
  function recheck() {
    if (dismissed || !active() || !candidate(location.href)) return;
    hide();
    checked = false;
    coverSent = null;
    navigate();
  }
  function cancelSaved() {
    if (card?.className === "koma-yomichi-saved") hide();
  }
  return { navigate, reader, reset, recheck, pause: hide, cancelSaved };
}
