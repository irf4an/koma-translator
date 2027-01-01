import assert from "node:assert/strict";
import {
  classifyPageUrl,
  isDecorativeHref,
  isCardOrChromeMeta,
  isReaderContainerMeta,
  filterCardGridItems,
  isStrongReaderRect,
  hasVerticalComicStrip,
} from "../src/content/chapter-gate.js";

// Layer 1: Explicit non-reader URLs (homepages, browse/filter, title info pages).
const nonReaderUrls = [
  "https://comic.naver.com/webtoon/list?titleId=641253",
  "https://comic.naver.com/webtoon/detail?titleId=641253",
  "https://comic.naver.com/webtoon/detail?titleId=641253&no=abc",
  "https://example.org/webtoon/detail?titleId=641253&no=632",
  "https://mangafire.to/",
  "https://mangafire.to/home",
  "https://mangafire.to/title/70oj-ran-and-the-gray-world",
  "https://mangafire.to/filter?keyword=ran",
  "https://mangafire.to/newest",
  "https://mangadex.org/",
  "https://mangadex.org/titles",
  "https://mangadex.org/title/a96676e5-8ae2-425e-b549-7f15dd34a6d8/komi-san",
  "https://mangaplus.shueisha.co.jp/updates",
  "https://mangaplus.shueisha.co.jp/titles/100234",
  "https://toonkotsu.com/",
  "https://toonkotsu.com/manga/hirayasumi/",
  "https://asuracomic.net/series/solo-leveling-1234",
  "https://www.webtoons.com/en/action/omniscient-reader/list?title_no=2154",
  "https://komiku.id/manga/one-piece/",
  "https://comick.io/comic/hirayasumi",
  "https://bato.to/series/12345",
];

for (const url of nonReaderUrls) {
  assert.equal(classifyPageUrl(url), "non_reader", `Expected non_reader for ${url}`);
}

// Layer 1: Explicit reader / chapter URLs.
const readerUrls = [
  "https://rawkuma.net/series/zeikin-de-katta-hon/chapter/1",
  "https://comic.naver.com/webtoon/detail?titleId=641253&no=632&week=fri",
  "https://m.comic.naver.com/webtoon/detail?no=632&titleId=641253",
  "https://mangafire.to/read/ran-and-the-gray-world.70oj/en/chapter-1",
  "https://mangafire.to/title/kmlp4-legend-of-the-harem-hero/chapter/j43kx16",
  "https://mangadex.org/chapter/12345678-abcd-1234-abcd-1234567890ab",
  "https://mangaplus.shueisha.co.jp/viewer/1031227",
  "https://toonkotsu.com/manga/hirayasumi/chapter-21/",
  "https://asuracomic.net/series/solo-leveling-1234/chapter/10",
  "https://www.webtoons.com/en/action/omniscient-reader/episode-1/viewer?title_no=2154&episode_no=1",
  "https://komiku.id/one-piece-chapter-1100/",
  "https://komiku.id/ch/one-piece-chapter-1100/",
  "https://bato.to/chapter/98765",
  "https://bato.to/title/12345-some-manga/98765-ch_12",
  "https://comick.io/comic/hirayasumi/xyz123-chapter-1-en",
  "https://nhentai.net/g/123456/1/",
  "https://custom-site.example/view?chapter_id=42",
  "file:///C:/Users/Admin/Downloads/chapter.html",
];

for (const url of readerUrls) {
  assert.equal(classifyPageUrl(url), "reader", `Expected reader for ${url}`);
}

// Layer 1: Unknown / local test URLs fall through to Layer 2/3.
assert.equal(classifyPageUrl("http://localhost:8787/tests/fixture/harness.html"), "unknown");
assert.equal(classifyPageUrl("https://custom-raw-site.example/post/12345"), "unknown");

// Layer 2: Decorative href & metadata checks.
assert.equal(isDecorativeHref("/title/70oj-ran-and-the-gray-world", "https://mangafire.to"), true);
assert.equal(isDecorativeHref("https://ads.example.com/click", "https://mangafire.to"), true);
assert.equal(isDecorativeHref("/g/123456/2/", "https://nhentai.net"), false);
assert.equal(isCardOrChromeMeta("manga-card poster-img"), true);
assert.equal(isCardOrChromeMeta("hero-backdrop"), true);
assert.equal(isCardOrChromeMeta("page-image"), false);
assert.equal(isReaderContainerMeta("reading-content chapter-pages"), true);
assert.equal(isReaderContainerMeta("popular-grid"), false);

// Layer 2: Multi-column cover grid filtering drops 6-card homepage row but preserves 1-col & 2-page spreads.
const homepageCards = Array.from({ length: 6 }, (_, i) => ({
  id: `card-${i}`,
  top: 240 + (i % 2) * 4,
  left: 40 + i * 200,
  width: 185,
  height: 265,
}));
assert.equal(filterCardGridItems(homepageCards, 1280).length, 0);

const twoPageSpread = [
  { id: "left-page", top: 100, left: 120, width: 500, height: 720 },
  { id: "right-page", top: 100, left: 640, width: 500, height: 720 },
];
assert.equal(filterCardGridItems(twoPageSpread, 1280).length, 2);

const verticalMangaPages = [
  { id: "p1", top: 0, left: 240, width: 800, height: 1150 },
  { id: "p2", top: 1160, left: 240, width: 800, height: 1150 },
  { id: "p3", top: 2320, left: 240, width: 800, height: 1150 },
];
assert.equal(filterCardGridItems(verticalMangaPages, 1280).length, 3);

// Layer 3: Strong reader rect & vertical strip detection on unknown URLs.
assert.equal(isStrongReaderRect({ width: 185, height: 265 }, 1280), false);
assert.equal(isStrongReaderRect({ width: 760, height: 1100 }, 1280), true);
assert.equal(isStrongReaderRect({ width: 500, height: 700 }, 1280, { isCanvas: true }), true);
assert.equal(
  hasVerticalComicStrip(
    [
      { top: 0, left: 300, width: 680, height: 220 },
      { top: 220, left: 300, width: 680, height: 220 },
    ],
    1280,
  ),
  true,
);
assert.equal(
  hasVerticalComicStrip(
    [
      { top: 0, left: 40, width: 185, height: 260 },
      { top: 300, left: 40, width: 185, height: 260 },
    ],
    1280,
  ),
  false,
);

console.log("PASS chapter-gate unit tests (all URL, grid, and structural checks)");
