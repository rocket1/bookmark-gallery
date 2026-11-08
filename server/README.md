# Bookmark Gallery helper

An optional local Node server. When it's running, the extension detects it and turns on features
that need it. Nothing runs until you press a button.

- **Insights › "Your collection, described"** (`describe-collection`): sends aggregate category and
  site counts (no URLs or titles). Claude writes a short paragraph about the collection.
- **Bookmark card › "Describe with AI"** (`describe-site`): sends one bookmark's address, title,
  description and category. The helper reads the page itself (`lib/read-page.js`) and Claude
  describes it. If the page can't be read, the description uses the saved details alone.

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

## API

| Request | Answer |
|---|---|
| `GET /v1/health` | `{ app: "bookmark-gallery-helper", version, tasks: [...] }`. The extension's detection probe. |
| `POST /v1/tasks/<name>` (JSON body) | The task's JSON result, or `{ error: { message } }` with a 4xx/5xx status. |

```sh
curl -s localhost:41777/v1/health
curl -s localhost:41777/v1/tasks/describe-collection -H 'Content-Type: application/json' \
  -d '{"bookmarkCount":3,"checkedCount":3,"categories":[["Recipes",2],["Music",1]],"domains":[["seriouseats.com",2]]}'
```

## Adding middleware and tasks

`index.js` wires everything up:

```js
const app = createApp({ version })
  .use(logger())                    // runs on every request, in order
  .use(localOnly({ port: PORT }))   // Host/Origin checks (keep this early)
  .use(jsonBody())                  // ctx.body = parsed JSON
  .use(claude())                    // ctx.ai.ask({ system, prompt }) → { text, model }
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
