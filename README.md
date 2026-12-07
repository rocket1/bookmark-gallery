# Packrat — bookmark browser for Firefox and Chrome

Reads every bookmark in your browser (all folders) and shows them
as a virtual scrolling list enriched with Open Graph data (title,
description, image) pulled from each page. Results are cached in
`browser.storage.local` so re-opening the page is instant instead of
re-fetching everything. It can also find duplicate and broken bookmarks and
remove them, with undo.

## Load it in Firefox (temporary install, for testing)

1. Unzip this folder somewhere on your computer.
2. Open Firefox and go to `about:debugging#/runtime/this-firefox`.
3. Click **"Load Temporary Add-on…"**.
4. Select the `manifest.json` file inside the unzipped folder.
5. Click the extension's toolbar icon (pin it via the puzzle-piece
   "Extensions" menu if you don't see it) to open the Packrat tab.

Already loaded it before? Find it in the `about:debugging` list and click
**Reload** instead of removing and re-adding it.

Note: temporary add-ons are removed when Firefox restarts. To keep it
installed permanently you'd need to sign it through Mozilla's Add-on
Developer Hub.

## Load it in Chrome (or Brave, Edge, …)

The same code runs in Chrome; only the manifest differs (Chrome needs Manifest V3
and PNG icons), so Chrome loads an assembled copy from `dist/chrome`.

1. In this folder run `npm run chrome` (needs Node). It builds `dist/chrome` and
   keeps rebuilding it whenever you edit a file; `npm run build:chrome` builds once.
2. Open `chrome://extensions`, turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the `dist/chrome` folder.
4. Pin it from the puzzle-piece menu and click it to open the gallery.

After changes: let the build run (or run `npm run build:chrome`), click the
**↻ reload** icon on the extension's card, then refresh the gallery tab. Unlike
Firefox, an unpacked extension stays installed across Chrome restarts.

Each browser keeps its own cache, preferences and trash. Chrome has no bookmark
separators, so the separator repair never appears there.

## Working on it with Claude Code

The folder includes a `CLAUDE.md` describing the architecture, so you can just:

```
cd bookmark-gallery
claude
```

and ask for changes. To live-reload in Firefox while you edit (needs Node):

```
npm start
```

That runs Firefox with your real profile (`default-release`) so your actual
bookmarks show up; quit your normal Firefox first. `npx web-ext run` uses a
throwaway empty profile instead.

## What's in it

### Bookmarks

- A **virtualized list**: only the rows currently on screen are built as
  DOM elements, so it stays fast even with thousands of bookmarks.
- **Search** by title, URL or tag, and a **tag filter**: tick one or more tags and
  only bookmarks with all of them are shown (or switch "all" to "some" to show ones
  with any of them); a find box narrows long tag lists. It combines with the search box.
- **Sort** by bookmark order, newest/oldest first, title, domain (then title), or failed links first.
- **Clear** resets the search and tags in one click; while either is active, the
  search box shows how many bookmarks match ("12 of 6,581").
- **Three layouts** (List · Domains · Folders):
  - **List** — every bookmark, sortable.
  - **Domains** — one row per website (e.g. `youtube.com — 42 bookmarks`);
    click to expand.
  - **Folders** — exactly as in Firefox: loose bookmarks and nested folders in
    Firefox's own order, indented, with empty folders marked. Searching shows
    matches inside their folders.
  In the grouped layouts one button expands every group, or collapses them all
  once any is open. The layout, open
  groups/folders, and sort order are remembered between sessions.
- Each row shows a thumbnail, title, site name, and description pulled
  from the page's Open Graph tags, and a status pill while it isn't loaded yet
  (Queued / Loading / Failed / N/A). Clicking a row opens the site. Hovering it shows
  three icons on the right: **?** opens a details card, ↻ re-fetches just that one
  row, and the trash can removes the bookmark (undoable — see Clean up). The details
  card shows the preview image, description, address, folder, date added, link status,
  tags, and — if the local helper is running — an AI analysis. It has the same re-fetch
  and trash buttons.
- **Tags**: a bookmark can have several. Some are automatic: the type of page
  (recipes, articles, video, images, music, social media, shopping, code, reference,
  forum, blog; see "How automatic tags work") and the kind of file (pdf, local file);
  they're drawn in grey. Add your own in the details card (type one, or pick a tag
  you already use), or let "Analyze with AI" pick them; analyzing again replaces the AI's
  earlier picks but never a tag you typed. × removes any tag, automatic ones included,
  and the AI won't add a removed tag back. Click a tag to see every
  bookmark that has it. They're Packrat's own: browsers don't let extensions use
  Firefox's bookmark tags.
