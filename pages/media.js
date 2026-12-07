"use strict";

/* ============================================================
   Media (the "Media" menu entry, #panel-media)
   ============================================================
   One page with two tabs: Images (the masonry, built in bookmarks.js) and Videos (the card grid
   below, registered as a view with placement "media" so it gets the view machinery: its own
   fetch-queue source, extract(), throttled re-renders). Loaded after bookmarks.js and uses its
   globals (browser, helperInfo, trackRequest, showToast, …), like sync.js.

   Both tabs have a Save button and the same ⚙ menu: Hide broken (each tab its own), where to save
   (shared) and "Ask where to save each file". Files go to <save folder>/Images and
   <save folder>/Videos:
   - Downloads/<mediaSaveFolder> (default Packrat) through the downloads API: extensions can only
     write inside the browser's download folder. The optional "downloads" permission is asked for on
     the first press.
   - Chrome only: any folder picked with showDirectoryPicker. Files are written into it directly.
   - "Ask": the browser's save dialog for each file, one at a time.

   Images are fetched here (progress on the card, counted in Network use), then handed over as a
   blob. Videos are big, so they're never held in memory: a link straight to a video file (or a page
   whose og:video is one) is downloaded by the browser (Downloads) or streamed into the picked folder.
   Videos that play inside a page (YouTube, Vimeo, …) have no file to download: Packrat's helper
   downloads them with yt-dlp (server/lib/videos.js), and the file is then fetched from the helper.
*/

const SAVE_CONCURRENCY = 2;  // 1 while asking where to save, so the browser's dialogs come one at a time
const SAVE_DONE_MS = 1600;   // how long the tick shows (matches the CSS animation)
const VIDEO_POLL_MS = 1000;  // helper download progress

const MEDIA_KINDS = {
  images: { folder: "Images", noun: "image", savedKey: SAVED_IMAGES_KEY },
  videos: { folder: "Videos", noun: "video", savedKey: SAVED_VIDEOS_KEY },
};

/* ---------- The Media page's tabs ---------- */

const mediaTabsEl = document.getElementById("media-tabs");

// Arrow keys move between the tabs (and show them), like any tab list.
mediaTabsEl.addEventListener("keydown", (e) => {
  const buttons = [...mediaTabsEl.querySelectorAll('[role="tab"]')];
  const i = buttons.indexOf(document.activeElement);
  if (i === -1) return;
  const next = e.key === "ArrowRight" ? (i + 1) % buttons.length
    : e.key === "ArrowLeft" ? (i - 1 + buttons.length) % buttons.length
    : e.key === "Home" ? 0
    : e.key === "End" ? buttons.length - 1
    : -1;
  if (next === -1) return;
  e.preventDefault();
  buttons[next].click();
  buttons[next].focus();
});

/* ---------- Where files go ---------- */

// Chrome only: a folder picked with showDirectoryPicker. Browsers never tell an add-on its full path,
// only its name. The handle isn't JSON, so it's kept in IndexedDB, not storage.local. Chrome forgets
// the write permission between sessions: Save asks again (it's a click), and a folder that was moved
// or deleted shows in red. Firefox has no folder picker; it keeps the Downloads/<folder> field.
const CAN_PICK_FOLDER = typeof window.showDirectoryPicker === "function";
let pickedSaveDir = null;        // FileSystemDirectoryHandle, or null = Downloads/<mediaSaveFolder>
let pickedDirState = "unknown";  // "ok" | "prompt" (needs asking again) | "missing" | "denied"
let pickingFolder = false;       // the picker is open: don't close the ⚙ menu when the window loses focus
const PICKED_DIR_KEY = "mediaSaveDir";

