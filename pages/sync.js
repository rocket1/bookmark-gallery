"use strict";

/* ============================================================
   Import & sync (the "Import & sync" menu entry, #panel-sync)
   ============================================================
   Brings saved items from other apps in as ordinary bookmarks, under
   Other Bookmarks › Packrat › <source>. Loaded after bookmarks.js and uses
   its globals (browser, allBookmarks, startJob, showToast, …).

   - Reddit: OAuth ("installed app", code flow with a permanent refresh token)
     through identity.launchWebAuthFlow, then /user/<name>/saved (Reddit returns
     at most the newest 1,000). One-way: only adds. Every item it has seen is
     remembered, so one you delete here isn't added again on the next sync.
   - Instagram / Facebook: their APIs don't expose saved items, so this reads the
     JSON from "Download your information" (a .zip as downloaded, or .json files),
     entirely on this computer.

   Every request here goes without cookies (credentials: "omit"); Reddit sees the
   OAuth token only. Titles from exports and Reddit go in via bookmarks.create only.
*/

const SYNC_ROOT_TITLE = "Packrat";
const SYNC_FOLDERS = { reddit: "Reddit saved", instagram: "Instagram saved", facebook: "Facebook saved" };
const REDDIT_STATE_KEY = "bmgallery::sync::reddit"; // { clientId, username, refreshToken, lastSync, seen: [fullname] }
const REDDIT_SCOPES = "identity history";
const REDDIT_MAX_SEEN = 5000;

const syncEls = {
  redditStatus: document.getElementById("reddit-status"),
  redditConnect: document.getElementById("reddit-connect-btn"),
  redditSync: document.getElementById("reddit-sync-btn"),
  redditDisconnect: document.getElementById("reddit-disconnect-btn"),
  redditSetup: document.getElementById("reddit-setup"),
  redditRedirect: document.getElementById("reddit-redirect"),
  redditRedirectCopy: document.getElementById("reddit-redirect-copy"),
  redditClientId: document.getElementById("reddit-client-id"),
  redditClientSave: document.getElementById("reddit-client-save"),
  redditChangeApp: document.getElementById("reddit-change-app"),
  metaFile: document.getElementById("meta-file"),
  metaStatus: document.getElementById("meta-status"),
};

let redditState = null; // loaded lazily from storage
let syncBusy = false;

async function loadRedditState() {
  if (redditState) return redditState;
  const got = await browser.storage.local.get(REDDIT_STATE_KEY);
  redditState = got[REDDIT_STATE_KEY] || { clientId: "", username: "", refreshToken: "", lastSync: 0, seen: [] };
  return redditState;
}

function saveRedditState() {
  return browser.storage.local.set({ [REDDIT_STATE_KEY]: redditState });
}

// Firefox: https://<hash>.extensions.allizom.org/  Chrome: https://<id>.chromiumapp.org/
function redditRedirectUri() {
  return browser.identity && browser.identity.getRedirectURL ? browser.identity.getRedirectURL() : "";
}

/* ---------- Panel ---------- */

async function renderSyncPanel() {
  const s = await loadRedditState();
  const connected = Boolean(s.refreshToken);
  syncEls.redditRedirect.textContent = redditRedirectUri() || "(this browser doesn't support extension sign-in)";
  syncEls.redditSetup.hidden = Boolean(s.clientId);
  syncEls.redditChangeApp.hidden = !s.clientId || connected;
  syncEls.redditConnect.hidden = !s.clientId || connected;
  syncEls.redditSync.hidden = !connected;
  syncEls.redditDisconnect.hidden = !connected;
  syncEls.redditSync.disabled = syncBusy;
  syncEls.redditConnect.disabled = syncBusy;

  if (connected) {
    const when = s.lastSync ? `last synced ${formatDate(s.lastSync)}` : "not synced yet";
    syncEls.redditStatus.textContent =
      `Connected as u/${s.username} · ${when}. "Sync now" adds anything new you've saved on Reddit ` +
      `(Reddit only lists your newest 1,000 saved items).`;
  } else if (s.clientId) {
    syncEls.redditStatus.textContent =
      "Ready to connect. You'll sign in on Reddit's own page; Packrat gets read-only access to your saved items and username.";
  } else {
    syncEls.redditStatus.textContent = "Not set up yet.";
  }
}

