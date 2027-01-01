import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_VALUE, PREFERENCE_KEY } from "../src/shared/consts.js";
import { resolveSiteFeatures } from "../src/shared/site-features.js";
import { setSiteFeature } from "../src/background/site-features.js";
import { setUiLang, t } from "../src/shared/i18n.js";
import { textDetectorKind } from "../src/shared/ocr-detectors.js";
import { recognitionKind } from "../src/shared/ocr-recognition.js";
import { DEFAULT_UI_THEME, UI_THEMES, normalizeUiTheme } from "../src/shared/ui-theme.js";
import { currentComicSite } from "../src/shared/sites-hub.js";
import {
  BUILTIN_SITES,
  RAW_SOURCE_LANGS,
  SITE_CATEGORIES,
  SITE_FILTERS,
  SITE_LANG_OPTIONS,
  buildBuiltinMatchPatterns,
  buildCustomSite,
  buildCustomSiteMatchPatterns,
  filterAndSortSites,
  hostToMatchPattern,
  isComicReaderHost,
  isKnownComicHost,
  mergeSites,
  normalizeSiteUrl,
  prepareSiteOpen,
  readerSourceLang,
  resolveNextFromLang,
  siteMonogram,
} from "../src/shared/sites.js";
import {
  LOCAL_ONLY_KEYS,
  ensureAllowed,
  getAllowList,
  getSettings,
  setSettings,
} from "../src/shared/storage.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

assert.equal(readerSourceLang("auto", "comic.naver.com"), "ko");
assert.equal(readerSourceLang("auto", "m.comic.naver.com"), "ko");
assert.equal(readerSourceLang("auto", "page.kakao.com"), "ko");
assert.equal(readerSourceLang("auto", "rawkuma.net"), "ja");
assert.equal(readerSourceLang("auto", "www.kuaikanmanhua.com"), "zh-CN");
assert.equal(readerSourceLang("auto", "mangadex.org"), "auto");
assert.equal(readerSourceLang("zh-TW", "rawkuma.net"), "zh-TW");
assert.equal(readerSourceLang("ja", "comic.naver.com"), "ja");
assert.equal(readerSourceLang("ko", "example.org"), "ko");
assert.equal(readerSourceLang("auto", "comic.naver.com.example.org"), "auto");
assert.equal(readerSourceLang("auto", "www.webtoons.com"), "auto");
assert.equal(textDetectorKind(readerSourceLang("auto", "mangadex.org")), "tiny");
assert.equal(textDetectorKind(readerSourceLang("auto", "www.kuaikanmanhua.com")), "mobile");
assert.equal(textDetectorKind(readerSourceLang("auto", "colamanga.com")), "mobile");
assert.equal(textDetectorKind(readerSourceLang("zh-TW", "mangadex.org")), "mobile");
assert.equal(recognitionKind(readerSourceLang("auto", "www.kuaikanmanhua.com")), "zh");
assert.equal(recognitionKind(readerSourceLang("auto", "colamanga.com")), "zh");
assert.equal(recognitionKind(readerSourceLang("ja", "colamanga.com")), "multi");
assert.equal(recognitionKind(readerSourceLang("zh-TW", "mangadex.org")), "zh");
assert.deepEqual(["en", "ko", "ja", "auto"].map(recognitionKind), ["en", "ko", "multi", "multi"]);

{
  const sites = [{ host: "example.com" }, { host: "reader.example.com" }];
  assert.equal(currentComicSite(sites, "www.EXAMPLE.com"), sites[0]);
  assert.equal(currentComicSite(sites, "cdn.reader.example.com"), sites[1]);
  assert.equal(currentComicSite(sites, "notexample.com"), null);
  assert.equal(currentComicSite(sites, ""), null);
  const alias = { host: "a-long-domain.example", aliases: ["example.com"] };
  assert.equal(currentComicSite([alias, sites[1]], "reader.example.com"), sites[1]);
}
const readText = (relPath) => fs.readFileSync(path.join(ROOT, relPath), "utf8");

function createChromeMock(initialSync = {}, initialLocal = {}) {
  const syncStore = { ...initialSync };
  const localStore = { ...initialLocal };
  let syncSetCount = 0;
  let localSetCount = 0;

  const pick = (store, keys) => {
    if (keys == null) return { ...store };
    const out = {};
    for (const key of [].concat(keys)) {
      if (key in store) out[key] = store[key];
    }
    return out;
  };

  const mock = {
    i18n: { getUILanguage: () => "en" },
    storage: {
      sync: {
        get: async (keys) => pick(syncStore, keys),
        set: async (patch) => {
          syncSetCount += 1;
          Object.assign(syncStore, patch);
        },
      },
      local: {
        get: async (keys) => pick(localStore, keys),
        set: async (patch) => {
          localSetCount += 1;
          Object.assign(localStore, patch);
        },
        remove: async (keys) => {
          for (const key of [].concat(keys)) delete localStore[key];
        },
      },
    },
  };

  return {
    mock,
    syncStore,
    localStore,
    getCounts: () => ({ syncSetCount, localSetCount }),
    resetCounts: () => {
      syncSetCount = 0;
      localSetCount = 0;
    },
  };
}