function handleStore(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("packrat-handles", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("handles");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("handles", mode);
      const request = fn(tx.objectStore("handles"));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

function storePickedDir(handle) {
  return handleStore("readwrite", (store) => (handle ? store.put(handle, PICKED_DIR_KEY) : store.delete(PICKED_DIR_KEY)))
    .catch((e) => console.warn("Packrat: couldn't remember the picked folder", e));
}

const usingPickedDir = () => Boolean(pickedSaveDir) && !mediaSaveAsk;

// Is the picked folder still there and writable? With ask (only from a click), asks Chrome for access again.
async function checkPickedDir({ ask = false } = {}) {
  const dir = pickedSaveDir;
  if (!dir) return;
  let state;
  try {
    let permission = await dir.queryPermission({ mode: "readwrite" });
    if (permission === "prompt" && ask) permission = await dir.requestPermission({ mode: "readwrite" });
    if (permission === "granted") {
      await dir.keys().next(); // throws NotFoundError once the folder is gone
      state = "ok";
    } else {
      state = permission === "denied" ? "denied" : "prompt";
    }
  } catch (e) {
    state = e && e.name === "NotFoundError" ? "missing" : "denied";
  }
  if (dir !== pickedSaveDir) return; // changed meanwhile
  pickedDirState = state;
  renderAllSaveUi();
}

if (CAN_PICK_FOLDER) {
  handleStore("readonly", (store) => store.get(PICKED_DIR_KEY)).then((handle) => {
    if (!handle || pickedSaveDir) return;
    pickedSaveDir = handle;
    checkPickedDir();
  }, () => {});
}

// "Packrat" from whatever was typed: relative, no "..", no characters a file system refuses.
function cleanSaveFolder(text) {
  return String(text).split(/[\\/]+/)
    .map((part) => part.replace(/[<>:"|?*\u0000-\u001f]+/g, "_").replace(/^[.\s]+|[.\s]+$/g, ""))
    .filter(Boolean).join("/").slice(0, 200);
}

// Where a kind's files go, for messages: Downloads/Packrat/Images, or "Pictures"/Images.
function saveFolderLabel(kind) {
  const sub = MEDIA_KINDS[kind].folder;
  if (pickedSaveDir) return `"${pickedSaveDir.name}"/${sub}`;
  return ["Downloads", mediaSaveFolder, sub].filter(Boolean).join("/");
}

// The downloads API's file name: a path inside Downloads, or just the name when the browser asks where.
function downloadPath(kind, name) {
  return mediaSaveAsk ? name : [mediaSaveFolder, MEDIA_KINDS[kind].folder, name].filter(Boolean).join("/");
}

async function pickedKindDir(kind) {
  try {
    return await pickedSaveDir.getDirectoryHandle(MEDIA_KINDS[kind].folder, { create: true });
  } catch (e) {
    throw folderError(e);
  }
}

// Cancel in the save dialog: Firefox rejects download() ("Download canceled by the user"), Chrome
// interrupts the download with USER_CANCELED.
function isUserCanceled(e) {
  return /USER_CANCELED|canceled by the user/i.test(String((e && e.message) || e));
}

const FILE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif",
  "image/svg+xml": "svg", "image/bmp": "bmp", "image/heic": "heic", "video/mp4": "mp4", "video/webm": "webm",
  "video/quicktime": "mov", "video/x-matroska": "mkv", "video/ogg": "ogv", "video/x-msvideo": "avi" };

// A file name made safe for any file system (keeps letters in any language), at most ~150 characters,
// keeping its extension; one from `type` is added if it has none.
function cleanFileName(name, type = "") {
  let clean = String(name || "").replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "_").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "");
  const ext = (clean.match(/\.[a-z0-9]{2,5}$/i) || [""])[0];
  if (clean.length > 150) clean = clean.slice(0, 150 - ext.length).trim() + ext;
  if (!ext && FILE_TYPES[String(type).toLowerCase()]) clean = (clean || "file") + "." + FILE_TYPES[String(type).toLowerCase()];
  return clean || "file";
}

// "Photo 1.JPG" from an address.
function fileNameFromUrl(src, type = "") {
  let name = "";
  try {
    name = decodeURIComponent(new URL(src).pathname.split("/").filter(Boolean).pop() || "");
  } catch (e) {
    // keep it empty
  }
  return cleanFileName(name, type);
}

// Writes a Blob or a ReadableStream into a picked folder, "name (1).jpg" if the name is taken (like the
// downloads API's "uniquify"). A stream is piped straight to disk; Chrome only keeps it once it's whole.
const reservedSaveNames = new Set(); // dir name + file name being written right now: two saves never pick the same one
async function writeToPickedDir(dir, data, name, { signal } = {}) {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  try {
    for (let n = 0; n < 1000; n++) {
      const candidate = n ? `${base} (${n})${ext}` : name;
      const reserved = `${dir.name}/${candidate}`;
      if (reservedSaveNames.has(reserved)) continue;
      try {
        await dir.getFileHandle(candidate);
        continue; // taken
      } catch (e) {
        if (!e || (e.name !== "NotFoundError" && e.name !== "TypeMismatchError")) throw e;
        if (e.name === "TypeMismatchError") continue; // a folder by that name
      }
      if (reservedSaveNames.has(reserved)) continue;
      reservedSaveNames.add(reserved);
      try {
        const file = await dir.getFileHandle(candidate, { create: true });
        const writable = await file.createWritable();
        if (data instanceof ReadableStream) {
          await data.pipeTo(writable, { signal }); // closes it when done, aborts (and discards) it on Stop
        } else {
          await writable.write(data);
          await writable.close();
        }
        return candidate;
      } finally {
        reservedSaveNames.delete(reserved);
      }
    }
    const error = new Error("No free file name");
    error.saveCode = "Can't write";
    throw error;
  } catch (e) {
    if ((signal && signal.aborted) || !FOLDER_ERRORS.has(e && e.name)) throw e; // Stop, or the download failing
    throw folderError(e);
  }
}

// What the file system throws (a stream's own network error passes through as itself).
const FOLDER_ERRORS = new Set(["NotFoundError", "NotAllowedError", "SecurityError", "InvalidModificationError",
  "NoModificationAllowedError", "InvalidStateError", "TypeMismatchError", "QuotaExceededError"]);

// A picked folder that can't be written to: why, as the card's short code.
function folderError(e) {
  const missing = e && e.name === "NotFoundError";
  if (missing && pickedSaveDir) {
    pickedDirState = "missing";
    renderAllSaveUi();
  }
  const error = new Error((e && e.message) || String(e));
  error.saveCode = missing ? "Folder gone" : e && e.name === "NotAllowedError" ? "Not allowed"
    : e && e.name === "QuotaExceededError" ? "Disk full" : "Can't write";
  return error;
}

// The browser downloads `url` itself (so a big file never sits in memory here), to `filename` under
// Downloads. Resolves with the finished download item; reports progress while it goes; Stop cancels it.
async function browserDownload(url, filename, { signal, onProgress } = {}) {
  const id = await browser.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: mediaSaveAsk });
  return new Promise((resolve, reject) => {
    let timer = null;
    let settled = false;
    const stop = () => {
      settled = true;
      clearInterval(timer);
      browser.downloads.onChanged.removeListener(listener);
      if (signal) signal.removeEventListener("abort", onAbort);
    };
    const settle = (item) => {
      if (!item || settled) return;
      if (onProgress && item.bytesReceived != null) onProgress(item.bytesReceived, item.totalBytes > 0 ? item.totalBytes : 0);
      if (item.state === "complete") {
        stop();
        resolve(item);
      } else if (item.state === "interrupted") {
        stop();
        const error = new Error(item.error || "The download was interrupted");
        error.saveCode = downloadErrorCode(item.error);
        reject(error);
      }
    };
    const poll = () => browser.downloads.search({ id }).then(([item]) => settle(item), () => {});
    const listener = (delta) => {
      if (delta.id === id && delta.state) poll();
    };
    const onAbort = () => {
      browser.downloads.cancel(id).catch(() => {});
      stop();
      reject(new DOMException("Stopped", "AbortError"));
    };
    browser.downloads.onChanged.addListener(listener);
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort);
    }
    if (onProgress) timer = setInterval(poll, 500);
    poll();
  });
}

/* ---------- Where saved files went (Insights › Storage) ---------- */

// What a save leaves in savedMedia beside `at`: the file's path and size, and the download's id (to show
// it in the file manager). The downloads API knows the full path; a picked folder only its own name.
const positiveBytes = (n) => (n > 0 ? n : 0);
function downloadRecord(item, size = 0) {
  return {
    path: item.filename || "",
    bytes: positiveBytes(item.fileSize) || positiveBytes(item.totalBytes) || positiveBytes(item.bytesReceived) || size,
    download: item.id,
  };
}

function pickedRecord(kind, file, bytes) {
  return { path: [pickedSaveDir.name, MEDIA_KINDS[kind].folder, file].join("/"), picked: true, bytes };
}

// One kind's saved files, by folder (most recently used first). Files saved before paths were recorded
// count as `unrecorded`.
function savedMediaSummary(kind) {
  const folders = new Map();
  const summary = { files: 0, bytes: 0, unrecorded: 0, folders: [] };
  for (const r of Object.values(savedMedia[kind])) {
    summary.files += 1;
    summary.bytes += r.bytes || 0;
    if (!r.path) {
      summary.unrecorded += 1;
      continue;
    }
    const cut = Math.max(r.path.lastIndexOf("/"), r.path.lastIndexOf("\\"));
    const dir = cut > 0 ? r.path.slice(0, cut) : r.path;
    let folder = folders.get(dir);
    if (!folder) folders.set(dir, folder = { dir, picked: Boolean(r.picked), files: 0, bytes: 0, last: 0, downloads: [] });
    folder.files += 1;
    folder.bytes += r.bytes || 0;
    folder.last = Math.max(folder.last, r.at || 0);
    if (r.download != null) folder.downloads.push([r.at || 0, r.download]);
  }
  summary.folders = [...folders.values()].sort((a, b) => b.last - a.last);
  return summary;
}

// Shows the folder's newest saved file that's still there in the system's file manager, else the
// Downloads folder. Asks for the downloads permission first thing in the click (Firefox refuses after
// an await); it was granted to save them, so there's no prompt.
function revealSavedFolder(folder) {
  browser.permissions.request({ permissions: ["downloads"] }).then(async (ok) => {
    if (!ok) return;
    const ids = folder.downloads.slice().sort((a, b) => b[0] - a[0]).slice(0, 5).map(([, id]) => id);
    for (const id of ids) {
      try {
        const [item] = await browser.downloads.search({ id });
        if (item && item.state === "complete" && item.exists !== false) {
          await browser.downloads.show(id);
          return;
        }
      } catch (e) {
        // not in the browser's download list any more
      }
    }
    browser.downloads.showDefaultFolder();
    showToast("Couldn't find those files (moved, deleted, or cleared from the download list), so here's your Downloads folder.");
  }, () => {});
}

