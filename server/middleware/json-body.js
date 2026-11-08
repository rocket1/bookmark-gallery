import { HttpError } from "../lib/app.js";

// Parses JSON request bodies into ctx.body (POST/PUT/PATCH only).
export function jsonBody({ limitBytes = 1024 * 1024 } = {}) {
  return async (ctx, next) => {
    if (!["POST", "PUT", "PATCH"].includes(ctx.method)) return next();
    const type = ctx.req.headers["content-type"] || "";
    if (!/^application\/json\b/i.test(type)) throw new HttpError(415, "Send the request body as application/json.");

    const chunks = [];
    let size = 0;
    for await (const chunk of ctx.req) {
      size += chunk.length;
      if (size > limitBytes) throw new HttpError(413, `Request body is over ${limitBytes} bytes.`);
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    try {
      ctx.body = text ? JSON.parse(text) : {};
    } catch {
      throw new HttpError(400, "Request body is not valid JSON.");
    }
    await next();
  };
}
