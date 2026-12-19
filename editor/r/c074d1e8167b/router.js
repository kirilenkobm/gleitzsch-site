import { openPhoto } from "./runtime/src/import.js";
import { MediaKind, MediaMessage, classifyMediaFile } from "./media-policy.js";

const RouterPhase = Object.freeze({
  STARTING: "starting", READY: "ready", VALIDATING: "validating",
  SWITCHING: "switching", OPENING: "opening", ERROR: "error",
});
const routes = Object.freeze({ [MediaKind.PHOTO]: "./photo.html", [MediaKind.VIDEO]: "./video.html" });
const frame = document.getElementById("editor-frame");
const input = document.getElementById("media-file");
const status = document.getElementById("router-status");
const feedback = document.getElementById("router-feedback");
const fallbackOpen = document.getElementById("router-open");
if (!frame || !input) throw new Error("The common media editor could not start.");

let media = MediaKind.PHOTO;
let phase = RouterPhase.STARTING;
let ready = false;
let disposed = false;
let serial = 0;
let queued = null;
let pending = null;
let validating = false;
let frameTimer = null;
let sourceVersion = null;
let editorBusy = false;

function diagnostics() {
  return Object.freeze({ media, phase, ready,
    busy: editorBusy || validating || queued !== null || pending !== null
      || [RouterPhase.STARTING, RouterPhase.SWITCHING, RouterPhase.OPENING].includes(phase),
    pendingKind: pending?.media ?? null, sourceVersion,
    editorBusy, validationActive: validating, validationQueued: queued !== null,
    hasPendingFile: pending !== null, serial });
}

function showStatus(message = "", error = false) {
  if (feedback) feedback.hidden = !message;
  if (status) {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle("error", error);
    status.setAttribute("role", error ? "alert" : "status");
  }
  if (fallbackOpen) fallbackOpen.hidden = !error;
}

function setPhase(value) {
  phase = value;
  frame.setAttribute("aria-busy", String([RouterPhase.STARTING, RouterPhase.SWITCHING, RouterPhase.OPENING].includes(value)));
  updateAvailability();
}

function operationBusy() {
  return editorBusy || phase === RouterPhase.OPENING;
}

function updateAvailability() {
  input.disabled = disposed || operationBusy();
  if (fallbackOpen) fallbackOpen.disabled = disposed || operationBusy();
}

function showBusy() {
  showStatus("Finish the current import, save or export before opening another file.", true);
}

function openPicker() {
  if (disposed) return;
  if (operationBusy()) { showBusy(); return; }
  input.click();
}

function deliverPending() {
  if (!ready || !pending || pending.id !== serial || pending.media !== media || disposed || operationBusy()) return;
  const selection = pending;
  pending = null;
  setPhase(RouterPhase.OPENING);
  showStatus("Opening file…");
  frame.contentWindow.postMessage({ kind: MediaMessage.OPEN, media,
    file: selection.file, photo: selection.photo, requestId: selection.id },
    location.origin, selection.photo ? [selection.photo.pixels.buffer] : []);
}

function armFrameTimeout() {
  clearTimeout(frameTimer);
  frameTimer = setTimeout(() => {
    if (ready || disposed) return;
    pending = null;
    setPhase(RouterPhase.ERROR);
    showStatus("The editor took too long to start. Reload this page or open another file.", true);
  }, 75000);
}

function activate(selection) {
  pending = selection;
  if (selection.media === media && ready) {
    deliverPending();
    return;
  }
  media = selection.media;
  editorBusy = false;
  ready = false;
  setPhase(RouterPhase.SWITCHING);
  frame.dataset.media = media;
  showStatus("Opening editor…");
  frame.contentWindow.location.replace(new URL(routes[media], document.baseURI).href);
  armFrameTimeout();
}