// The downloads API's interrupt reasons (both browsers use Chrome's names) as a card's short code.
function downloadErrorCode(reason) {
  const r = String(reason || "");
  if (/USER_CANCELED/.test(r)) return "Cancelled";
  if (/SERVER_FORBIDDEN|SERVER_UNAUTHORIZED/.test(r)) return "403";
  if (/SERVER_BAD_CONTENT/.test(r)) return "404";
  if (/SERVER_/.test(r)) return "Server error";
  if (/NETWORK_/.test(r)) return "Network error";
  if (/FILE_NO_SPACE/.test(r)) return "Disk full";
  if (/FILE_/.test(r)) return "Can't write";
  return "Can't load";
}

/* ---------- Saving: one saver per kind ----------
   A saver knows its candidates (in grid order), how to save one, and which elements show a file's
   progress. Each file: queued → saving (progress) → done (a tick that fades) or error ("Couldn't save ·
   <code>"). Two at a time, one per site; Stop aborts. Saved files are remembered by key (image url,
   video bookmark url) so they aren't saved twice. */

const savers = {};

// The Chrome download bubble is profile-wide, so it's hidden only while a run goes (see setDownloadUi).
const SAVE_PERMISSIONS = ["downloads",
  ...((browser.runtime.getManifest().optional_permissions || []).includes("downloads.ui") ? ["downloads.ui"] : [])];

// Chrome only (its manifest lists "downloads.ui"): a run hides the download bubble, which would
// otherwise pop up for every file, and puts it back after (also on load, in case the page closed
// mid-run). Chrome refuses to turn it back on while another extension keeps it off; that's fine.
function setDownloadUi(enabled) {
  if (!browser.downloads || typeof browser.downloads.setUiOptions !== "function") return;
  browser.permissions.contains({ permissions: ["downloads.ui"] })
    .then((has) => has && browser.downloads.setUiOptions({ enabled }))
    .catch(() => {});
}
setDownloadUi(true);
window.addEventListener("pagehide", () => {
  if (Object.values(savers).some((s) => s.run)) setDownloadUi(true);
});

function createSaver(kind, { candidates, saveItem, frames, idleStatus = () => "" }) {
  const saver = {
    kind,
    ...MEDIA_KINDS[kind],
    candidates,        // () => [{ key, host, … }]: shown, unbroken, not saved yet, savable now
    saveItem,          // async (item, state, signal, paint) => void; throws on failure
    frames,            // key => elements to draw its progress over
    idleStatus,        // () => the status line while not saving
    state: new Map(),  // key -> { state: "queued" | "saving" | "done" | "error", phase, received, total, fraction, code, controller }
    queue: [],         // items waiting
    active: 0,
    hosts: new Map(),
    run: null,         // { total, saved, failed } while a run is going
    ui: null,          // built by mountSaveControls
  };
  savers[kind] = saver;
  return saver;
}

function paintSave(saver, key) {
  for (const frame of saver.frames(key)) renderSaveOverlay(frame, saver.kind, key);
}

// The overlay over one card: "Queued for download", a progress bar, a tick, or why it failed.
function renderSaveOverlay(frame, kind, key) {
  const saver = savers[kind];
  const state = saver && saver.state.get(key);
  let overlay = frame.querySelector(":scope > .media-save");
  if (!state) {
    if (overlay) overlay.remove();
    return;
  }
  if (!overlay) {
    overlay = chartEl("div", "media-save");
    frame.append(overlay);
  }
  overlay.dataset.state = state.state;
  overlay.title = state.state === "error" ? state.message || "" : "";
  if (state.state === "queued") {
    overlay.replaceChildren(chartEl("span", "media-save-text", "Queued for download"));
  } else if (state.state === "saving") {
    const fraction = typeof state.fraction === "number" ? state.fraction : state.total ? state.received / state.total : null;
    const busy = state.phase === "joining" || state.phase === "starting";
    const pct = fraction == null ? 0 : Math.min(100, Math.round(fraction * 100));
    const bar = chartEl("div", "media-save-bar");
    const fill = chartEl("div", "media-save-fill");
    if (fraction != null && !busy) fill.style.width = pct + "%";
    else bar.classList.add("is-indeterminate");
    bar.append(fill);
    const verb = state.phase === "copying" ? "Saving" : "Downloading";
    const text = state.phase === "joining" ? "Joining video and audio…"
      : state.phase === "starting" ? "Starting…"
      : fraction != null ? `${verb} ${pct}%`
      : state.received ? `${verb} ${formatBytes(state.received)}`
      : `${verb}…`;
    overlay.replaceChildren(chartEl("span", "media-save-text", text), bar);
  } else if (state.state === "done") {
    overlay.replaceChildren(iconSvg("check"));
  } else {
    overlay.replaceChildren(chartEl("span", "media-save-text", `Couldn't save · ${state.code}`));
  }
}

function startRun(saver) {
  const items = saver.candidates();
  if (!items.length) {
    renderSaveControls(saver.kind);
    return;
  }
  if (!Object.values(savers).some((s) => s.run) && !usingPickedDir()) setDownloadUi(false);
  saver.run = { total: items.length, saved: 0, failed: 0 };
  for (const item of items) {
    saver.state.set(item.key, { state: "queued" });
    saver.queue.push(item);
    paintSave(saver, item.key);
  }
  renderSaveControls(saver.kind);
  pumpSaves(saver);
}

function stopRun(saver) {
  for (const item of saver.queue.splice(0)) {
    saver.state.delete(item.key);
    paintSave(saver, item.key);
  }
  for (const state of saver.state.values()) if (state.controller) state.controller.abort();
  finishRun(saver, "Stopped.");
}

function finishRun(saver, prefix = "") {
  if (!saver.run) return;
  const { saved, failed } = saver.run;
  saver.run = null;
  if (!Object.values(savers).some((s) => s.run)) setDownloadUi(true);
  showToast(`${prefix ? prefix + " " : ""}Saved ${plural(saved, saver.noun)}${mediaSaveAsk ? "" : ` to ${saveFolderLabel(saver.kind)}`}` +
    (failed ? `; ${failed.toLocaleString()} couldn't be saved.` : "."));
  renderSaveControls(saver.kind);
}

function pumpSaves(saver) {
  while (saver.run && saver.active < (mediaSaveAsk ? 1 : SAVE_CONCURRENCY)) {
    const index = saver.queue.findIndex((item) => !saver.hosts.get(item.host));
    if (index === -1) break;
    const item = saver.queue.splice(index, 1)[0];
    saver.active += 1;
    saver.hosts.set(item.host, (saver.hosts.get(item.host) || 0) + 1);
    saveOne(saver, item).finally(() => {
      saver.active -= 1;
      saver.hosts.set(item.host, saver.hosts.get(item.host) - 1);
      pumpSaves(saver);
    });
  }
  if (saver.run && !saver.active && !saver.queue.length) finishRun(saver);
}

