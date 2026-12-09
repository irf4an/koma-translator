// End-to-end: run the built bundles in Chrome against the fixture page and assert overlays.
import { chromium } from "playwright-core";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const chromePath = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const pageUrl = process.env.TEST_PAGE || "http://localhost:8787/tests/fixture/harness.html";

let failures = 0;
const check = (label, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
};

const browser = await chromium.launch({ executablePath: chromePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1000, height: 1400 } });
page.on("console", (msg) => console.log(`[page:${msg.type()}] ${msg.text().slice(0, 300)}`));
page.on("pageerror", (err) => console.log(`[page:error] ${err.message.slice(0, 300)}`));

try {
  await page.goto(pageUrl, { waitUntil: "load" });
  await page.waitForSelector(".mt-bubble", { timeout: 240000 });
  const bubbles = await page.$$eval(".mt-bubble", (nodes) =>
    nodes.map((node) => ({
      text: node.textContent,
      source: node.dataset.original || "",
      rect: node.getBoundingClientRect().toJSON(),
    })),
  );
  const minBubbles = process.env.TEST_PAGE ? 1 : 5;
  check("bubbles rendered", bubbles.length >= minBubbles, `${bubbles.length} bubbles`);
  check("bubbles have text", bubbles.every((b) => b.text.trim().length > 0), bubbles.map((b) => b.text).join(" | ").slice(0, 200));
  check("bubbles carry original text", bubbles.some((b) => b.source.trim().length > 0));
  check("bubbles positioned", bubbles.every((b) => b.rect.width > 0 && b.rect.height > 0));
  const badge = await page.$eval(".mt-badge", (node) => ({ hidden: node.hidden, text: node.textContent }));
  check("badge visible", badge.hidden === false, badge.text);
  const retranslateBtn = await page.$('.mt-image-btn[data-action="retranslate"]');
  check("per-image retranslate button visible", Boolean(retranslateBtn));
  const downloadBtn = await page.$('.mt-image-btn[data-action="download"]');
  check("per-image download button visible", Boolean(downloadBtn));
  const drawerTab = await page.$(".mt-drawer-tab");
  check("side drawer handle visible", Boolean(drawerTab));

  await page.screenshot({ path: path.join(root, "tests", "output.png"), fullPage: true });
} finally {
  await browser.close();
}

process.exit(failures ? 1 : 0);
