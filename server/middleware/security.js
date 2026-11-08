import { HttpError } from "../lib/app.js";

const EXTENSION_ORIGIN = /^(moz|chrome)-extension:\/\/[\w-]+$/;

/**
 * Keeps the helper for this machine and the extension only. It spends your
 * Anthropic credits, so no web page you happen to visit may call it.
 *
 * - Host must be localhost/127.0.0.1 on our port. That blocks DNS-rebinding,
 *   where a site points its own hostname at 127.0.0.1.
 * - Browsers always send Origin on cross-site POSTs. A web page's origin is
 *   http(s)://…, never an extension's, so only extension pages get through.
 *   With BG_ALLOWED_ORIGINS set (comma-separated), only those exact origins do.
 * - No Origin at all means a local tool like curl. It runs on your machine
 *   anyway, so it's allowed.
 */
export function localOnly({ port, allowedOrigins = [] }) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  const originAllowed = (origin) =>
    allowedOrigins.length ? allowedOrigins.includes(origin) : EXTENSION_ORIGIN.test(origin);

  return async (ctx, next) => {
    const { req, res } = ctx;
    if (!hosts.has(req.headers.host || "")) throw new HttpError(403, "Unexpected Host header.");

    const origin = req.headers.origin;
    if (origin) {
      if (!originAllowed(origin)) throw new HttpError(403, `Origin ${origin} is not allowed.`);
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }

    if (ctx.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      // Chrome's Private Network Access preflight for requests to localhost.
      if (req.headers["access-control-request-private-network"]) {
        res.setHeader("Access-Control-Allow-Private-Network", "true");
      }
      res.writeHead(204);
      res.end();
      return;
    }
    await next();
  };
}
