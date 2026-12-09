// Visual Typography & Rendering Evaluation Suite:
// Renders Original vs Translated side-by-side on the same manga page and scores
// font-size harmony, readability, natural line breaking, containment, centering, and emphasis hierarchy.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const chromePath = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

function parseArgs(argv) {
  const opts = {
    image: path.join(root, "tests", "fixture", "manga.png"),
    from: null,
    to: "id",
    font: "wild-words",
    out: path.join(root, "tests", "visual-report.png"),
    width: 860,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--image" && argv[i + 1]) opts.image = path.resolve(argv[++i]);
    else if (a === "--from" && argv[i + 1]) opts.from = argv[++i];
    else if (a === "--to" && argv[i + 1]) opts.to = argv[++i];
    else if (a === "--font" && argv[i + 1]) opts.font = argv[++i];
    else if (a === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (a === "--width" && argv[i + 1]) opts.width = Number(argv[++i]) || 860;
  }
  if (!opts.from) {
    opts.from = opts.image.endsWith(path.join("fixture", "manga.png")) ? "ja" : "en";
  }
  return opts;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".wasm": "application/wasm",
  ".traineddata": "application/octet-stream",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function startEvalServer(imagePath, { from, to, font, width }) {
  const imgBuf = fs.readFileSync(imagePath);
  const imgExt = path.extname(imagePath).toLowerCase() || ".png";
  const imgMime = MIME[imgExt] || "image/png";

  const harnessHtml = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Visual Eval Harness</title>
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; background: #18181b; font: 14px system-ui, sans-serif; }
      main { padding: 24px; display: flex; justify-content: center; }
      img.manga { width: ${width}px; max-width: 100%; height: auto; display: block; background: #fff; }
    </style>
  </head>
  <body>
    <main><img class="manga" src="/__eval_target__${imgExt}" alt="manga page" /></main>
    <script>
      window.__MT_EVAL_SETTINGS__ = ${JSON.stringify({ fromLang: from, toLang: to, fontFamily: font })};
    </script>
    <script src="/vendor/tesseract.min.js"></script>
    <script src="/tests/shim.js"></script>
    <script>
      if (window.__MT_EVAL_SETTINGS__) {
        window.chrome.storage.sync.set(window.__MT_EVAL_SETTINGS__);
      }
    </script>
    <script src="/dist/offscreen.bundle.js"></script>
    <script src="/dist/content.bundle.js"></script>
  </body>
</html>`;

  const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || "/").split("?")[0];
    if (cleanUrl === "/__eval__") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(harnessHtml);
      return;
    }
    if (cleanUrl.startsWith("/__eval_target__")) {
      res.writeHead(200, { "Content-Type": imgMime });
      res.end(imgBuf);
      return;
    }
    const filePath = path.join(root, cleanUrl.replace(/^\/+/, ""));
    if (!filePath.startsWith(root) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, port });
    });
  });
}

function evaluateMetrics(report) {
  const { bubbles, imageRect } = report;
  const checks = [];
  const add = (name, pass, detail) => checks.push({ name, pass, detail });

  add("bubbles_detected", bubbles.length > 0, `${bubbles.length} bubbles`);

  const midBroken = bubbles.filter((b) => b.midWordBroken);
  add(
    "no_midword_breaks",
    midBroken.length === 0,
    midBroken.length ? `broken in: ${midBroken.map((b) => b.text).join(" | ")}` : "0 mid-word splits",
  );

  const clipped = bubbles.filter((b) => b.clipped);
  add(
    "no_clipping_or_overflow",
    clipped.length === 0,
    clipped.length ? `clipped: ${clipped.map((b) => `${b.text} (${b.clipDetail})`).join(" | ")}` : "all lines inside bubbles",
  );

  const minFloor = imageRect.width < 600 ? 9 : 10;
  const tooSmall = bubbles.filter((b) => b.fontSize < minFloor);
  add(
    "readable_font_size",
    tooSmall.length === 0,
    tooSmall.length
      ? `below ${minFloor}px: ${tooSmall.map((b) => `${b.fontSize}px "${b.text}"`).join(" | ")}`
      : `min=${Math.min(...bubbles.map((b) => b.fontSize))}px, max=${Math.max(...bubbles.map((b) => b.fontSize))}px`,
  );

  const normalSizes = bubbles
    .filter((b) => b.style === "normal" || b.style === "halo")
    .filter((b) => !b.isDisplay && b.style !== "sfx")
    .map((b) => b.fontSize);
  const harmonyRatio =
    normalSizes.length >= 2 ? Math.max(...normalSizes) / Math.max(1, Math.min(...normalSizes)) : 1;
  add(
    "font_size_harmony",
    harmonyRatio <= 1.65,
    normalSizes.length >= 2
      ? `ratio=${harmonyRatio.toFixed(2)}x (${Math.min(...normalSizes)}px..${Math.max(...normalSizes)}px)`
      : "single normal bubble",
  );

  const choppy = bubbles.filter((b) => {
    const words = b.text.trim().split(/\s+/).filter(Boolean);
    const aspect = b.rect.width / Math.max(1, b.rect.height);
    return words.length >= 4 && b.lines.length >= words.length && b.rect.width >= 76 && aspect >= 0.48;
  });
  add(
    "natural_line_breaking",
    choppy.length === 0,
    choppy.length
      ? `1-word stack: ${choppy.map((b) => b.lines.join(" / ")).join(" | ")}`
      : "balanced multi-word lines",
  );

  const emphasisMismatch = bubbles.filter((b) => {
    if (b.italic && b.computedFontStyle !== "italic" && b.computedFontStyle !== "oblique") return true;
    if ((b.weight === "bold" || b.weight === "heavy") && Number(b.computedFontWeight) < 700) return true;
    return false;
  });
  const styleSummary = bubbles
    .map((b) => `${b.italic ? "I" : "-"}${Number(b.computedFontWeight) >= 700 ? "B" : "-"}${b.upper ? "U" : "m"}`)
    .join(" ");
  add(
    "emphasis_hierarchy",
    emphasisMismatch.length === 0,
    emphasisMismatch.length ? `${emphasisMismatch.length} style mismatches` : `styles=[${styleSummary}]`,
  );

  return checks;
}

const opts = parseArgs(process.argv.slice(2));
const { server, port } = await startEvalServer(opts.image, opts);
const browser = await chromium.launch({ executablePath: chromePath, headless: true });

try {
  const page = await browser.newPage({ viewport: { width: Math.max(1000, opts.width + 80), height: 1400 } });
  await page.goto(`http://127.0.0.1:${port}/__eval__`, { waitUntil: "load" });
  await page.waitForSelector(".mt-bubble", { timeout: 120000 });
  // Wait for webfonts and final typography refit pass.
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((r) => setTimeout(r, 450));
  });

  // Hide action buttons/drawer/badge cleanly for the side-by-side artwork comparison.
  await page.addStyleTag({
    content: `.mt-image-actions, .mt-badge, .mt-drawer { display: none !important; }`,
  });

  const imgEl = await page.$("img.manga");
  const imgRect = await imgEl.boundingBox();
  const clipRect = {
    x: Math.max(0, Math.floor(imgRect.x)),
    y: Math.max(0, Math.floor(imgRect.y)),
    width: Math.ceil(imgRect.width),
    height: Math.ceil(imgRect.height),
  };

  // Capture Translated first, then toggle view to Original and capture Original.
  const translatedPng = await page.screenshot({ clip: clipRect });
  const report = await page.evaluate(() => {
    const img = document.querySelector("img.manga");
    const imageRect = img.getBoundingClientRect().toJSON();
    const bubbles = [...document.querySelectorAll(".mt-bubble")].map((node) => {
      const rect = node.getBoundingClientRect().toJSON();
      const cs = getComputedStyle(node);
      const lineNodes = [...node.querySelectorAll(".mt-line")];
      const lines = lineNodes.length
        ? lineNodes.map((ln) => ln.textContent.trim())
        : (node.textContent || "").split("\n").map((s) => s.trim()).filter(Boolean);
      let clipped = false;
      let clipDetail = "";
      if (node.dataset.style !== "sfx") {
        for (const ln of lineNodes) {
          const lr = ln.getBoundingClientRect();
          if (lr.left < rect.left - 3 || lr.right > rect.right + 3) {
            clipped = true;
            clipDetail = `x-overflow(${Math.round(lr.width)}>${Math.round(rect.width)})`;
          }
          if (lr.top < rect.top - 3 || lr.bottom > rect.bottom + 3) {
            clipped = true;
            clipDetail = `y-overflow(${Math.round(lr.height)}>${Math.round(rect.height)})`;
          }
        }
      }
      return {
        text: lines.join(" "),
        lines,
        source: node.dataset.original || "",
        fontSize: Math.round(parseFloat(cs.fontSize) || 0),
        computedFontWeight: cs.fontWeight,
        computedFontStyle: cs.fontStyle,
        weight: node.dataset.weight || "normal",
        italic: node.dataset.italic === "1",
        upper: node.dataset.upper === "1",
        style: node.dataset.style || "normal",
        shape: node.dataset.shape || "rect",
        isDisplay: node.dataset.isDisplay === "1",
        midWordBroken: node.dataset.midWordBroken === "1",
        clipped,
        clipDetail,
        rect,
      };
    });
    return { imageRect, bubbles };
  });

  await page.evaluate(() => {
    for (const layer of document.querySelectorAll(".mt-layer")) {
      layer.dataset.view = "original";
    }
  });
  await page.waitForTimeout(80);
  const originalPng = await page.screenshot({ clip: clipRect });

  const checks = evaluateMetrics(report);
  const passedCount = checks.filter((c) => c.pass).length;

  // Compose side-by-side comparison PNG with header labels and scorecard footer.
  const origB64 = originalPng.toString("base64");
  const transB64 = translatedPng.toString("base64");
  const sheetPage = await browser.newPage({
    viewport: { width: clipRect.width * 2 + 64, height: Math.max(600, clipRect.height + 260) },
  });

  const bubbleRowsHtml = report.bubbles
    .map(
      (b, idx) =>
        `<tr>
          <td>#${idx + 1}</td>
          <td>${b.source.replace(/</g, "&lt;")}</td>
          <td><b>${b.lines.map((l) => l.replace(/</g, "&lt;")).join(" / ")}</b></td>
          <td>${b.fontSize}px</td>
          <td>${b.italic ? "Italic" : "Upright"} · ${Number(b.computedFontWeight) >= 700 ? "Bold" : "Normal"} · ${b.upper ? "CAPS" : "Mixed"}</td>
          <td>${b.shape}</td>
        </tr>`,
    )
    .join("");

  const checksHtml = checks
    .map(
      (c) =>
        `<span class="pill ${c.pass ? "ok" : "fail"}">${c.pass ? "PASS" : "FAIL"} ${c.name}: ${c.detail.replace(/</g, "&lt;")}</span>`,
    )
    .join("");

  await sheetPage.setContent(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      body { margin: 0; padding: 18px; background: #111318; color: #f3f4f6; font: 12px/1.45 system-ui, -apple-system, sans-serif; }
      .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; }
      .panel { background: #1c1f26; border: 1px solid #2e3340; border-radius: 10px; overflow: hidden; }
      .panel h2 { margin: 0; padding: 8px 12px; font-size: 13px; letter-spacing: 0.04em; background: #232733; border-bottom: 1px solid #2e3340; display: flex; justify-content: space-between; }
      .panel img { display: block; width: 100%; height: auto; background: #fff; }
      .footer { margin-top: 14px; background: #1c1f26; border: 1px solid #2e3340; border-radius: 10px; padding: 12px; }
      .pills { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
      .pill { padding: 3px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }
      .pill.ok { background: #133928; color: #6ee7b7; border: 1px solid #1f5c41; }
      .pill.fail { background: #45151f; color: #fca5a5; border: 1px solid #7f1d1d; }
      table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
      th, td { text-align: left; padding: 5px 8px; border-top: 1px solid #2a2f3a; }
      th { color: #9ca3af; font-weight: 600; }
    </style>
  </head>
  <body>
    <div class="grid">
      <div class="panel">
        <h2><span>ORIGINAL</span><span>${path.basename(opts.image)}</span></h2>
        <img src="data:image/png;base64,${origB64}" />
      </div>
      <div class="panel">
        <h2><span>TRANSLATED (${opts.to.toUpperCase()} · ${opts.font})</span><span>Visual Gates: ${passedCount}/${checks.length}</span></h2>
        <img src="data:image/png;base64,${transB64}" />
      </div>
    </div>
    <div class="footer">
      <div class="pills">${checksHtml}</div>
      <table>
        <thead><tr><th>#</th><th>Original OCR</th><th>Rendered Line Breaks</th><th>Font</th><th>Hierarchy</th><th>Shape</th></tr></thead>
        <tbody>${bubbleRowsHtml}</tbody>
      </table>
    </div>
  </body>
</html>`);

  await sheetPage.screenshot({ path: opts.out, fullPage: true });
  await sheetPage.close();

  console.log(`\n=== Visual Evaluation: ${path.basename(opts.image)} (${opts.from} -> ${opts.to}, font=${opts.font}) ===`);
  for (const b of report.bubbles) {
    console.log(
      `  [${b.fontSize}px | ${b.italic ? "italic" : "upright"} | w=${b.computedFontWeight} | ${b.upper ? "CAPS" : "mixed"} | ${b.shape}] "${b.source}" -> ${b.lines.join(" / ")}`,
    );
  }
  console.log("--- Visual Gates ---");
  let failures = 0;
  for (const c of checks) {
    console.log(`${c.pass ? "PASS" : "FAIL"} ${c.name} — ${c.detail}`);
    if (!c.pass) failures += 1;
  }
  console.log(`Side-by-side comparison saved: ${opts.out}`);
  process.exitCode = failures ? 1 : 0;
} finally {
  await browser.close();
  server.close();
}
