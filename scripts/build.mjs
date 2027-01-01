import { build } from "bun";
import { rm, mkdir } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const outdir = path.join(root, "dist");

const entries = [
  ["content", "src/content/main.js"],
  ["sites-rail", "src/content/sites-rail.js"],
  ["background", "src/background/main.js"],
  ["popup", "src/popup/main.js"],
  // A separate lazy entry keeps the popup's preloaded shared chunk stable.
  // Bun assigns both shared chunks the same popup-main.js name otherwise.
  ["popup-yomichi", "src/popup/yomichi.js"],
  ["popup-resume", "src/popup/yomichi-resume.js"],
  ["offscreen", "src/offscreen/ocr.js"],
  ["sidepanel", "src/sidepanel/main.js"],
  ["reader", "src/reader/main.js"],
];

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

for (const [name, entry] of entries) {
  const popup = name === "popup";
  const result = await build({
    entrypoints: [path.join(root, entry)],
    outdir,
    naming: { entry: `${name}.bundle.js`, chunk: "popup-[name].js" },
    target: "browser",
    // The popup can import its settings UI on demand. Injected scripts stay self-contained.
    format: name.startsWith("popup") ? "esm" : "iife",
    splitting: popup,
    minify: true,
    sourcemap: "none",
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  console.log(`built ${name}.bundle.js`);
}
