import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { MESSAGE } from "../../src/shared/consts.js";

// This CDN is already covered by the manifest but has no built-in reader.
// It lets Chrome exercise dynamic script registration without a permission prompt.
export const customHost = "mangadex.network";
export const chapterPath = "/read/solo-leveling.a3c/en/chapter-";
export const pageCount = 24;

// In this Playwright version waitForFunction treats a pending Promise as
// truthy. Poll the resolved value for asynchronous chrome.* and IDB checks.
export async function waitUntil(predicate, message) {
  const deadline = Date.now() + 10000;
  while (!(await predicate())) {
    if (Date.now() >= deadline) assert.fail(message);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

function strip(chapter) {
  const pages = Array.from({ length: pageCount }, (_, i) =>
    '<div class="reader-page" data-index="' + i + '"><img class="reader-page__image" alt="Page ' +
    (i + 1) + '" src="/page.svg" width="640" height="1000"></div>');
  return '<!doctype html><title>Solo Leveling Chapter ' + chapter + '</title>' +
    '<style>body{margin:0}img{display:block;margin:auto}</style>' +
    '<main class="chapter-reader">' + pages.join("") + "</main>";
}

export function launchYomichiBrowser(profile = "", viewport) {
  return chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
    headless: true,
    viewport,
    // Block even navigations Chrome starts before a new target can be routed.
    args: ["--enable-unsafe-extension-debugging", "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND"],
    ignoreDefaultArgs: ["--disable-extensions", "--hide-scrollbars"],
  });
}

export async function withReaderFixture(run, extensionPath = process.cwd()) {
  const context = await launchYomichiBrowser("", { width: 1280, height: 800 });
  try {
    context.setDefaultTimeout(10000);
    const requests = { documents: 0, images: 0, unexpected: 0 };
    const errors = [];
    context.on("weberror", event => errors.push(event.error().name));
    await context.route(/^https?:/, route => {
      const req = route.request();
      const url = new URL(req.url());
      if (["mangafire.to", customHost].includes(url.hostname)) {
        if (req.resourceType() === "document") {
          requests.documents++;
          const chapter = /chapter-(\d+)/.exec(url.pathname)?.[1] || "67";
          return route.fulfill({ contentType: "text/html", body: strip(chapter) });
        }
        if (req.resourceType() === "image" && url.pathname === "/page.svg") {
          requests.images++;
          return route.fulfill({ contentType: "image/svg+xml",
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="1000"><rect width="600" height="900"/></svg>' });
        }
      }
      requests.unexpected++;
      return route.abort();
    });
    const session = await context.browser().newBrowserCDPSession();
    const { id } = await session.send("Extensions.loadUnpacked", { path: extensionPath });
    const driver = await context.newPage();
    const root = "chrome-extension://" + id;
    await driver.goto(root + "/manifest.json");
    const history = () => driver.evaluate(async () =>
      (await import("/src/shared/yomichi-db.js")).listReadingHistory());
    const waitForReader = async (page, yomichi) => {
      const url = page.url();
      await waitUntil(() => driver.evaluate(async ({ url, type, yomichi }) => {
        const tab = (await chrome.tabs.query({})).find(tab => tab.url === url);
        if (!tab) return false;
        const state = await chrome.tabs.sendMessage(tab.id, { target: "content", type }).catch(() => null);
        return state?.yomichi === yomichi && state.active === false && state.overlays === 0;
      }, { url, type: MESSAGE.GET_STATE, yomichi }), "reader switches did not settle");
    };
    await run({ context, root, driver, requests, history, waitForReader });
    assert.deepEqual(errors, [], "no page exceptions");
    assert.equal(requests.unexpected, 0, "unexpected external requests");
  } finally {
    await context.close();
  }
}
