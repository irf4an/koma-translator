// Host-level support only. Actual scheduling also needs an eligible chapter,
// the user's consent and, for list adapters, a verified visit to this series.
const lists = new Map([
  ["v8.kiryuu.to", "kiryuu"],
  ["mangakatana.com", "katana"],
  ["manga-oni.com", "oni"],
]);
export const listAdapter = host => lists.get(host);

export function monitoringSupport(host) {
  if (lists.has(host) || /^(www\.)?webtoons\.com$/.test(host)) return "automatic";
  if (host === "manhuaplus.com") return "neighbor";
  if (["mangafire.to", "weebcentral.com", "aquamanga.io", "w1.fireforcemanga.org"].includes(host.replace(/^www\./, "")))
    return "visit";
  return "unknown";
}