async function saveOne(saver, item) {
  const controller = new AbortController();
  const state = { state: "saving", received: 0, total: 0, controller };
  saver.state.set(item.key, state);
  paintSave(saver, item.key);
  let lastPaint = 0;
  const paint = (force = false) => { // progress, a few times a second
    if (!force && performance.now() - lastPaint < 120) return;
    lastPaint = performance.now();
    paintSave(saver, item.key);
  };
  try {
    const where = await saver.saveItem(item, state, controller.signal, paint); // { path, bytes, … } (savedRecord)
    savedMedia[saver.kind][item.key] = { at: Date.now(), ...where };
    browser.storage.local.set({ [saver.savedKey]: savedMedia[saver.kind] }).catch(() => {});
    state.state = "done";
    if (saver.run) saver.run.saved += 1;
    setTimeout(() => {
      if (saver.state.get(item.key) === state) {
        saver.state.delete(item.key);
        paintSave(saver, item.key);
      }
    }, SAVE_DONE_MS);
  } catch (e) {
    if (controller.signal.aborted || isUserCanceled(e)) {
      saver.state.delete(item.key); // stopped, or Cancel in the save dialog: back to just the card
    } else {
      state.state = "error";
      state.code = (e && e.saveCode) || imageFailureCode(e);
      state.message = String((e && e.message) || e);
      if (saver.run) saver.run.failed += 1;
    }
  } finally {
    state.controller = null;
    paintSave(saver, item.key);
    renderSaveControls(saver.kind);
  }
}

// Fetches a file here, with progress: the whole Blob (images), or a stream for a picked folder (videos).
async function fetchForSave(url, kind, state, signal, paint) {
  const net = trackRequest(kind, url);
  try {
    const response = await fetch(url, { signal, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
    net.outcome = statusOutcome(response.status);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.total = Number(response.headers.get("content-length")) || 0;
    const type = (response.headers.get("content-type") || "").split(";")[0].trim();
    const counted = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        state.received += chunk.byteLength;
        paint();
        controller.enqueue(chunk);
      },
      flush() {
        net.done("ok", state.received);
      },
    }));
    return { type, body: counted, net };
  } catch (e) {
    net.done(net.outcome || errorOutcome(e, signal), state.received);
    throw e;
  }
}

/* ---------- The Save button, status line and ⚙ menu (one set per tab) ---------- */

// Appends them to a tab's toolbar. `hideBroken` is that tab's { get, set }.
function mountSaveControls(kind, toolbar, { hideBroken }) {
  const saver = savers[kind];
  const id = (name) => `media-${name}-${kind}`;
  const status = chartEl("p", "media-save-status");
  status.setAttribute("aria-live", "polite");
  const button = chartEl("button", "btn btn-secondary btn-small media-save-btn");
  button.type = "button";
  button.hidden = true;

  // ⚙ (the Insights ⚙ popover's classes)
  const wrap = chartEl("div", "insights-settings");
  const gear = chartEl("button", "icon-btn");
  gear.type = "button";
  gear.title = `${kind === "images" ? "Image" : "Video"} settings`;
  gear.setAttribute("aria-label", gear.title);
  gear.setAttribute("aria-haspopup", "true");
  gear.setAttribute("aria-expanded", "false");
  gear.setAttribute("aria-controls", id("settings"));
  gear.append(document.getElementById("insights-settings-btn").querySelector("svg").cloneNode(true));
  const menu = chartEl("div", "insights-settings-menu media-settings-menu");
  menu.id = id("settings");
  menu.setAttribute("role", "group");
  menu.setAttribute("aria-label", gear.title);
  menu.tabIndex = -1; // a click on its text keeps focus inside (see the tag menu)
  menu.hidden = true;

  const check = (label) => {
    const row = chartEl("label", "tag-option");
    const input = chartEl("input");
    input.type = "checkbox";
    row.append(input, chartEl("span", "tag-option-name", label));
    return { row, input };
  };
  const broken = check(`Hide broken ${saver.noun}s`);

  const field = chartEl("div", "settings-field");
  const fieldLabel = chartEl("label", "settings-field-label", `Save ${saver.noun}s to`);
  fieldLabel.htmlFor = id("folder");
  const pathRow = chartEl("div", "settings-path-row");
  const downloads = chartEl("span", "settings-path");
  const folder = chartEl("input", "tag-filter-search settings-path-input");
  Object.assign(folder, { id: id("folder"), type: "text", autocomplete: "off", spellcheck: false });
  folder.setAttribute("aria-describedby", id("hint"));
  downloads.append(chartEl("span", "settings-path-prefix", "Downloads/"), folder, chartEl("span", "settings-path-suffix", `/${saver.folder}`));
  const picked = chartEl("span", "settings-picked");
  picked.hidden = true;
  picked.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>'; // constant
  const pickedName = chartEl("span", "settings-picked-name");
  const pickClear = chartEl("button", "settings-picked-clear", "×");
  pickClear.type = "button";
  pickClear.title = "Save into Downloads instead";
  pickClear.setAttribute("aria-label", "Stop using this folder and save into Downloads instead");
  picked.append(pickedName, pickClear);
  const pick = chartEl("button", "btn btn-ghost btn-small", "Choose…");
  pick.type = "button";
  pick.hidden = !CAN_PICK_FOLDER;
  pathRow.append(downloads, picked, pick);
  field.append(fieldLabel, pathRow);
  const hint = chartEl("p", "tag-filter-hint settings-hint");
  hint.id = id("hint");
  const ask = check(`Ask where to save each ${saver.noun}`);

  menu.append(broken.row, chartEl("div", "settings-sep"), field, hint, ask.row);
  menu.querySelector(".settings-sep").setAttribute("role", "separator");
  wrap.append(gear, menu);
  toolbar.append(status, button, wrap);

  saver.ui = { status, button, wrap, gear, menu, broken: broken.input, folder, downloads, picked, pickedName, pickClear, pick, hint,
    ask: ask.input, pathRow, hideBroken };

  // Wiring
  const commitFolder = () => {
    const value = cleanSaveFolder(folder.value);
    folder.value = value;
    if (value === mediaSaveFolder) return;
    mediaSaveFolder = value;
    savePrefs();
    renderAllSaveUi();
  };
  broken.input.addEventListener("change", () => hideBroken.set(broken.input.checked));
  folder.addEventListener("change", commitFolder);
  folder.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitFolder();
    }
  });
  ask.input.addEventListener("change", () => {
    mediaSaveAsk = ask.input.checked;
    savePrefs();
    renderAllSaveUi();
  });
  pick.addEventListener("click", async () => {
    pickingFolder = true;
    try {
      const handle = await window.showDirectoryPicker({ id: "packrat-media", mode: "readwrite", startIn: pickedSaveDir || "downloads" });
      pickedSaveDir = handle;
      pickedDirState = "ok"; // picking in readwrite mode grants access
      storePickedDir(handle);
    } catch (e) {
      if (!e || e.name !== "AbortError") showToast(`Couldn't use that folder: ${(e && e.message) || e}`);
    } finally {
      pickingFolder = false;
    }
    renderAllSaveUi();
    if (!menu.hidden) pick.focus();
  });
  pickClear.addEventListener("click", () => {
    pickedSaveDir = null;
    pickedDirState = "unknown";
    storePickedDir(null);
    renderAllSaveUi();
    folder.focus();
  });
  gear.addEventListener("click", () => (menu.hidden ? openSaveSettings(kind) : closeSaveSettings(kind)));
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeSaveSettings(kind, { refocus: true });
    }
  });
  wrap.addEventListener("focusout", (e) => {
    if (pickingFolder || !document.hasFocus()) return; // the folder picker, or another window
    if (!wrap.contains(e.relatedTarget)) closeSaveSettings(kind);
  });
  button.addEventListener("click", () => onSaveClick(kind));
  renderSaveControls(kind);
}

document.addEventListener("pointerdown", (e) => {
  for (const kind of Object.keys(savers)) {
    const ui = savers[kind].ui;
    if (ui && !ui.wrap.contains(e.target)) closeSaveSettings(kind);
  }
});

