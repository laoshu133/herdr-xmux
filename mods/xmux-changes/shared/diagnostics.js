// Generated from lib/xmux/diagnostics.js. Run node scripts/sync-common.mjs.
// A different mod may own the next read of the same worktree. Share only
// active failures in memory. setShared would redraw every mod on each write.
const active = globalThis[Symbol.for("xmux.diagnostics.v1")] ??= new Map();
const STORE = "xmux.diagnostics.v1";
const LIMIT = 100;
const MAX_BYTES = 64 * 1024;
const DAY = 86400000;
const budget = globalThis[Symbol.for("xmux.diagnostics.budget.v1")] ??=
  { writes: [], suppressed: 0 };
let nextSweep = 0;

// QuickJS does not require a browser TextEncoder. Count serialized UTF-8,
// including JSON escaping, delimiters and multi-byte file names.
function bytes(text) {
  let size = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    size += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
  }
  return size;
}

function persist(now, row) {
  while (budget.writes.length && budget.writes[0] <= now - 60000) budget.writes.shift();
  if (budget.writes.length >= 10) {
    if (row) budget.suppressed++;
    return;
  }
  const raw = localStorage.getItem(STORE);
  let rows;
  try { rows = JSON.parse(raw); } catch { /* Replace malformed history. */ }
  if (!Array.isArray(rows)) rows = [];
  if (row) {
    if (budget.suppressed) row.suppressedBefore = budget.suppressed;
    rows.push(row);
  }
  const kept = [];
  let size = 2;
  for (let i = rows.length - 1; i >= 0 && kept.length < LIMIT; i--) {
    if (!(Date.parse(rows[i]?.at) >= now - 7 * DAY)) continue;
    const json = JSON.stringify(rows[i]);
    const cost = bytes(json) + (kept.length ? 1 : 0);
    if (cost > MAX_BYTES - 2) continue;
    if (size + cost > MAX_BYTES) break;
    kept.push(json);
    size += cost;
  }
  const value = "[" + kept.reverse().join(",") + "]";
  if (value !== (raw ?? "[]")) {
    budget.writes.push(now);
    localStorage.setItem(STORE, value);
    if (row) {
      budget.suppressed = 0;
      row.written = now;
    }
  }
  nextSweep = now + DAY;
}

function summary(error) {
  return String(error?.message ?? error).split(/\r?\n/, 1)[0]
    .replace(/\b\w+:\/\/\S+|(?:bearer|basic|token)\s+\S+|(?:gh\w_|github_pat_|glpat-)\S+|(?:password|token|secret|authorization)\s*[:=].*/gi, "[redacted]")
    .slice(0, 400);
}

// Sweep on the first operation and then daily, without a background timer.
export function recordResult(operation, { machine = null, folder, branch = null }, started, error, stage) {
  try {
    const now = Date.now();
    if (error == null && !active.size && now < nextSweep) return;
    const key = JSON.stringify([operation, machine, folder, branch]);
    const last = active.get(key);
    if (error == null && !last) {
      if (now >= nextSweep) persist(now);
      return;
    }
    const row = { operation, machine, folder, branch, at: new Date(now).toISOString(),
      durationMs: now - started, event: error == null ? "recovered" : "failed" };
    if (error != null) {
      row.stage = stage;
      row.error = summary(error);
      const repeat = last && last.error === row.error && last.stage === stage;
      row.firstAt = repeat ? last.firstAt : row.at;
      row.count = repeat ? last.count + 1 : 1;
      active.delete(key);
      active.set(key, row);
      if (active.size > LIMIT) active.delete(active.keys().next().value);
      if (repeat && now - last.written < 60000) {
        row.written = last.written;
        return;
      }
    } else {
      active.delete(key);
      row.firstAt = last.firstAt;
      row.count = last.count;
    }
    persist(now, row);
  } catch { /* A storage failure must not change the operation's outcome. */ }
}
