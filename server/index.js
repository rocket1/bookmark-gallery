// Bookmark Gallery helper — an optional local server the extension detects
// (GET /v1/health) and hands work to (POST /v1/tasks/<name>).
//
//   cd server && npm install && npm start
//
// Add middleware with app.use() and work with app.task(). See README.md.
import { readFileSync } from "node:fs";
import { createApp } from "./lib/app.js";
import { localOnly } from "./middleware/security.js";
import { jsonBody } from "./middleware/json-body.js";
import { logger } from "./middleware/logger.js";
import { claude } from "./middleware/claude.js";
import { describeCollection } from "./tasks/describe-collection.js";
import { describeSite } from "./tasks/describe-site.js";

// Must match HELPER_URL in pages/bookmarks.js.
const PORT = Number(process.env.BG_HELPER_PORT) || 41777;
const HOST = "127.0.0.1"; // never listen on the network
const allowedOrigins = (process.env.BG_ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

const app = createApp({ version })
  .use(logger())
  .use(localOnly({ port: PORT, allowedOrigins }))
  .use(jsonBody())
  .use(claude({ model: process.env.BG_MODEL || "claude-opus-5-5" }))
  .task("describe-collection", describeCollection)
  .task("describe-site", describeSite);

await app.listen(PORT, HOST);
console.log(`Bookmark Gallery helper listening on http://${HOST}:${PORT}`);
console.log(`Tasks: ${[...app.tasks.keys()].join(", ")}`);
if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
  console.log("Note: ANTHROPIC_API_KEY isn't set. AI tasks will fail unless an `ant auth login` profile exists.");
}