// 1. Built-in 16-site catalog & constants.
{
  assert.deepEqual(SITE_CATEGORIES, ["manga", "manhwa", "manhua", "raw"]);
  assert.deepEqual(SITE_FILTERS, ["all", "pinned", "manga", "manhwa", "manhua", "raw"]);
  assert.deepEqual([...RAW_SOURCE_LANGS].sort(), ["ja", "ko", "zh-CN", "zh-TW"].sort());
  assert.deepEqual(
    SITE_LANG_OPTIONS.map(([code]) => code),
    ["auto", "en", "ja", "ko", "zh-CN"],
  );

  const expectedBuiltin = [
    ["mangaplus", "MANGA Plus", "https://mangaplus.shueisha.co.jp/", "mangaplus.shueisha.co.jp", "manga", "auto"],
    ["mangadex", "MangaDex", "https://mangadex.org/", "mangadex.org", "manga", "auto"],
    ["mangafire", "MangaFire", "https://mangafire.to/", "mangafire.to", "manga", "auto"],
    ["weebcentral", "WeebCentral", "https://weebcentral.com/", "weebcentral.com", "manga", "auto"],
    ["batoto", "Batoto", "https://bato.to/", "bato.to", "manga", "auto"],
    ["webtoon", "WEBTOON", "https://www.webtoons.com/", "www.webtoons.com", "manhwa", "auto"],
    ["tapas", "Tapas", "https://tapas.io/", "tapas.io", "manhwa", "auto"],
    ["asura", "Asura Scans", "https://asuracomic.net/", "asuracomic.net", "manhwa", "auto"],
    ["naver-webtoon", "Naver Webtoon", "https://comic.naver.com/", "comic.naver.com", "manhwa", "ko"],
    ["kakaopage", "KakaoPage", "https://page.kakao.com/", "page.kakao.com", "manhwa", "ko"],
    ["kuaikan", "Kuaikan Manhua", "https://www.kuaikanmanhua.com/", "www.kuaikanmanhua.com", "manhua", "zh-CN"],
    ["manhuaplus", "ManhuaPlus", "https://manhuaplus.com/", "manhuaplus.com", "manhua", "auto"],
    ["colamanga", "Colamanga", "https://www.colamanga.com/", "www.colamanga.com", "manhua", "zh-CN"],
    ["pixiv-comic", "Pixiv Comic", "https://comic.pixiv.net/", "comic.pixiv.net", "raw", "ja"],
    ["rawkuma", "Rawkuma", "https://rawkuma.com/", "rawkuma.com", "raw", "ja"],
    ["comic-walker", "Comic Walker", "https://comic-walker.com/", "comic-walker.com", "raw", "ja"],
  ];

  assert.equal(BUILTIN_SITES.length, 16);
  const seenIds = new Set();
  for (const [id, name, url, host, category, lang] of expectedBuiltin) {
    const site = BUILTIN_SITES.find((entry) => entry.id === id);
    assert.ok(site, `Missing builtin site ${id}`);
    assert.equal(site.name, name);
    assert.equal(site.url, url);
    assert.equal(site.host, host);
    assert.equal(site.category, category);
    assert.equal(site.lang, lang);
    assert.equal(site.builtin, true);
    const parsed = new URL(site.url);
    assert.ok(parsed.protocol === "http:" || parsed.protocol === "https:");
    assert.equal(parsed.hostname.toLowerCase(), site.host);
    assert.ok(!seenIds.has(site.id), `Duplicate builtin id ${site.id}`);
    seenIds.add(site.id);
  }
}

// 2. normalizeSiteUrl validation & normalization.
{
  const validCases = [
    ["mangadex.org", "https://mangadex.org/", "mangadex.org"],
    ["  example.com/series/123  ", "https://example.com/series/123", "example.com"],
    ["HTTPS://MangaDex.ORG/titles", "https://mangadex.org/titles", "mangadex.org"],
    ["HTTP://localhost:8080/reader", "http://localhost:8080/reader", "localhost"],
  ];
  for (const [input, expectedUrl, expectedHost] of validCases) {
    const res = normalizeSiteUrl(input);
    assert.equal(res.ok, true, `Expected valid URL for ${input}`);
    assert.equal(res.url, expectedUrl);
    assert.equal(res.host, expectedHost);
  }

  const invalidCases = [
    ["", "empty"],
    ["   ", "empty"],
    [null, "empty"],
    ["//mangadex.org", "invalid_scheme"],
    ["javascript:alert(1)", "invalid_scheme"],
    ["JAVASCRIPT:alert(1)", "invalid_scheme"],
    ["data:text/html,<script>alert(1)</script>", "invalid_scheme"],
    ["file:///C:/manga/ch1.html", "invalid_scheme"],
    ["chrome://settings", "invalid_scheme"],
    ["chrome-extension://abcdef/sidepanel.html", "invalid_scheme"],
    ["about:blank", "invalid_scheme"],
    ["ftp://files.example.com/manga", "invalid_scheme"],
    ["https://user:pass@mangadex.org/", null],
    ["https://user@mangadex.org/", null],
    ["not-a-domain", null],
  ];
  for (const [input, expectedError] of invalidCases) {
    const res = normalizeSiteUrl(input);
    assert.equal(res.ok, false, `Expected rejection for ${String(input)}`);
    if (expectedError) assert.equal(res.error, expectedError, `Unexpected error for ${String(input)}`);
  }
}

