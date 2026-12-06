// Saving videos that play inside a page (YouTube, Vimeo, Reddit, …), for Media › Videos.
//
// The browser can't: those players stream in pieces, so there is no file to download. yt-dlp
// (https://github.com/yt-dlp/yt-dlp) can, if it's installed: the helper runs it, it downloads the
// video into a temporary folder, and the extension then fetches the finished file from
// GET /v1/files/<token> and saves it wherever the person chose (Downloads/…/Videos, or a folder
// picked in Chrome). So the helper never needs to know where the files end up.
//
// Jobs:  start(url) → { job }   status(job) → { state, progress, file }   cancel(job)   done(job)
// Temporary files are deleted once the extension has the file (done), on cancel, an hour after
// they finished if nobody collected them, and all of them when the helper starts.
import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, mkdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { HttpError } from "./app.js";

const TEMP_ROOT = join(tmpdir(), "packrat-videos");
const MAX_RUNNING = 2;                 // yt-dlp processes at once; the rest wait
const UNCOLLECTED_MS = 60 * 60_000;    // a finished file nobody fetched is deleted after this
const CHECK_TOOLS_MS = 60_000;         // how long "is yt-dlp installed?" is trusted

// The launcher starts the helper with the bare PATH the browser gave it, which misses Homebrew and
// pip's folders. Look there too, for yt-dlp and for the ffmpeg it uses to join video and audio.
const EXTRA_PATHS = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local/bin"), "/usr/bin", "/bin"];
process.env.PATH = [...new Set([...(process.env.PATH || "").split(delimiter), ...EXTRA_PATHS].filter(Boolean))].join(delimiter);

const MIME = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska",
  ".mov": "video/quicktime", ".ogv": "video/ogg", ".avi": "video/x-msvideo", ".flv": "video/x-flv", ".3gp": "video/3gpp" };

function version(command, args) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 10_000 }, (error, stdout) => {
      resolve(error ? null : String(stdout).trim().split("\n")[0] || null);
    });
  });
}

// Lines yt-dlp prints for us (see the --print / --progress-template arguments below).
const PROGRESS_LINE = /^PACKRAT-PROGRESS (\S+) (\S+) (\S+) (\S+)/;
const FORMATS_LINE = /^PACKRAT-FORMATS (.*)$/;
const FILE_LINE = /^PACKRAT-FILE (.+)$/;

// yt-dlp's "ERROR: [youtube] abc: Video unavailable…" as a short code for the card, plus the message.
function describeFailure(stderr) {
  const line = String(stderr).split("\n").reverse().find((l) => /^ERROR:/.test(l)) || String(stderr).trim().split("\n").pop() || "";
  const message = line.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]+:\s*)?/, "").trim() || "yt-dlp stopped without saying why.";
  const code =
    /unsupported url/i.test(line) ? "Unsupported site"
    : /sign in|log ?in|cookies|age[- ]restricted|members[- ]only|private video/i.test(line) ? "Needs a sign-in"
    : /unavailable|removed|not available|does not exist|404/i.test(line) ? "Unavailable"
    : /no video formats|no video could be found|no media found/i.test(line) ? "No video"
    : /429|too many requests|rate[- ]limit/i.test(line) ? "Too many requests"
    : "Couldn't download";
  return { code, message };
}

