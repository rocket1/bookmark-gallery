# Packrat — project notes for Claude Code

A Firefox (MV2) and Chrome (MV3) WebExtension that reads all bookmarks and shows them in a
full-tab page with tabs: Bookmarks (virtual list, grouping, sorting, search,
tag filter), Insights (charts + top-10 tables), Media (an Images masonry and a Videos grid, both
of which can save their files to disk), view-plugin tabs (currently Recipes), and Clean up
(duplicates, broken links, restorable trash).

## Layout

- `manifest.json` — Firefox, MV2; permissions: `bookmarks`, `storage`, `identity`, `<all_urls>`; optional
  `nativeMessaging` (both manifests; only for "Start helper", see "Local helper") and `downloads` (both; only
  for Media's Save buttons; Chrome also lists optional `downloads.ui`).
- `manifest.chrome.json` — Chrome, MV3 (`host_permissions`, service-worker background,
  `unlimitedStorage` — Chrome caps storage.local at 10 MB otherwise, PNG icons).
- `scripts/build.mjs` — copies `background.js`, `pages/`, `icons/` + a browser's manifest into
  `dist/<firefox|chrome>` (`npm run build`, `build:chrome`; `npm run chrome` watches).
  `npm run package` (`--zip`) also lints Firefox with web-ext (pinned) and zips both into
  `artifacts/`; it refuses if the two manifest versions differ. Never edit `dist/`.
  Anything a store must not receive (docs, scripts, CLAUDE.md) simply isn't in `SOURCES`.
- `docs/PRIVACY.md` (store privacy policy — keep it true when adding network requests or
  storage), `docs/PUBLISHING.md` (release steps, listing text, permission justifications).
- Firefox add-on ID `bookmark-gallery@rocket1.github.io` is permanent once on AMO; min
  Firefox 140 (needed for `data_collection_permissions`, which AMO requires).
- **Name**: the product was renamed from "Bookmark Gallery" to **Packrat** before its first store
  release. Deliberately unchanged: the add-on ID, the `bmgallery::` storage keys (renaming them
  would orphan everyone's cache, prefs and trash), and the GitHub repo URLs. `STAGING_TITLES`
  still recognises the old staging-folder title ("Bookmark Gallery — removing…"); the sync root folder is found case-insensitively.
- `icons/logo.svg` — app logo (a simple front-facing rat head; header, favicon, toolbar button, add-on icon);
  `icons/png/logo-{16,32,48,128}.png` are renders of it for Chrome (re-render if the SVG changes).
- `background.js` — toolbar button opens (or focuses) `pages/bookmarks.html`. Runs as an MV2
  script in Firefox and an MV3 service worker in Chrome; finds an open gallery tab with
  `runtime.getContexts` where available (Chrome ignores `tabs.query({url})` without "tabs").
- `pages/bookmarks.html` / `.css` / `.js` — the whole UI. No build step, no dependencies.
- `pages/media.js` — the Media page: its tabs, saving images and videos, and the Videos grid (see "Media").
  `pages/sync.js` — Import & sync. Both are classic scripts after `bookmarks.js` that use its globals.
  `pages/thumbs.js` — a worker that shrinks card images (see "Card images").
- `pages/views/` — view plugins (`recipes.js` + `recipes.css`), loaded by `<script>` tags
  after `bookmarks.js`; `views/README.md` documents the plugin API.
- `package.json` — `npm start` (web-ext against the real `default-release` profile), plus
  `build`, `build:chrome`, `chrome` (watch), `package`, `helper`.
- `server/` — optional local helper (Node 22.9+, own `package.json`, `@anthropic-ai/sdk`); never
  shipped (not in `SOURCES`). See `server/README.md` and "Local helper" below.

## Running it

Firefox → `about:debugging#/runtime/this-firefox` → "Load Temporary Add-on…" → pick
`manifest.json`. After edits, click "Reload" on the add-on. Or: `npm start` from this
folder (needs Node; quit normal Firefox first since it uses the real profile), or
`npx web-ext run` for a throwaway empty profile. Chrome: `npm run chrome`, then
`chrome://extensions` → Developer mode → "Load unpacked" → `dist/chrome`; reload its card after edits.

## Architecture notes (read before changing `bookmarks.js`)

- **Cross-browser**: one codebase for Firefox and Chrome. `browser` falls back to `chrome`
  (MV3 APIs are promise-based). Built-in folder ids differ (Firefox `unfiled_____`, Chrome
  `0`/`1`/`2`), so `ROOT_FOLDER_ID` / `OTHER_BOOKMARKS_ID` / `TOOLBAR_ID` / `BUILT_IN_FOLDERS` /
  `SMART_LOOSE_PARENTS` are filled from the tree by `detectRootFolders()` on every load — never
  hardcode a root id. `SUPPORTS_SEPARATORS` (Firefox only) gates separator repair; Chrome's
  `bookmarks.create` rejects `type`. Test changes in both.
- **Storage**: everything lives in `browser.storage.local`, loaded fully into memory by
  `loadStorage()` at startup so reads stay synchronous; writes are fire-and-forget.
  - `bmgallery::og::<url>` — Open Graph records, mirrored in the `ogCache` Map. `status`
    is one of `ok | error | skipped | loading` (`loading` is in-memory only).
  - `bmgallery::prefs` — `{ viewMode, expandedDomains, expandedFolders, sortMode, tagMatch, theme }`.
  - `bmgallery::trash` — removed-bookmark batches (see below).
  - `bmgallery::tags::<url>` — `{ tags, removed, ai? }`, Packrat's own tags (see "Tags").
  - `bmgallery::netstats` — request counts for Insights › Network use (see there).
  - `bmgallery::aistats` — token usage of the helper's AI tasks (Insights › AI).
  - `bmgallery::savedImages` / `bmgallery::savedVideos` — what Media's Save saved (image url / video bookmark
    url → `{ at, path, bytes, download?, picked? }`; see "Insights › Storage"; older records are `{ at }` only),
    loaded into `savedMedia.images` / `.videos`.
  - Prefs also hold `tagMatch`, `hideBrokenImages`, `mediaSaveFolder` / `mediaSaveAsk` / `mediaTab` (see "Media";
    `imagesSaveFolder` / `imagesSaveAsk` from before videos could be saved are read as those), `viewPrefs`
    (`{ <view id>: { name: value } }`, a plugin's `ctx.getPref` / `ctx.setPref`), `aiModel` / `aiEffort` ("" = the
    helper's default) and `insightsLayout` (`{ order, hidden }` widget ids). Entries under
    `bmgallery::labels::` (an unreleased build) are moved over by `loadStorage()`.
  - Old `localStorage` cache entries are migrated once by `migrateLocalStorageCache()`.
- **Fetch queue** (`enqueueFetch` / `pumpQueue`): max 4 concurrent, max 1 per hostname
  (avoids HTTP 429), 429s retry twice with 2s/4s backoff, 8s timeout. Answers that may clear up by themselves
  get one more try: `RETRY_STATUSES` (408, 425, 500, 502–504, Cloudflare's 520/522/524) after `RETRY_DELAY_MS`
  or the site's `Retry-After` (one over `RETRY_AFTER_MAX_MS` isn't retried), and a timeout at once with twice the
  limit (slow sites, servers waking up). Never 404/410/401/403, network errors (offline, dead domain, refused) or
  bot checks. The wait holds the item's slot; `sleep(ms, signal)` ends it when a list row scrolls away. A timeout
  is recorded as "Timed out" (`timeoutError`), not the browser's abort wording. A failed row's pill and the
  details card's Status add `pageFailureCode()`: the HTTP status, Timeout, Network error or Bot check (Insights
  groups by the bare label, so `statusLabelFor(b, true)` only for the card).
  Non-http(s) URLs (bookmarklets, `about:`) are marked `skipped` and never fetched.
- **Queue sources**: each item is tagged `list`, `bulk`, `images`, or `cleanup` (and
  carries its `host`, parsed once). `isSourceActive()` only lets `list`/`images`/`cleanup`
  items run while their tab is on screen; `switchTab()` calls `pumpQueue()` to resume them.
  `bulk` ("Check remaining") runs on every tab while not paused, but `pumpQueue` serves
  on-screen items first and, off the Insights tab, caps bulk at `MAX_CONCURRENT_FETCHES - 1`.
- **List lazy-loading**: only rows in the rendered range own queue entries. Each
  `renderVisibleRows()` calls `releaseOffscreenListItems()`, which drops queued `list` items
  that scrolled away, hands borrowed ones back to their old source (`returnTo`, e.g. bulk),
  and aborts in-flight list fetches (`item.cancel`; an aborted fetch clears its loading
  marker instead of recording an error). On-screen rows are queued before buffer rows.
  Without this, a fast scroll leaves the rows you stop on behind hundreds you passed.
- **Check status**: `getCheckCoverage()` (checked = status `ok` or `error`) is the one
  definition of progress; `renderCheckStatus()` shows it in the header on every tab and in
  the Insights banner. Don't add separate per-session fetch counters — they drift.
- **Site quirks** (in `fetchOpenGraphData`): Reddit serves anonymous requests a "Prove your
  humanity" page, so `/r/<sub>/comments/<id>` URLs (`REDDIT_POST_URL`) use Reddit's official
  oEmbed endpoint instead (title + author; 404 = post gone). Any page whose title matches
  `BOT_CHECK_TITLE` (Cloudflare "Just a moment…", "Access denied", …) is recorded as an
  error, never as the bookmark's preview; `loadStorage()` purges such titles cached by older
  versions. Don't spoof user agents or solve challenges — use a site's official endpoint.
  Only pages are read (`PAGE_CONTENT_TYPE`: `text/*`, HTML, XML). Anything else (a photo, video, PDF…) gets
  `fileRecord()` from its address and content type (`fileType`, e.g. "image/jpeg"; `imageSrcFor` shows an image
  file without an image extension as itself) and its body is never downloaded: a photo bookmark used to be
  downloaded whole and parsed as HTML on the page's thread (2 MB of JPEG: up to 400 ms), so every view stuttered
  while "Check remaining" or the list went through image bookmarks.
- **Card images** (Images, Videos, Recipes and list-row previews; `loadThumbnailInto(img, src, boxWidth, boxHeight,
  { dropIfRemoved })`, plugins `Packrat.loadThumbnail`): never set such an `<img>`'s `src` to the image itself. A 12-megapixel photo in a 300px
  card is decoded in full, and again whenever the browser drops it from its decoded-image store: scrolling a wall
  of them stalled 200–500 ms a frame even once everything had loaded. `thumbnailFor()` fetches the image
  (`runThumbJob`, counted as "images" in Network use, no cookies or referrer) through its own queue
  (`THUMB_CONCURRENCY`, `THUMB_PER_HOST`), nearest the screen first (`nextThumbJob`), and when it's at least
  `THUMB_MIN_SHRINK` × wider than needed (`parseImageSize` on its head; a cover box needs `boxHeight × aspect`)
  has a worker (`thumbs.js`, `createImageBitmap` with `resizeWidth`, then JPEG, or WebP for anything that may be
  see-through) make a copy at that width, rounded up to `THUMB_STEP_PX` × devicePixelRatio. The `<img>` gets a
  `blob:` URL (`thumbCache`, LRU, revoked past `THUMB_CACHE_MAX`). Kept as they are: small images, GIFs, animated
  WebP/PNG, SVG, formats it can't parse. A refused fetch or timeout gives the `<img>` the original address (some
  hosts serve an `<img>` but not a fetch); an HTTP error / placeholder redirect / HTML fires the `<img>`'s
  `error` event, so each view's own failure handling runs; 401/403/429 count as refused. The slideshow and the
  details card show the original. Jobs start in a microtask (`schedulePumpThumbs`), after the code that asked has put
  its `<img>` on the page. Each queued job lists the `<img>`s waiting for it (`waiting`) and is served for the nearest.
  List rows (`ROW_THUMB_PX`, must match `.row-thumb`) pass `dropIfRemoved`: rows are thrown away when they scroll off,
  so a job whose every `<img>` was seen on the page and has left is dropped (`dropAbandonedThumbJobs`,
  `THUMB_DROPPED`, no `error` event) and a fast scroll doesn't download every preview it passed. Never use it for an
  `<img>` that can come back (cards are kept), which would then never load.