// 3. buildCustomSite validation, 80-char truncation, duplicate detection, unique IDs.
{
  assert.deepEqual(buildCustomSite({ name: "   ", url: "https://example.com/" }), {
    ok: false,
    error: "missing_name",
  });
  assert.equal(buildCustomSite({ name: "Bad", url: "javascript:alert(1)" }).ok, false);

  const longTitle = "A".repeat(120);
  const first = buildCustomSite({
    name: `  ${longTitle}  `,
    url: "example-comics.com/read",
    category: "manhwa",
    lang: "ko",
  });
  assert.equal(first.ok, true);
  assert.equal(first.site.name.length, 80);
  assert.equal(first.site.url, "https://example-comics.com/read");
  assert.equal(first.site.host, "example-comics.com");
  assert.equal(first.site.category, "manhwa");
  assert.equal(first.site.lang, "ko");
  assert.equal(first.site.builtin, false);
  assert.ok(first.site.id.startsWith("custom-"));

  const dup = buildCustomSite(
    { name: "Duplicate", url: "https://example-comics.com/read" },
    [first.site],
  );
  assert.deepEqual(dup, { ok: false, error: "duplicate_url" });

  const second = buildCustomSite(
    { name: first.site.name, url: "https://another-comics.com/", category: "invalid", lang: "xx" },
    [first.site],
  );
  assert.equal(second.ok, true);
  assert.equal(second.site.category, "manga");
  assert.equal(second.site.lang, "auto");
  assert.ok(second.site.id.startsWith("custom-"));
  assert.notEqual(second.site.id, first.site.id);
}

// 4. Storage routing: LOCAL_ONLY_KEYS & setSettings/getSettings.
{
  assert.equal(PREFERENCE_KEY.CUSTOM_SITES, "customSites");
  assert.equal(PREFERENCE_KEY.PINNED_SITES, "pinnedSites");
  assert.equal(PREFERENCE_KEY.HIDDEN_SITES, "hiddenSites");
  assert.deepEqual(DEFAULT_VALUE[PREFERENCE_KEY.CUSTOM_SITES], []);
  assert.deepEqual(DEFAULT_VALUE[PREFERENCE_KEY.PINNED_SITES], []);
  assert.deepEqual(DEFAULT_VALUE[PREFERENCE_KEY.HIDDEN_SITES], []);

  assert.ok(LOCAL_ONLY_KEYS instanceof Set);
  assert.ok(LOCAL_ONLY_KEYS.has(PREFERENCE_KEY.CUSTOM_SITES));
  assert.ok(LOCAL_ONLY_KEYS.has(PREFERENCE_KEY.BYOK_GLOSSARY));

  const env = createChromeMock();
  globalThis.chrome = env.mock;

  const customEntry = buildCustomSite({ name: "Custom", url: "https://custom.example/" }).site;
  await setSettings({
    [PREFERENCE_KEY.CUSTOM_SITES]: [customEntry],
    [PREFERENCE_KEY.PINNED_SITES]: ["mangadex"],
    [PREFERENCE_KEY.HIDDEN_SITES]: ["rawkuma"],
  });

  assert.deepEqual(env.localStore[PREFERENCE_KEY.CUSTOM_SITES], [customEntry]);
  assert.equal(PREFERENCE_KEY.CUSTOM_SITES in env.syncStore, false);
  assert.deepEqual(env.syncStore[PREFERENCE_KEY.PINNED_SITES], ["mangadex"]);
  assert.deepEqual(env.syncStore[PREFERENCE_KEY.HIDDEN_SITES], ["rawkuma"]);
  assert.equal(PREFERENCE_KEY.PINNED_SITES in env.localStore, false);
  assert.equal(PREFERENCE_KEY.HIDDEN_SITES in env.localStore, false);

  const loaded = await getSettings();
  assert.deepEqual(loaded[PREFERENCE_KEY.CUSTOM_SITES], [customEntry]);
  assert.deepEqual(loaded[PREFERENCE_KEY.PINNED_SITES], ["mangadex"]);
  assert.deepEqual(loaded[PREFERENCE_KEY.HIDDEN_SITES], ["rawkuma"]);
}

// 5. ensureAllowed: idempotent ON without toggling off, handles whitespace & concurrent calls.
{
  const env = createChromeMock({ [PREFERENCE_KEY.ALLOW_LIST]: ["  mangadex.org  "] });
  globalThis.chrome = env.mock;

  assert.equal(await ensureAllowed(""), false);
  assert.equal(await ensureAllowed("   "), false);
  assert.equal(env.getCounts().syncSetCount, 0);

  assert.equal(await ensureAllowed("MANGADEX.ORG"), true);
  assert.deepEqual(await getAllowList(), ["  mangadex.org  "]);
  assert.equal(env.getCounts().syncSetCount, 0, "Whitespace-padded existing host must not duplicate or write");

  assert.equal(await ensureAllowed("  Comic.Naver.COM "), true);
  assert.ok((await getAllowList()).some((h) => h.trim().toLowerCase() === "comic.naver.com"));
  assert.equal(env.getCounts().syncSetCount, 1);

  assert.equal(await ensureAllowed("comic.naver.com"), true);
  assert.equal(env.getCounts().syncSetCount, 1);

  // Concurrent calls with async storage.sync.get/set delay must not lose either host.
  const asyncEnv = createChromeMock({ [PREFERENCE_KEY.ALLOW_LIST]: [] });
  const origGet = asyncEnv.mock.storage.sync.get;
  const origSet = asyncEnv.mock.storage.sync.set;
  asyncEnv.mock.storage.sync.get = async (keys) => {
    await new Promise((r) => setTimeout(r, 10));
    return origGet(keys);
  };
  asyncEnv.mock.storage.sync.set = async (patch) => {
    await new Promise((r) => setTimeout(r, 15));
    return origSet(patch);
  };
  globalThis.chrome = asyncEnv.mock;

  const results = await Promise.all([ensureAllowed("site-a.com"), ensureAllowed("site-b.com")]);
  assert.deepEqual(results, [true, true]);
  const finalList = await getAllowList();
  assert.ok(finalList.includes("site-a.com"), `Expected site-a.com in ${JSON.stringify(finalList)}`);
  assert.ok(finalList.includes("site-b.com"), `Expected site-b.com in ${JSON.stringify(finalList)}`);
}

