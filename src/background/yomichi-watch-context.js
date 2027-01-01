import { PREFERENCE_KEY } from "../shared/consts.js";
import { hasSiteAccess, resolveSiteFeatures } from "../shared/site-features.js";
import { IDENTITY_STORES, result, withHistory } from "../shared/yomichi-store.js";
import { shelfItem } from "../shared/yomichi-continue-db.js";
import { watchContext } from "../shared/yomichi-watch-db.js";
import { DiscoveryError } from "./yomichi-discovery-error.js";

const settingsKeys = [PREFERENCE_KEY.CUSTOM_SITES, PREFERENCE_KEY.SITE_FEATURES];

export async function loadWatch(ticket, visit = false) {
  const { sourceKey } = ticket;
  const item = await withHistory([...IDENTITY_STORES, "positions"], "readonly", async db => {
    const work = await result(db.works.index("members").get(sourceKey));
    const sources = await Promise.all((work?.members ?? [sourceKey]).map(key => result(db.summaries.get(key))));
    if (sources.some(s => !s)) throw new DiscoveryError("stale");
    return shelfItem(db, { workId: work?.workId ?? null, sources }, false);
  });
  const settings = await chrome.storage.local.get(settingsKeys);
  const access = { enabled: new Set(), enabledOrigins: new Set(), customSites: settings[PREFERENCE_KEY.CUSTOM_SITES] };
  for (const member of item.members) {
    const { origin, host } = new URL(member.row.readerUrl);
    if (resolveSiteFeatures(host, settings, await hasSiteAccess(host)).yomichi) {
      access.enabled.add(member.row.sourceSeriesKey);
      access.enabledOrigins.add(origin);
    }
  }
  const { watch, snapshot } = watchContext(item, sourceKey, access);
  const anchorKey = ticket.anchorKey ?? (visit && item.members.find(m => m.row.chapterKey === watch.plan?.chapterKey)?.row.sourceSeriesKey);
  if (watch.status !== "ready" || (!visit && !watch.capability.automatic) || !access.enabled.has(anchorKey) ||
      (ticket.scope && ticket.scope !== watch.scope)) throw new DiscoveryError("access_disabled");
  const row = snapshot.rows.find(r => r.readerUrl === watch.plan.readerUrl);
  return { watch, row, item, access, snapshot };
}