- **Virtual list**: mixed row heights — bookmarks `ROW_HEIGHT`, domain/folder headers `HEADER_HEIGHT`, both set
  per text size by `applyFontSize()` from `FONT_SIZES` (must match `--row-height` / `--header-height` in each
  `:root[data-font-size]` CSS block).
  `renderScrollArea()` builds `rowOffsets` (prefix sums); `getRenderRange()` binary-searches it.
  `renderVisibleRows()` keeps bookmark rows in place (`renderedRows`, by id) and only rebuilds
  one whose record object changed — never clear and re-append all rows: removing/re-inserting
  restarts every loading pulse and the list flickers. Pulses take `--shimmer-delay`
  (`shimmerDelay()`, phase-locked to `SHIMMER_MS`) so ones started at different times stay in sync.
- **Sticky domain header** (`renderStickyHeader`, run at the end of every `renderVisibleRows`):
  rows are absolutely positioned, so CSS sticky can't pin them. `#sticky-header` is a zero-height
  `position: sticky` layer before `#spacer` holding a copy of the current open group's header,
  pushed up by the next header; clicking it to collapse scrolls to that header. Domain view only.
- **View modes** (`viewMode`: `list | domain | folders`, persisted with `expandedDomains` /
  `expandedFolders`): `folders` walks `bookmarkTree` (the raw `getTree()` root) in Firefox's
  order — loose bookmarks and nested folders, indented by depth (`FOLDER_INDENT_PX`), sort
  menu disabled. While a filter is active only folders with matches are shown, force-opened.
