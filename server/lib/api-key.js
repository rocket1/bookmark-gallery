// Where the Anthropic API key lives when Packrat saved it (pasted into Packrat, handed to the
// launcher over native messaging, see launcher/host.js). Shared by the helper, which reads it, and
// the launcher, which writes and deletes it. Nothing here ever sends the key back to the extension.
//
//   macOS  the login Keychain (generic password "Packrat helper"), through /usr/bin/security
//   Linux  the Secret Service keyring through secret-tool (libsecret-tools), or, without one,
//          a file only you can read: ~/.config/packrat-helper/api-key (mode 600)
//
// ANTHROPIC_API_KEY in server/.env wins over all of these (for people who run the helper by hand).
// Like any key on this computer, programs running as you could still read it; what the Keychain
// adds is that it isn't a plain file in the repo folder that a backup or a commit could pick up.
import { execFile, spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

export const KEY_FORMAT = /^sk-ant-[A-Za-z0-9_-]{20,300}$/;
const SERVICE = "Packrat helper";
const ACCOUNT = "anthropic-api-key";
const LABEL = "Packrat helper (Anthropic API key)";
const NOT_FOUND = 44; // security's exit code for "no such item"

// Last four characters, to tell keys apart in the UI. Never more.
export function keyHint(key) {
  return key ? `…${key.slice(-4)}` : "";
}

// "keychain" | "keyring" | "file": where storeKey() puts it on this system, or null if it can't.
export async function storeKind() {
  if (platform() === "darwin") return "keychain";
  if (platform() === "linux") return (await hasSecretTool()) ? "keyring" : "file";
  return null;
}

// { key, store } or null.
export async function readStoredKey() {
  if (platform() === "darwin") {
    const { code, stdout } = await run("security", ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"]);
    if (code === NOT_FOUND) return null;
    if (code !== 0) throw new Error("Couldn't read the API key from the Keychain.");
    return found(stdout, "keychain");
  }
  if (platform() === "linux") {
    if (await hasSecretTool()) {
      const { code, stdout } = await run("secret-tool", ["lookup", "service", SERVICE, "account", ACCOUNT]);
      if (code === 0 && found(stdout, "keyring")) return found(stdout, "keyring");
    }
    try {
      return found(readFileSync(keyFile(), "utf8"), "file");
    } catch {
      return null;
    }
  }
  return null;
}

// Saves (or replaces) the key and returns where it went. The key is passed on stdin, never as an
// argument, so it doesn't show up in the process list.
export async function storeKey(key) {
  if (!KEY_FORMAT.test(key)) throw new Error("That doesn't look like an Anthropic API key.");
  const kind = await storeKind();
  if (kind === "keychain") {
    // security -i reads commands from stdin; the key's characters ([A-Za-z0-9_-]) need no quoting.
    await run("security", ["-i"], `add-generic-password -U -s "${SERVICE}" -a ${ACCOUNT} -l "${LABEL}" -w ${key}\n`);
  } else if (kind === "keyring") {
    const { code } = await run("secret-tool", ["store", "--label", LABEL, "service", SERVICE, "account", ACCOUNT], key);
    if (code !== 0) return storeInFile(key); // no keyring daemon running, for example
  } else if (kind === "file") {
    return storeInFile(key);
  } else {
    throw new Error("Saving the key isn't supported on this system. Put it in server/.env as ANTHROPIC_API_KEY instead.");
  }
  // `security -i` exits 0 even when a command in it fails, so check it actually landed.
  const saved = await readStoredKey();
  if (!saved || saved.key !== key) throw new Error("Couldn't save the API key.");
  return kind;
}

// Removes a saved key from every place this might have put it. True if there was one.
export async function deleteStoredKey() {
  let removed = false;
  if (platform() === "darwin") {
    removed = (await run("security", ["delete-generic-password", "-s", SERVICE, "-a", ACCOUNT])).code === 0;
  } else if (platform() === "linux") {
    if (await hasSecretTool()) {
      const before = await run("secret-tool", ["lookup", "service", SERVICE, "account", ACCOUNT]);
      await run("secret-tool", ["clear", "service", SERVICE, "account", ACCOUNT]);
      removed = before.code === 0 && Boolean(before.stdout.trim());
    }
    try {
      rmSync(keyFile());
      removed = true;
    } catch {
      // no file
    }
  }
  return removed;
}

function found(text, store) {
  const key = String(text).trim();
  return KEY_FORMAT.test(key) ? { key, store } : null;
}

function keyFile() {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "packrat-helper", "api-key");
}

function storeInFile(key) {
  const file = keyFile();
  mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(file, key + "\n", { mode: 0o600 });
  chmodSync(file, 0o600); // in case it existed with looser permissions
  return "file";
}

let secretTool = null;
function hasSecretTool() {
  secretTool ??= run("secret-tool", ["--version"]).then(({ code }) => code !== -1);
  return secretTool;
}

// Runs a program; resolves { code, stdout } (code -1 if it couldn't start). Never rejects.
function run(command, args, input = null) {
  return new Promise((resolve) => {
    let child;
    if (input == null) {
      child = execFile(command, args, { timeout: 10000 }, (err, stdout) => {
        resolve({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0, stdout: String(stdout || "") });
      });
      return;
    }
    child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"], timeout: 10000 });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.on("error", () => resolve({ code: -1, stdout: "" }));
    child.on("close", (code) => resolve({ code: code ?? -1, stdout }));
    child.stdin.end(input);
  });
}
