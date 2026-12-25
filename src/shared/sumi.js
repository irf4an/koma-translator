// The assets share three source colors. Isolate lavender, pink and teal
// independently so the theme can tint the body, hat and props without tinting ink.
function paletteFilter(id, body, prop) {
  const bodyMask = prop ? "0 -7 7 0 -.78" : "0 -10 10 0 -1.12";
  const tintProp = prop ? `
    <feColorMatrix in="SourceGraphic" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  -5 5 0 0 -.5" result="prop"/>
    <feFlood flood-color="${prop}"/>
    <feComposite in2="prop" operator="in"/>
    <feComposite in2="tintedHat" operator="atop"/>` : "";
  return `<filter id="${id}" color-interpolation-filters="sRGB">
    <feColorMatrix in="SourceGraphic" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  ${bodyMask}" result="body"/>
    <feFlood flood-color="${body}"/>
    <feComposite in2="body" operator="in"/>
    <feComposite in2="SourceGraphic" operator="atop" result="tintedBody"/>
    <feColorMatrix in="SourceGraphic" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  7 -8 1 0 -1.82" result="hat"/>
    <feFlood flood-color="var(--mt-ui-secondary)"/>
    <feComposite in2="hat" operator="in"/>
    <feComposite in2="tintedBody" operator="atop" result="tintedHat"/>
    ${tintProp}
  </filter>`;
}

// Keep filter definitions inside the themed drawer, including its shadow root.
export function createDrawerSumi(pose) {
  const sidebar = pose === "sidebar";
  const asset = sidebar ? "img/sumi-tools.webp" : "img/sumi-batch.webp";
  const filterId = "mt-sumi-" + pose;
  const frame = document.createElement("div");
  frame.className = filterId + "-art";
  frame.setAttribute("aria-hidden", "true");
  const src = chrome.runtime?.getURL?.(asset) ?? "/" + asset;
  // The right half of the tools sprite is the waving pose.
  frame.innerHTML = `<svg viewBox="${sidebar ? "1 0 1 1" : "0 0 1469 1071"}" style="display:block;width:100%;height:auto;overflow:hidden">
    <defs>${paletteFilter(filterId, "var(--sumi-contrast)")}</defs>
    <image href="${src}" width="${sidebar ? 2 : 1469}" height="${sidebar ? 1 : 1071}" filter="url(#${filterId})"/>
  </svg>`;
  return frame;
}

export function createSumi(pose) {
  if (!document.getElementById("sumi-palette")) {
    const defs = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    defs.id = "sumi-palette";
    defs.setAttribute("aria-hidden", "true");
    defs.style.cssText = "position:absolute;width:0;height:0";
    defs.innerHTML = `<defs>
      ${paletteFilter("sumi-main", "var(--sumi-body)", "var(--mt-ui-highlight)")}
      ${paletteFilter("sumi-contrast", "var(--sumi-contrast)", "#fff6df")}
    </defs>`;
    document.body.append(defs);
  }
  const frame = document.createElement("span");
  frame.className = "sumi sumi-" + pose;
  frame.setAttribute("aria-hidden", "true");
  const image = new Image();
  image.alt = "";
  image.decoding = "async";
  const asset = pose === "scan" || pose === "sidebar" ? "tools" : pose;
  image.src = "../../img/sumi-" + asset + ".webp";
  frame.append(image);
  return frame;
}