function openSaveSettings(kind) {
  const ui = savers[kind].ui;
  renderSaveSettings(kind);
  ui.menu.hidden = false;
  ui.gear.setAttribute("aria-expanded", "true");
  ui.broken.focus();
  checkPickedDir(); // red if it was moved or deleted since
}

function closeSaveSettings(kind, { refocus = false } = {}) {
  const ui = savers[kind].ui;
  if (!ui || ui.menu.hidden) return;
  ui.folder.dispatchEvent(new Event("change")); // keep what was typed
  ui.menu.hidden = true;
  ui.gear.setAttribute("aria-expanded", "false");
  if (refocus) ui.gear.focus();
}

function renderSaveSettings(kind) {
  const saver = savers[kind];
  const ui = saver.ui;
  if (!ui) return;
  ui.broken.checked = ui.hideBroken.get();
  if (document.activeElement !== ui.folder) ui.folder.value = mediaSaveFolder;
  ui.ask.checked = mediaSaveAsk;
  ui.folder.disabled = mediaSaveAsk;
  ui.pick.disabled = mediaSaveAsk;
  ui.pickClear.disabled = mediaSaveAsk;
  ui.downloads.hidden = Boolean(pickedSaveDir);
  ui.picked.hidden = !pickedSaveDir;
  ui.pathRow.classList.toggle("is-off", mediaSaveAsk);
  const bad = Boolean(pickedSaveDir) && (pickedDirState === "missing" || pickedDirState === "denied");
  if (pickedSaveDir) {
    ui.pickedName.textContent = `${pickedSaveDir.name}/${saver.folder}`;
    ui.picked.title = ui.pickedName.textContent;
  }
  ui.picked.classList.toggle("is-missing", bad);
  ui.hint.classList.toggle("is-error", bad && !mediaSaveAsk);
  const both = "Images and videos each get their own folder inside it.";
  ui.hint.textContent =
    mediaSaveAsk ? `The browser will ask where to save each ${saver.noun}.`
    : !pickedSaveDir ? (CAN_PICK_FOLDER
      ? `A folder inside your download folder (it's made if it isn't there yet), or Choose… to pick any folder. ${both}`
      : `A folder inside your download folder (add-ons can't save anywhere else). It's made if it isn't there yet. ${both}`)
    : pickedDirState === "missing" ? "This folder was moved or deleted. Choose it again, or × to save into Downloads."
    : pickedDirState === "denied" ? "Packrat isn't allowed to save in this folder. Choose it again to allow it."
    : pickedDirState === "prompt" ? "Chrome will ask you to let Packrat save here when you press Save."
    : `${saver.noun[0].toUpperCase() + saver.noun.slice(1)}s are saved straight into this folder. ${both}`;
}

function renderSaveControls(kind) {
  const saver = savers[kind];
  const ui = saver && saver.ui;
  if (!ui) return;
  const { button, status } = ui;
  if (saver.run) {
    button.hidden = false;
    setConfirmLabel(button, "Stop saving");
    const { saved, failed, total } = saver.run;
    status.textContent = `Saving${mediaSaveAsk ? "" : ` to ${saveFolderLabel(kind)}`}: ${saved.toLocaleString()} of ${total.toLocaleString()} saved` +
      (failed ? `, ${failed.toLocaleString()} couldn't be saved` : "") + (total - saved - failed ? "…" : "");
    return;
  }
  const unsaved = saver.candidates().length;
  const everSaved = Object.keys(savedMedia[kind]).length > 0;
  button.hidden = !unsaved;
  setConfirmLabel(button, everSaved ? `Save ${plural(unsaved, `new ${saver.noun}`)}` : `Save all ${saver.noun}s`);
  button.title = mediaSaveAsk ? `Save every ${saver.noun} shown here, asking where for each one`
    : `Save every ${saver.noun} shown here to ${saveFolderLabel(kind)}`;
  status.textContent = saver.idleStatus(unsaved);
}

function renderAllSaveUi() {
  for (const kind of Object.keys(savers)) {
    renderSaveControls(kind);
    if (savers[kind].ui && !savers[kind].ui.menu.hidden) renderSaveSettings(kind);
  }
}

// Save / Stop saving. Permissions are asked for first thing in the click: Firefox only lets an add-on
// ask during the user's action. Videos that need the helper start it first if it isn't running.
function onSaveClick(kind) {
  const saver = savers[kind];
  if (saver.run) {
    stopRun(saver);
    return;
  }
  const go = () => {
    const helperReady = kind === "videos" && videosNeedHelperStart()
      ? startHelper().then((started) => {
        videos.helperFailed = !started; // its videos are left out of this run; the status line says why
        return true;
      })
      : Promise.resolve(true);
    if (usingPickedDir()) { // no downloads permission needed: files are written into the folder directly
      Promise.all([checkPickedDir({ ask: true }), helperReady]).then(() => {
        if (pickedDirState === "ok") startRun(saver);
        else {
          showToast(pickedDirState === "missing" ? `The folder "${pickedSaveDir.name}" was moved or deleted. Choose it again in ⚙.`
            : `Packrat needs permission to save in "${pickedSaveDir.name}".`);
        }
      });
      return;
    }
    const permission = browser.permissions.request({ permissions: SAVE_PERMISSIONS });
    Promise.all([permission, helperReady]).then(([granted]) => {
      if (!granted) showToast(`Packrat needs permission to download files to save your ${saver.noun}s.`);
      else if (!browser.downloads) showToast("Reload Packrat, then press Save again.");
      else startRun(saver);
    }, (e) => showToast(`Couldn't ask for the download permission: ${e.message || e}`));
  };
  // Videos can be big: a second click within 4s confirms.
  if (kind === "videos") confirmClick(saver.ui.button, `Save ${plural(saver.candidates().length, "video")}? Click again`, go);
  else go();
}

/* ---------- Images (the masonry is in bookmarks.js) ---------- */

