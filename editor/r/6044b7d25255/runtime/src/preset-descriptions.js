// Shared by the photo and video pickers. Descriptions identify the visible look.
const descriptions = Object.freeze({
  "raster-bloom": "Curved screen cells and camera moiré.",
  original: "Keep exposure and text.",
  rainbow: "Color fringes and shifting signal.",
  "broken-tv": "Tape drift and afterglow.",
  oldTV: "Rolling lines and fading phosphors.",
  crosscolor: "Color damage and tearing.",
  echoChamber: "Repeating spectral echoes.",
  "soft-tape": "Soft color trails and glowing lights.",
  phosphor: "Broken contours, glowing cells and textured shadows.",
  "phosphor-xl": "Subtle contours and larger glowing cells.",
  "forgotten-game": "Muted pixel colors and broad CRT scan lines.",
  pixelate: "Palette colors and structured pixels.",
  eclipse: "Split colors and bright halos.",
  "signal-crash": "Color faults and torn fragments.",
  "neon-hold": "Neon blocks and long trails.",
});

export function presetDescription(preset) {
  return descriptions[preset.id] ?? "";
}