- **Page type** (`detectCategory`, "category" internally; users never see the word): direct image URL →
  JSON-LD types → `og:type` → domain rules → keyword rules → "Other". Unfetched bookmarks get a
  URL/domain/title-only guess. Shown only as an automatic tag (`TYPE_TAGS`, see "Tags"); Media › Images,
  view plugins (`ctx.category`) and Smart cleanup still use it.
- **Media** (menu entry `#tab-btn-media`, `#panel-media`): one page with tabs (`#media-tabs`, `role="tablist"`,
  arrow keys / Home / End): Images (`#tab-btn-images` → `#panel-images`) and views registered with
  `placement: "media"` (Videos). Their `tabs` entries share the menu entry as `button` and have their tab as
  `subButton`; `switchTab()` shows `#panel-media` for them, labels the menu "Media", and remembers the tab in
  `prefs.mediaTab` (where the menu entry goes back to). `activeTab` is still `images` / `videos`, so queue sources
  and render checks are unchanged. `pages/media.js` holds the rest:
  **Saving** (`createSaver(kind)`, one per tab: `candidates()` in grid order, `saveItem()`, `frames(key)` for its
  overlays, `idleStatus()`): each tab's toolbar gets a status line, a Save button and ⚙ from `mountSaveControls()`
  (the Insights ⚙ popover's classes): that tab's Hide broken, then the **shared** save location and "Ask where to
  save each file". Files go to `<location>/Images` and `<location>/Videos` (`MEDIA_KINDS`): `Downloads/<mediaSaveFolder>`
  (default `Packrat`, cleaned by `cleanSaveFolder`; "" = Downloads itself) through `downloads.download`
  (`browserDownload`: `conflictAction: "uniquify"`, progress polled from `downloads.search`, Stop cancels); with
  `mediaSaveAsk` the browser's save dialog per file (`saveAs: true`, one at a time, Cancel skips it,
  `isUserCanceled`); **Chrome only** (`CAN_PICK_FOLDER`), "Choose…" (`showDirectoryPicker`) picks any folder: its
  handle (`pickedSaveDir`) lives in IndexedDB (`packrat-handles` › `mediaSaveDir`; not JSON so not storage.local)
  and files are written into its Images/Videos subfolder directly (`writeToPickedDir`, Blob or a stream piped to
  disk, "name (1).jpg" on a clash, no downloads permission). Only its name is ever known. `checkPickedDir()` (menu
  open, load, and with `ask` in the Save click, since Chrome forgets the permission between sessions) sets
  `pickedDirState`; "missing"/"denied" show the field and hint in red. Downloads/<folder> paths can't be checked
  and are created anyway, so they're never red. `onSaveClick` asks for the optional `downloads` permission (or the
  picked folder's) first thing in the click (Firefox refuses after an await); Videos go through `confirmClick`
  (they can be gigabytes). `SAVE_CONCURRENCY` 2 (1 while asking), one per host. Card overlay (`renderSaveOverlay`,
  `.media-save[data-state]`): Queued for download → progress bar (indeterminate without a length) → a tick that fades
  (`SAVE_DONE_MS`) → nothing; failures show "Couldn't save · <code>" with the full reason as its tooltip. Saved keys
  go in `savedMedia`. Images are fetched here (`fetchForSave`, kind "download" in Network use) and handed over as a
  Blob. Videos are never held in memory: see "Videos". Chrome: `SAVE_PERMISSIONS` adds `downloads.ui`, and
  `setDownloadUi()` hides the download bubble only while a run goes (it's profile-wide): off when the first run
  starts, on when the last ends, on `pagehide` and on every load. A finished run is a toast.
- **Images tab** (Media › Images): bookmarks whose category is "Images"; the image is the URL itself
  (direct links) or the page's `og:image` (needs a page fetch first). A card is only
  placed once the image's size is known: `probeImageSize` streams the file just far
  enough for `parseImageSize` (PNG/JPEG+EXIF rotation/GIF/BMP/WebP/SVG) and aborts;
  other formats or refused fetches fall back to `decodeImageSize` (an off-DOM `Image`).
  Sizes/failures are cached under `bmgallery::img::<image url>` (failures retried after
  a day). Probes have their own queue (`PROBE_CONCURRENCY`, `PROBE_PER_HOST`) that only
  runs on the Images tab. Layout is JS masonry: fixed `.images-column`s, each card goes
  into the shortest one and never moves; `IMAGE_GAP_PX` / `IMAGE_CAPTION_PX` must match
  the CSS. Cards are built once (`imageCards`, url → the slideshow's entry object, so `imageOrder` and
  `openLightbox` keep working) and `renderImagesTab()` only updates the wall: gone bookmarks (or a changed
  image address) leave, new ones are placed. Only another column count or ticking Hide broken lays it out
  again (`layOutImageColumns`), moving the same elements; a width change just re-measures heights
  (`remeasureImageColumns`). Rebuilding every card on each visit and bookmark change made the wall blink.
  Images start loading `startImageLoad` (an IntersectionObserver on `#images-scroll`, 1500px ahead; not
  `loading="lazy"`, which waits until the edge in Firefox), as a copy for the column width (see "Card images"),
  and show once `decode()`d. Frames show a
  spinner (fading in after 0.4 s, so quick loads never flash one) until then. The count label redraws at
  most once a frame (`updateImagesLabel` → `drawImagesLabel`). Any failure (page fetch, probe, `<img>` load, a
  placeholder swap) becomes a 4:3 broken-image card (`IMAGE_FAILED_SHAPE`, `showImageFailure`) showing a code from
  `imageFailureCode()`: the HTTP status, or Timeout / Network error / Removed / Not an image / Can't load, with a
  plain reason. `<img>` errors carry no status, so `diagnoseImage()` asks the host with a tracked header fetch.
  Failures are cached with their `code` (older code-less ones are re-probed); the label counts them apart.
  Cards are `role="button"` divs: a click (or Enter) opens the **slideshow** (`openLightbox`, a full-window overlay
  built once by `buildLightbox`; ← / → step through `imageOrder`, the placement order, skipping broken cards and
  wrapping around; neighbours preloaded; Esc / × / a click on the dark area closes and refocuses the card). A broken
  card opens the details card instead. The caption is the image file's own address (`addressLink` on the image URL,
  grey, blue only on hover), which opens the image itself.
  **Hide broken** (in its ⚙, `prefs.hideBrokenImages`): ticking re-renders; `placeImageCard` leaves broken
  ones out (`hiddenBrokenImages`, still counted in the label) so columns stay balanced, and a card that breaks after
  placement is hidden by CSS (`.hide-broken`) and gives its column height back (`card.layoutSlot`).