async function preflight(selection) {
  const isCurrent = () => !disposed && selection.id === serial;
  const family = await classifyMediaFile(selection.file);
  if (!isCurrent()) return null;
  if (family === MediaKind.PHOTO) {
    // Validate before replacing a playing video. Transfer the reduced pixels
    // to the photo pane so large HEIC grids are decoded only once.
    const photo = await openPhoto(selection.file, isCurrent);
    if (!photo || !isCurrent()) return null;
    return Object.freeze({ ...selection, photo, media: family });
  }
  const { inspectClip } = await import("./export.js");
  // Duration, byte size, video track and decoding support are checked before
  // navigation, so e.g. a 601-second file preserves the current photo.
  await inspectClip(selection.file);
  if (!isCurrent()) return null;
  return Object.freeze({ ...selection, media: family });
}

async function drain() {
  if (validating || disposed) return;
  validating = true;
  try {
    while (queued && !disposed) {
      const selection = queued;
      queued = null;
      try {
        const checked = await preflight(selection);
        if (checked && checked.id === serial && !disposed) {
          if (operationBusy()) {
            if (phase !== RouterPhase.OPENING) setPhase(RouterPhase.READY);
            showBusy();
          } else activate(checked);
        }
      } catch (error) {
        if (selection.id !== serial || disposed) continue;
        pending = null;
        setPhase(RouterPhase.ERROR);
        showStatus(error.message || "This file could not be opened.", true);
      }
    }
  } finally {
    validating = false;
    if (queued && !disposed) void drain();
  }
}

function routeFile(file) {
  if (!file || disposed) return;
  if (operationBusy()) { showBusy(); return; }
  const request = Object.freeze({ id: ++serial, file });
  queued = request;
  pending = null;
  setPhase(RouterPhase.VALIDATING);
  showStatus("Checking file…");
  void drain();
}

input.addEventListener("change", () => {
  const file = input.files[0];
  input.value = "";
  routeFile(file);
});
fallbackOpen?.addEventListener("click", openPicker);
for (const type of ["dragenter", "dragover"]) document.addEventListener(type, event => event.preventDefault());
document.addEventListener("drop", event => {
  event.preventDefault();
  routeFile(event.dataTransfer?.files[0]);
});

window.addEventListener("message", event => {
  if (disposed || event.origin !== location.origin || event.source !== frame.contentWindow) return;
  const message = event.data;
  if (!message || typeof message !== "object" || message.media && message.media !== media) return;
  if (message.kind === MediaMessage.STATE) {
    if (message.media !== media) return;
    editorBusy = message.busy === true;
    if (typeof message.ready === "boolean") ready = message.ready;
    if (ready) {
      clearTimeout(frameTimer);
      if (!pending && !validating && !queued && [RouterPhase.STARTING, RouterPhase.SWITCHING].includes(phase)) {
        setPhase(RouterPhase.READY);
      }
    }
    updateAvailability();
    if (ready && !operationBusy()) deliverPending();
  } else if (message.kind === MediaMessage.READY) {
    if (message.media !== media) return;
    clearTimeout(frameTimer);
    ready = true;
    sourceVersion = typeof message.version === "string" ? message.version : sourceVersion;
    if (!validating && !queued && [RouterPhase.STARTING, RouterPhase.SWITCHING].includes(phase)) {
      setPhase(RouterPhase.READY);
      showStatus();
    }
    deliverPending();
  } else if (message.kind === MediaMessage.REQUEST_OPEN) {
    openPicker();
  } else if (message.kind === MediaMessage.DROP) {
    routeFile(message.file);
  } else if (message.kind === MediaMessage.OPENED) {
    if (message.requestId !== undefined && message.requestId !== serial) return;
    setPhase(RouterPhase.READY);
    showStatus();
  } else if (message.kind === MediaMessage.ERROR) {
    if (message.requestId !== undefined && message.requestId !== serial) return;
    setPhase(RouterPhase.ERROR);
    showStatus(typeof message.message === "string" ? message.message : "This file could not be opened.", true);
  }
});

window.addEventListener("pagehide", () => {
  disposed = true;
  serial++;
  queued = null;
  pending = null;
  clearTimeout(frameTimer);
  input.value = "";
  updateAvailability();
});

frame.dataset.media = media;
if (!frame.getAttribute("src")) frame.src = routes[media];
armFrameTimeout();
updateAvailability();
window.mediaStudy = Object.freeze({ diagnostics, openPicker });
