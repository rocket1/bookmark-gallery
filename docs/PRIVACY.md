# Packrat — Privacy Policy

_Last updated: November 8, 2026_

Packrat is a browser extension for Firefox and Chrome that shows your
bookmarks as a visual gallery, with insights and clean-up tools. It is built so
that **your data never leaves your browser**. There is no account, no server, no
analytics and no tracking.

## What the extension reads

- **Your bookmarks** (titles, addresses, folders, dates added), through the
  browser's bookmarks API, to display, search, group and analyse them.
- **The web pages you have bookmarked.** To show a preview (title, description,
  image) and to tell whether a link still works, the extension requests each
  bookmarked page directly from that website — the same page you saved. These
  requests are sent **without your cookies and without a referrer**, so the site
  sees an anonymous visit, not a logged-in one. For Reddit post links it uses
  Reddit's official embed endpoint (`reddit.com/oembed`) instead of the page.
- **Preview images and site icons** (and, for image bookmarks, the first few kilobytes of the
  image to read its size) are loaded from the sites that host them, the same way
  any web page loads an image. The preview images in the list and on the cards in Media and Recipes
  are requested by the extension itself, also without your cookies or a referrer, and large ones are shrunk on
  your device to the size they're shown at; those copies are kept only in memory while Packrat is
  open. In the "Domains" layout, each site's icon comes from
  that site itself (the icon its page declares, or its `/favicon.ico`), never from a
  third-party icon service.

Pages are only requested when you scroll to a bookmark, open a view that needs it,
or start "Check remaining" yourself.

## What the extension stores

Everything is kept in the browser's own extension storage on your device:

- previews read from your bookmarked pages (title, description, image address,
  type of page, and recipe details for recipe pages);
- tags you give your bookmarks (typed yourself, or picked by the optional helper), and
  which automatic tags you removed;
- descriptions written by the optional local helper, if you used it;
- if you connect Reddit: your Reddit username, the sign-in token Reddit gives the extension,
  the Reddit app ID you entered, and the IDs of saved items already brought in (so ones you
  delete aren't added again);
- image sizes, so the Images view can lay out quickly;
- if you use the optional helper: the AI model and effort you picked for it, and how many tokens
  its answers used (per model and per task), so Insights can show them;
- counts of the requests the extension makes (how many, how much data and how long they took,
  by type, per day and for the busiest sites), so Insights can show its network use; "Reset"
  there clears them;
- your view preferences;
- a trash of bookmarks you removed through the extension, so they can be restored.

This data is not synced or uploaded anywhere. Uninstalling the extension deletes it.
"Refresh previews" and "Empty trash" clear parts of it at any time.

## Optional local helper

The extension's source code includes an optional helper program (`server/`) that people who
build from source can run on their own computer. It isn't part of the store versions. When
you open Insights (or Media › Videos, once a helper has run on your computer), the extension
checks whether a helper is running at `127.0.0.1` (this computer only). If none is, nothing else
happens.

If one is running and you press **Describe my bookmarks**, the extension sends that helper
counts of your bookmarks' tags (the automatic ones and the ones you or the helper added, up to
60) and sites. It doesn't send any addresses or titles.
The helper you run then sends those counts to Anthropic's API, using your own API key, to write
the description, so Anthropic's privacy terms apply to that request. The extension never sends
anything to the helper unless you press the button, and the developer receives nothing.

In a bookmark's details card, **Analyze with AI** sends that one bookmark's address, title,
description and tags to the helper, along with the names of the tags you've added across your
bookmarks (up to 300, with how many bookmarks have each, but no addresses), so it can reuse
them. The helper then reads that page itself (an anonymous request, like the extension's own
preview check) and sends the details and the page's text to Anthropic's API, which writes a
short analysis and picks tags. Nothing is sent until you press the button.

In Media › Videos, **Save** sends the helper the address of each video that plays inside a page
(YouTube, Vimeo and the like), since the browser can't download those. The helper runs yt-dlp, a
program you install yourself, which downloads the video from that site without your browser's
cookies; the extension then copies the file from the helper into the folder you chose, and the
helper deletes its copy. Nothing goes to Anthropic or the developer, and nothing is sent until you
press Save.