- **"Refresh previews"** (click twice to confirm) forgets every saved preview and
  re-fetches each one as its row scrolls into view.

### Insights

Headline numbers along the top — bookmarks and websites, your own folders,
duplicate copies, dead links (of those checked), when you started bookmarking
(and how many a month), and your busiest day — then:

- **Bookmarks added per year** (per month if everything is recent).
- **Dead links by year bookmarked** — link rot: of the bookmarks checked from
  each year, how many are gone (404/410, or the site no longer exists).
- **Why links fail** — every failed check grouped by reason.
- **Biggest folders** — the ten folders holding the most bookmarks.
- **When you bookmark** — a day-of-week × hour-of-day heatmap.

Every block on the page is a widget: hover one for a handle to drag it somewhere else (or
focus the handle and use the arrow keys) and a × to close it. The ⚙ button at the top lists
them all with a checkbox, to turn closed ones back on or reset the layout. The layout is
remembered.

Hover (or tab to) any bar or cell for its exact value; every chart also has a
"Show as table" view. **Top tags** counts the bookmarks with each of the 15 most
used tags. Plus two pie charts, each with a legend and a table of the top 10 entries
with counts and percentages:

1. **By domain** — always complete, since domain comes straight from the
   URL and doesn't need a page fetch.
2. **Active vs. broken links** — based on what's actually been checked so
   far (Active / Broken / Not checkable / Unchecked).

**Network use**, at the bottom, counts every request Packrat itself makes: how many, how much
data and how long they took (headline numbers), by type (page checks, image size checks, images
shown, Reddit sync, the local helper), how they ended (OK, not found, rate limited, timed out,
unreachable, …), per day for the last 30 days, and the busiest and slowest sites. It's counted
on your device from the first time you run this version, and **Reset** starts again from zero.
Images the browser loads for thumbnails and image cards are counted and timed, but most sites
don't reveal their size, and failed ones aren't seen.

**Storage** shows what Packrat keeps on your computer and where. **In your browser**: the size
of the extension's own storage, where it is inside your browser profile folder, and what takes
the room (page previews, image sizes, tags, AI analyses, trash, …). **Saved to disk**: the images
and videos Media has saved, by folder, with their total size; **Show** opens a folder in Finder
(or your file manager). Sizes are as saved, so files you move or delete later are still counted.

Because checking every bookmark could mean hundreds of network requests,
Insights only reflects bookmarks that have been fetched already (from
scrolling through the Bookmarks list, or previous sessions). The header shows progress on
every tab ("Checked 5,832 of 30,300") with a single button: **"Check
remaining"** fetches the rest, then becomes **"Pause"** / **"Resume"**, and
the check keeps running while you use the other tabs. It uses the same host-throttled,
rate-limit aware queue as the list view, so it's safe to run on a large
collection, just possibly slow.

### The menu

Everything else lives in one menu at the right of the header, whose button shows
what you're looking at: **Bookmarks** (the list above, the default; clicking the
logo always comes back here), **Media** and **Recipes**, then **Insights**,
**Clean up** and **Import & sync**, then the **Theme** and **Text size** pickers. Arrow
keys move through it, Esc closes it.

- **Themes**: seven dark (Midnight, Ocean, Forest, Plum, Ember, Mocha, High contrast),
  four light (Daylight, Paper, Mint, Rose), or **Match system** to follow your OS
  setting. Charts recolor with the theme, and the choice is remembered.

- **PDFs and local files** have automatic tags, so they're in the tag filter: `pdf` is
  every address ending in `.pdf` (plus arXiv PDF links), and `local file` every bookmark
  to a file or folder on your computer (`file://`). Neither is ever downloaded. Firefox doesn't let
  add-ons open local files, so clicking one copies its address for you to paste into
  the address bar (Chrome opens them if "Allow access to file URLs" is on).

#### Media

Your image and video bookmarks, as two tabs: **Images** and **Videos**. Each has a
**Save** button that saves the files to your computer, by default into your download
folder under `Packrat/Images` and `Packrat/Videos`. Its ⚙ changes that folder (one
setting for both tabs), can have the browser ask where to save each file instead, and
in Chrome can pick any folder on your disk. ⚙ also has **Hide broken**. Files already
saved aren't saved again.

##### Images

A masonry (multi-column, variable height) grid of every bookmark detected as
an image: direct image links (`.jpg`, `.png`, `.gif`, `.webp`, …), known image
hosts (Imgur, Flickr, Unsplash, Pexels, Giphy, Tenor, 500px, Pixabay, …), and
pages whose `og:type` is an image (using their `og:image`). They also get the
automatic tag `images` on the Bookmarks tab.

