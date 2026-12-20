import assert from "node:assert/strict";
import { cleanBubbleText, isPlausibleText } from "../src/offscreen/text-filter.js";

// 1. Vertical Japanese columns preserve explicit Right-to-Left order and join cleanly without mid-word newlines.
{
  const words = [
    { line: "0:0:1", order: 0, vertical: true, word: 1, x: 650, y: 160, width: 29, height: 122, confidence: 100, text: "非戦闘職で" },
    { line: "0:0:2", order: 1, vertical: true, word: 1, x: 619, y: 160, width: 29, height: 122, confidence: 100, text: "ありながら" },
  ];
  assert.equal(cleanBubbleText(words), "非戦闘職でありながら");

  const multiCol = [
    { line: "0:0:1", order: 0, vertical: true, word: 1, x: 618, y: 261, width: 23, height: 105, confidence: 99, text: "お前を我が" },
    { line: "0:0:2", order: 1, vertical: true, word: 1, x: 589, y: 261, width: 28, height: 103, confidence: 78, text: "パーティー" },
    { line: "0:0:3", order: 2, vertical: true, word: 1, x: 563, y: 263, width: 25, height: 167, confidence: 94, text: "「漆黒の剣」より…" },
  ];
  assert.equal(cleanBubbleText(multiCol), "お前を我がパーティー「漆黒の剣」より…");

  // Non-CJK English text must NEVER lose spaces even if vertical flag is set.
  const englishWords = [
    { line: "0:0:1", order: 0, vertical: true, word: 1, x: 50, y: 10, width: 20, height: 30, confidence: 95, text: "OH" },
    { line: "0:0:2", order: 1, vertical: true, word: 1, x: 50, y: 45, width: 20, height: 30, confidence: 95, text: "NO!" },
  ];
  assert.equal(cleanBubbleText(englishWords), "OH NO!");
}

// 2. Short punctuated CJK interjections (e.g. "鎖！？", "く…", "今…") pass plausibility inside enclosed bubbles.
{
  assert.equal(isPlausibleText("鎖！？", 72, false, "normal", 0), true);
  assert.equal(isPlausibleText("く…", 68, false, "normal", 0), true);
  assert.equal(isPlausibleText("今…", 65, false, "normal", 0), true);
  assert.equal(isPlausibleText("非戦闘職でありながら", 95, false, "normal", 0), true);
}

console.log("PASS vertical Japanese RTL and short CJK plausibility unit tests");
