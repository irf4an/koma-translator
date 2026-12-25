// A wide but short window still needs the compact controls for list space.
export const DESKTOP_DRAWER = "(min-width: 1500px) and (min-height: 800px)";

// Shared by the chapter results and comic sites, in separate style roots.
export const DRAWER_SIZE_CSS = `
  width: min(clamp(304px, 25vw, 340px), 100vw - 36px);
  max-height: min(740px, 88dvh);
  @media ${DESKTOP_DRAWER} {
    width: clamp(360px, 20vw, 380px);
    max-height: min(900px, 88dvh);
  }
`;