Before a card appears, only the first few KB of each image are downloaded to read
its exact dimensions, so every card goes straight in at its final size, pulses
while the image loads, and never shifts the layout. Sizes are cached, so reopening
the tab lays out instantly. Images that are missing, aren't really images, or fail
to load show as a broken-image card with the reason (404, Removed, …). Click an
image for a full-window slideshow (← / → for the others).

##### Videos

A card grid of bookmarks on video sites (YouTube, Vimeo, Twitch, …), pages that say
they're a video, and links straight to video files. Thumbnails come from each page's
preview image, read only for the cards you scroll to. **Save** downloads video files
directly (a link to a file, or a page that names its video file). Videos that play
inside a page, like YouTube's, have no file to download: those are saved by the
optional local helper with [yt-dlp](https://github.com/yt-dlp/yt-dlp) installed (see
[server/README.md](server/README.md)).

#### Recipes (a view plugin)

Every recipe bookmark as a recipe card: photo, total time, rating, servings,
ingredient count, calories, cuisine and course. Click a card for the full recipe
sheet (prep/cook/total time, a tickable ingredient list with a Copy button, and
numbered steps you can click off as you cook). Search covers titles and
ingredients; filter by course, cuisine, or "ready in 30 min / 1 hour"; sort by
quickest, top rated, newest or A–Z.

The details come from the schema.org Recipe data most recipe sites publish
(JSON-LD, or microdata on older sites). Bookmarks that look like recipes but have
no such data get a simpler card that opens the original page. Recipes checked
before this tab existed are re-fetched once, the first time you open it.

This tab is a **view plugin** — see [pages/views/README.md](pages/views/README.md)
to add your own (by type of page, domain, folder, or anything on the page).

### Import & sync

In the menu, **Import & sync** brings saved items from other apps in as ordinary
bookmarks, in Other Bookmarks › Packrat:

- **Reddit** — connect once (you register a free Reddit "installed app" and paste its
  client ID; the page shows the redirect address to use), then **Sync now** adds any
  newly saved posts and comments. Reddit lists your newest 1,000 saved items.
- **Instagram / Facebook** — their APIs don't offer saved items, so request a JSON copy
  under Accounts Center › Download your information and choose the `.zip` (or `.json`)
  here. It's read on your computer only.

It only ever adds: deleting one of these bookmarks changes nothing in the other app,
and a deleted Reddit item isn't added back on the next sync. Each import has Undo.

### Clean up

- **Smart cleanup**: files bookmarks into Other Bookmarks › Smart Cleanup › one folder
  per type of page, named after the automatic tag (Recipes, Video, Code, …), with
  anything that has none (or whose one you removed) going to *Untagged*. Folders made
  by earlier versions (News & Articles, Code & Dev, Uncategorized, …) keep being used.
  By default only **loose** bookmarks move (the unfiled ones in
  Bookmarks Menu, Other Bookmarks and Mobile) — your own folders and the toolbar
  stay as they are; an "Everything" option also empties your folders (with a
  warning). A preview shows how many go where, and how many types are
  guesses because the page hasn't been checked yet. Every move is recorded in
  Recently removed; **Move all back** (or Undo) returns each bookmark to its
  exact folder and position.

- **Duplicates**: bookmarks pointing at the same page, ignoring `http` vs
  `https`, `www.`, trailing slashes, tracking parameters (`utm_*`, `fbclid`, …)
  and `#anchors`. Each group shows every copy with its folder and date added.
  By default the copy filed in one of your own folders is kept over a loose one
  (then the oldest); pick another with the radio button. If removing everything
  would leave any folder empty, the summary names those folders first. Remove
  one group's extras, or all of them at once.
- **Broken links**: bookmarks that failed to load, with a plain-English reason.
  404/410 and unreachable domains are marked as likely dead; "Select likely
  dead" ticks only those, since 403/429/timeouts often mean the site just
  blocks automated requests. ↻ re-checks a link before you decide.
- **Empty folders**: every folder with no bookmarks in it (including ones that
  only hold other empty folders or separator lines), with how many of its
  bookmarks are in Recently removed (from any batch) and a button to put them
  back. **Delete** removes one; **Delete all empty folders** (two clicks)
  removes them all — both go to Recently removed and can be restored to the
  exact same place. Built-in folders (Menu, Toolbar, Other, Mobile) are never touched.
- **Recently removed**: every removal is saved here *before* the bookmark is
  deleted from Firefox, so it can be restored into its original folder and
  position — even after closing the browser. A toast offers **Undo**
  (or Ctrl/Cmd+Z) right after each removal. If a folder was deleted in the
  meantime, it's recreated with the same name in the same place (whole branches
  too). Restored bookmarks get a new "date added", and Firefox tags/keywords
  aren't kept — extensions can't set or read those.