- **"Deleted image" placeholders** are real images hosts serve in place of removed ones.
  Never shown as images; they get a broken-image card instead (code = the status, or "Removed"). Caught via: any HTTP error (`ImageGoneError` — i.redd.it sends a 404 *with* an image
  body, so never fall back to browser decode after an HTTP error); a redirect to a
  `PLACEHOLDER_URL` path (imgur → `/removed.png`); or `titleMatchesDims` — Firefox titles
  image bookmarks "name.jpg (W×H)", and a clearly different shape now means it was
  swapped. Bump `IMAGE_DIMS_VERSION` to force a re-probe after changing these rules.
- **Removing bookmarks** (`removeBookmarks`): snapshots each bookmark's
  `parentId`/`index`/title/url, saves the batch to the trash **before** touching
  anything, then shows an Undo toast (also Ctrl/Cmd+Z). It does NOT call
  `bookmarks.remove()` per bookmark — measured in real Firefox, that drops to ~8/s in a
  3,600-bookmark folder. Instead it `move()`s them into a staging folder
  (`STAGING_TITLE`, in Other Bookmarks) and `removeTree()`s it every `STAGING_FLUSH`
  (~270/s, same folder). `bmgallery::pendingRemoval` marks a live staging folder;
  `finishInterruptedRemoval()` completes it on next load, and restore moves any item
  still sitting in a staging folder back (keeping its id). Only leaf
  bookmarks are ever removed, never folders. `restoreFromTrash` re-creates them in
  ascending index order per folder (so positions line up) and clamps the index. Each
  batch also stores `folders` (every ancestor folder's title/parent/index); if a folder
  was deleted since, `resolveFolder` rebuilds the missing branch in place and records
  old→new ids in `bmgallery::folderRemap` so later restores reuse it. Only entries with
  no folder records fall back to "Other Bookmarks" (`unfiled_____`). Restored bookmarks
  get new ids and a new `dateAdded` — `bookmarks.create` can't set it, and tags/keywords
  aren't exposed to extensions at all; that's the ceiling on rollback fidelity.
- **Jobs** (`startJob` / `endJob`, one at a time via `currentJob`): remove and restore run
  as cancelable jobs with a progress bar. They snapshot the tree with one `getTree` call
  (`getTreeIndex`), work in chunks (removes start at `JOB_CHUNK` and `tuneChunkSize()`
  grows/shrinks the batch by measured throughput), show rate + time left, and `yieldToBrowser()` (MessageChannel,
  not throttled in background tabs) between chunks. Bookmark-event reloads are held off
  while a job runs and done once in `endJob`. Restore runs `RESTORE_WORKERS` folders in
  parallel (each folder in index order), saves trash progress every ~2s, and skips items
  whose original id still exists.
- **Responsiveness rules** (30k+ bookmarks is a real use case): never `Promise.all` one API
  call per bookmark; whole-collection renders go through the throttled `schedule*Render`
  (`HEAVY_RENDER_MS`); a fetch completion only re-renders what it can change (one image
  card, the broken list); Clean up lists and trash batches render `CLEANUP_PAGE_SIZE` rows
  at a time; dupe groups and categories are memoized (`dupeGroupsCache`, `categoryMemo`);
  the fetch queue has a `queuedByUrl` index.
- **Bulk actions** use `confirmClick()` (click twice within 4s) instead of modal dialogs. Re-label those buttons
  with `setConfirmLabel()` (keeps "Click again" while armed; the new label shows on disarm), never
  `setButtonLabel()`, which is the helper buttons' spinner label (they once shared a name and the later won).
- **Duplicates** (`normalizeUrlForDupes`): ignores http/https, `www.`, trailing slash,
  tracking params (`TRACKING_PARAM`), and `#anchors` — but keeps `#/` and `#!/` routes.
  Default keeper (`keeperIdFor`): a copy filed in one of the user's folders
  (`folderDepth >= 2`) beats a loose one in Menu/Toolbar/Other, then the oldest — "oldest
  wins" alone kept unsorted quick-saves and emptied organised folders. `foldersEmptiedBy()`
  powers the "would leave N folders empty" warning in the Duplicates summary.
- **Separators**: Firefox reports them as `type: "separator"`, `url: "data:"`. They are never
  bookmarks (`isSeparatorNode`) — not listed, de-duplicated or counted. Older versions did
  treat them as bookmarks, so: trash entries with `url: "data:"` and no title restore as
  separators (`isSeparatorItem`), and blank `data:` bookmarks they created
  (`isBrokenSeparator`) are offered for repair in Clean up (`repairBrokenSeparators`).
- **Trash items** have an optional `kind`: absent = bookmark, `"folder"`, `"separator"`,
  `"moved"` (Smart cleanup — the bookmark still exists; restoring moves it back).
- **Smart cleanup** (`runSmartCleanup`): moves bookmarks into Other Bookmarks › `Smart Cleanup` ›
  `<page-type tag, capitalised>` (`SMART_FOLDER_ORDER`; none, or a hidden one → `Untagged`; an existing
  folder with the old category name in `SMART_LEGACY_TITLES` is reused), recording each one's
  original `parentId`/`index` as a `kind: "moves"` batch (`createdFolders` are removed again
  after a full undo if empty). Scope `loose` = direct children of Menu/Other/Mobile; `everything`
  = all; toolbar items and anything already under Smart Cleanup are never moved.
  **Moves run one at a time** (reorganize and undo): measured in real Firefox, concurrent
  moves out of the same folder misplaced items by a couple of positions; sequential was exact
  (5,000 bookmarks: 18s to reorganize, 16s to undo, 11/11 folders identical).
- **Empty folders** (`getEmptyFolders`): outermost folders with no bookmarks anywhere inside
  (`folderInfo.bookmarkCount`), joined with trashed bookmarks whose `parentId` (or
  `folderRemap`ped id) is that folder, across all batches. `restoreEntries()` restores a
  cross-batch selection; `deleteEmptyFolders()` saves each subtree (folders + separators) to
  the trash, then `removeTree`s it. Restoring folder batches runs one ordered pass
  (parents first, siblings by index); folders are recreated via `resolveFolder`.
- **Broken links**: `isLikelyDead()` = HTTP 404/410 or `NetworkError`; others (403/429/5xx,
  timeouts) are listed but never auto-selected.
- **Header** = logo (home link → `switchTab("list")`), check status, and one menu in `.tab-nav`:
  `#views-btn` over `#views-list`, which holds Bookmarks (the list, the default) and Media (see "Media"), then
  view plugins with the default `placement: "menu"` (Recipes; inserted before `#views-end` in
  script order), a separator, Insights, Clean up and Import & sync, another separator, and the Theme and Text size rows.
  Every entry is a `.views-item` (`role="menuitemradio"`) that is also its tab's `button` in `tabs` (Media's for
  both its tabs); `switchTab()` sets `aria-checked` and labels `#views-btn` with the showing entry's name.
  `headerMenus` + `openMenu`/`closeMenu`/`closeMenus` handle it: arrows/Home/End over items (they skip
  the theme select), Esc, and closing on focus or a click outside (the list is `tabIndex = -1` so
  clicks on its non-focusable parts stay inside). The list is right-aligned to the button and capped
  at the window width (it used to stick out and scroll the page sideways). `placement: "tab"` still
  works for plugins (a `.tab-btn` prepended to `.tab-nav`), but nothing uses it.
