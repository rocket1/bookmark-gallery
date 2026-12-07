# View plugins

A view plugin adds its own tab to Packrat, showing the bookmarks it
picks out in whatever layout it likes. `recipes.js` is the reference example.

## Adding one

1. Create `pages/views/<name>.js` (and optionally `<name>.css`).
2. Add `<script src="views/<name>.js"></script>` to `pages/bookmarks.html`, after
   `bookmarks.js`. Views appear in the header's menu after Bookmarks and Media, in script
   order (`recipes.js` is the only one now). `placement: "tab"` puts one in the header as a
   button of its own instead, and `placement: "media"` makes it a tab on the Media page beside
   Images (Media › Videos, registered by `pages/media.js`, is one).
3. Reload the add-on.

```js
"use strict";
(() => {
  Packrat.registerView({
    id: "podcasts",                     // lowercase; also the tab's fetch-queue source
    label: "Podcasts",                  // name in the menu (or on the tab)
    title: "Every podcast bookmark",    // optional one-line description (menu hint / tab tooltip)
    placement: "menu",                  // optional: "menu" (default), "tab", or "media"
    stylesheet: "views/podcasts.css",   // optional, relative to pages/

    // Required: which bookmarks belong here. Any attribute works —
    // bookmark.{title,url,folderPath,folderDepth,dateAdded,parentId},
    // ctx.category(b), ctx.hostname(b.url), ctx.record(b), ctx.data(b).
    match: (bookmark, ctx) => ctx.hasTag(bookmark, "podcast", "podcasts"),

    // Optional: called once with the tab's empty <section>. Build controls here.
    mount(panel, ctx) { /* … */ },

    // Required: draw the view. Called when the tab is shown, and (throttled)
    // whenever a fetch finishes for a matching bookmark or bookmarks change.
    render(bookmarks, ctx) { /* … */ },

    // Optional: pull extra data out of every fetched page. Return a small
    // JSON-serialisable object, or null. Stored per bookmark; read it back
    // with ctx.data(bookmark).
    extract({ doc, url, jsonLd, meta }) { return null; },
    dataVersion: 1,                     // bump after changing extract()
  });
})();
```

## The `ctx` object

| | |
|---|---|
| `ctx.record(b)` | The fetched Open Graph record (`status`, `ogTitle`, `ogDescription`, `ogImage`, `ogSiteName`, `category`, …) or `null`. Read-only. |
| `ctx.data(b)` | What this view's `extract()` returned for the page, or `null`. |
| `ctx.ensureData(b)` | Queue a fetch if the bookmark is unchecked, or a re-fetch if it was checked before this `extract()` version. Call it for the bookmarks you show. |
| `ctx.isPending(b)` | True while its page is queued or loading. |
| `ctx.category(b)`, `ctx.hostname(url)` | The app's page-type guess (`"Video"`, `"Recipes"`, `"Images"`, … or `"Other"`; users see it as an automatic tag) and the hostname. |
| `ctx.hasTag(b, ...tags)` | True if the bookmark has any of these tags: automatic ones (`"recipes"` for the page type above, unless the person removed it) or ones the person or the AI added. Prefer it over `ctx.category` in `match()`, so a tag the person adds or removes moves a bookmark in or out of your view. |
| `ctx.plural(n, "thing")`, `ctx.formatDate(ts)` | Formatting helpers. |
| `ctx.isActive()`, `ctx.scheduleRender()` | Whether the tab is showing; ask for a throttled re-render. |
| `ctx.open(b)` | Open the bookmark in a new tab. Resolves `false` if the browser refused (e.g. `file:` URLs in Firefox). |
| `ctx.copy(text)`, `ctx.toast(message)` | Copy to the clipboard (resolves `true`/`false`; call it from a click) and show the app's toast. |
| `ctx.openDetails(bookmark, fromEl)` | Open the bookmark's details card (the one a list row opens); focus goes back to `fromEl` when it closes. |
| `ctx.addressLink(bookmark, className)`, `ctx.copyButton(bookmark)` | The bookmark's shortened address as a link that opens it (full address on hover), and a small icon that copies the full address. Both keep their clicks from reaching your card. |
| `ctx.getPref(name, fallback)`, `ctx.setPref(name, value)` | A setting of your view, saved with Packrat's prefs (per view id; JSON-serialisable values). |

## Rules

- **Page data is untrusted.** Put it in the DOM with `textContent` only, never
  `innerHTML`; accept only `http:`/`https:` URLs for images and links.
- To read HTML out of page data (JSON-LD fields often hold some), use
  `Packrat.parseHtml(html)`: an inert document (no scripts, no image loads), like the `doc`
  `extract()` gets. Not a bare `DOMParser`: Chrome logs an error on the extension's Errors
  page for every `onclick=`/`onerror=` attribute it parses, and `parseHtml` renames them first.
- Card images: `Packrat.loadThumbnail(img, src, boxWidth, boxHeight)` instead of setting
  `img.src`. It fetches the image (nearest the screen first) and, when it's much bigger than the
  box (CSS pixels; give the height for an `object-fit: cover` box), gives the `<img>` a copy shrunk
  off the page's thread: full-size photos decoded while scrolling made grids stutter. A host saying
  the image is gone fires the `<img>`'s `error` event, as a failed load would. Leave its
  `{ dropIfRemoved }` option off: it skips the download for an `<img>` that has left the page,
  which only suits elements that are thrown away (list rows), not cards you put back.
- `extract()` runs on *every* fetched page, so keep it fast and return `null` for
  pages that aren't yours. Keep results small — they're stored with each bookmark.
- Fetches you trigger only run while your tab is on screen, max one per host.
- With 30k+ bookmarks, `match()` runs over all of them on each render: keep it
  cheap, and render large results a page at a time.