- **Big clean-ups** show progress, speed and time left, and can be cancelled.
  Firefox has no "remove many" call, so each bookmark is a separate database
  write; the batch size tunes itself to what your Firefox handles fastest.
  Pausing Firefox Sync during a very large clean-up can speed it up.

Bulk removals and "Empty trash" need a second click within 4 seconds to confirm.
Folders are never removed — only individual bookmarks.

Extra safety net: Firefox keeps its own daily bookmark backups
(Bookmarks → Manage Bookmarks → Import and Backup → Restore).

### Tab isolation

Fetches are tagged by the tab that requested them and only run while that tab is
on screen; switching back resumes where that tab left off. The one exception is
the "Check remaining" pass, which runs in the background on any tab —
but rows you're looking at always go first, with one request slot kept free for them.

## How automatic tags work

There's no reliable universal "type of page" field on the web, so the automatic tag is a
best-effort guess, checked in order of how trustworthy the signal is:

1. **Structured data (JSON-LD)** on the page — e.g. `schema.org/Recipe`,
   `NewsArticle`, or `Product` markup, when a site includes it.
2. **Open Graph type** (`og:type`) — e.g. `video`, `article`, `product`,
   `profile`.
3. **Known domains** — YouTube/Vimeo → video, Reddit/Stack Overflow →
   forum, Amazon/Etsy → shopping, GitHub → code, Wikipedia →
   reference, major news outlets → articles, and so on.
4. **Keyword hints** in the title/description — e.g. "recipe",
   "ingredients", "prep time" → recipes, catching recipe blogs that don't
   use structured data.
5. Anything that matches nothing gets no automatic tag.

Bookmarks that haven't been fetched yet still get a lighter guess from
just their domain and title (rules 3–4 above), so the tag filter and
chart are useful immediately — accuracy just improves once a bookmark has
actually been checked.

## Why some previews fail

Some sites show automated requests a bot check ("Prove your humanity", Cloudflare's
"Just a moment…") instead of the page. Those are reported as blocked rather than
shown as the bookmark's title. Reddit posts are handled specially: their title and
author come from Reddit's official embed (oEmbed) service, which isn't blocked.


A row shows "Preview unavailable" if the site takes too long to respond
(8s timeout), returns a non-200 status, or blocks automated requests.
`HTTP 429` means the site rate-limited the request — the extension
automatically retries twice with a short backoff before giving up, and
never runs more than one request to the same domain at a time to avoid
triggering this in the first place.

## Ideas for next steps

- Re-sort "Failed first" live as checks finish.
- Export / import the preview cache and trash.

## Optional: AI descriptions and tags (local helper)

`server/` holds a small local Node server you can run yourself with your own
Anthropic API key. The first time you use an AI feature, Packrat asks for the key and the
helper's launcher keeps it in your Keychain (Packrat doesn't store it). When the helper is
running, Packrat detects it and adds two buttons:
**"Describe my bookmarks"** in Insights (sends only tag and site counts —
no addresses or titles) and **"Analyze with AI"** on a bookmark's details card
(sends that one bookmark's address, title, description and tags, plus
the names of the tags you've added). The analysis is a summary, what kind of page it is
and who it's for, key points, and topic tags, which are added to the bookmark (remove any
you don't want; it won't add those back). Nothing is
sent until you press one. The **AI** widget in Insights picks the model and effort the helper
uses (from the models your API key can use) and adds up the tokens each request used, by
model and by task. Without the helper those buttons simply don't appear.
It isn't part of the store builds; setup is in [server/README.md](server/README.md).

## Contributing a view

Views (like Recipes) are plugins in `pages/views/`. To add one — articles,
podcasts, anything you can pick out by type of page, site, folder or page data —
follow [pages/views/README.md](pages/views/README.md) and open a pull request.
Browser stores don't allow extensions to load code from outside the package, so
new views ship with the next release rather than as separate downloads.

## Building and publishing

- `npm run build` — assembles `dist/firefox` and `dist/chrome`.
- `npm run package` — the same, plus a web-ext lint of the Firefox build and
  store-ready zips in `artifacts/`.

Release steps, store listing text, permission justifications and the review
notes for both stores are in [docs/PUBLISHING.md](docs/PUBLISHING.md).

## Privacy

No account, no server, no analytics: bookmarks and previews stay on your device,
and the only network requests go to the sites you bookmarked — plus, only if you
use them, Reddit (Import & sync) and the optional helper on your own computer. Full policy:
[docs/PRIVACY.md](docs/PRIVACY.md).

## License

[MIT](LICENSE)
