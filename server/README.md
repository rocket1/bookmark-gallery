# Packrat helper

An optional local Node server. When it's running, the extension detects it and turns on features
that need it. Nothing runs until you press a button.

- **Insights › "Your collection, described"** (`describe-collection`): sends aggregate tag and
  site counts (no URLs or titles). Claude writes a short paragraph about the collection.
- **Bookmark card › "Analyze with AI"** (`analyze-site`): sends one bookmark's address, title,
  description and tags (its automatic page-type ones apart from the added ones), plus the names
  (and counts) of the 300 most-used added tags in the collection, no addresses. The helper reads
  the page itself (`lib/read-page.js`) and Claude answers in a fixed JSON shape: summary, kind,
  audience, author/date when stated, key points, and topic tags, reusing existing ones where they
  fit. The extension adds the tags to the bookmark, replacing the ones the AI picked last time
  (tags you typed always stay). The page is fetched without your cookies, so it's often a sign-in
  or cookie screen: short ones are treated as unreadable, and Claude flags longer ones
  (`content_visible`). Either way the analysis is then based on the saved details, with no key
  points. If the page can't be read, the analysis uses the saved details alone.
- **Insights › AI** (`ai-info`): sends nothing. The helper lists the models your API key can
  use (with the effort levels each takes) so you can pick one; listing them uses no tokens.
  `analyze-site` and `describe-collection` then use the picked model and effort, sent as the
  `X-Packrat-Model` and `X-Packrat-Effort` headers (defaults: `BG_MODEL`, `BG_EFFORT` in
  `.env`), and every AI answer includes its token `usage`, which the extension adds up.
- **Insights › "Stop helper"** (`shutdown`): sends nothing. The helper answers, then quits,
  however it was started.

The extension works the same without it. The helper isn't part of the store builds.

## Run it

```sh
cd server
npm install
cp .env.example .env        # then put your key in ANTHROPIC_API_KEY
npm start                   # or `npm run dev` to restart on file changes
```

It listens on `http://127.0.0.1:41777` (localhost only). Open the gallery's Insights tab and the
card appears. The extension checks for the helper each time you open Insights, at most every 15s.

Needs Node 22.9+ (for `--env-file-if-exists`). The key is an Anthropic **API** key from the Claude Console. A claude.ai
subscription doesn't include API access.

## Start it from the extension (optional)

Once the helper has run, Packrat shows a **Start helper** button where its features go
(Insights, and a bookmark's info card) whenever it isn't running. To make that button work,
register the launcher once, from the Packrat folder:

```sh
npm run helper:launcher                          # Firefox + this repo's unpacked Chrome build
npm run helper:launcher -- --chrome-id <id>      # also another Chrome copy, e.g. the store one
npm run helper:launcher -- --uninstall           # remove it
```

Then reload Packrat and press **Start helper**. The first time, the browser asks to let Packrat
"exchange messages with programs other than Firefox" or "communicate with cooperating native
applications" (Chrome). That's the optional `nativeMessaging` permission, and the browser only asks
when you press the button.

How it works: browsers only start programs listed in a manifest file in their own folder
(`~/Library/Application Support/Mozilla/NativeMessagingHosts/` and `…/Google/Chrome/NativeMessagingHosts/`
on macOS; `~/.mozilla/native-messaging-hosts/` and `~/.config/google-chrome/NativeMessagingHosts/` on
Linux). `launcher/install.js` writes those files. They point at `launcher/host.sh`, which runs
`launcher/host.js` with the Node you installed it with, since the browser starts it with a bare `PATH`.
The launcher starts the helper in the background, waits for `/v1/health`, answers, and exits.
The helper logs to `server/helper.log` and quits when you press **Stop helper** in Insights, or after
30 minutes without requests (set
`BG_IDLE_MINUTES` in `.env` to change that, or 0 for never). `npm start` never quits on its own
unless `.env` sets it.

- Firefox allows the add-on ID from `manifest.json`. Chrome needs exact extension IDs: the script
  works out the unpacked build's ID from the `dist/chrome` path (Chrome derives it the same way)
  and keeps IDs added by earlier runs. If Packrat says the launcher isn't set up for your copy, its
  message includes the `--chrome-id` command to run.
- Re-run it after moving the repo or switching Node versions (the Node path is written into `host.sh`).
- macOS and Linux only. Windows registers native hosts in the registry, which this doesn't do.

## API

| Request | Answer |
|---|---|
| `GET /v1/health` | `{ app: "packrat-helper", version, tasks: [...] }`. The extension's detection probe. |
| `POST /v1/tasks/<name>` (JSON body) | The task's JSON result, or `{ error: { message } }` with a 4xx/5xx status. |

```sh
curl -s localhost:41777/v1/health
curl -s localhost:41777/v1/tasks/describe-collection -H 'Content-Type: application/json' \
  -d '{"bookmarkCount":3,"checkedCount":3,"untaggedCount":0,"tags":[["recipes",2],["sous vide",2],["music",1]],"domains":[["seriouseats.com",2]]}'
```

## Adding middleware and tasks

`index.js` wires everything up:

```js
const app = createApp({ version })
  .use(logger())                    // runs on every request, in order
  .use(localOnly({ port: PORT }))   // Host/Origin checks (keep this early)
  .use(jsonBody())                  // ctx.body = parsed JSON
  .use(claude())                    // ctx.ai.ask({ system, prompt }) → { text, model }
                                    // …or ask({ …, schema }) → { data, model } (structured outputs)
  .task("describe-collection", describeCollection);
```

A middleware is `async (ctx, next) => { …; await next(); … }`. Put things on `ctx` (like `ctx.ai`)
or `ctx.state` for later middleware and tasks. Throw `new HttpError(status, message)` to answer with
an error. The message is shown to the user.

A task is `async (input, ctx) => result`. It doesn't have to use AI. To add one:

1. Write `tasks/<name>.js` and register it with `.task("<name>", fn)`.
2. It shows up in `/v1/health`'s `tasks`. In the extension, gate the UI on that list (see
   `helperHasTask()` in `pages/bookmarks.js`) so older helpers don't show a broken button.

## Security

The helper spends your API credits, so `middleware/security.js` only accepts:

- requests whose `Host` is `127.0.0.1`/`localhost` on its port (blocks DNS rebinding);
- requests from extension pages (`moz-extension://` / `chrome-extension://`). Web pages always send
  their own `Origin`, so they're refused. Set `BG_ALLOWED_ORIGINS` to pin it to your exact installs.
- requests with no `Origin` (local tools such as curl).

The launcher has no port: the browser talks to it over stdin/stdout, and only the extension IDs in
its manifest may start it. All it can do is start this helper.
