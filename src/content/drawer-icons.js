const SVG_NS = "http://www.w3.org/2000/svg";
const ICON_PATH = {
  chevron: ["M4 6l4 4 4-4"],
  check: ["M3.5 8.5 L6.5 11.5 L12.5 4.5"],
  translated: ["M1 3H9M5 1V3M3 6Q4 9 8 11M8 3Q7 9 2 11M8 14L11 6L15 14M10 11H13"],
  original: ["M8 4Q5 2 1 3V13Q5 12 8 14Q11 12 15 13V3Q11 2 8 4V14"],
  download: ["M8 2.5 V10.5", "M5 7.5 L8 10.5 L11 7.5", "M3 13 H13"],
  refresh: ["M13 8 A5 5 0 1 1 11.4 4.4", "M13 2.5 V5.5 H10"],
  library: ["M3 3.5 H7.2 A1.8 1.8 0 0 1 9 5.3 V12.8 H3 Z", "M13 3.5 H10.2 A1.8 1.8 0 0 0 9 4.9 V12.8 H13 Z"],
};

export function drawerIcon(name, size = 17) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", size <= 12 ? "2.2" : "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.style.display = "block";
  svg.style.flex = "none";
  for (const d of ICON_PATH[name]) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}
