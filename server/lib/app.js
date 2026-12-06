// A tiny middleware app on node:http — no framework.
//
//   app.use(async (ctx, next) => { …; await next(); … })   runs on every request, in order
//   app.task("name", async (input, ctx) => result)          POST /v1/tasks/name → JSON result
//   app.get(/^\/v1\/files\/(\w+)$/, async (ctx, match) => …)  GET routes that answer themselves (e.g. a file)
//
// After the middleware chain, the built-in router answers:
//   GET  /v1/health        { app, version, tasks: [names], ...healthInfo() }  (the extension's detection probe)
//   POST /v1/tasks/<name>  runs that task with the parsed JSON body
import http from "node:http";

export const APP_ID = "packrat-helper";

// Throw one of these from middleware or a task to answer with that status;
// its message is shown to the user, so keep it human-readable. `code` is for the
// extension to act on (e.g. "no_api_key" opens its API key box).
export class HttpError extends Error {
  constructor(status, message, code = undefined) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// `healthInfo()` (may be async) adds fields to the health answer (e.g. whether there's an API key).
export function createApp({ version = "0.0.0", healthInfo = () => ({}) } = {}) {
  const stack = [];
  const tasks = new Map();
  const getRoutes = []; // [pattern, handler]

  const app = {
    tasks,
    use(fn) {
      stack.push(fn);
      return app;
    },
    task(name, handler) {
      tasks.set(name, handler);
      return app;
    },
    get(pattern, handler) {
      getRoutes.push([pattern, handler]);
      return app;
    },
    listen(port, host) {
      const server = http.createServer((req, res) => handle(req, res));
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => resolve(server));
      });
    },
  };

  async function route(ctx) {
    const { method, path } = ctx;
    if (method === "GET" && path === "/v1/health") {
      return ctx.send(200, { app: APP_ID, version, tasks: [...tasks.keys()], ...(await healthInfo()) });
    }
    if (method === "GET") {
      for (const [pattern, handler] of getRoutes) {
        const m = path.match(pattern);
        if (m) return handler(ctx, m);
      }
    }
    const match = path.match(/^\/v1\/tasks\/([\w-]+)$/);
    if (match) {
      if (method !== "POST") throw new HttpError(405, "Use POST to run a task.");
      const task = tasks.get(match[1]);
      if (!task) throw new HttpError(404, `No task named "${match[1]}".`);
      const result = await task(ctx.body, ctx);
      return ctx.send(200, result ?? {});
    }
    throw new HttpError(404, "Not found.");
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    const ctx = {
      req,
      res,
      app,
      method: req.method,
      path: url.pathname,
      query: url.searchParams,
      body: undefined,
      state: {}, // free-form, for middleware to share things with later middleware/tasks
      status: 0,
      send(status, payload) {
        if (res.headersSent) return;
        ctx.status = status;
        const body = payload === undefined ? "" : JSON.stringify(payload);
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(body);
      },
    };

    const run = (i) => (i < stack.length ? stack[i](ctx, () => run(i + 1)) : route(ctx));
    try {
      await run(0);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (!(err instanceof HttpError)) console.error(err);
      const message = status >= 500 && !(err instanceof HttpError) ? "Internal error — see the helper's console." : err.message;
      ctx.send(status, { error: { message, ...(err instanceof HttpError && err.code ? { code: err.code } : {}) } });
    }
  }

  return app;
}
