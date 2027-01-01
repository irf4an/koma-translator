import assert from "node:assert/strict";
import { withReaderFixture, waitUntil } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ context, driver, history, waitForReader, root }) => {
  const page = context.pages()[0];
  const series = "https://mangafire.to/title/a3c-solo-leveling";
  const path = "/read/solo-leveling.a3c/en/chapter-";
  await page.route(series, route => route.fulfill({ contentType: "text/html", body:
    '<h1>Solo Leveling</h1><div class="chapter-list">' +
    [68, 67].map(n => '<a href="' + path + n + '">Chapter ' + n + ' - spoiler</a>').join("") + '</div>' }));
  await driver.evaluate(async () => {
    await chrome.storage.sync.set({ systemLanguage: "id" });
    await chrome.storage.local.set({ siteFeatures: { "mangafire.to": { translation: false, yomichi: true } } });
  });
  await page.goto(series);
  await page.bringToFront();
  await waitForReader(page, true);
  await driver.evaluate(() => chrome.action.openPopup());
  const click = async (selector, expected) => driver.evaluate(async ([selector, expected]) => {
    const [view] = chrome.extension.getViews({ type: "popup" });
    for (let i = 0; i < 160; i++) {
      const el = view?.document.querySelector(selector);
      if (el?.offsetWidth && !el.disabled && (!expected || el.innerText.includes(expected))) {
        el.click();
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    throw Error("Missing popup control " + selector + " " + view?.document.body.innerText.slice(-380));
  }, [selector, expected]);
  await click(".resume-start");
  await click(".resume-body .resume-action", "Periksa lagi");
  await driver.evaluate(async () => {
    const db = await import("/src/shared/yomichi-db.js");
    const lastReadAt = Date.now();
    await db.saveReadingVisit({ title: "Solo Leveling", chapterLabel: "Chapter 67",
      readerUrl: "https://mangadex.org/chapter/67" }, { lastReadAt, startedAt: lastReadAt - 6000 });
  });
  await click(".resume-body .resume-action", "Periksa lagi");
  const match = async () => {
    await click(".resume-option", "mangadex.org");
    await click(".resume-action.primary", "Gunakan posisi ini");
  };
  await match();
  await page.evaluate(() => { document.querySelector(".chapter-list a").href += "?edition=fan"; });
  await click(".resume-action.primary", "Lanjut Chapter 68");
  await driver.waitForFunction(() => chrome.extension.getViews({ type: "popup" })[0]
    ?.document.querySelector(".resume-note")?.textContent.includes("berubah"));
  await page.evaluate(() => { document.querySelector(".chapter-list a").href =
    document.querySelector(".chapter-list a").pathname; });
  await click(".resume-action", "Periksa lagi");
  await match();
  assert.equal((await history()).length, 1);
  const opened = context.waitForEvent("page");
  await click(".resume-action.primary", "Lanjut Chapter 68");
  const next = await opened;
  await next.waitForURL("https://mangafire.to" + path + "68");
  assert.equal((await history()).length, 1);
  await next.bringToFront();
  await waitForReader(next, true);
  await next.waitForFunction(() => document.hasFocus() && document.querySelector("img")?.naturalWidth > 0);
  await waitUntil(async () => (await history()).length === 2, "new visit not recorded");
  assert.equal((await history())[0].chapterLabel, "Chapter 68");
  await page.bringToFront();
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 320, height: 470 });
  await popup.addInitScript(series => {
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async () => (await query({})).filter(tab => tab.url === series);
  }, series);
  await popup.goto(root + "/src/popup/popup.html");
  await popup.locator(".resume-start").press("Enter");
  await popup.locator(".resume-option").filter({ hasText: "mangadex.org" }).click();
  await popup.waitForSelector(".resume-reference");
  assert.ok(!(await popup.locator(".resume-body").innerText()).includes("spoiler"));
  assert.ok(await popup.locator(".resume-body").evaluate(el => el.scrollWidth <= el.clientWidth));
  if (process.env.YOMICHI_SHOTS) await popup.screenshot({ path: process.env.YOMICHI_SHOTS + "/resume.png" });
  await popup.keyboard.press("Escape");
  await popup.waitForSelector(".resume-start:focus");
  await driver.evaluate(() => chrome.storage.sync.set({ systemLanguage: "en", uiTheme: "taro" }));
  await popup.waitForSelector('html[lang="en"][data-mt-theme="taro"]');
  await popup.locator(".resume-start").click();
  await popup.locator(".resume-body input").fill("mangadex");
  await popup.locator(".resume-option").press("Enter");
  await popup.getByRole("button", { name: "Use this position" }).click();
  await popup.getByRole("button", { name: /Continue to Chapter 68/ }).waitFor();
  await popup.locator(".resume-back").click();
  await popup.getByRole("button", { name: "Use this position" }).waitFor();
  await popup.locator(".resume-history").click();
  await waitUntil(() => Promise.resolve(context.pages().some(p =>
    p.url() === root + "/src/reader/reader.html#history")), "history link failed");
  console.log("PASS Y3 resume popup, stale list, exact next link, dwell, compact view and Escape");
});
