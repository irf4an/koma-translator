import assert from "node:assert/strict";
import { withReaderFixture } from "./fixture/yomichi.mjs";

await withReaderFixture(async ({ driver: page, root, context }) => {
  const route = root + "/src/reader/reader.html#history";
  const key = key => page.keyboard.press(key);
  const active = selector => page.waitForFunction(s => document.activeElement.matches(s), selector, { timeout: 4000 });
  const check = async name => {
    const issues = await page.evaluate(() => {
      const bad = [];
      if (document.documentElement.scrollWidth > innerWidth) bad.push("overflow " + innerWidth);
      if (/\b(null|undefined)\b/.test(document.body.innerText)) bad.push("missing text");
      for (const el of document.querySelectorAll(".history-shell :is(button, select, summary, a, .continue-opt)")) {
        const { width, height } = el.getBoundingClientRect();
        if (!width || !height || !el.checkVisibility({ visibilityProperty: true }) ||
            el.closest("details:not([open])") && !el.matches("summary")) continue;
        if (width < 24 || height < 24) bad.push(["size", el.className, width, height]);
        if (!el.getAttribute("aria-label") && !el.textContent.trim() && !el.title) bad.push(["label", el.className]);
        if (el.scrollWidth > el.clientWidth + 2 && !el.matches("select, .continue-title"))
          bad.push(["clipped", el.className, el.scrollWidth, el.clientWidth]);
      }
      return bad;
    });
    assert.deepEqual(issues, [], name + " " + JSON.stringify(issues));
  };
  await page.evaluate(async () => {
    const { saveReadingVisit } = await import("/src/shared/yomichi-db.js");
    const now = Date.now();
    const titles = ["Dandadan", "The Extremely Long Title of a Series with Many Words " + "Unbroken".repeat(18)];
    for (const [i, title] of titles.entries()) {
      const lastReadAt = now - i * 100;
      if (!await saveReadingVisit({ title, chapterLabel: "Chapter 254",
        readerUrl: "https://mangafire.to/read/book." + i + "/en/chapter-254" },
        { startedAt: lastReadAt - 6500, lastReadAt })) throw Error("seed");
    }
    await chrome.storage.local.set({siteFeatures: { "mangafire.to": { translation: false, yomichi: true } }});
    await chrome.storage.sync.set({ systemLanguage: "en", uiTheme: "matcha" });
  });
  await page.goto(route);
  await page.waitForSelector(".continue-title");
  await page.bringToFront();
  for (const expected of [".history-library", ".watch-settings summary"]) {
    await key("Tab");
    await active(expected);
  }
  await key("Space");
  await page.waitForSelector(".watch-settings[open]");
  await key("Escape");
  await active(".watch-settings summary");
  for (const expected of [".lib-search-input", ".show-continue", ".show-history", ".show-watched",
    ".show-updates", "[data-mode=list]", "[data-mode=grid]"]) {
    await key("Tab");
    await active(expected);
  }
  await key("Space");
  await page.waitForSelector('[data-mode=grid][aria-pressed=true]');
  await key("Tab");
  await active(".continue-title");
  await key("Enter");
  await active(".focus-title h2");
  assert.match(await page.innerText(".focus-back"), /shelf/i);
  await key("Tab");
  await active(".continue-primary");
  assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).transitionDuration), "0s");
  await key("Escape");
  await active(".continue-title");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(() => document.querySelector(".history-announcement").textContent);
  const changes = await page.evaluate(async () => {
    const stats = document.querySelector(".history-announcement");
    const updates = [];
    const observer = new MutationObserver(() => updates.push(stats.textContent));
    observer.observe(stats, { childList: true });
    const input = document.querySelector("input[type=search]");
    input.focus();
    for (const q of ["no result", "The", "xx", "Danda"]) {
      input.value = q;
      input.dispatchEvent(new Event("input"));
    }
    await new Promise(resolve => setTimeout(resolve, 350));
    observer.disconnect();
    return updates;
  });
  assert.equal(changes.length, 1);
  assert.match(changes[0], /1/);
  await active("input[type=search]");
  assert.equal(await page.locator(".continue-card").count(), 1);
  await page.fill(".lib-search-input", "");
  await page.waitForFunction(() => document.querySelectorAll(".continue-card").length === 2);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await page.setViewportSize({ width: 320, height: 720 });
  assert.ok(await page.evaluate(() => matchMedia("(pointer: coarse)").matches));
  await check("touch");
  const targets = await page.evaluate(() => [...document.querySelectorAll(".history-modes button, .continue-card button, .watch-settings summary")]
    .filter(b => b.offsetWidth && (b.offsetHeight < 44 || b.offsetWidth < 44)).map(b => b.className));
  assert.deepEqual(targets, []);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await page.setViewportSize({ width: 1280, height: 800 });
  const zoom = await page.evaluate(async () => {
    const tab = await chrome.tabs.getCurrent();
    await chrome.tabs.setZoom(tab.id, 2);
    return chrome.tabs.getZoom(tab.id);
  });
  assert.equal(zoom, 2);
  await page.waitForFunction(() => innerWidth <= 650);
  await check("200% grid");
  await page.locator(".continue-title").last().press("Enter");
  await check("200% focus");
  await key("Escape");
  await page.evaluate(async () => chrome.tabs.setZoom((await chrome.tabs.getCurrent()).id, 1));

  for (const theme of ["matcha", "koma-pop", "taro", "tangerine"]) for (const lang of ["id", "en"]) {
    await page.evaluate(async ([uiTheme, systemLanguage]) => {
      await chrome.storage.sync.set({ uiTheme, systemLanguage });
    }, [theme, lang]);
    await page.goto(route);
    await page.reload();
    await page.waitForSelector(".continue-title");
    assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.mtTheme,
      document.documentElement.lang]), [theme, lang]);
    const contrast = await page.evaluate(() => {
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const luminance = color => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const rgb = ctx.getImageData(0, 0, 1, 1).data.slice(0, 3);
        const [r, g, b] = Array.from(rgb, value => {
          const v = value / 255;
          return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
        });
        return .2126 * r + .7152 * g + .0722 * b;
      };
      const ratio = (foreground, background) => {
        const a = luminance(background), b = luminance(foreground);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      };
      const style = getComputedStyle(document.documentElement);
      const token = key => style.getPropertyValue("--mt-ui-" + key).trim();
      const text = ["paper", "surface", "wash", "selected"].flatMap(bg =>
        ["ink", "muted", "accent"].map(fg => ratio(token(fg), token(bg))));
      const control = ["primary", "paper", "surface"].map(bg => ratio(token("ink"), token(bg)));
      return [Math.min(...text), Math.min(...control)];
    });
    assert.ok(contrast[0] >= 4.5 && contrast[1] >= 3, theme + " " + contrast);
    if (lang === "en") console.log(theme, contrast.map(v => v.toFixed(2)));
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      const name = [theme, lang, width].join(" ");
      await page.locator("[data-mode=list]").press("Space");
      await check(name + " list");
      await page.locator("[data-mode=grid]").press("Space");
      await check(name + " grid");
      await page.locator(".continue-title").last().press("Enter");
      await page.locator(".focus-advanced summary").press("Space");
      await check(name + " focus");
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".continue-details .continue-primary"))
        .transitionDuration), "0s");
      await key("Escape");
      await active(".continue-title");
    }
  }
  console.log("PASS Y12.7 Tab, Space, Enter, Escape, polite search, touch, 200% zoom, reduced motion, 4 themes × 2 languages × 5 widths");
});
