"use strict";

// Chrome (MV3) has the same promise-based API under `chrome`.
if (typeof globalThis.browser === "undefined") globalThis.browser = chrome;
// Only Firefox has getBrowserInfo (and bookmark separators).
const IS_FIREFOX = typeof browser.runtime.getBrowserInfo === "function";
const SUPPORTS_SEPARATORS = IS_FIREFOX;

/* ============================================================
   Constants
   ============================================================ */

let ROW_HEIGHT = 116;        // bookmark rows; set by applyFontSize() from FONT_SIZES (= --row-height in CSS)
let HEADER_HEIGHT = 58;      // domain/folder header rows; likewise (= --header-height)
const FOLDER_INDENT_PX = 22; // per nesting level in the Folders view
const ROW_THUMB_PX = 68;     // a list row's preview image (.row-thumb in CSS)
const BUFFER_ROWS = 6;       // extra rows rendered above/below viewport
const MAX_CONCURRENT_FETCHES = 4;
const FETCH_TIMEOUT_MS = 8000;
const CACHE_PREFIX = "bmgallery::og::";
const PREFS_KEY = "bmgallery::prefs";
const TRASH_KEY = "bmgallery::trash";
// The built-in root folders have different ids per browser (Firefox
// "unfiled_____", Chrome "2", …); detectRootFolders() fills these in from the
// tree before anything uses them.
let ROOT_FOLDER_ID = "root________";
let OTHER_BOOKMARKS_ID = "unfiled_____"; // "Other Bookmarks" — restore fallback, Smart Cleanup's home
let TOOLBAR_ID = "toolbar_____";
let BUILT_IN_FOLDERS = new Set();         // the root and every folder directly under it
const FOLDER_REMAP_KEY = "bmgallery::folderRemap"; // deleted folder id -> id of the folder recreated for it
// Bulk removals move bookmarks into a temporary "staging" folder and delete
// that folder in one call — see removeBookmarks for why.
const STAGING_TITLE = "Packrat — removing…";
// Staging folders left under earlier names still count as staging.
const STAGING_TITLES = new Set([STAGING_TITLE, "Bookmark Gallery — removing…"]);
// Smart cleanup files bookmarks into Other Bookmarks › Smart Cleanup › <page-type tag>.
const SMART_ROOT_TITLE = "Smart Cleanup";
const UNTAGGED_TITLE = "Untagged";
// Folders it made before tags replaced categories had these names; it keeps filling those.
const SMART_LEGACY_TITLES = new Map([
  ["Articles", "News & Articles"], ["Code", "Code & Dev"], ["Reference", "Reference & Docs"],
  ["Social media", "Social Media"], [UNTAGGED_TITLE, "Uncategorized"],
]);
let SMART_LOOSE_PARENTS = new Set(); // the built-in folders except the toolbar (Menu, Other, Mobile)
const PENDING_REMOVAL_KEY = "bmgallery::pendingRemoval"; // { folderId, batchId } while a staging folder exists
const STAGING_FLUSH = 500; // delete the staging folder after this many moves
const TOAST_MS = 12000;
const IMAGE_DIM_PREFIX = "bmgallery::img::"; // image url -> { w, h } or { failed }
const IMAGE_RETRY_MS = 24 * 60 * 60 * 1000;   // failed images are retried after a day
const IMAGE_DIMS_VERSION = 2;                 // bump to re-probe everything (v2: placeholder detection)
// A redirect to a URL like this means the host swapped in a "this image was
// deleted" picture (e.g. imgur → /removed.png, Flickr → photo_unavailable.png).
const PLACEHOLDER_URL = /removed|deleted|unavailable|not[-_]?found|missing|no[-_]?image|placeholder|\b404\b/i;
const PROBE_CONCURRENCY = 6;
const PROBE_PER_HOST = 2;
const PROBE_MAX_BYTES = 512 * 1024;           // give up on header parsing after this much
const IMAGE_GAP_PX = 14;                      // must match .images-masonry / .images-column gap
const IMAGE_CAPTION_PX = 32;                  // must match .image-card-caption height
const SHIMMER_MS = 1300;        // must match the shimmer animation duration in the CSS
const CLEANUP_PAGE_SIZE = 100; // Clean up lists render this many at a time ("Show more" adds another page)
// Optional local helper server (server/ in the repo, not shipped). Probed when
// Insights opens; its features stay hidden unless it answers. Port must match server/index.js.
const HELPER_URL = "http://127.0.0.1:41777";
const HELPER_PROBE_MS = 15000;                       // re-probe at most this often
const HELPER_RESULT_KEY = "bmgallery::helper::describe"; // last "describe my collection" answer
const HELPER_SEEN_KEY = "bmgallery::helper::seen";       // set once the helper has answered here
// Native messaging host that starts the helper (server/launcher). Must match HOST_NAME in install.js.
const HELPER_HOST = "io.github.rocket1.packrat_helper";
const SITE_DESC_PREFIX = "bmgallery::aisite::";          // url -> AI analysis of that site
const TAGS_PREFIX = "bmgallery::tags::";                 // url -> { tags, removed, ai? } (Packrat's own tags)
const OLD_LABELS_PREFIX = "bmgallery::labels::";         // the same, from the unreleased "labels" build; moved on load
const MAX_TAG_VOCABULARY = 300;                          // most-used added tags sent along with "Analyze with AI"
const NET_STATS_KEY = "bmgallery::netstats";             // counts of the requests Packrat makes (Insights › Network use)
const AI_STATS_KEY = "bmgallery::aistats";               // token usage of the helper's AI tasks (Insights › AI)
const SAVED_IMAGES_KEY = "bmgallery::savedImages";       // image url -> { at, path, bytes, download?, picked? } once Media › Images › Save saved it
const SAVED_VIDEOS_KEY = "bmgallery::savedVideos";       // video bookmark url -> the same, from Media › Videos › Save
const NET_MAX_HOSTS = 400;                               // sites kept in those counts (the busiest)
const NET_MAX_DAYS = 60;                                 // days kept in the per-day counts

// Query params that only track where a click came from — ignored when
// deciding whether two bookmarks point at the same page.
const TRACKING_PARAM = /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|ref_src)$/i;

const PIE_COLORS = [
  "#5ea1ff", "#4fd1a5", "#ffce45", "#ff6b6b", "#a78bfa",
  "#ff9f43", "#38bdf8", "#f472b6", "#84cc16", "#f97316",
];

// Domains that strongly imply a category, checked when we don't have (or
// need to double-check) richer signals from the page itself.
const DOMAIN_CATEGORY_RULES = [
  { category: "Images", pattern: /(^|\.)(imgur\.com|redd\.it|giphy\.com|tenor\.com|flickr\.com|staticflickr\.com|500px\.com|unsplash\.com|pexels\.com|imgbb\.com|postimg\.cc|pinimg\.com|pixabay\.com)$/i },
  { category: "Video", pattern: /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|twitch\.tv|dailymotion\.com)$/i },
  { category: "Music", pattern: /(^|\.)(spotify\.com|soundcloud\.com|bandcamp\.com|music\.apple\.com)$/i },
  { category: "Social Media", pattern: /(^|\.)(twitter\.com|x\.com|facebook\.com|instagram\.com|threads\.net|linkedin\.com|tiktok\.com)$/i },
  { category: "Forum", pattern: /(^|\.)(reddit\.com|stackoverflow\.com|.*\.stackexchange\.com|discourse\.org)$/i },
  { category: "Shopping", pattern: /(^|\.)(amazon\.[a-z.]+|etsy\.com|ebay\.[a-z.]+|walmart\.com|target\.com|shopify\.com)$/i },
  { category: "Code & Dev", pattern: /(^|\.)(github\.com|gitlab\.com|npmjs\.com|developer\.mozilla\.org|bitbucket\.org)$/i },
  { category: "Reference & Docs", pattern: /(^|\.)(wikipedia\.org)$/i },
  { category: "News & Articles", pattern: /(^|\.)(nytimes\.com|cnn\.com|bbc\.co\.uk|bbc\.com|reuters\.com|theguardian\.com|washingtonpost\.com|npr\.org|apnews\.com)$/i },
  { category: "Blog", pattern: /(medium\.com|substack\.com|wordpress\.com|blogspot\.com)$/i },
];

// Bot-check / interstitial pages some sites serve to anonymous requests.
// Their title must never replace a bookmark's real title.
const BOT_CHECK_TITLE = /prove your humanity|just a moment\.\.\.|attention required!? \| cloudflare|verify(ing)? you are (a )?human|are you a robot|robot or human\?|security check|access denied|pardon our interruption|checking your browser|ddos-guard/i;

// Reddit answers anonymous page requests with a "Prove your humanity" page,
// but its official oEmbed endpoint (meant for embedding posts) still works.
// It needs a /r/<sub>/comments/<id> URL (bare /comments/<id> is rejected).
const REDDIT_POST_URL = /^https?:\/\/(?:www\.|old\.|new\.|np\.|m\.)?reddit\.com\/r\/[^/]+\/comments\/[a-z0-9]+/i;

const KEYWORD_CATEGORY_RULES = [
  { category: "Recipes", pattern: /\brecipes?\b|\bingredients\b|\bprep time\b|\bcook time\b/i },
  { category: "News & Articles", pattern: /\bbreaking news\b/i },
];

// The page-type guess (detectCategory) is only shown as an automatic tag; "Other" gives none.
// In Smart cleanup's folder order.
const TYPE_TAGS = new Map([
  ["Recipes", "recipes"], ["News & Articles", "articles"], ["Video", "video"], ["Images", "images"],
  ["Music", "music"], ["Social Media", "social media"], ["Shopping", "shopping"], ["Code & Dev", "code"],
  ["Reference & Docs", "reference"], ["Forum", "forum"], ["Blog", "blog"],
]);
// Automatic tags for kinds of file, matched by address (see kindTagsOf).
const KIND_TAGS = ["pdf", "local file"];

/* ============================================================
   State
   ============================================================ */

let allBookmarks = [];        // full flattened list, fixed order
let filteredBookmarks = [];   // after search + tag filter
let displayList = [];         // what the virtual scroller renders: bookmark rows and/or group headers
let ogCache = new Map();      // in-memory mirror of browser.storage.local, url -> record
let imageDims = new Map();    // image url -> { w, h, at } or { failed: true, at }
let domainIcons = new Map();  // hostname -> icon URL a fetched page of that site declared
let siteDescriptions = new Map(); // url -> { text, kind, audience, author, published, points, model, at, source } from the helper (persisted; older ones are text only)
let netStats = emptyNetStats();   // see "Network use" (persisted)
let aiStats = emptyAiStats();     // see "AI: model and usage" (persisted)
let tagsByUrl = new Map();        // url -> { tags, removed, ai? } (persisted; removed = hidden automatic tags, and ones the AI won't add back; ai = which tags came from the AI)

let viewMode = "list";        // "list" | "domain" | "folders"
let expandedDomains = new Set();
let expandedFolders = null;   // Folders view; defaults to Menu + Toolbar once the roots are known
let bookmarkTree = null;      // root node from getTree(), for the Folders view
let filterActive = false;     // search text or tag filter in use
let rowOffsets = [0];         // rowOffsets[i] = top of displayList[i]; last entry = total height
let selectedTags = new Set(); // tag filter
let tagMatch = "all";          // "all": bookmarks need every selected tag; "some": at least one (persisted)
let hideBrokenImages = false;  // Images tab "Hide broken" checkbox (persisted)
let mediaSaveFolder = "Packrat"; // Media › Save: folder inside Downloads ("" = Downloads itself), then Images/ or Videos/ (persisted)
let mediaSaveAsk = false;      // Media › Save: ask where to save each file instead (persisted)
let mediaTab = "images";       // the Media tab last shown, where the menu entry goes back to (persisted)
let savedMedia = { images: {}, videos: {} }; // what Media › Save saved: image url / video bookmark url -> { at } (persisted)
let viewPrefs = {};            // view plugin id -> { name: value }, via ctx.getPref / ctx.setPref (persisted)
let aiModel = "";              // model the helper should use ("" = its default); Insights › AI (persisted)
let aiEffort = "";             // effort level likewise ("" = its default) (persisted)
let insightsLayout = { order: [], hidden: [] }; // widget ids, by data-widget (persisted)
let sortMode = "default";

let trash = [];                    // removed-bookmark batches, newest first (persisted)
let folderRemap = {};              // see FOLDER_REMAP_KEY — so later restores reuse a recreated folder
let dupeKeepChoice = new Map();    // duplicate group key -> bookmark id to keep
let brokenSelection = new Set();   // bookmark ids ticked in the broken-links list
let cleanupRenderScheduled = false;
let dupesShown = CLEANUP_PAGE_SIZE;
let brokenShown = CLEANUP_PAGE_SIZE;
let toastTimerId = null;
let toastUndoAction = null;
let smartScope = "loose";      // Smart cleanup: "loose" | "everything"

let fetchQueue = [];
let queuedByUrl = new Map(); // url -> queue item, so enqueueing 30k bookmarks isn't O(n²)
let listQueueItems = new Set();    // queued items owned by the Bookmarks list (rows in view)
let inFlightListItems = new Set(); // list items currently being fetched
let activeFetches = 0;
let activeBulkFetches = 0;
let hostsInFlight = new Set(); // hostnames currently being fetched (max 1 request per host at a time)

let activeTab = "list";
let insightsRenderScheduled = false;
let imagesRenderScheduled = false;
let bulkCheckRunning = false; // true once "Check remaining" (header) has been started
let queuePaused = false;      // true while the user has paused fetching

/* ============================================================
   DOM references
   ============================================================ */

const scrollContainer = document.getElementById("scroll-container");
const spacer = document.getElementById("spacer");
const visibleRowsEl = document.getElementById("visible-rows");
const stickyHeaderEl = document.getElementById("sticky-header");
const filterCount = document.getElementById("filter-count");
const searchInput = document.getElementById("search-input");
const tagFilterEl = document.getElementById("tag-filter");
const tagFilterBtn = document.getElementById("tag-filter-btn");
const tagFilterLabel = document.getElementById("tag-filter-label");
const tagFilterMenu = document.getElementById("tag-filter-menu");
const tagFilterSearch = document.getElementById("tag-filter-search");
const tagFilterOptions = document.getElementById("tag-filter-options");
const tagFilterEmpty = document.getElementById("tag-filter-empty");
const tagFilterClear = document.getElementById("tag-filter-clear");
const tagFilterMatch = document.getElementById("tag-filter-match");
const refreshAllBtn = document.getElementById("refresh-all-btn");
const viewButtons = [...document.querySelectorAll(".view-btn")];
const expandToggleBtn = document.getElementById("expand-toggle-btn");
const clearFiltersBtn = document.getElementById("clear-filters-btn");
const emptyState = document.getElementById("empty-state");
const checkStatusLabel = document.getElementById("check-status-label");
const checkFill = document.getElementById("check-fill");
const checkToggleBtn = document.getElementById("check-toggle-btn");

const tabBtnList = document.getElementById("tab-btn-list");
const tabBtnInsights = document.getElementById("tab-btn-insights");
const tabBtnMedia = document.getElementById("tab-btn-media");
const tabBtnImages = document.getElementById("tab-btn-images"); // a tab on the Media page
const viewsBtn = document.getElementById("views-btn");
const viewsBtnLabel = document.getElementById("views-btn-label");
const viewsListEl = document.getElementById("views-list");
const panelList = document.getElementById("panel-list");
const panelInsights = document.getElementById("panel-insights");
const panelMedia = document.getElementById("panel-media");
const panelImages = document.getElementById("panel-images");
const coverageLabel = document.getElementById("insights-coverage-label");
const imagesCountLabel = document.getElementById("images-count-label");
const imagesMasonryEl = document.getElementById("images-masonry");
const imagesEmptyState = document.getElementById("images-empty-state");
const sortSelectEl = document.getElementById("sort-select");

const tabBtnCleanup = document.getElementById("tab-btn-cleanup");
const panelCleanup = document.getElementById("panel-cleanup");
const panelSync = document.getElementById("panel-sync");
const tabBtnSync = document.getElementById("tab-btn-sync");
const dupesSummary = document.getElementById("dupes-summary");
const dupesList = document.getElementById("dupes-list");
const dupesRemoveAllBtn = document.getElementById("dupes-remove-all-btn");
const brokenSummary = document.getElementById("broken-summary");
const brokenList = document.getElementById("broken-list");
const brokenSelectDeadBtn = document.getElementById("broken-select-dead-btn");
const brokenSelectNoneBtn = document.getElementById("broken-select-none-btn");
const brokenRecheckBtn = document.getElementById("broken-recheck-btn");
const brokenRemoveBtn = document.getElementById("broken-remove-btn");
const trashList = document.getElementById("trash-list");
const smartSummary = document.getElementById("smart-summary");
const smartPlan = document.getElementById("smart-plan");
const smartRunBtn = document.getElementById("smart-run-btn");
const smartScopeInputs = [...document.querySelectorAll('input[name="smart-scope"]')];
const repairSection = document.getElementById("repair-section");
const repairSummary = document.getElementById("repair-summary");
const repairBtn = document.getElementById("repair-btn");
const emptyFoldersSummary = document.getElementById("empty-folders-summary");
const emptyFoldersList = document.getElementById("empty-folders-list");
const emptyFoldersRestoreBtn = document.getElementById("empty-folders-restore-btn");
const emptyFoldersDeleteBtn = document.getElementById("empty-folders-delete-btn");
const trashEmptyBtn = document.getElementById("trash-empty-btn");
const toastEl = document.getElementById("toast");
const toastMessage = document.getElementById("toast-message");
const toastUndoBtn = document.getElementById("toast-undo-btn");
const toastCloseBtn = document.getElementById("toast-close-btn");
const jobBar = document.getElementById("job-bar");
const jobLabel = document.getElementById("job-label");
const jobCount = document.getElementById("job-count");
const jobFill = document.getElementById("job-fill");
const jobCancelBtn = document.getElementById("job-cancel-btn");

/* ============================================================
   Bookmark loading
   ============================================================ */

// folderId -> { name, hasSubfolders } for every folder; rebuilt with allBookmarks.
let folderInfo = new Map();
let brokenSeparatorCount = 0; // see isBrokenSeparator; rebuilt with allBookmarks

// Firefox reports separator lines with url "data:" (and type "separator").
// They're not bookmarks: never list them, de-duplicate them, or count them.
const isSeparatorNode = (node) => node.type === "separator";
// Earlier versions treated separators as bookmarks; removing and restoring
// one turned it into a blank bookmark pointing at "data:". Those can be
// turned back into separators (Clean up → Repair).
const isBrokenSeparator = (node) =>
  SUPPORTS_SEPARATORS && node.url === "data:" && !node.title && !isSeparatorNode(node) && !node.children;
// Same test for trash entries saved by those versions.
const isSeparatorItem = (item) => item.kind === "separator" || (!item.kind && item.url === "data:" && !item.title);

function flattenBookmarks(nodes, out = [], path = []) {
  for (const node of nodes) {
    if (isSeparatorNode(node)) continue;
    if (isBrokenSeparator(node)) {
      brokenSeparatorCount += 1;
      continue;
    }
    if (node.url && !node.url.startsWith("place:")) {
      out.push({
        id: node.id,
        parentId: node.parentId,
        title: node.title || node.url,
        url: node.url,
        dateAdded: node.dateAdded || 0,
        folderPath: path.join(" › "),
        // 1 = loose in Bookmarks Menu / Toolbar / Other Bookmarks;
        // 2+ = filed inside one of the user's own folders.
        folderDepth: path.length,
      });
    }
    if (node.children) {
      const before = out.length;
      if (node.children.length > 0) {
        // The invisible root has an empty title; everything below it
        // ("Bookmarks Toolbar", "Other Bookmarks", ...) becomes the path.
        flattenBookmarks(node.children, out, node.title ? [...path, node.title] : path);
      }
      const subfolders = node.children.filter((c) => c.children);
      folderInfo.set(node.id, {
        name: node.title,
        parentId: node.parentId,
        path: [...path, node.title].join(" › "),
        childCount: node.children.length,
        hasSubfolders: subfolders.length > 0,
        bookmarkCount: out.length - before, // anywhere inside, including subfolders
        folderCount: subfolders.reduce((n, c) => n + 1 + folderInfo.get(c.id).folderCount, 0),
      });
    }
  }
  return out;
}

// Firefox: root________ › menu / toolbar / unfiled / mobile.
// Chrome:  0 › 1 Bookmarks bar / 2 Other bookmarks / 3 Mobile bookmarks
// (newer versions also tag them with folderType, and may add account copies).
function detectRootFolders(root) {
  const tops = root.children || [];
  const find = (firefoxId, folderType, chromeId) =>
    (tops.find((c) => c.id === firefoxId) || tops.find((c) => c.folderType === folderType) ||
     tops.find((c) => c.id === chromeId) || {}).id;
  ROOT_FOLDER_ID = root.id;
  OTHER_BOOKMARKS_ID = find("unfiled_____", "other", "2") || OTHER_BOOKMARKS_ID;
  TOOLBAR_ID = find("toolbar_____", "bookmarks-bar", "1") || TOOLBAR_ID;
  BUILT_IN_FOLDERS = new Set([root.id, ...tops.map((c) => c.id)]);
  SMART_LOOSE_PARENTS = new Set(tops.map((c) => c.id).filter((id) => id !== TOOLBAR_ID));
  if (!expandedFolders) expandedFolders = new Set(["menu________", TOOLBAR_ID]);
}

async function loadBookmarks({ keepScroll = false } = {}) {
  const tree = await browser.bookmarks.getTree();
  detectRootFolders(tree[0]);
  folderInfo = new Map();
  brokenSeparatorCount = 0;
  bookmarkTree = tree[0];
  allBookmarks = flattenBookmarks(tree);
  applyFilters({ keepScroll });
  renderCheckStatus();
}

// Bookmarks can change underneath us — from our own removes/restores or
// from Firefox itself — so reload (debounced, since a bulk remove fires
// one event per bookmark) and refresh whichever tab is showing.
let bookmarksReloadId = null;
function scheduleBookmarksReload() {
  // During a bulk job every remove/create fires an event; reloading 30k
  // bookmarks over and over is what used to freeze the page. endJob()
  // calls this once when the job is done instead.
  if (currentJob) return;
  clearTimeout(bookmarksReloadId);
  bookmarksReloadId = setTimeout(async () => {
    await loadBookmarks({ keepScroll: true });
    scheduleInsightsRender();
    scheduleImagesRender();
    if (viewsById.has(activeTab)) scheduleViewRender(viewsById.get(activeTab));
    if (activeTab === "cleanup") renderCleanup(); // already debounced; don't add the throttle delay
  }, 250);
}

/* ============================================================
   Persistent storage (browser.storage.local)
   ============================================================ */

function cacheKey(url) {
  return CACHE_PREFIX + url;
}

// Everything is loaded into memory once at startup, so reads stay
// synchronous; writes go to storage in the background.
async function loadStorage() {
  const stored = await browser.storage.local.get(null);
  const staleKeys = [];
  const oldLabels = [];
  for (const [key, value] of Object.entries(stored)) {
    if (key.startsWith(CACHE_PREFIX)) {
      // Older versions saved bot-check pages ("Prove your humanity") as real
      // previews — forget those so they get fetched again properly.
      if (value && value.status === "ok" && BOT_CHECK_TITLE.test(value.ogTitle || "")) {
        staleKeys.push(key);
        continue;
      }
      ogCache.set(key.slice(CACHE_PREFIX.length), value);
    }
    else if (key.startsWith(IMAGE_DIM_PREFIX)) imageDims.set(key.slice(IMAGE_DIM_PREFIX.length), value);
    else if (key.startsWith(SITE_DESC_PREFIX)) siteDescriptions.set(key.slice(SITE_DESC_PREFIX.length), value);
    else if (key.startsWith(TAGS_PREFIX) && value && Array.isArray(value.tags)) tagsByUrl.set(key.slice(TAGS_PREFIX.length), value);
    else if (key.startsWith(OLD_LABELS_PREFIX)) oldLabels.push([key, value]);
  }
  for (const [key, value] of oldLabels) {
    const url = key.slice(OLD_LABELS_PREFIX.length);
    if (!tagsByUrl.has(url) && value && Array.isArray(value.labels)) {
      const entry = { tags: value.labels, removed: Array.isArray(value.removed) ? value.removed : [] };
      tagsByUrl.set(url, entry);
      browser.storage.local.set({ [TAGS_PREFIX + url]: entry }).catch(() => {});
    }
    staleKeys.push(key);
  }

  const prefs = stored[PREFS_KEY] || {};
  viewMode = prefs.viewMode || (prefs.groupMode ? "domain" : "list");
  expandedDomains = new Set(prefs.expandedDomains || []);
  if (prefs.expandedFolders) expandedFolders = new Set(prefs.expandedFolders);
  sortMode = prefs.sortMode || "default";
  tagMatch = prefs.tagMatch === "some" ? "some" : "all";
  hideBrokenImages = prefs.hideBrokenImages === true;
  // imagesSaveFolder / imagesSaveAsk: the same settings when only images could be saved (…/Images included).
  const folder = typeof prefs.mediaSaveFolder === "string" ? prefs.mediaSaveFolder
    : typeof prefs.imagesSaveFolder === "string" ? prefs.imagesSaveFolder.replace(/\/?Images\/?$/i, "") : null;
  if (folder !== null) mediaSaveFolder = cleanSaveFolder(folder);
  mediaSaveAsk = (prefs.mediaSaveAsk ?? prefs.imagesSaveAsk) === true;
  if (typeof prefs.mediaTab === "string") mediaTab = prefs.mediaTab;
  viewPrefs = prefs.viewPrefs && typeof prefs.viewPrefs === "object" ? prefs.viewPrefs : {};
  aiModel = typeof prefs.aiModel === "string" ? prefs.aiModel : "";
  aiEffort = typeof prefs.aiEffort === "string" ? prefs.aiEffort : "";
  if (prefs.insightsLayout && Array.isArray(prefs.insightsLayout.order) && Array.isArray(prefs.insightsLayout.hidden)) {
    insightsLayout = { order: prefs.insightsLayout.order, hidden: prefs.insightsLayout.hidden };
  }
  applyTheme(prefs.theme || "midnight");
  applyFontSize(prefs.fontSize || "large");
  if (staleKeys.length) browser.storage.local.remove(staleKeys).catch(() => {});
  trash = Array.isArray(stored[TRASH_KEY]) ? stored[TRASH_KEY] : [];
  folderRemap = stored[FOLDER_REMAP_KEY] || {};
  helperResult = stored[HELPER_RESULT_KEY] || null;
  savedMedia = { images: stored[SAVED_IMAGES_KEY] || {}, videos: stored[SAVED_VIDEOS_KEY] || {} };
  const savedAi = stored[AI_STATS_KEY];
  if (savedAi && savedAi.total && savedAi.models && savedAi.tasks) aiStats = { taskModels: {}, ...savedAi }; // taskModels is newer
  const savedNet = stored[NET_STATS_KEY];
  if (savedNet && savedNet.kinds && savedNet.results && savedNet.days && savedNet.hosts) netStats = savedNet;
  // Saved AI results also mean this person has run the helper (before the "seen" flag existed).
  helperSeen = Boolean(stored[HELPER_SEEN_KEY] || helperResult || siteDescriptions.size);

  await migrateLocalStorageCache();
  ogCache.forEach((record, url) => noteDomainIcon(url, record));
}

// Earlier versions cached previews in localStorage (~5 MB quota). Move
// any of those entries over once, then drop them from localStorage.
async function migrateLocalStorageCache() {
  const toStore = {};
  const oldKeys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(CACHE_PREFIX)) continue;
    oldKeys.push(key);
    const url = key.slice(CACHE_PREFIX.length);
    if (ogCache.has(url)) continue;
    try {
      const record = JSON.parse(localStorage.getItem(key));
      ogCache.set(url, record);
      toStore[key] = record;
    } catch (e) {
      // Corrupt entry — just drop it.
    }
  }
  if (oldKeys.length === 0) return;
  await browser.storage.local.set(toStore);
  oldKeys.forEach((key) => localStorage.removeItem(key));
}

function noteDomainIcon(url, record) {
  if (record && record.icon) {
    const host = hostnameOf(url);
    if (host && !domainIcons.has(host)) domainIcons.set(host, record.icon);
  }
}

function readCache(url) {
  return ogCache.get(url) || null;
}

function writeCache(url, record) {
  ogCache.set(url, record);
  noteDomainIcon(url, record);
  browser.storage.local.set({ [cacheKey(url)]: record }).catch((e) => {
    console.warn("Packrat: could not persist cache for", url, e);
  });
}

function clearAllCache() {
  const keys = [...ogCache.keys()].map(cacheKey);
  ogCache.clear();
  browser.storage.local.remove(keys).catch((e) => {
    console.warn("Packrat: could not clear cache", e);
  });
}

function savePrefs() {
  browser.storage.local
    .set({ [PREFS_KEY]: { viewMode, expandedDomains: [...expandedDomains], expandedFolders: [...expandedFolders], sortMode, tagMatch, hideBrokenImages, mediaSaveFolder, mediaSaveAsk, mediaTab, viewPrefs, aiModel, aiEffort, insightsLayout, theme, fontSize } })
    .catch((e) => console.warn("Packrat: could not save preferences", e));
}

function saveTrash() {
  return browser.storage.local.set({ [TRASH_KEY]: trash });
}

function saveFolderRemap() {
  return browser.storage.local.set({ [FOLDER_REMAP_KEY]: folderRemap });
}

/* ============================================================
   Page-type detection ("category" internally). Users only see it as an
   automatic tag (TYPE_TAGS); the Images tab and view plugins match on it.
   ============================================================ */

// Every JSON-LD block on the page, parsed once — category detection and
// view plugins' extract() both read it.
function parseJsonLd(doc) {
  const items = [];
  doc.querySelectorAll('script[type="application/ld+json"]').forEach((script) => {
    try {
      const data = JSON.parse(script.textContent);
      items.push(...(Array.isArray(data) ? data : [data]));
    } catch (e) {
      // Malformed JSON-LD is common in the wild — ignore and move on.
    }
  });
  return items;
}

function extractJsonLdTypes(items) {
  const types = [];
  items.forEach((item) => collectJsonLdTypes(item, types));
  return types;
}

function collectJsonLdTypes(item, out) {
  if (!item || typeof item !== "object") return;
  if (item["@type"]) {
    const t = item["@type"];
    if (Array.isArray(t)) out.push(...t);
    else out.push(t);
  }
  if (Array.isArray(item["@graph"])) {
    item["@graph"].forEach((sub) => collectJsonLdTypes(sub, out));
  }
}

/**
 * Best-effort category guess. Works with whatever signals are available —
 * pass jsonLdTypes/ogType when we've actually fetched the page, or leave
 * them empty for a lighter domain/title-only guess on unfetched bookmarks.
 */
function detectCategory({ url = "", hostname = "", title = "", description = "", ogType = "", jsonLdTypes = [] }) {
  const lowerHost = hostname.toLowerCase();

  // A URL that IS an image is the strongest possible signal — no page
  // fetch needed to know that.
  if (isDirectImageUrl(url)) return "Images";

  if (jsonLdTypes.some((t) => /recipe/i.test(t))) return "Recipes";
  if (jsonLdTypes.some((t) => /newsarticle|reportagenewsarticle/i.test(t))) return "News & Articles";
  if (jsonLdTypes.some((t) => /product|offer/i.test(t))) return "Shopping";

  if (/^image/i.test(ogType)) return "Images";
  if (/^video/i.test(ogType)) return "Video";
  if (/^music/i.test(ogType)) return "Music";
  if (ogType === "article") return "News & Articles";
  if (ogType === "product") return "Shopping";
  if (ogType === "profile") return "Social Media";

  for (const rule of DOMAIN_CATEGORY_RULES) {
    if (rule.pattern.test(lowerHost)) return rule.category;
  }

  const haystack = `${title} ${description}`;
  for (const rule of KEYWORD_CATEGORY_RULES) {
    if (rule.pattern.test(haystack)) return rule.category;
  }

  return "Other";
}

// Categories are asked for constantly (tags, filters, Insights, Images) across
// every bookmark; remember each answer until its cache record changes.
const categoryMemo = new Map(); // url -> { record, title, category }

function getCategoryForBookmark(bookmark) {
  const record = readCache(bookmark.url);
  const memo = categoryMemo.get(bookmark.url);
  if (memo && memo.record === record && memo.title === bookmark.title) return memo.category;
  const category = computeCategoryForBookmark(bookmark, record);
  categoryMemo.set(bookmark.url, { record, title: bookmark.title, category });
  return category;
}

function computeCategoryForBookmark(bookmark, record) {
  // While a checked bookmark is being re-fetched, keep its old category.
  if (record && record.status === "loading" && record.previous) record = record.previous;
  if (record && record.status === "ok" && record.category) {
    return record.category;
  }
  // Nothing fetched yet (or it failed/was skipped) — fall back to a
  // lighter guess using just the URL, domain, and bookmark title.
  return detectCategory({
    url: bookmark.url,
    hostname: hostnameOf(bookmark.url),
    title: bookmark.title,
  });
}

/* ============================================================
   OpenGraph fetching, with a small concurrency- and host-limited queue
   ============================================================ */

function isFetchableUrl(url) {
  return /^https?:\/\//i.test(url);
}

function isDirectImageUrl(url) {
  try {
    const pathname = new URL(url).pathname;
    return /\.(jpe?g|png|gif|webp|bmp|avif|svgz?)$/i.test(pathname);
  } catch (e) {
    return false;
  }
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname;
  } catch (e) {
    return "";
  }
}

// Waits ms, or rejects as soon as `signal` aborts (a list row that scrolls away mid-wait gives its
// fetch slot back at once).
function sleep(ms, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error("Cancelled"));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Cancelled"));
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

function enqueueFetch(bookmark, force = false, source = "list") {
  // Bookmarklets (javascript:...), internal pages, etc. aren't real web
  // pages — there's nothing to fetch, so don't try.
  if (!isFetchableUrl(bookmark.url)) {
    writeCache(bookmark.url, {
      url: bookmark.url,
      status: "skipped",
      error: "Not a web page (bookmarklet or internal link) — nothing to preview.",
      fetchedAt: Date.now(),
    });
    return;
  }

  if (!force && readCache(bookmark.url)) return;

  const existing = queuedByUrl.get(bookmark.url);
  if (existing) {
    // A bookmark actually visible in the list jumps ahead of a queued
    // background bulk-check item, so scrolling never waits behind it.
    // `returnTo` hands it back if the row scrolls away before it runs.
    if (source === "list" && existing.source !== "list") {
      existing.returnTo = existing.source;
      existing.source = "list";
      listQueueItems.add(existing);
      // It may now be runnable when nothing else is (e.g. the check is
      // paused and idle), so nothing else would kick the queue for it.
      pumpQueue();
    }
    return;
  }

  // The host is parsed once here — pumpQueue scans the whole queue often.
  const item = { bookmark, source, host: hostnameOf(bookmark.url) };
  fetchQueue.push(item);
  queuedByUrl.set(bookmark.url, item);
  if (source === "list") listQueueItems.add(item);
  pumpQueue();
}

// Rows that scroll out of the rendered range give up their fetch — queued
// or already running — so a fast scroll never leaves the rows you stop on
// waiting behind hundreds you scrolled past. Anything borrowed from another
// queue (e.g. the paused background check) is handed back to it; the rest
// is simply re-queued if its row comes back into view.
function releaseOffscreenListItems(keepUrls) {
  let dropped = null;
  for (const item of listQueueItems) {
    if (keepUrls.has(item.bookmark.url)) continue;
    listQueueItems.delete(item);
    if (queuedByUrl.get(item.bookmark.url) !== item) continue; // already started or dropped
    if (item.returnTo) {
      item.source = item.returnTo;
      item.returnTo = undefined;
    } else {
      (dropped ||= new Set()).add(item);
      queuedByUrl.delete(item.bookmark.url);
    }
  }
  if (dropped) fetchQueue = fetchQueue.filter((item) => !dropped.has(item));

  for (const item of inFlightListItems) {
    if (!keepUrls.has(item.bookmark.url)) item.cancel.abort();
  }
}

// A queued item only runs while its owning tab is the one on screen —
// except the bulk check, which keeps going in the background on any tab
// (pumpQueue gives on-screen work priority over it).
function isSourceActive(source) {
  if (source === "list") return activeTab === "list";
  if (source === "bulk") return bulkCheckRunning && !queuePaused;
  if (source === "images") return activeTab === "images";
  if (source === "cleanup") return activeTab === "cleanup";
  if (viewsById.has(source)) return activeTab === source; // a view plugin's own fetches
  return true;
}

function pumpQueue() {
  while (activeFetches < MAX_CONCURRENT_FETCHES) {
    // Never hit one host with several requests at once (avoids HTTP 429).
    const eligible = (item) => isSourceActive(item.source) && !hostsInFlight.has(item.host);
    // On-screen work goes first. The background bulk check gets whatever
    // is left — but away from Insights it always leaves one slot free, so
    // rows scrolled into view never wait behind it.
    let index = fetchQueue.findIndex((item) => item.source !== "bulk" && eligible(item));
    if (index === -1 && (activeTab === "insights" || activeBulkFetches < MAX_CONCURRENT_FETCHES - 1)) {
      index = fetchQueue.findIndex((item) => item.source === "bulk" && eligible(item));
    }
    if (index === -1) return;

    const item = fetchQueue.splice(index, 1)[0];
    queuedByUrl.delete(item.bookmark.url);
    listQueueItems.delete(item);
    startFetch(item);
  }
}

function startFetch(item) {
  const { bookmark, source, host } = item;
  activeFetches += 1;
  if (source === "bulk") activeBulkFetches += 1;
  hostsInFlight.add(host);
  item.cancel = new AbortController();
  if (source === "list") inFlightListItems.add(item);

  writeLoadingMarker(bookmark.url);
  reRenderRowIfVisible(bookmark.url);

  fetchOpenGraphData(bookmark, 1, item.cancel.signal)
    .then((record) => writeCache(bookmark.url, record))
    .catch((err) => {
      if (item.cancel.signal.aborted) {
        // Its row scrolled away: not a failure, just not needed right now.
        const marker = ogCache.get(bookmark.url);
        if (marker && marker.previous) ogCache.set(bookmark.url, marker.previous);
        else ogCache.delete(bookmark.url);
        return;
      }
      writeCache(bookmark.url, {
        url: bookmark.url,
        status: "error",
        error: String(err && err.message ? err.message : err),
        fetchedAt: Date.now(),
      });
    })
    .finally(() => {
      activeFetches -= 1;
      if (source === "bulk") activeBulkFetches -= 1;
      hostsInFlight.delete(host);
      inFlightListItems.delete(item);
      if (item.cancel.signal.aborted && item.returnTo) enqueueFetch(bookmark, false, item.returnTo);
      reRenderRowIfVisible(bookmark.url);
      scheduleCheckStatusRender();
      scheduleInsightsRender();
      onImageBookmarkFetched(bookmark);
      onViewBookmarkFetched(bookmark);
      if (cardBookmark && cardBookmark.url === bookmark.url) renderBookmarkCard();
      scheduleCleanupRender({ onlyBroken: true });
      pumpQueue();
    });
}

// A forced re-fetch of a checked bookmark (Refresh, a view plugin needing
// new data) keeps the old record as `previous` so it doesn't change
// category — or drop out of a view — while the fetch runs.
function writeLoadingMarker(url) {
  const old = ogCache.get(url);
  const previous = old && old.status === "ok" ? old : old && old.previous;
  ogCache.set(url, previous ? { url, status: "loading", previous } : { url, status: "loading" });
}

// `attempt` counts 429 retries; `retried` is set on the one extra try after an answer that may clear
// up by itself (see RETRY_STATUSES).
async function fetchOpenGraphData(bookmark, attempt = 1, cancelSignal = null, retried = false) {
  if (cancelSignal && cancelSignal.aborted) throw new Error("Cancelled");
  const controller = new AbortController();
  // The second try waits longer: a site that missed the first limit is often just slow, or waking up.
  const timeoutMs = retried ? FETCH_TIMEOUT_MS * 2 : FETCH_TIMEOUT_MS;
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onCancel = () => controller.abort();
  if (cancelSignal) cancelSignal.addEventListener("abort", onCancel);
  const tryAgain = async (wait) => {
    clearTimeout(timeoutId);
    await sleep(wait, cancelSignal);
    return fetchOpenGraphData(bookmark, attempt, cancelSignal, true);
  };

  const isRedditPost = REDDIT_POST_URL.test(bookmark.url);
  const fetchUrl = isRedditPost
    ? "https://www.reddit.com/oembed?url=" + encodeURIComponent(bookmark.url)
    : bookmark.url;
  const net = trackRequest("page", fetchUrl);
  try {
    const response = await fetch(fetchUrl, {
      signal: controller.signal,
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });

    if (response.status === 429 && attempt <= 2) {
      net.done("rateLimited");
      clearTimeout(timeoutId);
      response.body?.cancel().catch(() => {});
      await sleep(attempt * 2000, cancelSignal); // back off 2s, then 4s, before retrying
      return fetchOpenGraphData(bookmark, attempt + 1, cancelSignal, retried);
    }

    if (!response.ok) {
      net.done(statusOutcome(response.status));
      const wait = retried ? -1 : retryDelay(response);
      if (wait >= 0) {
        response.body?.cancel().catch(() => {});
        return await tryAgain(wait);
      }
      throw new Error(`HTTP ${response.status}`);
    }

    // Only web pages are read. A link straight to a file (a photo, a video, a PDF…) has nothing to read
    // and can be huge: a video used to time out (so it showed as broken), and a photo was downloaded
    // whole and then parsed as HTML on the page's thread, 2 MB of JPEG taking up to 400 ms, so every
    // view stuttered while "Check remaining" went through image bookmarks.
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (!isRedditPost && contentType && !PAGE_CONTENT_TYPE.test(contentType)) {
      response.body.cancel().catch(() => {});
      net.done("ok");
      return fileRecord(bookmark, contentType);
    }

    // Read as bytes so the download can be counted (text() and json() decode as UTF-8 too).
    const body = await response.arrayBuffer();
    const text = new TextDecoder().decode(body);
    if (isRedditPost) {
      net.done("ok", body.byteLength);
      return redditRecord(bookmark, JSON.parse(text));
    }

    const html = text;
    const doc = parseHtml(html);

    const meta = (property) => {
      const el =
        doc.querySelector(`meta[property="${property}"]`) ||
        doc.querySelector(`meta[name="${property}"]`);
      return el ? el.getAttribute("content") : null;
    };

    const titleTag = doc.querySelector("title");
    const ogTitle = meta("og:title") || (titleTag ? titleTag.textContent.trim() : "") || bookmark.title;
    net.done(BOT_CHECK_TITLE.test(ogTitle) ? "blocked" : "ok", body.byteLength);
    if (BOT_CHECK_TITLE.test(ogTitle)) {
      throw new Error(`Blocked by a bot check ("${ogTitle.trim()}")`);
    }
    const ogDescription = meta("og:description") || meta("description") || "";
    const ogType = meta("og:type") || "";
    const jsonLd = parseJsonLd(doc);
    // Older sites use microdata (itemtype="https://schema.org/Recipe") instead — same types.
    const microdataTypes = [...doc.querySelectorAll("[itemtype]")]
      .flatMap((el) => el.getAttribute("itemtype").split(/\s+/).map((t) => t.replace(/^.*\//, "")));
    const jsonLdTypes = [...extractJsonLdTypes(jsonLd), ...microdataTypes];

    const category = detectCategory({
      url: bookmark.url,
      hostname: hostnameOf(bookmark.url),
      title: ogTitle,
      description: ogDescription,
      ogType,
      jsonLdTypes,
    });

    return {
      url: bookmark.url,
      status: "ok",
      ogTitle,
      ogDescription,
      ogImage: resolveUrl(meta("og:image"), bookmark.url),
      ogSiteName: meta("og:site_name") || "",
      icon: pageIcon(doc, response.url || bookmark.url),
      category,
      ...runViewExtractors({ doc, url: bookmark.url, jsonLd, meta }),
      fetchedAt: Date.now(),
    };
  } catch (e) {
    const cancelled = Boolean(cancelSignal && cancelSignal.aborted);
    const error = timedOut && !cancelled ? timeoutError() : e;
    net.done(errorOutcome(error, cancelSignal)); // no-op if the answer was already counted
    if (timedOut && !cancelled && !retried) return tryAgain(0);
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (cancelSignal) cancelSignal.removeEventListener("abort", onCancel);
  }
}

// Answers worth one more try: the server, or something in front of it, was briefly unwell (timeouts
// get one too). Not 404/410/401/403 (trying again changes nothing), a network error (offline, a dead
// domain, a refused connection) or a bot check. 429 has its own two backed-off retries.
const RETRY_STATUSES = new Set([408, 425, 500, 502, 503, 504, 520, 522, 524]);
const RETRY_DELAY_MS = 2000;
const RETRY_AFTER_MAX_MS = 10000; // a site asking for a longer wait (Retry-After) isn't retried

// How long to wait before trying `response`'s address again, or -1 if it isn't worth it.
function retryDelay(response) {
  if (!RETRY_STATUSES.has(response.status)) return -1;
  const seconds = Number(response.headers.get("retry-after")); // NaN for the date form: use the default
  if (!(seconds > 0)) return RETRY_DELAY_MS;
  return seconds * 1000 > RETRY_AFTER_MAX_MS ? -1 : Math.max(RETRY_DELAY_MS, seconds * 1000);
}

// What a page check that ran out of time records ("Timed out", not the abort's own wording, which
// differs by browser and reads like something went wrong in Packrat).
function timeoutError() {
  const error = new Error("Timed out");
  error.name = "TimeoutError";
  return error;
}

// The short code a failed page check shows beside "Failed" in the list and "Broken" in the details
// card: the HTTP status, Timeout, Network error or Bot check ("" when it's none of those).
function pageFailureCode(record) {
  const error = (record && record.error) || "";
  if (/bot check/i.test(error)) return "Bot check";
  const code = imageFailureCode(error);
  return code === "Can't load" ? "" : code;
}

// The site's icon as the page declares it (prefers a real-size icon/SVG over
// the 180px apple-touch-icon, which often has padding baked in).
function pageIcon(doc, baseUrl) {
  const el = doc.querySelector('link[rel~="icon" i][type="image/svg+xml"]')
    || doc.querySelector('link[rel~="icon" i]')
    || doc.querySelector('link[rel="apple-touch-icon" i]');
  const href = resolveUrl(el && el.getAttribute("href"), baseUrl);
  return /^https?:/i.test(href) ? href : ""; // no data:/javascript: icons
}

// "clip.mp4" from an address ("" if it has no file name).
function fileNameOf(url) {
  const last = new URL(url).pathname.split("/").pop() || "";
  try {
    return decodeURIComponent(last);
  } catch (e) {
    return last;
  }
}

// Content types that are read as a page (HTML, XHTML, XML, plain text); anything else is a file.
const PAGE_CONTENT_TYPE = /^(text\/|application\/(xhtml\+)?xml\b)|html/;

// A bookmark that is a file, from its address and content type. `fileType` ("image/jpeg") lets an image
// whose address has no image extension still be shown as itself (imageSrcFor).
function fileRecord(bookmark, contentType) {
  const hostname = hostnameOf(bookmark.url);
  const fileType = contentType.split(";")[0].trim();
  const kind = fileType.split("/")[0];
  const ogType = kind === "video" ? "video.other" : kind === "audio" ? "music.song" : kind === "image" ? "image" : "";
  return {
    url: bookmark.url,
    status: "ok",
    ogTitle: bookmark.title || fileNameOf(bookmark.url) || hostname,
    ogDescription: "",
    ogImage: "",
    ogSiteName: "",
    fileType,
    category: detectCategory({ url: bookmark.url, hostname, title: bookmark.title || "", description: "",
      ogType, jsonLdTypes: [] }),
    ...runViewExtractors(null), // no page to read, but don't re-fetch it for one
    fetchedAt: Date.now(),
  };
}

function redditRecord(bookmark, data) {
  if (!data || !data.title) throw new Error("HTTP 404"); // post gone
  const subreddit = (bookmark.url.match(/\/r\/([^/]+)/) || [])[1];
  return {
    url: bookmark.url,
    status: "ok",
    ogTitle: data.title,
    ogDescription: [data.author_name && `Posted by u/${data.author_name}`, subreddit && `in r/${subreddit}`].filter(Boolean).join(" "),
    ogImage: "",
    ogSiteName: "Reddit",
    category: "Forum",
    ...runViewExtractors(null), // no page to read, but don't re-fetch it for one
    fetchedAt: Date.now(),
  };
}

// An inert document for a page's HTML: scripts don't run, images don't load. View
// plugins get it as Packrat.parseHtml.
const htmlParser = new DOMParser();
function parseHtml(html) {
  return htmlParser.parseFromString(withoutInlineHandlers(String(html)), "text/html");
}

// Pages are full of onload=/onerror= attributes. DOMParser's document is inert, so
// they could never run, but Chrome still checks each one against the extension's
// CSP while parsing and logs "Executing inline event handler violates…" on the
// extension's Errors page (one entry per attribute). Renaming them to data-on* first
// keeps that quiet; nothing reads on* attributes. This walks tags the way the HTML
// tokenizer does: the regex it replaced missed a handler after a ">" inside a quoted
// value (title="a > b" onclick=…), straight after a quote or slash (src="x"onerror=…,
// <svg/onload=…>), or with no value (<a onclick>).
const HTML_OPEN = /<(?:(!--)|[!?]|(\/?)([a-z][^\t\n\f\r />]*))/gi;
const HTML_ATTRIBUTE = /([\t\n\f\r /]*)(?:([^\t\n\f\r />][^\t\n\f\r />=]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[^"]*"?|'[^']*'?|[^\t\n\f\r >]*))?)?/y;
const HTML_COMMENT_END = /-?>|[\s\S]*?--!?>/y;
// Elements whose content is text, not tags, each with its end tag. Not noscript:
// DOMParser runs with scripting off, so what's inside one is parsed as tags.
const HTML_RAW_TEXT = new Map(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes"]
  .map((name) => [name, new RegExp(`</${name}[\\t\\n\\f\\r />]`, "gi")]));

function withoutInlineHandlers(html) {
  const parts = [];
  let copied = 0;
  HTML_OPEN.lastIndex = 0;
  for (let open; (open = HTML_OPEN.exec(html)); ) {
    let at = HTML_OPEN.lastIndex;
    if (open[1]) { // <!-- comment -->
      HTML_COMMENT_END.lastIndex = at;
      if (!HTML_COMMENT_END.test(html)) break;
      HTML_OPEN.lastIndex = HTML_COMMENT_END.lastIndex;
      continue;
    }
    if (open[3] === undefined) { // <!doctype …>, <?…>: up to the next ">"
      const end = html.indexOf(">", at);
      if (end < 0) break;
      HTML_OPEN.lastIndex = end + 1;
      continue;
    }
    for (;;) {
      HTML_ATTRIBUTE.lastIndex = at;
      const attribute = HTML_ATTRIBUTE.exec(html);
      at = HTML_ATTRIBUTE.lastIndex;
      if (!attribute[2]) break; // at the ">" (or the end)
      if (/^on[a-z]/i.test(attribute[2])) {
        const nameAt = attribute.index + attribute[1].length;
        parts.push(html.slice(copied, nameAt), "data-");
        copied = nameAt;
      }
    }
    const rawEnd = !open[2] && HTML_RAW_TEXT.get(open[3].toLowerCase());
    if (rawEnd) {
      rawEnd.lastIndex = at + 1;
      const close = rawEnd.exec(html);
      if (!close) break;
      HTML_OPEN.lastIndex = close.index;
    } else {
      HTML_OPEN.lastIndex = at + 1;
    }
  }
  if (!parts.length) return html;
  parts.push(html.slice(copied));
  return parts.join("");
}

function resolveUrl(maybeRelative, baseUrl) {
  if (!maybeRelative) return "";
  try {
    return new URL(maybeRelative, baseUrl).href;
  } catch (e) {
    return "";
  }
}

/* ============================================================
   Filtering, grouping, and the display list
   ============================================================ */

// Lower sorts first for "Failed first": broken links, then anything not
// yet checked, then bookmarklets, then healthy ones.
function statusRank(bookmark) {
  const record = readCache(bookmark.url);
  if (!record || record.status === "loading") return 1;
  if (record.status === "error") return 0;
  if (record.status === "skipped") return 2;
  return 3;
}

function sortBookmarks(list) {
  if (sortMode === "default") return list;
  const sorted = [...list];
  if (sortMode === "newest") sorted.sort((a, b) => b.dateAdded - a.dateAdded);
  else if (sortMode === "oldest") sorted.sort((a, b) => a.dateAdded - b.dateAdded);
  else if (sortMode === "title") sorted.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  else if (sortMode === "status") sorted.sort((a, b) => statusRank(a) - statusRank(b));
  else if (sortMode === "domain") {
    // Site (ignoring "www."), then title. No site (bookmarklets, local files) goes last.
    // Hosts are worked out once: parsing every URL in every comparison is slow at 30k bookmarks.
    const host = new Map(list.map((b) => [b, hostnameOf(b.url).replace(/^www\./, "")]));
    sorted.sort((a, b) => {
      const ha = host.get(a);
      const hb = host.get(b);
      if (!ha !== !hb) return ha ? -1 : 1;
      return sortCollator.compare(ha, hb) || sortCollator.compare(a.title, b.title);
    });
  }
  return sorted;
}
const sortCollator = new Intl.Collator(undefined, { sensitivity: "base" });

function applyFilters({ keepScroll = false } = {}) {
  const term = searchInput.value.trim().toLowerCase();
  const wanted = [...selectedTags];

  filteredBookmarks = sortBookmarks(!term && !wanted.length ? allBookmarks : allBookmarks.filter((b) => {
    const tags = tagsOf(b);
    if (wanted.length && !(tagMatch === "all" ? wanted.every((t) => tags.includes(t)) : wanted.some((t) => tags.includes(t)))) return false;
    return !term || b.title.toLowerCase().includes(term) || b.url.toLowerCase().includes(term) ||
      tags.some((t) => t.includes(term));
  }));

  filterActive = Boolean(term) || wanted.length > 0;
  // Only worth saying when a filter is narrowing things down; the total
  // is already in the header's check status.
  filterCount.hidden = !filterActive;
  filterCount.textContent = `${filteredBookmarks.length.toLocaleString()} of ${allBookmarks.length.toLocaleString()}`;
  clearFiltersBtn.classList.toggle("is-idle", !filterActive); // hidden but keeps its space: see the CSS
  renderTagFilter();

  rebuildDisplayList({ keepScroll });
}

/* ============================================================
   Tags: Packrat's own, since browsers don't let add-ons read or set
   bookmark tags. A bookmark's tags are its automatic ones (its page type
   and kind of file, worked out here) plus the ones added to it, typed in
   its info card or picked by "Analyze with AI". Added tags and hidden
   automatic ones are kept per address, so duplicates share them.
   ============================================================ */

const NO_TAGS = Object.freeze([]);
const tagDatalist = document.getElementById("tag-options");
let renderedSuggestionKey = null; // the names #tag-options was last built from

// Lowercase, single spaces, no leading "#", at most 40 characters.
// Same rule as normalizeTag() in server/tasks/analyze-site.js.
function normalizeTag(value) {
  return String(value ?? "").normalize("NFC").trim().replace(/^#+/, "").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 40).trim();
}

// Tags added to the bookmark (typed, or by the AI).
function addedTags(url) {
  const entry = tagsByUrl.get(url);
  return entry ? entry.tags : NO_TAGS;
}

// Tags the person typed: the added ones the AI didn't pick.
function typedTags(url) {
  const entry = tagsByUrl.get(url);
  return entry ? entry.tags.filter((t) => !(entry.ai || NO_TAGS).includes(t)) : NO_TAGS;
}

function tagEntry(url) {
  const entry = tagsByUrl.get(url);
  const list = (v) => (Array.isArray(v) ? [...v] : []);
  return { tags: list(entry && entry.tags), removed: list(entry && entry.removed), ai: list(entry && entry.ai) };
}

// The page-type tag, or "" when the guess is "Other". Smart cleanup files by it.
function typeTagOf(bookmark) {
  return TYPE_TAGS.get(getCategoryForBookmark(bookmark)) || "";
}

// PDFs (a .pdf path, or arXiv's /pdf/ pages) and local files, by address alone.
const PDF_PATH = /\.pdf$/i;
const kindTagMemo = new Map(); // url -> frozen list of KIND_TAGS
function kindTagsOf(url) {
  let tags = kindTagMemo.get(url);
  if (!tags) {
    const found = [];
    if (/^file:/i.test(url)) found.push("local file");
    try {
      const u = new URL(url);
      if (PDF_PATH.test(u.pathname) || (/(^|\.)arxiv\.org$/i.test(u.hostname) && u.pathname.startsWith("/pdf/"))) found.push("pdf");
    } catch (e) {
      // not a URL: no kind
    }
    tags = Object.freeze(found);
    kindTagMemo.set(url, tags);
  }
  return tags;
}

// The automatic tags still on the bookmark (× in the card hides one).
function autoTagsOf(bookmark) {
  const type = typeTagOf(bookmark);
  const kinds = kindTagsOf(bookmark.url);
  const auto = type ? [type, ...kinds] : kinds;
  const entry = tagsByUrl.get(bookmark.url);
  return entry && entry.removed && entry.removed.length ? auto.filter((t) => !entry.removed.includes(t)) : auto;
}

// Every tag the bookmark has: automatic ones first. Don't modify the result.
function tagsOf(bookmark) {
  const auto = autoTagsOf(bookmark);
  const added = addedTags(bookmark.url);
  if (!added.length) return auto;
  if (!auto.length) return added;
  return [...auto, ...added.filter((t) => !auto.includes(t))];
}

// `ai` = which of `tags` came from "Analyze with AI", so the next analysis can replace them.
function saveTags(url, { tags, removed, ai }) {
  ai = ai.filter((t) => tags.includes(t));
  if (tags.length || removed.length) {
    const entry = ai.length ? { tags, removed, ai } : { tags, removed };
    tagsByUrl.set(url, entry);
    browser.storage.local.set({ [TAGS_PREFIX + url]: entry }).catch(() => {});
  } else {
    tagsByUrl.delete(url);
    browser.storage.local.remove(TAGS_PREFIX + url).catch(() => {});
  }
  if (filterActive) applyFilters({ keepScroll: true }); // a tag filter or search may now match differently
  if (cardBookmark && cardBookmark.url === url) renderCardTags();
  scheduleInsightsRender();
}

// Typed in the card (an automatic one comes back if it was hidden). Typing one the AI picked makes
// it the person's, so a later analysis won't take it away.
function addTag(url, value) {
  const name = normalizeTag(value);
  if (!name) return;
  const { tags, removed, ai } = tagEntry(url);
  if (tags.includes(name) && !removed.includes(name) && !ai.includes(name)) return;
  saveTags(url, {
    tags: tags.includes(name) ? tags : [...tags, name],
    removed: removed.filter((t) => t !== name),
    ai: ai.filter((t) => t !== name),
  });
}

// × in the card. Remembered, so an automatic tag stays hidden and "Analyze with AI" won't add it back.
function removeTag(url, name) {
  const { tags, removed, ai } = tagEntry(url);
  saveTags(url, { tags: tags.filter((t) => t !== name), removed: removed.includes(name) ? removed : [...removed, name], ai });
}

// The AI's picks are applied straight away and replace its picks from an earlier analysis.
// Typed tags always stay, and ones removed from this bookmark stay out.
function applySuggestedTags(url, suggested) {
  const before = tagEntry(url);
  const picks = [...new Set(suggested.map(normalizeTag))].filter((t) => t && !before.removed.includes(t));
  const kept = before.tags.filter((t) => !before.ai.includes(t) || picks.includes(t));
  const added = picks.filter((t) => !kept.includes(t));
  const tags = [...kept, ...added];
  const ai = tags.filter((t) => added.includes(t) || before.ai.includes(t));
  if (JSON.stringify([tags, ai]) === JSON.stringify([before.tags, before.ai])) return;
  saveTags(url, { tags, removed: before.removed, ai });
}

// tag -> how many bookmarks in `list` have it.
function countTags(list) {
  const counts = new Map();
  for (const b of list) for (const t of tagsOf(b)) counts.set(t, (counts.get(t) || 0) + 1);
  return counts;
}

const byCountThenName = (counts) => (a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b);

// The most-used added tags, so the AI reuses them rather than inventing near-duplicates.
// Not the automatic ones: those say what kind of page it is, and the AI is asked for topics.
function tagVocabulary() {
  const counts = new Map();
  if (tagsByUrl.size) {
    for (const b of allBookmarks) for (const t of addedTags(b.url)) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return [...counts.keys()].sort(byCountThenName(counts)).slice(0, MAX_TAG_VOCABULARY).map((t) => [t, counts.get(t)]);
}

// Suggestions while typing in the card: every tag in use, minus the ones this bookmark has.
function renderTagSuggestions() {
  const names = new Set([...TYPE_TAGS.values(), ...KIND_TAGS]);
  for (const entry of tagsByUrl.values()) for (const t of entry.tags) names.add(t);
  if (cardBookmark) for (const t of tagsOf(cardBookmark)) names.delete(t);
  const sorted = [...names].sort((a, b) => a.localeCompare(b));
  const key = sorted.join("\n");
  if (key === renderedSuggestionKey) return;
  renderedSuggestionKey = key;
  tagDatalist.replaceChildren(...sorted.map((name) => new Option(name)));
}

// A tag chip's name in the card: show every bookmark with that tag.
function showTag(name) {
  closeBookmarkCard();
  selectedTags = new Set([name]);
  applyFilters();
}

/* ---------- Tag filter: a button over a menu of checkboxes ----------
   Ticking several shows bookmarks that have all of them, or with "some"
   (tagMatch, the select in the hint) at least one. Ticking only ticks:
   the rows, their order (ticked first, then most used) and counts (bookmarks
   with that tag, in the whole collection) are fixed when the menu opens. Only
   the find box narrows the list. */

const tagOptionEls = new Map(); // tag -> its row, reused so focus survives re-renders
let tagOptionOrder = [];
let tagOptionCounts = new Map(); // tag -> bookmarks with it, when the menu opened

function tagFilterSummary() {
  const tags = [...selectedTags];
  if (!tags.length) return "All tags";
  if (tags.length === 1) return tags[0];
  const join = tagMatch === "all" ? " + " : " or ";
  if (tags.length === 2) return tags[0] + join + tags[1];
  return `${tags[0]}${join}${tags.length - 1} more`;
}

function tagOptionEl(tag) {
  let row = tagOptionEls.get(tag);
  if (!row) {
    row = document.createElement("label");
    row.className = "tag-option";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = tag;
    const name = document.createElement("span");
    name.className = "tag-option-name";
    name.textContent = tag;
    const count = document.createElement("span");
    count.className = "tag-option-count";
    row.append(box, name, count);
    tagOptionEls.set(tag, row);
  }
  return row;
}

function renderTagFilter() {
  tagFilterLabel.textContent = tagFilterSummary();
  tagFilterBtn.classList.toggle("active", selectedTags.size > 0);
  tagFilterBtn.title = selectedTags.size
    ? `Showing bookmarks tagged ${[...selectedTags].map((t) => `“${t}”`).join(tagMatch === "all" ? " and " : " or ")}`
    : "Show only bookmarks with certain tags";
  tagFilterClear.hidden = selectedTags.size === 0;
  if (tagFilterMenu.hidden) return;

  const find = normalizeTag(tagFilterSearch.value);
  const rows = [];
  for (const tag of tagOptionOrder) {
    if (find && !tag.includes(find)) continue;
    const row = tagOptionEl(tag);
    row.firstChild.checked = selectedTags.has(tag);
    row.lastChild.textContent = (tagOptionCounts.get(tag) || 0).toLocaleString();
    rows.push(row);
  }
  // Remove what's gone, then insert what's new: rows that stay are never
  // detached, so a focused checkbox keeps focus.
  const keep = new Set(rows);
  for (const child of [...tagFilterOptions.children]) if (!keep.has(child)) child.remove();
  rows.forEach((row, i) => {
    if (tagFilterOptions.children[i] !== row) tagFilterOptions.insertBefore(row, tagFilterOptions.children[i] || null);
  });

  tagFilterEmpty.hidden = rows.length > 0;
  tagFilterEmpty.textContent = find
    ? `No tags match “${find}”.`
    : "No tags yet. Open a bookmark's info card to add some.";
}

function openTagFilter() {
  closeMenus();
  const counts = countTags(allBookmarks);
  for (const t of selectedTags) if (!counts.has(t)) counts.set(t, 0);
  tagOptionCounts = counts;
  tagOptionOrder = [...counts.keys()].sort((a, b) =>
    selectedTags.has(b) - selectedTags.has(a) || byCountThenName(counts)(a, b));
  tagFilterSearch.value = "";
  tagFilterMenu.hidden = false;
  tagFilterBtn.setAttribute("aria-expanded", "true");
  renderTagFilter();
  tagFilterSearch.focus();
}

function closeTagFilter({ refocus = false } = {}) {
  if (tagFilterMenu.hidden) return;
  tagFilterMenu.hidden = true;
  tagFilterBtn.setAttribute("aria-expanded", "false");
  if (refocus) tagFilterBtn.focus();
}

function groupByDomain(list) {
  const map = new Map();
  for (const b of list) {
    const host = hostnameOf(b.url) || "Other";
    if (!map.has(host)) map.set(host, []);
    map.get(host).push(b);
  }
  return new Map([...map.entries()].sort((a, b) => b[1].length - a[1].length));
}

// Folders view: Firefox's own tree, in its order. While filtering, only
// folders containing matches are shown, and they're opened automatically.
function buildFolderDisplayList() {
  const out = [];
  if (!bookmarkTree) return out;
  const byId = new Map(allBookmarks.map((b) => [b.id, b]));
  const matching = filterActive ? new Set(filteredBookmarks.map((b) => b.id)) : null;
  const shown = (node) => byId.has(node.id) && (!matching || matching.has(node.id));

  const counts = new Map(); // folder id -> bookmarks inside it (recursively)
  const count = (node) => {
    let n = 0;
    for (const child of node.children || []) n += child.children ? count(child) : shown(child) ? 1 : 0;
    counts.set(node.id, n);
    return n;
  };
  count(bookmarkTree);

  const walk = (node, depth) => {
    for (const child of node.children || []) {
      if (child.children) {
        if (matching && counts.get(child.id) === 0) continue;
        const expanded = matching ? true : expandedFolders.has(child.id);
        out.push({ type: "folder", folder: child, depth, count: counts.get(child.id), empty: child.children.length === 0, expanded });
        if (expanded) walk(child, depth + 1);
      } else if (shown(child)) {
        out.push({ type: "bookmark", bookmark: byId.get(child.id), depth });
      }
    }
  };
  walk(bookmarkTree, 0);
  return out;
}

function rebuildDisplayList({ keepScroll = false } = {}) {
  // The reload after a row's trash icon removed its bookmark: note where the rows are now, so they
  // can slide from there into their new places instead of jumping to close the gap.
  const closing = closingGap && !allBookmarks.some((b) => b.id === closingGap.id) ? rowScreenTops() : null;
  if (closing) {
    closingGap.keys.forEach((key) => removingRowKeys.delete(key));
    closingGap = null;
  }
  updateExpandToggle();
  if (viewMode === "folders") {
    displayList = buildFolderDisplayList();
  } else if (viewMode === "list") {
    displayList = filteredBookmarks.map((b) => ({ type: "bookmark", bookmark: b }));
  } else {
    const groups = groupByDomain(filteredBookmarks);
    displayList = [];
    groups.forEach((items, domain) => {
      displayList.push({ type: "header", domain, count: items.length });
      if (expandedDomains.has(domain)) {
        items.forEach((b) => displayList.push({ type: "bookmark", bookmark: b }));
      }
    });
  }
  if (!keepScroll) scrollContainer.scrollTop = 0;
  renderScrollArea();
  renderVisibleRows();
  if (closing) slideRowsFrom(closing);
}

// Where each rendered row is on screen (px from the top of the list's viewport), by its data-key:
// "b" + bookmark id, "h" + domain, "f" + folder id.
function rowScreenTops() {
  const scrollTop = scrollContainer.scrollTop;
  return new Map([...visibleRowsEl.children].map((el) => [el.dataset.key, parseFloat(el.style.top) - scrollTop]));
}

// Slides every row that moved from where it was in `before` (rowScreenTops) to where it is now. Rows
// are rebuilt by the reload, so this goes by key, not element; a row that wasn't rendered before
// (it was off screen) just appears in place.
const ROW_SLIDE_MS = 200;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
function slideRowsFrom(before) {
  if (reducedMotion.matches) return;
  const scrollTop = scrollContainer.scrollTop;
  for (const el of visibleRowsEl.children) {
    const was = before.get(el.dataset.key);
    const delta = was === undefined ? 0 : was - (parseFloat(el.style.top) - scrollTop);
    if (Math.abs(delta) < 1) continue;
    el.animate([{ transform: `translateY(${delta}px)` }, { transform: "none" }],
      { duration: ROW_SLIDE_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" });
  }
}

/* ============================================================
   Virtualized rendering
   ============================================================ */

const rowHeight = (item) => (item.type === "bookmark" ? ROW_HEIGHT : HEADER_HEIGHT);

function renderScrollArea() {
  rowOffsets = new Array(displayList.length + 1);
  rowOffsets[0] = 0;
  for (let i = 0; i < displayList.length; i++) rowOffsets[i + 1] = rowOffsets[i] + rowHeight(displayList[i]);
  spacer.style.height = rowOffsets[displayList.length] + "px";
  emptyState.hidden = displayList.length > 0;
}

// Index of the row containing pixel offset y (rows have mixed heights).
function rowAt(y) {
  let lo = 0;
  let hi = displayList.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rowOffsets[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
}

function getRenderRange() {
  const scrollTop = scrollContainer.scrollTop;
  const viewportHeight = scrollContainer.clientHeight;

  const firstVisible = rowAt(scrollTop);
  const lastVisible = Math.min(displayList.length, rowAt(scrollTop + viewportHeight) + 1);

  const start = Math.max(0, firstVisible - BUFFER_ROWS);
  const end = Math.min(displayList.length, lastVisible + BUFFER_ROWS);

  return { start, end, firstVisible, lastVisible };
}

// Bookmark rows currently in the DOM, by bookmark id. A row stays in place
// until its record changes: rebuilding (or even re-inserting) a row restarts
// its loading pulse, and doing that to every row whenever any fetch finished
// made the whole list flicker.
let renderedRows = new Map(); // bookmark id -> { el, bookmark, record }

// Negative delay that puts a loading pulse in phase with a shared clock, so
// pulses started at different times still beat together. Set on a container
// as --shimmer-delay; the CSS animations read it.
function shimmerDelay() {
  return -(performance.now() % SHIMMER_MS) + "ms";
}

function renderVisibleRows() {
  const { start, end, firstVisible, lastVisible } = getRenderRange();
  const fragment = document.createDocumentFragment();

  // Free the queue of rows that scrolled away, then queue this range:
  // rows actually on screen first, the buffer rows above/below after.
  const inRange = [];
  for (let i = start; i < end; i++) {
    if (displayList[i].type === "bookmark") inRange.push({ i, bookmark: displayList[i].bookmark });
  }
  // (Only while the list is showing — a hidden list measures as zero height.)
  if (activeTab === "list") {
    releaseOffscreenListItems(new Set(inRange.map((r) => r.bookmark.url)));
    const onScreen = (r) => r.i >= firstVisible && r.i < lastVisible;
    [...inRange.filter(onScreen), ...inRange.filter((r) => !onScreen(r))].forEach(({ bookmark }) => {
      if (!readCache(bookmark.url)) enqueueFetch(bookmark); // resolves synchronously for skipped urls
    });
  }

  const nextRows = new Map();
  const kept = new Set();
  for (let i = start; i < end; i++) {
    const item = displayList[i];
    if (item.type === "header") {
      const el = buildHeaderRow(item, i);
      el.dataset.key = "h" + item.domain;
      if (removingRowKeys.has(el.dataset.key)) el.classList.add("is-removing"); // headers are rebuilt every time
      fragment.appendChild(el);
    } else if (item.type === "folder") {
      const el = buildFolderRow(item, i);
      el.dataset.key = "f" + item.folder.id;
      fragment.appendChild(el);
    } else {
      const { bookmark } = item;
      const record = readCache(bookmark.url);
      let entry = renderedRows.get(bookmark.id);
      if (entry && entry.bookmark === bookmark && entry.record === record) {
        kept.add(entry.el);
      } else {
        entry = { el: buildRowElement(bookmark, i), bookmark, record };
        entry.el.dataset.key = "b" + bookmark.id;
        if (removingRowKeys.has(entry.el.dataset.key)) entry.el.classList.add("is-removing");
        fragment.appendChild(entry.el);
      }
      entry.el.style.top = rowOffsets[i] + "px";
      entry.el.style.paddingLeft = item.depth !== undefined ? 24 + item.depth * FOLDER_INDENT_PX + "px" : "";
      nextRows.set(bookmark.id, entry);
    }
  }

  // Rows are absolutely positioned, so DOM order doesn't matter: drop what
  // left the range or changed, leave the rest untouched, add the new ones.
  for (const child of [...visibleRowsEl.children]) {
    if (!kept.has(child)) child.remove();
  }
  visibleRowsEl.appendChild(fragment);
  renderedRows = nextRows;
  renderStickyHeader();
}

// "By domain": the header of the group you're scrolled into stays pinned to
// the top of the list. Rows are absolutely positioned (virtual list), so CSS
// sticky can't do it; #sticky-header is a zero-height sticky layer holding a
// copy of that header. The next header pushes it up as it arrives. Rebuilt on
// every render (after the rows) so the domain's shared icon element lands here.
function renderStickyHeader() {
  const scrollTop = scrollContainer.scrollTop;
  let index = -1;
  if (viewMode === "domain" && displayList.length) {
    for (let i = rowAt(scrollTop); i >= 0; i--) {
      if (displayList[i].type === "header") { index = i; break; }
    }
  }
  const item = index >= 0 ? displayList[index] : null;
  // Only once its own header has started to scroll away, and only for an open group.
  if (!item || rowOffsets[index] >= scrollTop || !expandedDomains.has(item.domain)) {
    stickyHeaderEl.hidden = true;
    stickyHeaderEl.replaceChildren();
    return;
  }

  const row = buildHeaderRow(item, index, { sticky: true });
  let next = index + 1;
  while (next < displayList.length && displayList[next].type !== "header") next++;
  const push = next < displayList.length ? Math.min(0, rowOffsets[next] - scrollTop - HEADER_HEIGHT) : 0;
  row.style.top = "0";
  row.style.transform = push ? `translateY(${push}px)` : "";
  stickyHeaderEl.replaceChildren(row);
  stickyHeaderEl.hidden = false;
}

function buildHeaderRow(item, index, { sticky = false } = {}) {
  const row = document.createElement("div");
  row.className = "row row-header" + (sticky ? " row-header-sticky" : "");
  row.style.top = rowOffsets[index] + "px";

  const expanded = expandedDomains.has(item.domain);

  const chevron = document.createElement("span");
  chevron.className = "row-header-chevron";
  chevron.textContent = expanded ? "▾" : "▸";

  const label = document.createElement("span");
  label.className = "row-header-label";
  label.textContent = item.domain;

  const count = document.createElement("span");
  count.className = "row-header-count";
  count.textContent = `${item.count} bookmark${item.count === 1 ? "" : "s"}`;

  row.append(chevron, domainIconEl(item.domain), label, count);
  row.addEventListener("click", () => {
    if (expandedDomains.has(item.domain)) expandedDomains.delete(item.domain);
    else expandedDomains.add(item.domain);
    savePrefs();
    rebuildDisplayList({ keepScroll: true });
    // Collapsing from the pinned copy: land on that header, not somewhere
    // further down the list. (Rows above it keep their offsets.)
    if (sticky) {
      scrollContainer.scrollTop = rowOffsets[index];
      renderVisibleRows();
    }
  });

  return row;
}

// Site icons: the icon a fetched page declared (domainIcons), else
// https://<host>/favicon.ico. Each host is resolved once, off-DOM; the answer
// (a URL, or null when nothing loads) is kept, so rows rebuilt while scrolling
// show it straight away. Used by "By domain" headers and by row thumbnails
// that have no preview image.
const siteIconState = new Map(); // hostname -> { src: url | null | undefined (pending), waiters: [] }
function resolveSiteIcon(host, onReady) {
  let state = siteIconState.get(host);
  if (!state) {
    state = { src: undefined, waiters: [] };
    siteIconState.set(host, state);
    const candidates = [domainIcons.get(host), `https://${host}/favicon.ico`].filter(Boolean);
    const probe = new Image();
    probe.referrerPolicy = "no-referrer";
    const settle = (src) => {
      state.src = src;
      state.waiters.splice(0).forEach((fn) => fn(src));
    };
    probe.onload = () => {
      // Some sites answer /favicon.ico with a 1×1 spacer; treat that as missing.
      if (probe.naturalWidth > 1) settle(probe.src);
      else probe.onerror();
    };
    probe.onerror = () => {
      candidates.shift();
      if (candidates.length) probe.src = candidates[0];
      else settle(null);
    };
    probe.src = candidates[0];
  }
  if (state.src !== undefined) return state.src; // known now (null = no icon)
  if (onReady) state.waiters.push(onReady);
  return undefined;
}

// Puts the site's icon into `container` (on top of its letter placeholder)
// once it's known; `loadedClass` goes on the container when it shows.
function attachSiteIcon(container, host, imgClass, loadedClass) {
  if (!host || host === "Other") return;
  const show = (src) => {
    if (!src || container.dataset.iconDone) return;
    container.dataset.iconDone = "1";
    const img = document.createElement("img");
    img.className = imgClass;
    img.alt = "";
    img.referrerPolicy = "no-referrer";
    img.src = src;
    container.appendChild(img);
    container.classList.add(loadedClass);
  };
  const src = resolveSiteIcon(host, show);
  if (src) show(src);
}

// One icon element per domain header, moved into each rebuilt header row so it
// never reloads or flickers.
const domainIconCache = new Map(); // hostname -> icon element
function domainIconEl(host) {
  let el = domainIconCache.get(host);
  if (el) return el;
  el = document.createElement("span");
  el.className = "domain-icon";
  el.setAttribute("aria-hidden", "true");
  el.textContent = (host.replace(/^www\./, "").charAt(0) || "?").toUpperCase();
  domainIconCache.set(host, el);
  attachSiteIcon(el, host, "domain-icon-img", "loaded");
  return el;
}

function buildFolderRow(item, index) {
  const row = document.createElement("div");
  row.className = "row row-header row-folder" + (item.empty ? " empty" : "");
  row.style.top = rowOffsets[index] + "px";
  row.style.paddingLeft = 24 + item.depth * FOLDER_INDENT_PX + "px";

  const chevron = document.createElement("span");
  chevron.className = "row-header-chevron";
  chevron.textContent = item.empty ? "" : item.expanded ? "▾" : "▸";

  const icon = document.createElement("span");
  icon.className = "row-folder-icon";
  icon.textContent = "📁";

  const label = document.createElement("span");
  label.className = "row-header-label";
  label.textContent = item.folder.title || "(untitled folder)";

  const count = document.createElement("span");
  count.className = "row-header-count";
  count.textContent = item.empty ? "empty" : plural(item.count, "bookmark");

  row.append(chevron, icon, label, count);
  if (filterActive) {
    row.title = "Showing folders with matches — clear the filter to open and close folders";
  } else if (!item.empty) {
    row.addEventListener("click", () => {
      if (expandedFolders.has(item.folder.id)) expandedFolders.delete(item.folder.id);
      else expandedFolders.add(item.folder.id);
      savePrefs();
      rebuildDisplayList({ keepScroll: true });
    });
  }
  return row;
}

// Rows being removed with a row's trash icon, by data-key (see rowScreenTops): the bookmark's row, and in
// Domains its site's header if it was the last bookmark there. They fade out at once (.is-removing) and
// stay faded until the reload after the removal takes them away, when the rows below slide up into the
// gap. Kept by key, so a row rebuilt meanwhile (a check finishing, a scroll) comes back faded.
const removingRowKeys = new Set();
let closingGap = null; // { id, keys } of that removal, once done: the reload slides the rows up (rebuildDisplayList)

async function removeFromList(bookmark) {
  if (currentJob) return jobBusyMessage();
  const header = viewMode === "domain" ? lastOfDomainGroup(bookmark) : null;
  const keys = ["b" + bookmark.id, ...(header ? ["h" + header.domain] : [])];
  setRowsRemoving(keys, true);
  if (await removeBookmarks([bookmark], "Removed from list")) {
    closingGap = { id: bookmark.id, keys };
    return;
  }
  setRowsRemoving(keys, false); // not removed (cancelled, or the browser refused): show them again
}

function setRowsRemoving(keys, removing) {
  for (const key of keys) {
    if (removing) removingRowKeys.add(key);
    else removingRowKeys.delete(key);
  }
  for (const el of visibleRowsEl.children) {
    if (keys.includes(el.dataset.key)) el.classList.toggle("is-removing", removing);
  }
}

// The Domains header above `bookmark` if it's the only bookmark under it (so it goes too), else null.
function lastOfDomainGroup(bookmark) {
  const i = displayList.findIndex((item) => item.type === "bookmark" && item.bookmark.id === bookmark.id);
  for (let j = i - 1; j >= 0; j--) {
    if (displayList[j].type === "header") return displayList[j].count === 1 ? displayList[j] : null;
  }
  return null;
}

function buildRowElement(bookmark, index) {
  const row = document.createElement("div");
  row.className = "row";
  row.style.top = rowOffsets[index] + "px";
  row.style.setProperty("--shimmer-delay", shimmerDelay());
  row.dataset.url = bookmark.url;

  const record = readCache(bookmark.url);
  const status = record ? record.status : "pending";

  const isHttp = isFetchableUrl(bookmark.url);
  let hostname = "";
  if (isHttp) {
    hostname = hostnameOf(bookmark.url).replace(/^www\./, "");
  }
  const initial = (hostname || bookmark.title || "?").charAt(0).toUpperCase();

  // Thumbnail
  const thumb = document.createElement("div");
  thumb.className = "row-thumb";
  // No preview image (e.g. Facebook only shows anonymous visitors a login
  // page): show the site's icon on top of the letter instead.
  const iconThumb = () => {
    thumb.textContent = initial;
    if (isHttp) attachSiteIcon(thumb, hostnameOf(bookmark.url), "row-thumb-icon", "has-icon");
  };
  if (record && record.status === "ok" && record.ogImage) {
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.onerror = () => { img.remove(); iconThumb(); };
    thumb.appendChild(img);
    // A copy the size of the thumbnail (see "Card images"): previews are often 1200px or more. Rows are
    // thrown away when they scroll off, so one gone before its turn isn't downloaded at all.
    loadThumbnailInto(img, record.ogImage, ROW_THUMB_PX, ROW_THUMB_PX, { dropIfRemoved: true });
  } else if (status === "loading" || status === "pending") {
    thumb.textContent = initial;
    thumb.classList.add("skeleton");
  } else {
    iconThumb();
  }

  // Body
  const body = document.createElement("div");
  body.className = "row-body";

  const titleEl = document.createElement("p");
  titleEl.className = "row-title";
  const titleText = document.createElement("span");
  titleText.className = "row-title-text";
  titleText.textContent =
    record && record.status === "ok" && record.ogTitle ? record.ogTitle : bookmark.title;
  if (status === "loading" || status === "pending") titleText.classList.add("skeleton");
  titleEl.append(titleText);

  // Site name, then the (shortened) address: the only part of the row that opens the page.
  // A copy icon follows it while the row is hovered.
  const metaEl = document.createElement("p");
  metaEl.className = "row-meta";
  const linkable = isHttp || /^file:/i.test(bookmark.url);
  if (linkable) {
    if (record && record.status === "ok" && record.ogSiteName && hostname) {
      // The site name opens the page too; one tab stop per row is enough, so it's skipped by Tab.
      const site = addressLink(bookmark, "row-site");
      site.textContent = record.ogSiteName;
      site.tabIndex = -1;
      metaEl.append(site, chartEl("span", "row-meta-sep", " · "));
    }
    metaEl.append(addressLink(bookmark, "row-url"), copyAddressButton(bookmark.url));
  } else {
    metaEl.textContent = nonWebLabel(bookmark.url);
  }

  const descEl = document.createElement("p");
  descEl.className = "row-desc";
  if (record && record.status === "ok") {
    descEl.textContent = record.ogDescription || bookmark.url;
  } else if (record && record.status === "skipped") {
    descEl.textContent = localFilePath(bookmark.url) || record.error;
  } else if (record && record.status === "error") {
    const friendly =
      record.error && record.error.includes("429")
        ? "Site is rate-limiting requests — try the refresh button in a moment."
        : record.error || "couldn't load this page.";
    descEl.textContent = "Preview unavailable — " + friendly;
  } else {
    descEl.textContent = bookmark.url;
    descEl.classList.add("skeleton");
  }

  body.append(titleEl, metaEl, descEl);

  // Status (only when it isn't simply loaded) + the icon group, shown while the row is hovered.
  // The row itself opens the details card; only its address opens the site.
  const statusWrap = document.createElement("div");
  statusWrap.className = "row-status";

  if (status !== "ok") {
    const pill = document.createElement("span");
    pill.className = "status-pill";
    if (status === "skipped") {
      pill.textContent = "N/A";
    } else if (status === "error") {
      pill.classList.add("error");
      const code = pageFailureCode(record);
      pill.textContent = code ? `Failed · ${code}` : "Failed";
      pill.title = describeFailure(record);
    } else if (status === "loading") {
      pill.classList.add("loading");
      pill.textContent = "Loading";
    } else {
      pill.textContent = "Queued";
    }
    statusWrap.append(pill);
  }

  const actions = document.createElement("div");
  actions.className = "row-actions";
  actions.append(
    rowActionButton("refresh", "Re-fetch this preview", () => enqueueFetch(bookmark, true)),
    rowActionButton("remove", "Remove this bookmark (can be undone)", () => removeFromList(bookmark)),
  );
  statusWrap.append(actions);

  row.append(thumb, body, statusWrap);

  // The whole row opens the details card (closeBookmarkCard() puts focus back on it). Its links and
  // buttons stop their clicks from getting here.
  row.tabIndex = 0;
  row.setAttribute("aria-haspopup", "dialog");
  row.addEventListener("click", () => openBookmarkCard(bookmark, row));
  row.addEventListener("keydown", (e) => {
    if (e.target === row && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      openBookmarkCard(bookmark, row);
    }
  });

  return row;
}

// The row's icons: 24-unit outlines drawn in the text color (styled by .row-action svg).
const ROW_ICONS = {
  refresh: '<path d="M20 12a8 8 0 1 1-2.34-5.66L20 8.5"/><path d="M20 3.5v5h-5"/>',
  copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M15.5 8.5V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h2.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  "chevron-left": '<path d="M15 5l-7 7 7 7"/>',
  "chevron-right": '<path d="M9 5l7 7-7 7"/>',
  // A picture frame with a crack through it (the Images tab's failed cards).
  "broken-image": '<path d="M11 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7"/><path d="M15 20h4a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3"/><path d="M14 4l-2.5 5 3 3-2 4 1.5 4"/><path d="M3 16l4-4 3 3"/><circle cx="17" cy="9" r="1.5"/>',
  remove: '<path d="M4 7h16"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l.9 12.5h9.2l.9-12.5"/><path d="M10 11v5.5"/><path d="M14 11v5.5"/>',
};
const rowIconCache = new Map(); // kind -> parsed <svg>, cloned for each row

// A fresh copy of one of the ROW_ICONS outlines as an <svg>.
function iconSvg(kind) {
  let icon = rowIconCache.get(kind);
  if (!icon) {
    const holder = document.createElement("div");
    holder.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ROW_ICONS[kind]}</svg>`; // constants only
    icon = holder.firstChild;
    rowIconCache.set(kind, icon);
  }
  return icon.cloneNode(true);
}

function rowActionButton(kind, label, onClick) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `row-action row-action-${kind}`;
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.append(iconSvg(kind));
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return btn;
}

function reRenderRowIfVisible(url) {
  const existingRow = visibleRowsEl.querySelector(`.row[data-url="${cssEscape(url)}"]`);
  if (existingRow) {
    renderVisibleRows();
  }
}

function cssEscape(value) {
  return window.CSS && CSS.escape ? CSS.escape(value) : value.replace(/"/g, '\\"');
}

/* ============================================================
   Insights tab
   ============================================================ */

// withCode: "Broken · 404" (the details card); Insights groups by the bare label.
function statusLabelFor(bookmark, withCode = false) {
  if (!isFetchableUrl(bookmark.url)) return "Not checkable";
  const record = readCache(bookmark.url);
  if (!record) return "Unchecked";
  if (record.status === "ok") return "Active";
  if (record.status === "error") {
    const code = withCode && pageFailureCode(record);
    return code ? `Broken · ${code}` : "Broken";
  }
  if (record.status === "skipped") return "Not checkable";
  return "Unchecked"; // loading
}

function computeCounts(list, keyFn) {
  const map = new Map();
  for (const item of list) {
    const key = keyFn(item);
    map.set(key, (map.get(key) || 0) + 1);
  }
  return [...map.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);
}

// Whole-collection renders are throttled: while fetches stream in, they
// redraw a few times a second at most rather than after every fetch.
const HEAVY_RENDER_MS = 400;

function scheduleInsightsRender() {
  if (activeTab !== "insights" || insightsRenderScheduled) return;
  insightsRenderScheduled = true;
  setTimeout(() => {
    insightsRenderScheduled = false;
    if (activeTab === "insights") renderInsights();
  }, HEAVY_RENDER_MS);
}

function renderInsights() {
  renderCheckStatus();
  renderPieSection("domain", computeCounts(allBookmarks, (b) => hostnameOf(b.url) || "Other"));
  renderPieSection("status", computeCounts(allBookmarks, statusLabelFor));
  renderTopTags();
  renderInsightsExtras();
  renderNetwork();
  renderStorage();
}

// "Checked" = a page fetch finished (ok or error). One definition, shown in
// the header on every tab and in the Insights banner, so they always agree.
function getCheckCoverage() {
  let checkable = 0;
  let checked = 0;
  for (const b of allBookmarks) {
    if (!isFetchableUrl(b.url)) continue;
    checkable += 1;
    const r = readCache(b.url);
    if (r && (r.status === "ok" || r.status === "error")) checked += 1;
  }
  return { checkable, checked };
}

let checkStatusScheduled = false;
function scheduleCheckStatusRender() {
  if (checkStatusScheduled) return;
  checkStatusScheduled = true;
  setTimeout(() => {
    checkStatusScheduled = false;
    renderCheckStatus();
  }, HEAVY_RENDER_MS);
}

function renderCheckStatus() {
  const { checkable, checked } = getCheckCoverage();
  const remaining = checkable - checked;

  // If a bulk pass was running and everything is now checked, wrap it up.
  if (bulkCheckRunning && remaining === 0) {
    bulkCheckRunning = false;
    queuePaused = false;
  }

  const counts = `${checked.toLocaleString()} of ${checkable.toLocaleString()}`;
  let label;
  let buttonLabel;
  if (checkable > 0 && remaining === 0) {
    label = `All ${checkable.toLocaleString()} bookmarks checked`;
  } else if (!bulkCheckRunning) {
    label = `Checked ${counts}`;
    buttonLabel = "Check remaining";
  } else if (queuePaused) {
    label = `Paused — checked ${counts}`;
    buttonLabel = "Resume";
  } else {
    label = `Checking… ${counts}`;
    buttonLabel = "Pause";
  }

  checkStatusLabel.textContent = label;
  checkFill.style.width = (checkable ? (checked / checkable) * 100 : 0) + "%";
  checkToggleBtn.hidden = !buttonLabel;
  checkToggleBtn.textContent = buttonLabel || "";

  coverageLabel.textContent = remaining === 0
    ? `These charts cover all ${checkable.toLocaleString()} checkable bookmarks.`
    : `These charts cover the ${counts} bookmarks checked so far — "Check remaining" in the header checks the rest.`;
}


function renderPieSection(key, data) {
  const total = data.reduce((sum, d) => sum + d.count, 0);
  const pieEl = document.getElementById(`pie-${key}`);
  const legendEl = document.getElementById(`legend-${key}`);
  const tableBody = document.getElementById(`table-${key}`);

  if (total === 0) {
    pieEl.style.background = "var(--border)";
    legendEl.innerHTML = "";
    tableBody.innerHTML = `<tr><td colspan="4" class="table-empty">No data yet.</td></tr>`;
    return;
  }

  // Cap the pie itself at 9 slices + an "Other" bucket for readability;
  // the table below always lists the real top 10 regardless.
  const MAX_SLICES = 9;
  let sliceData = data;
  if (data.length > MAX_SLICES) {
    const head = data.slice(0, MAX_SLICES);
    const tailCount = data.slice(MAX_SLICES).reduce((sum, d) => sum + d.count, 0);
    sliceData = [...head, { label: "Other", count: tailCount }];
  }

  let cursor = 0;
  const stops = sliceData.map((d, i) => {
    const startPct = (cursor / total) * 100;
    cursor += d.count;
    const endPct = (cursor / total) * 100;
    const color = PIE_COLORS[i % PIE_COLORS.length];
    return `${color} ${startPct}% ${endPct}%`;
  });
  pieEl.style.background = `conic-gradient(${stops.join(", ")})`;

  legendEl.innerHTML = "";
  sliceData.forEach((d, i) => {
    const li = document.createElement("li");
    const swatch = document.createElement("span");
    swatch.className = "legend-swatch";
    swatch.style.background = PIE_COLORS[i % PIE_COLORS.length];
    const text = document.createElement("span");
    const pct = ((d.count / total) * 100).toFixed(1);
    text.textContent = `${d.label} — ${pct}%`;
    li.append(swatch, text);
    legendEl.appendChild(li);
  });

  tableBody.innerHTML = "";
  data.slice(0, 10).forEach((d, i) => {
    const pct = ((d.count / total) * 100).toFixed(1);
    const tr = document.createElement("tr");

    const rankTd = document.createElement("td");
    rankTd.textContent = String(i + 1);
    const labelTd = document.createElement("td");
    labelTd.textContent = d.label;
    const countTd = document.createElement("td");
    countTd.textContent = String(d.count);
    const pctTd = document.createElement("td");
    pctTd.textContent = pct + "%";

    tr.append(rankTd, labelTd, countTd, pctTd);
    tableBody.appendChild(tr);
  });
}

/* ---------- More insights: headline numbers, timeline, dead links, failures, folders, heatmap ----------
   Plain HTML/CSS charts. Colors come from the validated data-viz palette (dark steps
   on dark themes, light-surface steps on light ones; see --chart-* / --heat-* in
   bookmarks.css): one hue per chart, never cycled. */

// Chart colors are CSS variables (set per theme in bookmarks.css), so a
// theme change recolors the charts without re-rendering them.
const CHART_BLUE = "var(--chart-count)";  // counts
const CHART_ORANGE = "var(--chart-dead)"; // dead-link share
// Sequential ramp for the heatmap: low -> high activity.
const HEAT_RAMP = [1, 2, 3, 4, 5, 6].map((i) => `var(--heat-${i})`);
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const monthLabelFormatter = new Intl.DateTimeFormat(undefined, { month: "short", year: "2-digit" });
const dayFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const shortDayFormatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

function chartEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// Marks carry their tooltip text; one shared tooltip shows it on hover/focus.
function setTip(node, value, label) {
  node.dataset.tipValue = value;
  node.dataset.tipLabel = label;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

function compactNumber(n) {
  return n >= 1000 ? new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n) : String(n);
}

function renderInsightsExtras() {
  renderKpis();
  renderTimeline();
  renderDeadLinks();
  renderFailureReasons();
  renderBiggestFolders();
  renderHeatmap();
}

function renderKpis() {
  const hosts = new Set();
  let oldest = Infinity;
  let checked = 0;
  let dead = 0;
  const perDay = new Map();
  for (const b of allBookmarks) {
    const host = hostnameOf(b.url);
    if (host) hosts.add(host.replace(/^www\./, ""));
    if (b.dateAdded > 0) {
      oldest = Math.min(oldest, b.dateAdded);
      const d = new Date(b.dateAdded);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      const day = perDay.get(key) || { count: 0, ts: b.dateAdded };
      day.count += 1;
      perDay.set(key, day);
    }
    const r = readCache(b.url);
    if (r && (r.status === "ok" || r.status === "error")) {
      checked += 1;
      if (isLikelyDead(r)) dead += 1;
    }
  }
  const folders = [...folderInfo.keys()].filter((id) => !BUILT_IN_FOLDERS.has(id)).length;
  const extraCopies = findDuplicateGroups().reduce((n, g) => n + g.items.length - 1, 0);
  let busiest = null;
  for (const day of perDay.values()) if (!busiest || day.count > busiest.count) busiest = day;

  const tiles = [
    ["Bookmarks", allBookmarks.length.toLocaleString(), `on ${plural(hosts.size, "website")}`],
    ["Folders", folders.toLocaleString(), "of your own"],
    ["Duplicate copies", extraCopies.toLocaleString(), extraCopies ? "extra copies — see Clean up" : "no duplicates"],
    ["Dead links", dead.toLocaleString(),
      checked ? `${((dead / checked) * 100).toFixed(1)}% of ${checked.toLocaleString()} checked` : "nothing checked yet"],
  ];
  if (oldest !== Infinity) {
    const months = Math.max(1, (Date.now() - oldest) / (30.44 * 864e5));
    const years = Math.floor(months / 12);
    tiles.push(["Bookmarking since", String(new Date(oldest).getFullYear()),
      `${years >= 1 ? plural(years, "year") : plural(Math.round(months), "month")} · ~${Math.round(allBookmarks.length / months).toLocaleString()} a month`]);
  }
  if (busiest) {
    tiles.push(["Busiest day", busiest.count.toLocaleString(),
      dayFormatter.format(busiest.ts) + (busiest.count >= 100 ? " — probably an import" : "")]);
  }

  document.getElementById("insights-kpis").replaceChildren(...tiles.map(([label, value, sub]) => {
    const tile = chartEl("div", "kpi");
    tile.append(chartEl("div", "kpi-label", label), chartEl("div", "kpi-value", value), chartEl("div", "kpi-sub", sub));
    return tile;
  }));
}

// Column chart: one series, a nice rounded scale with three hairlines, the
// tallest column labelled, every column hoverable/focusable for its value.
function renderColumnChart(container, rows, { color, format, tipLabel, maxCap = Infinity }) {
  container.replaceChildren();
  if (!rows.length) {
    container.appendChild(chartEl("p", "chart-empty", "No data yet."));
    return;
  }
  const max = rows.reduce((m, r) => Math.max(m, r.value), 0);
  const top = Math.min(maxCap, niceMax(max));
  const plot = chartEl("div", "col-plot");
  for (const f of [1, 0.5, 0]) {
    const line = chartEl("div", "col-grid");
    line.style.bottom = f * 100 + "%";
    line.appendChild(chartEl("span", "col-tick", format(top * f)));
    plot.appendChild(line);
  }
  const bars = chartEl("div", "col-bars");
  const maxIndex = rows.findIndex((r) => r.value === max);
  rows.forEach((r, i) => {
    const slot = chartEl("div", "col-slot");
    slot.tabIndex = 0;
    setTip(slot, format(r.value), tipLabel(r));
    slot.setAttribute("aria-label", `${tipLabel(r)}: ${format(r.value)}`);
    const bar = chartEl("div", "col-bar");
    bar.style.height = (r.value / top) * 100 + "%";
    bar.style.background = color;
    if (i === maxIndex && max > 0) bar.appendChild(chartEl("span", "col-value", format(r.value)));
    slot.appendChild(bar);
    bars.appendChild(slot);
  });
  plot.appendChild(bars);

  const labels = chartEl("div", "col-labels");
  const every = Math.ceil(rows.length / 12);
  rows.forEach((r, i) => labels.appendChild(chartEl("span", null, i % every === 0 ? r.label : "")));
  container.append(plot, labels);
}

function renderBarList(container, rows, { color, format, empty }) {
  container.replaceChildren();
  if (!rows.length) {
    container.appendChild(chartEl("p", "chart-empty", empty));
    return;
  }
  const max = rows.reduce((m, r) => Math.max(m, r.value), 0) || 1;
  for (const r of rows) {
    const row = chartEl("div", "bar-row");
    setTip(row, format(r.value), r.title || r.label);
    const label = chartEl("span", "bar-label", r.label);
    if (r.title) label.title = r.title;
    const track = chartEl("span", "bar-track");
    const fill = chartEl("span", "bar-fill");
    fill.style.width = (r.value / max) * 100 + "%";
    fill.style.background = color;
    track.appendChild(fill);
    row.append(label, track, chartEl("span", "bar-value", format(r.value)));
    container.appendChild(row);
  }
}

// rowClasses (optional): a class for each row, by index.
function renderTable(container, headers, rows, rowClasses = []) {
  const table = chartEl("table", "top-table");
  const head = chartEl("tr");
  headers.forEach((h) => head.appendChild(chartEl("th", null, h)));
  table.appendChild(chartEl("thead")).appendChild(head);
  const body = table.appendChild(chartEl("tbody"));
  for (const [i, cells] of rows.entries()) {
    const tr = chartEl("tr", rowClasses[i] || null);
    cells.forEach((c) => tr.appendChild(chartEl("td", null, c)));
    body.appendChild(tr);
  }
  container.replaceChildren(table);
}

// Per year — or per month when everything is from the last couple of years.
function renderTimeline() {
  let min = Infinity;
  let max = -Infinity;
  for (const b of allBookmarks) {
    if (b.dateAdded > 0) {
      min = Math.min(min, b.dateAdded);
      max = Math.max(max, b.dateAdded);
    }
  }
  const container = document.getElementById("chart-timeline");
  const title = document.getElementById("timeline-title");
  const sub = document.getElementById("timeline-sub");
  if (min === Infinity) {
    renderColumnChart(container, [], {});
    return;
  }
  const first = new Date(min);
  const last = new Date(max);
  const byYear = last.getFullYear() - first.getFullYear() >= 2;
  const keyOf = (d) => (byYear ? d.getFullYear() : d.getFullYear() * 12 + d.getMonth());
  const counts = new Map();
  for (const b of allBookmarks) {
    if (b.dateAdded > 0) {
      const k = keyOf(new Date(b.dateAdded));
      counts.set(k, (counts.get(k) || 0) + 1);
    }
  }
  const rows = [];
  for (let k = keyOf(first); k <= keyOf(last); k++) {
    const label = byYear ? String(k) : monthLabelFormatter.format(new Date(Math.floor(k / 12), k % 12, 1));
    rows.push({ label, value: counts.get(k) || 0 });
  }
  title.textContent = byYear ? "Bookmarks added per year" : "Bookmarks added per month";
  const peak = rows.reduce((a, b) => (b.value > a.value ? b : a));
  sub.textContent = `Busiest ${byYear ? "year" : "month"}: ${peak.label} (${plural(peak.value, "bookmark")})`;
  renderColumnChart(container, rows, {
    color: CHART_BLUE,
    format: (v) => compactNumber(Math.round(v)),
    tipLabel: (r) => r.label,
  });
  renderTable(document.getElementById("table-timeline"), [byYear ? "Year" : "Month", "Bookmarks"],
    rows.map((r) => [r.label, r.value.toLocaleString()]));
}

// Link rot: of the bookmarks checked so far from each year, how many are gone.
function renderDeadLinks() {
  const years = new Map(); // year -> { checked, dead }
  for (const b of allBookmarks) {
    if (!(b.dateAdded > 0)) continue;
    const r = readCache(b.url);
    if (!r || (r.status !== "ok" && r.status !== "error")) continue;
    const y = new Date(b.dateAdded).getFullYear();
    const e = years.get(y) || { checked: 0, dead: 0 };
    e.checked += 1;
    if (isLikelyDead(r)) e.dead += 1;
    years.set(y, e);
  }
  const MIN_CHECKED = 5; // fewer than this per year is too few to call it a rate
  const rows = [...years].sort((a, b) => a[0] - b[0]).filter(([, e]) => e.checked >= MIN_CHECKED)
    .map(([y, e]) => ({ label: String(y), value: (e.dead / e.checked) * 100, ...e }));
  const pct = (v) => (v >= 10 || v === 0 ? Math.round(v) : v.toFixed(1)) + "%";
  renderColumnChart(document.getElementById("chart-rot"), rows, {
    color: CHART_ORANGE,
    format: pct,
    maxCap: 100,
    tipLabel: (r) => `${r.label} · ${r.dead.toLocaleString()} of ${r.checked.toLocaleString()} checked`,
  });
  if (!rows.length) {
    document.querySelector("#chart-rot .chart-empty").textContent =
      `Shows once ${MIN_CHECKED}+ bookmarks from a year have been checked — use "Check remaining" in the header.`;
  }
  renderTable(document.getElementById("table-rot"), ["Year", "Dead", "Checked", "Share"],
    rows.map((r) => [r.label, r.dead.toLocaleString(), r.checked.toLocaleString(), pct(r.value)]));
}

function failureReason(record) {
  const err = record.error || "";
  if (/HTTP (404|410)\b/.test(err)) return "Not found (404/410)";
  if (NETWORK_ERROR.test(err)) return "Site unreachable";
  if (/abort|timed? ?out/i.test(err)) return "Timed out";
  if (/bot check/i.test(err)) return "Bot check";
  if (/HTTP (401|403)\b/.test(err)) return "Denied (401/403)";
  if (/HTTP 429\b/.test(err)) return "Rate limited (429)";
  if (/HTTP 5\d\d\b/.test(err)) return "Server error (5xx)";
  return "Other";
}

function renderFailureReasons() {
  const failed = allBookmarks.map((b) => readCache(b.url)).filter((r) => r && r.status === "error");
  const rows = computeCounts(failed, failureReason).map((d) => ({ label: d.label, value: d.count }));
  renderBarList(document.getElementById("chart-failures"), rows, {
    color: CHART_BLUE,
    format: (v) => v.toLocaleString(),
    empty: "No failed links among the bookmarks checked so far.",
  });
}

// A bookmark can have several tags, so these are counts, not shares of a whole.
function renderTopTags() {
  const counts = countTags(allBookmarks);
  const rows = [...counts.keys()].sort(byCountThenName(counts)).slice(0, 15)
    .map((tag) => ({ label: tag, value: counts.get(tag) }));
  renderBarList(document.getElementById("chart-tags"), rows, {
    color: CHART_BLUE,
    format: (v) => v.toLocaleString(),
    empty: "No tags yet.",
  });
}

function renderBiggestFolders() {
  const rows = computeCounts(allBookmarks, (b) => b.parentId).slice(0, 10).map((d) => {
    const info = folderInfo.get(d.label);
    return { label: (info && info.name) || "(unnamed)", title: info && info.path, value: d.count };
  });
  renderBarList(document.getElementById("chart-folders"), rows, {
    color: CHART_BLUE,
    format: (v) => v.toLocaleString(),
    empty: "No bookmarks yet.",
  });
}

function hourLabel(h) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric" }).format(new Date(2000, 0, 1, h));
}

function renderHeatmap() {
  const counts = WEEKDAYS.map(() => new Array(24).fill(0));
  let max = 0;
  for (const b of allBookmarks) {
    if (!(b.dateAdded > 0)) continue;
    const d = new Date(b.dateAdded);
    const row = counts[(d.getDay() + 6) % 7]; // Monday first
    row[d.getHours()] += 1;
    max = Math.max(max, row[d.getHours()]);
  }
  const container = document.getElementById("chart-heatmap");
  container.replaceChildren();
  if (max === 0) {
    container.appendChild(chartEl("p", "chart-empty", "No dates to show."));
    return;
  }
  const grid = chartEl("div", "heat-grid");
  grid.appendChild(chartEl("span"));
  for (let h = 0; h < 24; h++) grid.appendChild(chartEl("span", "heat-hour", h % 3 === 0 ? hourLabel(h) : ""));
  counts.forEach((row, day) => {
    grid.appendChild(chartEl("span", "heat-day", WEEKDAYS[day]));
    row.forEach((n, h) => {
      const cell = chartEl("span", "heat-cell");
      if (n > 0) cell.style.background = HEAT_RAMP[Math.min(HEAT_RAMP.length - 1, Math.floor((n / max) * HEAT_RAMP.length))];
      setTip(cell, plural(n, "bookmark"), `${WEEKDAYS[day]} · ${hourLabel(h)}`);
      grid.appendChild(cell);
    });
  });

  const legend = chartEl("div", "heat-legend");
  legend.appendChild(chartEl("span", null, "Fewer"));
  [null, ...HEAT_RAMP].forEach((c) => {
    const swatch = chartEl("span", "heat-cell heat-swatch");
    if (c) swatch.style.background = c;
    legend.appendChild(swatch);
  });
  legend.appendChild(chartEl("span", null, `More (up to ${max.toLocaleString()})`));
  container.append(grid, legend);

  renderTable(document.getElementById("table-heatmap"), ["Day", ...Array.from({ length: 24 }, (_, h) => hourLabel(h))],
    counts.map((row, day) => [WEEKDAYS[day], ...row.map(String)]));
}

// One tooltip for every chart mark on the Insights tab (hover and keyboard focus).
const chartTooltip = document.getElementById("chart-tooltip");
function showChartTip(e) {
  const mark = e.target.closest && e.target.closest("[data-tip-value]");
  if (!mark) return;
  chartTooltip.replaceChildren(chartEl("strong", null, mark.dataset.tipValue), chartEl("span", null, mark.dataset.tipLabel));
  chartTooltip.hidden = false;
  const r = mark.getBoundingClientRect();
  const w = chartTooltip.offsetWidth;
  chartTooltip.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px";
  chartTooltip.style.top = Math.max(8, r.top - chartTooltip.offsetHeight - 8) + "px";
}
function hideChartTip(e) {
  const mark = e.target.closest && e.target.closest("[data-tip-value]");
  if (mark && !(e.relatedTarget && mark.contains(e.relatedTarget))) chartTooltip.hidden = true;
}
panelInsights.addEventListener("pointerover", showChartTip);
panelInsights.addEventListener("focusin", showChartTip);
panelInsights.addEventListener("pointerout", hideChartTip);
panelInsights.addEventListener("focusout", hideChartTip);
panelInsights.addEventListener("scroll", () => { chartTooltip.hidden = true; });

/* ---------- Network use: every request Packrat makes, counted on this device ----------
   Packrat's own fetches (page checks, image size checks, Reddit sync, the local helper)
   go through trackRequest()/trackedFetch() and are counted with their size, time and how
   they ended. Images the browser loads for <img> tags (thumbnails, site icons, image
   cards) are seen through a PerformanceObserver: counted and timed, but most sites don't
   let the page see their size, and failed ones don't show up at all. Saved under
   NET_STATS_KEY at most every few seconds, trimmed to the busiest NET_MAX_HOSTS sites
   and the last NET_MAX_DAYS days. */

const NET_KINDS = [
  ["page", "Page checks", "Reading each bookmarked page for its preview"],
  ["probe", "Image size checks", "The first few KB of an image, to lay out the Images tab"],
  ["download", "Saved images", "Image files saved to your Downloads folder (Images › Save all images)"],
  ["images", "Images shown", "Thumbnails, site icons and image cards, loaded by the browser"],
  ["sync", "Reddit sync", "Import & sync"],
  ["helper", "Local helper", "The optional helper on this computer"],
];
const NET_RESULTS = [
  ["ok", "OK"], ["notFound", "Not found (404/410)"], ["denied", "Denied (401/403)"],
  ["rateLimited", "Rate limited (429)"], ["serverError", "Server error (5xx)"], ["otherHttp", "Other HTTP error"],
  ["timeout", "Timed out"], ["network", "Site unreachable"], ["blocked", "Bot check"],
  ["cancelled", "Cancelled (scrolled away)"],
];
const NET_FAILED = new Set(["notFound", "denied", "rateLimited", "serverError", "otherHttp", "timeout", "network", "blocked"]);

function emptyNetStats() {
  // kinds: id -> { requests, failed, bytes, ms, timed }; results: outcome -> count (not "images");
  // days: "YYYY-MM-DD" -> [requests, bytes]; hosts: host -> [requests, bytes, page-check ms, timed page checks, failed]
  return { since: Date.now(), kinds: {}, results: {}, days: {}, hosts: {} };
}

function statusOutcome(status) {
  if (status >= 200 && status < 400) return "ok";
  if (status === 404 || status === 410) return "notFound";
  if (status === 401 || status === 403) return "denied";
  if (status === 429) return "rateLimited";
  if (status >= 500) return "serverError";
  return "otherHttp";
}

function errorOutcome(error, cancelSignal) {
  if (cancelSignal && cancelSignal.aborted) return "cancelled";
  const name = error && error.name;
  return name === "AbortError" || name === "TimeoutError" ? "timeout" : "network";
}

function localDayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Starts timing a request; done(outcome, bytes) counts it, once.
function trackRequest(kind, url) {
  const started = performance.now();
  return {
    outcome: "",
    finished: false,
    done(outcome, bytes = 0) {
      if (this.finished) return;
      this.finished = true;
      recordRequest(kind, url, outcome, bytes, performance.now() - started);
    },
  };
}

// fetch() that counts itself. The body is measured from a clone, so callers read the response as usual.
async function trackedFetch(kind, url, init) {
  const net = trackRequest(kind, url);
  let response;
  try {
    response = await fetch(url, init);
  } catch (e) {
    net.done(errorOutcome(e, null));
    throw e;
  }
  const outcome = statusOutcome(response.status);
  response.clone().arrayBuffer().then((b) => net.done(outcome, b.byteLength), () => net.done(outcome));
  return response;
}

function recordRequest(kind, url, outcome, bytes, ms) {
  const s = netStats;
  const failed = NET_FAILED.has(outcome);
  const timed = ms > 0 && outcome !== "cancelled";
  ms = Math.round(ms);
  const k = s.kinds[kind] || (s.kinds[kind] = { requests: 0, failed: 0, bytes: 0, ms: 0, timed: 0 });
  k.requests += 1;
  k.bytes += bytes;
  if (failed) k.failed += 1;
  if (timed) { k.ms += ms; k.timed += 1; }
  if (kind !== "images") s.results[outcome] = (s.results[outcome] || 0) + 1;
  const day = s.days[localDayKey(Date.now())] || (s.days[localDayKey(Date.now())] = [0, 0]);
  day[0] += 1;
  day[1] += bytes;
  if (kind !== "helper") {
    const host = hostnameOf(url).replace(/^www\./, "");
    if (host) {
      const h = s.hosts[host] || (s.hosts[host] = [0, 0, 0, 0, 0]);
      h[0] += 1;
      h[1] += bytes;
      if (kind === "page" && timed) { h[2] += ms; h[3] += 1; }
      if (failed) h[4] += 1;
    }
  }
  scheduleNetSave();
  scheduleNetRender();
}

let netSaveTimer = null;
function scheduleNetSave() {
  if (!netSaveTimer) netSaveTimer = setTimeout(saveNetStats, 5000);
}

function saveNetStats() {
  clearTimeout(netSaveTimer);
  netSaveTimer = null;
  const hosts = Object.entries(netStats.hosts);
  if (hosts.length > NET_MAX_HOSTS) {
    netStats.hosts = Object.fromEntries(hosts.sort((a, b) => b[1][0] - a[1][0]).slice(0, NET_MAX_HOSTS));
  }
  const days = Object.keys(netStats.days).sort();
  for (const day of days.slice(0, Math.max(0, days.length - NET_MAX_DAYS))) delete netStats.days[day];
  browser.storage.local.set({ [NET_STATS_KEY]: netStats }).catch(() => {});
}
window.addEventListener("pagehide", () => { if (netSaveTimer) saveNetStats(); });

// Images the browser loads itself. Packrat's own fetches are counted where they're made.
function observeImageLoads() {
  if (typeof PerformanceObserver !== "function") return;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.initiatorType === "fetch" || entry.initiatorType === "xmlhttprequest" || entry.initiatorType === "beacon") continue;
        if (!/^https?:/i.test(entry.name) || entry.name.startsWith(HELPER_URL)) continue;
        recordRequest("images", entry.name, "ok", entry.transferSize || entry.encodedBodySize || 0, entry.duration);
      }
    }).observe({ type: "resource", buffered: true });
  } catch (e) {
    // Not supported: images just aren't counted.
  }
}

function resetNetStats() {
  netStats = emptyNetStats();
  saveNetStats();
  renderNetwork();
}

function formatBytes(n) {
  if (n < 1000) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1000; i += 1; } while (n >= 1000 && i < units.length - 1);
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

function formatMs(ms) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

let netRenderScheduled = false;
function scheduleNetRender() {
  if (activeTab !== "insights" || netRenderScheduled) return;
  netRenderScheduled = true;
  setTimeout(() => {
    netRenderScheduled = false;
    if (activeTab === "insights") renderNetwork();
  }, 1000);
}

function renderNetwork() {
  const s = netStats;
  const zero = { requests: 0, failed: 0, bytes: 0, ms: 0, timed: 0 };
  const kinds = NET_KINDS.map(([id, label, hint]) => ({ id, label, hint, ...(s.kinds[id] || zero) }));
  const sum = (list, key) => list.reduce((n, k) => n + k[key], 0);
  const today = s.days[localDayKey(Date.now())] || [0, 0];
  const page = kinds.find((k) => k.id === "page");
  const own = kinds.filter((k) => k.id !== "images"); // the ones whose outcome is known
  const ownAnswered = sum(own, "requests") - (s.results.cancelled || 0);
  const failed = sum(own, "failed");

  document.getElementById("net-since").textContent =
    `Every request Packrat has made since ${formatDate(s.since)}, counted on this device only.`;
  const tiles = [
    ["Requests", sum(kinds, "requests").toLocaleString(), `${today[0].toLocaleString()} today`],
    ["Data downloaded", formatBytes(sum(kinds, "bytes")), `${formatBytes(today[1])} today · images only where the site shows their size`],
    ["Average page check", page.timed ? formatMs(page.ms / page.timed) : "—",
      page.timed ? `over ${plural(page.timed, "check")}` : "no pages checked yet"],
    ["Failed", ownAnswered ? `${((failed / ownAnswered) * 100).toFixed(1)}%` : "—",
      ownAnswered ? `${failed.toLocaleString()} of ${ownAnswered.toLocaleString()} (not counting images shown)` : "nothing requested yet"],
  ];
  document.getElementById("net-kpis").replaceChildren(...tiles.map(([label, value, sub]) => {
    const tile = chartEl("div", "kpi");
    tile.append(chartEl("div", "kpi-label", label), chartEl("div", "kpi-value", value), chartEl("div", "kpi-sub", sub));
    return tile;
  }));

  const count = (v) => v.toLocaleString();
  renderBarList(document.getElementById("chart-net-kinds"), kinds.filter((k) => k.requests).map((k) => ({
    label: k.label,
    value: k.requests,
    title: [k.hint, k.bytes ? formatBytes(k.bytes) : "", k.timed ? `average ${formatMs(k.ms / k.timed)}` : ""].filter(Boolean).join(" · "),
  })), { color: CHART_BLUE, format: count, empty: "No requests yet." });

  renderBarList(document.getElementById("chart-net-results"),
    NET_RESULTS.filter(([id]) => s.results[id]).map(([id, label]) => ({ label, value: s.results[id] }))
      .sort((a, b) => b.value - a.value),
    { color: CHART_BLUE, format: count, empty: "No requests yet." });

  const DAYS = 30;
  const rows = [];
  for (let i = DAYS - 1; i >= 0; i--) {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - i);
    const [requests, bytes] = s.days[localDayKey(d.getTime())] || [0, 0];
    rows.push({ label: shortDayFormatter.format(d), long: dayFormatter.format(d), value: requests, bytes });
  }
  renderColumnChart(document.getElementById("chart-net-days"), rows.some((r) => r.value) ? rows : [], {
    color: CHART_BLUE,
    format: (v) => compactNumber(Math.round(v)),
    tipLabel: (r) => `${r.long} · ${formatBytes(r.bytes)}`,
  });
  renderTable(document.getElementById("table-net-days"), ["Day", "Requests", "Data"],
    rows.filter((r) => r.value).map((r) => [r.long, r.value.toLocaleString(), formatBytes(r.bytes)]));

  const hosts = Object.entries(s.hosts);
  renderBarList(document.getElementById("chart-net-hosts"),
    hosts.sort((a, b) => b[1][0] - a[1][0]).slice(0, 10).map(([host, [requests, bytes, ms, timed, bad]]) => ({
      label: host,
      value: requests,
      title: [host, formatBytes(bytes), timed ? `pages load in ${formatMs(ms / timed)} on average` : "", bad ? `${bad.toLocaleString()} failed` : ""]
        .filter(Boolean).join(" · "),
    })), { color: CHART_BLUE, format: count, empty: "No requests yet." });

  const MIN_TIMED = 3; // fewer page checks than this is too few to call a site slow
  renderBarList(document.getElementById("chart-net-slow"),
    hosts.filter(([, h]) => h[3] >= MIN_TIMED).map(([host, h]) => ({ label: host, value: h[2] / h[3], title: `${host} · ${plural(h[3], "page check")}` }))
      .sort((a, b) => b.value - a.value).slice(0, 10),
    { color: CHART_ORANGE, format: formatMs, empty: `Shows sites once ${MIN_TIMED}+ of their pages have been checked.` });
}

/* ---------- Insights › Storage: what Packrat keeps on this computer, and where ----------
   In the browser: this extension's storage (storage.local), measured from one full read (each key and
   its JSON value, the way Chrome counts its storage limit), at most every STORAGE_MEASURE_MS and only
   while the widget is open; plus the theme mirrors in localStorage and (Chrome) the picked folder's
   handle in IndexedDB. On disk: the files Media › Save wrote, from their savedMedia records (path and
   size as saved; media.js `savedMediaSummary`). */

const STORAGE_MEASURE_MS = 60 * 1000;
// id, label, what it is, its keys (one ending in "::" is a prefix), what one entry is (null: not counted)
const STORAGE_KINDS = [
  ["previews", "Page previews", "The title, description and image address of each checked page", [CACHE_PREFIX], "page"],
  ["images", "Image sizes", "The size of each image on Media › Images, so the wall lays out at once", [IMAGE_DIM_PREFIX], "image"],
  ["tags", "Tags", "Tags you or the AI added, and automatic ones you removed", [TAGS_PREFIX], "bookmark"],
  ["ai", "AI analyses", "What the AI wrote about each site, and about your collection", [SITE_DESC_PREFIX, "bmgallery::helper::"], "site"],
  ["trash", "Trash", "Removed bookmarks you can restore from Clean up", [TRASH_KEY, FOLDER_REMAP_KEY, PENDING_REMOVAL_KEY], "bookmark"],
  ["saved", "Saved files list", "Which images and videos were saved, where to, and their size", [SAVED_IMAGES_KEY, SAVED_VIDEOS_KEY], "file"],
  ["stats", "Statistics", "The counts behind Network use and AI usage", [NET_STATS_KEY, AI_STATS_KEY], null],
  ["sync", "Import & sync", "Your Reddit connection and the items already imported", ["bmgallery::sync::"], null],
  ["settings", "Settings", "Layout, sorting, theme and your other choices", [PREFS_KEY], null],
];
const STORAGE_OTHER = ["other", "Other", "Anything else Packrat has stored", [], null];

let storageUsage = null;    // { at, total, keys, kinds: [{ id, label, hint, unit, bytes, count }] } or { at, error }
let storageMeasuring = null; // the measurement running now

// Bytes of a string as UTF-8, without encoding it.
function utf8Length(text) {
  let n = text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) continue;
    if (c < 0x800) n += 1;
    else if (c >= 0xd800 && c < 0xdc00) {
      n += 2; // a surrogate pair: 4 bytes for its 2 code units
      i += 1;
    } else n += 2;
  }
  return n;
}

function storageKindOf(key) {
  return STORAGE_KINDS.find(([, , , keys]) => keys.some((k) => (k.endsWith("::") ? key.startsWith(k) : key === k))) || STORAGE_OTHER;
}

// What one stored key adds to its kind's count.
function storageEntries(id, key, value) {
  if (id === "previews" || id === "images" || id === "tags") return 1;
  if (id === "ai") return key.startsWith(SITE_DESC_PREFIX) ? 1 : 0;
  if (id === "trash") return key === TRASH_KEY && Array.isArray(value) ? value.reduce((n, b) => n + ((b && b.items && b.items.length) || 0), 0) : 0;
  if (id === "saved") return value && typeof value === "object" ? Object.keys(value).length : 0;
  return 0;
}

async function measureStorage() {
  const all = await browser.storage.local.get(null);
  const byId = new Map();
  let total = 0;
  let keys = 0;
  for (const [key, value] of Object.entries(all)) {
    const [id, label, hint, , unit] = storageKindOf(key);
    let kind = byId.get(id);
    if (!kind) byId.set(id, kind = { id, label, hint, unit, bytes: 0, count: 0 });
    const bytes = utf8Length(key) + utf8Length(JSON.stringify(value) ?? "");
    kind.bytes += bytes;
    kind.count += storageEntries(id, key, value);
    total += bytes;
    keys += 1;
  }
  return { at: Date.now(), total, keys, kinds: [...byId.values()].sort((a, b) => b.bytes - a.bytes) };
}

// Where storage.local lives. Extensions can't know the profile folder, only the part inside it.
function browserStorageLocation() {
  if (IS_FIREFOX) {
    return {
      inside: `storage/default/moz-extension+++${new URL(browser.runtime.getURL("")).host}^userContextId=4294967295`,
      profile: "your Firefox profile folder (about:support › Profile Folder)",
    };
  }
  return { inside: `Local Extension Settings/${browser.runtime.id}`, profile: "your Chrome profile folder (chrome://version › Profile Path)" };
}

// "~/Downloads/…" for macOS and Linux home folders; others as they are.
const homeShortPath = (path) => path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");

function localStorageBytes() {
  let n = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      n += utf8Length(key) + utf8Length(localStorage.getItem(key) || "");
    }
  } catch (e) {
    // not available: count nothing
  }
  return n;
}

function renderStorage() {
  const card = document.getElementById("storage-card");
  const open = !card.classList.contains("widget-off") && !card.hidden;
  if (open && !storageMeasuring && (!storageUsage || Date.now() - storageUsage.at > STORAGE_MEASURE_MS)) {
    storageMeasuring = measureStorage()
      .then((usage) => { storageUsage = usage; }, (e) => { storageUsage = { at: Date.now(), error: String((e && e.message) || e) }; })
      .finally(() => {
        storageMeasuring = null;
        if (activeTab === "insights") renderStorage();
      });
  }
  const usage = storageUsage && !storageUsage.error ? storageUsage : null;
  const media = Object.keys(MEDIA_KINDS).map((kind) => ({ kind, ...MEDIA_KINDS[kind], ...savedMediaSummary(kind) }));

  const tile = (label, value, sub) => {
    const el = chartEl("div", "kpi");
    el.append(chartEl("div", "kpi-label", label), chartEl("div", "kpi-value", value), chartEl("div", "kpi-sub", sub));
    return el;
  };
  document.getElementById("storage-kpis").replaceChildren(
    tile("In your browser", usage ? formatBytes(usage.total) : "…",
      usage ? `${plural(usage.keys, "item")} in this extension's storage` : storageUsage ? `Couldn't measure: ${storageUsage.error}` : "Measuring…"),
    ...media.map((m) => tile(`Saved ${m.noun}s`, m.bytes ? formatBytes(m.bytes) : "—", // none, or none with a known size
      m.files ? plural(m.files, "file") + (m.unrecorded ? ` (${m.unrecorded.toLocaleString()} without a size)` : "") : "None saved yet")),
  );

  // In the browser.
  const where = browserStorageLocation();
  const path = chartEl("div", "storage-path-row");
  const code = chartEl("code", "storage-path", where.inside);
  path.append(code, copyAddressButton(where.inside, "Copy this path"));
  document.getElementById("storage-where").replaceChildren(
    chartEl("p", "storage-note", `This extension's own storage, inside ${where.profile}:`), path);
  const kinds = usage ? usage.kinds.filter((k) => k.bytes) : [];
  const entries = (k) => (k.unit ? plural(k.count, k.unit) : "");
  renderBarList(document.getElementById("chart-storage"), kinds.map((k) => ({
    label: k.label,
    value: k.bytes,
    title: [k.hint, entries(k)].filter(Boolean).join(" · "),
  })), { color: CHART_BLUE, format: formatBytes, empty: usage ? "Nothing stored yet." : "Measuring…" });
  renderTable(document.getElementById("table-storage"), ["What", "Entries", "Size"],
    kinds.map((k) => [k.label, k.unit ? k.count.toLocaleString() : "—", formatBytes(k.bytes)]));
  const also = [`Your theme and text size are also copied to this page's own storage (${formatBytes(localStorageBytes())}) so they apply before it draws.`];
  if (typeof pickedSaveDir !== "undefined" && pickedSaveDir) also.push("The folder you chose for saving is remembered as a link to it (IndexedDB), not as a copy.");
  also.push("Sizes are each item as text, the way Chrome counts its storage limit; the browser's own files can differ a little.");
  document.getElementById("storage-also").textContent = also.join(" ");

  // On disk.
  const list = document.getElementById("storage-media");
  list.replaceChildren();
  for (const m of media) {
    const block = chartEl("div", "storage-kind");
    const head = chartEl("div", "storage-kind-head");
    head.append(chartEl("span", "storage-kind-name", `${m.folder}`),
      chartEl("span", "storage-kind-meta", m.files ? `${plural(m.files, "file")} · ${m.bytes ? formatBytes(m.bytes) : "size unknown"}` : "None saved yet"));
    block.appendChild(head);
    for (const f of m.folders) {
      const row = chartEl("div", "storage-folder");
      const shown = f.picked ? f.dir : homeShortPath(f.dir);
      const pathEl = chartEl("code", "storage-path", shown);
      pathEl.title = f.picked ? `${f.dir}: the folder you chose (Packrat only knows its name)` : f.dir;
      row.appendChild(pathEl);
      if (m.folders.length > 1) row.appendChild(chartEl("span", "storage-folder-meta", `${plural(f.files, "file")} · ${formatBytes(f.bytes)}`)); // one folder: the kind's line says it
      if (!f.picked) row.appendChild(copyAddressButton(f.dir, "Copy this folder's path"));
      if (f.downloads.length) {
        const show = chartEl("button", "btn btn-ghost btn-small storage-show", "Show");
        show.type = "button";
        show.title = "Show this folder in your file manager";
        show.addEventListener("click", () => revealSavedFolder(f));
        row.appendChild(show);
      }
      block.appendChild(row);
    }
    if (!m.files) {
      block.appendChild(chartEl("p", "storage-note",
        mediaSaveAsk ? `Save on Media › ${m.folder} asks where to save each one.` : `Save on Media › ${m.folder} saves to ${saveFolderLabel(m.kind)}.`));
    }
    list.appendChild(block);
  }
  const unrecorded = media.reduce((n, m) => n + m.unrecorded, 0);
  document.getElementById("storage-media-note").textContent = [
    "Sizes are as saved: files moved or deleted since are still counted.",
    unrecorded ? `${plural(unrecorded, "file")} saved before Packrat recorded where and how big ${unrecorded === 1 ? "isn't" : "aren't"} in the folders above.` : "",
  ].filter(Boolean).join(" ");
}

// A closed Storage widget doesn't measure; turned back on (⚙, Undo, Reset layout), it starts.
new MutationObserver(() => {
  if (activeTab === "insights") renderStorage();
}).observe(document.getElementById("storage-card"), { attributes: true, attributeFilter: ["class", "hidden"] });

/* ---------- Insights widgets: drag to reorder, close, and ⚙ to choose which show ----------
   Every child of #insights-grid with data-widget is a widget. setupWidgets() gives each a
   drag handle and a close button (.widget-tools, shown on hover or keyboard focus). The
   order and closed ones are saved as prefs.insightsLayout; applyInsightsLayout() restores
   them, putting widgets added in later versions at their default place. Closed widgets get
   .widget-off; [hidden] stays for "not available" (the AI ones without the helper), and those
   aren't listed in ⚙. The handle also moves its widget with the arrow keys. */

const insightsGrid = document.getElementById("insights-grid");
const insightsSettingsEl = document.getElementById("insights-settings");
const insightsSettingsBtn = document.getElementById("insights-settings-btn");
const insightsSettingsMenu = document.getElementById("insights-settings-menu");
const insightsWidgetList = document.getElementById("insights-widget-list");
const insightsLayoutReset = document.getElementById("insights-layout-reset");
const insightsLive = document.getElementById("insights-live");
const WIDGET_DEFAULT_ORDER = [...insightsGrid.children].map((w) => w.dataset.widget).filter(Boolean);
const WIDGET_ICONS = {
  handle: '<circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/>',
  close: '<path d="M6 6l12 12"/><path d="M18 6L6 18"/>',
};
let draggedWidget = null;

function insightWidgets() {
  return [...insightsGrid.children].filter((el) => el.dataset.widget);
}

function widgetShown(w) {
  return !w.hidden && !w.classList.contains("widget-off");
}

function saveInsightsLayout() {
  const all = insightWidgets();
  insightsLayout = {
    order: all.map((w) => w.dataset.widget),
    hidden: all.filter((w) => w.classList.contains("widget-off")).map((w) => w.dataset.widget),
  };
  savePrefs();
}

function applyInsightsLayout() {
  const byId = new Map(insightWidgets().map((w) => [w.dataset.widget, w]));
  const order = insightsLayout.order.filter((id) => byId.has(id));
  WIDGET_DEFAULT_ORDER.forEach((id, i) => {
    if (!order.includes(id)) order.splice(Math.min(i, order.length), 0, id);
  });
  for (const id of order) insightsGrid.append(byId.get(id));
  for (const [id, w] of byId) w.classList.toggle("widget-off", insightsLayout.hidden.includes(id));
}

function widgetToolButton(kind, label, title) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `widget-tool widget-${kind}`;
  btn.title = title;
  btn.setAttribute("aria-label", label);
  btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${WIDGET_ICONS[kind]}</svg>`; // constants only
  return btn;
}

function closeWidget(w) {
  w.classList.add("widget-off");
  saveInsightsLayout();
  insightsSettingsBtn.focus(); // the widget, and the button that had focus, are gone
  showToast(`Closed “${w.dataset.title}”. Turn it back on with ⚙ at the top.`, () => {
    w.classList.remove("widget-off");
    saveInsightsLayout();
  });
}

// Arrow keys on a handle: swap places with the previous / next widget that's showing.
function moveWidgetByKey(w, handle, step) {
  const shown = insightWidgets().filter(widgetShown);
  const target = shown[shown.indexOf(w) + step];
  if (!target) return;
  insightsGrid.insertBefore(w, step < 0 ? target : target.nextSibling);
  handle.focus(); // moving it took focus away
  saveInsightsLayout();
  const position = insightWidgets().filter(widgetShown).indexOf(w) + 1;
  insightsLive.textContent = `“${w.dataset.title}” moved to ${position} of ${shown.length}.`;
}

function setupWidgets() {
  for (const w of insightWidgets()) {
    const tools = document.createElement("div");
    tools.className = "widget-tools";
    const handle = widgetToolButton("handle", `Move “${w.dataset.title}” (arrow keys)`, "Drag to move, or use the arrow keys");
    const close = widgetToolButton("close", `Close “${w.dataset.title}”`, "Close (turn it back on with ⚙ at the top)");
    tools.append(handle, close);
    w.prepend(tools);

    // Only the handle starts a drag, so text in the widget can still be selected.
    handle.addEventListener("pointerdown", () => { w.draggable = true; });
    handle.addEventListener("pointerup", () => { if (!draggedWidget) w.draggable = false; });
    handle.addEventListener("keydown", (e) => {
      const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
      if (!step) return;
      e.preventDefault();
      moveWidgetByKey(w, handle, step);
    });
    close.addEventListener("click", () => closeWidget(w));

    w.addEventListener("dragstart", (e) => {
      if (!w.draggable) return;
      draggedWidget = w;
      w.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", w.dataset.widget); // Firefox won't start a drag without data
    });
    w.addEventListener("dragend", () => {
      w.classList.remove("dragging");
      w.draggable = false;
      draggedWidget = null;
      saveInsightsLayout();
    });
  }
}

// While dragging, the widget moves to where it would land: before or after the one under the
// pointer, by which half of it the pointer is in (top/bottom for full-width ones, else left/right).
insightsGrid.addEventListener("dragover", (e) => {
  if (!draggedWidget) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  const target = e.target.closest && e.target.closest("[data-widget]");
  if (!target || target === draggedWidget || target.parentElement !== insightsGrid) return;
  const r = target.getBoundingClientRect();
  const after = target.classList.contains("chart-card-wide") ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
  const ref = after ? target.nextSibling : target;
  if (ref !== draggedWidget && ref !== draggedWidget.nextSibling) insightsGrid.insertBefore(draggedWidget, ref);
});
insightsGrid.addEventListener("drop", (e) => {
  if (draggedWidget) e.preventDefault();
});

// ⚙: a checkbox per available widget, in their current order.
function renderInsightsSettings() {
  insightsWidgetList.replaceChildren(...insightWidgets().filter((w) => !w.hidden).map((w) => {
    const row = document.createElement("label");
    row.className = "tag-option";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !w.classList.contains("widget-off");
    box.dataset.widget = w.dataset.widget;
    const name = document.createElement("span");
    name.className = "tag-option-name";
    name.textContent = w.dataset.title;
    row.append(box, name);
    return row;
  }));
}

function openInsightsSettings() {
  renderInsightsSettings();
  insightsSettingsMenu.hidden = false;
  insightsSettingsBtn.setAttribute("aria-expanded", "true");
  const first = insightsWidgetList.querySelector("input");
  (first || insightsLayoutReset).focus();
}

function closeInsightsSettings({ refocus = false } = {}) {
  if (insightsSettingsMenu.hidden) return;
  insightsSettingsMenu.hidden = true;
  insightsSettingsBtn.setAttribute("aria-expanded", "false");
  if (refocus) insightsSettingsBtn.focus();
}

insightsSettingsMenu.tabIndex = -1; // a click on its text keeps focus inside (see the tag menu)
insightsSettingsBtn.addEventListener("click", () => (insightsSettingsMenu.hidden ? openInsightsSettings() : closeInsightsSettings()));
insightsWidgetList.addEventListener("change", (e) => {
  const box = e.target;
  const w = box.dataset.widget && insightsGrid.querySelector(`[data-widget="${cssEscape(box.dataset.widget)}"]`);
  if (!w) return;
  w.classList.toggle("widget-off", !box.checked);
  saveInsightsLayout();
});
insightsLayoutReset.addEventListener("click", () => {
  insightsLayout = { order: [], hidden: [] };
  applyInsightsLayout();
  savePrefs();
  renderInsightsSettings();
  insightsLayoutReset.focus();
});
insightsSettingsMenu.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeInsightsSettings({ refocus: true });
  }
});
insightsSettingsEl.addEventListener("focusout", (e) => {
  if (!insightsSettingsEl.contains(e.relatedTarget)) closeInsightsSettings();
});
document.addEventListener("pointerdown", (e) => {
  if (!insightsSettingsEl.contains(e.target)) closeInsightsSettings();
});

setupWidgets();

/* ============================================================
   Images tab
   ============================================================ */

/*
   A card only appears once its image's size is known. Each image is "probed" first: just enough of
   the file is downloaded to read its dimensions from the header (then the download is aborted), so
   the card goes straight in at its final height, with a spinner until the image itself arrives.
   Anything that fails — page fetch, probe, the image load itself, or a host's "deleted" placeholder —
   gets a broken-image card instead (IMAGE_FAILED_SHAPE), with a short code: the HTTP status, or
   Timeout / Network error / Removed / Not an image / Can't load.
*/

const IMAGE_FAILED_SHAPE = { w: 4, h: 3 }; // a failed image's card, whose real size is unknown

// The short code a failed image's card shows, from the error its page fetch, probe or check threw.
function imageFailureCode(e) {
  const message = String((e && e.message) || e || "");
  const http = message.match(/HTTP (\d{3})/);
  if (http) return http[1];
  if (/placeholder/i.test(message)) return "Removed";
  if (/not an image/i.test(message)) return "Not an image";
  if ((e && (e.name === "AbortError" || e.name === "TimeoutError")) || /timed? ?out|aborted/i.test(message)) return "Timeout";
  if (NETWORK_ERROR.test(message)) return "Network error";
  return "Can't load";
}

const IMAGE_FAILURE_REASONS = {
  401: "Needs a sign-in", 403: "Access denied", 404: "Not found", 410: "Gone", 429: "Too many requests",
  Removed: "The host replaced it with a placeholder", Timeout: "No answer in time",
  "Network error": "Couldn't reach the site", "Not an image": "The address isn't an image",
  "Can't load": "The browser couldn't show it",
};

function imageFailureReason(code) {
  if (IMAGE_FAILURE_REASONS[code]) return IMAGE_FAILURE_REASONS[code];
  if (/^5\d\d$/.test(code)) return "Server error";
  if (/^4\d\d$/.test(code)) return "Refused by the site";
  return "";
}

// After an <img> fails to load: ask the host directly for the status code it answers with.
async function diagnoseImage(src) {
  try {
    await probeImageHeader(src);
    return "Can't load"; // the file is there; the browser still wouldn't show it
  } catch (e) {
    return imageFailureCode(e);
  }
}

function getImageBookmarks() {
  return allBookmarks.filter((b) => getCategoryForBookmark(b) === "Images");
}

function scheduleImagesRender() {
  if (activeTab !== "images" || imagesRenderScheduled) return;
  imagesRenderScheduled = true;
  setTimeout(() => {
    imagesRenderScheduled = false;
    if (activeTab === "images") renderImagesTab();
  }, HEAVY_RENDER_MS);
}

function imageSrcFor(bookmark) {
  if (isDirectImageUrl(bookmark.url)) return bookmark.url;
  const record = readCache(bookmark.url);
  if (!record || record.status !== "ok") return "";
  if (/^image\//.test(record.fileType || "")) return bookmark.url; // an image file without an image extension
  return record.ogImage || "";
}

function knownImageDims(src) {
  const dims = imageDims.get(src);
  if (!dims || dims.v !== IMAGE_DIMS_VERSION) return null; // never probed, or by an older, laxer version
  if (dims.failed && Date.now() - dims.at > IMAGE_RETRY_MS) return null; // give old failures another go
  if (dims.failed && !dims.code) return null; // failed before failures kept their code: find it out
  return dims;
}

function saveImageDims(src, dims) {
  dims = { ...dims, v: IMAGE_DIMS_VERSION };
  imageDims.set(src, dims);
  browser.storage.local.set({ [IMAGE_DIM_PREFIX + src]: dims }).catch((e) => {
    console.warn("Packrat: could not persist image size for", src, e);
  });
}

/* ---------- Layout: fixed columns, each card goes in the shortest ---------- */

let imageColumns = [];               // { el, height } — height measured in column widths
let imageColumnWidth = 300;
let imageLayoutHidesBroken = false;  // the "Hide broken" setting the columns were laid out with
const imageCards = new Map();        // bookmark url -> { bookmark, src, card, shape, failure }: every card built, kept across renders
const placedImageCards = new Map();  // bookmark url -> card element, in a column now
const imageOrder = [];               // the placed entries (imageCards' values) in placement order (≈ reading order): the slideshow
const pendingImageSrcs = new Map();  // image url -> bookmarks waiting for its probe
const hiddenBrokenImages = new Set(); // bookmark urls of broken images left out while "Hide broken" is ticked
let imageBookmarkList = [];          // image bookmarks as of the last render

function imageColumnCount() {
  const w = window.innerWidth;
  return w > 1100 ? 4 : w > 800 ? 3 : w > 480 ? 2 : 1;
}

// A card's share of its column, in column widths (the caption and gap are fixed pixels).
const imageSlotHeight = (shape) => shape.h / shape.w + (IMAGE_CAPTION_PX + IMAGE_GAP_PX) / imageColumnWidth;
const imageColumnWidthFor = (count) => Math.max(1, (imagesMasonryEl.clientWidth - IMAGE_GAP_PX * (count - 1)) / count);

// Brings the wall up to date without rebuilding it: placed cards stay put with their images loaded,
// ones no longer image bookmarks (or whose image changed) leave, new ones are placed. Only another
// number of columns, or ticking "Hide broken", lays them out again, moving the same card elements, so
// no image reloads. (Rebuilding every card on each visit and bookmark change made the whole wall blink.)
function renderImagesTab() {
  imagesMasonryEl.classList.toggle("hide-broken", hideBrokenImages);
  imageBookmarkList = getImageBookmarks();
  const byUrl = new Map(imageBookmarkList.map((b) => [b.url, b]));
  for (const [url, entry] of [...imageCards]) {
    const bookmark = byUrl.get(url);
    if (!bookmark || imageSrcFor(bookmark) !== entry.src) dropImageCard(url);
    else entry.bookmark = bookmark;
  }
  for (const url of [...hiddenBrokenImages]) {
    if (!byUrl.has(url)) hiddenBrokenImages.delete(url);
  }

  const count = imageColumnCount();
  if (count !== imageColumns.length || hideBrokenImages !== imageLayoutHidesBroken) layOutImageColumns(count);
  else remeasureImageColumns();
  imageBookmarkList.forEach(considerImageBookmark);
  pumpProbes();
  updateImagesLabel();
}

// New columns; the cards already built go back in, in bookmark order, as they're reached below.
function layOutImageColumns(count) {
  imageLayoutHidesBroken = hideBrokenImages;
  imagesMasonryEl.replaceChildren();
  imageColumns = Array.from({ length: count }, () => {
    const el = document.createElement("div");
    el.className = "images-column";
    imagesMasonryEl.appendChild(el);
    return { el, height: 0 };
  });
  imageColumnWidth = imageColumnWidthFor(count);
  placedImageCards.clear();
  hiddenBrokenImages.clear();
  imageOrder.length = 0;
}

// Same columns, maybe a different width: the cards stay where they are, the heights are worked out again.
function remeasureImageColumns() {
  const width = imageColumnWidthFor(imageColumns.length);
  if (Math.abs(width - imageColumnWidth) < 0.5) return;
  imageColumnWidth = width;
  for (const column of imageColumns) {
    column.height = 0;
    for (const card of column.el.children) {
      if (!card.layoutSlot) continue;
      card.layoutSlot.height = imageSlotHeight(card.layoutSlot.shape);
      column.height += card.layoutSlot.height;
    }
  }
}

// A bookmark that's no longer an image (or whose image address changed): its card goes.
function dropImageCard(url) {
  const entry = imageCards.get(url);
  imageCards.delete(url);
  if (!entry) return;
  const { card } = entry;
  if (placedImageCards.get(url) === card) {
    placedImageCards.delete(url);
    if (card.layoutSlot) card.layoutSlot.column.height -= card.layoutSlot.height;
    const i = imageOrder.indexOf(entry);
    if (i !== -1) imageOrder.splice(i, 1);
  }
  const img = card.querySelector("img");
  if (img && imageLoadObserver) imageLoadObserver.unobserve(img);
  card.remove();
}

function considerImageBookmark(bookmark) {
  if (placedImageCards.has(bookmark.url) || hiddenBrokenImages.has(bookmark.url)) return;
  const built = imageCards.get(bookmark.url);
  if (built) {
    // Back into the columns as it is (a card that broke after loading counts as broken).
    placeImageEntry(built, built.failure || (isFailedImageCard(built.card) ? "broken" : ""));
    return;
  }
  const src = imageSrcFor(bookmark);
  if (!src) {
    // A page (e.g. an imgur gallery) needs its og:image found first.
    const record = readCache(bookmark.url);
    if (record && record.status === "error") placeImageCard(bookmark, "", null, imageFailureCode(record.error));
    else if (!isDirectImageUrl(bookmark.url) && !record) enqueueFetch(bookmark, false, "images");
    return;
  }
  const dims = knownImageDims(src);
  if (dims && dims.failed) {
    placeImageCard(bookmark, src, null, dims.code);
    return;
  }
  if (dims && !titleMatchesDims(bookmark.title, dims)) {
    placeImageCard(bookmark, src, null, "Removed");
    return;
  }
  if (dims) {
    placeImageCard(bookmark, src, dims);
    return;
  }
  if (!pendingImageSrcs.has(src)) pendingImageSrcs.set(src, []);
  const waiting = pendingImageSrcs.get(src);
  if (!waiting.some((b) => b.url === bookmark.url)) waiting.push(bookmark);
  enqueueProbe(src);
}

// Firefox titles image bookmarks like "photo.jpg (1181×1692)" — the size
// when it was bookmarked. If the image is now a clearly different shape,
// the host has replaced it with a "this image was deleted" picture.
// (Same shape at a different size is fine — some hosts serve resized copies.)
function titleMatchesDims(title, dims) {
  const m = title.match(/\((\d+)\s*[×x]\s*(\d+)\)\s*$/);
  if (!m || !+m[1] || !+m[2]) return true;
  const drift = Math.abs(Math.log((m[1] / m[2]) / (dims.w / dims.h)));
  const driftRotated = Math.abs(Math.log((m[2] / m[1]) / (dims.w / dims.h)));
  return Math.min(drift, driftRotated) < 0.03;
}

// failure: a code (imageFailureCode) for a broken-image card instead of the image. Builds the card
// once (kept in imageCards), then places it.
function placeImageCard(bookmark, src, dims, failure = "") {
  if (failure && hideBrokenImages) {
    // Left out entirely (not just hidden), so the columns stay balanced; still counted in the label.
    // Built when "Hide broken" is unticked.
    hiddenBrokenImages.add(bookmark.url);
    return;
  }
  const shape = failure ? IMAGE_FAILED_SHAPE : dims;
  const card = buildImageCard(bookmark, src, shape, failure);
  const entry = { bookmark, src, card, shape, failure };
  imageCards.set(bookmark.url, entry);
  // Clicking a card opens the slideshow at it; a broken one opens the bookmark's details instead.
  const open = () => (isFailedImageCard(card) ? openBookmarkCard(entry.bookmark, card) : openLightbox(entry));
  card.addEventListener("click", open);
  card.addEventListener("keydown", (e) => {
    if (e.target === card && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      open();
    }
  });
  placeImageEntry(entry, failure);
}

// Puts a built card into the shortest column (or leaves a broken one out while "Hide broken" is ticked).
function placeImageEntry(entry, failure) {
  const { bookmark, card, shape } = entry;
  if (failure && hideBrokenImages) {
    hiddenBrokenImages.add(bookmark.url);
    card.remove();
    return;
  }
  const column = imageColumns.reduce((a, b) => (b.height < a.height ? b : a));
  column.el.appendChild(card);
  const height = imageSlotHeight(shape);
  column.height += height;
  // A card that breaks after it was placed is hidden by CSS; its column gives its height back.
  card.layoutSlot = { column, height, shape };
  placedImageCards.set(bookmark.url, card);
  imageOrder.push(entry);
}

function isFailedImageCard(card) {
  return Boolean(card.querySelector(".image-frame.is-error"));
}

// Turns a card's frame into the broken-image state, in place (the card keeps its size).
function showImageFailure(frame, code) {
  const card = frame.closest(".image-card");
  if (card && hideBrokenImages && card.layoutSlot) {
    card.layoutSlot.column.height -= card.layoutSlot.height;
    card.layoutSlot = null;
  }
  frame.classList.remove("loaded");
  frame.classList.add("is-error");
  const reason = imageFailureReason(code);
  frame.setAttribute("role", "img");
  frame.setAttribute("aria-label", `Image couldn't load: ${code}${reason ? `, ${reason}` : ""}`);
  frame.replaceChildren(
    iconSvg("broken-image"),
    chartEl("span", "image-error-code", code),
    ...(reason ? [chartEl("span", "image-error-reason", reason)] : []),
  );
  updateImagesLabel();
}

function buildImageCard(bookmark, src, dims, failure = "") {
  const card = document.createElement("div");
  card.className = "image-card";
  card.tabIndex = 0;
  card.setAttribute("role", "button");

  // The frame has the image's exact aspect ratio from the start, so
  // nothing moves when the image arrives; it pulses until then.
  const frame = document.createElement("div");
  frame.className = "image-frame"; // shows a spinner until .loaded or .is-error
  frame.style.aspectRatio = `${dims.w} / ${dims.h}`;

  // Under the image: its own address, a link to the image file itself (grey, blue on hover). A failed
  // card with no image address links to the bookmark.
  const caption = document.createElement("div");
  caption.className = "image-card-caption";
  caption.append(addressLink({ url: src || bookmark.url }, "image-card-link"));
  card.setAttribute("aria-label", `View ${imageTitle(bookmark)}`);
  card.append(frame, caption);

  if (failure) {
    showImageFailure(frame, failure);
    return card;
  }

  const img = document.createElement("img");
  img.decoding = "async";
  img.alt = "";
  img.addEventListener("load", () => {
    const natural = { w: img.naturalWidth, h: img.naturalHeight };
    if (natural.w && !titleMatchesDims(bookmark.title, natural)) {
      showImageFailure(frame, "Removed"); // the host swapped in a placeholder since we probed it
      return;
    }
    // Shown once decoded, so a big photo never decodes (and stalls) mid-scroll.
    const show = () => frame.classList.add("loaded");
    img.decode().then(show, show);
    // If the browser's idea of the size differs (e.g. an odd EXIF
    // rotation), the frame keeps its size now and object-fit covers the
    // gap; remember the real size for next time.
    if (img.naturalWidth && Math.abs(img.naturalWidth / img.naturalHeight - dims.w / dims.h) > 0.02) {
      saveImageDims(src, { w: img.naturalWidth, h: img.naturalHeight, at: Date.now() });
    }
  });
  img.addEventListener("error", async () => {
    // <img> errors carry no status: the spinner keeps going while the host is asked for one.
    const code = await diagnoseImage(src);
    if (!frame.isConnected) return;
    showImageFailure(frame, code);
    saveImageDims(src, { failed: true, code, at: Date.now() });
  });
  frame.appendChild(img);
  startImageLoad(img, src);
  renderSaveOverlay(frame, "images", src); // media.js
  return card;
}

// Images start loading well before they scroll into view: native loading="lazy" waits until the very
// edge in Firefox, so cards showed their spinners and popped in while scrolling.
let imageLoadObserver = null;
function startImageLoad(img, src) {
  if (!imageLoadObserver) {
    imageLoadObserver = new IntersectionObserver((records) => {
      for (const r of records) {
        if (!r.isIntersecting || !r.target.dataset.src) continue;
        imageLoadObserver.unobserve(r.target);
        loadThumbnailInto(r.target, r.target.dataset.src, imageColumnWidth);
        delete r.target.dataset.src;
      }
    }, { root: document.getElementById("images-scroll"), rootMargin: "1500px 0px" });
  }
  img.dataset.src = src;
  imageLoadObserver.observe(img);
}

/* ---------- Card images, shrunk to the size they're shown at ----------
   A 12-megapixel photo drawn into a 300px card is decoded in full, and decoded again each time the
   browser drops it from its (limited) store of decoded images: scrolling a wall of them stalled for
   hundreds of milliseconds a frame even after everything had loaded. So the card grids (Images,
   Videos, Recipes) fetch their images here, nearest the screen first, and anything much bigger than
   its box is shrunk by a worker (thumbs.js) off the page's thread; the <img> gets a blob: URL of the
   small copy. Animated images, SVGs and formats parseImageSize can't read are shown as they are. A
   fetch that's refused or times out hands the <img> the original address (some hosts refuse a plain
   fetch but serve an <img>); a host saying the image is gone fires the <img>'s "error" event. */
const THUMB_CONCURRENCY = 8;
const THUMB_PER_HOST = 6;         // the browser's own limit per host
const THUMB_WORKERS = 2;
const THUMB_TIMEOUT_MS = 30000;   // a whole photo, not just its header
const THUMB_STEP_PX = 160;        // sizes are rounded up to this, so a slightly wider box reuses a copy
const THUMB_MIN_SHRINK = 1.3;     // shrink only images at least this much bigger than needed
const THUMB_CACHE_MAX = 600;      // copies remembered (least recently used dropped first)

const thumbCache = new Map(); // key -> Promise<string>, least recently used first
const thumbBlobUrls = new Map(); // key -> the blob: URL that promise gave, revoked when it's dropped
const thumbQueue = []; // { src, key, box, host, waiting: [{ el, droppable }], resolve, reject }
const thumbJobs = new Map(); // key -> its job while it's queued (not yet started)
const thumbActiveHosts = new Map();
let thumbActive = 0;
const THUMB_DROPPED = new Error("Nobody is waiting for this image any more");

// Points `img` at a copy of `src` sized for a box `boxWidth` × `boxHeight` CSS pixels (height: only for
// object-fit: cover boxes, whose image may need to be wider than the box). Plugins: Packrat.loadThumbnail.
// dropIfRemoved: the <img> is thrown away when it leaves the page (list rows that scrolled away), so if
// it's gone before its turn (and nothing else wants the same copy) the download is skipped. Never for an
// <img> that can be put back, which would then wait for ever.
function loadThumbnailInto(img, src, boxWidth, boxHeight = 0, { dropIfRemoved = false } = {}) {
  img.dataset.thumbOf = src;
  thumbnailFor(src, boxWidth, boxHeight, img, dropIfRemoved).then(
    (url) => { if (img.dataset.thumbOf === src) img.src = url; },
    (e) => { if (e !== THUMB_DROPPED && img.dataset.thumbOf === src) img.dispatchEvent(new Event("error")); },
  );
}

function thumbnailFor(src, boxWidth, boxHeight, el, droppable = false) {
  if (!/^https?:/i.test(src) || !(boxWidth > 0)) return Promise.resolve(src);
  const scale = Math.min(window.devicePixelRatio || 1, 3);
  const step = (n) => Math.ceil((n * scale) / THUMB_STEP_PX) * THUMB_STEP_PX;
  const box = { w: step(boxWidth), h: boxHeight > 0 ? step(boxHeight) : 0 };
  const key = `${box.w}x${box.h} ${src}`;
  const cached = thumbCache.get(key);
  if (cached) {
    thumbCache.delete(key); // most recently used now
    thumbCache.set(key, cached);
    const queued = thumbJobs.get(key);
    if (queued && el) queued.waiting.push({ el, droppable });
    return cached;
  }
  const promise = new Promise((resolve, reject) => {
    const job = { src, key, box, host: hostnameOf(src), waiting: el ? [{ el, droppable }] : [], resolve, reject };
    thumbQueue.push(job);
    thumbJobs.set(key, job);
  });
  thumbCache.set(key, promise);
  promise.catch(() => { if (thumbCache.get(key) === promise) thumbCache.delete(key); }); // gone: ask again next time
  while (thumbCache.size > THUMB_CACHE_MAX) {
    const [oldest] = thumbCache.keys();
    thumbCache.delete(oldest);
    const url = thumbBlobUrls.get(oldest);
    thumbBlobUrls.delete(oldest);
    // An <img> that already loaded it keeps its picture; one still waiting for it is long off screen.
    if (url) URL.revokeObjectURL(url);
  }
  schedulePumpThumbs();
  return promise;
}

// After the code that asked has finished: a list row is built before it's put on the page, and its
// distance from the screen (and whether it's still there) can only be judged once it is.
let thumbPumpScheduled = false;
function schedulePumpThumbs() {
  if (thumbPumpScheduled) return;
  thumbPumpScheduled = true;
  queueMicrotask(() => {
    thumbPumpScheduled = false;
    pumpThumbs();
  });
}

function pumpThumbs() {
  dropAbandonedThumbJobs();
  while (thumbActive < THUMB_CONCURRENCY && thumbQueue.length) {
    const i = nextThumbJob();
    if (i === -1) return;
    const [job] = thumbQueue.splice(i, 1);
    thumbJobs.delete(job.key);
    thumbActive += 1;
    thumbActiveHosts.set(job.host, (thumbActiveHosts.get(job.host) || 0) + 1);
    runThumbJob(job)
      .then((url) => {
        // One dropped from the cache while it was being made (a very long, fast scroll) isn't
        // remembered, but its <img> still gets it: revoking it here would show a broken card.
        if (url !== job.src && thumbCache.has(job.key)) thumbBlobUrls.set(job.key, url);
        job.resolve(url);
      }, job.reject)
      .finally(() => {
        thumbActive -= 1;
        const n = thumbActiveHosts.get(job.host) - 1;
        if (n > 0) thumbActiveHosts.set(job.host, n);
        else thumbActiveHosts.delete(job.host);
        pumpThumbs();
      });
  }
}

// Queued downloads whose every <img> was thrown away (a fast scroll through the list leaves hundreds).
// An <img> counts as thrown away only once it has been seen on the page and isn't any more.
function dropAbandonedThumbJobs() {
  for (let i = thumbQueue.length - 1; i >= 0; i--) {
    const job = thumbQueue[i];
    let abandoned = job.waiting.length > 0;
    for (const w of job.waiting) {
      if (w.el.isConnected) {
        w.shown = true;
        abandoned = false;
      } else if (!w.droppable || !w.shown) {
        abandoned = false;
      }
    }
    if (!abandoned) continue;
    thumbQueue.splice(i, 1);
    thumbJobs.delete(job.key);
    job.reject(THUMB_DROPPED); // also forgets it in thumbCache, so a new row asks again
  }
}

// The waiting image nearest the screen whose host has room (-1: none). Ones not on screen at all
// (another tab, or a card that left) come after the rest.
function nextThumbJob() {
  const viewport = window.innerHeight;
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < thumbQueue.length; i++) {
    const job = thumbQueue[i];
    if ((thumbActiveHosts.get(job.host) || 0) >= THUMB_PER_HOST) continue;
    let distance = viewport * 100;
    for (const { el } of job.waiting) {
      if (!el.isConnected) continue;
      const r = el.getBoundingClientRect();
      if (r.width || r.height) distance = Math.min(distance, r.bottom < 0 ? -r.bottom : r.top > viewport ? r.top - viewport : 0);
    }
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
      if (distance === 0) break;
    }
  }
  return best;
}

// Resolves to a blob: URL (a small copy, or the file itself when it's small or can't be shrunk), or
// to job.src when the fetch didn't work out. Rejects (ImageGoneError) when the host says it's gone.
async function runThumbJob(job) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), THUMB_TIMEOUT_MS);
  const net = trackRequest("images", job.src);
  let blob;
  try {
    const response = await fetch(job.src, { signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer" });
    net.outcome = statusOutcome(response.status);
    // Refused (sign-in, hotlink rules, rate limit): an <img>, which sends cookies, may still be let in.
    if ([401, 403, 429].includes(response.status)) throw new Error(`HTTP ${response.status}`);
    // Some hosts send a 404 *with* a "deleted" image as the body (i.redd.it): never show it.
    if (!response.ok) throw new ImageGoneError(`HTTP ${response.status}`);
    if (response.redirected && PLACEHOLDER_URL.test(new URL(response.url).pathname)) {
      throw new ImageGoneError("Redirected to a placeholder: " + response.url);
    }
    if (/^text\/html/i.test(response.headers.get("content-type") || "")) throw new ImageGoneError("Not an image");
    blob = await response.blob();
    net.done(net.outcome, blob.size);
  } catch (e) {
    net.done(net.outcome || errorOutcome(e, null));
    if (e instanceof ImageGoneError) throw e;
    return job.src;
  } finally {
    clearTimeout(timeoutId);
  }
  return URL.createObjectURL(await shrinkImageBlob(blob, job.box));
}

async function shrinkImageBlob(blob, box) {
  const head = new Uint8Array(await blob.slice(0, PROBE_MAX_BYTES).arrayBuffer());
  const size = parseImageSize(head);
  if (!size || size === UNSUPPORTED_IMAGE || isVectorOrAnimated(head)) return blob;
  // A cover box needs the image's height to fill it too, which a wide image only does when wider still.
  const need = Math.max(box.w, box.h ? (box.h * size.width) / size.height : 0);
  if (size.width < need * THUMB_MIN_SHRINK) return blob;
  const width = Math.ceil(need / THUMB_STEP_PX) * THUMB_STEP_PX;
  const transparent = !(head[0] === 0xff && head[1] === 0xd8); // anything but a JPEG may have see-through parts
  try {
    return await shrinkInWorker(blob, width, transparent);
  } catch (e) {
    return blob; // the worker couldn't read it: the browser gets the file itself
  }
}

// SVG, GIF (usually animated), animated WebP (VP8X flag) and animated PNG (acTL before the image data).
function isVectorOrAnimated(b) {
  const ascii = (i, n) => String.fromCharCode(...b.subarray(i, i + n));
  if (ascii(0, 4) === "GIF8") return true;
  if (ascii(0, 4) === "RIFF" && ascii(8, 8) === "WEBPVP8X") return Boolean(b[20] & 0x02);
  if (b[0] === 0x89 && ascii(1, 3) === "PNG") {
    // Chunks: 4-byte length, 4-byte type, data, 4-byte CRC.
    for (let i = 8; i + 8 <= b.length; ) {
      const type = ascii(i + 4, 4);
      if (type === "acTL") return true;
      if (type === "IDAT") return false;
      i += 12 + (((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0);
    }
    return false;
  }
  return /^\s*</.test(ascii(0, 64)); // SVG / XML
}

let thumbWorkers = null; // created on first use; [] when workers can't run here
const thumbWorkerJobs = new Map(); // id -> { resolve, reject, worker }
let thumbWorkerId = 0;

function shrinkInWorker(blob, width, transparent) {
  if (!thumbWorkers) {
    thumbWorkers = [];
    try {
      for (let i = 0; i < THUMB_WORKERS; i++) {
        const worker = new Worker("thumbs.js");
        worker.onmessage = ({ data }) => {
          const job = thumbWorkerJobs.get(data.id);
          thumbWorkerJobs.delete(data.id);
          if (job) data.blob ? job.resolve(data.blob) : job.reject(new Error(data.error));
        };
        // The script didn't load (or crashed): everything it had falls back to the files themselves.
        worker.onerror = () => {
          thumbWorkers = thumbWorkers.filter((w) => w !== worker);
          for (const [id, job] of thumbWorkerJobs) {
            if (job.worker !== worker) continue;
            thumbWorkerJobs.delete(id);
            job.reject(new Error("Thumbnail worker failed"));
          }
        };
        thumbWorkers.push(worker);
      }
    } catch (e) {
      thumbWorkers = [];
    }
  }
  if (!thumbWorkers.length) return Promise.reject(new Error("No thumbnail worker"));
  const id = ++thumbWorkerId;
  const worker = thumbWorkers[id % thumbWorkers.length];
  return new Promise((resolve, reject) => {
    thumbWorkerJobs.set(id, { resolve, reject, worker });
    worker.postMessage({ id, blob, width, transparent });
  });
}

function imageTitle(bookmark) {
  const record = readCache(bookmark.url);
  return (record && record.status === "ok" && record.ogTitle) || bookmark.title || hostnameOf(bookmark.url);
}

/* ---------- Slideshow: a full-window view of one image, ← / → through the rest ----------
   Built once. Steps through imageOrder (the order cards were placed, so roughly reading order),
   skipping broken cards; the neighbours are preloaded. Esc, ×, or a click outside the image closes it. */

let lightbox = null;   // { el, stage, img, title, link, count, prev, next, close }
let lightboxEntry = null;
let lightboxReturnFocus = null;

function slideshowEntries() {
  return imageOrder.filter((entry) => entry.src && entry.card.isConnected && !isFailedImageCard(entry.card));
}

// Where an entry is in the slideshow, by bookmark (a re-render, e.g. on resize, makes new entry objects).
function slideshowIndex(entries, entry) {
  return entry ? entries.findIndex((e) => e.bookmark.url === entry.bookmark.url) : -1;
}

function buildLightbox() {
  const el = chartEl("div", "lightbox");
  el.hidden = true;
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-label", "Image viewer");
  el.tabIndex = -1; // a click on the image keeps focus here, so the arrow keys and Esc still work
  const button = (className, label, icon) => {
    const btn = chartEl("button", className);
    btn.type = "button";
    btn.title = label;
    btn.setAttribute("aria-label", label);
    if (icon) btn.append(iconSvg(icon));
    else btn.textContent = "×";
    return btn;
  };
  const close = button("lightbox-close", "Close (Esc)");
  const prev = button("lightbox-nav lightbox-prev", "Previous image (←)", "chevron-left");
  const next = button("lightbox-nav lightbox-next", "Next image (→)", "chevron-right");
  const stage = chartEl("div", "lightbox-stage");
  const img = chartEl("img");
  img.alt = "";
  img.decoding = "async";
  stage.append(img);
  const title = chartEl("div", "lightbox-title");
  const link = chartEl("div", "lightbox-link");
  const count = chartEl("span", "lightbox-count");
  const meta = chartEl("div", "lightbox-meta");
  meta.append(link, count);
  const caption = chartEl("div", "lightbox-caption");
  caption.append(title, meta);
  el.append(stage, caption, prev, next, close);
  document.body.append(el);

  img.addEventListener("load", () => stage.classList.add("loaded"));
  img.addEventListener("error", () => stage.classList.add("loaded", "is-error"));
  close.addEventListener("click", closeLightbox);
  prev.addEventListener("click", () => stepLightbox(-1));
  next.addEventListener("click", () => stepLightbox(1));
  // A click on the dark area (not the image, caption or buttons) closes it.
  el.addEventListener("click", (e) => {
    if (e.target === el || e.target === stage) closeLightbox();
  });
  el.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeLightbox();
    else if (e.key === "ArrowLeft") stepLightbox(-1);
    else if (e.key === "ArrowRight") stepLightbox(1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  return { el, stage, img, title, link, count, prev, next, close };
}

function openLightbox(entry) {
  if (!lightbox) lightbox = buildLightbox();
  lightboxReturnFocus = entry.card;
  lightbox.el.hidden = false;
  document.body.classList.add("lightbox-open");
  showLightboxEntry(entry);
  lightbox.close.focus();
}

function closeLightbox() {
  if (!lightbox || lightbox.el.hidden) return;
  lightbox.el.hidden = true;
  lightbox.img.removeAttribute("src");
  document.body.classList.remove("lightbox-open");
  lightboxEntry = null;
  if (lightboxReturnFocus && lightboxReturnFocus.isConnected) lightboxReturnFocus.focus();
}

function stepLightbox(delta) {
  const entries = slideshowEntries();
  if (!entries.length) return closeLightbox();
  const at = slideshowIndex(entries, lightboxEntry);
  const index = at === -1 ? 0 : (at + delta + entries.length) % entries.length; // wraps around
  showLightboxEntry(entries[index]);
}

function showLightboxEntry(entry) {
  lightboxEntry = entry;
  lightboxReturnFocus = entry.card;
  const entries = slideshowEntries();
  const index = slideshowIndex(entries, entry);
  const { stage, img, title, link, count, prev, next } = lightbox;
  stage.classList.remove("loaded", "is-error");
  img.src = entry.src;
  img.alt = imageTitle(entry.bookmark);
  title.textContent = imageTitle(entry.bookmark);
  link.replaceChildren(addressLink({ url: entry.src }, "lightbox-url"));
  count.textContent = index === -1 ? "" : `${(index + 1).toLocaleString()} of ${entries.length.toLocaleString()}`;
  prev.hidden = next.hidden = entries.length < 2;
  // Preload the neighbours, so stepping is instant.
  if (entries.length > 1 && index !== -1) {
    for (const d of [-1, 1]) new Image().src = entries[(index + d + entries.length) % entries.length].src;
  }
}

/* Saving images (and videos) lives in media.js: see "Media" there. */

// Called when a page fetch finishes — an image page may now have its og:image.
function onImageBookmarkFetched(bookmark) {
  if (activeTab !== "images" || getCategoryForBookmark(bookmark) !== "Images") return;
  considerImageBookmark(bookmark);
  updateImagesLabel();
}

function onImageProbed(src) {
  const waiting = pendingImageSrcs.get(src);
  pendingImageSrcs.delete(src);
  if (activeTab === "images" && waiting) waiting.forEach(considerImageBookmark);
  updateImagesLabel();
}

let imagesLabelFrame = 0;
function updateImagesLabel() {
  if (imagesLabelFrame) return;
  imagesLabelFrame = requestAnimationFrame(() => {
    imagesLabelFrame = 0;
    drawImagesLabel();
  });
}

function drawImagesLabel() {
  const failed = imagesMasonryEl.querySelectorAll(".image-frame.is-error").length + hiddenBrokenImages.size;
  const shown = placedImageCards.size + hiddenBrokenImages.size;
  const checking = pendingImageSrcs.size > 0 || fetchQueue.some((item) => item.source === "images") ||
    imageBookmarkList.some((b) => (readCache(b.url) || {}).status === "loading");
  imagesCountLabel.textContent = plural(shown - failed, "image") +
    (failed ? ` · ${failed.toLocaleString()} couldn't load${hideBrokenImages ? " (hidden)" : ""}` : "") +
    (checking ? " · checking more…" : "");
  imagesEmptyState.hidden = shown > 0 || checking;
  renderSaveControls("images"); // media.js
}

/* ---------- Probe queue (separate from the page-fetch queue) ---------- */

const probeQueue = [];
const probeQueued = new Set();
const probeHostsInFlight = new Map(); // hostname -> active probes
let activeProbes = 0;

function enqueueProbe(src) {
  if (probeQueued.has(src) || knownImageDims(src)) return;
  probeQueued.add(src);
  probeQueue.push(src);
  pumpProbes();
}

function pumpProbes() {
  while (activeTab === "images" && activeProbes < PROBE_CONCURRENCY) {
    const index = probeQueue.findIndex((src) => (probeHostsInFlight.get(hostnameOf(src)) || 0) < PROBE_PER_HOST);
    if (index === -1) return;
    const src = probeQueue.splice(index, 1)[0];
    const host = hostnameOf(src);
    activeProbes += 1;
    probeHostsInFlight.set(host, (probeHostsInFlight.get(host) || 0) + 1);

    probeImageSize(src)
      .then(({ width, height }) => saveImageDims(src, { w: width, h: height, at: Date.now() }))
      .catch((e) => saveImageDims(src, { failed: true, code: imageFailureCode(e), at: Date.now() }))
      .finally(() => {
        activeProbes -= 1;
        probeHostsInFlight.set(host, probeHostsInFlight.get(host) - 1);
        probeQueued.delete(src);
        onImageProbed(src);
        pumpProbes();
      });
  }
}

// The host answered, and the answer is "this image is gone" — don't let
// the browser-decode fallback render whatever picture came with it.
class ImageGoneError extends Error {}

async function probeImageSize(src) {
  let fetchError = null;
  try {
    const size = await probeImageHeader(src);
    if (size) return size;
  } catch (e) {
    if (e instanceof ImageGoneError) throw e;
    // Network-level failure: some hosts refuse a plain fetch but serve an
    // <img> fine — fall through.
    fetchError = e;
  }
  // Unparseable format (AVIF, HEIC, ...) or the fetch was refused: let the
  // browser load and decode it. If that fails too, the fetch's error says more (timeout, network).
  try {
    return await decodeImageSize(src);
  } catch (e) {
    throw fetchError || e;
  }
}

// Reads the response stream only until the dimensions can be parsed.
async function probeImageHeader(src) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const net = trackRequest("probe", src);
  let read = 0; // bytes downloaded before stopping
  try {
    const response = await fetch(src, { signal: controller.signal, credentials: "omit", referrerPolicy: "no-referrer" });
    net.outcome = statusOutcome(response.status);
    // Some hosts send a 404 *with* a "deleted" image as the body (i.redd.it).
    if (!response.ok) throw new ImageGoneError(`HTTP ${response.status}`);
    if (response.redirected && PLACEHOLDER_URL.test(new URL(response.url).pathname)) {
      throw new ImageGoneError("Redirected to a placeholder: " + response.url);
    }
    const type = response.headers.get("content-type") || "";
    if (/^text\/html/i.test(type)) throw new ImageGoneError("Not an image");

    const reader = response.body.getReader();
    let bytes = new Uint8Array(0);
    while (bytes.length < PROBE_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (value) {
        read += value.length;
        const joined = new Uint8Array(bytes.length + value.length);
        joined.set(bytes);
        joined.set(value, bytes.length);
        bytes = joined;
      }
      const size = parseImageSize(bytes);
      if (size === UNSUPPORTED_IMAGE) return null;
      if (size) return size;
      if (done) return null;
    }
    return null;
  } catch (e) {
    if (!net.outcome) net.outcome = errorOutcome(e, null);
    throw e;
  } finally {
    clearTimeout(timeoutId);
    controller.abort(); // stop downloading the rest of the file
    net.done(net.outcome || "ok", read);
  }
}

function decodeImageSize(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timeoutId = setTimeout(() => reject(new Error("Timed out")), FETCH_TIMEOUT_MS * 2);
    img.onload = () => {
      clearTimeout(timeoutId);
      if (img.naturalWidth && img.naturalHeight) resolve({ width: img.naturalWidth, height: img.naturalHeight });
      else reject(new Error("Empty image"));
    };
    img.onerror = () => {
      clearTimeout(timeoutId);
      reject(new Error("Image failed to load"));
    };
    img.src = src;
  });
}

/* ---------- Image header parsing ---------- */

const UNSUPPORTED_IMAGE = { unsupported: true };

/** Returns { width, height }, null (need more bytes), or UNSUPPORTED_IMAGE. */
function parseImageSize(b) {
  const ascii = (i, n) => String.fromCharCode(...b.subarray(i, i + n));
  const u16le = (i) => b[i] | (b[i + 1] << 8);
  const u24le = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const u32be = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const i32le = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);
  const size = (width, height) => (width > 0 && height > 0 ? { width, height } : UNSUPPORTED_IMAGE);

  if (b.length < 4) return null;
  if (b[0] === 0x89 && ascii(1, 3) === "PNG") return b.length < 24 ? null : size(u32be(16), u32be(20));
  if (ascii(0, 4) === "GIF8") return b.length < 10 ? null : size(u16le(6), u16le(8));
  if (b[0] === 0xff && b[1] === 0xd8) return parseJpegSize(b);
  if (ascii(0, 2) === "BM") return b.length < 26 ? null : size(i32le(18), Math.abs(i32le(22)));
  if (ascii(0, 4) === "RIFF") {
    if (b.length < 16) return null;
    if (ascii(8, 4) !== "WEBP") return UNSUPPORTED_IMAGE;
    const chunk = ascii(12, 4);
    if (b.length < (chunk === "VP8L" ? 25 : 30)) return null;
    if (chunk === "VP8 ") return size(u16le(26) & 0x3fff, u16le(28) & 0x3fff);
    if (chunk === "VP8L") {
      return size(
        1 + (((b[22] & 0x3f) << 8) | b[21]),
        1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6))
      );
    }
    if (chunk === "VP8X") return size(1 + u24le(24), 1 + u24le(27));
    return UNSUPPORTED_IMAGE;
  }

  // SVG is text: look for the <svg ...> tag in the first few KB.
  const text = new TextDecoder().decode(b.subarray(0, 8192));
  if (/^\s*</.test(text)) {
    const tag = text.match(/<svg\b[^>]*>/i);
    if (tag) return parseSvgSize(tag[0]);
    if (/<(!doctype\s+html|html|head|body)\b/i.test(text)) return UNSUPPORTED_IMAGE; // a web page
    return b.length < 8192 ? null : UNSUPPORTED_IMAGE;
  }
  return UNSUPPORTED_IMAGE; // AVIF, HEIC, ... — handled by decodeImageSize
}

function parseJpegSize(b) {
  const u16be = (i) => (b[i] << 8) | b[i + 1];
  let i = 2;
  let orientation = 0; // 0 = no EXIF orientation seen yet
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i += 1; continue; }
    const marker = b[i + 1];
    if (marker === 0xff) { i += 1; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { i += 2; continue; }
    const length = u16be(i + 2);
    if (marker === 0xe1 && !orientation) {
      if (i + 2 + length > b.length) return null; // need the whole EXIF block
      orientation = jpegExifOrientation(b, i + 4, i + 2 + length);
    }
    // SOFn markers carry the size (C4, C8 and CC are other things).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = u16be(i + 5);
      const width = u16be(i + 7);
      if (!width || !height) return UNSUPPORTED_IMAGE;
      // Orientations 5–8 are rotated 90°, and Firefox displays them rotated.
      return orientation >= 5 ? { width: height, height: width } : { width, height };
    }
    i += 2 + length;
  }
  return null;
}

function jpegExifOrientation(b, start, end) {
  if (String.fromCharCode(...b.subarray(start, start + 6)) !== "Exif\0\0") return 0;
  const tiff = start + 6;
  const little = b[tiff] === 0x49; // "II" = little-endian
  const u16 = (i) => (little ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1]);
  const u32 = (i) => (little
    ? (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0
    : ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0);
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return 0;
  const entries = u16(ifd);
  for (let k = 0; k < entries; k++) {
    const entry = ifd + 2 + k * 12;
    if (entry + 12 > end) return 0;
    if (u16(entry) === 0x0112) return u16(entry + 8);
  }
  return 0;
}

function parseSvgSize(tag) {
  const attr = (name) => {
    const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`, "i"));
    return m ? m[1] : null;
  };
  const px = (value) => (value && /^\s*[\d.]+\s*(px)?\s*$/.test(value) ? parseFloat(value) : 0);
  let width = px(attr("width"));
  let height = px(attr("height"));
  const viewBox = (attr("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  if ((!width || !height) && viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0) {
    if (width) height = (width * viewBox[3]) / viewBox[2];
    else if (height) width = (height * viewBox[2]) / viewBox[3];
    else [width, height] = [viewBox[2], viewBox[3]];
  }
  return width > 0 && height > 0 ? { width, height } : UNSUPPORTED_IMAGE;
}


/* ============================================================
   Removing and restoring bookmarks
   ============================================================ */

function plural(n, one, many = one + "s") {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

// "12 bookmarks", "3 folders", "12 bookmarks and 2 folders" (separators aren't counted).
function itemsLabel(items) {
  const folders = items.filter((i) => i.kind === "folder").length;
  const bookmarks = items.filter((i) => (!i.kind || i.kind === "moved") && !isSeparatorItem(i)).length;
  if (folders && bookmarks) return `${plural(bookmarks, "bookmark")} and ${plural(folders, "folder")}`;
  return folders ? plural(folders, "folder") : plural(bookmarks, "bookmark");
}

const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function formatDate(ts) {
  return ts ? dateFormatter.format(ts) : "unknown date";
}

/* ---------- Long-running jobs (bulk remove / restore) ----------
   Only one runs at a time. Work happens in small chunks with a yield to
   the browser in between, so the page keeps scrolling, typing and
   clicking normally; the job bar shows progress and a Cancel button. */

let currentJob = null; // { label, total, done, cancelled }

// A MessageChannel hop lets queued input/rendering run, and unlike
// setTimeout it isn't throttled to 1/s when this tab is in the background.
function yieldToBrowser() {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve();
    channel.port2.postMessage(null);
  });
}

function startJob(label, total) {
  currentJob = { label, total, done: 0, cancelled: false, samples: [] };
  hideToast();
  jobLabel.textContent = label;
  jobCancelBtn.disabled = false;
  jobCancelBtn.textContent = "Cancel";
  jobBar.hidden = false;
  updateJobBar();
  if (activeTab === "cleanup") renderCleanup(); // disable the action buttons right away
  return currentJob;
}

function formatDuration(seconds) {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

let jobBarFrame = null;
function updateJobBar() {
  if (jobBarFrame || !currentJob) return;
  jobBarFrame = requestAnimationFrame(() => {
    jobBarFrame = null;
    const job = currentJob;
    if (!job) return;
    const { done, total, samples } = job;

    // Rate over the last ~10s, so the estimate follows Firefox's real speed.
    const now = performance.now();
    samples.push([now, done]);
    while (samples.length > 2 && now - samples[0][0] > 10000) samples.shift();
    const [t0, d0] = samples[0];
    const rate = now - t0 > 1000 ? ((done - d0) / (now - t0)) * 1000 : 0;

    let text = `${done.toLocaleString()} of ${total.toLocaleString()}`;
    if (rate > 0) text += ` · ${Math.round(rate).toLocaleString()}/s · ~${formatDuration((total - done) / rate)} left`;
    jobCount.textContent = text;
    jobFill.style.width = (total ? (done / total) * 100 : 0) + "%";
  });
}

function endJob() {
  currentJob = null;
  jobBar.hidden = true;
  scheduleBookmarksReload(); // reloads were held back while the job ran
  scheduleCleanupRender();
}

function jobBusyMessage() {
  showToast("Wait for the current operation to finish (or cancel it) first.");
}

// One getTree call instead of thousands of bookmarks.get calls.
async function getTreeIndex() {
  const [rootNode] = await browser.bookmarks.getTree();
  const nodes = new Map();
  const walk = (node) => {
    nodes.set(node.id, node);
    (node.children || []).forEach(walk);
  };
  walk(rootNode);
  return nodes;
}

const JOB_CHUNK = 25;      // starting batch size for bulk removes
const MIN_JOB_CHUNK = 5;
const MAX_JOB_CHUNK = 250;

// Firefox has no batch remove, and how many removes it can take at once
// depends on the machine, Sync, open bookmark windows... So measure:
// grow the batch while throughput keeps improving, back off when it drops.
// `best` decays slowly so a bigger batch gets re-tried later.
function tuneChunkSize(size, rate, best) {
  if (rate >= best * 0.95) return { size: Math.min(MAX_JOB_CHUNK, Math.ceil(size * 1.25)), best: Math.max(best, rate) };
  return { size: Math.max(MIN_JOB_CHUNK, Math.floor(size / 1.5)), best: best * 0.98 };
}

/**
 * Removes bookmarks from Firefox for real — but first records exactly
 * where each one lived (folder + position, plus the folder chain above it)
 * in the trash, and saves that BEFORE deleting anything. So every removal
 * can be undone, even after this page or the browser has been closed.
 *
 * Speed: Firefox's bookmarks.remove() gets very slow in big folders
 * (measured: ~8/s from a 3,600-bookmark folder vs ~230/s from a 500 one),
 * but moving a bookmark out of a big folder stays fast and removeTree()
 * deletes a whole folder in one call. So bookmarks are moved into a
 * staging folder that is deleted every STAGING_FLUSH moves (~270/s
 * measured in the 3,600 case — about 35× faster).
 *
 * Resolves to how many were removed (falsy when none were).
 */
async function removeBookmarks(bookmarks, reason) {
  if (currentJob) return jobBusyMessage();

  const job = startJob(`Removing ${plural(bookmarks.length, "bookmark")}…`, bookmarks.length);
  let batch = null;
  const removed = [];
  try {
    const nodes = await getTreeIndex();
    const folderPaths = new Map(bookmarks.map((b) => [b.id, b.folderPath]));
    const items = bookmarks
      .map((b) => nodes.get(b.id))
      .filter((node) => node && node.url && !isSeparatorNode(node))
      .map((node) => ({
        id: node.id,
        title: node.title,
        url: node.url,
        parentId: node.parentId,
        index: node.index,
        dateAdded: node.dateAdded || 0,
        folderPath: folderPaths.get(node.id) || "",
      }));
    if (items.length === 0) return;
    job.total = items.length;

    // Every folder above a removed bookmark, so a restore can rebuild any
    // that get deleted in the meantime (same name, same place).
    const folders = {};
    for (const item of items) {
      for (let id = item.parentId; id && !folders[id] && id !== ROOT_FOLDER_ID; ) {
        const folder = nodes.get(id);
        if (!folder) break;
        folders[id] = { title: folder.title, parentId: folder.parentId, index: folder.index };
        id = folder.parentId;
      }
    }

    batch = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, removedAt: Date.now(), reason, items, folders };
    trash.unshift(batch);
    try {
      await saveTrash();
    } catch (e) {
      trash.shift();
      batch = null;
      console.warn("Packrat: could not save trash", e);
      showToast("Couldn't save an undo record, so nothing was removed.");
      return;
    }

    let staging = null;  // id of the current staging folder
    let staged = [];      // items moved into it, not yet deleted
    const flushStaging = async () => {
      if (!staging) return;
      await browser.bookmarks.removeTree(staging);
      removed.push(...staged);
      staged = [];
      staging = null;
      await browser.storage.local.remove(PENDING_REMOVAL_KEY);
    };

    let chunkSize = JOB_CHUNK;
    let bestRate = 0;
    try {
      for (let i = 0; i < items.length && !job.cancelled; ) {
        if (!staging) {
          staging = (await browser.bookmarks.create({ parentId: OTHER_BOOKMARKS_ID, title: STAGING_TITLE })).id;
          // Recorded first, so a closed page can finish the job next time.
          await browser.storage.local.set({ [PENDING_REMOVAL_KEY]: { folderId: staging, batchId: batch.id } });
        }
        const chunk = items.slice(i, i + chunkSize);
        const started = performance.now();
        const results = await Promise.allSettled(chunk.map((item) => browser.bookmarks.move(item.id, { parentId: staging })));
        results.forEach((result, k) => {
          if (result.status === "fulfilled") staged.push(chunk[k]);
          else console.warn("Packrat: could not remove", chunk[k].url, result.reason);
        });
        ({ size: chunkSize, best: bestRate } = tuneChunkSize(chunkSize, chunk.length / Math.max(1, performance.now() - started), bestRate));
        i += chunk.length;
        if (staged.length >= STAGING_FLUSH) await flushStaging();
        job.done = i;
        updateJobBar();
        await yieldToBrowser();
      }
    } finally {
      // Also on cancel: whatever was already moved is deleted (it's in the trash).
      await flushStaging().catch((e) => console.warn("Packrat: could not delete staging folder", e));
    }
  } finally {
    // The trash must list exactly what was actually removed.
    if (batch && removed.length < batch.items.length) {
      batch.items = removed;
      if (removed.length === 0) trash = trash.filter((b) => b !== batch);
      await saveTrash().catch((e) => console.warn("Packrat: could not save trash", e));
    }
    removed.forEach((item) => brokenSelection.delete(item.id));
    endJob();
  }

  if (!batch) return;
  if (removed.length === 0) {
    showToast(job.cancelled ? "Cancelled — nothing was removed." : "Couldn't remove those bookmarks.");
    return;
  }
  const message = job.cancelled
    ? `Cancelled — removed ${removed.length.toLocaleString()} of ${job.total.toLocaleString()} bookmarks.`
    : `Removed ${plural(removed.length, "bookmark")}.`;
  showToast(message, () => restoreFromTrash(batch.id));
  return removed.length;
}

/**
 * Deletes folders that have no bookmarks anywhere inside them. Like
 * bookmark removal, the whole subtree (subfolders and separators, with
 * exact positions) is saved to the trash first, so it can be restored.
 */
async function deleteEmptyFolders(folderIds) {
  if (currentJob) return jobBusyMessage();
  const job = startJob(`Deleting ${plural(folderIds.length, "empty folder")}…`, folderIds.length);
  let batch = null;
  const deletedTops = new Set();
  const topOf = new Map(); // item id -> the deleted folder it lives under
  try {
    const nodes = await getTreeIndex();
    const hasBookmarks = (node) => (node.children || []).some((c) =>
      c.children ? hasBookmarks(c) : Boolean(c.url) && !isSeparatorNode(c) && !isBrokenSeparator(c));
    // Re-check against the live tree: only folders that are still empty.
    const tops = folderIds.filter((id) => {
      const node = nodes.get(id);
      return node && node.children && !BUILT_IN_FOLDERS.has(id) && !hasBookmarks(node);
    });
    if (tops.length === 0) return;
    job.total = tops.length;

    const items = [];
    const folders = {};
    const collect = (node, top) => {
      topOf.set(node.id, top);
      const base = { id: node.id, parentId: node.parentId, index: node.index, folderPath: (folderInfo.get(node.parentId) || {}).path || "" };
      if (node.children) {
        items.push({ ...base, kind: "folder", title: node.title });
        folders[node.id] = { title: node.title, parentId: node.parentId, index: node.index };
        node.children.forEach((child) => collect(child, top));
      } else if (isSeparatorNode(node) || isBrokenSeparator(node)) {
        items.push({ ...base, kind: "separator", title: "" });
      }
    };
    for (const id of tops) {
      collect(nodes.get(id), id);
      // ...and the folders above it, in case those get deleted later too.
      for (let up = nodes.get(id).parentId; up && !folders[up] && up !== ROOT_FOLDER_ID; up = nodes.get(up).parentId) {
        const folder = nodes.get(up);
        folders[up] = { title: folder.title, parentId: folder.parentId, index: folder.index };
      }
    }

    batch = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, removedAt: Date.now(), reason: "Empty folders", items, folders };
    trash.unshift(batch);
    try {
      await saveTrash();
    } catch (e) {
      trash.shift();
      batch = null;
      console.warn("Packrat: could not save trash", e);
      showToast("Couldn't save an undo record, so nothing was deleted.");
      return;
    }

    // Deleting a later folder first keeps earlier siblings' positions valid.
    const ordered = tops.slice().sort((a, b) => nodes.get(b).index - nodes.get(a).index);
    for (const id of ordered) {
      if (job.cancelled) break;
      try {
        await browser.bookmarks.removeTree(id);
        deletedTops.add(id);
      } catch (e) {
        console.warn("Packrat: could not delete folder", id, e);
      }
      job.done += 1;
      updateJobBar();
      if (job.done % JOB_CHUNK === 0) await yieldToBrowser();
    }
  } finally {
    if (batch && deletedTops.size < job.total) {
      batch.items = batch.items.filter((item) => deletedTops.has(topOf.get(item.id)));
      if (batch.items.length === 0) trash = trash.filter((b) => b !== batch);
      await saveTrash().catch((e) => console.warn("Packrat: could not save trash", e));
    }
    endJob();
  }

  if (!batch) return;
  if (deletedTops.size === 0) {
    showToast(job.cancelled ? "Cancelled — nothing was deleted." : "Couldn't delete those folders.");
    return;
  }
  showToast(`Deleted ${plural(deletedTops.size, "empty folder")}.`, () => restoreFromTrash(batch.id));
}

// Turns blank "data:" bookmarks (separators mangled by older versions) back
// into real separators at the same position: insert a separator just before
// each one, then remove it — so every other position stays the same.
async function repairBrokenSeparators() {
  if (currentJob) return jobBusyMessage();
  const nodes = await getTreeIndex();
  const broken = [...nodes.values()].filter(isBrokenSeparator);
  if (broken.length === 0) return;
  const job = startJob(`Repairing ${plural(broken.length, "separator")}…`, broken.length);
  let fixed = 0;
  try {
    for (const node of broken) {
      if (job.cancelled) break;
      try {
        const [current] = await browser.bookmarks.get(node.id);
        await browser.bookmarks.create({ parentId: current.parentId, index: current.index, type: "separator" });
        await browser.bookmarks.remove(current.id);
        fixed += 1;
      } catch (e) {
        console.warn("Packrat: could not repair separator", node.id, e);
      }
      job.done += 1;
      updateJobBar();
      if (job.done % JOB_CHUNK === 0) await yieldToBrowser();
    }
  } finally {
    endJob();
  }
  showToast(fixed === 1 ? "Turned 1 blank entry back into a separator line." : `Turned ${fixed.toLocaleString()} blank entries back into separator lines.`);
}

// Restores must keep each folder's items in order, so one folder is done
// sequentially; this many folders run side by side.
const RESTORE_WORKERS = 8;

async function restoreFromTrash(batchId, itemIds = null) {
  if (currentJob) return jobBusyMessage();
  const batch = trash.find((b) => b.id === batchId);
  if (!batch) return;

  const wantedIds = itemIds && new Set(itemIds);
  const wanted = wantedIds ? batch.items.filter((i) => wantedIds.has(i.id)) : batch.items;
  const allMoves = wanted.length > 0 && wanted.every((i) => i.kind === "moved");
  const job = startJob(allMoves ? `Moving ${plural(wanted.length, "bookmark")} back…` : `Restoring ${itemsLabel(wanted)}…`, wanted.length);
  const restored = new Set();
  let movedToOther = 0;
  let foldersRecreated = 0;
  let failed = 0;

  // Drop restored items from the trash and persist; done periodically so
  // closing the page mid-restore can't leave already-restored items in it.
  const persist = () => {
    batch.items = batch.items.filter((i) => !restored.has(i.id));
    if (batch.items.length === 0) trash = trash.filter((b) => b !== batch);
    return Promise.all([saveTrash(), saveFolderRemap()]).catch((e) => console.warn("Packrat: could not save trash", e));
  };

  try {
    const nodes = await getTreeIndex();
    const childCounts = new Map(); // folder id -> current number of children
    const childCount = (id) => (childCounts.has(id) ? childCounts.get(id) : (nodes.get(id).children || []).length);
    const recreating = new Map();  // old folder id -> Promise<new id>, shared by all workers

    // The folder an item belongs in: the original if it still exists, one
    // recreated earlier (folderRemap), or rebuilt now from the batch's
    // folder records — recursively, so a whole deleted branch comes back.
    const resolveFolder = (oldId) => {
      if (nodes.has(oldId)) return Promise.resolve(oldId);
      const remapped = folderRemap[oldId];
      if (remapped && nodes.has(remapped)) return Promise.resolve(remapped);
      const info = batch.folders && batch.folders[oldId];
      if (!info) return Promise.resolve(null);
      if (!recreating.has(oldId)) {
        recreating.set(oldId, (async () => {
          const parentId = await resolveFolder(info.parentId);
          if (!parentId) return null;
          const count = childCount(parentId);
          const folder = await browser.bookmarks.create({ parentId, title: info.title, index: Math.min(info.index, count) });
          childCounts.set(parentId, count + 1);
          nodes.set(folder.id, { ...folder, children: [] });
          folderRemap[oldId] = folder.id;
          foldersRecreated += 1;
          return folder.id;
        })().catch((e) => {
          console.warn("Packrat: could not recreate folder", info.title, e);
          return null;
        }));
      }
      return recreating.get(oldId);
    };

    // A bookmark whose original id still exists was never actually removed
    // (e.g. the page closed mid-removal) — just clear it from the trash.
    // If it's stranded in a staging folder, move it back where it was.
    const isStaging = (id) => nodes.has(id) && STAGING_TITLES.has(nodes.get(id).title);
    const toCreate = [];
    for (const item of wanted) {
      const node = nodes.get(item.id);
      if (item.kind === "moved") {
        // Moved by Smart cleanup: move it back — unless it's gone since,
        // or already back where it was.
        if (node && node.parentId !== (folderRemap[item.parentId] || item.parentId)) toCreate.push(item);
        else restored.add(item.id);
        continue;
      }
      if (!node) {
        toCreate.push(item);
        continue;
      }
      if (isStaging(node.parentId)) {
        const parentId = await resolveFolder(item.parentId);
        await browser.bookmarks.move(item.id, parentId ? { parentId, index: Math.min(item.index, childCount(parentId)) } : { parentId: OTHER_BOOKMARKS_ID });
        if (parentId) childCounts.set(parentId, childCount(parentId) + 1);
      }
      restored.add(item.id);
    }
    job.done = restored.size;

    // Restore each folder's items in ascending original position, so the
    // earlier ones are back in place before the later indexes are used.
    const byFolder = new Map();
    for (const item of toCreate) {
      if (!byFolder.has(item.parentId)) byFolder.set(item.parentId, []);
      byFolder.get(item.parentId).push(item);
    }
    let folderQueues = [...byFolder.values()].map((items) => items.sort((a, b) => a.index - b.index));

    // Deleted folders/separators: one ordered pass instead — level by level
    // (parents before children), siblings by position — so parallel workers
    // can't recreate a folder before an earlier sibling and shift it by one.
    // Moving bookmarks back: one sequential stream, folder by folder in
    // position order. Firefox can misplace concurrent moves that come out of
    // the same folder (measured: a 5,000-bookmark undo landed some items two
    // positions early when run in parallel) — creates don't have that problem.
    if (toCreate.some((item) => item.kind === "moved")) {
      folderQueues = [toCreate.slice().sort((a, b) => a.parentId.localeCompare(b.parentId) || a.index - b.index)];
    }

    if (toCreate.some((item) => item.kind === "folder" || item.kind === "separator")) {
      const ids = new Set(toCreate.map((item) => item.id));
      const ordered = [];
      let level = toCreate.filter((item) => !ids.has(item.parentId));
      while (level.length) {
        level.sort((a, b) => a.parentId.localeCompare(b.parentId) || a.index - b.index);
        ordered.push(...level);
        const parents = new Set(level.map((item) => item.id));
        level = toCreate.filter((item) => parents.has(item.parentId));
      }
      folderQueues = [ordered];
    }

    const restoreOne = async (item) => {
      if (item.kind === "moved") {
        const parentId = await resolveFolder(item.parentId);
        if (parentId) {
          const count = childCount(parentId);
          await browser.bookmarks.move(item.id, { parentId, index: Math.min(item.index, count) });
          childCounts.set(parentId, count + 1);
        } else {
          await browser.bookmarks.move(item.id, { parentId: OTHER_BOOKMARKS_ID });
          movedToOther += 1;
        }
        return;
      }
      // A deleted folder comes back through resolveFolder (its record is in
      // batch.folders), so it's created exactly once even if a child item
      // already needed it rebuilt.
      if (item.kind === "folder") {
        if (!(await resolveFolder(item.id))) throw new Error("Could not recreate folder");
        return;
      }
      const separator = isSeparatorItem(item);
      const details = separator ? { type: "separator" } : { title: item.title, url: item.url };
      const parentId = await resolveFolder(item.parentId);
      if (!parentId && separator) return; // nowhere sensible to put it
      if (parentId) {
        const count = childCount(parentId);
        try {
          await browser.bookmarks.create({ parentId, index: Math.min(item.index, count), ...details });
          childCounts.set(parentId, count + 1);
          return;
        } catch (e) {
          // Folder changed underneath us — append instead.
          try {
            await browser.bookmarks.create({ parentId, title: item.title, url: item.url });
            return;
          } catch (e2) {
            // Folder is gone after all — fall through.
          }
        }
      }
      // Couldn't put it back where it was (e.g. an old trash entry without
      // folder records) — keep it safe in "Other Bookmarks".
      await browser.bookmarks.create({ parentId: OTHER_BOOKMARKS_ID, title: item.title, url: item.url });
      movedToOther += 1;
    };

    let lastSave = Date.now();
    const worker = async () => {
      while (folderQueues.length && !job.cancelled) {
        const queue = folderQueues.shift();
        for (const item of queue) {
          if (job.cancelled) break;
          try {
            await restoreOne(item);
            restored.add(item.id);
          } catch (e) {
            failed += 1;
            console.warn("Packrat: could not restore", item.url, e);
          }
          job.done += 1;
          updateJobBar();
          if (job.done % JOB_CHUNK === 0) await yieldToBrowser();
          if (Date.now() - lastSave > 2000) {
            lastSave = Date.now();
            persist();
          }
        }
      }
    };
    await Promise.all(Array.from({ length: RESTORE_WORKERS }, worker));
    // A fully undone Smart cleanup also removes the folders it created, if empty.
    if (batch.createdFolders && batch.items.every((i) => restored.has(i.id))) {
      for (const id of [...batch.createdFolders].reverse()) {
        const children = await browser.bookmarks.getChildren(id).catch(() => null);
        if (children && children.length === 0) await browser.bookmarks.remove(id).catch(() => {});
      }
    }
  } finally {
    await persist();
    endJob();
  }

  const restoredItems = wanted.filter((i) => restored.has(i.id));
  const deletedFoldersBack = restoredItems.filter((i) => i.kind === "folder").length;
  let message = job.cancelled
    ? `Cancelled — restored ${restored.size.toLocaleString()} of ${wanted.length.toLocaleString()}; the rest are still in Recently removed.`
    : allMoves ? `Moved ${plural(restoredItems.length, "bookmark")} back to where they were.`
    : `Restored ${itemsLabel(restoredItems)}.`;
  const rebuiltForBookmarks = foldersRecreated - deletedFoldersBack;
  if (rebuiltForBookmarks > 0) message += ` Recreated ${plural(rebuiltForBookmarks, "deleted folder")} to put them back in.`;
  if (movedToOther) message += ` ${movedToOther.toLocaleString()} went to "Other Bookmarks" because their folder couldn't be rebuilt.`;
  if (failed) message += ` ${failed.toLocaleString()} couldn't be restored.`;
  showToast(message);
}

// Bulk actions take two clicks: the first arms the button, the second
// (within 4s) runs it. No modal dialogs, and a stray click does nothing.
function confirmClick(button, armedLabel, action) {
  if (button.dataset.armed === "1") {
    disarmButton(button);
    action();
    return;
  }
  button.dataset.armed = "1";
  button.dataset.label = button.textContent;
  button.textContent = armedLabel;
  button.classList.add("armed");
  button.disarmTimer = setTimeout(() => disarmButton(button), 4000);
}

function disarmButton(button) {
  clearTimeout(button.disarmTimer);
  if (button.dataset.armed !== "1") return;
  button.dataset.armed = "";
  button.textContent = button.dataset.label;
  button.classList.remove("armed");
}

// The label of a confirmClick button. Re-renders shouldn't clobber the "click again" text of an armed
// button: the new label waits underneath and shows when it disarms. (Not setButtonLabel, which is
// for the helper's spinner buttons; this one used to share its name, and the later one won.)
function setConfirmLabel(button, label) {
  if (button.dataset.armed === "1") button.dataset.label = label;
  else button.textContent = label;
}

/* ============================================================
   Toast (with Undo)
   ============================================================ */

function showToast(message, undoAction = null) {
  toastMessage.textContent = message;
  toastUndoAction = undoAction;
  toastUndoBtn.hidden = !undoAction;
  toastEl.hidden = false;
  clearTimeout(toastTimerId);
  toastTimerId = setTimeout(hideToast, TOAST_MS);
}

function hideToast() {
  clearTimeout(toastTimerId);
  toastEl.hidden = true;
  toastUndoAction = null;
}

/* ============================================================
   Clean up tab: duplicates, broken links, trash
   ============================================================ */

// Two bookmarks are duplicates when they point at the same page, ignoring
// http vs https, "www.", a trailing slash, tracking params, and #anchors.
function normalizeUrlForDupes(url) {
  let u;
  try {
    u = new URL(url);
  } catch (e) {
    return url;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return url;

  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "");
  const params = [...u.searchParams].filter(([key]) => !TRACKING_PARAM.test(key));
  const query = params.length ? "?" + new URLSearchParams(params).toString() : "";
  // "#/page" and "#!/page" are real routes in single-page apps; plain #anchors aren't.
  const hash = /^#!?\//.test(u.hash) ? u.hash : "";
  return `${host}${u.port ? ":" + u.port : ""}${path}${query}${hash}`;
}

let dupeGroupsCache = { source: null, groups: [] }; // recomputed only when allBookmarks is reloaded

function findDuplicateGroups() {
  if (dupeGroupsCache.source === allBookmarks) return dupeGroupsCache.groups;
  const map = new Map();
  for (const b of allBookmarks) {
    const key = normalizeUrlForDupes(b.url);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(b);
  }
  const groups = [...map.entries()]
    .filter(([, items]) => items.length > 1)
    .map(([key, items]) => ({ key, items }))
    .sort((a, b) => b.items.length - a.items.length || a.key.localeCompare(b.key));
  dupeGroupsCache = { source: allBookmarks, groups };
  return groups;
}

// The copy to keep: whichever the user picked; otherwise one filed in a
// folder of their own (a loose copy in Bookmarks Menu/Toolbar/Other is
// usually the unsorted quick-save, the filed one is the organised one —
// keeping the loose one is what emptied folders); then the oldest.
function keeperIdFor(group) {
  const chosen = dupeKeepChoice.get(group.key);
  if (chosen && group.items.some((b) => b.id === chosen)) return chosen;
  const filed = (b) => (b.folderDepth >= 2 ? 0 : 1);
  return group.items.reduce((best, b) =>
    filed(b) < filed(best) || (filed(b) === filed(best) && b.dateAdded < best.dateAdded) ? b : best
  ).id;
}

// Folders that removing `extras` would leave with nothing in them.
function foldersEmptiedBy(extras) {
  const remaining = new Map();
  for (const b of allBookmarks) remaining.set(b.parentId, (remaining.get(b.parentId) || 0) + 1);
  for (const b of extras) remaining.set(b.parentId, remaining.get(b.parentId) - 1);
  return [...new Set(extras.map((b) => b.parentId))]
    .filter((id) => remaining.get(id) === 0 && folderInfo.has(id) && !folderInfo.get(id).hasSubfolders && !BUILT_IN_FOLDERS.has(id))
    .map((id) => folderInfo.get(id).name);
}

function extrasFor(group) {
  const keepId = keeperIdFor(group);
  return group.items.filter((b) => b.id !== keepId);
}

const recheckingUrls = new Set(); // broken links being re-checked, kept in the list meanwhile

function getBrokenBookmarks() {
  return allBookmarks.filter((b) => {
    const record = readCache(b.url);
    if (!record) return false;
    if (record.status === "error") return true;
    return record.status === "loading" && recheckingUrls.has(b.url);
  });
}

// 404/410 and "can't connect at all" (dead domain, refused connection)
// are very likely gone for good. 403/429/5xx/timeouts often just mean the
// site blocks automated requests — the page may still work in a browser.
// "Site unreachable" — Firefox says "NetworkError when attempting to fetch
// resource.", Chrome says "Failed to fetch".
const NETWORK_ERROR = /NetworkError|Failed to fetch/i;

function isLikelyDead(record) {
  return record.status === "error" && (/HTTP (404|410)\b/.test(record.error || "") || NETWORK_ERROR.test(record.error || ""));
}

function describeFailure(record) {
  if (record.status === "loading") return "Checking…";
  const err = record.error || "";
  if (/HTTP (404|410)\b/.test(err)) return `Page not found (${err.match(/\d{3}/)[0]})`;
  if (NETWORK_ERROR.test(err)) return "Site unreachable — domain gone or connection refused";
  if (/abort|timed? ?out/i.test(err)) return "Timed out — the site may just be slow";
  if (/bot check/i.test(err)) return "Site shows a bot check to automated requests — the page itself may be fine";
  if (/HTTP (401|403|429)\b/.test(err)) return `Blocked or rate-limited (${err.match(/\d{3}/)[0]}) — may still work in a browser`;
  if (/HTTP 5\d\d\b/.test(err)) return `Server error (${err.match(/\d{3}/)[0]}) — may be temporary`;
  return err || "Failed to load";
}

let cleanupNeedsFullRender = false;

// `onlyBroken`: a finished fetch can only change the broken-links list,
// so skip rebuilding duplicates and trash for it.
function scheduleCleanupRender({ onlyBroken = false } = {}) {
  if (activeTab !== "cleanup") return;
  if (!onlyBroken) cleanupNeedsFullRender = true;
  if (cleanupRenderScheduled) return;
  cleanupRenderScheduled = true;
  setTimeout(() => {
    cleanupRenderScheduled = false;
    const full = cleanupNeedsFullRender;
    cleanupNeedsFullRender = false;
    if (activeTab !== "cleanup") return;
    if (full) renderCleanup();
    else renderBroken();
  }, HEAVY_RENDER_MS);
}

function renderRepair() {
  repairSection.hidden = brokenSeparatorCount === 0;
  repairSummary.textContent =
    `${plural(brokenSeparatorCount, "separator line")} in your bookmarks ${brokenSeparatorCount === 1 ? "was" : "were"} turned into ` +
    `blank "data:" bookmarks by an earlier version of this extension (removing and restoring them). ` +
    `This puts real separators back in the same spots.`;
  repairBtn.disabled = Boolean(currentJob);
}

// ---------- Smart cleanup ----------

function isWithinFolder(folderId, ancestorId) {
  for (let id = folderId; id; id = (folderInfo.get(id) || {}).parentId) if (id === ancestorId) return true;
  return false;
}

function smartRootId() {
  for (const [id, info] of folderInfo) if (info.parentId === OTHER_BOOKMARKS_ID && info.name === SMART_ROOT_TITLE) return id;
  return null;
}

// What Smart cleanup would move. Never toolbar items (those are the user's
// toolbar buttons) and never anything already filed under Smart Cleanup.
function smartCleanupCandidates(scope) {
  const rootId = smartRootId();
  return allBookmarks.filter((b) => {
    if (b.parentId === TOOLBAR_ID) return false;
    if (rootId && isWithinFolder(b.parentId, rootId)) return false;
    return scope === "everything" || SMART_LOOSE_PARENTS.has(b.parentId);
  });
}

// Each bookmark's page-type tag as a folder name ("social media" -> "Social media").
// A hidden one counts as none.
const SMART_FOLDER_ORDER = [...[...TYPE_TAGS.values()].map(smartFolderTitle), UNTAGGED_TITLE];
function smartFolderTitle(tag) {
  return tag ? tag[0].toUpperCase() + tag.slice(1) : UNTAGGED_TITLE;
}
function smartFolderFor(bookmark) {
  const tag = typeTagOf(bookmark);
  return smartFolderTitle(tag && autoTagsOf(bookmark).includes(tag) ? tag : "");
}

function renderSmartCleanup() {
  const candidates = smartCleanupCandidates(smartScope);
  const counts = new Map();
  let guessed = 0;
  for (const b of candidates) {
    const name = smartFolderFor(b);
    counts.set(name, (counts.get(name) || 0) + 1);
    const record = readCache(b.url);
    if (!record || record.status !== "ok") guessed += 1;
  }

  let summary = candidates.length
    ? `${plural(candidates.length, "bookmark")} would move into Other Bookmarks › ${SMART_ROOT_TITLE}, one folder per type of page ` +
      `(the automatic tag: recipes, articles, video…); anything without one goes to "${UNTAGGED_TITLE}". Every move is recorded, so it can be undone exactly.`
    : smartScope === "loose" ? "No loose bookmarks to reorganize." : "Nothing to reorganize.";
  if (guessed) {
    summary += ` ${plural(guessed, "of them hasn't", "of them haven't")} been checked yet, so ${guessed === 1 ? "its type is a guess" : "their types are guesses"} from the address and title — "Check remaining" in the header makes this more accurate.`;
  }
  if (smartScope === "everything" && candidates.length) {
    const emptied = foldersEmptiedBy(candidates);
    if (emptied.length) summary += ` This would leave ${plural(emptied.length, "of your folders", "of your folders")} empty.`;
  }
  smartSummary.textContent = summary;
  smartSummary.classList.toggle("warn", smartScope === "everything" && candidates.length > 0);

  smartPlan.replaceChildren(...SMART_FOLDER_ORDER.filter((name) => counts.has(name)).map((name) => {
    const chip = document.createElement("span");
    chip.className = "smart-chip" + (name === UNTAGGED_TITLE ? " untagged" : "");
    const count = document.createElement("b");
    count.textContent = counts.get(name).toLocaleString();
    chip.append(name + " ", count);
    return chip;
  }));

  setConfirmLabel(smartRunBtn, `Reorganize ${plural(candidates.length, "bookmark")}`);
  smartRunBtn.disabled = candidates.length === 0 || Boolean(currentJob);
}

/**
 * Moves bookmarks into Smart Cleanup › <page-type tag> folders. Like removals,
 * every bookmark's original folder and position is saved to the trash
 * first, so "Move back" (or Undo) puts each one back exactly.
 */
async function runSmartCleanup(scope) {
  if (currentJob) return jobBusyMessage();
  const candidates = smartCleanupCandidates(scope);
  if (candidates.length === 0) return;
  const job = startJob(`Reorganizing ${plural(candidates.length, "bookmark")}…`, candidates.length);
  let batch = null;
  const moved = new Set();
  try {
    const nodes = await getTreeIndex();
    const createdFolders = [];
    const ensureFolder = async (parentId, title) => {
      const folders = (nodes.get(parentId).children || []).filter((c) => c.children);
      const legacy = SMART_LEGACY_TITLES.get(title);
      const existing = folders.find((c) => c.title === title) || (legacy && folders.find((c) => c.title === legacy));
      if (existing) return existing.id;
      const folder = await browser.bookmarks.create({ parentId, title });
      const node = { ...folder, children: [] };
      nodes.get(parentId).children.push(node);
      nodes.set(folder.id, node);
      createdFolders.push(folder.id);
      return folder.id;
    };

    const plan = new Map(); // folder name -> items, in Firefox's order
    for (const b of candidates) {
      const node = nodes.get(b.id);
      if (!node) continue;
      const name = smartFolderFor(b);
      if (!plan.has(name)) plan.set(name, []);
      plan.get(name).push({
        kind: "moved", id: node.id, title: node.title, url: node.url,
        parentId: node.parentId, index: node.index, dateAdded: node.dateAdded || 0, folderPath: b.folderPath,
      });
    }
    const items = [...plan.values()].flat();
    if (items.length === 0) return;
    job.total = items.length;

    // The folders above each bookmark, so moving back can rebuild any that
    // get deleted in the meantime.
    const folders = {};
    for (const item of items) {
      for (let id = item.parentId; id && !folders[id] && id !== ROOT_FOLDER_ID; ) {
        const folder = nodes.get(id);
        if (!folder) break;
        folders[id] = { title: folder.title, parentId: folder.parentId, index: folder.index };
        id = folder.parentId;
      }
    }

    const rootId = await ensureFolder(OTHER_BOOKMARKS_ID, SMART_ROOT_TITLE);
    const destIds = new Map();
    for (const name of SMART_FOLDER_ORDER) if (plan.has(name)) destIds.set(name, await ensureFolder(rootId, name));

    batch = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, removedAt: Date.now(), reason: "Smart cleanup", kind: "moves", items, folders, createdFolders };
    trash.unshift(batch);
    try {
      await saveTrash();
    } catch (e) {
      trash.shift();
      batch = null;
      console.warn("Packrat: could not save trash", e);
      showToast("Couldn't save an undo record, so nothing was moved.");
      return;
    }

    // Each folder is filled in order (appending keeps Firefox's
    // original order). One move at a time: concurrent moves out of the same
    // folder can be misplaced by Firefox (see restoreFromTrash).
    const queues = [...plan.entries()].map(([name, list]) => ({ dest: destIds.get(name), list }));
    const worker = async () => {
      while (queues.length && !job.cancelled) {
        const { dest, list } = queues.shift();
        for (const item of list) {
          if (job.cancelled) break;
          try {
            await browser.bookmarks.move(item.id, { parentId: dest });
            moved.add(item.id);
          } catch (e) {
            console.warn("Packrat: could not move", item.url, e);
          }
          job.done += 1;
          updateJobBar();
          if (job.done % JOB_CHUNK === 0) await yieldToBrowser();
        }
      }
    };
    await worker();
  } finally {
    // The trash must list exactly what was actually moved.
    if (batch && moved.size < batch.items.length) {
      batch.items = batch.items.filter((item) => moved.has(item.id));
      if (batch.items.length === 0) trash = trash.filter((b) => b !== batch);
      await saveTrash().catch((e) => console.warn("Packrat: could not save trash", e));
    }
    endJob();
  }

  if (!batch) return;
  if (moved.size === 0) {
    showToast(job.cancelled ? "Cancelled — nothing was moved." : "Couldn't move those bookmarks.");
    return;
  }
  const message = job.cancelled
    ? `Cancelled — moved ${moved.size.toLocaleString()} of ${job.total.toLocaleString()} bookmarks into ${SMART_ROOT_TITLE}.`
    : `Moved ${plural(moved.size, "bookmark")} into Other Bookmarks › ${SMART_ROOT_TITLE}.`;
  showToast(message, () => restoreFromTrash(batch.id));
}

function renderCleanup() {
  renderRepair();
  renderSmartCleanup();
  renderDuplicates();
  renderBroken();
  renderEmptyFolders();
  renderTrash();
}


// Every empty folder in Firefox, with whatever of its bookmarks is sitting
// in the trash (across all batches) — so it's clear why it's empty and one
// click puts its bookmarks back.
function getEmptyFolders() {
  const reverseRemap = new Map(Object.entries(folderRemap).map(([oldId, newId]) => [newId, oldId]));
  const trashed = new Map(); // folder id -> [{ batch, item }]
  for (const batch of trash) {
    for (const item of batch.items) {
      if (item.kind === "folder" || isSeparatorItem(item)) continue; // only bookmarks explain why a folder is empty
      const folderId = folderRemap[item.parentId] || item.parentId;
      if (!trashed.has(folderId)) trashed.set(folderId, []);
      trashed.get(folderId).push({ batch, item });
    }
  }
  // "Empty" = no bookmarks anywhere inside. Only the outermost such folder
  // is listed; its empty subfolders go with it.
  const isEmpty = (id) => {
    const info = folderInfo.get(id);
    return info && info.bookmarkCount === 0 && !BUILT_IN_FOLDERS.has(id) && !STAGING_TITLES.has(info.name);
  };
  return [...folderInfo.entries()]
    .filter(([id, info]) => isEmpty(id) && !isEmpty(info.parentId))
    .map(([id, info]) => ({ id, ...info, trashed: trashed.get(id) || trashed.get(reverseRemap.get(id)) || [] }))
    .sort((a, b) => b.trashed.length - a.trashed.length || a.path.localeCompare(b.path));
}

// Restores entries that may span several trash batches, one batch at a time.
async function restoreEntries(entries) {
  if (currentJob) return jobBusyMessage();
  const byBatch = new Map();
  for (const { batch, item } of entries) {
    if (!byBatch.has(batch.id)) byBatch.set(batch.id, []);
    byBatch.get(batch.id).push(item.id);
  }
  for (const [batchId, itemIds] of byBatch) await restoreFromTrash(batchId, itemIds);
}

let emptyFoldersShown = CLEANUP_PAGE_SIZE;

function renderEmptyFolders() {
  const folders = getEmptyFolders();
  const restorable = folders.filter((f) => f.trashed.length);
  const restorableCount = restorable.reduce((n, f) => n + f.trashed.length, 0);

  emptyFoldersSummary.textContent = folders.length === 0
    ? "No empty folders."
    : `${plural(folders.length, "folder")} in Firefox ${folders.length === 1 ? "is" : "are"} empty. ` +
      (restorable.length
        ? `${restorable.length === folders.length ? "All" : restorable.length.toLocaleString()} of them have bookmarks in Recently removed (${plural(restorableCount, "bookmark")}) that can go straight back.`
        : "None of their bookmarks are in Recently removed — they were empty already or emptied outside this tab.");
  setConfirmLabel(emptyFoldersRestoreBtn, `Restore into all empty folders (${restorableCount.toLocaleString()})`);
  emptyFoldersRestoreBtn.disabled = restorableCount === 0 || Boolean(currentJob);
  setConfirmLabel(emptyFoldersDeleteBtn, `Delete all empty folders (${folders.length.toLocaleString()})`);
  emptyFoldersDeleteBtn.disabled = folders.length === 0 || Boolean(currentJob);

  emptyFoldersList.innerHTML = "";
  folders.slice(0, emptyFoldersShown).forEach((folder) => {
    const row = document.createElement("div");
    row.className = "cleanup-item";

    const body = document.createElement("div");
    body.className = "cleanup-item-body";
    const title = document.createElement("p");
    title.className = "cleanup-title";
    title.textContent = "📁 " + folder.name;
    const meta = document.createElement("p");
    meta.className = "cleanup-meta";
    if (folder.trashed.length) {
      const reasons = [...new Set(folder.trashed.map(({ batch }) => `${batch.reason}, ${formatDate(batch.removedAt)}`))];
      meta.textContent = `${folder.path} · ${plural(folder.trashed.length, "bookmark")} in Recently removed (${reasons.slice(0, 2).join("; ")}${reasons.length > 2 ? "; …" : ""})`;
    } else {
      meta.textContent = `${folder.path} · nothing from this folder is in Recently removed`;
    }
    body.append(title, meta);
    row.appendChild(body);

    if (folder.folderCount) meta.textContent += ` · contains ${plural(folder.folderCount, "empty subfolder")}`;
    const del = document.createElement("button");
    del.className = "btn btn-ghost btn-small";
    del.textContent = "Delete";
    del.title = "Delete this empty folder (can be undone)";
    del.disabled = Boolean(currentJob);
    del.addEventListener("click", () => deleteEmptyFolders([folder.id]));
    row.appendChild(del);

    if (folder.trashed.length) {
      const restore = document.createElement("button");
      restore.className = "btn btn-secondary btn-small";
      restore.textContent = `Restore ${folder.trashed.length.toLocaleString()}`;
      restore.disabled = Boolean(currentJob);
      restore.addEventListener("click", () => restoreEntries(folder.trashed));
      row.appendChild(restore);
    }
    emptyFoldersList.appendChild(row);
  });
  appendShowMore(emptyFoldersList, emptyFoldersShown, folders.length, () => {
    emptyFoldersShown += CLEANUP_PAGE_SIZE;
    renderEmptyFolders();
  });
}

function buildCleanupItem(bookmark, detail) {
  const body = document.createElement("div");
  body.className = "cleanup-item-body";

  const title = document.createElement("p");
  title.className = "cleanup-title";
  title.textContent = bookmark.title;

  const meta = document.createElement("p");
  meta.className = "cleanup-meta";
  meta.textContent = [bookmark.folderPath, detail].filter(Boolean).join(" · ");

  if (bookmark.kind === "folder") title.textContent = "📁 " + bookmark.title;
  if (bookmark.kind === "separator") title.textContent = "— separator —";
  body.append(title, meta);

  if (bookmark.url) {
    const link = document.createElement("a");
    link.className = "cleanup-url";
    link.href = bookmark.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = bookmark.url;
    body.appendChild(link);
  }
  return body;
}

// Large collections can have thousands of entries; render a page at a
// time so re-renders (one per finished fetch) stay cheap.
function appendShowMore(listEl, shown, total, onMore) {
  if (shown >= total) return;
  const btn = document.createElement("button");
  btn.className = "btn btn-ghost cleanup-more";
  btn.textContent = `Show ${Math.min(CLEANUP_PAGE_SIZE, total - shown)} more (${total - shown} not shown)`;
  btn.addEventListener("click", onMore);
  listEl.appendChild(btn);
}

function renderDuplicates() {
  const groups = findDuplicateGroups();
  const extraCount = groups.reduce((n, g) => n + g.items.length - 1, 0);

  let summary = groups.length
    ? `${plural(groups.length, "page")} bookmarked more than once — ${plural(extraCount, "extra copy", "extra copies")}. ` +
      `Copies filed in your own folders are kept over loose ones (then the oldest), unless you pick another.`
    : "No duplicates found.";
  const emptied = groups.length ? foldersEmptiedBy(groups.flatMap(extrasFor)) : [];
  if (emptied.length) {
    const names = emptied.slice(0, 6).map((n) => `"${n}"`).join(", ");
    summary += ` Heads up: removing them all would leave ${plural(emptied.length, "folder")} empty (${names}${emptied.length > 6 ? ", …" : ""}).`;
  }
  dupesSummary.textContent = summary;
  dupesSummary.classList.toggle("warn", emptied.length > 0);
  setConfirmLabel(dupesRemoveAllBtn, `Remove all extra copies (${extraCount})`);
  dupesRemoveAllBtn.disabled = extraCount === 0 || Boolean(currentJob);

  dupesList.innerHTML = "";
  groups.slice(0, dupesShown).forEach((group) => {
    const keepId = keeperIdFor(group);
    const card = document.createElement("div");
    card.className = "cleanup-card";

    const head = document.createElement("div");
    head.className = "cleanup-card-head";
    const key = document.createElement("span");
    key.className = "cleanup-card-title";
    key.textContent = group.key;
    const removeBtn = document.createElement("button");
    removeBtn.className = "btn btn-ghost btn-small";
    removeBtn.textContent = `Remove ${plural(group.items.length - 1, "extra copy", "extra copies")}`;
    removeBtn.disabled = Boolean(currentJob);
    removeBtn.addEventListener("click", () => removeBookmarks(extrasFor(group), "Duplicate"));
    head.append(key, removeBtn);
    card.appendChild(head);

    group.items.forEach((bookmark) => {
      const row = document.createElement("label");
      row.className = "cleanup-item" + (bookmark.id === keepId ? " keep" : "");

      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "keep-" + group.key;
      radio.checked = bookmark.id === keepId;
      radio.title = "Keep this copy";
      radio.addEventListener("change", () => {
        dupeKeepChoice.set(group.key, bookmark.id);
        renderDuplicates();
      });

      const badge = document.createElement("span");
      badge.className = "keep-badge";
      badge.textContent = bookmark.id === keepId ? "Keep" : "Remove";

      row.append(radio, badge, buildCleanupItem(bookmark, `Added ${formatDate(bookmark.dateAdded)}`));
      card.appendChild(row);
    });

    dupesList.appendChild(card);
  });
  appendShowMore(dupesList, dupesShown, groups.length, () => {
    dupesShown += CLEANUP_PAGE_SIZE;
    renderDuplicates();
  });
}

function renderBroken() {
  const broken = getBrokenBookmarks().sort(
    (a, b) => Number(isLikelyDead(readCache(b.url))) - Number(isLikelyDead(readCache(a.url)))
  );
  const ids = new Set(broken.map((b) => b.id));
  brokenSelection.forEach((id) => { if (!ids.has(id)) brokenSelection.delete(id); });
  recheckingUrls.forEach((url) => {
    const record = readCache(url);
    if (!record || record.status !== "loading") recheckingUrls.delete(url);
  });

  const deadCount = broken.filter((b) => isLikelyDead(readCache(b.url))).length;
  brokenSummary.textContent = broken.length
    ? `${plural(broken.length, "bookmark")} failed to load, ${deadCount} of them look permanently dead. ` +
      `Only bookmarks checked so far are listed — "Check remaining" in the header finds the rest.`
    : `No broken links among the bookmarks checked so far. "Check remaining" in the header checks the rest.`;

  setConfirmLabel(brokenRemoveBtn, `Remove selected (${brokenSelection.size})`);
  brokenRemoveBtn.disabled = brokenSelection.size === 0 || Boolean(currentJob);
  setConfirmLabel(brokenSelectDeadBtn, `Select likely dead (${deadCount})`);
  brokenSelectDeadBtn.disabled = deadCount === 0;
  brokenSelectNoneBtn.disabled = brokenSelection.size === 0;
  brokenRecheckBtn.disabled = broken.length === 0;

  brokenList.innerHTML = "";
  broken.slice(0, brokenShown).forEach((bookmark) => {
    const record = readCache(bookmark.url);
    const row = document.createElement("label");
    row.className = "cleanup-item" + (isLikelyDead(record) ? " dead" : "");

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = brokenSelection.has(bookmark.id);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) brokenSelection.add(bookmark.id);
      else brokenSelection.delete(bookmark.id);
      renderBroken();
    });

    const recheck = document.createElement("button");
    recheck.className = "row-refresh";
    recheck.title = "Check this link again";
    recheck.textContent = "↻";
    recheck.disabled = record.status === "loading";
    recheck.addEventListener("click", (e) => {
      e.preventDefault();
      recheckingUrls.add(bookmark.url);
      enqueueFetch(bookmark, true, "cleanup");
    });

    row.append(checkbox, buildCleanupItem(bookmark, describeFailure(record)), recheck);
    brokenList.appendChild(row);
  });
  appendShowMore(brokenList, brokenShown, broken.length, () => {
    brokenShown += CLEANUP_PAGE_SIZE;
    renderBroken();
  });
}

const openTrashBatches = new Set(); // keeps <details> open across re-renders

function renderTrash() {
  trashEmptyBtn.disabled = trash.length === 0 || Boolean(currentJob);
  trashList.innerHTML = "";

  if (trash.length === 0) {
    const empty = document.createElement("p");
    empty.className = "cleanup-sub";
    empty.textContent = "Nothing removed yet.";
    trashList.appendChild(empty);
    return;
  }

  trash.forEach((batch) => {
    const card = document.createElement("div");
    card.className = "cleanup-card";

    const head = document.createElement("div");
    head.className = "cleanup-card-head";
    const label = document.createElement("span");
    label.className = "cleanup-card-title";
    const moves = batch.kind === "moves";
    label.textContent = `${itemsLabel(batch.items)}${moves ? " moved" : ""} · ${batch.reason} · ${formatDate(batch.removedAt)}`;
    const restoreAll = document.createElement("button");
    restoreAll.className = "btn btn-secondary btn-small";
    restoreAll.textContent = moves ? (batch.items.length === 1 ? "Move back" : "Move all back") : batch.items.length === 1 ? "Restore" : "Restore all";
    restoreAll.disabled = Boolean(currentJob);
    restoreAll.addEventListener("click", () => restoreFromTrash(batch.id));
    head.append(label, restoreAll);
    card.appendChild(head);

    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Show bookmarks";
    details.appendChild(summary);
    // Rows are only built while expanded — a batch can hold thousands.
    details.addEventListener("toggle", () => {
      if (details.open) {
        openTrashBatches.add(batch.id);
        fillTrashDetails(details, batch, CLEANUP_PAGE_SIZE);
      } else {
        openTrashBatches.delete(batch.id);
        details.replaceChildren(summary);
      }
    });
    details.open = openTrashBatches.has(batch.id);

    card.appendChild(details);
    trashList.appendChild(card);
  });
}

function fillTrashDetails(details, batch, shown) {
  details.replaceChildren(details.querySelector("summary"));
  batch.items.slice(0, shown).forEach((item) => {
    const row = document.createElement("div");
    row.className = "cleanup-item";
    const restoreOne = document.createElement("button");
    restoreOne.className = "btn btn-ghost btn-small";
    restoreOne.textContent = item.kind === "moved" ? "Move back" : "Restore";
    restoreOne.disabled = Boolean(currentJob);
    restoreOne.addEventListener("click", () => restoreFromTrash(batch.id, [item.id]));
    row.append(buildCleanupItem(item, item.kind ? "" : `Added ${formatDate(item.dateAdded)}`), restoreOne);
    details.appendChild(row);
  });
  appendShowMore(details, shown, batch.items.length, () => fillTrashDetails(details, batch, shown + CLEANUP_PAGE_SIZE));
}

/* ============================================================
   View plugins
   ============================================================
   A view plugin adds its own tab showing the bookmarks it matches — by
   category, domain, folder, title, or anything in the fetched page. Plugins
   live in pages/views/ and register themselves with
   Packrat.registerView({...}); see pages/views/README.md.
*/

const views = [];             // registered plugins, in tab order
const viewsById = new Map();  // view id -> view; the id doubles as its fetch-queue source and tab id
const RESERVED_VIEW_IDS = new Set(["list", "insights", "media", "images", "cleanup", "sync", "bulk", "download"]);

function registerView(def) {
  if (!def || typeof def !== "object") throw new TypeError("registerView: expected a view definition object");
  const { id, label, match, render } = def;
  if (!/^[a-z][a-z0-9-]*$/.test(id || "")) throw new Error(`registerView: invalid id "${id}" (lowercase letters, digits, dashes)`);
  if (RESERVED_VIEW_IDS.has(id) || viewsById.has(id)) throw new Error(`registerView: id "${id}" is already taken`);
  if (!label || typeof match !== "function" || typeof render !== "function") {
    throw new Error(`registerView("${id}"): label, match() and render() are required`);
  }
  if (def.placement != null && !["menu", "tab", "media"].includes(def.placement)) {
    throw new Error(`registerView("${id}"): placement must be "menu", "tab" or "media"`);
  }
  const view = {
    id,
    def,
    placement: def.placement || "menu",
    dataVersion: def.dataVersion || 1,
    button: null,
    panel: null,
    ctx: null,
    renderScheduled: false,
    matchedUrls: new Set(), // as of the last render — a fetch for one of these re-renders the view
  };
  view.ctx = makeViewContext(view);
  views.push(view);
  viewsById.set(id, view);
}

window.Packrat = Object.freeze({ registerView, parseHtml, loadThumbnail: loadThumbnailInto });

// What a plugin gets to work with. Records are the same objects the rest of
// the page uses, so plugins must treat them as read-only.
function makeViewContext(view) {
  const record = (bookmark) => {
    const r = readCache(bookmark.url);
    return r && r.status === "loading" ? r.previous || null : r;
  };
  return Object.freeze({
    id: view.id,
    /** The fetched Open Graph record (status "ok" / "error" / "skipped"), or null if never checked. */
    record,
    /** What this view's extract() returned for the bookmark's page, or null. */
    data: (bookmark) => {
      const r = record(bookmark);
      return (r && r.views && r.views[view.id]) || null;
    },
    /** True while the page is being fetched or waiting in the queue. */
    isPending: (bookmark) => queuedByUrl.has(bookmark.url) || (readCache(bookmark.url) || {}).status === "loading",
    /** Fetch the page if it's unchecked, or re-fetch it if it was checked before this view's extract() existed. */
    ensureData: (bookmark) => ensureViewData(view, bookmark),
    category: getCategoryForBookmark,
    /** True if the bookmark has any of these tags: automatic (from its page type) or added by the person or the AI. */
    hasTag: (bookmark, ...names) => {
      const tags = tagsOf(bookmark);
      return names.some((name) => tags.includes(normalizeTag(name)));
    },
    hostname: hostnameOf,
    plural,
    formatDate,
    isActive: () => activeTab === view.id,
    scheduleRender: () => scheduleViewRender(view),
    /** Open the bookmark in a new tab, the same way a list row does. Resolves false if the browser refused. */
    open: openBookmarkUrl,
    /** Copy text to the clipboard (call from a click). Resolves true on success. */
    copy: copyText,
    /** Show a short message in the app's toast. */
    toast: (message) => showToast(String(message)),
    /** Open the bookmark's details card (the one a list row opens). Focus returns to `fromEl` on close. */
    openDetails: (bookmark, fromEl) => openBookmarkCard(bookmark, fromEl),
    /** The bookmark's shortened address as a link that opens it (full address on hover). */
    addressLink: (bookmark, className) => addressLink(bookmark, className),
    /** A small icon button that copies the bookmark's full address. */
    copyButton: (bookmark) => copyAddressButton(bookmark.url),
    /** A saved setting of this view (kept with Packrat's prefs), or `fallback` if never set. */
    getPref: (name, fallback) => {
      const saved = viewPrefs[view.id];
      return saved && Object.prototype.hasOwnProperty.call(saved, name) ? saved[name] : fallback;
    },
    /** Save a setting of this view (JSON-serialisable). */
    setPref: (name, value) => {
      viewPrefs[view.id] = { ...viewPrefs[view.id], [name]: value };
      savePrefs();
    },
  });
}

// Runs every plugin's extract() on a freshly fetched page. `extracted`
// records which versions ran (even when they found nothing), so a page is
// only re-fetched for a view whose extractor is newer than the record.
function runViewExtractors(page) {
  const extracted = {};
  let data = null;
  for (const view of views) {
    if (!view.def.extract) continue;
    extracted[view.id] = view.dataVersion;
    if (!page) continue;
    try {
      const result = view.def.extract(page);
      if (result != null) (data ||= {})[view.id] = result;
    } catch (e) {
      console.warn(`Packrat: view "${view.id}" could not read`, page.url, e);
    }
  }
  return data ? { extracted, views: data } : { extracted };
}

// Firefox refuses to let an add-on open file: URLs (and Chrome only allows it
// with "Allow access to file URLs"), so callers get false back and can offer
// to copy the address instead.
function openBookmarkUrl(bookmark) {
  return Promise.resolve()
    .then(() => browser.tabs.create({ url: bookmark.url }))
    .then(() => true, (e) => {
      console.warn("Packrat: couldn't open", bookmark.url, e);
      return false;
    });
}

// Resolves false rather than hanging if the browser never answers (a pending
// clipboard permission, an unfocused window), so callers can still say something.
// Firefox never lets add-ons open file: URLs (Chrome only with "Allow access
// to file URLs"), so for those the address is copied for pasting instead.
async function openOrCopy(bookmark) {
  if (await openBookmarkUrl(bookmark)) return;
  if (!/^file:/i.test(bookmark.url)) return;
  const copied = await copyText(bookmark.url);
  showToast(copied
    ? "Your browser doesn't let extensions open local files. Address copied: paste it into the address bar."
    : "Your browser doesn't let extensions open local files, and the address couldn't be copied.");
}

// Rows for bookmarks that aren't web pages: a file on this computer says so
// (and shows its path); anything else is a bookmarklet or browser page.
function nonWebLabel(url) {
  return /^file:/i.test(url) ? "Local file" : "Bookmarklet / internal link";
}

function localFilePath(url) {
  if (!/^file:/i.test(url)) return "";
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch (e) {
    return url;
  }
}

function copyText(text) {
  const write = Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => true, () => false);
  const giveUp = new Promise((resolve) => setTimeout(resolve, 1500, false));
  return Promise.race([write, giveUp]);
}

function ensureViewData(view, bookmark) {
  if (!isFetchableUrl(bookmark.url)) return;
  const r = readCache(bookmark.url);
  if (!r) enqueueFetch(bookmark, false, view.id);
  else if (r.status === "ok" && view.def.extract && (!r.extracted || r.extracted[view.id] !== view.dataVersion)) {
    enqueueFetch(bookmark, true, view.id);
  }
}

function getViewBookmarks(view) {
  return allBookmarks.filter((b) => view.def.match(b, view.ctx));
}

function renderView(view) {
  try {
    const list = getViewBookmarks(view);
    view.matchedUrls = new Set(list.map((b) => b.url));
    view.def.render(list, view.ctx);
  } catch (e) {
    console.error(`Packrat: view "${view.id}" failed to render`, e);
  }
}

function scheduleViewRender(view) {
  if (activeTab !== view.id || view.renderScheduled) return;
  view.renderScheduled = true;
  setTimeout(() => {
    view.renderScheduled = false;
    if (activeTab === view.id) renderView(view);
  }, HEAVY_RENDER_MS);
}

// A fetch finished: the showing view re-renders if the bookmark was in it
// or may now belong in it.
function onViewBookmarkFetched(bookmark) {
  const view = viewsById.get(activeTab);
  if (!view) return;
  let matches = view.matchedUrls.has(bookmark.url);
  if (!matches) {
    try { matches = view.def.match(bookmark, view.ctx); } catch (e) { /* render() will log it */ }
  }
  if (matches) scheduleViewRender(view);
}

// Each view gets a tab button and an empty panel (placed before Clean up),
// its optional stylesheet, and one mount() call to build its controls.
function mountViews() {
  for (const view of views) {
    // placement "tab": a header tab of its own, after Images (in script order).
    // placement "menu" (default): an entry in the header's "Views" menu.
    // placement "media": a tab on the Media page, after Images (Videos); the menu's "Media" entry stands for it.
    const button = document.createElement("button");
    button.id = `tab-btn-view-${view.id}`;
    button.textContent = view.def.label;
    if (view.placement === "media") {
      button.className = "media-tab";
      button.type = "button";
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", "false");
      button.setAttribute("aria-controls", `panel-view-${view.id}`);
      button.tabIndex = -1;
      if (view.def.title) button.title = view.def.title;
      document.getElementById("media-tabs").append(button);
    } else if (view.placement === "tab") {
      button.className = "tab-btn";
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", "false");
      if (view.def.title) button.title = view.def.title;
      document.querySelector(".tab-nav").prepend(button);
    } else {
      button.className = "views-item";
      // A short description under the name; without one the name alone shows.
      button.setAttribute("role", "menuitemradio");
      button.setAttribute("aria-checked", "false");
      if (view.def.title) button.dataset.hint = view.def.title;
      document.getElementById("views-end").before(button);
    }
    button.addEventListener("click", () => switchTab(view.id));

    const panel = document.createElement("section");
    panel.id = `panel-view-${view.id}`;
    panel.className = "tab-panel view-panel";
    panel.hidden = true;
    if (view.placement === "media") {
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", button.id);
      panelMedia.append(panel);
    } else {
      panelCleanup.before(panel);
    }

    if (view.def.stylesheet) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = view.def.stylesheet;
      document.head.appendChild(link);
    }

    view.button = button;
    view.panel = panel;
    tabs.splice(tabs.length - 1, 0, view.placement === "media"
      ? { id: view.id, button: tabBtnMedia, panel, subButton: button }
      : { id: view.id, button, panel });
    try {
      if (view.def.mount) view.def.mount(panel, view.ctx);
    } catch (e) {
      console.error(`Packrat: view "${view.id}" failed to mount`, e);
    }
  }
}

/* ============================================================
   Tab switching
   ============================================================ */

// Built-in tabs; view plugins append theirs in mountViews(). Tabs on the Media page share the menu's
// "Media" entry as `button` and have their own tab on that page as `subButton`.
const tabs = [
  { id: "list", button: tabBtnList, panel: panelList },
  { id: "insights", button: tabBtnInsights, panel: panelInsights },
  { id: "images", button: tabBtnMedia, panel: panelImages, subButton: tabBtnImages },
  { id: "cleanup", button: tabBtnCleanup, panel: panelCleanup },
  { id: "sync", button: tabBtnSync, panel: panelSync },
];

function switchTab(tab) {
  activeTab = tab;
  const current = tabs.find((t) => t.id === tab);
  let activeView = null;
  for (const t of tabs) {
    const active = t.id === tab;
    t.panel.hidden = !active;
    if (t.subButton) {
      t.subButton.classList.toggle("active", active);
      t.subButton.setAttribute("aria-selected", String(active));
      t.subButton.tabIndex = active ? 0 : -1;
    }
  }
  for (const button of new Set(tabs.map((t) => t.button))) {
    const active = Boolean(current) && current.button === button;
    button.classList.toggle("active", active);
    if (button.classList.contains("views-item")) {
      button.setAttribute("aria-checked", String(active));
      if (active) activeView = button;
    } else {
      button.setAttribute("aria-selected", String(active));
    }
  }
  const onMedia = Boolean(current && current.subButton);
  panelMedia.hidden = !onMedia;
  if (onMedia && mediaTab !== tab) {
    mediaTab = tab;
    savePrefs();
  }
  // The menu button shows the name of whatever is showing.
  viewsBtn.classList.toggle("active", Boolean(activeView));
  viewsBtnLabel.textContent = activeView ? activeView.textContent : "Views";
  closeMenus();

  if (tab === "list") {
    // Re-measure now that the scroll container is visible again, and
    // resume any list-driven fetches that were paused while away.
    renderVisibleRows();
  } else if (tab === "insights") {
    renderInsights();
    renderAiWidget(); // the model list, if the helper was found from another tab
    detectLocalHelper();
  } else if (tab === "images") {
    renderImagesTab();
  } else if (tab === "cleanup") {
    renderCleanup();
  } else if (tab === "sync") {
    renderSyncPanel(); // pages/sync.js
  } else if (viewsById.has(tab)) {
    renderView(viewsById.get(tab));
  }
  pumpQueue();
}

/* ============================================================
   Color themes (palettes live in bookmarks.css as :root[data-theme="…"])
   ============================================================ */

const THEMES = [
  { group: "Dark", items: [
    ["midnight", "Midnight"], ["ocean", "Ocean"], ["forest", "Forest"], ["plum", "Plum"],
    ["ember", "Ember"], ["mocha", "Mocha"], ["contrast", "High contrast"],
  ] },
  { group: "Light", items: [["daylight", "Daylight"], ["paper", "Paper"], ["mint", "Mint"], ["rose", "Rose"]] },
  { group: "Automatic", items: [["system", "Match system"]] },
];
const THEME_IDS = new Set(THEMES.flatMap((g) => g.items.map(([id]) => id)));
const THEME_MIRROR_KEY = "bmgallery::theme"; // read by theme.js before first paint
let theme = "midnight";

const themeSelect = document.getElementById("theme-select");
themeSelect.replaceChildren(...THEMES.map(({ group, items }) => {
  const optgroup = document.createElement("optgroup");
  optgroup.label = group;
  optgroup.append(...items.map(([id, name]) => new Option(name, id)));
  return optgroup;
}));

function applyTheme(id) {
  theme = THEME_IDS.has(id) ? id : "midnight";
  document.documentElement.dataset.theme = theme;
  themeSelect.value = theme;
  try {
    localStorage.setItem(THEME_MIRROR_KEY, theme);
  } catch (e) {
    // Fine: the theme still comes from prefs, just after a moment.
  }
}

themeSelect.addEventListener("change", () => {
  applyTheme(themeSelect.value);
  savePrefs();
});

// Text size: <html data-font-size>, which sets --font-scale (every CSS font-size is multiplied by it)
// and the list's row heights. row / header must match the CSS blocks for each size.
const FONT_SIZES = {
  small:  { name: "Small",       row: 94,  header: 47 },
  medium: { name: "Medium",      row: 104, header: 52 },
  large:  { name: "Large",       row: 116, header: 58 },
  xlarge: { name: "Extra large", row: 130, header: 65 },
};
const FONT_SIZE_MIRROR_KEY = "bmgallery::fontSize"; // read by theme.js before first paint
let fontSize = "large";

const fontSizeSelect = document.getElementById("font-size-select");
fontSizeSelect.replaceChildren(...Object.entries(FONT_SIZES).map(([id, { name }]) => new Option(name, id)));

function applyFontSize(id) {
  fontSize = FONT_SIZES[id] ? id : "large";
  document.documentElement.dataset.fontSize = fontSize;
  fontSizeSelect.value = fontSize;
  try {
    localStorage.setItem(FONT_SIZE_MIRROR_KEY, fontSize);
  } catch (e) {
    // Fine: the size still comes from prefs, just after a moment.
  }
  const { row, header } = FONT_SIZES[fontSize];
  if (row === ROW_HEIGHT && header === HEADER_HEIGHT) return;
  // Re-lay the list out at the new row heights, keeping the same row at the top.
  const first = displayList.length ? rowAt(scrollContainer.scrollTop) : 0;
  ROW_HEIGHT = row;
  HEADER_HEIGHT = header;
  if (!displayList.length) return;
  renderScrollArea();
  scrollContainer.scrollTop = rowOffsets[first];
  renderVisibleRows();
}

fontSizeSelect.addEventListener("change", () => {
  applyFontSize(fontSizeSelect.value);
  savePrefs();
});

/* ============================================================
   Local helper server (optional — see server/README.md)
   ============================================================ */

let helperInfo = null;     // /v1/health answer while the helper is reachable, else null
let helperCheckedAt = 0;
let helperSeen = false;    // it has answered here before (persisted): worth offering "Start helper"
let helperStarting = false;
let helperStartError = "";
let helperStopping = false;
let helperBusy = false;
let helperError = "";
let helperResult = null;   // { text, model, at, bookmarkCount, tagCount } (persisted)

const aiCard = document.getElementById("ai-card");
const aiRunBtn = document.getElementById("ai-run-btn");
const aiStatus = document.getElementById("ai-status");
const aiResult = document.getElementById("ai-result");
const helperToggleBtn = document.getElementById("helper-toggle-btn");

function helperHasTask(name) {
  return Boolean(helperInfo && Array.isArray(helperInfo.tasks) && helperInfo.tasks.includes(name));
}

// Where the running helper's API key comes from: { source: "env" | "keychain" | "keyring" | "file" | null,
// hint: its last four characters }. null when it isn't running, or is one from before keys could be saved.
function helperKey() {
  return (helperInfo && helperInfo.ai && helperInfo.ai.key) || null;
}

// The Error for a helper task's failed answer, keeping the helper's error code (e.g. "no_api_key").
function helperTaskError(res, data) {
  const e = new Error((data.error && data.error.message) || `HTTP ${res.status}`);
  if (data.error && typeof data.error.code === "string") e.code = data.error.code;
  return e;
}

// A task failed for want of a key the person can paste (none yet, or Anthropic stopped accepting it).
function needsApiKey(e) {
  return Boolean(e && (e.code === "no_api_key" || e.code === "bad_api_key"));
}

// "Thinking…" buttons: greyed and inert (their click handlers check isButtonBusy), but not
// `disabled`, which would drop keyboard focus to the page, so Esc would stop closing the card.
function setButtonBusy(button, busy) {
  if (busy) button.setAttribute("aria-disabled", "true");
  else button.removeAttribute("aria-disabled");
}

function isButtonBusy(button) {
  return button.getAttribute("aria-disabled") === "true";
}

// A button's label, with a spinner in front while `loading` (starting or stopping the helper).
// Rebuilt only when it changes, so re-renders don't restart the spin.
function setButtonLabel(button, label, loading = false) {
  const key = (loading ? "1" : "0") + label;
  if (button.dataset.labelKey === key) return;
  button.dataset.labelKey = key;
  button.replaceChildren();
  if (loading) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "btn-spinner");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const arc = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    arc.setAttribute("cx", "8");
    arc.setAttribute("cy", "8");
    arc.setAttribute("r", "6");
    svg.append(arc);
    button.append(svg);
  }
  button.append(label);
  if (loading) button.setAttribute("aria-busy", "true");
  else button.removeAttribute("aria-busy");
}

// "Start helper" asks the launcher (server/launcher, a native messaging host) to start it.
// nativeMessaging is optional, so the browser only asks people who press that button.
const LAUNCHER_DECLARED = Boolean(browser.permissions) &&
  (browser.runtime.getManifest().optional_permissions || []).includes("nativeMessaging");

// A helper that has run here before isn't answering, and the launcher might start it.
// Nobody who has never run the helper sees any of this.
function canStartHelper() {
  return !helperInfo && helperSeen && LAUNCHER_DECLARED;
}

function renderHelperViews() {
  renderHelperToggle();
  renderHelperCard();
  renderAiWidget();
  if (cardBookmark) renderCardAi();
  onHelperChangedForMedia(); // media.js: Videos can save more (or less) with it
}

async function detectLocalHelper({ force = false } = {}) {
  if (!force && Date.now() - helperCheckedAt < HELPER_PROBE_MS) return;
  helperCheckedAt = Date.now();
  try {
    const res = await trackedFetch("helper", HELPER_URL + "/v1/health", {
      signal: AbortSignal.timeout(1500),
      credentials: "omit",
      cache: "no-store",
    });
    const info = res.ok ? await res.json() : null;
    helperInfo = info && info.app === "packrat-helper" ? info : null;
  } catch (e) {
    helperInfo = null; // not running — that's the normal case
  }
  if (helperInfo) {
    helperStartError = "";
    if (!helperSeen) {
      helperSeen = true;
      browser.storage.local.set({ [HELPER_SEEN_KEY]: true }).catch(() => {});
    }
  }
  renderHelperViews();
}

// Call straight from a click: Firefox only lets an add-on ask for a permission
// during a user action, so the request has to come before any await.
// Resolves true once the helper answers.
async function startHelper() {
  if (helperStarting) return false;
  helperStarting = true;
  helperStartError = "";
  try {
    const permission = browser.permissions.request({ permissions: ["nativeMessaging"] }); // no prompt once granted
    renderHelperViews();
    if (!(await permission)) {
      throw new Error("Packrat needs that permission to start the helper. You can also start it yourself: npm run helper");
    }
    // Both browsers add the API to open pages once it's granted; just in case one doesn't:
    if (typeof browser.runtime.sendNativeMessage !== "function") {
      throw new Error("Reload Packrat, then press Start helper again.");
    }
    const reply = await browser.runtime.sendNativeMessage(HELPER_HOST, { type: "start" });
    if (!reply || !reply.ok) throw new Error((reply && reply.error) || "The launcher couldn't start the helper.");
    helperError = "";          // "couldn't reach the helper" messages are stale now
    siteAnalyzeErrors.clear();
    await detectLocalHelper({ force: true });
    if (!helperInfo) throw new Error("The helper started but isn't answering. See server/helper.log.");
  } catch (e) {
    helperStartError = launcherErrorText(e);
  } finally {
    helperStarting = false;
    renderHelperViews();
  }
  return Boolean(helperInfo);
}

// Turns the browsers' own errors (Firefox / Chrome wording) into what to do about them.
function launcherErrorText(e) {
  const message = String(e && e.message ? e.message : e);
  if (/No such native application|host not found/i.test(message)) {
    return "The helper's launcher isn't installed. In the Packrat folder, run: npm run helper:launcher";
  }
  if (/forbidden/i.test(message)) { // Chrome: the launcher doesn't list this extension ID
    return `The launcher isn't set up for this copy of Packrat. Run: npm run helper:launcher -- --chrome-id ${browser.runtime.id}`;
  }
  if (/exited|communicating with the native/i.test(message)) {
    return "The launcher stopped without answering. Run npm run helper:launcher again, then retry.";
  }
  return message;
}

// The status line beside a button that starts the helper: only why starting it failed. The
// spinner on the button is the "starting" state, and not running needs no words.
function showStartStatus(el) {
  el.textContent = helperStarting ? "" : helperStartError;
  el.classList.toggle("ai-status-error", Boolean(el.textContent));
}

// Insights banner, left of ⚙: "Start helper" when one that has run here isn't answering (canStartHelper),
// "Stop helper" when it's running and can be stopped (older helpers have no shutdown task).
function renderHelperToggle() {
  const start = !helperInfo;
  helperToggleBtn.hidden = start ? !canStartHelper() : !helperHasTask("shutdown");
  if (helperToggleBtn.hidden) return;
  const loading = start ? helperStarting : helperStopping;
  setButtonLabel(helperToggleBtn, start ? "Start helper" : "Stop helper", loading);
  setButtonBusy(helperToggleBtn, loading || (!start && helperBusy));
  helperToggleBtn.title = start
    ? "Start the helper on this computer (for the AI features)"
    : "Stop the helper on this computer";
}

// Aggregate counts only — no URLs or titles leave the browser. Tags are the
// same ones the "Top tags" chart counts (automatic ones on unchecked bookmarks
// are guessed from the address and title); top sites add specific detail.
function collectTagSummary() {
  const tagCounts = new Map();
  const domainCounts = new Map();
  let checkedCount = 0;
  let untaggedCount = 0;
  const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);

  for (const b of allBookmarks) {
    let record = readCache(b.url);
    if (record && record.status === "loading" && record.previous) record = record.previous;
    if (record && record.status === "ok") checkedCount += 1;
    const tags = tagsOf(b);
    if (!tags.length) untaggedCount += 1;
    for (const t of tags) bump(tagCounts, t);
    const host = hostnameOf(b.url).replace(/^www\./, "");
    if (host) bump(domainCounts, host);
  }

  const top = (map, n) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
  return {
    bookmarkCount: allBookmarks.length,
    checkedCount,
    untaggedCount,
    tags: top(tagCounts, 60),
    domains: top(domainCounts, 60),
  };
}

async function describeCollection() {
  if (helperBusy) return;
  const summary = collectTagSummary();
  helperBusy = true;
  helperError = "";
  renderHelperCard();
  let keyProblem = null;
  try {
    const res = await trackedFetch("helper", HELPER_URL + "/v1/tasks/describe-collection", {
      method: "POST",
      headers: aiHeaders(),
      body: JSON.stringify(summary),
      credentials: "omit",
      signal: AbortSignal.timeout(180000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw helperTaskError(res, data);
    recordAiUsage("describe-collection", data);
    helperResult = {
      text: String(data.text || ""),
      model: String(data.model || ""),
      at: Date.now(),
      bookmarkCount: summary.bookmarkCount,
      tagCount: summary.tags.length,
    };
    browser.storage.local.set({ [HELPER_RESULT_KEY]: helperResult }).catch(() => {});
  } catch (e) {
    const message = String(e && e.message ? e.message : e);
    if (needsApiKey(e)) {
      keyProblem = e;
      helperError = e.code === "bad_api_key" ? message : "Add your Anthropic API key to use this.";
    } else if (NETWORK_ERROR.test(message)) {
      helperError = "Couldn't reach the helper. Is it still running?";
      helperInfo = null;
    } else if (e && e.name === "TimeoutError") {
      helperError = "The helper took too long to answer.";
    } else {
      helperError = message;
    }
  } finally {
    helperBusy = false;
    renderHelperCard();
  }
  if (keyProblem) openAiKeyDialog({ problem: keyProblem, then: describeCollection });
}

function renderHelperCard() {
  const running = helperHasTask("describe-collection");
  const offerStart = !running && canStartHelper();
  aiCard.hidden = !running && !offerStart;
  if (aiCard.hidden) return;
  aiResult.hidden = !helperResult;
  if (helperResult) aiResult.textContent = helperResult.text; // model output: text only, never HTML

  const label = helperResult ? "Describe again" : "Describe my bookmarks";
  if (offerStart) { // pressing it starts the helper, then describes (see the click handler)
    setButtonBusy(aiRunBtn, helperStarting);
    setButtonLabel(aiRunBtn, label, helperStarting);
    showStartStatus(aiStatus);
    return;
  }
  setButtonBusy(aiRunBtn, helperBusy || helperStopping);
  setButtonLabel(aiRunBtn, helperBusy ? "Thinking…" : label, helperBusy); // busy: just the button, no status line

  aiStatus.classList.toggle("ai-status-error", Boolean(helperError));
  if (helperError) {
    aiStatus.textContent = helperError;
  } else if (helperBusy) {
    aiStatus.textContent = "";
  } else if (helperResult) {
    const when = new Date(helperResult.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    // Older results (from categories, or Firefox's own tags) have no tagCount.
    const basis = helperResult.tagCount
      ? `${helperResult.bookmarkCount.toLocaleString()} bookmarks, ${plural(helperResult.tagCount, "tag")}`
      : "";
    aiStatus.textContent = [when, basis, helperResult.model].filter(Boolean).join(" · ");
  } else {
    aiStatus.textContent = "";
  }
}

// Works whoever started it (Start helper or npm run helper). Afterwards the banner offers Start helper.
async function stopHelper() {
  if (helperStopping || !helperInfo) return;
  helperStopping = true;
  helperError = "";
  renderHelperViews();
  try {
    const res = await trackedFetch("helper", HELPER_URL + "/v1/tasks/shutdown", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      credentials: "omit",
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data.error && data.error.message) || `HTTP ${res.status}`);
    helperInfo = null;
  } catch (e) {
    const message = String(e && e.message ? e.message : e);
    if (NETWORK_ERROR.test(message)) helperInfo = null; // it was already gone
    else showToast(`Couldn't stop the helper: ${e && e.name === "TimeoutError" ? "it didn't answer." : message}`);
  } finally {
    helperStopping = false;
    renderHelperViews();
  }
}

aiRunBtn.addEventListener("click", async () => {
  if (isButtonBusy(aiRunBtn)) return;
  if (helperInfo || (await startHelper())) describeCollection(); // startHelper first: see its comment
});
helperToggleBtn.addEventListener("click", async () => {
  if (isButtonBusy(helperToggleBtn)) return;
  if (helperInfo) stopHelper();
  else if (!(await startHelper()) && helperStartError) showToast(helperStartError);
});

/* ---------- Insights › AI: model, effort and token usage ----------
   The helper's default model and effort come from its .env (BG_MODEL / BG_EFFORT). aiModel /
   aiEffort (prefs) override them per request through the X-Packrat-Model / X-Packrat-Effort
   headers (aiHeaders). The choices come from the helper's ai-info task, which asks the
   Anthropic API which models the key can use and the effort levels each one takes. Token
   usage is what each AI answer reports, added up here (aiStats, AI_STATS_KEY). */

const AI_TASK_LABELS = { "analyze-site": "Analyze with AI", "describe-collection": "Describe my bookmarks" };
const AI_INFO_TTL_MS = 10 * 60 * 1000;
let aiInfo = null; // { defaults: { model, effort }, models: [{ id, name, efforts }], efforts, error?, at }
let aiInfoLoading = false;

const aiUsageCard = document.getElementById("ai-usage-card");
const aiUsageStatus = document.getElementById("ai-usage-status");
const aiModelSelect = document.getElementById("ai-model-select");
const aiEffortSelect = document.getElementById("ai-effort-select");
const aiSettingsNote = document.getElementById("ai-settings-note");
const aiUsageKpis = document.getElementById("ai-usage-kpis");
const aiUsageTable = document.getElementById("ai-usage-table");
const aiUsageLast = document.getElementById("ai-usage-last");
const aiUsageProjection = document.getElementById("ai-usage-projection");
const aiUsageReset = document.getElementById("ai-usage-reset");

function emptyUsage() {
  return { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

// Anthropic's list prices, US dollars per million tokens (platform.claude.com/docs pricing, as of
// November 2026). The Models API doesn't report prices, so this goes stale: keep it current when models
// change. cacheRead where it isn't 10% of input; cache writes are 1.25 × input. Costs shown from it are
// estimates ("about"), and a model missing here shows "—" rather than a guess.
const AI_PRICES = {
  "claude-fable-5-2":  { input: 8,    output: 40,  cacheRead: 0.20 },
  "claude-mythos-5-2": { input: 8,    output: 40,  cacheRead: 0.20 },
  "claude-fable-5-1":  { input: 10,   output: 50 },
  "claude-mythos-5-1": { input: 10,   output: 50 },
  "claude-fable-5":    { input: 10,   output: 50 },
  "claude-opus-5-5":   { input: 4,    output: 20,  cacheRead: 0.20 },
  "claude-opus-5":     { input: 5,    output: 25 },
  "claude-opus-4-8":   { input: 5,    output: 25 },
  "claude-opus-4-7":   { input: 5,    output: 25 },
  "claude-opus-4-6":   { input: 5,    output: 25 },
  "claude-sonnet-5-5": { input: 2,    output: 10,  cacheRead: 0.10 },
  "claude-sonnet-5":   { input: 2,    output: 10 },
  "claude-sonnet-4-6": { input: 3,    output: 15 },
  "claude-haiku-5-5":  { input: 0.10, output: 0.50 },
  "claude-haiku-4-5":  { input: 1,    output: 5 },
};

// The exact id, or a dated snapshot of one ("claude-opus-5-5-20260301"). Nothing looser: an unknown
// "claude-opus-5-7" must show "—", not Opus 5's price.
function aiPrice(model) {
  return AI_PRICES[String(model).replace(/-\d{8}$/, "")] || null;
}

// Dollars for one usage bucket on one model, or null when the model's price isn't known.
function aiCost(model, u) {
  const price = aiPrice(model);
  if (!price) return null;
  const cacheRead = price.cacheRead ?? price.input * 0.1;
  return (u.input * price.input + u.output * price.output + u.cacheRead * cacheRead + u.cacheWrite * price.input * 1.25) / 1e6;
}

// $12.34 · $0.051 · $0.0038: enough digits that a fraction of a cent still says something.
function formatUsd(dollars) {
  if (dollars == null) return "—";
  if (dollars === 0) return "$0.00";
  if (dollars >= 1) return "$" + dollars.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (dollars >= 0.01) return "$" + dollars.toFixed(3);
  return "$" + Number(dollars.toPrecision(2)).toString();
}

// A task's estimated cost, scaled to all its requests: from its per-model split (taskModels), whose
// average cost per request stands in for requests counted before the split existed. Without a split,
// only known when one model ran everything. null when any of it ran on an unpriced model.
function aiTaskCost(task, u) {
  const split = Object.entries(aiStats.taskModels[task] || {});
  let counted = 0;
  let dollars = 0;
  for (const [model, mu] of split) {
    const cost = aiCost(model, mu);
    if (cost == null) return null;
    counted += mu.requests;
    dollars += cost;
  }
  if (counted) return (dollars / counted) * u.requests;
  const models = Object.keys(aiStats.models);
  return models.length === 1 ? aiCost(models[0], u) : null;
}

// Total estimated cost across models (stats only keep tokens per model and per task separately,
// so a task's cost is unknown when it ran on more than one model). unpriced = requests on models
// missing from AI_PRICES, left out of the total.
function aiTotalCost() {
  let dollars = 0;
  let unpriced = 0;
  for (const [model, u] of Object.entries(aiStats.models)) {
    const cost = aiCost(model, u);
    if (cost == null) unpriced += u.requests;
    else dollars += cost;
  }
  return { dollars, unpriced };
}

function emptyAiStats() {
  // total / models[id] / tasks[name] / taskModels[name][id]: emptyUsage(); last: the latest request.
  // taskModels (each task split by model, so tasks can be priced) started later than the rest, so in
  // stats saved before it, a task's requests can outnumber what its models add up to.
  return { since: Date.now(), total: emptyUsage(), models: {}, tasks: {}, taskModels: {}, last: null };
}

// Headers for an AI task: JSON, plus the model and effort picked in Insights › AI, if any.
function aiHeaders() {
  const headers = { "Content-Type": "application/json" };
  if (aiModel) headers["X-Packrat-Model"] = aiModel;
  if (aiEffort) headers["X-Packrat-Effort"] = aiEffort;
  return headers;
}

function recordAiUsage(task, data) {
  const u = data && data.usage;
  if (!u) return; // a helper from before usage was reported
  const add = (bucket) => {
    bucket.requests += 1;
    bucket.input += u.input_tokens || 0;
    bucket.output += u.output_tokens || 0;
    bucket.cacheRead += u.cache_read_input_tokens || 0;
    bucket.cacheWrite += u.cache_creation_input_tokens || 0;
  };
  const model = String(data.model || "unknown");
  add(aiStats.total);
  add(aiStats.models[model] || (aiStats.models[model] = emptyUsage()));
  add(aiStats.tasks[task] || (aiStats.tasks[task] = emptyUsage()));
  const byModel = aiStats.taskModels[task] || (aiStats.taskModels[task] = {});
  add(byModel[model] || (byModel[model] = emptyUsage()));
  aiStats.last = { at: Date.now(), task, model, effort: String(data.effort || ""), input: u.input_tokens || 0, output: u.output_tokens || 0 };
  browser.storage.local.set({ [AI_STATS_KEY]: aiStats }).catch(() => {});
  renderAiWidget();
}

async function loadAiInfo({ force = false } = {}) {
  if (aiInfoLoading || !helperHasTask("ai-info")) return;
  if (!force && aiInfo && Date.now() - aiInfo.at < AI_INFO_TTL_MS) return;
  aiInfoLoading = true;
  try {
    const res = await trackedFetch("helper", HELPER_URL + "/v1/tasks/ai-info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      credentials: "omit",
      signal: AbortSignal.timeout(20000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.defaults && Array.isArray(data.models)) aiInfo = { ...data, at: Date.now() };
  } catch (e) {
    // The helper went away; renderAiWidget says so.
  } finally {
    aiInfoLoading = false;
    renderAiWidget();
  }
}

function aiModelName(id) {
  const m = aiInfo && aiInfo.models.find((x) => x.id === id);
  return m ? m.name : id;
}

// Rebuilds a <select>'s options only when they changed, so an open one isn't reset.
function setSelectOptions(select, options, value) {
  const key = JSON.stringify(options);
  if (select.dataset.optionsKey !== key) {
    select.dataset.optionsKey = key;
    select.replaceChildren(...options.map(([label, v]) => new Option(label, v)));
  }
  select.value = value;
}

function renderAiWidget() {
  // Like the helper's other features: nothing for people who have never run it.
  aiUsageCard.hidden = !helperSeen;
  if (aiUsageCard.hidden) return;
  const running = helperHasTask("ai-info");
  // Only where it shows (the helper is also looked for from Media › Videos); a no-op while the list is fresh.
  if (running && activeTab === "insights") loadAiInfo();
  const defaults = aiInfo && aiInfo.defaults;
  const models = (running && aiInfo && aiInfo.models) || [];

  aiUsageStatus.textContent = helperInfo
    ? [`Local helper ${helperInfo.version ? "v" + helperInfo.version + " " : ""}running`,
      defaults && `its default: ${aiModelName(defaults.model)}, ${defaults.effort} effort`].filter(Boolean).join(" · ")
    : "The local helper isn't running, so these can't be changed right now.";

  const modelOptions = [[defaults ? `Helper default (${aiModelName(defaults.model)})` : "Helper default", ""],
    ...models.map((m) => [m.name, m.id])];
  if (aiModel && !models.some((m) => m.id === aiModel)) modelOptions.push([models.length ? `${aiModel} (not available)` : aiModel, aiModel]);
  setSelectOptions(aiModelSelect, modelOptions, aiModel);
  aiModelSelect.disabled = !running || !models.length;

  const chosen = models.find((m) => m.id === (aiModel || (defaults && defaults.model)));
  const levels = chosen ? chosen.efforts : [];
  let effortOptions;
  if (chosen && !levels.length) {
    effortOptions = [["Not adjustable for this model", ""]];
  } else {
    const fallback = defaults && (!chosen || levels.includes(defaults.effort)) ? ` (${defaults.effort})` : "";
    effortOptions = [[`Helper default${fallback}`, ""], ...levels.map((level) => [level, level])];
    if (aiEffort && !levels.includes(aiEffort)) effortOptions.push([aiEffort, aiEffort]);
  }
  setSelectOptions(aiEffortSelect, effortOptions, chosen && !levels.length ? "" : aiEffort);
  aiEffortSelect.disabled = !running || !models.length || (chosen && !levels.length);

  renderAiKeyRow();
  // No key yet: the key row above says so (and offers to add one).
  const infoError = running && aiInfo && aiInfo.error && aiInfo.code !== "no_api_key" ? aiInfo.error : "";
  aiSettingsNote.classList.toggle("ai-status-error", Boolean(infoError));
  aiSettingsNote.textContent = infoError
    ? infoError
    : "Used by “Analyze with AI” and “Describe my bookmarks” from their next request. Higher effort thinks longer and uses more tokens.";

  const t = aiStats.total;
  const { dollars, unpriced } = aiTotalCost();
  const priced = t.requests - unpriced;
  const tiles = [
    ["AI requests", t.requests.toLocaleString(), `since ${formatDate(aiStats.since)}`],
    ["Input tokens", t.input.toLocaleString(), t.cacheRead ? `+ ${t.cacheRead.toLocaleString()} read from cache` : "sent to Claude"],
    ["Output tokens", t.output.toLocaleString(), "written by Claude (thinking included)"],
    ["Estimated cost", priced ? formatUsd(dollars) : "—", priced
      ? `about ${formatUsd(dollars / priced)} per request at list prices` + (unpriced ? ` (${plural(unpriced, "request")} on unpriced models left out)` : "")
      : "no priced models used yet"],
  ];
  aiUsageKpis.replaceChildren(...tiles.map(([label, value, sub]) => {
    const tile = chartEl("div", "kpi");
    tile.append(chartEl("div", "kpi-label", label), chartEl("div", "kpi-value", value), chartEl("div", "kpi-sub", sub));
    return tile;
  }));

  const byModel = chartEl("div");
  const byTask = chartEl("div");
  // Cost per request is what compares models and tasks; the total is in the tile above.
  const perRequest = (cost, u) => (cost == null || !u.requests ? "—" : formatUsd(cost / u.requests));
  const cells = (label, u, cost) => [label, u.requests.toLocaleString(), u.input.toLocaleString(), u.output.toLocaleString(), perRequest(cost, u)];
  const byRequests = (a, b) => b[1].requests - a[1].requests;
  renderTable(byModel, ["Model", "Requests", "Input", "Output", "Per request"],
    Object.entries(aiStats.models).sort(byRequests).map(([model, u]) => cells(aiModelName(model), u, aiCost(model, u))));

  // Each task, then one indented row per model it ran on (when more than one).
  const taskRows = [];
  const taskClasses = [];
  for (const [task, u] of Object.entries(aiStats.tasks).sort(byRequests)) {
    const split = Object.entries(aiStats.taskModels[task] || {}).sort(byRequests);
    taskRows.push(cells(AI_TASK_LABELS[task] || task, u, aiTaskCost(task, u)));
    taskClasses.push("");
    if (split.length > 1 || (split.length === 1 && split[0][1].requests < u.requests)) {
      for (const [model, mu] of split) {
        taskRows.push(cells(aiModelName(model), mu, aiCost(model, mu)));
        taskClasses.push("ai-subrow");
      }
    }
  }
  renderTable(byTask, ["Task", "Requests", "Input", "Output", "Per request"], taskRows, taskClasses);
  aiUsageTable.replaceChildren(...(t.requests ? [byModel, byTask] : [chartEl("p", "chart-empty", "No AI requests yet.")]));
  renderAiProjection();

  const last = aiStats.last;
  aiUsageLast.textContent = last
    ? `Last: ${new Date(last.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · ${AI_TASK_LABELS[last.task] || last.task} · ${aiModelName(last.model)}${last.effort ? `, ${last.effort} effort` : ""} · ${last.input.toLocaleString()} in, ${last.output.toLocaleString()} out` +
      (aiPrice(last.model) ? ` · about ${formatUsd(aiCost(last.model, { ...emptyUsage(), input: last.input, output: last.output }))}` : "")
    : "";
}

// "Analyzing the N bookmarks not analyzed yet would cost about $X with <model>": the average
// analyze-site tokens so far, priced for the model that's picked now. Web pages only, each address once.
function renderAiProjection() {
  const model = aiModel || (aiInfo && aiInfo.defaults && aiInfo.defaults.model) || "";
  // Analyses on the picked model if there are any (models and efforts differ in how much they write).
  const onModel = (aiStats.taskModels["analyze-site"] || {})[model];
  const usage = onModel && onModel.requests ? onModel : aiStats.tasks["analyze-site"];
  const price = model && aiPrice(model);
  const urls = new Set();
  for (const b of allBookmarks) {
    if (isFetchableUrl(b.url) && !siteDescriptions.has(b.url)) urls.add(b.url);
  }
  aiUsageProjection.hidden = !(usage && usage.requests && price && urls.size);
  if (aiUsageProjection.hidden) return;
  const avg = { input: usage.input / usage.requests, output: usage.output / usage.requests,
    cacheRead: usage.cacheRead / usage.requests, cacheWrite: usage.cacheWrite / usage.requests };
  const each = aiCost(model, avg);
  aiUsageProjection.textContent = `Analyzing the ${plural(urls.size, "bookmark")} not analyzed yet would cost about ` +
    `${formatUsd(each * urls.size)} with ${aiModelName(model)} (${formatUsd(each)} each, from your average ` +
    `${onModel && onModel.requests ? `with that model` : "analysis so far"}).`;
}

aiModelSelect.addEventListener("change", () => {
  aiModel = aiModelSelect.value;
  // Keep the effort only if the newly picked model takes that level.
  const chosen = aiInfo && aiInfo.models.find((m) => m.id === (aiModel || aiInfo.defaults.model));
  if (aiEffort && chosen && !chosen.efforts.includes(aiEffort)) aiEffort = "";
  savePrefs();
  renderAiWidget();
});
aiEffortSelect.addEventListener("change", () => {
  aiEffort = aiEffortSelect.value;
  savePrefs();
  renderAiWidget();
});
aiUsageReset.addEventListener("click", () => {
  confirmClick(aiUsageReset, "Click again to reset", () => {
    aiStats = emptyAiStats();
    browser.storage.local.set({ [AI_STATS_KEY]: aiStats }).catch(() => {});
    renderAiWidget();
  });
});

/* ---------- The API key: asked for the first time an AI task needs one ----------
   An AI task answering "no_api_key" (none yet) or "bad_api_key" (Anthropic stopped accepting the
   saved one) opens this box, and the task runs again once a key is saved. The key goes to the
   launcher over native messaging (server/launcher/host.js), which checks it with Anthropic and
   saves it in the system keychain (server/lib/api-key.js); the helper reads it from there.
   Packrat never stores it: the field is cleared as soon as it's sent or the box closes.
   ANTHROPIC_API_KEY in server/.env, when set, wins over a saved key. */

const AI_KEY_FORMAT = /^sk-ant-[A-Za-z0-9_-]{20,300}$/; // KEY_FORMAT in server/lib/api-key.js
const AI_KEY_STORES = {
  keychain: "your Mac's Keychain",
  keyring: "your system keyring",
  file: "a file only you can read (~/.config/packrat-helper/api-key)",
};
const aiKeyDialog = document.getElementById("ai-key-dialog");
const aiKeyForm = document.getElementById("ai-key-form");
const aiKeyReason = document.getElementById("ai-key-reason");
const aiKeyInput = document.getElementById("ai-key-input");
const aiKeyStatus = document.getElementById("ai-key-status");
const aiKeyWhere = document.getElementById("ai-key-where");
const aiKeySave = document.getElementById("ai-key-save");
const aiKeyCancel = document.getElementById("ai-key-cancel");
const aiKeyRow = document.getElementById("ai-key-row");
const aiKeyState = document.getElementById("ai-key-state");
const aiKeyAddBtn = document.getElementById("ai-key-add");
const aiKeyRemoveBtn = document.getElementById("ai-key-remove");
let aiKeyThen = null;      // the task to run again once a key is saved
let aiKeySaving = false;
let aiKeyRemoving = false;
let aiKeyRowError = "";

// Where the launcher keeps it on this system, for the box's small print.
browser.runtime.getPlatformInfo().then(({ os }) => {
  const where = os === "mac" ? AI_KEY_STORES.keychain : os === "linux" ? "your system keyring" : "";
  if (where) {
    aiKeyWhere.textContent = `The helper checks it with Anthropic and keeps it in ${where}. ` +
      "Packrat itself doesn't store it, and it's only ever sent to Anthropic.";
  }
}).catch(() => {});

// `problem`: the task's error, when a task asked; `then`: run once a key is saved.
function openAiKeyDialog({ problem = null, then = null } = {}) {
  aiKeyThen = then;
  aiKeyReason.textContent = problem && problem.code === "bad_api_key" ? problem.message : "";
  aiKeyReason.hidden = !aiKeyReason.textContent;
  setAiKeyStatus("");
  aiKeyInput.value = "";
  renderAiKeyDialog();
  if (!aiKeyDialog.open) aiKeyDialog.showModal();
  aiKeyInput.focus();
}

function setAiKeyStatus(text, isError = false) {
  aiKeyStatus.textContent = text;
  aiKeyStatus.classList.toggle("ai-status-error", isError);
}

function renderAiKeyDialog() {
  aiKeySave.textContent = aiKeySaving ? "Checking…" : "Save key";
  setButtonBusy(aiKeySave, aiKeySaving);
  aiKeyInput.readOnly = aiKeySaving;
}

// Runs in the Save click (or Enter): Firefox only lets an add-on ask for a permission during a
// user action, so the request comes before any await.
function saveAiKey() {
  if (aiKeySaving) return;
  const key = aiKeyInput.value.trim();
  if (!AI_KEY_FORMAT.test(key)) {
    setAiKeyStatus(key ? "That doesn't look like an Anthropic API key. They start with sk-ant-." : "Paste your key first.", true);
    aiKeyInput.focus();
    return;
  }
  const permission = browser.permissions.request({ permissions: ["nativeMessaging"] }); // no prompt once granted
  aiKeySaving = true;
  setAiKeyStatus("Checking the key with Anthropic…");
  renderAiKeyDialog();
  (async () => {
    try {
      if (!(await permission)) throw new Error("Packrat needs that permission to hand the key to the helper's launcher.");
      if (typeof browser.runtime.sendNativeMessage !== "function") throw new Error("Reload Packrat, then try again.");
      const reply = await browser.runtime.sendNativeMessage(HELPER_HOST, { type: "set-key", key });
      if (!reply || !reply.ok) throw new Error((reply && reply.error) || "The launcher couldn't save the key.");
      const then = aiKeyThen;
      aiKeyRowError = "";
      aiKeyDialog.close(); // clears the field
      await reloadHelperKey();
      showToast(reply.envOverrides
        ? "Key saved, but the helper uses ANTHROPIC_API_KEY from server/.env while that's set."
        : `API key ${reply.hint || ""} saved in ${AI_KEY_STORES[reply.store] || "your keychain"}.`);
      if (then && helperInfo) then();
    } catch (e) {
      const message = launcherErrorText(e);
      setAiKeyStatus(/launcher isn't installed/.test(message)
        ? `${message}. Or put the key in server/.env as ANTHROPIC_API_KEY and restart the helper.`
        : message, true);
      if (aiKeyDialog.open) aiKeyInput.focus();
    } finally {
      aiKeySaving = false;
      renderAiKeyDialog();
    }
  })();
}

// The launcher saved or removed the key: a running helper re-reads it, and the model list
// (which depends on the key) is fetched again.
async function reloadHelperKey() {
  aiInfo = null;
  if (helperHasTask("reload-key")) {
    await trackedFetch("helper", HELPER_URL + "/v1/tasks/reload-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      credentials: "omit",
      signal: AbortSignal.timeout(10000),
    }).catch(() => {}); // gone: the health check below notices
  }
  await detectLocalHelper({ force: true }); // health reports the key, and re-renders
}

async function removeAiKey(permission) {
  if (aiKeyRemoving) return;
  aiKeyRemoving = true;
  aiKeyRowError = "";
  renderAiWidget();
  try {
    if (!(await permission)) throw new Error("Packrat needs that permission to ask the helper's launcher to remove the key.");
    if (typeof browser.runtime.sendNativeMessage !== "function") throw new Error("Reload Packrat, then try again.");
    const reply = await browser.runtime.sendNativeMessage(HELPER_HOST, { type: "remove-key" });
    if (!reply || !reply.ok) throw new Error((reply && reply.error) || "The launcher couldn't remove the key.");
    await reloadHelperKey();
    showToast("API key removed from this computer.");
  } catch (e) {
    aiKeyRowError = launcherErrorText(e);
  } finally {
    aiKeyRemoving = false;
    renderAiWidget();
  }
}

// Insights › AI: where the key comes from, with Add / Change / Remove.
function renderAiKeyRow() {
  const key = helperKey();
  aiKeyRow.hidden = !key;
  if (!key) return;
  const fromEnv = key.source === "env";
  aiKeyState.classList.toggle("ai-status-error", Boolean(aiKeyRowError));
  aiKeyState.textContent = aiKeyRowError || (fromEnv
    ? `API key ${key.hint} from server/.env. Edit ANTHROPIC_API_KEY there to change it.`
    : key.source
      ? `API key ${key.hint}, kept in ${AI_KEY_STORES[key.source] || "your keychain"}.`
      : "No API key yet. Packrat asks for one the first time you use an AI feature.");
  aiKeyAddBtn.hidden = fromEnv || !LAUNCHER_DECLARED;
  aiKeyAddBtn.textContent = key.source ? "Change key" : "Add key";
  aiKeyRemoveBtn.hidden = fromEnv || !key.source || !LAUNCHER_DECLARED;
  setButtonBusy(aiKeyRemoveBtn, aiKeyRemoving);
}

aiKeyForm.addEventListener("submit", (e) => {
  e.preventDefault();
  saveAiKey();
});
aiKeyCancel.addEventListener("click", () => aiKeyDialog.close());
aiKeyDialog.addEventListener("close", () => {
  aiKeyInput.value = "";
  aiKeyThen = null;
});
// Esc closes the box (the browser does that); nothing behind it, like the bookmark card, should react too.
aiKeyDialog.addEventListener("keydown", (e) => {
  if (e.key === "Escape") e.stopPropagation();
});
aiKeyAddBtn.addEventListener("click", () => openAiKeyDialog());
aiKeyRemoveBtn.addEventListener("click", () => {
  if (isButtonBusy(aiKeyRemoveBtn)) return;
  confirmClick(aiKeyRemoveBtn, "Click again to remove", () => {
    removeAiKey(browser.permissions.request({ permissions: ["nativeMessaging"] })); // still in the click (Firefox)
  });
});

/* ============================================================
   Bookmark details card (click a row in the Bookmarks list)
   ============================================================ */

let cardBookmark = null;     // bookmark shown in the card, null while closed
let cardReturnFocus = null;  // what opened the card (a list row, a view's card), to give focus back to on close
const siteAnalyzeBusy = new Set();     // urls with an analyze-site request in flight
const siteAnalyzeErrors = new Map();   // url -> last error message

const bmCardOverlay = document.getElementById("bm-card-overlay");
const bmCardClose = document.getElementById("bm-card-close");
const bmCardHero = document.getElementById("bm-card-hero");
const bmCardSite = document.getElementById("bm-card-site");
const bmCardTitle = document.getElementById("bm-card-title");
const bmCardDesc = document.getElementById("bm-card-desc");
const bmCardFacts = document.getElementById("bm-card-facts");
const bmCardAiBtn = document.getElementById("bm-card-ai-btn");
const bmCardAiStatus = document.getElementById("bm-card-ai-status");
const bmCardAi = document.getElementById("bm-card-ai");
const bmCardAiText = document.getElementById("bm-card-ai-text");
const bmCardAiFacts = document.getElementById("bm-card-ai-facts");
const bmCardAiPoints = document.getElementById("bm-card-ai-points");
const bmCardTagList = document.getElementById("bm-card-tag-list");
// Re-fetch and remove, like the icons on a list row: left of × at the top right.
const bmCardRefreshBtn = rowActionButton("refresh", "Re-fetch this preview", () => {
  if (!cardBookmark) return;
  enqueueFetch(cardBookmark, true);
  renderBookmarkCard();
});
const bmCardRemoveBtn = rowActionButton("remove", "Remove this bookmark (can be undone)", () => {
  const bookmark = cardBookmark;
  if (!bookmark) return;
  closeBookmarkCard();
  removeBookmarks([bookmark], "Removed from details");
});
document.getElementById("bm-card-tools").append(bmCardRefreshBtn, bmCardRemoveBtn);
const bmCardTagInput = document.getElementById("bm-card-tag-input");

function openBookmarkCard(bookmark, fromEl) {
  cardBookmark = bookmark;
  cardReturnFocus = fromEl || null;
  renderBookmarkCard();
  bmCardOverlay.hidden = false;
  bmCardClose.focus();
  detectLocalHelper(); // shows "Analyze with AI" if the helper (newly) runs
}

function closeBookmarkCard() {
  if (!cardBookmark) return;
  const url = cardBookmark.url;
  cardBookmark = null;
  bmCardOverlay.hidden = true;
  // The row may have been rebuilt meanwhile; find its current element.
  const target = cardReturnFocus && cardReturnFocus.isConnected
    ? cardReturnFocus
    : visibleRowsEl.querySelector(`.row[data-url="${cssEscape(url)}"]`);
  if (target) target.focus();
}

function settledRecord(url) {
  const record = readCache(url);
  return record && record.status === "loading" && record.previous ? record.previous : record;
}

function renderBookmarkCard() {
  const bookmark = cardBookmark;
  if (!bookmark) return;
  const record = settledRecord(bookmark.url);
  const ok = record && record.status === "ok";
  const hostname = hostnameOf(bookmark.url).replace(/^www\./, "");

  const imageUrl = ok && record.ogImage ? record.ogImage : isDirectImageUrl(bookmark.url) ? bookmark.url : "";
  if (bmCardHero.dataset.src !== imageUrl) { // don't reload the image on every re-render
    bmCardHero.dataset.src = imageUrl;
    bmCardHero.replaceChildren();
    bmCardHero.hidden = !imageUrl;
    if (imageUrl) {
      const img = document.createElement("img");
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.onerror = () => { bmCardHero.hidden = true; };
      img.src = imageUrl;
      bmCardHero.appendChild(img);
    }
  }

  bmCardSite.textContent = [ok && record.ogSiteName, hostname].filter(Boolean).join(" · ") || nonWebLabel(bookmark.url);
  const title = (ok && record.ogTitle) || bookmark.title;
  if (bmCardTitle.textContent !== title) {
    bmCardTitle.textContent = title;
    bmCardTitle.removeAttribute("title");
    bmCardTitle.classList.remove("is-long");
    // Clamped to 3 lines in CSS. Too long at the normal size: one step smaller (.is-long), never more;
    // still cut off then: the whole title as a tooltip. Measured a frame later: on open the card is
    // still hidden while it renders.
    requestAnimationFrame(() => {
      if (bmCardTitle.textContent !== title) return;
      const cutOff = () => bmCardTitle.scrollHeight > bmCardTitle.clientHeight + 1;
      if (!cutOff()) return;
      bmCardTitle.classList.add("is-long");
      if (cutOff()) bmCardTitle.title = title;
    });
  }

  let desc = "";
  if (ok) desc = record.ogDescription || "";
  else if (record && record.status === "error") desc = "Preview unavailable: " + (record.error || "couldn't load this page.");
  else if (record && record.status === "skipped") desc = localFilePath(bookmark.url) || record.error || "";
  else if (isFetchableUrl(bookmark.url)) desc = "Loading the preview…";
  bmCardDesc.textContent = desc;
  bmCardDesc.hidden = !desc;

  const facts = [
    ["Address", bookmark.url],
    ["Folder", bookmark.folderPath || "—"],
    ["Added", bookmark.dateAdded ? new Date(bookmark.dateAdded).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—"],
    ["Status", statusLabelFor(bookmark, true)],
  ];
  bmCardFacts.replaceChildren(...facts.flatMap(([label, value]) => {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    if (label === "Address") {
      dd.className = "bm-card-address";
      dd.append(addressLink(bookmark), copyAddressButton(bookmark.url)); // one line: icon right after the link
    } else {
      dd.textContent = value;
    }
    return [dt, dd];
  }));

  // Spins while its re-fetch is queued or running; a fetch finishing re-renders the card.
  bmCardRefreshBtn.hidden = !isFetchableUrl(bookmark.url);
  bmCardRefreshBtn.classList.toggle("is-busy", queuedByUrl.has(bookmark.url) || (readCache(bookmark.url) || {}).status === "loading");

  renderCardTags();
  renderCardAi();
}

// An address short enough for one line: no "https://" or "www.", and long ones cut in the middle
// so the site and the end of the path both show. The full address is the tooltip.
const CARD_URL_MAX = 60;
function shortAddress(url) {
  const bare = url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
  if (bare.length <= CARD_URL_MAX) return bare;
  const tail = Math.floor(CARD_URL_MAX / 3);
  return bare.slice(0, CARD_URL_MAX - tail - 1) + "…" + bare.slice(-tail);
}

// A bookmark's shortened address as a link (details card, list rows, view plugins): opens the bookmark
// (openOrCopy, so a local file's address is copied instead). Only web addresses get an href
// (middle-click, "Copy link"); never a javascript: one. Its clicks never reach the row or card under it.
function addressLink(bookmark, className = "bm-card-url") {
  const a = document.createElement("a");
  a.className = className;
  a.textContent = shortAddress(bookmark.url);
  a.title = bookmark.url;
  if (isFetchableUrl(bookmark.url)) {
    a.href = bookmark.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  } else {
    a.tabIndex = 0;
    a.setAttribute("role", "link");
    a.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); openOrCopy(bookmark); }
    });
  }
  a.addEventListener("click", (e) => {
    e.stopPropagation();
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return; // the browser's own new-tab handling
    e.preventDefault();
    openOrCopy(bookmark);
  });
  a.addEventListener("keydown", (e) => e.stopPropagation()); // Enter here isn't the row's Enter
  return a;
}

// The small copy icon after an address; turns into a tick for a moment once copied.
// `label` names what it copies (Insights › Storage copies folder paths with it).
function copyAddressButton(url, label = "Copy the full address") {
  const btn = rowActionButton("copy", label, async () => {
    const copied = await copyText(url);
    if (!copied) {
      showToast("Couldn't copy it.");
      return;
    }
    btn.replaceChildren(rowActionButton("check", "", () => {}).firstChild);
    btn.title = "Copied";
    btn.setAttribute("aria-label", "Copied");
    setTimeout(() => {
      btn.replaceChildren(rowActionButton("copy", "", () => {}).firstChild);
      btn.title = label;
      btn.setAttribute("aria-label", label);
    }, 1500);
  });
  btn.classList.add("copy-address-btn");
  return btn;
}

// Automatic tags (page type, kind of file) are drawn quieter than added ones.
function renderCardTags() {
  if (!cardBookmark) return;
  const added = addedTags(cardBookmark.url);
  const tags = tagsOf(cardBookmark);
  bmCardTagList.replaceChildren(...tags.map((name) => {
    const auto = !added.includes(name);
    const chip = document.createElement("li");
    chip.className = "tag-chip" + (auto ? " auto" : "");
    const show = document.createElement("button");
    show.type = "button";
    show.className = "tag-chip-name";
    show.textContent = name;
    show.title = `Show bookmarks tagged “${name}”` + (auto ? " (added automatically from the type of page)" : "");
    show.dataset.tag = name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "tag-chip-remove";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove tag ${name}`);
    remove.dataset.tag = name;
    chip.append(show, remove);
    return chip;
  }));
  bmCardTagList.hidden = !tags.length;
  renderTagSuggestions();
}

// Model output: text only, never HTML.
function renderCardAiResult(result) {
  bmCardAiText.textContent = result.text;
  const facts = [["Kind", result.kind], ["For", result.audience], ["By", result.author], ["Published", result.published]]
    .filter(([, value]) => value);
  bmCardAiFacts.replaceChildren(...facts.flatMap(([label, value]) => {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    return [dt, dd];
  }));
  bmCardAiFacts.hidden = !facts.length;
  const points = Array.isArray(result.points) ? result.points : [];
  bmCardAiPoints.replaceChildren(...points.map((point) => {
    const li = document.createElement("li");
    li.textContent = point;
    return li;
  }));
  bmCardAiPoints.hidden = !points.length;
}

function renderCardAi() {
  const bookmark = cardBookmark;
  if (!bookmark) return;
  const url = bookmark.url;
  const result = siteDescriptions.get(url);
  const busy = siteAnalyzeBusy.has(url);
  const error = siteAnalyzeErrors.get(url) || "";

  const running = helperHasTask("analyze-site");
  const offerStart = !running && canStartHelper();
  bmCardAiBtn.hidden = !((running || offerStart) && isFetchableUrl(url));

  // The section holds the button too ("AI analysis  [Analyze with AI]"), so it shows when either does.
  bmCardAi.hidden = !result && bmCardAiBtn.hidden;
  bmCardAiText.hidden = !result;
  if (result) renderCardAiResult(result);
  else bmCardAiFacts.hidden = bmCardAiPoints.hidden = true;

  if (offerStart) {
    setButtonBusy(bmCardAiBtn, helperStarting);
    setButtonLabel(bmCardAiBtn, "Start helper", helperStarting);
    showStartStatus(bmCardAiStatus);
    if (bmCardAiBtn.hidden) { // not a web page: nothing to analyze
      bmCardAiStatus.textContent = "";
      bmCardAiStatus.classList.remove("ai-status-error");
    }
    return;
  }
  setButtonBusy(bmCardAiBtn, busy);
  setButtonLabel(bmCardAiBtn, busy ? "Reading the site…" : result ? "Analyze again" : "Analyze with AI", busy); // busy: just the button

  bmCardAiStatus.classList.toggle("ai-status-error", Boolean(error));
  if (error) {
    bmCardAiStatus.textContent = error;
  } else if (busy) {
    bmCardAiStatus.textContent = "";
  } else if (result) {
    const when = new Date(result.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    const basis = result.source === "page" ? "from the page" : "from saved details only (couldn't read the page)";
    const model = result.model && (result.effort ? `${result.model} (${result.effort} effort)` : result.model);
    bmCardAiStatus.textContent = [when, basis, model].filter(Boolean).join(" · ");
  } else {
    bmCardAiStatus.textContent = "";
  }
}

// Summary, details and tags for one bookmark. Sends its address, title,
// description and tags (automatic ones, and ones the person typed), plus the
// names of the tags added across the collection (so the AI reuses them). Never automatic.
async function analyzeSite(bookmark) {
  const url = bookmark.url;
  if (siteAnalyzeBusy.has(url)) return;
  const record = settledRecord(url);
  const ok = record && record.status === "ok";
  siteAnalyzeBusy.add(url);
  siteAnalyzeErrors.delete(url);
  renderCardAi();
  let keyProblem = null;
  try {
    const res = await trackedFetch("helper", HELPER_URL + "/v1/tasks/analyze-site", {
      method: "POST",
      headers: aiHeaders(),
      body: JSON.stringify({
        url,
        title: (ok && record.ogTitle) || bookmark.title,
        description: ok ? record.ogDescription || "" : "",
        siteName: ok ? record.ogSiteName || "" : "",
        autoTags: autoTagsOf(bookmark),
        tags: typedTags(url), // its own earlier picks are left out: it picks afresh
        vocabulary: tagVocabulary(),
      }),
      credentials: "omit",
      signal: AbortSignal.timeout(180000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw helperTaskError(res, data);
    recordAiUsage("analyze-site", data);
    const str = (v) => (typeof v === "string" ? v : "");
    const result = {
      text: str(data.text),
      kind: str(data.kind),
      audience: str(data.audience),
      author: str(data.author),
      published: str(data.published),
      points: Array.isArray(data.points) ? data.points.filter((p) => typeof p === "string") : [],
      model: str(data.model),
      effort: str(data.effort),
      source: data.source === "page" ? "page" : "metadata",
      at: Date.now(),
    };
    siteDescriptions.set(url, result);
    renderAiProjection(); // one fewer left to analyze
    browser.storage.local.set({ [SITE_DESC_PREFIX + url]: result }).catch(() => {});
    if (Array.isArray(data.tags)) applySuggestedTags(url, data.tags.filter((t) => typeof t === "string"));
  } catch (e) {
    const message = String(e && e.message ? e.message : e);
    if (needsApiKey(e)) {
      keyProblem = e;
      siteAnalyzeErrors.set(url, e.code === "bad_api_key" ? message : "Add your Anthropic API key to use this.");
    } else if (NETWORK_ERROR.test(message)) {
      siteAnalyzeErrors.set(url, "Couldn't reach the helper. Is it still running?");
      helperInfo = null;
    } else if (e && e.name === "TimeoutError") {
      siteAnalyzeErrors.set(url, "The helper took too long to answer.");
    } else {
      siteAnalyzeErrors.set(url, message);
    }
  } finally {
    siteAnalyzeBusy.delete(url);
    if (cardBookmark && cardBookmark.url === url) renderCardAi();
  }
  if (keyProblem) openAiKeyDialog({ problem: keyProblem, then: () => analyzeSite(bookmark) });
}

bmCardClose.addEventListener("click", closeBookmarkCard);
bmCardOverlay.addEventListener("click", (e) => { if (e.target === bmCardOverlay) closeBookmarkCard(); });
bmCardAiBtn.addEventListener("click", () => {
  if (!cardBookmark || isButtonBusy(bmCardAiBtn)) return;
  if (helperInfo) analyzeSite(cardBookmark);
  else startHelper();
});
bmCardTagList.addEventListener("click", (e) => {
  if (!cardBookmark) return;
  const remove = e.target.closest(".tag-chip-remove");
  const show = e.target.closest(".tag-chip-name");
  if (remove) {
    removeTag(cardBookmark.url, remove.dataset.tag);
    bmCardTagInput.focus(); // its chip is gone
  } else if (show) {
    showTag(show.dataset.tag);
  }
});
function commitTagInput() {
  if (cardBookmark && normalizeTag(bmCardTagInput.value)) addTag(cardBookmark.url, bmCardTagInput.value);
  bmCardTagInput.value = "";
}
bmCardTagInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === ",") {
    e.preventDefault();
    commitTagInput();
  }
});
// Picking one of the suggestions adds it straight away.
bmCardTagInput.addEventListener("input", (e) => {
  if (e.inputType === "insertReplacementText") commitTagInput();
});
bmCardOverlay.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.stopPropagation();
    closeBookmarkCard();
  } else if (e.key === "Tab") {
    // Keep focus inside the dialog.
    const focusable = [...bmCardOverlay.querySelectorAll("button, a[href], input")].filter((el) => !el.hidden && !el.disabled);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});

/* ============================================================
   Wiring
   ============================================================ */

let scrollTicking = false;
scrollContainer.addEventListener("scroll", () => {
  if (!scrollTicking) {
    window.requestAnimationFrame(() => {
      renderVisibleRows();
      scrollTicking = false;
    });
    scrollTicking = true;
  }
});

window.addEventListener("resize", () => {
  if (activeTab === "list") renderVisibleRows();
  if (activeTab === "images" && imageColumnCount() !== imageColumns.length) scheduleImagesRender();
});

let searchDebounceId = null;
searchInput.addEventListener("input", () => {
  clearTimeout(searchDebounceId);
  searchDebounceId = setTimeout(applyFilters, 150);
});

tagFilterBtn.addEventListener("click", () => (tagFilterMenu.hidden ? openTagFilter() : closeTagFilter()));
tagFilterBtn.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" && tagFilterMenu.hidden) {
    e.preventDefault();
    openTagFilter();
  }
});
tagFilterSearch.addEventListener("input", () => renderTagFilter());
tagFilterOptions.addEventListener("change", (e) => {
  const box = e.target;
  if (box.type !== "checkbox") return;
  if (box.checked) selectedTags.add(box.value);
  else selectedTags.delete(box.value);
  applyFilters();
});
tagFilterMatch.addEventListener("change", () => {
  tagMatch = tagFilterMatch.value === "some" ? "some" : "all";
  savePrefs();
  applyFilters();
});
tagFilterClear.addEventListener("click", () => {
  selectedTags.clear();
  applyFilters();
  tagFilterSearch.focus();
});
// Esc closes; Enter in the find box ticks the first match; arrows move between the find box and the tags.
tagFilterMenu.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeTagFilter({ refocus: true });
    return;
  }
  const boxes = [...tagFilterOptions.querySelectorAll("input")];
  if (e.target === tagFilterSearch && e.key === "Enter") {
    e.preventDefault();
    const first = boxes.find((b) => !b.checked);
    if (first) {
      selectedTags.add(first.value);
      tagFilterSearch.value = "";
      applyFilters();
    }
    return;
  }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const stops = [tagFilterSearch, ...boxes];
  const i = stops.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  stops[Math.max(0, Math.min(stops.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))].focus();
});
// Focusable itself, so a click on a tag's name (a <label>) or the hint keeps focus inside instead of
// going to the page, which would close the menu before the click ticks the box.
tagFilterMenu.tabIndex = -1;
tagFilterEl.addEventListener("focusout", (e) => {
  if (!tagFilterEl.contains(e.relatedTarget)) closeTagFilter();
});
document.addEventListener("pointerdown", (e) => {
  if (!tagFilterEl.contains(e.target)) closeTagFilter();
});

sortSelectEl.addEventListener("change", () => {
  sortMode = sortSelectEl.value;
  savePrefs();
  applyFilters();
});

function applyViewModeUi() {
  viewButtons.forEach((btn) => {
    const active = btn.dataset.view === viewMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  expandToggleBtn.hidden = viewMode === "list";
  updateExpandToggle();
  // The Folders view always mirrors Firefox's own order.
  sortSelectEl.disabled = viewMode === "folders";
  sortSelectEl.title = viewMode === "folders" ? "The Folders view always uses Firefox's order" : "Sort order";
}

viewButtons.forEach((btn) => btn.addEventListener("click", () => {
  if (viewMode === btn.dataset.view) return;
  viewMode = btn.dataset.view;
  savePrefs();
  applyViewModeUi();
  rebuildDisplayList();
}));

// Any group open (in the current layout) -> the button collapses everything;
// all closed -> it expands everything.
function anyGroupOpen() {
  return viewMode === "folders" ? expandedFolders.size > 0 : expandedDomains.size > 0;
}

function updateExpandToggle() {
  expandToggleBtn.textContent = anyGroupOpen() ? "Collapse all" : "Expand all";
}

expandToggleBtn.addEventListener("click", () => {
  if (anyGroupOpen()) {
    if (viewMode === "folders") expandedFolders.clear();
    else expandedDomains.clear();
    savePrefs();
    rebuildDisplayList();
  } else {
    if (viewMode === "folders") folderInfo.forEach((_, id) => expandedFolders.add(id));
    else groupByDomain(filteredBookmarks).forEach((_, domain) => expandedDomains.add(domain));
    savePrefs();
    rebuildDisplayList({ keepScroll: true });
  }
});

clearFiltersBtn.addEventListener("click", () => {
  searchInput.value = "";
  selectedTags.clear();
  applyFilters();
  searchInput.focus();
});

// Forgets every saved preview, so it asks first (click twice, like the other bulk actions).
refreshAllBtn.addEventListener("click", () => {
  confirmClick(refreshAllBtn, "Click again to forget all previews", refreshAllPreviews);
});

function refreshAllPreviews() {
  clearAllCache();
  bulkCheckRunning = false;
  queuePaused = false;
  // Drop the stopped bulk pass's leftovers so they don't sit in the queue.
  fetchQueue = fetchQueue.filter((item) => item.source !== "bulk");
  queuedByUrl = new Map(fetchQueue.map((item) => [item.bookmark.url, item]));
  renderVisibleRows();
  renderCheckStatus();
}

function toggleBulkCheck() {
  if (!bulkCheckRunning) {
    // Start a fresh bulk pass over everything not yet checked.
    bulkCheckRunning = true;
    queuePaused = false;
    allBookmarks
      .filter((b) => isFetchableUrl(b.url))
      .filter((b) => {
        const r = readCache(b.url);
        return !r || (r.status !== "ok" && r.status !== "error");
      })
      .forEach((b) => enqueueFetch(b, false, "bulk"));
  } else if (queuePaused) {
    queuePaused = false;
    pumpQueue();
  } else {
    queuePaused = true;
  }
  renderCheckStatus();
}

checkToggleBtn.addEventListener("click", toggleBulkCheck);

tabBtnList.addEventListener("click", () => switchTab("list"));
// Logo + name in the header: back to the Bookmarks list without reloading the page
// (the href is only a fallback, e.g. for middle-click / open in new tab).
document.getElementById("home-link").addEventListener("click", (event) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  switchTab("list");
});
tabBtnInsights.addEventListener("click", () => switchTab("insights"));
tabBtnImages.addEventListener("click", () => switchTab("images"));
// "Media" goes back to the Media tab shown last (Images the first time).
tabBtnMedia.addEventListener("click", () => switchTab(tabs.some((t) => t.subButton && t.id === mediaTab) ? mediaTab : "images"));

/* ---------- Views menu (Images + view plugins) ---------- */

// The header menu: a button that opens a list of menuitemradio items.
// Arrow keys / Home / End move between items, Esc closes (back to the button),
// and the menu closes when focus or a click goes anywhere outside it. It also
// holds the theme <select>, which Tab can reach; arrows skip it.
const headerMenus = [
  { button: viewsBtn, list: viewsListEl },
];

function menuItems(menu) {
  return [...menu.list.querySelectorAll(".views-item")];
}

function openMenu(menu, focusItem = "checked") {
  closeMenus();
  menu.list.hidden = false;
  menu.button.setAttribute("aria-expanded", "true");
  const items = menuItems(menu);
  const target = focusItem === "last" ? items[items.length - 1]
    : items.find((i) => i.getAttribute("aria-checked") === "true") || items[0];
  if (target) target.focus();
}

function closeMenu(menu, { refocus = false } = {}) {
  if (menu.list.hidden) return;
  menu.list.hidden = true;
  menu.button.setAttribute("aria-expanded", "false");
  if (refocus) menu.button.focus();
}

function closeMenus() {
  headerMenus.forEach((menu) => closeMenu(menu));
}

for (const menu of headerMenus) {
  const wrap = menu.button.closest(".views-menu");
  // Focusable itself, so a click on a non-focusable part of the menu (the
  // separator, the "Theme" label) keeps focus inside instead of closing it.
  menu.list.tabIndex = -1;
  menu.button.addEventListener("click", () => (menu.list.hidden ? openMenu(menu) : closeMenu(menu)));
  menu.button.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openMenu(menu, e.key === "ArrowUp" ? "last" : "checked");
    }
  });
  menu.list.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeMenu(menu, { refocus: true });
      return;
    }
    const items = menuItems(menu);
    const i = items.indexOf(document.activeElement);
    if (i < 0) return; // e.g. the theme select: let it handle its own keys
    const go = (n) => { e.preventDefault(); items[(n + items.length) % items.length].focus(); };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
  });
  wrap.addEventListener("focusout", (e) => {
    if (!wrap.contains(e.relatedTarget)) closeMenu(menu);
  });
}
document.addEventListener("pointerdown", (e) => {
  for (const menu of headerMenus) {
    if (!menu.button.closest(".views-menu").contains(e.target)) closeMenu(menu);
  }
});
document.getElementById("net-reset-btn").addEventListener("click", (e) => {
  confirmClick(e.currentTarget, "Click again to reset", resetNetStats);
});
tabBtnCleanup.addEventListener("click", () => switchTab("cleanup"));
tabBtnSync.addEventListener("click", () => switchTab("sync"));

dupesRemoveAllBtn.addEventListener("click", () => {
  const extras = findDuplicateGroups().flatMap(extrasFor);
  if (extras.length === 0) return;
  confirmClick(dupesRemoveAllBtn, `Click again to remove ${plural(extras.length, "bookmark")}`, () =>
    removeBookmarks(extras, "Duplicates")
  );
});

brokenSelectDeadBtn.addEventListener("click", () => {
  getBrokenBookmarks()
    .filter((b) => isLikelyDead(readCache(b.url)))
    .forEach((b) => brokenSelection.add(b.id));
  renderBroken();
});

brokenSelectNoneBtn.addEventListener("click", () => {
  brokenSelection.clear();
  renderBroken();
});

brokenRecheckBtn.addEventListener("click", () => {
  getBrokenBookmarks().forEach((b) => {
    recheckingUrls.add(b.url);
    enqueueFetch(b, true, "cleanup");
  });
});

brokenRemoveBtn.addEventListener("click", () => {
  const selected = allBookmarks.filter((b) => brokenSelection.has(b.id));
  if (selected.length === 0) return;
  confirmClick(brokenRemoveBtn, `Click again to remove ${plural(selected.length, "bookmark")}`, () =>
    removeBookmarks(selected, "Broken link")
  );
});

trashEmptyBtn.addEventListener("click", () => {
  if (currentJob) return jobBusyMessage();
  confirmClick(trashEmptyBtn, "Click again — this can't be undone", async () => {
    if (currentJob) return jobBusyMessage();
    trash = [];
    hideToast(); // its Undo would point at a batch that no longer exists
    await saveTrash().catch((e) => console.warn("Packrat: could not save trash", e));
    renderTrash();
  });
});

repairBtn.addEventListener("click", repairBrokenSeparators);

smartScopeInputs.forEach((input) => input.addEventListener("change", () => {
  smartScope = input.value;
  renderSmartCleanup();
}));

smartRunBtn.addEventListener("click", () => {
  const count = smartCleanupCandidates(smartScope).length;
  if (count === 0) return;
  const scope = smartScope;
  confirmClick(smartRunBtn, `Click again to move ${plural(count, "bookmark")}`, () => runSmartCleanup(scope));
});

emptyFoldersDeleteBtn.addEventListener("click", () => {
  const ids = getEmptyFolders().map((f) => f.id);
  if (ids.length === 0) return;
  confirmClick(emptyFoldersDeleteBtn, `Click again to delete ${plural(ids.length, "folder")}`, () => deleteEmptyFolders(ids));
});

emptyFoldersRestoreBtn.addEventListener("click", () => {
  const entries = getEmptyFolders().flatMap((f) => f.trashed);
  if (entries.length) restoreEntries(entries);
});

toastUndoBtn.addEventListener("click", () => {
  const action = toastUndoAction;
  hideToast();
  if (action) action();
});
toastCloseBtn.addEventListener("click", hideToast);

jobCancelBtn.addEventListener("click", () => {
  if (!currentJob) return;
  currentJob.cancelled = true;
  jobCancelBtn.disabled = true;
  jobCancelBtn.textContent = "Cancelling…";
});

// Ctrl/Cmd+Z undoes the removal the toast is offering (outside text fields).
document.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "z") return;
  if (!toastUndoAction || e.target.closest("input, textarea, select")) return;
  e.preventDefault();
  toastUndoBtn.click();
});

for (const event of [
  browser.bookmarks.onCreated,
  browser.bookmarks.onRemoved,
  browser.bookmarks.onChanged,
  browser.bookmarks.onMoved,
]) {
  event.addListener(scheduleBookmarksReload);
}

// If the page was closed in the middle of a bulk removal, a staging folder
// may be left over. Its bookmarks are already in the trash, so finish
// deleting it, and drop anything that was never moved from that batch.
async function finishInterruptedRemoval() {
  const { [PENDING_REMOVAL_KEY]: pending } = await browser.storage.local.get(PENDING_REMOVAL_KEY);
  if (!pending) return;
  await browser.bookmarks.removeTree(pending.folderId).catch(() => {}); // may already be gone
  const nodes = await getTreeIndex();
  const batch = trash.find((b) => b.id === pending.batchId);
  if (batch) {
    batch.items = batch.items.filter((item) => !nodes.has(item.id));
    if (batch.items.length === 0) trash = trash.filter((b) => b !== batch);
    await saveTrash();
  }
  await browser.storage.local.remove(PENDING_REMOVAL_KEY);
}

async function init() {
  try {
    await loadStorage();
    await finishInterruptedRemoval();
  } catch (e) {
    console.warn("Packrat: could not load saved data", e);
  }
  observeImageLoads(); // after loadStorage, so the saved counts aren't overwritten
  applyInsightsLayout();
  renderAiWidget();
  sortSelectEl.value = sortMode;
  tagFilterMatch.value = tagMatch;
  applyViewModeUi();
  mountViews();
  await loadBookmarks();
}

document.addEventListener("DOMContentLoaded", init);