// Per-site translation and Yomichi are local, independent and permission gated.
{
  const host = "mangafire.to";
  const custom = "reader.example";
  const env = createChromeMock({}, { customSites: [{ host: custom }] });
  globalThis.chrome = env.mock;
  let permission = true;
  chrome.permissions = { contains: async () => permission };
  const features = async (name = host) => resolveSiteFeatures(name, await getSettings(), permission);
  const inactive = { available: false, translation: false, yomichi: false };
  assert.ok(LOCAL_ONLY_KEYS.has(PREFERENCE_KEY.SITE_FEATURES));
  assert.deepEqual(await features(), { available: true, translation: true, yomichi: false });
  assert.equal(await setSiteFeature("unregistered.example", "translation", true), false);
  assert.equal(await setSiteFeature(host, "unknown", false), false);
  await Promise.all([
    setSiteFeature("www.MangaFire.to", "translation", false),
    setSiteFeature(host, "yomichi", true),
    setSiteFeature(custom, "yomichi", true),
  ]);
  assert.equal(env.syncStore.siteFeatures, undefined);
  await prepareSiteOpen(BUILTIN_SITES.find(s => s.host === host));
  await setSettings({ fromLang: "ko", toLang: "id" });
  assert.deepEqual(await features("www.mangafire.to"), { available: true, translation: false, yomichi: true });
  assert.deepEqual(await features("mangadex.org"), { available: true, translation: true, yomichi: false });
  assert.deepEqual(await features(custom), { available: true, translation: true, yomichi: true });
  await setSiteFeature(host, "translation");
  assert.deepEqual(await features(), { available: true, translation: true, yomichi: true });
  await Promise.all([setSiteFeature(host, "yomichi", false), setSiteFeature(host, "translation")]);
  assert.deepEqual(await features(), { available: true, translation: false, yomichi: false });
  permission = false;
  assert.deepEqual(await features(custom), inactive);
  assert.equal(await setSiteFeature(custom, "translation"), false);
  permission = true;
  await setSettings({ customSites: [] });
  assert.deepEqual(await features(custom), inactive);
}

// 6. resolveNextFromLang & prepareSiteOpen behavior.
{
  assert.equal(resolveNextFromLang("ja"), "ja");
  assert.equal(resolveNextFromLang("ko"), "ko");
  assert.equal(resolveNextFromLang("zh-CN"), "zh-CN");
  assert.equal(resolveNextFromLang("zh-TW"), "zh-TW");
  assert.equal(resolveNextFromLang("auto"), null);
  assert.equal(resolveNextFromLang("en"), null);
  assert.equal(resolveNextFromLang(""), null);
  assert.equal(resolveNextFromLang(undefined), null);

  const env = createChromeMock({
    [PREFERENCE_KEY.ALLOW_LIST]: ["mangadex.org"],
    [PREFERENCE_KEY.FROM_LANG]: "ko",
  });
  globalThis.chrome = env.mock;

  const mangadex = BUILTIN_SITES.find((s) => s.id === "mangadex");
  const openAuto = await prepareSiteOpen(mangadex);
  assert.deepEqual(openAuto, {
    url: "https://mangadex.org/",
    host: "mangadex.org",
    fromLang: null,
  });
  assert.equal(env.syncStore[PREFERENCE_KEY.FROM_LANG], "ko", "Must preserve user fromLang for auto site");
  assert.deepEqual(env.syncStore[PREFERENCE_KEY.ALLOW_LIST], ["mangadex.org"]);

  const pixiv = BUILTIN_SITES.find((s) => s.id === "pixiv-comic");
  const openRaw = await prepareSiteOpen(pixiv);
  assert.deepEqual(openRaw, {
    url: "https://comic.pixiv.net/",
    host: "comic.pixiv.net",
    fromLang: "ja",
  });
  assert.equal(env.syncStore[PREFERENCE_KEY.FROM_LANG], "ja");
  assert.deepEqual(env.syncStore[PREFERENCE_KEY.ALLOW_LIST], ["mangadex.org", "comic.pixiv.net"]);

  // Direct injection without getSettingsFn still updates raw language.
  const injectedCalls = [];
  const resInjected = await prepareSiteOpen(
    { url: "https://www.colamanga.com/", host: "www.colamanga.com", lang: "zh-CN" },
    {
      ensureAllowedFn: async (h) => {
        injectedCalls.push(["allow", h]);
        return true;
      },
      setSettingsFn: async (patch) => {
        injectedCalls.push(["set", patch]);
      },
    },
  );
  assert.deepEqual(resInjected, {
    url: "https://www.colamanga.com/",
    host: "www.colamanga.com",
    fromLang: "zh-CN",
  });
  assert.deepEqual(injectedCalls, [
    ["allow", "www.colamanga.com"],
    ["set", { [PREFERENCE_KEY.FROM_LANG]: "zh-CN" }],
  ]);
}

