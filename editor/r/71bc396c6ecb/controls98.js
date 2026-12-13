(() => {
  // Both original UIs rewrite the direction text on refresh (also after import and rotation).
  // Keep the text as the source of truth, so keyboard and pointer input follow the same path.
  const button = document.getElementById("axis");
  if (!button) return;
  function showDirection() {
    const value = button.textContent.trim();
    if (value !== "Horizontal" && value !== "Vertical") return;
    if (button.dataset.direction === value) return;
    button.dataset.direction = value;
    button.setAttribute("aria-label", button.dataset.caption + ", " + value.toLowerCase());
    button.title = value + ". Switch to " + (value === "Horizontal" ? "vertical" : "horizontal");
  }
  showDirection();
  new MutationObserver(showDirection).observe(button, { childList: true });
})();
