# Publishing Packrat

Everything needed to put a release on addons.mozilla.org (AMO) and the Chrome Web
Store (also used by Brave and Opera; Edge Add-ons takes the same Chrome zip).

## Making a release

1. Bump `version` in **both** `manifest.json` and `manifest.chrome.json` (the
   package step refuses to run if they differ).
2. `npm run package` — builds `dist/firefox` and `dist/chrome` (only
   `background.js`, `pages/`, `icons/` and that browser's manifest), lints the
   Firefox build with web-ext, and writes:
   - `artifacts/packrat-firefox-<version>.zip`
   - `artifacts/packrat-chrome-<version>.zip`
3. Commit, tag (`git tag v<version> && git push --tags`), and upload each zip to its
   store. Optionally attach both to a GitHub Release.

Expected lint result: 0 errors, 1 warning about Firefox for **Android** — the
extension doesn't support Android (Firefox for Android has no bookmarks API), so
leave Android unticked on AMO.

The add-on ID `bookmark-gallery@rocket1.github.io` (in `manifest.json`) is permanent
once uploaded to AMO — never change it after the first submission.

## Store listing text

**Name:** Packrat

**Summary** (Chrome ≤ 132 characters, AMO ≤ 250):

> See every bookmark as a visual gallery with previews, recipe cards and insights — and clean out duplicates and dead links.

**Description:**

> Packrat turns your bookmarks into something you can actually browse.
>
> **Bookmarks** — every bookmark in one fast list with the page's title, description
> and preview image. Search, filter by tags, sort by date or title, or group
> by website (with each site's icon) or by your own folders. Hover a bookmark and
> click "info" for a details card: preview image, description, folder, date added,
> link status and tags. Every bookmark gets automatic tags for its type of page
> (recipes, articles, video, shopping, code…), and you can add your own. Handles
> collections of 30,000+ bookmarks.
>
> **Views** — the same collection, shown for what it is:
> • Media — a masonry wall of every image you've saved, and your saved videos as thumbnail
>   cards. Save them all to your computer in one go.
> • Recipes — your saved recipes as recipe cards with photo, time, rating and
>   servings; open one for the ingredients and step-by-step method.
> Saved PDFs and files on your computer are one click away in the tag filter.
>
> **Insights** — how many bookmarks you have and since when, what you saved each
> year, which links have died (and how link rot grows with age), why links fail,
> your biggest folders, and when you tend to bookmark — plus Packrat's own network
> use: requests, data, response times and the busiest and slowest sites.
>
> **Clean up** — find duplicates (ignoring http/https, www, tracking parameters),
> broken links and empty folders, or let Smart cleanup file loose bookmarks into
> folders by type of page. Everything removed goes to a trash and can be restored to
> its original folder and position; every Smart cleanup move can be undone.
>
> **Themes** — eleven color schemes, dark and light, or follow your system setting.
>
> **Private by design** — no account, no server, no analytics. Previews are read
> straight from the sites you bookmarked (without your cookies) and stored only
> on your device.
>
> **Import & sync** — bring your Reddit saved posts in as bookmarks (sign in with
> Reddit; sync again any time), or import the saved items from an Instagram or
> Facebook data download. Everything lands in one Packrat folder.
>
> **Optional AI descriptions** — if you run the open-source Packrat helper
> on your own computer with your own Anthropic API key, a button can describe your
> collection, or analyze a single bookmark and give it tags. Nothing is sent unless you press it, and the
> extension works fully without the helper.
>
> Open source: https://github.com/rocket1/bookmark-gallery

**Category:** AMO — *Bookmarks*. Chrome — *Productivity › Tools* (or *Workflow & Planning*).

**Tags / keywords:** bookmarks, bookmark manager, gallery, recipes, duplicates,
broken links, organizer

**Homepage:** https://github.com/rocket1/bookmark-gallery

**Support:** https://github.com/rocket1/bookmark-gallery/issues

**Privacy policy URL:** https://github.com/rocket1/bookmark-gallery/blob/main/docs/PRIVACY.md

## Store images

Ready in `docs/store-assets/` (made from a fictional demo collection with original
illustrations, so no real bookmarks or third-party photos appear; the site icons are
the sites' own favicons):

- **Screenshots**, 1280×800 (Chrome takes up to 5; AMO takes any number):
  `1-bookmarks`, `2-domains-light-theme`, `3-recipes`, `4-recipe-card`, `5-images`,
  `6-videos`, `7-insights`, `8-clean-up`. Suggested five for Chrome: 1, 3, 5, 7, 8.
- **Chrome small promo tile**, 440×280: `promo-tile-440x280.png`.
- Icons are already in the package (`icons/png/logo-128.png` is the store icon).

## Chrome Web Store — privacy practices tab

**Single purpose:**

> Lets the user browse, analyse and tidy up their own bookmarks in a visual gallery.

**Permission justifications:**

- **bookmarks** — The extension's whole purpose is showing the user's bookmarks. It
  reads them to display, search and analyse them, and changes them only when the
  user runs a clean-up action (remove duplicates/broken links, delete empty folders,
  reorganise, restore from trash).
- **storage** — Caches each bookmark's preview (title, description, image address)
  and the user's view settings and trash on the device, so pages aren't re-fetched
  on every visit.
- **identity** — Only for the optional "Connect Reddit" feature: opens Reddit's own sign-in
  page with `identity.launchWebAuthFlow` and receives the OAuth result, so the user never
  types a Reddit password into the extension.
- **downloads** (optional, requested at runtime) — Only for the Save buttons in Media › Images and
  Media › Videos: saves the image and video files the user's bookmarks point to into their download
  folder (Packrat/Images, Packrat/Videos). Requested when the user first presses one; nothing else uses it.
- **downloads.ui** (Chrome only, optional, requested with downloads) — Hides Chrome's download
  bubble while saving runs (`downloads.setUiOptions`), so it doesn't open for every
  file; it's turned back on when the run ends, is stopped, or the page closes.
- **nativeMessaging** (optional, requested at runtime) — Only for the optional local helper:
  the extension asks the user's own launcher program (`server/launcher/` in the repository, which
  the user installs themselves) to start the helper on their computer, and to save the user's own
  Anthropic API key there when they paste it into Packrat (the launcher keeps it in the system
  keychain; the extension doesn't store it). It's requested only when the user presses "Start
  helper" or "Save key", which only appear once they've run the helper. The messages are
  `{ "type": "start" }`, `{ "type": "set-key", "key": … }` and `{ "type": "remove-key" }`.
- **unlimitedStorage** — The preview cache for a large collection (tens of thousands
  of bookmarks) exceeds the default 10 MB quota.
- **Host permission `<all_urls>`** — Bookmarks can point to any website. The extension
  requests each bookmarked page (without cookies) to read its Open Graph preview and
  recipe data and to detect broken links, and loads each site's own icon. It also
  checks for the user's optional local helper at `http://127.0.0.1:41777` (on their
  own computer). No content is injected into any site.

**Remote code:** No — all code ships in the package; nothing is loaded from elsewhere.

**Data usage** — a judgment call worth reading Chrome's current wording for. Nothing
leaves the device, but the extension *handles* browsing data, so the conservative
answer is to tick **Web history** (bookmarked addresses) and **Website content**
(page previews), then certify all three statements: not sold to third parties,
not used for purposes unrelated to the single purpose, not used for
creditworthiness or lending. The optional local helper doesn't change this: the
extension only sends to it (on the user's own machine) when the user presses a
button, and the helper calls Anthropic with the user's own key; the developer
receives nothing.
The optional Reddit sync stores a Reddit OAuth token on the device and uses it only to read
the user's own saved items from Reddit's API, so tick **Authentication information** as well
(handled, never transmitted to the developer). Instagram/Facebook import reads a file the user
picks; nothing from it leaves the device.

## AMO — submission notes

**Data collection** (`data_collection_permissions: none` in the manifest): the
extension transmits nothing to the developer or third parties. Its only requests go
to the sites the user bookmarked.

**Notes to reviewer:**

> No build step and no minified or bundled code — the uploaded files are the source
> (repository: https://github.com/rocket1/bookmark-gallery). `<all_urls>` is used by
> fetch() from the extension page to read each bookmarked page's Open Graph tags
> (credentials: "omit", referrerPolicy: "no-referrer") and to read image headers for
> the Images view. Page HTML is parsed with DOMParser and only extracted text is
> inserted, via textContent. No content scripts.
>
> The extension also sends a GET to `http://127.0.0.1:41777/v1/health` when Insights
> or a bookmark's info card opens. That is an optional helper server the user can run
> on their own computer (`server/` in the repository; not part of this package). If it
> isn't running, nothing else happens. If it is, the "Describe my bookmarks" and
> "Analyze with AI" buttons POST to it, only when pressed. The first sends aggregate
> tag and site counts; the second sends one bookmark's address, title,
> description and tags, plus the names of up to 300 tags used in the
> collection (no addresses). Tags it returns are stored in storage.local. The responses are shown as plain text via textContent.
> "Stop helper" POSTs an empty request that makes the helper quit. Nothing goes to the developer.
>
> The optional `nativeMessaging` permission is requested only when the user presses "Start helper"
> or "Save key" (shown only once they've run that helper themselves). It sends `{ "type": "start" }`
> to a native host the user installs from the repository (`server/launcher/`), which starts the
> helper. "Save key" sends the Anthropic API key the user pasted (`{ "type": "set-key", "key": … }`)
> to the same host, which checks it with Anthropic and saves it in the OS keychain; the extension
> never stores the key. "Remove key" sends `{ "type": "remove-key" }`.
>
> "Import & sync" (optional): "Connect Reddit" uses identity.launchWebAuthFlow with Reddit's
> OAuth (scopes identity + history; the user registers their own Reddit "installed app" and
> enters its client ID), then reads /user/<name>/saved from oauth.reddit.com and creates
> bookmarks. The refresh token is kept in storage.local and revoked on Disconnect. The
> Instagram/Facebook import parses a user-selected "Download your information" file (.zip read
> in place with File.slice + DecompressionStream, or .json) locally; nothing is uploaded.

**Support for Firefox for Android:** none (no bookmarks API there) — leave it unticked.

## Distributing outside the stores

- **Firefox:** submit as *self-distributed* ("On your own") on AMO to get a signed
  `.xpi`, then attach it to a GitHub Release. Unsigned add-ons can't be installed
  permanently in release Firefox.
- **Chrome:** users can load `dist/chrome` with "Load unpacked" (Developer mode),
  but Chrome shows a warning at every start; the Web Store is the real route.

## Third-party views

Store rules (Manifest V3, and AMO's policies) forbid loading code that isn't in
the package, so view plugins can't be installed separately. New views are
contributed as pull requests to `pages/views/` (see `pages/views/README.md`) and
ship in the next release.