// 7. mergeSites, filterAndSortSites, and siteMonogram.
{
  const customValid = buildCustomSite({
    name: "My Custom Site",
    url: "https://custom.manga.test/read",
    category: "manga",
    lang: "ja",
  }).site;

  const merged = mergeSites({
    customSites: [
      customValid,
      null,
      { id: "bad-1", name: "No URL", url: "" },
      { id: "bad-2", name: "XSS", url: "javascript:alert(1)" },
      { id: "", name: "No ID", url: "https://noid.example/" },
    ],
    pinnedIds: ["rawkuma", customValid.id],
    hiddenIds: ["mangafire", "pixiv-comic", "unknown-id"],
  });

  assert.equal(merged.hiddenCount, 2);
  assert.equal(merged.sites.length, 15);
  assert.ok(!merged.sites.some((s) => s.id === "mangafire" || s.id === "pixiv-comic"));
  assert.ok(merged.sites.some((s) => s.id === customValid.id && s.builtin === false));

  const restored = mergeSites({ hiddenIds: [] });
  assert.equal(restored.hiddenCount, 0);
  assert.equal(restored.sites.length, 16);

  const sortedAll = filterAndSortSites(merged.sites, { category: "all", query: "" });
  assert.equal(sortedAll[0].pinned, true);
  assert.equal(sortedAll[1].pinned, true);
  assert.equal(sortedAll[2].pinned, false);
  assert.deepEqual(
    sortedAll.slice(0, 2).map((s) => s.id),
    ["rawkuma", customValid.id],
  );

  const pinnedOnly = filterAndSortSites(merged.sites, { category: "pinned" });
  assert.equal(pinnedOnly.length, 2);
  assert.ok(pinnedOnly.every((s) => s.pinned));

  const manhwaOnly = filterAndSortSites(merged.sites, { category: "manhwa" });
  assert.equal(manhwaOnly.length, 5);
  assert.ok(manhwaOnly.every((s) => s.category === "manhwa"));

  const byHost = filterAndSortSites(merged.sites, { category: "all", query: "SHUEISHA" });
  assert.deepEqual(byHost.map((s) => s.id), ["mangaplus"]);

  const byName = filterAndSortSites(merged.sites, { category: "all", query: "naver" });
  assert.deepEqual(byName.map((s) => s.id), ["naver-webtoon"]);

  // siteMonogram: deterministic, valid local colors, no external URLs.
  const m1 = siteMonogram({ id: "mangadex", name: "MangaDex", host: "mangadex.org" });
  const m2 = siteMonogram({ id: "mangadex", name: "MangaDex", host: "mangadex.org" });
  assert.deepEqual(m1, m2);
  assert.equal(m1.letter, "M");
  assert.equal(m1.foreground, "#ffffff");
  assert.ok(typeof m1.background === "string" && m1.background.length > 0);
  assert.ok(!/https?:|url\(|favicon/i.test(JSON.stringify(m1)));

  const mFallback = siteMonogram({ id: "sym", name: "---", host: "sym.example" });
  assert.equal(mFallback.letter, "K");
}

// 8. Contract assertions for manifest, build, background, popup, sidepanel, and i18n.
{
  const manifest = JSON.parse(readText("manifest.json"));
  assert.ok(manifest.permissions.includes("sidePanel"), "manifest must declare sidePanel permission");
  assert.deepEqual(manifest.side_panel, { default_path: "src/sidepanel/sidepanel.html" });
  assert.deepEqual(manifest.commands["open-sites-sidebar"], {
    suggested_key: { default: "Alt+B" },
    description: "Open Comic Sites Sidebar",
  });
  assert.equal(manifest.action?.default_popup, "src/popup/popup.html");

  const buildScript = readText("scripts/build.mjs");
  assert.match(buildScript, /\[\s*["']sidepanel["']\s*,\s*["']src\/sidepanel\/main\.js["']\s*\]/);
  for (const existing of ["content", "background", "popup", "offscreen"]) {
    assert.match(buildScript, new RegExp(`["']${existing}["']`), `build.mjs must retain ${existing} entry`);
  }

  const bgMain = readText("src/background/main.js");
  assert.ok(bgMain.includes("mt-open-sites-sidebar"));
  assert.ok(bgMain.includes("mt-toggle-site"));
  assert.ok(bgMain.includes("toggle-translation"));
  assert.ok(bgMain.includes("open-sites-sidebar"));
  assert.match(bgMain, /contexts:\s*\[\s*["']action["']\s*\]/);
  assert.ok(bgMain.includes("chrome.sidePanel"));
  assert.ok(bgMain.includes("src/sidepanel/sidepanel.html"));

  const popupMain = readText("src/popup/main.js");
  assert.match(popupMain, /t\(\s*["']showSitesSidebar["']\s*\)/);
  assert.ok(popupMain.includes("PREFERENCE_KEY.SHOW_SITES_SIDEBAR"));

  const popupHtml = readText("src/popup/popup.html");
  assert.ok(popupHtml.includes("popup.bundle.js"));
  assert.match(popupHtml, /id=["']root["']/);

  const sidepanelHtml = readText("src/sidepanel/sidepanel.html");
  assert.equal(DEFAULT_VALUE[PREFERENCE_KEY.UI_THEME], DEFAULT_UI_THEME);
  assert.equal(DEFAULT_UI_THEME, "koma-pop");
  for (const id of ["classic", "shounen", "shoujo", "cherry-soda", "blue-hour", undefined, "unknown"]) {
    assert.equal(normalizeUiTheme(id), DEFAULT_UI_THEME);
  }
  assert.equal(new Set(UI_THEMES.map(theme => theme.id)).size, 4);
  for (const { id } of UI_THEMES) assert.equal(normalizeUiTheme(id), id);
  assert.match(sidepanelHtml, /data-mt-theme=["']koma-pop["']/);
  assert.ok(sidepanelHtml.includes("sidepanel.css"));
  assert.match(sidepanelHtml, /id=["']root["']/);
  assert.ok(sidepanelHtml.includes("sidepanel.bundle.js"));

  const sidepanelMain = readText("src/sidepanel/main.js");
  assert.ok(sidepanelMain.includes("UI_THEME_CSS"));
  assert.ok(sidepanelMain.includes("chrome.storage.onChanged"));
  assert.ok(sidepanelMain.includes("prepareSiteOpen"));
  assert.ok(!/favicons\?|google\.com\/s2|duckduckgo\.com\/ip/i.test(sidepanelMain));

  // i18n bilingual verification for all new keys.
  globalThis.chrome = createChromeMock().mock;
  const requiredI18nKeys = [
    ["sitesButton", true],
    ["openSitesSidebar", true],
    ["sitesHubTitle", true],
    ["sitesHubSubtitle", true],
    ["searchSitesPlaceholder", true],
    ["filterAll", true],
    ["filterPinned", true],
    ["filterManga", false],
    ["filterManhwa", false],
    ["filterManhua", false],
    ["filterRaw", false],
    ["addSiteToggle", true],
    ["siteNameLabel", true],
    ["siteNamePlaceholder", true],
    ["siteUrlLabel", false],
    ["siteUrlPlaceholder", true],
    ["useCurrentTab", true],
    ["siteCategoryLabel", true],
    ["siteLangLabel", true],
    ["saveSite", true],
    ["cancel", true],
    ["pinSite", true],
    ["unpinSite", true],
    ["openInNewTab", true],
    ["hideSite", true],
    ["deleteSite", true],
    ["restoreHiddenSites", true],
    ["siteStatusOn", true],
    ["noSitesMatch", true],
    ["invalidSiteName", true],
    ["invalidSiteUrl", true],
    ["duplicateSiteUrl", true],
    ["siteLangAuto", true],
    ["siteLangEn", true],
    ["siteLangJa", true],
    ["siteLangKo", true],
    ["siteLangZhCn", true],
    ["langBadgeAuto", false],
    ["langBadgeEn", false],
    ["langBadgeJa", false],
    ["langBadgeKo", false],
    ["langBadgeZhCn", false],
    ["langBadgeZhTw", false],
  ];

  for (const [key, expectDistinctId] of requiredI18nKeys) {
    setUiLang("en");
    const enVal = t(key);
    assert.ok(enVal && enVal !== key, `Missing EN i18n string for ${key}`);

    setUiLang("id");
    const idVal = t(key);
    assert.ok(idVal && idVal !== key, `Missing ID i18n string for ${key}`);
    if (expectDistinctId) {
      assert.notEqual(idVal, enVal, `Expected Indonesian translation for ${key}`);
    }
  }
  setUiLang("auto");
}

// 9. Regression: sidepanel handleStorageChanged must process batched sync keys alongside systemLanguage.
{
  const createNode = (tag) => {
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [],
      attributes: {},
      style: {},
      className: "",
      innerHTML: "",
      hidden: false,
      _text: "",
      setAttribute(k, v) {
        this.attributes[k] = String(v);
      },
      getAttribute(k) {
        return this.attributes[k];
      },
      focus() {},
      classList: {
        toggle(cls, force) {
          const parts = new Set(String(node.className || "").split(/\s+/).filter(Boolean));
          const add = force !== undefined ? Boolean(force) : !parts.has(cls);
          if (add) parts.add(cls);
          else parts.delete(cls);
          node.className = [...parts].join(" ");
        },
      },
      appendChild(child) {
        if (child != null) this.children.push(child);
        return child;
      },
      append(...items) {
        for (const item of items) {
          if (item == null) continue;
          if (item.tagName === "#FRAGMENT") {
            this.children.push(...item.children);
          } else {
            this.children.push(item);
          }
        }
      },
      get textContent() {
        return (
          this._text +
          this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("")
        );
      },
      set textContent(val) {
        this.children = [];
        this._text = val == null ? "" : String(val);
      },
    };
    return node;
  };

  const findAll = (node, pred, out = []) => {
    if (!node || typeof node === "string") return out;
    if (pred(node)) out.push(node);
    for (const child of node.children || []) findAll(child, pred, out);
    return out;
  };

  const root = createNode("div");
  root.attributes.id = "root";

  const prevDocument = globalThis.document;
  const prevChrome = globalThis.chrome;
  const listeners = [];

  try {
    globalThis.document = {
      documentElement: { dataset: {} },
      head: createNode("head"),
      getElementById: (id) => (id === "root" ? root : null),
      createElement: (tag) => createNode(tag),
      createDocumentFragment: () => createNode("#FRAGMENT"),
    };

    const env = createChromeMock({
      [PREFERENCE_KEY.SYSTEM_LANGUAGE]: "en",
      [PREFERENCE_KEY.UI_THEME]: "koma-pop",
      [PREFERENCE_KEY.ALLOW_LIST]: [],
      [PREFERENCE_KEY.PINNED_SITES]: [],
      [PREFERENCE_KEY.HIDDEN_SITES]: [],
    });
    env.mock.storage.onChanged = { addListener: (fn) => listeners.push(fn) };
    env.mock.tabs = { query: async () => [], create: async () => {}, update: async () => {} };
    globalThis.chrome = env.mock;

    await import(`../src/sidepanel/main.js?t=${Date.now()}`);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(listeners.length, 1, "sidepanel must register storage.onChanged listener");

    listeners[0](
      {
        [PREFERENCE_KEY.SYSTEM_LANGUAGE]: { oldValue: "en", newValue: "id" },
        [PREFERENCE_KEY.UI_THEME]: { oldValue: "koma-pop", newValue: "matcha" },
      },
      "sync",
    );

    assert.equal(globalThis.document.documentElement.dataset.mtTheme, "matcha");
    const rows = findAll(root, (n) => n.className === "site-row");
    assert.equal(rows.length, BUILTIN_SITES.length, "all built-in comic sites must render as clean rows");
    const capabilities = findAll(root, n => n.className === "site-monitor");
    assert.equal(capabilities.length, rows.length);
    for (const label of ["Cek otomatis","Saat dikunjungi","Hanya chapter berikutnya","Belum terverifikasi"])
      assert.ok(capabilities.some(node => node.textContent === label), label);
    assert.equal(findAll(root, (n) => n.className === "status-on").length, 0, "rows must not show ON pills");
    const heading = findAll(root, (n) => n.tagName === "H1")[0];
    assert.equal(heading.textContent, "Situs Komik", "systemLanguage update must translate header to Indonesian");
    const tabs = findAll(root, (n) => n.tagName === "BUTTON" && n.className.split(" ").includes("filter-tab"));
    assert.equal(tabs.length, 5, "single-row filter bar must have 5 category tabs");
    assert.equal(tabs[0].textContent, "Semua", "first tab must translate to Indonesian");
    tabs[2].onclick();
    assert.equal(tabs[2].getAttribute("aria-pressed"), "true");
    assert.equal(findAll(root, (n) => n.className === "site-row").length,
      BUILTIN_SITES.filter((site) => site.category === "manhwa").length);
    const search = findAll(root, (n) => n.type === "search")[0];
    search.oninput({ target: { value: "not-in-catalog" } });
    assert.equal(findAll(root, (n) => n.className === "empty-state").length, 1);
    findAll(root, (n) => n.className === "empty-reset-btn")[0].onclick();
    assert.equal(findAll(root, (n) => n.className === "site-row").length, BUILTIN_SITES.length);
  } finally {
    globalThis.document = prevDocument;
    globalThis.chrome = prevChrome;
    setUiLang("auto");
  }
}

// 10. isKnownComicHost & isComicReaderHost match comic domains and reject non-comic sites.
{
  assert.equal(isKnownComicHost("mangafire.to"), true);
  assert.equal(isKnownComicHost("www.mangafire.to"), true);
  assert.equal(isKnownComicHost("m.webtoons.com"), true);
  assert.equal(isKnownComicHost("en.mangadex.org"), true);
  const rawkuma = BUILTIN_SITES.find(site => site.id === "rawkuma");
  for (const host of ["rawkuma.com", "rawkuma.net", "www.rawkuma.net", "read.rawkuma.net"]) {
    assert.equal(isKnownComicHost(host), true);
    assert.equal(currentComicSite(BUILTIN_SITES, host), rawkuma);
  }
  assert.equal(isKnownComicHost("notrawkuma.net"), false);
  assert.equal(isKnownComicHost("rawkuma.net.example.org"), false);
  assert.deepEqual(filterAndSortSites(BUILTIN_SITES, { query: "rawkuma.net" }), [rawkuma]);
  assert.deepEqual(buildCustomSiteMatchPatterns([{ host: "rawkuma.net" }]), []);
  assert.ok(buildBuiltinMatchPatterns().includes("*://*.rawkuma.net/*"));
  assert.equal(isKnownComicHost("webtoons.com"), true);
  assert.equal(isKnownComicHost("WWW.WEBTOONS.COM"), true);
  assert.equal(isKnownComicHost("comic.naver.com"), true);
  assert.equal(isKnownComicHost("naver.com"), false);
  assert.equal(isKnownComicHost("notmangadex.org"), false);
  assert.equal(isKnownComicHost("mangakakalot.com"), false);
  assert.equal(isKnownComicHost("google.com"), false);
  assert.equal(isKnownComicHost("myreader.example", [{ url: "https://www.myreader.example/chapters" }]), true);
  assert.equal(isKnownComicHost("sub.myreader.example", [{ url: "https://www.myreader.example/chapters" }]), true);
  assert.equal(isKnownComicHost("", []), false);

  assert.equal(isComicReaderHost("mangakakalot.com"), true);
  assert.equal(isComicReaderHost("komikcast.bz"), true);
  assert.equal(isComicReaderHost("shinigami.id"), true);
  assert.equal(isComicReaderHost("reaperscans.com"), true);
  assert.equal(isComicReaderHost("google.com"), false);
  assert.equal(isComicReaderHost("github.com"), false);
  assert.equal(isComicReaderHost("youtube.com"), false);
}

// 11. Registered-site-only manifest matches, custom script patterns, and strict runtime gating.
{
  const manifest = JSON.parse(readText("manifest.json"));
  const builtinPatterns = buildBuiltinMatchPatterns();
  assert.deepEqual(
    manifest.content_scripts[0].matches,
    builtinPatterns,
    "manifest content_scripts.matches must match BUILTIN_SITES exactly",
  );
  assert.equal(manifest.content_scripts[0].matches.includes("http://*/*"), false);
  assert.equal(manifest.content_scripts[0].matches.includes("https://*/*"), false);

  assert.equal(hostToMatchPattern("www.example.com"), "*://*.example.com/*");
  assert.equal(hostToMatchPattern("localhost"), "*://localhost/*");
  assert.equal(hostToMatchPattern("127.0.0.1"), "*://127.0.0.1/*");
  assert.equal(hostToMatchPattern("bad host"), null);
  assert.equal(hostToMatchPattern(""), null);

  assert.deepEqual(
    buildCustomSiteMatchPatterns([
      { url: "https://mangadex.org/" },
      { url: "https://www.myreader.example/manga" },
      { url: "https://myreader.example/other" },
      { url: "http://localhost:3000/comics" },
    ]),
    ["*://*.myreader.example/*", "*://localhost/*"],
  );

  const contentMain = readText("src/content/main.js");
  assert.ok(contentMain.includes("isKnownComicHost("), "content script must gate strictly with isKnownComicHost");
  assert.equal(contentMain.includes("isComicReaderHost"), false, "content script must not use regex host fallback");
  assert.equal(contentMain.includes("isAllowed("), false, "content script must not bypass registration via allowList");
  assert.equal(contentMain.includes("createSitesDrawer"), false, "sites-rail bundle must own the floating SITES drawer");

  assert.deepEqual(
    manifest.content_scripts[1],
    {
      matches: ["http://*/*", "https://*/*"],
      js: ["dist/sites-rail.bundle.js"],
      run_at: "document_idle",
      all_frames: false,
    },
    "lightweight sites-rail launcher must run on all http(s) pages",
  );
  const sitesRail = readText("src/content/sites-rail.js");
  assert.ok(sitesRail.includes("createSitesDrawer"), "sites-rail must mount the SITES drawer");
  assert.ok(sitesRail.includes("SHOW_SITES_SIDEBAR"), "sites-rail must obey the Sites Sidebar toggle");
  assert.ok(sitesRail.includes("TOGGLE_SITES_DRAWER"), "sites-rail must handle Alt+B toggle");
  assert.equal(/translateTexts|ocrImage|createBatchDrawer|createSideDrawer/.test(sitesRail), false, "sites-rail must stay launcher-only");

  const bgMain = readText("src/background/main.js");
  assert.ok(bgMain.includes("registerContentScripts"), "background must dynamically register custom sites");
  assert.ok(bgMain.includes("isKnownComicHost("), "background must gate context menu & command to registered sites");
  assert.ok(bgMain.includes("documentUrlPatterns"), "context menu must be hidden on unregistered sites");
  assert.ok(bgMain.includes("icon16-gray.png"), "background must switch to gray icon on unregistered sites");
  assert.ok(bgMain.includes("chrome.permissions.remove"), "background must revoke permissions for deleted custom sites");
  assert.ok(bgMain.includes("GET_MISSING_PERMISSIONS"), "background must expose missing optional permissions");

  assert.equal(manifest.host_permissions.includes("<all_urls>"), false, "host_permissions must not grant <all_urls>");
  assert.deepEqual(manifest.optional_host_permissions, ["<all_urls>"], "optional_host_permissions must allow per-site requests");
  for (const pattern of builtinPatterns) {
    assert.ok(manifest.host_permissions.includes(pattern), `host_permissions must include ${pattern}`);
  }
  for (const size of [16, 32, 48, 128]) {
    assert.ok(
      fs.existsSync(path.join(ROOT, "img", `icon${size}-gray.png`)),
      `grayscale icon img/icon${size}-gray.png must exist`,
    );
  }

  const sidepanelMain = readText("src/sidepanel/main.js");
  assert.ok(sidepanelMain.includes("chrome.permissions.request"), "sidepanel must request permission on custom site add");

  const popupMain = readText("src/popup/main.js");
  assert.ok(popupMain.includes("siteInactive"), "popup must indicate inactive state on unregistered sites");
  assert.ok(popupMain.includes("chrome.permissions"), "popup must check and grant missing permissions");

  const overlaySrc = readText("src/content/overlay.js");
  assert.equal(overlaySrc.includes("dataset.theme"), false, "overlay must not set data-theme (collides with DaisyUI [data-theme=dark])");
  assert.equal(overlaySrc.includes('[data-theme="dark"]'), false, "overlay CSS must use namespaced data-mt-scheme");
  assert.ok(overlaySrc.includes("background: transparent !important;"), "overlay layer must stay transparent");
}

// Exercise the registered shortcut and context-menu listeners with the real writer.
{
  const host = "mangafire.to";
  const tab = { id: 1, url: "https://mangafire.to/read/example" };
  const env = createChromeMock({}, { siteFeatures: { [host]: { yomichi: true } } });
  globalThis.chrome = env.mock;
  const event = { addListener() {} };
  let command, click, grant, added, permission = true;
  chrome.alarms = { onAlarm: event };
  chrome.runtime = { onStartup: event, onInstalled: event, onMessage: event, onConnect: event };
  chrome.storage.onChanged = event;
  chrome.contextMenus = { onClicked: { addListener(fn) { click = fn; } } };
  chrome.commands = { onCommand: { addListener(fn) { command = fn; } } };
  chrome.permissions = {
    contains: async () => permission,
    onAdded: { addListener(fn) { grant = fn; } },
  };
  chrome.tabs = {
    onActivated: event, onUpdated: event, query: async () => [{ ...tab, status: "complete" }],
    sendMessage: async () => null,
  };
  chrome.scripting = { executeScript: async details => { added = details; } };
  await import("../src/background/main.js");
  const current = () => env.localStore.siteFeatures[host];
  await command("toggle-translation", tab);
  assert.deepEqual(current(), { translation: false, yomichi: true });
  await click({ menuItemId: "mt-toggle-site" }, tab);
  assert.deepEqual(current(), { translation: true, yomichi: true });
  permission = false;
  await command("toggle-translation", tab);
  assert.deepEqual(current(), { translation: true, yomichi: true });
  permission = true;
  await click({ menuItemId: "mt-toggle-site" }, { ...tab, url: "https://unregistered.example/" });
  assert.deepEqual(Object.keys(env.localStore.siteFeatures), [host]);
  grant({ origins: [hostToMatchPattern(host)] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(added, { target: { tabId: 1 }, files: ["dist/content.bundle.js"] });
}

console.log("PASS sites catalog, storage, per-site activation, shortcuts, and sidepanel contracts");
