// iPadOS can request desktop pages with a Macintosh user agent. Keep ordinary
// downloads on Android and other browsers even when they also support sharing.
export function prefersFrameShare({ userAgent, maxTouchPoints }, supportsDownload) {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
    || (maxTouchPoints > 0 && !supportsDownload);
}

export const ShareResult = Object.freeze({
  SENT: "sent", CANCELLED: "cancelled", UNAVAILABLE: "unavailable", BLOCKED: "blocked",
});

export async function sharePng({ blob, name }, browser = navigator) {
  try {
    if (!browser.share || !browser.canShare) return ShareResult.UNAVAILABLE;
    const payload = { files: [new File([blob], name, { type: blob.type })] };
    if (!browser.canShare(payload)) return ShareResult.UNAVAILABLE;
    await browser.share(payload);
    return ShareResult.SENT;
  } catch (error) {
    return error?.name === "AbortError" ? ShareResult.CANCELLED : ShareResult.BLOCKED;
  }
}
