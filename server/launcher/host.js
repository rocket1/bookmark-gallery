// Packrat helper launcher: a native messaging host. The browser starts this
// when the extension calls runtime.sendNativeMessage("io.github.rocket1.packrat_helper", …);
// it starts the helper (../index.js) in the background if it isn't already
// running, answers, and exits. The helper keeps running on its own and quits
// after BG_IDLE_MINUTES without requests (30 unless server/.env says otherwise).
//
// Register it with `npm run helper:launcher` (install.js). Messages, one JSON
// object each way, framed as the browser requires (4-byte length, then UTF-8):
//   { type: "start" } → { ok: true, status: "started" | "running", version }
//                     | { ok: false, error }   (error is shown to the user)
//   { type: "ping" }  → { ok: true, running, version }
//   { type: "set-key", key } → { ok: true, store, hint, envOverrides } | { ok: false, error }
//       Checks the Anthropic API key with Anthropic (listing models: no tokens), then saves it in
//       the system keychain (../lib/api-key.js), where the helper reads it. Never sent back.
//   { type: "remove-key" } → { ok: true, removed }
//
// stdout is the message channel: never console.log here. stderr goes to the
// browser's console (Firefox: Browser Console; Chrome: its own stderr).
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, renameSync, statSync } from "node:fs";
import http from "node:http";
import { endianness } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deleteStoredKey, KEY_FORMAT, keyHint, storeKey } from "../lib/api-key.js";

const SERVER_DIR = fileURLToPath(new URL("..", import.meta.url));
try {
  process.loadEnvFile(join(SERVER_DIR, ".env")); // for BG_HELPER_PORT / BG_IDLE_MINUTES
} catch {
  // no .env: defaults
}
const PORT = Number(process.env.BG_HELPER_PORT) || 41777;
const IDLE_MINUTES = process.env.BG_IDLE_MINUTES || "30";
const LOG_FILE = join(SERVER_DIR, "helper.log");
const LOG_MAX_BYTES = 1024 * 1024;
const START_TIMEOUT_MS = 10_000;
const LE = endianness() === "LE"; // the browser frames messages in native byte order

// ---- Messages in and out --------------------------------------------------

let input = Buffer.alloc(0);
let pending = Promise.resolve();

process.stdin.on("data", (chunk) => {
  input = Buffer.concat([input, chunk]);
  while (input.length >= 4) {
    const length = LE ? input.readUInt32LE(0) : input.readUInt32BE(0);
    if (input.length < 4 + length) break;
    const text = input.subarray(4, 4 + length).toString("utf8");
    input = input.subarray(4 + length);
    pending = pending.then(() => handle(text));
  }
});
// The browser closes stdin once it has its answer. Exit when the answer is written.
process.stdin.on("end", () => pending.then(() => process.exit(0)));
process.stdout.on("error", () => process.exit(0)); // browser went away mid-answer

function send(message) {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  if (LE) header.writeUInt32LE(body.length);
  else header.writeUInt32BE(body.length);
  // Pipe writes are asynchronous on macOS: wait before anyone calls exit().
  return new Promise((resolve) => process.stdout.write(Buffer.concat([header, body]), resolve));
}

async function handle(text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return send({ ok: false, error: "The launcher got a message it couldn't read." });
  }
  try {
    if (message.type === "start") return send(await start());
    if (message.type === "set-key") return send(await setKey(message.key));
    if (message.type === "remove-key") return send({ ok: true, removed: await deleteStoredKey() });
    if (message.type === "ping") {
      const info = await health();
      return send({ ok: true, running: Boolean(info), version: info?.version ?? null });
    }
    return send({ ok: false, error: `The launcher doesn't know "${message.type}".` });
  } catch (err) {
    console.error(err);
    return send({ ok: false, error: `The launcher failed: ${err.message}` });
  }
}

// ---- The API key -------------------------------------------------------------

