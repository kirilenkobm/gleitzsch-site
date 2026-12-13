// iPadOS can request desktop pages with a Macintosh user agent.
export function usesFrameSaveDialog({ userAgent, maxTouchPoints }) {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

function shareablePng(blob, name) {
  if (!navigator.share || !navigator.canShare) return null;
  try {
    const files = [new File([blob], name, { type: blob.type })];
    return navigator.canShare({ files }) ? { files } : null;
  } catch {
    return null;
  }
}

// Keep the signed, frozen frame available even if encoding outlasts the
// original tap. Only an explicit second tap can open the system share sheet.
export async function showFrameSaveDialog({ blob, name, downloadUrl }) {
  const dialog = document.getElementById("save-frame-dialog");
  const preview = document.getElementById("save-frame-preview");
  const hint = document.getElementById("save-frame-hint");
  const share = document.getElementById("share-frame");
  const link = document.getElementById("download-frame");
  const payload = shareablePng(blob, name);
  const fallback = "Touch and hold the image to save it to Photos, or download the PNG to Files.";
  const events = new AbortController();
  const { signal } = events;
  const previewUrl = URL.createObjectURL(blob);
  let requested = false;
  try {
    preview.src = previewUrl;
    hint.textContent = payload ? "Tap Share and choose Save Image or Save to Files. You can also touch and hold the image." : fallback;
    share.hidden = !payload;
    share.disabled = false;
    if (payload) share.addEventListener("click", async () => {
      share.disabled = true;
      try {
        await navigator.share(payload);
        requested = true;
      } catch (error) {
        if (!signal.aborted && error.name !== "AbortError") hint.textContent = "Sharing is unavailable. " + fallback;
      } finally {
        if (!signal.aborted) share.disabled = false;
      }
    }, { signal });

    link.download = name;
    link.href = "#save-frame-preview";
    link.addEventListener("click", (event) => {
      try {
        // Start the 30-second download lifetime on tap, even for a slow choice.
        link.href = downloadUrl(blob);
        requested = true;
        hint.textContent = "Check Downloads in Files for the PNG.";
      } catch {
        event.preventDefault();
        hint.textContent = "Download unavailable. Touch and hold the image to save it.";
      }
    }, { signal });
    document.getElementById("close-save-frame").addEventListener("click", () => dialog.close(), { signal });
    dialog.showModal();
    await new Promise(resolve => {
      dialog.addEventListener("close", resolve, { signal });
      window.addEventListener("pagehide", resolve, { signal });
    });
    return requested;
  } finally {
    events.abort();
    dialog.close();
    preview.removeAttribute("src");
    link.removeAttribute("href");
    link.removeAttribute("download");
    URL.revokeObjectURL(previewUrl);
  }
}
