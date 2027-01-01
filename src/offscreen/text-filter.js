// OCR text sanitization, SFX/poster filtering, and cluster tightening helpers.
import { MIN_OCR_CONFIDENCE } from "../shared/consts.js";

export const CJK = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const HANGUL = /[\uac00-\ud7a3]/;
export const LETTER_OR_CJK = /[A-Za-z\u00c0-\u024f\u0400-\u04ff\u0600-\u06ff\u0e00-\u0e7f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g;

export function boxesFromTsv(tsv, minConf = MIN_OCR_CONFIDENCE) {
  const words = [];
  for (const line of tsv.split("\n").slice(1)) {
    const cols = line.split("\t");
    if (cols.length < 12) continue;
    const [level, , block, par, ln, word, left, top, width, height, conf, text] = cols;
    if (level !== "5") continue;
    const body = text?.trim();
    if (!body) continue;
    const confidence = Number(conf);
    if (!Number.isFinite(confidence) || confidence < minConf) continue;
    const w = Number(width);
    const h = Number(height);
    if (w <= 0 || h <= 0) continue;
    words.push({
      group: `${block}:${par}`,
      line: `${block}:${par}:${ln}`,
      word: Number(word),
      x: Number(left),
      y: Number(top),
      width: w,
      height: h,
      confidence,
      text: body,
    });
  }
  return words;
}

export function joinWords(words) {
  let out = "";
  for (const word of words) {
    if (!out) {
      out = word.text;
      continue;
    }
    // Korean OCR tokens are space-delimited words, even within a CJK line.
    const left = out.at(-1), right = word.text[0];
    const glue = (CJK.test(left) || CJK.test(right)) && !HANGUL.test(left) && !HANGUL.test(right) ? "" : " ";
    out += glue + word.text;
  }
  return out.replace(/\s+([、。！？）」』.,!?])/g, "$1");
}

export function cleanBubbleText(words) {
  const lineMap = new Map();
  for (const word of words) {
    const bucket = lineMap.get(word.line);
    if (bucket) bucket.push(word);
    else lineMap.set(word.line, [word]);
  }
  const sortedBuckets = [...lineMap.values()].sort((a, b) => {
    const ao = a[0]?.order;
    const bo = b[0]?.order;
    if (ao != null && bo != null && ao !== bo) return ao - bo;
    return a[0].y - b[0].y || a[0].x - b[0].x;
  });
  const hasVerticalOrder = sortedBuckets.some((bucket) => bucket[0]?.vertical);
  const lines = sortedBuckets
    .map((lineWords) => joinWords([...lineWords].sort((a, b) => a.word - b.word)).trim())
    .filter(Boolean);
  if (!lines.length) return "";
  if (hasVerticalOrder && CJK.test(lines.join(""))) {
    return lines.join("").replace(/\s+/g, "").trim();
  }
  const joined = lines.join("\n");
  if (CJK.test(joined)) return joined;
  return joined
    .replace(/[-‐‑]\s*\n\s*/g, "")
    .replace(/\s*\n\s*/g, " ")
    .replace(/^Lf\s+(?=[A-Za-z]{2,})/i, "")
    .replace(
      /^[1-9]\s+(?=(?:THE|A|AN|I|IT|HE|SHE|WE|THEY|YOU|MY|OUR|HIS|HER|THIS|THAT|WHAT|WHO|WHY|HOW|WHEN|WHERE|OH|AH|NO|YES|WAIT|HEY|STOP|SO|BUT|AND|IF|DON['’]?T|CAN['’]?T|WON['’]?T)\b)/i,
      "",
    )
    .replace(/(^|\s)\$[0O]\b(?!\.\d|\d)/g, "$1SO")
    .replace(/(^|\s)5[oO]\b(?=\s+[A-Za-z])/g, "$1SO")
    .replace(/([!?…])\s*\)+$/g, (m, p1) => (joined.includes("(") ? m : p1))
    .replace(/([!?…])\s*\]+$/g, (m, p1) => (joined.includes("[") ? m : p1))
    .replace(/\bSOT(?=\s+(?:ENDURED|WENT|SAID|THOUGHT|DID|CAN|WILL|HAD|WAS|JUST|GOT|TOLD|MADE|TOOK|KEPT|LEFT|RAN|TRIED|DON['’]?T|COULDN['’]?T|WOULDN['’]?T|SHOULDN['’]?T|HAVE|KNOW|THINK|WANT|NEED|FEEL|SEE|HEARD|HOPE|MUST|GUESS|MEAN)\b)/gi, "SO I")
    .replace(/\bTT(?=[,.\?!…\s]|$)/g, "IT")
    .replace(/\bI(TOLD|KNOW|THINK|WANT|NEED|WAS|WILL|CAN|DON['’]?T|DIDN['’]?T|HAVE|HAD|GOT|JUST|FEEL|SEE|SAID|HEARD|HOPE|MUST|WOULD|COULD|SHOULD|GUESS|MEAN|LOVE|HATE|GIVE|ENDURED)\b/gi, "I $1")
    .replace(/\bI['’]M\s*INA\b/gi, "I'M IN A")
    .replace(/\b(IS|WAS|WERE|ARE|BE|BEEN|GET|GOT|PUT|LIVE|STILL|NOT|JUST|RIGHT|BACK|DOWN|UP|OUT)\s+INA\b/gi, "$1 IN A")
    .replace(/\bI['’]MA\b/gi, "I'M A")
    .replace(/\bITGO(?=[,.\?!…\s]|$)/gi, "IT GO")
    .replace(/\b(NOT|WANT|NEED|HAVE|HAS|HAD|GOING|GONNA|TRY|TRIED|TRYING|USED|ABOUT|SUPPOSED|READY|ABLE|HERE|THERE|BACK|UP|DOWN|COME|GO|HOW|TIME|WAY|WHAT|WHERE)\s+70\b/gi, "$1 TO")
    .replace(/\b70(?=\s+(?:BE|DO|GO|GET|SEE|SAY|MAKE|TAKE|COME|KNOW|BITE|STOP|STAY|EAT|RUN|KILL|FIGHT|TELL|GIVE|KEEP|HELP|FIND|LOOK|WORK|WAIT|LEAVE|THINK|HEAR|FEEL|TRY|USE|PLAY|LIVE|DIE|SLEEP|WAKE|TALK|SPEAK|MOVE|OPEN|CLOSE|SAVE|HURT|HIT|TOUCH|HOLD|CALL|ASK|READ|WRITE|BUY|PAY|WIN|LOSE|HIDE)\b)/gi, "TO")
    .replace(/\b([A-Z]{3,})(\d+)\b/g, "$1 $2")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const NORMAL_PUNCT = /[.,!?…'"\-~:;()[\]{}、。！？「」『』・〜（）【】]/g;
const GARBAGE_SYMBOLS = /[\\/|_=<>§¥¢£¤¦¨©ª«¬®¯°±²³µ¶·¹º»¼½¾×÷^`*@#]/g;
const EDGE_GARBAGE = /^[\\/|_=<>§¥¢£¤¦¨©ª«¬®¯°±²³µ¶·¹º»¼½¾×÷^`*@#]+|[\\/|_=<>§¥¢£¤¦¨©ª«¬®¯°±²³µ¶·¹º»¼½¾×÷^`*@#]+$/g;
const VALID_SHORT_WORDS = new Set([
  "a", "i", "no", "oh", "ah", "ha", "hi", "ok", "go", "so", "eh", "uh", "mm", "hm",
  "my", "me", "we", "he", "it", "is", "do", "to", "up", "in", "on", "of", "or",
  "by", "if", "at", "us", "ya", "yo", "aw", "ow", "ew", "ma", "pa", "di", "ke",
]);

// Pure onomatopoeia skipped everywhere (even if enclosed in a small bubble/circle).
const PURE_SFX_WORDS = new Set([
  "whumf", "whump", "whume", "thump", "thud", "fwoosh", "whoosh", "woosh", "swoosh",
  "clatter", "rustle", "rattle", "rumble", "slurp", "gobble", "munch", "chomp", "badump", "ba-dump",
  "doki", "fwip", "fwish", "shing", "krrk", "krak", "klang", "kling", "bzz", "zzz", "zzt",
  "shh", "psst", "pfft", "hmph", "tsk", "splat", "splash", "squish", "squelch", "boing", "bonk",
  "doink", "thwack", "whack", "sizzle", "creak", "clack", "clank", "clang", "vroom", "broom", "skid",
  "screech", "squeak", "squeal", "plop", "splosh", "bloop", "glug", "whir", "grr",
  "beep", "beeps", "boop", "ding", "dong", "buzz", "click", "crack", "crash", "crunch",
  "bam", "bang", "boom", "pow", "wham", "slam", "smack", "slap", "snap", "gasp", "sigh",
  "swish", "drip", "bark", "woof", "meow", "chirp", "tweet", "honk", "hum", "hiss", "fizz",
  "tick", "tock", "snore", "hic", "burp", "shudder", "flick",
]);

// Action/sound labels skipped when floating outside a compact speech bubble (panel bg / margin).
const PANEL_SFX_WORDS = new Set([
  ...PURE_SFX_WORDS,
  "bam", "bang", "boom", "pow", "wham", "slam", "smack", "slap", "snap", "crack",
  "crash", "crunch", "click", "rattle", "swish", "zoom", "dash", "slide", "splash",
  "drip", "gulp", "chew", "sip", "puff", "huff", "pant", "gasp", "sigh", "sob",
  "sniff", "sniffle", "cough", "sneeze", "yawn", "hic", "burp", "groan", "moan",
  "growl", "rumble", "grumble", "mumble", "mutter", "whisper", "giggle", "chuckle",
  "snicker", "cackle", "stare", "glare", "glance", "peek", "blink", "flinch",
  "shiver", "tremble", "twitch", "jolt", "wince", "blush", "fret", "fidget",
  "sweat", "nod", "shake", "poke", "tap", "pat", "grab", "grip", "clench",
  "squeeze", "tug", "yank", "pull", "push", "shove", "step", "stomp", "shuffle",
  "tiptoe", "ring", "beep", "buzz", "ding", "dong", "tick", "tock", "chirp",
  "tweet", "meow", "woof", "bark", "honk", "scrape", "scratch", "rip", "tear",
  "zip", "pop", "fizz", "hiss", "throb", "hum", "flutter", "flap",
]);

function normalizeSfxToken(tok) {
  return tok.toLowerCase().replace(/(.)\1{2,}$/g, "$1$1");
}

export function isLikelySfx(text, isOpenPanel) {
  if (/^\s*sfx\s*[:\-]/i.test(text)) return true;
  if (CJK.test(text)) return false;
  const tokens = text.match(/[A-Za-z-]+/g) || [];
  if (!tokens.length) return false;
  const norm = tokens.map(normalizeSfxToken);
  const dict = isOpenPanel ? PANEL_SFX_WORDS : PURE_SFX_WORDS;
  if (tokens.length <= 2 && norm.every((t) => dict.has(t) || dict.has(t.replace(/(.)\1+$/g, "$1")))) {
    return true;
  }
  // Open-panel single ALL-CAPS word with no sentence punctuation is almost always an SFX (e.g. "FRET", "WHUMF").
  if (isOpenPanel && tokens.length === 1 && !/[.!?…]/.test(text) && text === text.toUpperCase()) {
    return true;
  }
  // Open-panel mixed katakana/artwork noise next to an English SFX (e.g. "O 4 PAN AT WHUME").
  if (isOpenPanel && norm.some((t) => PURE_SFX_WORDS.has(t))) {
    return true;
  }
  return false;
}

// Strip artwork-induced OCR noise lines/tokens (e.g. "\ \ | | / / _ ->4") before text joining and box tightening.
// Also preserves clean comic-font words (e.g. "WON'T", "COULDN'T.", "DO~") inside enclosed bubbles even when
// Tesseract LSTM reports low confidence on apostrophes or tildes.
export function sanitizeClusterWords(words, isMargin = false) {
  const lineMap = new Map();
  for (const w of words) {
    const list = lineMap.get(w.line);
    if (list) list.push(w);
    else lineMap.set(w.line, [w]);
  }

  // Check if this enclosed bubble contains at least one strong English word so standalone
  // italic capital "I" misread by Tesseract as "|" or "/" can be recovered instead of dropped.
  const hasStrongLatinWord =
    !isMargin &&
    words.some((w) => {
      const m = w.text.match(/[A-Za-z]/g) || [];
      return m.length >= 3 && w.confidence >= 55;
    });

  let totalRaw = 0;
  let totalGarbage = 0;
  const cleanWords = [];

  for (const rawLine of lineMap.values()) {
    let lineGarbage = 0;
    const kept = [];
    for (let wi = 0; wi < rawLine.length; wi++) {
      const w = rawLine[wi];
      totalRaw += 1;
      // Repair italic capital "I" misread as standalone "|" or "/" inside enclosed English bubbles,
      // but never convert a trailing "|" at the right edge of a multi-word line (curved bubble border).
      const isTrailingEdgeBar = rawLine.length >= 2 && wi === rawLine.length - 1;
      if (hasStrongLatinWord && /^[|/]$/.test(w.text) && w.confidence >= 30 && !isTrailingEdgeBar) {
        kept.push({ ...w, text: "I", confidence: Math.max(w.confidence, 65) });
        continue;
      }
      // Repair italic-Y misread as "»" inside English words (e.g. "DA»." -> "DAY.").
      const normalizedText = w.text.replace(/([A-Za-z])»/g, (_, ch) =>
        ch === ch.toLowerCase() ? `${ch}y` : `${ch}Y`,
      );
      const gMatches = normalizedText.match(GARBAGE_SYMBOLS) || [];
      const lMatches = normalizedText.match(LETTER_OR_CJK) || [];
      const isGarbage =
        gMatches.length > 0 && (lMatches.length === 0 || gMatches.length / normalizedText.length >= 0.35);
      if (isGarbage) {
        totalGarbage += 1;
        lineGarbage += 1;
        continue;
      }
      const trimmed = normalizedText.replace(EDGE_GARBAGE, "").trim();
      if (!trimmed) {
        totalGarbage += 1;
        lineGarbage += 1;
        continue;
      }
      const trimmedLetters = trimmed.match(LETTER_OR_CJK) || [];
      const trimmedNoPunct = trimmed.replace(NORMAL_PUNCT, "");
      const letterRatio = trimmedNoPunct.length ? trimmedLetters.length / trimmedNoPunct.length : 0;

      // Filter low-confidence words unless they are genuine letter-rich words inside an enclosed bubble.
      if (w.confidence < MIN_OCR_CONFIDENCE) {
        const allowLowConfComicWord =
          !isMargin &&
          !CJK.test(trimmed) &&
          ((trimmedLetters.length >= 3 && letterRatio >= 0.72 && (w.confidence >= 28 || /['’”\-~]/.test(trimmed))) ||
            (trimmedLetters.length >= 2 && /['’”~]/.test(trimmed) && w.confidence >= 20 && letterRatio >= 0.72));
        if (!allowLowConfComicWord) {
          totalGarbage += 1;
          lineGarbage += 1;
          continue;
        }
      }

      const isWeakStray =
        !CJK.test(trimmed) &&
        trimmedLetters.length <= 1 &&
        w.confidence < 72 &&
        !/^[IaA0-9]$/.test(trimmedNoPunct);
      if (isWeakStray) {
        totalGarbage += 1;
        lineGarbage += 1;
        continue;
      }
      kept.push(trimmed === w.text ? w : { ...w, text: trimmed });
    }

    const pollutedLine = lineGarbage >= 2 && lineGarbage / rawLine.length >= 0.45;
    if (pollutedLine) {
      // On heavily stroke-polluted lines, only keep strong real words (>= 3 letters, solid confidence).
      for (const w of kept) {
        const letters = w.text.match(LETTER_OR_CJK) || [];
        if (letters.length >= 3 && w.confidence >= 50) cleanWords.push(w);
      }
    } else {
      cleanWords.push(...kept);
    }
  }

  // Compute effective confidence: inside enclosed bubbles with at least one high-confidence word,
  // avoid penalizing clean alpha contractions/stylized words (e.g. "WON'T", "COULDN'T.") where LSTM outputs conf ~ 0..30.
  const maxConf = cleanWords.reduce((m, w) => Math.max(m, w.confidence), 0);
  const effectiveConfidence = cleanWords.length
    ? Math.round(
        cleanWords.reduce((sum, w) => {
          let c = w.confidence;
          if (!isMargin && maxConf >= 75 && c < 55) {
            const noPunct = w.text.replace(NORMAL_PUNCT, "");
            const letters = noPunct.match(LETTER_OR_CJK) || [];
            if (letters.length >= 3 && noPunct.length > 0 && letters.length / noPunct.length >= 0.85) {
              c = 55;
            }
          }
          return sum + c;
        }, 0) / cleanWords.length,
      )
    : 0;

  return {
    cleanWords,
    effectiveConfidence,
    rawNoiseRatio: totalRaw ? totalGarbage / totalRaw : 0,
  };
}

export function isPlausibleText(text, confidence, isMargin = false, style = "normal", rawNoiseRatio = 0) {
  const compact = text.replace(/\s+/g, "");
  if (!compact) return false;
  const letters = compact.match(LETTER_OR_CJK) || [];
  if (!letters.length) return false;
  if (rawNoiseRatio >= 0.62) return false;
  const isCjk = CJK.test(compact);
  // Reject low-confidence artwork/SFX hallucinations (e.g. "www", "hokpack", "Lokoth", "Sp LSH LS").
  // For CJK, 3+ Kanji/Kana characters already represent a full phrase/sentence, so allow confidence >= 58.
  if (isCjk) {
    const hasCjkPunct = /[!?…！？。・]/.test(compact);
    const minCjk = letters.length >= 3 ? 58 : !isMargin && hasCjkPunct ? 60 : 74;
    if (confidence < minCjk) return false;
  } else if (confidence < 72 && (isMargin || style === "halo" || letters.length <= 14)) {
    return false;
  }
  if (/^([a-zA-Z])\1{2,}$/.test(compact) && confidence < 82) return false;
  // Enclosed speech bubbles with an adjacent manga icon (e.g. anger vein next to "It's cold!!")
  // may have 1-2 noisy symbol tokens; allow when solid words remain with good confidence.
  if (rawNoiseRatio >= 0.42 && letters.length < 18) {
    const strongEnclosed = !isMargin && letters.length >= 6 && confidence >= 65 && rawNoiseRatio < 0.58;
    if (!strongEnclosed) return false;
  }
  const remGarbage = (compact.match(GARBAGE_SYMBOLS) || []).length;
  if (remGarbage / compact.length > 0.08) return false;
  let minConf = isMargin ? 68 : isCjk ? 55 : letters.length >= 6 && style === "normal" ? 52 : 60;
  if (isMargin && rawNoiseRatio > 0.2) minConf = Math.max(minConf, 72);
  if (style === "outlined") minConf = Math.max(minConf, isCjk ? 60 : letters.length <= 5 ? 84 : 72);
  if (confidence < minConf) return false;
  const withoutPunct = compact.replace(NORMAL_PUNCT, "");
  if (!withoutPunct.length || letters.length / withoutPunct.length < 0.72) return false;
  if (!isCjk) {
    // Keep contractions together (e.g. "CAN'T", "DON'T", "IT'S", "I'M") so apostrophe suffixes
    // like "'T", "'S", "'M", "'D" are never misclassified as stray single-letter OCR noise.
    const wordToks = text.match(/[A-Za-z\u00c0-\u024f]+(?:['’][A-Za-z\u00c0-\u024f]+)*/g) || [];
    // Reject single-token CamelCase gibberish hallucinated on empty bubble borders (e.g. "cYanmaYellowb").
    if (wordToks.length === 1 && wordToks[0].length >= 8 && (wordToks[0].match(/[a-z][A-Z]/g) || []).length >= 2) {
      return false;
    }
    // Reject clipped edge SFX fragments with leading dash and mixed case (e.g. "—OcK").
    if ((isMargin || style === "halo") && /^[-—–][A-Za-z]{2,4}$/.test(compact) && /[A-Z]/.test(compact) && /[a-z]/.test(compact)) {
      return false;
    }
    // Reject artwork/face hallucinations with unbalanced brackets or dashes on short strings (e.g. "n fer —)").
    if (letters.length < 10) {
      const openParens = (compact.match(/[(\[{]/g) || []).length;
      const closeParens = (compact.match(/[)\]}]/g) || []).length;
      if (openParens !== closeParens) return false;
      const hasInvalidSingleLetter = wordToks.some((tok) => tok.length === 1 && !/^[iaIA]$/.test(tok));
      if (hasInvalidSingleLetter && letters.length <= 6) return false;
    }
    // Reject single-letter artwork hallucinations (e.g. open mouth read as "Q"),
    // while allowing valid punctuated interjections ("I...", "A...") inside enclosed bubbles.
    if (letters.length <= 1) {
      const only = letters[0].toLowerCase();
      const minSingleConf = isMargin ? 88 : 55;
      if (!((only === "i" || only === "a") && /[!?….]/.test(compact) && confidence >= minSingleConf)) return false;
    }
    // Reject short gibberish on enclosed artwork (e.g. "OY :- NI" on belt/pants) unless every token is a real short word
    // or a valid short English contraction (e.g. "I'M...", "I'D", "IT'S", "HE'S").
    const SHORT_CONTRACTION = /^[A-Za-z]+['’](?:m|d|s|t|re|ve|ll)$/i;
    const hasRealWord = wordToks.some(
      (tok) => tok.replace(/['’]/g, "").length >= 3 || SHORT_CONTRACTION.test(tok),
    );
    if (!hasRealWord) {
      if (/[:;]/.test(text)) return false;
      if (!wordToks.length || !wordToks.every((tok) => VALID_SHORT_WORDS.has(tok.toLowerCase()))) return false;
      const minShortConf = isMargin ? 85 : /[.!?…]/.test(compact) ? 55 : 78;
      if (confidence < minShortConf) return false;
    }
  }
  if (isMargin && letters.length < 4 && confidence < 85) return false;
  return true;
}

export function tightenClusterToWords(cluster, words, pad, scale) {
  const goodWords = words.filter((w) => {
    const clean = w.text.replace(NORMAL_PUNCT, "");
    return Boolean(clean.match(LETTER_OR_CJK));
  });
  const active = goodWords.length ? goodWords : words;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const w of active) {
    const x0 = cluster.x + w.x / scale - pad;
    const y0 = cluster.y + w.y / scale - pad;
    const x1 = cluster.x + (w.x + w.width) / scale - pad;
    const y1 = cluster.y + (w.y + w.height) / scale - pad;
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x1 > maxX) maxX = x1;
    if (y1 > maxY) maxY = y1;
  }
  const margin = Math.max(4, Math.min(12, Math.round(cluster.medH * 0.4)));
  // Require blobs to stay contained inside the recognized word bounds (rather than merely
  // touching an edge) so adjacent face/lip/hand/SFX artwork blobs can never stretch tight.w/h.
  const keptBlobs = cluster.blobs.filter(
    (b) =>
      b.x >= minX - margin &&
      b.x + b.w <= maxX + margin &&
      b.y >= minY - margin &&
      b.y + b.h <= maxY + margin,
  );
  const wordX = Math.max(0, Math.round(minX));
  const wordY = Math.max(0, Math.round(minY));
  const wordMaxX = Math.max(wordX + 4, Math.round(maxX));
  const wordMaxY = Math.max(wordY + 4, Math.round(maxY));
  if (!keptBlobs.length) {
    return {
      ...cluster,
      x: wordX,
      y: wordY,
      w: Math.max(8, wordMaxX - wordX),
      h: Math.max(8, wordMaxY - wordY),
      blobs: [],
    };
  }
  const blobMinX = Math.min(...keptBlobs.map((b) => b.x));
  const blobMinY = Math.min(...keptBlobs.map((b) => b.y));
  const blobMaxX = Math.max(...keptBlobs.map((b) => b.x + b.w));
  const blobMaxY = Math.max(...keptBlobs.map((b) => b.y + b.h));
  // Never collapse inside the recognized OCR word bounds when glowing/halo/edge letters were missed
  // by connected-component blob extraction, while still staying strictly clamped within +/-4px of words
  // so adjacent face/hand/SFX blobs can never stretch the box.
  const fx = Math.max(0, Math.min(wordX, Math.max(Math.round(minX - 4), blobMinX)));
  const fy = Math.max(0, Math.min(wordY, Math.max(Math.round(minY - 4), blobMinY)));
  const fmaxX = Math.max(wordMaxX, Math.min(Math.round(maxX + 4), blobMaxX));
  const fmaxY = Math.max(wordMaxY, Math.min(Math.round(maxY + 4), blobMaxY));
  return {
    ...cluster,
    x: fx,
    y: fy,
    w: Math.max(4, fmaxX - fx),
    h: Math.max(4, fmaxY - fy),
    blobs: keptBlobs,
  };
}

export function overlapRatio(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const minArea = Math.min(a.width * a.height, b.width * b.height);
  return minArea > 0 ? inter / minArea : 0;
}

// Heuristic filter to skip non-dialogue wall posters, stickers, and clipped background signs
// (e.g. mixed giant title + tiny credit print on screentone posters, or clipped lowercase wall words).
export function isLikelyPosterOrSign(cluster, tight, text, confidence, style, isOpenPanel, rawNoiseRatio) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return true;
  if (CJK.test(trimmed)) return false;

  const words = trimmed.split(/\s+/).filter(Boolean);
  const alphaOnly = trimmed.replace(/[^A-Za-z]/g, "");

  // Clipped 1-word all-lowercase fragment (e.g. "ace" from a wall sign "Place" partially covered by hair).
  // Genuine English manga speech bubbles are uppercase or capitalized, except rare interjections.
  const COMMON_LOWER_INTERJECTIONS = /^(yes|no|oh|ah|ok|uh|hm|hmm|hey|why|who|huh|wow|ugh|tsk|oof|heh|eh|um|ow|ya|yo|ha|hi|me|my|so|do|go|up|in|on|it|is|if|or|to|we|he|be|by|at|as|an|of|no\.|oh\.|ok\.|hm\.)$/;
  if (
    words.length === 1 &&
    alphaOnly.length >= 2 &&
    alphaOnly.length <= 5 &&
    trimmed === trimmed.toLowerCase() &&
    !COMMON_LOWER_INTERJECTIONS.test(alphaOnly) &&
    (isOpenPanel || style === "halo" || (tight.w <= 65 && tight.h <= 65))
  ) {
    return true;
  }

  // Only inspect non-enclosed / halo / screentone surfaces for poster signatures.
  if (style !== "halo" && !isOpenPanel) return false;

  // Measure glyph height spread inside the cluster: wall posters mix large display titles with
  // tiny credits/subtitles, whereas manga narration uses a uniform font height.
  const heights = (tight.blobs || [])
    .filter((b) => b.h >= 4 && b.w >= 2)
    .map((b) => b.h)
    .sort((a, b) => a - b);
  let heightSpread = 1;
  if (heights.length >= 6) {
    const p25 = Math.max(1, heights[Math.floor(heights.length * 0.25)]);
    const p90 = heights[Math.min(heights.length - 1, Math.floor(heights.length * 0.9))];
    heightSpread = p90 / p25;
  }

  // Shaded/screentone poster with mixed display + tiny credit text and degraded OCR confidence.
  if (style === "halo" && heightSpread >= 2.05 && confidence < 89) return true;
  // Hand-drawn/noisy poster text over illustrations (e.g. mascot + promo copy, low conf or noisy).
  if (style === "halo" && confidence < 85 && (rawNoiseRatio >= 0.12 || /\d{3,}/.test(trimmed) || words.length >= 4)) {
    return true;
  }
  return false;
}