createSaver("images", {
  candidates() {
    const seen = new Set();
    const items = [];
    for (const entry of slideshowEntries()) {
      if (savedMedia.images[entry.src] || seen.has(entry.src)) continue;
      seen.add(entry.src);
      items.push({ key: entry.src, src: entry.src, host: hostnameOf(entry.src) });
    }
    return items;
  },
  async saveItem(item, state, signal, paint) {
    const { type, body, net } = await fetchForSave(item.src, "download", state, signal, paint);
    if (/^text\//i.test(type)) {
      body.cancel().catch(() => {});
      net.done("ok", state.received);
      throw new Error("Not an image");
    }
    const name = fileNameFromUrl(item.src, type);
    let blob;
    try {
      blob = await new Response(body).blob();
    } catch (e) {
      net.done(errorOutcome(e, signal), state.received);
      throw e;
    }
    if (usingPickedDir()) {
      const file = await writeToPickedDir(await pickedKindDir("images"), blob, name, { signal });
      return pickedRecord("images", file, blob.size);
    }
    const blobUrl = URL.createObjectURL(blob);
    try {
      return downloadRecord(await browserDownload(blobUrl, downloadPath("images", name), { signal }), blob.size);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  },
  frames(key) {
    const frames = [];
    for (const entry of imageOrder) {
      if (entry.src !== key || !entry.card.isConnected) continue;
      const frame = entry.card.querySelector(".image-frame");
      if (frame && !frame.classList.contains("is-error")) frames.push(frame);
    }
    return frames;
  },
  idleStatus(unsaved) {
    return !unsaved && Object.keys(savedMedia.images).length && slideshowEntries().length ? "All shown images are saved." : "";
  },
});

mountSaveControls("images", document.querySelector("#panel-images .images-toolbar"), {
  hideBroken: {
    get: () => hideBrokenImages,
    set(value) {
      hideBrokenImages = value;
      savePrefs();
      renderImagesTab(); // broken cards are left out (or put back), keeping the columns balanced
    },
  },
});

/* ============================================================
   Videos (Media › Videos)
   ============================================================
   Every video bookmark as a thumbnail card: anything tagged "video" (automatically, from video sites
   and og:type video.*, or by the person or the AI), plus links straight to video files. Thumbnails
   are each page's og:image, so the shown cards' pages are fetched (only while this tab shows).
   Search, sort, and cards rendered a page at a time as you scroll. "Hide broken" leaves out videos
   whose page check failed or whose thumbnail wouldn't load.

   Page data only ever goes into the DOM via textContent; images must be http(s).
*/

const VIDEO_PAGE_SIZE = 60;
const VIDEO_FILE = /\.(mp4|m4v|webm|mov|mkv|avi|ogv)$/i;
const VIDEO_META = ["og:video:secure_url", "og:video:url", "og:video", "twitter:player:stream"];

function isVideoFile(url) {
  try {
    return VIDEO_FILE.test(new URL(url).pathname);
  } catch (e) {
    return false;
  }
}

const httpOnly = (src) => (/^https?:\/\//i.test(src || "") ? src : "");

const videos = {
  ctx: null,
  entries: [],
  visible: [],
  shown: VIDEO_PAGE_SIZE,
  query: "",
  sort: "newest",
  hideBroken: false,
  entryCache: new Map(), // url -> entry, reused while its record is unchanged (keeps cards and loaded images)
  ui: {},
  imageObserver: null,
  cards: new Map(),      // bookmark url → its card and parts (videoCardFor)
  failedThumbs: new Set(), // thumbnail addresses that wouldn't load
  noYtDlp: false,        // the helper said yt-dlp isn't installed (until it's seen again)
  helperFailed: false,   // Save tried to start the helper and it didn't (until it's seen running)
};

function videoEntryFor(bookmark, ctx) {
  const record = ctx.record(bookmark);
  const pending = ctx.isPending(bookmark);
  const cached = videos.entryCache.get(bookmark.url);
  if (cached && cached.record === record && cached.pending === pending && cached.bookmark.title === bookmark.title) {
    cached.bookmark = bookmark;
    return cached;
  }
  const ok = record && record.status === "ok" ? record : null;
  const data = ctx.data(bookmark);
  const entry = {
    bookmark,
    record,
    pending,
    broken: Boolean(record && record.status === "error"), // the page check failed
    title: (ok && ok.ogTitle) || bookmark.title || bookmark.url,
    image: httpOnly(ok && ok.ogImage),
    site: (ok && ok.ogSiteName) || ctx.hostname(bookmark.url).replace(/^www\./, ""),
    // A file the browser can download itself: the link, or the page's og:video when that's a file.
    file: isVideoFile(bookmark.url) ? bookmark.url : httpOnly(data && data.file),
    fileType: (data && data.type) || "",
  };
  entry.haystack = [entry.title, entry.site, bookmark.folderPath, bookmark.url].join("\n").toLowerCase();
  videos.entryCache.set(bookmark.url, entry);
  return entry;
}

// Broken: the page check failed, or its thumbnail wouldn't load (remembered by image address, so a
// re-check that finds the same image doesn't try it again).
const isBrokenVideo = (entry) => entry.broken || Boolean(entry.image && videos.failedThumbs.has(entry.image));

// The helper is running with yt-dlp: it can save videos that play inside a page.
function helperSavesVideos() {
  const media = helperInfo && helperInfo.media;
  return helperHasTask("save-video") && !videos.noYtDlp && !(media && media.ytDlp === null);
}

// Not running, but has run here and the launcher can start it: Save starts it first.
const helperMayStart = () => canStartHelper() && !videos.helperFailed;

function videosNeedHelperStart() {
  return !helperInfo && helperMayStart() && videos.visible.some((e) => !e.file && !isBrokenVideo(e) && !savedMedia.videos[e.bookmark.url]);
}

/* ---------- Cards ---------- */

// One card per bookmark, kept for as long as the bookmark is a video and updated in place when its
// entry changes (a page check starting or finishing). Rebuilding it instead restarted the thumbnail's
// fade-in, so every re-check made a loaded card blink.
function videoCardFor(entry) {
  const url = entry.bookmark.url;
  let view = videos.cards.get(url);
  if (!view) {
    view = buildVideoCard(entry);
    videos.cards.set(url, view);
  }
  if (view.entry !== entry) updateVideoCard(view, entry);
  return view.card;
}

function buildVideoCard(entry) {
  const card = chartEl("a", "video-card");
  card.href = entry.bookmark.url;
  card.target = "_blank";
  card.rel = "noopener noreferrer";
  card.title = entry.bookmark.url;
  card.style.setProperty("--shimmer-delay", -(performance.now() % 1300) + "ms");
  const thumb = chartEl("div", "video-thumb");
  thumb.appendChild(chartEl("span", "video-play", "▶")).setAttribute("aria-hidden", "true");
  const site = chartEl("div", "video-site");
  const title = chartEl("h3", "video-title");
  const meta = chartEl("div", "video-meta");
  const body = chartEl("div", "video-card-body");
  body.append(site, title, meta);
  card.append(thumb, body);
  const view = { card, thumb, site, title, meta, entry: null, image: "", img: null, loaded: false };
  renderSaveOverlay(thumb, "videos", entry.bookmark.url);
  return view;
}

const setText = (el, text) => {
  if (el.textContent !== text) el.textContent = text;
};

function updateVideoCard(view, entry) {
  view.entry = entry;
  const { bookmark } = entry;
  const meta = [];
  if (bookmark.dateAdded) meta.push(new Date(bookmark.dateAdded).toLocaleDateString());
  if (bookmark.folderPath) meta.push(bookmark.folderPath);
  setText(view.site, entry.site);
  setText(view.title, entry.title);
  setText(view.meta, meta.join(" · "));
  if (entry.image !== view.image) setVideoThumbImage(view, entry.image);
  paintVideoThumb(view);
}

// Shimmer while there's nothing to show yet: its image is loading, or its page is being checked.
// A card already showing its image never shimmers again.
function paintVideoThumb(view) {
  const { entry, thumb } = view;
  thumb.classList.toggle("has-image", view.loaded);
  thumb.classList.toggle("is-loading", !view.loaded && Boolean(view.img || entry.pending));
  view.card.classList.toggle("is-broken", isBrokenVideo(entry));
}

// A new thumbnail address. The old image (if any) stays on screen until the new one has loaded, then
// goes; one that fails is remembered as broken (hidden by CSS while "Hide broken" is ticked).
function setVideoThumbImage(view, image) {
  view.image = image;
  const old = view.img;
  view.img = null;
  if (!image || videos.failedThumbs.has(image)) {
    if (old) dropThumbImage(old);
    view.loaded = false;
    return;
  }
  const img = document.createElement("img");
  img.alt = "";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.addEventListener("load", () => {
    if (view.img !== img) return;
    // Shown once decoded, so a big thumbnail never decodes (and stalls) mid-scroll.
    const show = () => {
      if (view.img !== img) return;
      if (old) dropThumbImage(old);
      view.loaded = true;
      paintVideoThumb(view);
    };
    img.decode().then(show, show);
  });
  img.addEventListener("error", () => {
    if (view.img !== img) return;
    dropThumbImage(img);
    if (old) dropThumbImage(old);
    view.img = null;
    view.loaded = false;
    videos.failedThumbs.add(image);
    paintVideoThumb(view);
    updateVideosLabel();
  });
  img.dataset.src = image;
  view.thumb.appendChild(img); // after the old one, so it covers it once loaded (an unloaded <img> draws nothing)
  view.img = img;
  if (videos.imageObserver) videos.imageObserver.observe(img);
  else img.src = image;
}

function dropThumbImage(img) {
  if (videos.imageObserver) videos.imageObserver.unobserve(img);
  img.remove();
}

/* ---------- The tab ---------- */

function mountVideos(panel, ctx) {
  videos.ctx = ctx;
  const { ui } = videos;

  const toolbar = chartEl("div", "video-toolbar");
  ui.search = chartEl("input", "video-search");
  ui.search.type = "search";
  ui.search.placeholder = "Search videos…";
  ui.search.autocomplete = "off";
  ui.search.spellcheck = false;

  ui.sort = chartEl("select", "video-select");
  ui.sort.title = "Sort order";
  for (const [value, label] of [
    ["newest", "Newest first"], ["oldest", "Oldest first"], ["title", "Title A–Z"], ["site", "Site"],
  ]) ui.sort.appendChild(new Option(label, value));

  videos.hideBroken = ctx.getPref("hideBroken", false) === true;
  ui.count = chartEl("p", "count-label video-count");
  toolbar.append(ui.search, ui.sort, ui.count);

  ui.scroll = chartEl("div", "video-scroll");
  ui.grid = chartEl("div", "video-grid");
  ui.grid.classList.toggle("hide-broken", videos.hideBroken);
  ui.sentinel = chartEl("div", "video-sentinel");
  ui.empty = chartEl("p", "empty-state");
  ui.empty.hidden = true;
  ui.scroll.append(ui.grid, ui.sentinel, ui.empty);
  panel.append(toolbar, ui.scroll);

  mountSaveControls("videos", toolbar, {
    hideBroken: {
      get: () => videos.hideBroken,
      set(value) {
        videos.hideBroken = value;
        ctx.setPref("hideBroken", value);
        applyVideoFilters(false);
      },
    },
  });

  let searchTimer = null;
  ui.search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      videos.query = ui.search.value.trim().toLowerCase();
      applyVideoFilters(true);
    }, 150);
  });
  ui.sort.addEventListener("change", () => {
    videos.sort = ui.sort.value;
    applyVideoFilters(true);
  });

  // Thumbnails start loading ~1000px before they scroll into view.
  videos.imageObserver = new IntersectionObserver((records) => {
    for (const r of records) {
      if (!r.isIntersecting) continue;
      videos.imageObserver.unobserve(r.target);
      // A copy sized for the thumbnail box (object-fit: cover), not the full image: bookmarks.js.
      const box = r.target.parentElement;
      loadThumbnailInto(r.target, r.target.dataset.src, box.clientWidth, box.clientHeight);
    }
  }, { root: ui.scroll, rootMargin: "1000px 0px" });
  new IntersectionObserver((records) => {
    if (records.some((r) => r.isIntersecting)) showMoreVideosIfNearEnd();
  }, { root: ui.scroll, rootMargin: "800px 0px" }).observe(ui.sentinel);
}

