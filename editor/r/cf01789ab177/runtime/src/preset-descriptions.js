// Shared by the photo and video pickers. Descriptions identify the visible look.
const descriptions = Object.freeze({
  "raster-bloom": "Curved screen cells and camera moiré.",
  "worn-tape": "Horizontal ripples and faint color bands along the right edge.",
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

// Both editors share the compact list and its disclosure on small screens.
export function createPresetPicker(looks, onSelect) {
  const list = document.getElementById("presets");
  const toggle = document.getElementById("preset-toggle");
  const current = document.getElementById("current-preset");
  const buttons = new Map();
  const collapse = () => toggle.setAttribute("aria-expanded", "false");
  toggle.addEventListener("click", () => {
    const expand = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(expand));
    if (expand) toggle.scrollIntoView({ block: "start" });
  });
  list.addEventListener("keydown", event => {
    if (event.key === "Escape" && toggle.getClientRects().length) {
      event.preventDefault();
      collapse();
      toggle.focus();
    }
  });
  for (const mode of document.querySelectorAll(".recipe-modes button")) {
    mode.addEventListener("click", collapse);
  }

  for (const preset of [{ id: "original", name: "No effects" }, ...looks]) {
    const button = document.createElement("button");
    button.className = "preset";
    button.dataset.preset = preset.id;
    const name = document.createElement("span");
    name.textContent = preset.name;
    const description = document.createElement("small");
    description.hidden = true;
    description.id = "description-" + preset.id;
    description.textContent = presetDescription(preset);
    button.setAttribute("aria-describedby", description.id);
    button.title = description.textContent;
    button.append(name, description);
    button.addEventListener("click", () => onSelect(preset));
    buttons.set(preset.id, button);
    list.append(button);
  }

  return (selected, disabled) => {
    const label = buttons.get(selected)?.firstElementChild.textContent ?? "";
    if (current.textContent !== label) current.textContent = label;
    for (const [id, button] of buttons) {
      button.setAttribute("aria-pressed", String(id === selected));
      button.disabled = disabled;
    }
  };
}