- **List controls**: filters (search box with the "N of M" count inside it, tag filter, sort, `Clear`
  shown while a filter is active). The tag button has a fixed width and Clear keeps its space while idle
  (`.is-idle`, `visibility: hidden`): the search box grows to fill the row, so anything after it changing
  width would shift the tag menu sideways while ticking · `.controls-sep` · layout switch (List / Domains / Folders) and one
  `#expand-toggle-btn` ("Collapse all" while any group in that layout is open, else "Expand all";
  `updateExpandToggle()` runs in every `rebuildDisplayList`) · "Refresh previews" at the far end,
  which wipes the whole preview cache, so it goes through `confirmClick`.
- **Files**: PDFs (`.pdf` path or arXiv `/pdf/`) and local files (`file:` URLs) get the automatic tags
  `pdf` / `local file` from their address (`kindTagsOf()`, memoized per URL). Clicking an address (`addressLink`) goes through `openOrCopy()`: browsers refuse to let add-ons open `file:`
  URLs (Firefox always; Chrome without "Allow access to file URLs"), so it copies the address and says
  so. Non-web rows say "Local file" + the path (`nonWebLabel` / `localFilePath`) rather than the cached
  "bookmarklet" text.
- **Videos** (Media › Videos, in `pages/media.js`, a view registered there with `placement: "media"` so it keeps
  the view machinery; styles in bookmarks.css): card grid of anything tagged "video"/"videos" (`ctx.hasTag`, so
  added and removed tags count, like Recipes) plus video-file URLs; fetches
  only the shown cards' pages (for og:image); cards are real `<a target=_blank>` links. Titles always take
  two lines (`min-height`), so a check that finds a longer title doesn't grow its row. One card per bookmark
  (`videos.cards`, `videoCardFor`), updated in place when its entry changes (a check starting or finishing):
  rebuilding it restarted the thumbnail's fade-in, so every re-check blinked a loaded card. A new thumbnail
  address keeps the old image until the new one loads (and is `decode()`d); a loaded card never shimmers again.
  "Hide broken" (in its ⚙, `ctx.getPref("hideBroken")`): broken = page check failed (filtered out) or thumbnail
  failed to load (`videos.failedThumbs`, by image address; `.is-broken`, hidden by CSS so the grid isn't rebuilt).
  `syncChildren` (here and in Recipes) removes leaving cards before ordering the rest; walking past them moved
  every later card.
  **Saving** a video depends on what it is. A file (the bookmark is a video file, or its page's og:video /
  twitter:player:stream is one, found by `extractVideoFile` as `record.views.videos.file`): the browser downloads
  it (`browserDownload`, so a big file never sits in memory) or it's streamed into the picked folder. One that plays
  inside a page (YouTube, Vimeo, Reddit…) has no file: the helper downloads it with **yt-dlp** (`saveVideoWithHelper`:
  `save-video` → poll `video-status` every `VIDEO_POLL_MS` → fetch `file.path` from the helper the same two ways →
  `video-done`; Stop sends `video-cancel`). Phases on the card: Starting… → Downloading N% (all parts: video and
  audio are often separate) → Joining video and audio… → Saving N%. Offered only while the helper runs with
  yt-dlp (`helperSavesVideos`, `helperInfo.media.ytDlp`), or isn't running but can be started (`canStartHelper`):
  Save then starts it first (`startHelper()` in the click, beside the permission request); if it doesn't start,
  those videos are left out (`videos.helperFailed`) and the status line says why. A helper without yt-dlp: the
  status line says to install it. Nobody who has never run the helper sees any of this, and the Videos tab only
  probes for the helper once it has run here (`helperSeen`). The page check never reads a video/audio file's body
  (`fileRecord`, see "Site quirks"): it used to download the whole file and time out, so the card showed as broken.
- **Insights extras** (`renderInsightsExtras`, called from `renderInsights`): KPI tiles,
  timeline (per year, or per month if < 2 years span), dead links by year (`isLikelyDead`
  share, years with ≥ 5 checked), failure reasons (`failureReason`), biggest folders (direct
  children by `parentId`), day × hour heatmap. Plain HTML/CSS; colors are the data-viz palette's
  steps validated against the card surface, as theme tokens (`CHART_BLUE`, `CHART_ORANGE`, `HEAT_RAMP` → `--chart-*` / `--heat-*`) —
  one hue per chart, never cycled. Marks carry `data-tip-value`/`data-tip-label` for the one
  shared `#chart-tooltip` (hover + focus); each chart has a "Show as table" twin.
- **Insights widgets**: every child of `#insights-grid` with `data-widget` (id) and `data-title` (its name in ⚙)
  is a widget. `setupWidgets()` adds `.widget-tools` (drag handle + close; shown on hover or keyboard focus).
  Only the handle starts a drag (it sets `draggable` on pointerdown); `dragover` on the grid moves the widget
  live before/after the one under the pointer (top/bottom half for `.chart-card-wide`, else left/right). The
  handle's arrow keys move it too, announced in `#insights-live` (absolutely positioned, so `#panel-insights` must stay
  `position: relative`: otherwise it sits at the widgets' bottom in page coordinates and the whole page scrolls). × adds `.widget-off` (toast Undo); `[hidden]` is
  kept for "not available" (the AI widgets until the helper has been seen), and those aren't listed in ⚙
  (`#insights-settings`, checkboxes + Reset layout). `applyInsightsLayout()` (in `init`) restores
  `prefs.insightsLayout`, slotting widgets new since it was saved in at their default place
  (`WIDGET_DEFAULT_ORDER`). The grid is a wrapping flex row, not CSS grid: cards stretch to fill their row, so
  moving or closing one never leaves a hole and the visual order is the DOM order. New Insights blocks must be
  widgets.
- **Insights › AI** (`#ai-usage-card`, `renderAiWidget`, called from `renderHelperViews`): model and effort selects
  filled from the helper's `ai-info` task (`loadAiInfo`, cached 10 min: the Anthropic Models API's list, with each
  model's effort levels; a model with none gets "Not adjustable"). `aiHeaders()` sends the picks as
  `X-Packrat-Model` / `X-Packrat-Effort` with every AI task; the server validates them and drops an effort the
  model doesn't take. `recordAiUsage()` adds each answer's `usage` to `aiStats` (total, by model, by task, last).
  Cost is estimated from `AI_PRICES` (list $/MTok, hand-maintained: the Models API has no prices; **update it when
  models or prices change**; `aiPrice` matches exact ids or dated snapshots only, unknown → "—"): the Estimated
  cost tile, a Per request column, and `renderAiProjection()`: average analyze-site tokens (on the picked model if it
  has any) × that model's price × web bookmarks not analyzed yet. `aiStats.taskModels[task][model]` splits each
  task by model (newer than the rest: older stats lack it, so `aiTaskCost()` scales the split's average to all the
  task's requests); the Task table shows indented `.ai-subrow`s per model under a task that used several.
- **API key** (`openAiKeyDialog`, `#ai-key-dialog`, a native `<dialog>`): asked for on first use, not at install. An AI
  task answering `{ error: { code: "no_api_key" | "bad_api_key" } }` (`helperTaskError`, `needsApiKey`) opens the box,
  and the task runs again once a key is saved. Save sends `{ type: "set-key", key }` to the launcher over native
  messaging (permission requested first thing in the submit, for Firefox), never to the helper over HTTP; the
  launcher checks it with Anthropic (models list, no tokens) and saves it via `server/lib/api-key.js` (macOS
  Keychain through `security -i`, key on stdin, never argv; Linux `secret-tool`, else a 0600 file). Then the
  `reload-key` task makes the running helper re-read it. Packrat never stores the key: the field is cleared on
  send/close, and health reports only `ai.key = { source, hint }` (last four characters), shown in Insights › AI's
  key row (`renderAiKeyRow`: Add / Change / Remove). `server/.env`'s `ANTHROPIC_API_KEY` wins over a saved key
  (source `env`: no buttons). Busy AI buttons use `setButtonBusy` (`aria-disabled`), not `disabled`, which
  dropped focus to the page so Esc stopped closing the card.
- **Insights › Storage** (`#storage-card`, `renderStorage`, called from `renderInsights`): what Packrat keeps on this
  computer. In the browser: storage.local measured from one `get(null)` (`measureStorage`: key + JSON value as UTF-8,
  the way Chrome counts its limit), grouped by `STORAGE_KINDS` (key prefixes; add new storage keys there or they
  show as "Other"), at most every `STORAGE_MEASURE_MS` and never while the widget is closed (a MutationObserver
  measures when it's turned back on); its location inside the profile (`browserStorageLocation`: Chrome `Local
  Extension Settings/<id>`, Firefox `storage/default/moz-extension+++<uuid>^userContextId=4294967295`; extensions
  can't know the profile folder itself). On disk: media.js `savedMediaSummary(kind)` groups the `savedMedia` records
  by folder. Each save returns its record (`downloadRecord`: the download item's absolute `filename`, size and id;
  `pickedRecord`: `<picked name>/Images/<file>`, only the name is known). **Show** (`revealSavedFolder`) asks for
  `downloads` in the click, then `downloads.show()`s the folder's newest file that still exists, else
  `showDefaultFolder()` with a toast. Sizes are as saved: nothing watches the files afterwards.
- **Network use** (Insights, `renderNetwork`, `netStats`): every request is counted on this device. Packrat's
  own fetches go through `trackRequest(kind, url)` → `done(outcome, bytes)` (page checks in
  `fetchOpenGraphData` read the body as an `arrayBuffer` to measure it; image probes count streamed bytes) or
  `trackedFetch(kind, …)` (helper, `sync.js`; sizes the body from a clone). **New `fetch()` calls must use one
  of them.** Card images are Packrat's own fetches ("Card images"). Images the browser loads (`<img>`, `new Image()`) come from a `PerformanceObserver` on "resource"
  entries (`observeImageLoads`, started after `loadStorage` so saved counts aren't overwritten): counted and
  timed, but sizes are 0 without `Timing-Allow-Origin` and failed loads make no entry, so they're left out of
  the outcome chart and the failure rate. Saves are throttled (`scheduleNetSave`, 5 s, flushed on `pagehide`)
  and trimmed to `NET_MAX_HOSTS` sites / `NET_MAX_DAYS` days.
- **Network errors differ by browser**: Firefox "NetworkError…", Chrome "Failed to fetch" —
  always test with `NETWORK_ERROR`, never one wording.
- **View plugins** (`registerView`, exposed as `window.Packrat`): each adds a header tab, a
  Views-menu entry or a Media tab (`placement`: "tab" / "menu" / "media") plus `panel-view-<id>` (inserted before
  Clean up, or into `#panel-media`, via `mountViews()` in `init`)
  and is appended to `tabs`, which `switchTab()` loops over. The view id doubles as its fetch-queue
  source (`isSourceActive`: runs only while that tab shows). `match(bookmark, ctx)` picks its
  bookmarks; `render(list, ctx)` runs on tab show and throttled (`scheduleViewRender`) after a
  fetch for a matching bookmark or a bookmarks reload. Optional `extract(page)` runs inside
  `fetchOpenGraphData` for **every** page (`runViewExtractors`) — results go in
  `record.views[id]`, and `record.extracted[id] = dataVersion` marks it ran even when it found
  nothing. `ctx.ensureData()` force-re-fetches an `ok` record whose `extracted[id]` is older,
  so bump `dataVersion` after changing an extractor. A forced re-fetch's loading marker keeps
  the old record as `previous` (category and `ctx.record` use it), so items don't drop out of a
  view mid-fetch; an aborted fetch restores it. Plugins never touch `innerHTML` with page data.
  Page HTML is only parsed through `parseHtml()` (plugins: `Packrat.parseHtml`), never a bare `DOMParser`:
  Chrome logs a CSP violation on the extension's Errors page for every on*= attribute it parses, even in an
  inert document, so `withoutInlineHandlers()` renames them to `data-on*` first. It's a small tokenizer that
  follows the HTML spec's tag states; the regex before it missed `title="a > b" onclick=…`, `src="x"onerror=…`,
  `<svg/onload=…>` and valueless `<a onclick>`.
- **Recipes view** (`views/recipes.js`): `extract` finds a schema.org Recipe in JSON-LD
  (`@graph`, `mainEntity`, array `@type`) or microdata, reduces everything to plain text
  (`plainText` via `Packrat.parseHtml`), keeps only http(s) image URLs, and returns null without
  ingredients or steps. Matches `ctx.data(b)` or the tag "recipes"/"recipe" (`ctx.hasTag`: automatic or added, so a
  cooking video the person or AI tagged shows up, and removing the tag takes a false match out). Entries are cached per
  record (`entryCache`), and there's one card per bookmark (`state.cards`, `cardFor` / `updateCard`) updated in place
  when its entry changes, keeping its image box (`entry.media`) and keyboard focus; the title and description always
  take their two lines, so a card never changes height when its page is read. `syncChildren()` only moves cards
  whose position changed (never `replaceChildren` the grid — re-inserting hundreds of cards
  stuttered the scroll); infinite scroll in `PAGE_SIZE` pages (`showMoreIfNearEnd` keeps filling
  tall windows). Card images start via `imageObserver` ~1200px ahead (not `loading="lazy"`,
  which pops in late in Firefox) as a copy for the image box (`Packrat.loadThumbnail`; the sheet loads the
  original) and appear after `img.decode()`. The detail sheet is an
  in-panel overlay (Esc / backdrop closes). A card with recipe data opens that sheet; one without opens the
  bookmark's details card (`ctx.openDetails`). Cards show only site, title, description and their foot (rating,
  servings and tags are in the sheet). Only the foot (`ctx.addressLink` in blue + `ctx.copyButton`) opens
  the original page; the grid's click handler ignores clicks on `a, button`.
- **Local helper** (`server/`, optional): `detectLocalHelper()` probes `HELPER_URL/v1/health` when
  Insights opens, and Media › Videos once it has run here (throttled by `HELPER_PROBE_MS`); features are gated on its `tasks` list
  (`helperHasTask`) and stay hidden when it's not running, except that once it has answered here
  (`helperSeen`, `bmgallery::helper::seen`; saved AI results count too) the Insights banner shows **Start helper**
  left of ⚙ (`#helper-toggle-btn`, `renderHelperToggle`, in `.insights-tools`, which never wraps), the card's
  "Analyze with AI" spot shows Start helper, and "Describe my bookmarks" starts it, then describes. No "isn't
  running" text: starting/stopping is a spinner on the button (`setButtonLabel`); a failure shows in the
  card's status line (banner: a toast). `startHelper()` (resolves true once it answers) requests the optional `nativeMessaging` permission (first thing in the click:
  Firefox refuses after an await), then `sendNativeMessage(HELPER_HOST, { type: "start" })`. The host is
  `server/launcher/host.js`, registered per browser by `npm run helper:launcher` (`install.js`, macOS/Linux;
  Chrome needs exact IDs, so it derives the unpacked one from the `dist/chrome` path); it starts the
  server detached with `BG_IDLE_MINUTES=30` (`middleware/idle.js`) and logs to `server/helper.log`.
  Its stdout is the message pipe, so never `console.log` there. The same banner button reads Stop helper while
  it runs (`stopHelper`): it POSTs the `shutdown` task (`tasks/shutdown.js`: answers, then exits) and shows only
  when the helper lists that task. "Your collection, described"
  (`#ai-card`) POSTs `collectTagSummary()` (aggregate tag/domain counts only, never
  URLs or titles) to `/v1/tasks/describe-collection` **only on button press**, never automatically.
  The result is saved under `bmgallery::helper::describe` and rendered with `textContent`. Server:
  `lib/app.js` is a tiny `use(ctx, next)` middleware chain + `task(name, fn)` router (+ `get(regex, fn)` for
  routes that answer themselves, like `GET /v1/files/<token>`);
  `middleware/security.js` must stay first in the chain after the logger (Host + extension-Origin checks, since it spends the
  user's API credits); `middleware/claude.js` puts `ctx.ai.ask()` on the context. Keep
  `docs/PRIVACY.md` in step if a task sends anything new. Video saving (`lib/videos.js` `videoSaver()`,
  `tasks/videos.js`): `save-video` { url } runs yt-dlp (found on PATH plus Homebrew/pip folders, since the
  launcher's PATH is bare; `--js-runtimes node:<its own node>` when that yt-dlp knows the option) into
  `<tmpdir>/packrat-videos/<job>/`, at most 2 at once; `video-status` reports parts/bytes/fraction from the
  `PACKRAT-*` lines it prints; the finished file is served once by token; `video-done` / `video-cancel` delete it,
  uncollected ones go after an hour, and the whole folder on start and exit. Health's `media` = `{ ytDlp, ffmpeg }`
  (checked in the background, `null` until then). `idleShutdown({ busy })` waits for running downloads and the
  logger skips successful `video-status` polls. `analyze-site` (bookmark card, "Analyze with
  AI", `analyzeSite()`) sends one bookmark's url/title/description, `autoTags` and `typedTags()` as `tags`, plus
  `tagVocabulary()` (top `MAX_TAG_VOCABULARY` added-tag names + counts, no URLs; automatic tags are left
  out because the AI is asked for topics, not page types); the server reads the page (`lib/read-page.js`,
  honest UA, 2 MB/10 s caps, bot checks → metadata only), asks with a JSON `schema` (`ctx.ai.ask({ schema })`
  → structured outputs → `{ data }`), and returns `{ text, kind, audience, author, published, points, tags,
  model, source }`. Saved per url under `bmgallery::aisite::<url>` (`siteDescriptions`; older records are
  `{ text }` only); its tags go through `applySuggestedTags()`. Pages are read without cookies, so gates are
  common: `read-page.js` drops short sign-in/cookie/JavaScript notices (`GATE`), the schema's `content_visible`
  catches the rest, and either makes `source` "metadata" with no key points (forced in code; models still
  wrote title-restating points when only told). The prompt tells it to tag what a site is *for* (a tax portal:
  taxes, government), never page mechanics (login, authentication, cookies): it tagged a cookie wall
  "authentication".
- **Bookmark card** (`#bm-card-overlay`, `openBookmarkCard`): clicking a list row (or Enter/Space on it: rows are
  `tabIndex = 0`, and focus returns to the row on close) opens a details dialog (image, description, folder, dates,
  status, tags, AI analysis). Only the row's address opens the site: `.row-meta` = site name (also an `addressLink`, skipped by Tab) · `addressLink()` (shortened
  by `shortAddress`, full address as its title) · `copyAddressButton()` (shown on row hover/focus). Both stop their
  clicks from reaching the row. The row's `.row-actions` (re-fetch / remove, made by `rowActionButton()` from the
  `ROW_ICONS` outlines) show on row hover or keyboard focus — `:focus-visible` / `:has(:focus-visible)`, not
  `:focus-within`, since closing the card refocuses the row and they'd stick after a mouse click — always on touch
  screens, keeping their space while hidden so titles don't re-wrap. Re-fetch icons are always green (`--refresh`, each
  theme's `--success`) and remove icons always red (`--error`), everywhere. The row's remove (`removeFromList`) fades
  the row out at once (`.is-removing`, 0.2 s) while the removal runs, with its Domains header if it was the site's last
  bookmark (`lastOfDomainGroup`); `removingRowKeys` keeps rebuilt rows faded until the reload after the job takes them
  away, and a removal that didn't happen (`removeBookmarks` resolves to the count removed) brings them back. That
  reload then slides the rows below into the gap (`closingGap` → `rebuildDisplayList`: `rowScreenTops()` before,
  `slideRowsFrom()` after, `ROW_SLIDE_MS`, none with reduced motion). Rows are rebuilt by a reload (new bookmark
  objects), so the slide matches them by `data-key` ("b" + id, "h" + domain, "f" + folder id), not by element. A fetch completing
  for the shown bookmark re-renders the card. Its re-fetch and remove icons (`#bm-card-tools`, made with
  `rowActionButton`, left of × in the pinned `.bm-card-top`, round on the same scrim so they read over the image) work like the row's; re-fetch spins (`.is-busy`) while queued or loading. No "Open site" button: the Address fact is the same `addressLink` + `copyAddressButton` (one line: a flex row, the link cut with … if needed, the icon right after it, never wrapped) (a tick for 1.5 s). The title is clamped to 3 lines in CSS; if it doesn't fit it drops to one smaller size (`.is-long`, 17px vs 20px, never smaller), and only a title still cut off then gets a full-text tooltip. "Analyze with AI" sits
  beside the "AI analysis" heading, so that section shows whenever the button or a result does.
- **Tags** (Packrat's own; extensions can't read or set Firefox tags; they replaced categories): `tagsOf(b)` =
  automatic tags (`autoTagsOf`: the page type via `TYPE_TAGS`, "Other" → none, plus `kindTagsOf`) then added
  ones (`addedTags`, typed in the card or from the AI). Added tags and hidden automatic ones are stored per URL
  in `tagsByUrl` (`{ tags, removed, ai }`), so duplicates share them; automatic ones are computed, never stored.
  `ai` lists the added tags the AI picked: a new analysis replaces those (typed ones always stay; typing an AI
  pick makes it the person's). Entries saved before `ai` existed count as all typed.
  `normalizeTag()` (lowercase, ≤ 40 chars) must match the server's copy in `tasks/analyze-site.js`. Card
  chips (`renderCardTags`; automatic ones are `.tag-chip.auto`, drawn quieter) filter the list on click
  (`showTag`) or remove with × → `removed`, which hides an automatic tag and stops `applySuggestedTags()`
  re-adding it; typing it back clears that. AI tags are applied straight away. Filter: `#tag-filter`, a button
  over a checkbox menu; `selectedTags` must **all** match, or with `tagMatch` "some" (`#tag-filter-match`, the
  select inside the menu's hint; saved in prefs) at least one. Ticking only ticks (the user asked for that: an
  earlier version hid tags that would leave nothing, and the list collapsing under the click felt broken):
  rows, order and whole-collection counts (`tagOptionCounts`) are fixed in `openTagFilter()`, and only the
  find box narrows them. `renderTagFilter()` runs on every `applyFilters`; rows are reused (`tagOptionEls`)
  and never detached while shown, so a focused checkbox keeps focus. Search matches tags. Insights "Top tags" (`renderTopTags`) is a bar list, not a pie:
  a bookmark can have several.
- **Site icons** ("Domains" layout headers via `domainIconEl`, and list-row thumbnails with no preview image, via `attachSiteIcon`; `resolveSiteIcon` resolves each host once): the page's declared icon
  (`record.icon` via `pageIcon()`, collected per host in `domainIcons`), else
  `https://<host>/favicon.ico`, else a letter placeholder. Never a third-party favicon service
  (privacy policy). One element per host in `domainIconCache`, moved into each rebuilt header
  row so loaded icons don't reload/flicker on scroll.
- **Themes** (header `#theme-select`, `THEMES` in bookmarks.js): sets `<html data-theme>`; each
  palette is a `:root[data-theme="…"]` block of tokens in bookmarks.css (`:root` itself is
  "midnight"; light themes share one block of light chart/shadow tokens; "system" follows
  `prefers-color-scheme`). **Text size** (`#font-size-select` under Theme; Small / Medium / Large (default) /
  Extra large; `prefs.fontSize`, mirrored to `localStorage` for `theme.js`): `<html data-font-size>` sets
  `--font-scale`, and every CSS `font-size` is written `calc(Npx * var(--font-scale))` — **new ones must be too**,
  in the view plugins' CSS as well. Medium is the original size. Never hardcode a color in CSS — use or add a token. Charts use
  `var(--chart-count)` / `var(--chart-dead)` / `var(--heat-N)` so a switch recolors them live.
  Saved in `prefs.theme`, mirrored to `localStorage` for `pages/theme.js`, which applies it in
  `<head>` before first paint. Keep text ≥ 4.5:1 on `--surface` when adding a theme.
  `--border-strong` (control and menu outlines), `--popover` / `--popover-hover` (menu surfaces) and
  `--menu-hint` are mixed from each theme's own `--text` / `--surface` / `--text-muted`, with ratios
  checked against every palette; light themes override the mixes. Use them for anything that pops over
  the page, and re-check if you change a palette.
  **Dropdown chevrons**: every select has `appearance: none` and draws `--chevron` (two gradient strokes in
  `currentColor`, so each theme colors it), `--chevron-inset` from its right edge; select-like buttons (tag
  filter, the header menu) draw it with an empty `.views-caret` span. The browsers' own arrows differed in size
  and sat against the edge. A new select joins the list at the end of bookmarks.css (or sets the same
  properties itself, like `.recipes-select`), and its own rule uses `background-color`, not `background`.
- **Import & sync** (`pages/sync.js`, classic script after `bookmarks.js` using its globals; panel
  `#panel-sync`, menu entry `tab-btn-sync`, tab id `sync`): everything lands as real bookmarks in
  Other Bookmarks › `Packrat` › Reddit/Instagram/Facebook saved (`addImportedBookmarks`: skips URLs
  already bookmarked anywhere, creates one at a time under the job bar, toast Undo removes what it
  made). **Reddit**: user registers their own "installed app" and enters its client ID (redirect URI
  = `identity.getRedirectURL()`, differs per browser/extension id); OAuth code flow with
  `duration=permanent`, Basic auth `clientId:` (no secret), scopes `identity history`;
  `/user/<name>/saved` (≤ 1,000, newest first). State in `bmgallery::sync::reddit` incl. `seen`
  fullnames, so items the user deletes are never re-added; one-way only. **Meta**: their APIs don't
  expose saved items, so it parses "Download your information" JSON: a `.zip` read in place
  (`zipEntries`/`zipEntryText`: central directory via `File.slice`, Zip64, `DecompressionStream
  ("deflate-raw")`; only `*.json` paths containing "saved") or `.json` files. `parseMetaSaved` treats
  each element of the file's top-level arrays as one item and digs out a link (prefers
  `external_context.url`, unwraps `l.facebook.com`, drops CDN media), a name and the poster;
  `fixMetaText` undoes Meta's Latin-1 mojibake. All requests use `credentials: "omit"`. Needs the
  `identity` permission (both manifests). Keep `docs/PRIVACY.md` in step.
- **Live sync**: `browser.bookmarks.on*` events trigger a debounced reload that keeps the
  list's scroll position.

## Known limitations / ideas

- `fetch()` needs `<all_urls>`; sites that block non-browser requests show "Failed".
- Tags and keywords on a bookmark aren't exposed to WebExtensions, so a restore loses them.
- "Failed first" sorting is computed when filters apply, not live as fetches finish.
- Insights only reflects bookmarks checked so far (by design — see "Check remaining" in the header).