function renderVideos(bookmarks, ctx) {
  videos.ctx = ctx;
  videos.entries = bookmarks.map((b) => videoEntryFor(b, ctx));
  const urls = new Set(bookmarks.map((b) => b.url));
  for (const url of videos.entryCache.keys()) if (!urls.has(url)) videos.entryCache.delete(url);
  for (const url of videos.cards.keys()) if (!urls.has(url)) videos.cards.delete(url);
  applyVideoFilters(false);
  if (helperSeen) detectLocalHelper(); // can it save videos that play inside a page? (throttled; never asked before it has run here)
}

function applyVideoFilters(resetScroll) {
  const { ui } = videos;
  ui.grid.classList.toggle("hide-broken", videos.hideBroken);
  const visible = videos.entries.filter((e) =>
    (!videos.query || e.haystack.includes(videos.query)) && !(videos.hideBroken && isBrokenVideo(e)));
  const byText = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
  if (videos.sort === "newest") visible.sort((a, b) => (b.bookmark.dateAdded || 0) - (a.bookmark.dateAdded || 0));
  else if (videos.sort === "oldest") visible.sort((a, b) => (a.bookmark.dateAdded || 0) - (b.bookmark.dateAdded || 0));
  else if (videos.sort === "title") visible.sort((a, b) => byText(a.title, b.title));
  else if (videos.sort === "site") visible.sort((a, b) => byText(a.site, b.site) || byText(a.title, b.title));
  videos.visible = visible;
  if (resetScroll) {
    videos.shown = VIDEO_PAGE_SIZE;
    ui.scroll.scrollTop = 0;
  }
  drawVideos();
}

function showMoreVideosIfNearEnd() {
  const { ui } = videos;
  if (videos.shown >= videos.visible.length || ui.scroll.clientHeight === 0) return;
  const gap = ui.sentinel.getBoundingClientRect().top - ui.scroll.getBoundingClientRect().bottom;
  if (gap > 800) return;
  videos.shown += VIDEO_PAGE_SIZE;
  drawVideos();
  requestAnimationFrame(showMoreVideosIfNearEnd);
}

// Same idea as the Recipes view: leave cards already in place untouched.
function syncChildren(parent, wanted) {
  // Drop the leaving ones first: walking past one still in place used to insert every card after it in
  // front of it, which moved (re-inserted) all of them and restarted their loading pulses.
  const keep = new Set(wanted);
  for (const child of [...parent.childNodes]) if (!keep.has(child)) child.remove();
  let current = parent.firstChild;
  for (const node of wanted) {
    if (node === current) current = current.nextSibling;
    else parent.insertBefore(node, current); // new, or out of order
  }
}

function drawVideos() {
  const shown = videos.visible.slice(0, videos.shown);
  syncChildren(videos.ui.grid, shown.map(videoCardFor));
  // Only the cards on screen (or about to be) get their page fetched, for the thumbnail.
  shown.forEach((entry) => videos.ctx.ensureData(entry.bookmark));
  updateVideosLabel();
}

function updateVideosLabel() {
  const { ctx, ui } = videos;
  const total = videos.entries.length;
  const pending = videos.entries.filter((e) => e.pending).length;
  const broken = videos.entries.filter(isBrokenVideo).length;
  // Thumbnails that failed after filtering are still in `visible`, but hidden by CSS.
  const visible = videos.hideBroken ? videos.visible.filter((e) => !isBrokenVideo(e)).length : videos.visible.length;
  let label = ctx.plural(total, "video");
  if (visible !== total) label = `${visible.toLocaleString()} of ${label}`;
  if (broken) label += ` · ${broken.toLocaleString()} broken${videos.hideBroken ? " (hidden)" : ""}`;
  if (pending) label += ` · checking ${pending.toLocaleString()}…`;
  ui.count.textContent = label;

  ui.empty.hidden = visible > 0;
  ui.empty.textContent = total
    ? (videos.query ? "No videos match your search." : "Every video here is broken, and broken ones are hidden.")
    : "No video bookmarks found yet. Videos are recognised from video sites (YouTube, Vimeo, Twitch, …), a page " +
      "that says it's a video, a \"video\" tag you add, or a link straight to a video file. Use \"Check remaining\" " +
      "in the header to check more bookmarks.";
  renderSaveControls("videos");
}