syncEls.redditRedirectCopy.addEventListener("click", async () => {
  const ok = await copyText(redditRedirectUri());
  syncEls.redditRedirectCopy.textContent = ok ? "Copied" : "Couldn't copy";
  setTimeout(() => { syncEls.redditRedirectCopy.textContent = "Copy"; }, 2000);
});

syncEls.redditClientSave.addEventListener("click", async () => {
  const id = syncEls.redditClientId.value.trim();
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(id)) {
    showToast("That doesn't look like a Reddit client ID (the code under the app's name).");
    return;
  }
  await loadRedditState();
  redditState.clientId = id;
  await saveRedditState();
  renderSyncPanel();
});

syncEls.redditChangeApp.addEventListener("click", async () => {
  await loadRedditState();
  redditState.clientId = "";
  await saveRedditState();
  syncEls.redditClientId.value = "";
  renderSyncPanel();
});

syncEls.redditConnect.addEventListener("click", () => runSyncTask(connectReddit));
syncEls.redditSync.addEventListener("click", () => runSyncTask(syncReddit));
syncEls.redditDisconnect.addEventListener("click", () => runSyncTask(disconnectReddit));

async function runSyncTask(task) {
  if (syncBusy) return;
  if (currentJob) return jobBusyMessage();
  syncBusy = true;
  renderSyncPanel();
  try {
    await task();
  } catch (e) {
    console.warn("Packrat: Reddit", e);
    showToast(e.userMessage || `Reddit: ${e.message || e}`);
  } finally {
    syncBusy = false;
    renderSyncPanel();
  }
}

function friendlyError(message) {
  const e = new Error(message);
  e.userMessage = message;
  return e;
}

/* ---------- Reddit ---------- */

async function connectReddit() {
  const s = await loadRedditState();
  if (!browser.identity || !browser.identity.launchWebAuthFlow) throw friendlyError("This browser doesn't support extension sign-in.");
  const redirectUri = redditRedirectUri();
  const stateToken = crypto.getRandomValues(new Uint32Array(4)).join("-");
  const authUrl = "https://www.reddit.com/api/v1/authorize?" + new URLSearchParams({
    client_id: s.clientId, response_type: "code", state: stateToken, redirect_uri: redirectUri,
    duration: "permanent", scope: REDDIT_SCOPES,
  });
  let result;
  try {
    result = await browser.identity.launchWebAuthFlow({ url: authUrl, interactive: true });
  } catch (e) {
    throw friendlyError("Reddit sign-in was closed or failed. Check that the app's redirect uri matches the one shown here.");
  }
  const back = new URL(result);
  const params = back.searchParams;
  if (params.get("state") !== stateToken) throw friendlyError("Reddit sign-in came back with the wrong state; nothing was saved.");
  if (params.get("error")) {
    throw friendlyError(params.get("error") === "access_denied" ? "You declined the Reddit sign-in." : `Reddit said: ${params.get("error")}`);
  }
  const tokens = await redditTokenRequest({ grant_type: "authorization_code", code: params.get("code"), redirect_uri: redirectUri });
  if (!tokens.refresh_token) throw friendlyError("Reddit didn't return a lasting sign-in. Try connecting again.");
  const me = await redditApi("/api/v1/me", tokens.access_token);
  s.refreshToken = tokens.refresh_token;
  s.username = me.name;
  await saveRedditState();
  renderSyncPanel();
  await syncReddit(tokens.access_token);
}