export function videoSaver({ log = console.log } = {}) {
  const jobs = new Map();       // job id -> job
  const byToken = new Map();    // file token -> job
  const waiting = [];           // job ids not started yet
  let running = 0;
  let tools = null;             // { ytDlp, ffmpeg, checkedAt }

  // Leftovers from a helper that quit mid-download.
  rmSync(TEMP_ROOT, { recursive: true, force: true });
  checkTools().catch(() => {}); // so the first /v1/health can already say
  const sweep = setInterval(() => {
    for (const job of jobs.values()) {
      if (job.finishedAt && Date.now() - job.finishedAt > UNCOLLECTED_MS) forget(job);
    }
  }, 5 * 60_000);
  sweep.unref();
  process.once("exit", () => {
    for (const job of jobs.values()) if (job.proc) job.proc.kill("SIGKILL");
    rmSync(TEMP_ROOT, { recursive: true, force: true });
  });

  async function checkTools({ force = false } = {}) {
    if (!force && tools && Date.now() - tools.checkedAt < CHECK_TOOLS_MS) return tools;
    const [ytDlp, ffmpeg] = await Promise.all([version("yt-dlp", ["--version"]), version("ffmpeg", ["-version"])]);
    // yt-dlp 2025.11 and later need a JavaScript runtime for YouTube and only look for Deno by
    // themselves; the helper's own Node will do. Older ones don't know the option, so ask first.
    const help = ytDlp ? await helpText() : "";
    tools = { ytDlp, ffmpeg: Boolean(ffmpeg), jsRuntimes: help.includes("--js-runtimes"), checkedAt: Date.now() };
    return tools;
  }

  function helpText() {
    return new Promise((resolve) => {
      execFile("yt-dlp", ["--help"], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => resolve(error ? "" : String(stdout)));
    });
  }

  // For /v1/health: what's installed, as last checked (refreshed in the background).
  function toolStatus() {
    if (!tools || Date.now() - tools.checkedAt > CHECK_TOOLS_MS) checkTools().catch(() => {});
    return tools ? { ytDlp: tools.ytDlp, ffmpeg: tools.ffmpeg } : null;
  }

  function publicJob(job) {
    return {
      job: job.id,
      state: job.state, // "waiting" | "downloading" | "processing" | "done" | "error" | "cancelled"
      progress: {
        part: job.part + 1,
        parts: job.parts,
        received: job.received,
        total: job.total,
        // The whole job, all parts (video and audio are often downloaded separately, then joined).
        fraction: job.state === "done" ? 1 : Math.min(1, (job.part + (job.total ? job.received / job.total : 0)) / job.parts),
      },
      ...(job.state === "done" ? { file: { name: job.name, size: job.size, type: job.type, path: `/v1/files/${job.token}` } } : {}),
      ...(job.state === "error" ? { error: { code: job.code, message: job.message } } : {}),
    };
  }

  function forget(job) {
    if (job.proc) job.proc.kill("SIGTERM");
    jobs.delete(job.id);
    byToken.delete(job.token);
    rmSync(job.dir, { recursive: true, force: true });
  }

  function pump() {
    while (running < MAX_RUNNING && waiting.length) {
      const job = jobs.get(waiting.shift());
      if (job && job.state === "waiting") run(job);
    }
  }

  async function run(job) {
    running += 1;
    job.state = "downloading";
    mkdirSync(job.dir, { recursive: true });
    const { jsRuntimes } = await checkTools();
    const jsRuntime = jsRuntimes ? ["--js-runtimes", `node:${process.execPath}`] : [];
    const args = [
      "--no-playlist", "--newline", "--progress", "--no-simulate", "--no-mtime", "--no-colors",
      ...jsRuntime,
      "--print", "before_dl:PACKRAT-FORMATS %(format_id)s",
      "--print", "after_move:PACKRAT-FILE %(filepath)s",
      "--progress-template",
      "download:PACKRAT-PROGRESS %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(info.format_id)s",
      "-o", join(job.dir, "%(title).120B [%(id)s].%(ext)s"),
      "--", job.url,
    ];
    let stderr = "";
    let lastFormat = "";
    const proc = spawn("yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"] });
    job.proc = proc;
    let buffered = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      buffered += chunk;
      const lines = buffered.split(/\r?\n/);
      buffered = lines.pop();
      for (const line of lines) {
        let m;
        if ((m = line.match(PROGRESS_LINE))) {
          const [, received, total, estimate, format] = m;
          if (lastFormat && format !== lastFormat && job.part < job.parts - 1) job.part += 1; // next part (e.g. the audio)
          lastFormat = format;
          job.received = Number(received) || 0;
          job.total = Number(total) || Number(estimate) || 0;
        } else if ((m = line.match(FORMATS_LINE))) {
          job.parts = Math.max(1, m[1].split("+").length);
        } else if ((m = line.match(FILE_LINE))) {
          job.file = m[1].trim();
        } else if (/^\[(Merger|ExtractAudio|VideoConvertor|FixupM3u8|Fixup)/.test(line)) {
          job.state = "processing";
        }
      }
    });
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-8000);
    });
    let finished = false;
    proc.on("error", (e) => {
      stderr += `\nERROR: ${e.code === "ENOENT" ? "yt-dlp isn't installed." : e.message}`;
      if (e.code === "ENOENT") finish(-1); // no "close" follows when it never started
    });
    proc.on("close", (status) => finish(status));
    function finish(status) {
      if (finished) return;
      finished = true;
      running -= 1;
      job.proc = null;
      if (job.state === "cancelled") {
        forget(job);
      } else if (status === 0 && job.file) {
        try {
          const { size } = statSync(job.file);
          job.state = "done";
          job.size = size;
          job.name = basename(job.file);
          job.type = MIME[extname(job.file).toLowerCase()] || "application/octet-stream";
        } catch (e) {
          Object.assign(job, { state: "error", code: "Couldn't download", message: "yt-dlp finished, but its file isn't there." });
        }
      } else {
        Object.assign(job, { state: "error", ...describeFailure(stderr) });
        log(`Video ${job.url}: ${job.message}`);
      }
      job.finishedAt = Date.now();
      pump();
    }
  }

  return {
    toolStatus,

    // POST /v1/tasks/save-video { url } → the job's status.
    async start({ url } = {}) {
      if (typeof url !== "string" || !/^https?:\/\//i.test(url) || url.length > 4000) {
        throw new HttpError(400, "Send the video page's http(s) address as url.");
      }
      const { ytDlp } = await checkTools();
      if (!ytDlp) {
        await checkTools({ force: true }); // just installed it?
        if (!tools.ytDlp) throw new HttpError(501, "Saving videos from sites needs yt-dlp. Install it (brew install yt-dlp), then try again.", "no_yt_dlp");
      }
      const id = randomUUID();
      const job = { id, url, token: randomUUID(), dir: join(TEMP_ROOT, id), state: "waiting", parts: 1, part: 0,
        received: 0, total: 0, proc: null, file: "", name: "", size: 0, type: "", finishedAt: 0 };
      jobs.set(id, job);
      byToken.set(job.token, job);
      waiting.push(id);
      pump();
      return publicJob(job);
    },

    // POST /v1/tasks/video-status { job } → { state, progress, file?, error? }
    status({ job: id } = {}) {
      const job = jobs.get(id);
      if (!job) throw new HttpError(404, "No such video job (the helper may have restarted).", "no_job");
      return publicJob(job);
    },

    // POST /v1/tasks/video-cancel { job }: stops yt-dlp and deletes what it downloaded.
    cancel({ job: id } = {}) {
      const job = jobs.get(id);
      if (!job) return { cancelled: false };
      if (job.proc) {
        job.state = "cancelled"; // forgotten once yt-dlp has stopped
        job.proc.kill("SIGTERM");
      } else {
        forget(job);
      }
      return { cancelled: true };
    },

    // POST /v1/tasks/video-done { job }: the extension has the file; delete the temporary copy.
    done({ job: id } = {}) {
      const job = jobs.get(id);
      if (job && !job.proc) forget(job);
      return { ok: true };
    },

    // GET /v1/files/<token>: the finished file, streamed.
    async serveFile(ctx, token) {
      const job = byToken.get(token);
      if (!job || job.state !== "done") throw new HttpError(404, "No such file.");
      const { res } = ctx;
      res.writeHead(200, {
        "Content-Type": job.type,
        "Content-Length": String(job.size),
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(job.name)}`,
        "Cache-Control": "no-store",
      });
      ctx.status = 200;
      await pipeline(createReadStream(job.file), res).catch(() => res.destroy());
    },

    // True while a download is running or waiting, so the idle timer doesn't quit mid-download.
    busy: () => running > 0 || waiting.length > 0,
  };
}