/* ---------- Saving videos ---------- */

// The shown, unbroken videos not saved yet, and how each can be saved now: "file" (the browser
// downloads it) or "helper" (yt-dlp). Others need the helper, which isn't available.
function videoSaveSplit() {
  const helper = helperSavesVideos() || (!helperInfo && helperMayStart());
  const savable = [];
  let needHelper = 0;
  for (const entry of videos.visible) {
    if (isBrokenVideo(entry) || savedMedia.videos[entry.bookmark.url]) continue;
    if (entry.file || helper) savable.push(entry);
    else needHelper += 1;
  }
  return { savable, needHelper };
}

createSaver("videos", {
  candidates() {
    return videoSaveSplit().savable.map((entry) => ({
      key: entry.bookmark.url,
      src: entry.file || entry.bookmark.url,
      type: entry.fileType,
      mode: entry.file ? "file" : "helper",
      host: hostnameOf(entry.file || entry.bookmark.url),
    }));
  },
  async saveItem(item, state, signal, paint) {
    if (item.mode === "file") return saveVideoFile(item.src, item.src, "download", state, signal, paint, fileNameFromUrl(item.src, item.type));
    if (!helperSavesVideos()) {
      const error = new Error(videos.noYtDlp ? "yt-dlp isn't installed." : "Packrat's helper isn't running.");
      error.saveCode = videos.noYtDlp ? "Needs yt-dlp" : "Helper not running";
      throw error;
    }
    return saveVideoWithHelper(item, state, signal, paint);
  },
  frames(key) {
    const view = videos.cards.get(key);
    return view && view.card.isConnected ? [view.thumb] : [];
  },
  idleStatus(unsaved) {
    const { needHelper } = videoSaveSplit();
    const pages = plural(needHelper, "video");
    if (needHelper && helperSeen) {
      if (helperInfo && helperHasTask("save-video")) {
        return `${pages} ${needHelper === 1 ? "plays" : "play"} inside a page (YouTube, Vimeo, …): install yt-dlp (brew install yt-dlp) to save ${needHelper === 1 ? "it" : "them"} too.`;
      }
      if (helperInfo) return `Restart the helper to save the ${pages} that play inside a page.`;
      if (videos.helperFailed) {
        return `${pages} ${needHelper === 1 ? "plays" : "play"} inside a page and need${needHelper === 1 ? "s" : ""} the helper, which didn't start: ${helperStartError || "see server/helper.log"}`;
      }
    }
    return !unsaved && !needHelper && Object.keys(savedMedia.videos).length && videos.visible.length ? "All shown videos are saved." : "";
  },
});

// A video file: the browser downloads it (Downloads), or it's streamed into the picked folder.
async function saveVideoFile(url, nameFrom, kindOfRequest, state, signal, paint, name = "") {
  if (usingPickedDir()) {
    const dir = await pickedKindDir("videos");
    const { type, body, net } = await fetchForSave(url, kindOfRequest, state, signal, paint);
    let file;
    try {
      file = await writeToPickedDir(dir, body, name || fileNameFromUrl(nameFrom, type), { signal });
    } catch (e) {
      net.done(errorOutcome(e, signal), state.received); // the stream stopped part way
      throw e;
    }
    return pickedRecord("videos", file, state.received);
  }
  const net = trackRequest(kindOfRequest, url);
  try {
    const item = await browserDownload(url, downloadPath("videos", name || fileNameFromUrl(nameFrom)), {
      signal,
      onProgress(received, total) {
        state.received = received;
        state.total = total;
        paint();
      },
    });
    net.done("ok", item.fileSize || item.bytesReceived || 0);
    return downloadRecord(item);
  } catch (e) {
    net.done(errorOutcome(e, signal), state.received);
    throw e;
  }
}

async function helperPost(task, body, signal) {
  const res = await trackedFetch("helper", `${HELPER_URL}/v1/tasks/${task}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "omit",
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw helperTaskError(res, data);
  return data;
}

function waitFor(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Stopped", "AbortError"));
    }, { once: true });
  });
}

// The helper downloads it with yt-dlp (progress polled), then the file is fetched from the helper.
async function saveVideoWithHelper(item, state, signal, paint) {
  let job = "";
  const cancel = () => job && helperPost("video-cancel", { job }).catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    state.phase = "starting";
    paint(true);
    let status;
    try {
      status = await helperPost("save-video", { url: item.src }, signal);
    } catch (e) {
      if (e.code === "no_yt_dlp") {
        videos.noYtDlp = true; // the rest fail the same way, without asking
        renderSaveControls("videos");
        e.saveCode = "Needs yt-dlp";
      }
      throw e;
    }
    job = status.job;
    while (status.state !== "done") {
      if (status.state === "error") {
        const error = new Error(status.error.message);
        error.saveCode = status.error.code;
        throw error;
      }
      state.phase = status.state === "processing" ? "joining" : status.state === "waiting" ? "starting" : "downloading";
      state.fraction = status.progress.fraction;
      state.received = status.progress.received;
      state.total = status.progress.total;
      paint(true);
      await waitFor(VIDEO_POLL_MS, signal);
      status = await helperPost("video-status", { job }, signal);
    }
    // From the helper to its folder: quick, it's on this computer.
    state.phase = "copying";
    state.fraction = null;
    state.received = 0;
    state.total = status.file.size || 0;
    paint(true);
    return await saveVideoFile(HELPER_URL + status.file.path, item.src, "helper", state, signal, paint, cleanFileName(status.file.name, status.file.type));
  } finally {
    signal.removeEventListener("abort", cancel);
    if (job && !signal.aborted) helperPost("video-done", { job }).catch(() => {}); // delete the helper's copy
  }
}

// A page's own video file (og:video and friends), so the browser can save it without the helper.
// Player pages (text/html, like YouTube's) aren't files.
function extractVideoFile({ doc, url }) {
  const selector = VIDEO_META.map((p) => `meta[property="${p}"], meta[name="${p}"]`).join(", ");
  const types = [...doc.querySelectorAll('meta[property="og:video:type"], meta[name="twitter:player:stream:content_type"]')]
    .map((m) => (m.getAttribute("content") || "").toLowerCase());
  for (const meta of doc.querySelectorAll(selector)) {
    const src = resolveUrl(meta.getAttribute("content"), url);
    if (!/^https?:/i.test(src || "")) continue;
    if (isVideoFile(src)) return { file: src };
    if (types.length === 1 && types[0].startsWith("video/")) return { file: src, type: types[0] };
  }
  return null;
}

Packrat.registerView({
  id: "videos",
  label: "Videos",
  title: "Thumbnail cards of every video bookmark",
  placement: "media",
  // Removing the "video" tag takes a page back out; a link straight to a video file always stays.
  match: (b, ctx) => ctx.hasTag(b, "video", "videos") || isVideoFile(b.url),
  mount: mountVideos,
  render: renderVideos,
  extract: extractVideoFile,
  dataVersion: 1,
});

// The helper started, stopped, or got yt-dlp: what can be saved changed.
function onHelperChangedForMedia() {
  if (helperInfo && helperInfo.media && helperInfo.media.ytDlp) videos.noYtDlp = false;
  if (helperInfo) videos.helperFailed = false;
  renderSaveControls("videos");
}
