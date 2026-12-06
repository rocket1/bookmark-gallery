"use strict";

/* ============================================================
   Videos view plugin
   ============================================================
   Every video bookmark as a thumbnail card: anything tagged "video",
   automatically (video sites, og:type video.*) or by the person or the AI,
   plus links straight to video files.
   Thumbnails are each page's og:image, so the shown cards' pages are
   fetched (only while this view is on screen). Search, sort, and cards
   rendered a page at a time as you scroll. "Hide broken" leaves out videos
   whose page check failed or whose thumbnail wouldn't load.

   Page data only ever goes into the DOM via textContent; images must be http(s).
*/

(() => {
  const PAGE_SIZE = 60;
  const VIDEO_FILE = /\.(mp4|m4v|webm|mov|mkv|avi|ogv)$/i;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function isVideoFile(url) {
    try {
      return VIDEO_FILE.test(new URL(url).pathname);
    } catch (e) {
      return false;
    }
  }

  const httpOnly = (src) => (/^https?:\/\//i.test(src || "") ? src : "");

  const state = {
    ctx: null,
    entries: [],
    visible: [],
    shown: PAGE_SIZE,
    query: "",
    sort: "newest",
    hideBroken: false,
    entryCache: new Map(), // url -> entry, reused while its record is unchanged (keeps cards and loaded images)
  };
  const ui = {};
  let imageObserver = null;

  function entryFor(bookmark, ctx) {
    const record = ctx.record(bookmark);
    const pending = ctx.isPending(bookmark);
    const cached = state.entryCache.get(bookmark.url);
    if (cached && cached.record === record && cached.pending === pending && cached.bookmark.title === bookmark.title) {
      cached.bookmark = bookmark;
      return cached;
    }
    const ok = record && record.status === "ok" ? record : null;
    const entry = {
      bookmark,
      record,
      pending,
      broken: Boolean(record && record.status === "error"), // the page check failed
      thumbFailed: false,
      title: (ok && ok.ogTitle) || bookmark.title || bookmark.url,
      image: httpOnly(ok && ok.ogImage),
      site: (ok && ok.ogSiteName) || ctx.hostname(bookmark.url).replace(/^www\./, ""),
      card: null,
    };
    entry.haystack = [entry.title, entry.site, bookmark.folderPath, bookmark.url].join("\n").toLowerCase();
    state.entryCache.set(bookmark.url, entry);
    return entry;
  }

  /* ---------- Cards ---------- */

  const isBroken = (entry) => entry.broken || entry.thumbFailed;

  function thumbnail(entry) {
    const box = el("div", "video-thumb");
    box.appendChild(el("span", "video-play", "▶")).setAttribute("aria-hidden", "true");
    if (entry.image) {
      box.classList.add("is-loading");
      const img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("load", () => box.classList.replace("is-loading", "has-image"));
      img.addEventListener("error", () => {
        img.remove();
        box.classList.remove("is-loading");
        // Hidden by CSS while "Hide broken" is ticked (no re-layout of the grid needed).
        entry.thumbFailed = true;
        if (entry.card) entry.card.classList.add("is-broken");
        updateLabel();
      });
      img.dataset.src = entry.image;
      box.appendChild(img);
      if (imageObserver) imageObserver.observe(img);
      else img.src = entry.image;
    } else if (entry.pending) {
      box.classList.add("is-loading");
    }
    return box;
  }

  function buildCard(entry) {
    const { bookmark } = entry;
    const card = el("a", "video-card");
    if (isBroken(entry)) card.classList.add("is-broken");
    card.href = bookmark.url;
    card.target = "_blank";
    card.rel = "noopener noreferrer";
    card.title = bookmark.url;
    card.style.setProperty("--shimmer-delay", -(performance.now() % 1300) + "ms");

    const meta = [];
    if (bookmark.dateAdded) meta.push(new Date(bookmark.dateAdded).toLocaleDateString());
    if (bookmark.folderPath) meta.push(bookmark.folderPath);

    const body = el("div", "video-card-body");
    body.append(el("div", "video-site", entry.site), el("h3", "video-title", entry.title), el("div", "video-meta", meta.join(" · ")));
    card.append(thumbnail(entry), body);
    return card;
  }

  /* ---------- View ---------- */

  function mount(panel, ctx) {
    state.ctx = ctx;

    const toolbar = el("div", "video-toolbar");
    ui.search = el("input", "video-search");
    ui.search.type = "search";
    ui.search.placeholder = "Search videos…";
    ui.search.autocomplete = "off";
    ui.search.spellcheck = false;

    ui.sort = el("select", "video-select");
    ui.sort.title = "Sort order";
    for (const [value, label] of [
      ["newest", "Newest first"], ["oldest", "Oldest first"], ["title", "Title A–Z"], ["site", "Site"],
    ]) ui.sort.appendChild(new Option(label, value));

    state.hideBroken = ctx.getPref("hideBroken", false) === true;
    const hideLabel = el("label", "toolbar-check");
    ui.hideBroken = el("input");
    ui.hideBroken.type = "checkbox";
    ui.hideBroken.checked = state.hideBroken;
    hideLabel.append(ui.hideBroken, " Hide broken");

    ui.count = el("p", "count-label video-count");
    toolbar.append(ui.search, ui.sort, hideLabel, ui.count);

    ui.scroll = el("div", "video-scroll");
    ui.grid = el("div", "video-grid");
    ui.grid.classList.toggle("hide-broken", state.hideBroken);
    ui.sentinel = el("div", "video-sentinel");
    ui.empty = el("p", "empty-state");
    ui.empty.hidden = true;
    ui.scroll.append(ui.grid, ui.sentinel, ui.empty);
    panel.append(toolbar, ui.scroll);

    let searchTimer = null;
    ui.search.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.query = ui.search.value.trim().toLowerCase();
        applyFilters(true);
      }, 150);
    });
    ui.sort.addEventListener("change", () => { state.sort = ui.sort.value; applyFilters(true); });
    ui.hideBroken.addEventListener("change", () => {
      state.hideBroken = ui.hideBroken.checked;
      ctx.setPref("hideBroken", state.hideBroken);
      applyFilters(false);
    });

    // Thumbnails start loading ~1000px before they scroll into view.
    imageObserver = new IntersectionObserver((records) => {
      for (const r of records) {
        if (!r.isIntersecting) continue;
        imageObserver.unobserve(r.target);
        r.target.src = r.target.dataset.src;
      }
    }, { root: ui.scroll, rootMargin: "1000px 0px" });
    new IntersectionObserver((records) => {
      if (records.some((r) => r.isIntersecting)) showMoreIfNearEnd();
    }, { root: ui.scroll, rootMargin: "800px 0px" }).observe(ui.sentinel);
  }

  function render(bookmarks, ctx) {
    state.ctx = ctx;
    state.entries = bookmarks.map((b) => entryFor(b, ctx));
    const urls = new Set(bookmarks.map((b) => b.url));
    for (const url of state.entryCache.keys()) if (!urls.has(url)) state.entryCache.delete(url);
    applyFilters(false);
  }

  function applyFilters(resetScroll) {
    ui.grid.classList.toggle("hide-broken", state.hideBroken);
    const visible = state.entries.filter((e) =>
      (!state.query || e.haystack.includes(state.query)) && !(state.hideBroken && isBroken(e)));
    const byText = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
    if (state.sort === "newest") visible.sort((a, b) => (b.bookmark.dateAdded || 0) - (a.bookmark.dateAdded || 0));
    else if (state.sort === "oldest") visible.sort((a, b) => (a.bookmark.dateAdded || 0) - (b.bookmark.dateAdded || 0));
    else if (state.sort === "title") visible.sort((a, b) => byText(a.title, b.title));
    else if (state.sort === "site") visible.sort((a, b) => byText(a.site, b.site) || byText(a.title, b.title));
    state.visible = visible;
    if (resetScroll) {
      state.shown = PAGE_SIZE;
      ui.scroll.scrollTop = 0;
    }
    draw();
  }

  function showMoreIfNearEnd() {
    if (state.shown >= state.visible.length || ui.scroll.clientHeight === 0) return;
    const gap = ui.sentinel.getBoundingClientRect().top - ui.scroll.getBoundingClientRect().bottom;
    if (gap > 800) return;
    state.shown += PAGE_SIZE;
    draw();
    requestAnimationFrame(showMoreIfNearEnd);
  }

  // Same idea as the Recipes view: leave cards already in place untouched.
  function syncChildren(parent, wanted) {
    let current = parent.firstChild;
    for (const node of wanted) {
      if (node === current) current = current.nextSibling;
      else parent.insertBefore(node, current);
    }
    while (current) {
      const next = current.nextSibling;
      current.remove();
      current = next;
    }
  }

  function draw() {
    const ctx = state.ctx;
    const shown = state.visible.slice(0, state.shown);
    syncChildren(ui.grid, shown.map((entry) => entry.card || (entry.card = buildCard(entry))));
    // Only the cards on screen (or about to be) get their page fetched, for the thumbnail.
    shown.forEach((entry) => ctx.ensureData(entry.bookmark));
    updateLabel();
  }

  function updateLabel() {
    const ctx = state.ctx;
    const total = state.entries.length;
    const pending = state.entries.filter((e) => e.pending).length;
    const broken = state.entries.filter(isBroken).length;
    // Thumbnails that failed after filtering are still in `visible`, but hidden by CSS.
    const visible = state.hideBroken ? state.visible.filter((e) => !isBroken(e)).length : state.visible.length;
    let label = ctx.plural(total, "video");
    if (visible !== total) label = `${visible.toLocaleString()} of ${label}`;
    if (broken) label += ` · ${broken.toLocaleString()} broken${state.hideBroken ? " (hidden)" : ""}`;
    if (pending) label += ` · checking ${pending.toLocaleString()}…`;
    ui.count.textContent = label;

    ui.empty.hidden = visible > 0;
    ui.empty.textContent = total
      ? (state.query ? "No videos match your search." : "Every video here is broken, and broken ones are hidden.")
      : "No video bookmarks found yet. Videos are recognised from video sites (YouTube, Vimeo, Twitch, …), a page " +
        "that says it's a video, a \"video\" tag you add, or a link straight to a video file. Use \"Check remaining\" " +
        "in the header to check more bookmarks.";
  }

  Packrat.registerView({
    id: "videos",
    label: "Videos",
    title: "Thumbnail cards of every video bookmark",
    stylesheet: "views/videos.css",
    // Removing the "video" tag takes a page back out; a link straight to a video file always stays.
    match: (b, ctx) => ctx.hasTag(b, "video", "videos") || isVideoFile(b.url),
    mount,
    render,
  });
})();
