import { PREFERENCE_KEY } from "../shared/consts.js";
import { getSettings, setSettings } from "../shared/storage.js";
import { normalizeHostKey } from "../shared/sites.js";
import { hasSiteAccess, resolveSiteFeatures } from "../shared/site-features.js";

// The popup, shortcut and context menu share a single writer in the service worker.
let writes = Promise.resolve();

export function setSiteFeature(host, feature, value) {
  const write = async () => {
    if (feature !== "translation" && feature !== "yomichi") return false;
    const key = normalizeHostKey(host);
    const { CUSTOM_SITES, SITE_FEATURES } = PREFERENCE_KEY;
    const settings = await getSettings([CUSTOM_SITES, SITE_FEATURES]);
    const current = resolveSiteFeatures(key, settings, await hasSiteAccess(key));
    if (!current.available) return false;
    const enabled = value === undefined ? !current[feature] : value;
    if (typeof enabled !== "boolean") return false;
    const all = settings[SITE_FEATURES] || {};
    await setSettings({ [SITE_FEATURES]: { ...all, [key]: { ...all[key], [feature]: enabled } } });
    return true;
  };
  const result = writes.then(write);
  writes = result.catch(() => {});
  return result;
}