async function redditTokenRequest(form) {
  const response = await trackedFetch("sync", "https://www.reddit.com/api/v1/access_token", {
    method: "POST",
    credentials: "omit",
    headers: {
      Authorization: "Basic " + btoa(`${redditState.clientId}:`), // installed apps have no secret
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(form),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    if (response.status === 401) throw friendlyError("Reddit didn't accept this app's client ID. Check it, or use a different app.");
    throw friendlyError(`Reddit sign-in failed (${data.error || `HTTP ${response.status}`}).`);
  }
  return data;
}

async function redditAccessToken() {
  const s = await loadRedditState();
  try {
    return (await redditTokenRequest({ grant_type: "refresh_token", refresh_token: s.refreshToken })).access_token;
  } catch (e) {
    if (/invalid_grant/.test(e.message)) {
      s.refreshToken = "";
      await saveRedditState();
      throw friendlyError("Reddit access was revoked or expired. Connect again.");
    }
    throw e;
  }
}

async function redditApi(path, accessToken) {
  const response = await trackedFetch("sync", "https://oauth.reddit.com" + path, {
    credentials: "omit",
    headers: { Authorization: `bearer ${accessToken}` },
  });
  if (response.status === 429) throw friendlyError("Reddit is rate-limiting requests right now. Try again in a few minutes.");
  if (!response.ok) throw friendlyError(`Reddit request failed (HTTP ${response.status}).`);
  return response.json();
}

// A saved post or comment -> { key, url, title }, or null for anything else.
function redditItem(child) {
  const d = child && child.data;
  if (!d || !d.permalink) return null;
  const url = "https://www.reddit.com" + d.permalink;
  if (child.kind === "t3") return { key: d.name, url, title: d.title || url };
  if (child.kind === "t1") return { key: d.name, url, title: `Comment on “${d.link_title || "a post"}” in r/${d.subreddit}` };
  return null;
}

async function syncReddit(accessToken = null) {
  const s = await loadRedditState();
  const token = accessToken || await redditAccessToken();
  const items = [];
  let after = "";
  for (let page = 0; page < 10; page++) { // 10 × 100 = Reddit's 1,000 cap
    const q = new URLSearchParams({ limit: "100", raw_json: "1", ...(after ? { after } : {}) });
    const listing = await redditApi(`/user/${encodeURIComponent(s.username)}/saved?${q}`, token);
    for (const child of listing.data.children) {
      const item = redditItem(child);
      if (item) items.push(item);
    }
    after = listing.data.after;
    if (!after) break;
  }

  const seen = new Set(s.seen);
  const fresh = items.filter((item) => !seen.has(item.key));
  // Newest first from Reddit; add oldest first at the top so the folder reads newest-first.
  const { created } = await addImportedBookmarks("reddit", fresh.reverse(), { atTop: true, label: "Adding Reddit saved items" });

  s.seen = [...new Set([...items.map((i) => i.key), ...s.seen])].slice(0, REDDIT_MAX_SEEN);
  s.lastSync = Date.now();
  await saveRedditState();
  finishImportToast(created, "from Reddit", fresh.length);
}

async function disconnectReddit() {
  const s = await loadRedditState();
  if (s.refreshToken) {
    // Best effort: tell Reddit to forget the token too.
    await trackedFetch("sync", "https://www.reddit.com/api/v1/revoke_token", {
      method: "POST",
      credentials: "omit",
      headers: { Authorization: "Basic " + btoa(`${s.clientId}:`), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: s.refreshToken, token_type_hint: "refresh_token" }),
    }).catch(() => {});
  }
  s.refreshToken = "";
  s.username = "";
  await saveRedditState();
  showToast("Disconnected from Reddit. Bookmarks already added stay where they are.");
}

/* ---------- Creating the bookmarks ---------- */

// items: [{ url, title }]. Skips anything already bookmarked anywhere (exact address).
// Returns { created: [ids], folderIds: [ids made for this] }.
async function addImportedBookmarks(source, items, { atTop = false, label = "Importing" } = {}) {
  const existing = new Set(allBookmarks.map((b) => b.url));
  const todo = [];
  for (const item of items) {
    if (!/^https?:\/\//i.test(item.url) || existing.has(item.url)) continue;
    existing.add(item.url);
    todo.push(item);
  }
  if (todo.length === 0) return { created: [], folderIds: [] };

  const folderIds = [];
  const ensure = async (parentId, title) => {
    const children = await browser.bookmarks.getChildren(parentId);
    const found = children.find((c) => !c.url && c.type !== "separator" && c.title.toLowerCase() === title.toLowerCase());
    if (found) return found.id;
    const folder = await browser.bookmarks.create({ parentId, title });
    folderIds.push(folder.id);
    return folder.id;
  };
  const rootId = await ensure(OTHER_BOOKMARKS_ID, SYNC_ROOT_TITLE);
  const folderId = await ensure(rootId, SYNC_FOLDERS[source]);

  const job = startJob(`${label}…`, todo.length);
  const created = [];
  try {
    // One at a time, like every other bulk change here (see CLAUDE.md: no Promise.all per bookmark).
    for (const item of todo) {
      if (job.cancelled) break;
      try {
        const node = await browser.bookmarks.create({
          parentId: folderId,
          title: item.title.slice(0, 500),
          url: item.url,
          ...(atTop ? { index: 0 } : {}),
        });
        created.push(node.id);
      } catch (e) {
        console.warn("Packrat: could not add", item.url, e);
      }
      job.done += 1;
      updateJobBar();
      if (job.done % JOB_CHUNK === 0) await yieldToBrowser();
    }
  } finally {
    endJob();
  }
  lastImport = { created, folderIds };
  return { created, folderIds };
}

let lastImport = null;

// Undo: remove what was just added (and the folders made for it, if now empty).
async function undoLastImport(batch) {
  for (const id of batch.created) await browser.bookmarks.remove(id).catch(() => {});
  for (const id of [...batch.folderIds].reverse()) {
    const children = await browser.bookmarks.getChildren(id).catch(() => null);
    if (children && children.length === 0) await browser.bookmarks.remove(id).catch(() => {});
  }
  showToast(`Removed ${plural(batch.created.length, "bookmark")}.`);
}

function finishImportToast(created, fromWhere, candidates) {
  const batch = lastImport;
  if (created.length) {
    showToast(`Added ${plural(created.length, "bookmark")} ${fromWhere} to Other Bookmarks › ${SYNC_ROOT_TITLE}.`,
      () => undoLastImport(batch));
  } else {
    showToast(candidates ? `Nothing new ${fromWhere}: everything is already bookmarked.` : `Nothing new ${fromWhere}.`);
  }
}

/* ---------- Instagram / Facebook export ---------- */

syncEls.metaFile.addEventListener("change", async () => {
  const files = [...syncEls.metaFile.files];
  syncEls.metaFile.value = "";
  if (!files.length) return;
  if (currentJob) return jobBusyMessage();
  syncEls.metaStatus.textContent = "Reading the export…";
  try {
    const found = { instagram: [], facebook: [] };
    let jsonFiles = 0;
    for (const file of files) {
      for (const { path, text } of await readExportJson(file)) {
        jsonFiles += 1;
        let data;
        try { data = JSON.parse(text); } catch (e) { continue; }
        const { source, items } = parseMetaSaved(path, data);
        if (source) found[source].push(...items);
      }
    }
    const total = found.instagram.length + found.facebook.length;
    if (!total) {
      syncEls.metaStatus.textContent = jsonFiles
        ? "No saved items found in that export. Make sure it's the JSON format and includes Saved (Instagram) or Saved items and collections (Facebook)."
        : "That file doesn't contain any JSON. Request the export in JSON format, not HTML.";
      return;
    }
    const createdAll = [];
    const foldersAll = [];
    const parts = [];
    for (const source of ["instagram", "facebook"]) {
      const items = dedupeByUrl(found[source]);
      if (!items.length) continue;
      const { created, folderIds } = await addImportedBookmarks(source, items, { label: `Importing ${source === "instagram" ? "Instagram" : "Facebook"} saved items` });
      createdAll.push(...created);
      foldersAll.push(...folderIds);
      parts.push(`${items.length.toLocaleString()} ${source === "instagram" ? "Instagram" : "Facebook"} (${created.length.toLocaleString()} new)`);
    }
    lastImport = { created: createdAll, folderIds: foldersAll };
    syncEls.metaStatus.textContent = `Found ${parts.join(" and ")} saved items.`;
    finishImportToast(createdAll, "from the export", total);
  } catch (e) {
    console.warn("Packrat: import", e);
    syncEls.metaStatus.textContent = e.userMessage || `Couldn't read that file: ${e.message || e}`;
  }
});

function dedupeByUrl(items) {
  const seen = new Set();
  return items.filter((i) => (seen.has(i.url) ? false : (seen.add(i.url), true)));
}

// Meta exports write UTF-8 text as if each byte were a Latin-1 character
// ("cafÃ©" for "café"). Undo that when it decodes cleanly.
function fixMetaText(s) {
  if (typeof s !== "string" || !/[Â-ô][\u0080-¿]/.test(s) || /[^\u0000-ÿ]/.test(s)) return s || "";
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
  } catch (e) {
    return s;
  }
}

// Media files in an export point at Meta's CDNs, not at something worth bookmarking.
const META_CDN = /(^|\.)(fbcdn\.net|cdninstagram\.com)$/i;

function metaUrl(raw) {
  if (typeof raw !== "string" || !/^https?:\/\//i.test(raw)) return "";
  try {
    const u = new URL(raw);
    if (META_CDN.test(u.hostname)) return "";
    // l.facebook.com/l.php?u=<real link> wraps outgoing links.
    if (/^l\.(facebook|instagram)\.com$/i.test(u.hostname) && u.searchParams.get("u")) return metaUrl(u.searchParams.get("u"));
    if (/(^|\.)instagram\.com$/i.test(u.hostname)) { u.search = ""; u.hash = ""; }
    return u.href;
  } catch (e) {
    return "";
  }
}

// Finds the saved items in one export JSON file. The exact layout has changed over the
// years, so rather than one fixed path this treats every element of the file's top-level
// arrays as one saved item and looks inside it for a link, a name and a time.
function parseMetaSaved(path, data) {
  const lower = path.toLowerCase();
  const keys = data && typeof data === "object" ? Object.keys(data) : [];
  let source = null;
  if (keys.some((k) => /^saved_saved/.test(k))) source = "instagram";
  else if (keys.some((k) => /^saves/.test(k))) source = "facebook";
  else if (/saved/.test(lower) && /instagram/.test(lower)) source = "instagram";
  else if (/saved/.test(lower) && /facebook|saved_items/.test(lower)) source = "facebook";
  if (!source && !/saved/.test(lower)) return { source: null, items: [] };

  const records = [];
  if (Array.isArray(data)) records.push(...data);
  else for (const k of keys) if (Array.isArray(data[k])) records.push(...data[k]);

  const items = [];
  for (const record of records) {
    const item = metaRecord(record);
    if (!item) continue;
    if (!source) source = /instagram\.com/i.test(item.url) ? "instagram" : "facebook";
    items.push(item);
  }
  for (const item of items) {
    // Instagram's collections name the poster in a "value" field: a bare username.
    if (source === "instagram" && !item.who && /^[\w.]{1,30}$/.test(item.title)) { item.who = item.title; item.title = ""; }
    if (!item.title) item.title = source === "instagram" && item.who ? `Instagram post by @${item.who}` : item.url;
  }
  return { source, items };
}

function metaRecord(record) {
  if (!record || typeof record !== "object") return null;
  const urls = []; // [priority, url]
  let name = "";
  let who = "";
  const walk = (node, key, depth) => {
    if (depth > 8 || node == null) return;
    if (typeof node === "string") {
      const url = metaUrl(node);
      if (url && /^(href|url|uri|link)$/i.test(key)) urls.push([key === "url" ? 1 : 2, url]);
      return;
    }
    if (Array.isArray(node)) return node.forEach((v) => walk(v, key, depth + 1));
    if (typeof node !== "object") return;
    if (node.external_context && typeof node.external_context === "object") {
      const ext = node.external_context;
      const url = metaUrl(ext.url);
      if (url) urls.push([0, url]); // the link someone saved on Facebook
      if (ext.name && !name) name = fixMetaText(ext.name);
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === "external_context") continue;
      if ((k === "name" || k === "value") && typeof v === "string" && !name && !/^https?:/i.test(v)) name = fixMetaText(v);
      walk(v, k, depth + 1);
    }
  };
  walk(record, "", 0);
  if (!urls.length) return null;
  urls.sort((a, b) => a[0] - b[0]);
  // Instagram's saved_posts records: "title" is the poster's username.
  if (typeof record.title === "string") {
    const t = fixMetaText(record.title);
    if (/^[\w.]{1,30}$/.test(t)) who = t;
    else if (!name && !/ saved (a|an|this) /i.test(t)) name = t; // skip "X saved a link."
  }
  return { url: urls[0][1], title: name, who };
}

/* ---------- Reading a .zip (only the JSON files with "saved" in their path) ---------- */

async function readExportJson(file) {
  if (/\.json$/i.test(file.name)) return [{ path: file.name, text: await file.text() }];
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (!(head[0] === 0x50 && head[1] === 0x4b)) throw friendlyError(`"${file.name}" isn't a .zip or .json file.`);
  const entries = await zipEntries(file);
  const wanted = entries.filter((e) => /\.json$/i.test(e.name) && /saved/i.test(e.name));
  const out = [];
  for (const entry of wanted) out.push({ path: entry.name, text: await zipEntryText(file, entry) });
  return out;
}

// Reads the zip's central directory with file.slice, so a multi-gigabyte export
// (with photos) is never loaded into memory; only the small JSON entries are.
async function zipEntries(file) {
  const tailSize = Math.min(file.size, 65557 + 20);
  const tail = new DataView(await file.slice(file.size - tailSize).arrayBuffer());
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw friendlyError(`"${file.name}" isn't a readable .zip file.`);
  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOffset = tail.getUint32(eocd + 16, true);
  if (cdOffset === 0xffffffff || count === 0xffff) { // Zip64: the real numbers are in the Zip64 record
    const loc = eocd - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== 0x07064b50) throw friendlyError("Unsupported .zip format.");
    const z64Offset = Number(tail.getBigUint64(loc + 8, true));
    const z64 = new DataView(await file.slice(z64Offset, z64Offset + 56).arrayBuffer());
    count = Number(z64.getBigUint64(32, true));
    cdSize = Number(z64.getBigUint64(40, true));
    cdOffset = Number(z64.getBigUint64(48, true));
  }
  const cd = new DataView(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const decoder = new TextDecoder();
  const entries = [];
  for (let p = 0, n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const method = cd.getUint16(p + 10, true);
    let compSize = cd.getUint32(p + 20, true);
    let size = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true);
    const extraLen = cd.getUint16(p + 30, true);
    const commentLen = cd.getUint16(p + 32, true);
    let localOffset = cd.getUint32(p + 42, true);
    const name = decoder.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
    // Zip64 extra field (id 1): 64-bit sizes / offset, in that order, for the ones maxed out above.
    for (let x = p + 46 + nameLen; x + 4 <= p + 46 + nameLen + extraLen; ) {
      const id = cd.getUint16(x, true);
      const len = cd.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (size === 0xffffffff) { size = Number(cd.getBigUint64(q, true)); q += 8; }
        if (compSize === 0xffffffff) { compSize = Number(cd.getBigUint64(q, true)); q += 8; }
        if (localOffset === 0xffffffff) { localOffset = Number(cd.getBigUint64(q, true)); }
      }
      x += 4 + len;
    }
    entries.push({ name, method, compSize, size, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function zipEntryText(file, entry) {
  if (entry.size > 200 * 1024 * 1024) throw friendlyError(`"${entry.name}" is too large to read.`);
  const header = new DataView(await file.slice(entry.localOffset, entry.localOffset + 30).arrayBuffer());
  if (header.getUint32(0, true) !== 0x04034b50) throw friendlyError("The .zip file looks damaged.");
  const start = entry.localOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  const blob = file.slice(start, start + entry.compSize);
  if (entry.method === 0) return blob.text();
  if (entry.method !== 8) throw friendlyError(`"${entry.name}" uses an unsupported compression method.`);
  const stream = blob.stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Response(stream).text();
}
