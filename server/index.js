// Packrat helper — an optional local server the extension detects
// (GET /v1/health) and hands work to (POST /v1/tasks/<name>).
//
//   cd server && npm install && npm start
//
// Or let the extension start it: see launcher/ (`npm run helper:launcher`).
// Add middleware with app.use() and work with app.task(). See README.md.
import { readFileSync } from "node:fs";
import { createApp } from "./lib/app.js";
import { localOnly } from "./middleware/security.js";
import { idleShutdown } from "./middleware/idle.js";
import { jsonBody } from "./middleware/json-body.js";
import { logger } from "./middleware/logger.js";
import { claude } from "./middleware/claude.js";
import { describeCollection } from "./tasks/describe-collection.js";
import { analyzeSite } from "./tasks/analyze-site.js";
import { aiInfo } from "./tasks/ai-info.js";
import { reloadKey } from "./tasks/reload-key.js";
import { shutdown } from "./tasks/shutdown.js";
import { videoTasks } from "./tasks/videos.js";
import { videoSaver } from "./lib/videos.js";

// Must match HELPER_URL in pages/bookmarks.js.
const PORT = Number(process.env.BG_HELPER_PORT) || 41777;
const HOST = "127.0.0.1"; // never listen on the network
const allowedOrigins = (process.env.BG_ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
// The launcher sets 30 unless .env sets it; `npm start` runs until you stop it.
const IDLE_MINUTES = Number(process.env.BG_IDLE_MINUTES) || 0;
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

function quit(reason) {
  console.log(`${new Date().toLocaleTimeString()} ${reason}`);
  process.exit(0);
}

const ai = claude({ model: process.env.BG_MODEL || "claude-opus-5-5", effort: process.env.BG_EFFORT || "low" });
await ai.reloadKey();

const videos = videoSaver();
const video = videoTasks(videos);

// Health also says whether there's an API key (and where from), so Packrat can offer to add one, and
// whether yt-dlp is installed (Media › Videos can save videos that play inside a page with it).
const app = createApp({ version, healthInfo: () => ({ ai: { key: ai.keyStatus() }, media: videos.toolStatus() }) })
  .use(logger({ quiet: (ctx) => ctx.path === "/v1/tasks/video-status" }))
  .use(localOnly({ port: PORT, allowedOrigins }))
  .use(idleShutdown({
    minutes: IDLE_MINUTES,
    busy: videos.busy,
    onIdle: () => quit(`No requests for ${IDLE_MINUTES} minutes, so the helper is quitting.`),
  }))
  .use(jsonBody())
  .use(ai)
  .task("describe-collection", describeCollection)
  .task("analyze-site", analyzeSite)
  .task("ai-info", aiInfo)
  .task("reload-key", reloadKey)
  .task("shutdown", shutdown({ onStop: () => quit("Stopped from Packrat.") }))
  .task("save-video", video.saveVideo)
  .task("video-status", video.videoStatus)
  .task("video-cancel", video.videoCancel)
  .task("video-done", video.videoDone)
  .get(/^\/v1\/files\/([\w-]+)$/, video.file);

await app.listen(PORT, HOST);
console.log(`Packrat helper listening on http://${HOST}:${PORT}`);
console.log(`Tasks: ${[...app.tasks.keys()].join(", ")}`);
if (IDLE_MINUTES) console.log(`Quits after ${IDLE_MINUTES} minutes without requests (BG_IDLE_MINUTES).`);
const { source, hint } = ai.keyStatus();
const KEY_SOURCES = { env: "server/.env", keychain: "the Keychain", keyring: "the system keyring", file: "~/.config/packrat-helper/api-key" };
console.log(source
  ? `API key ${hint} from ${KEY_SOURCES[source]}.`
  : "No API key yet: Packrat asks for one the first time you use an AI feature (or set ANTHROPIC_API_KEY in server/.env).");
