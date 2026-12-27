// Run with playwright-core and Chrome from the extension root.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
});
try {
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 320, height: 560 } });
  page.setDefaultTimeout(5000);
  const images = new Set();
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/src/")) return route.fulfill({ path: "." + path, contentType: "text/javascript" });
    if (path.startsWith("/img/")) {
      images.add(path);
      return route.fulfill({ path: "." + path, contentType: "image/webp" });
    }
    return route.fulfill({ contentType: "text/html", body: "<style>body{direction:rtl}label{margin:1em}select{width:100%}</style>" });
  });
  await page.goto("https://example.test/reader/chapter-1");
  await page.evaluate(async () => {
    const { injectStyles, ensureRoot, createSideDrawer } = await import("/src/content/overlay.js");
    const { setUiLang } = await import("/src/shared/i18n.js");
    setUiLang("en");
    injectStyles();
    window.events = [];
    const { createLiveProfile } = await import("/src/content/live-profile.js");
    window.live = createLiveProfile();
    window.drawer = createSideDrawer(ensureRoot(), { toLang: "id", fontSize: "auto" }, {
      liveProfile: live,
      onToChange: value => events.push(value),
      onViewChange: value => events.push(value),
      onFontSizeChange: (value, { persist }) => { if (persist) events.push(value); },
      onOfflineDownload: () => events.push("download"),
      onOpenLibrary: () => events.push("library"),
    });
  });
  const tab = page.locator(".mt-reader-drawer .mt-drawer-tab");
  const card = page.locator("#mt-reader-controls");
  const settings = card.locator(".mt-reader-settings");
  const library = card.locator(".mt-drawer-btn--library");
  assert.equal(images.size, 0);
  await tab.click();
  await page.waitForLoadState("load");
  assert.equal(await settings.count(), 1);
  assert.equal(await settings.locator("select").count(), 2);
  const size = settings.getByRole("slider", { name: "Font size" });
  const language = settings.getByRole("combobox", { name: "To", exact: true });
  const view = settings.getByRole("combobox", { name: "View" });
  assert.equal(await language.inputValue(), "id");
  assert.equal(await size.getAttribute("aria-valuetext"), "Auto");
  const checkLayout = async () => {
    assert.ok(await card.evaluate(el => el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight));
    assert.ok(await card.locator(".mt-drawer-btn-row").evaluate(el => {
      const library = el.nextElementSibling.getBoundingClientRect();
      return library.width === 40 && library.top === el.getBoundingClientRect().top &&
        [...el.children].every(btn => btn.getBoundingClientRect().right < library.left);
    }));
  };
  const height = (await card.boundingBox()).height;
  for (const theme of ["koma-pop", "tangerine", "matcha", "taro"]) {
    await page.evaluate(theme => drawer.setTheme(theme), theme);
    const asset = "/img/sumi-popup-" + theme + ".webp";
    await page.waitForFunction(path => performance.getEntriesByName(location.origin + path).length > 0, asset);
    assert.ok(images.has(asset));
    assert.equal((await card.boundingBox()).height, height);
    await checkLayout();
  }
  await language.selectOption("en");
  await size.press("End");
  assert.equal(await page.evaluate(() => events.at(-1)), 24, "Commit keyboard changes immediately");
  await view.selectOption("original");
  assert.ok(await language.isDisabled() && await size.isDisabled());
  await card.getByRole("button", { name: "Download Original" }).click();
  await view.selectOption("translated");
  assert.equal(await size.getAttribute("aria-valuetext"), "24px");
  await library.click();
  assert.deepEqual(await page.evaluate(() => events), ["en", 24, "original", "download", "translated", "library"]);
  const rect = await size.boundingBox();
  await page.mouse.move(rect.x + rect.width - 9, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 6 });
  const dragged = Number(await size.inputValue());
  assert.ok(dragged > 7 && dragged < 24);
  assert.equal(await page.evaluate(() => events.length), 6, "Dragging only updates the live preview");
  await page.mouse.up();
  assert.equal(await page.evaluate(() => events.at(-1)), dragged, "Commit on release");
  await size.press("Home");
  assert.equal(await page.evaluate(() => events.at(-1)), "auto");
  console.log("PASS one settings card, four themes, language, view, font size and library");

  await page.evaluate(async () => {
    const { setUiLang } = await import("/src/shared/i18n.js");
    setUiLang("id");
    drawer.refreshLabels();
  });
  for (const [status, actions] of Object.entries({
    downloading: ["cancel"], partial: ["resume", "read", "clear"], complete: ["read", "export-cbz", "clear"],
  })) {
    await page.evaluate(status => drawer.setOfflineState({
      status, pageCount: 10, completedPages: 4, libraryCount: 2, libraryBytes: 1024 * 1024,
    }), status);
    assert.deepEqual(await card.locator("[data-offline-action]").evaluateAll(
      buttons => buttons.map(b => b.dataset.offlineAction)), actions);
    await checkLayout();
  }
  assert.match(await library.getAttribute("title"), /Pustaka Offline.*2 chapter.*1\.0 MB/);
  const panel = card.locator(".mt-live-profile");
  await panel.locator("summary").click();
  await page.evaluate(() => {
    live.begin("LLM", "ahead").finish("cached");
    Object.defineProperty(navigator, "clipboard", { value: { writeText: text => { window.copied = text; } } });
  });
  await panel.getByText("Perbarui").click();
  assert.match(await panel.locator("textarea").inputValue(), /Cache hits/);
  assert.ok(await card.evaluate(el => el.scrollWidth === el.clientWidth));
  await panel.getByText("Salin laporan").click();
  assert.match(await page.evaluate(() => window.copied), /LLM/);
  await panel.getByText("Reset").click();
  assert.match(await panel.locator("textarea").inputValue(), /Belum ada/);
  await panel.locator("summary").click();
  await library.press("Escape");
  assert.equal(await tab.getAttribute("aria-expanded"), "false");
  assert.ok(await tab.evaluate(el => document.activeElement === el));
  console.log("PASS localized offline states, action layout and Escape");
} finally {
  await browser.close();
}