Once the helper has run, the extension shows a **Start helper** button when it isn't running. If
you've also installed the helper's launcher (part of the same source code), pressing it starts the
helper for you. This uses the optional "native messaging" permission, which the browser asks
you for the first time you press the button. The launcher runs on your computer.

The helper needs your own Anthropic API key. The first time you use an AI feature without one,
the extension asks for it. When you press **Save key**, the extension hands the key to the
launcher (native messaging, on your computer). The launcher checks it with Anthropic, by listing
the AI models the key can use, and saves it on your computer: in the macOS Keychain, or on Linux in
your system keyring (or, without one, a file only you can read). The extension itself doesn't store
the key. It only sees the key's last four characters afterwards, to show which one is saved. You can
change or remove the key in Insights › AI. The key is only ever sent to Anthropic, and the developer
receives nothing.

## Import & sync (optional)

**Reddit.** If you choose **Connect Reddit**, you sign in on Reddit's own page and allow
read-only access to your username and saved items (Reddit's `identity` and `history`
permissions). The extension never sees your password. When you press **Sync now** (or right
after connecting), it asks Reddit's official API for your saved posts and comments and adds
any new ones as bookmarks. These requests go straight from your browser to Reddit, carrying
only that sign-in token (no cookies). The token stays in the extension's storage on your
device; **Disconnect** deletes it and asks Reddit to revoke it. Reddit's privacy policy applies
to your Reddit account.

**Instagram and Facebook.** These services don't let other apps read your saved items, so
the extension doesn't connect to them at all. Instead you can choose a copy of your data that
you downloaded from Meta ("Download your information"). The file is read in your browser,
only its saved-items lists are used, and nothing from it is uploaded anywhere.

Imported items become ordinary bookmarks in Other Bookmarks › Packrat. Nothing is ever
changed, unsaved or posted on Reddit, Instagram or Facebook.

## What the extension changes

It only changes your bookmarks when you ask it to: removing duplicates or broken
links, deleting empty folders, reorganising with Smart cleanup, restoring from
its trash, or adding items with Import & sync. Every change can be undone.

If you press **Save** in Media › Images or Media › Videos, it downloads the image or video files
shown there from the sites they're on and saves them in your browser's download folder, under
Packrat/Images and Packrat/Videos (or another folder you name there, or wherever you choose each
time; in Chrome you can also pick any folder). Video files are downloaded by the browser itself,
like any download you start; videos that play inside a page need the optional helper (above).
Nothing is sent anywhere else; it remembers which ones it saved (their addresses, and where on
your computer each file went and its size) in its local storage, so they aren't saved twice and
Insights › Storage can show where they are.

## What is shared

Nothing. The developer receives no data of any kind. No data is sold, shared with
third parties, or used for advertising, profiling or any purpose other than the
features described above. The only network requests are the ones described in
"What the extension reads", and they go to the websites you bookmarked, plus the
local-only helper check described above, plus Reddit's API if you connect Reddit.

## Permissions

| Permission | Why |
|---|---|
| Bookmarks | Read your bookmarks to show them; change them only when you use a clean-up action. |
| Storage / unlimited storage | Keep the preview cache on your device. Large collections need more than the default 10 MB (Chrome). |
| Identity | Open Reddit's sign-in page in a window and receive the result, if you connect Reddit. Not used otherwise. |
| Native messaging (optional, asked for only if you press **Start helper**) | Ask the optional helper's launcher, a program on your own computer, to start the helper. Not used otherwise. |
| Downloads (optional, asked for only if you press **Save** in Media) | Save the image and video files shown in Media › Images and Media › Videos to your download folder (Packrat/Images and Packrat/Videos unless you pick another folder there, or have Packrat ask each time). In Chrome you can instead choose any folder; Packrat then writes the files there itself and doesn't need this permission. Not used otherwise. |
| Download bar (Chrome only, optional, asked for with Downloads) | Hide Chrome's download bubble while saving runs, so it doesn't pop up for every file. It's shown again as soon as saving ends. |
| Access to all websites | Bookmarks can point at any site, so the extension needs to be allowed to request any of them to read its preview and check whether it still works. |

## Changes and contact

If this policy changes, the new version will be published at this address with a
new date. Questions or concerns: open an issue at
<https://github.com/rocket1/bookmark-gallery/issues>.