async function setKey(value) {
  const key = typeof value === "string" ? value.trim() : "";
  if (!KEY_FORMAT.test(key)) {
    return { ok: false, error: "That doesn't look like an Anthropic API key. They start with sk-ant-." };
  }
  let Anthropic;
  try {
    ({ default: Anthropic } = await import("@anthropic-ai/sdk"));
  } catch {
    return { ok: false, error: "The helper's packages aren't installed. In the Packrat folder, run: npm run helper:install" };
  }
  try {
    // Lists one model: proves the key works without spending tokens.
    await new Anthropic({ apiKey: key, maxRetries: 1, timeout: 15000 }).models.list({ limit: 1 });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
      return { ok: false, error: "Anthropic didn't accept that key. Check that you copied all of it and that it hasn't been deleted." };
    }
    if (err instanceof Anthropic.APIConnectionError) {
      return { ok: false, error: "Couldn't reach Anthropic to check the key. Check your internet connection and try again." };
    }
    return { ok: false, error: `Anthropic couldn't check the key (${err.status ?? err.name}). Try again in a minute.` };
  }
  const store = await storeKey(key);
  // server/.env's key wins in the helper, so say so rather than seem to ignore the new one.
  return { ok: true, store, hint: keyHint(key), envOverrides: Boolean(process.env.ANTHROPIC_API_KEY) };
}

// ---- Starting the helper ----------------------------------------------------

// The helper's /v1/health answer, or null if nothing (or something else) is on the port.
// A plain one-off request, so no kept-alive socket holds this process open afterwards.
function health() {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port: PORT, path: "/v1/health", agent: false, timeout: 1000 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => {
        try {
          const info = JSON.parse(body);
          resolve(res.statusCode === 200 && info?.app === "packrat-helper" ? info : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
  });
}

async function start() {
  const running = await health();
  if (running) return { ok: true, status: "running", version: running.version };

  if (!existsSync(join(SERVER_DIR, "node_modules", "@anthropic-ai", "sdk"))) {
    return { ok: false, error: "The helper's packages aren't installed. In the Packrat folder, run: npm run helper:install" };
  }

  rotateLog();
  const log = openSync(LOG_FILE, "a");
  // detached: its own session, so it outlives this process (the browser
  // ends the launcher as soon as it has answered). stdio must not be ours:
  // our stdout is the browser's message pipe.
  const child = spawn(process.execPath, ["--env-file-if-exists=.env", "index.js"], {
    cwd: SERVER_DIR,
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, BG_IDLE_MINUTES: IDLE_MINUTES },
  });
  closeSync(log);
  let exited = null;
  child.on("exit", (code, signal) => (exited = { code, signal }));
  child.on("error", (err) => (exited = { error: err }));
  child.unref();

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const info = await health();
    if (info) return { ok: true, status: "started", version: info.version };
    if (exited) return { ok: false, error: whyItStopped(exited) };
  }
  return { ok: false, error: `The helper didn't answer within ${START_TIMEOUT_MS / 1000} seconds. See server/helper.log.` };
}

function whyItStopped({ code, signal, error }) {
  if (error) return `Couldn't start Node: ${error.message}. Run npm run helper:launcher again.`;
  const tail = readLogTail();
  if (/EADDRINUSE/.test(tail)) return `Another program is using port ${PORT}, so the helper can't start.`;
  if (/ERR_MODULE_NOT_FOUND|Cannot find (package|module)/.test(tail)) {
    return "The helper's packages are missing or broken. In the Packrat folder, run: npm run helper:install";
  }
  return `The helper stopped right after starting (${signal || `exit code ${code}`}). See server/helper.log.`;
}

function readLogTail() {
  try {
    return readFileSync(LOG_FILE, "utf8").slice(-4000);
  } catch {
    return "";
  }
}

// Keep one old log, so the file can't grow forever.
function rotateLog() {
  try {
    if (statSync(LOG_FILE).size > LOG_MAX_BYTES) renameSync(LOG_FILE, LOG_FILE + ".old");
  } catch {
    // no log yet
  }
}
