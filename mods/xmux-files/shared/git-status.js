// Generated from lib/xmux/git-status.js. Run node scripts/sync-common.mjs.
import { exec } from "herdr";
import { recordResult } from "./diagnostics.js";

// Herdr shares its JS global across mods. Keep full scans in memory, including
// large worktrees whose file lists would not fit the shared metadata cache.
const { roots, scans } = globalThis[Symbol.for("xmux.worktreeStatus.v2")] ??=
  { roots: new Map(), scans: new Map() };
const keyOf = (on, path) => JSON.stringify([on ?? null, path]);

export function parseGitStatus(text) {
  const status = { branch: null, oid: null, upstream: null, ahead: 0, behind: 0,
    conflicted: false, modified: false, untracked: false };
  const files = new Map();
  for (const record of text.split("\0")) {
    if (record.startsWith("# branch.head ")) status.branch = record.slice(14);
    else if (record.startsWith("# branch.oid ")) status.oid = record.slice(13);
    else if (record.startsWith("# branch.upstream ")) status.upstream = record.slice(18);
    else if (record.startsWith("# branch.ab ")) {
      const [ahead, behind] = record.slice(12).split(" ");
      status.ahead = Number(ahead) || 0;
      status.behind = Math.abs(Number(behind)) || 0;
    } else if (record.startsWith("u ")) {
      status.conflicted = true;
      status.modified = true;
      files.set(afterFields(record, 10), record.slice(2, 4));
    } else if (record.startsWith("1 ")) {
      status.modified = true;
      files.set(afterFields(record, 8), record.slice(2, 4).replaceAll(".", " "));
    } else if (record.startsWith("? ")) {
      status.untracked = true;
      files.set(record.slice(2), "??");
    }
  }
  return { status, files, porcelain: [...files].map(([path, xy]) => xy + " " + path).join("\0") };
}

function afterFields(record, count) {
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const space = record.indexOf(" ", offset);
    if (space === -1) return "";
    offset = space + 1;
  }
  return record.slice(offset);
}

function memoize(cache, key, timer, timeout, ttl, read) {
  const now = Date.now();
  for (const [name, entry] of cache) {
    if (entry.until > now) continue;
    if (entry.expire) entry.expire();
    else cache.delete(name);
  }
  let entry = cache.get(key);
  if (!entry) {
    const operation = cache === roots ? "git.root" : "git.status";
    const [machine, folder] = JSON.parse(key);
    entry = { started: now, until: now + timeout + 1000 };
    const expiry = new Promise((_, reject) => {
      entry.expire = () => {
        if (!entry.expire) return;
        entry.expire = null;
        if (cache.get(key) === entry) cache.delete(key);
        reject(new Error("Git read timed out"));
      };
    });
    entry.promise = Promise.race([Promise.resolve().then(read), expiry]).then((result) => {
      entry.expire = null;
      const current = cache.get(key);
      if (current !== entry) return current ? current.promise : result;
      recordResult(operation, { machine, folder }, now);
      entry.until = Date.now() + ttl(Date.now() - now, result);
      return result;
    }, (error) => {
      entry.expire = null;
      if (cache.get(key) === entry) cache.delete(key);
      recordResult(operation, { machine, folder }, now, error);
      throw error;
    });
    cache.set(key, entry);
  }
  // A mod reload can strand the native request and cancel its owner's timer.
  // Each caller waiting on the shared read can also expire it from its own view.
  if (entry.expire && timer) {
    const deadline = timer.after(Math.max(0, entry.until - now), entry.expire);
    const cancel = () => deadline.cancel();
    entry.promise.then(cancel, cancel);
  }
  return entry.promise;
}

export function resolveGitRoot(cwd, on, timer) {
  if (!cwd) return Promise.resolve(null);
  const timeout = 5000;
  return memoize(roots, keyOf(on, cwd), timer, timeout, (_elapsed, root) => root ? 300000 : 1000, async () => {
    const result = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on, timeout });
    if (result.code === 0) return result.stdout.replace(/\r?\n$/, "");
    if (/not a git repository/i.test(result.stderr)) return null;
    throw new Error(result.stderr || "Cannot locate Git worktree");
  });
}

export function readWorktreeStatus(root, on, timer) {
  const timeout = 10000;
  return memoize(scans, keyOf(on, root), timer, timeout, (elapsed) => Math.min(60000, Math.max(1000, elapsed * 5)), async () => {
    const result = await exec("git", [
      "--no-optional-locks", "-c", "core.fsmonitor=false",
      "status", "--porcelain=v2", "--branch", "--ahead-behind", "-z", "--no-renames", "--untracked-files=all",
    ], { cwd: root, on, timeout });
    if (result.code === 0) return parseGitStatus(result.stdout);
    if (/not a git repository/i.test(result.stderr)) invalidateGitRoot(root, on);
    throw new Error(result.stderr || "Cannot read Git status");
  });
}

function invalidateGitRoot(root, on) {
  for (const [key] of roots) {
    const [machine, folder] = JSON.parse(key);
    if (machine === (on ?? null) && (folder === root || folder.startsWith(root + "/"))) roots.delete(key);
  }
}

export function invalidateWorktreeStatus(root, on, observedAt = Infinity) {
  if (!root) return;
  const key = keyOf(on, root);
  const scan = scans.get(key);
  // A scan started after the change can also serve another panel's watcher.
  if (scan && scan.started <= observedAt) scans.delete(key);
}

export async function readGitStatus(cwd, on, timer) {
  const root = await resolveGitRoot(cwd, on, timer);
  return root ? (await readWorktreeStatus(root, on, timer)).status : null;
}
