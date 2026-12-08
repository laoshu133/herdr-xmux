// Generated from lib/xmux/preview-cache.js. Run node scripts/sync-common.mjs.
import { appHome, exec } from "herdr";
import { Buffer } from "buffer";
import { createHash } from "crypto";
import { dimensions, isImage, sniff } from "./image-format.js";

const CHUNK = 4 * 1024 * 1024;
export const PREVIEW_LIMIT = 3 * CHUNK;
const CACHE_LIMIT = 50 * 1024 * 1024;
const CACHE = "data/xmux-preview";
const HEADER = 64 * 1024;
const TIMEOUT = 55000;
const { flights, pins, trims, lastTrim } = globalThis[Symbol.for("xmux.previewCache.v1")] ??=
  { flights: new Map(), pins: new Map(), trims: new Set(), lastTrim: new Map() };

const STAT = `if [ ! -e "$1" ]; then exit 3; fi
if [ ! -f "$1" ] || [ ! -r "$1" ]; then exit 4; fi
if stat -c%s / >/dev/null 2>&1; then
  stat -Lc '%s %y %z %i %d' -- "$1"
else
  stat -L -f '%z %.9Fm %.9Fc %i %d' "$1"
fi`;

const GIT_CHUNK = 'git cat-file blob "$1" | tail -c "+$2" | head -c "$3"';
// Redirect raw output inside the local shell. hc can return success after
// truncating stdout, so verify the cumulative length after each read.
const COPY = `kind=$1 path=$2 size=$3 part=$4 on=$5 repo=$6 chunk=$7 git_chunk=$8
umask 077
mkdir -p "$(dirname -- "$part")" || exit 1
(set -C; : > "$part") || exit 1
check_size() { [ "$(wc -c < "$part")" -eq "$1" ] || exit 7; }

if [ -z "$on" ]; then
  if [ "$kind" = blob ]; then
    git -C "$repo" cat-file blob "$path" | head -c "$((size + 1))" > "$part"
  else
    head -c "$((size + 1))" < "$path" > "$part"
  fi || exit 1
  check_size "$size"
  exit 0
fi

offset=0
while [ "$offset" -lt "$size" ]; do
  length=$((size - offset))
  if [ "$length" -gt "$chunk" ]; then length=$chunk; fi
  if [ "$kind" = blob ]; then
    hc exec --on "$on" --cwd "$repo" --timeout 15 sh -c "$git_chunk" preview-blob "$path" "$((offset + 1))" "$length"
  else
    hc exec --on "$on" --timeout 15 dd "if=$path" "bs=$chunk" "skip=$((offset / chunk))" count=1
  fi >> "$part" || exit 1
  offset=$((offset + length))
  check_size "$offset"
done`;

function previewError(code, message) {
  return Object.assign(new Error(message), { code });
}

const changed = () => previewError("changed", "File changed while loading. Refresh to try again.");
const detail = (result) => result.stderr?.trim().split("\n").find(Boolean);

async function describePreview({ path, on = null, root, oid }, timeout = 5000) {
  const options = { on, timeout };
  let result, source;
  if (oid) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) throw previewError("missing", "Git object is unavailable.");
    result = await exec("git", ["cat-file", "-s", oid], { ...options, cwd: root });
    if (result.code !== 0) throw previewError("missing", "Git object is unavailable.");
    source = { kind: "blob", path: oid, root, on };
  } else {
    // Keep one identity for Files and Changes, including a repository rooted at /.
    path = path.replace(/\/{2,}/g, "/").replace(/\/\.\//g, "/");
    if (!path.startsWith("/")) throw previewError("read", "Preview requires an absolute file path.");
    result = await exec("sh", ["-c", STAT, "preview-stat", path], options);
    if (result.code === 3) throw previewError("missing", "This file is no longer available.");
    if (result.code !== 0) throw previewError("read", detail(result) ?? "Cannot read this file.");
    source = { kind: "file", path, on };
  }
  const version = result.stdout.trim();
  const size = Number(version.split(/\s+/)[0]);
  if (!version || !Number.isSafeInteger(size) || size < 0)
    throw previewError("read", "File size is unavailable.");
  if (size > PREVIEW_LIMIT) throw previewError("limit", "File exceeds the 12 MiB preview limit.");
  return { ...source, size, version };
}

function local(command, args, timeout = 5000) {
  return exec(command, args, { on: null, timeout });
}

export function retainPreview(path) {
  if (path?.startsWith(CACHE + "/")) pins.set(`${appHome()}/${path}`, Date.now() + 60000);
}

async function trimCache(dir, force = false) {
  const now = Date.now();
  if (trims.has(dir) || (!force && now - (lastTrim.get(dir) ?? 0) < 30000)) return;
  trims.add(dir);
  lastTrim.set(dir, now);
  try {
    const result = await local("ls", ["-lnt", dir]);
    if (result.code !== 0) return;
    for (const [path, until] of pins) if (until <= now) pins.delete(path);
    let size = 0;
    const old = [], unused = [];
    for (const line of result.stdout.split("\n")) {
      const partial = line.match(/\s([a-f0-9]{64}\.[a-z]+\.(\d+)-[a-z0-9]+\.part)$/);
      if (partial && now - Number(partial[2]) > 300000) old.push(`${dir}/${partial[1]}`);
      const match = line.match(/^-\S*\s+\d+\s+\d+\s+\d+\s+(\d+)\s.*\s([a-f0-9]{64}\.[a-z]+)$/);
      if (!match) continue;
      const file = `${dir}/${match[2]}`;
      const bytes = Number(match[1]);
      if (pins.has(file) || flights.has(file)) size += bytes;
      else unused.push({ file, bytes });
    }
    for (const { file, bytes } of unused) {
      if (size + bytes > CACHE_LIMIT) old.push(file);
      else size += bytes;
    }
    if (old.length) await local("rm", ["-f", "--", ...old]);
  } finally {
    trims.delete(dir);
  }
}

async function populate(info, file, dir, relative) {
  const hit = await local("sh", ["-c", '[ -f "$1" ] && touch -- "$1"', "preview-hit", file]);
  if (hit.code === 0) {
    retainPreview(relative);
    await trimCache(dir).catch(() => {});
    return relative;
  }
  const part = `${file}.${Date.now()}-${Math.random().toString(36).slice(2)}.part`;
  try {
    const result = await local("sh", ["-c", COPY, "preview-copy", info.kind, info.path, String(info.size),
      part, info.on ?? "", info.root ?? "", String(CHUNK), GIT_CHUNK], TIMEOUT);
    if (result.code === 7) throw previewError("transfer", "File transfer returned an unexpected byte count. Refresh to try again.");
    if (result.code !== 0) throw previewError("transfer", detail(result) ?? "Cannot transfer this file.");
    if (info.kind === "file") {
      const latest = await describePreview(info).catch(() => null);
      if (latest?.version !== info.version) throw changed();
    }
    const installed = await local("mv", ["-f", "--", part, file]);
    if (installed.code !== 0) throw previewError("transfer", "Cannot save the preview.");
    retainPreview(relative);
    await trimCache(dir, true).catch(() => {});
    return relative;
  } finally {
    await local("rm", ["-f", "--", part]).catch(() => {});
  }
}

async function cachePreview(info, extension) {
  const identity = [info.kind, info.on, info.root, info.path, info.version];
  const key = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  const relative = `${CACHE}/${key}.${extension}`;
  const dir = `${appHome()}/${CACHE}`;
  const file = `${appHome()}/${relative}`;
  const pending = flights.get(file);
  if (pending?.until > Date.now()) return pending.promise;
  const flight = { until: Date.now() + TIMEOUT + 15000 };
  flight.promise = populate(info, file, dir, relative).finally(() => {
    if (flights.get(file) === flight) flights.delete(file);
  });
  flights.set(file, flight);
  return flight.promise;
}

function extension(path) {
  const ext = path.split(".").pop().toLowerCase();
  return ext === "jpg" ? "jpeg" : ext;
}

async function readImageHeader(path, ext, length) {
  const result = await local("sh", ["-c", 'head -c "$2" < "$1" | base64',
    "preview-header", `${appHome()}/${path}`, String(length)]);
  if (result.code !== 0) return null;
  const bytes = Buffer.from(result.stdout.replace(/\s/g, ""), "base64");
  const kind = sniff(bytes, ext);
  const size = kind && dimensions(bytes);
  return size ? { kind, ...size } : null;
}

export async function readPreviewImage(source, previous, timeout) {
  const name = source.name ?? source.path;
  if (!isImage(name)) throw previewError("format", "Image format cannot be previewed.");
  const ext = extension(name);
  const info = await describePreview(source, timeout);
  if (ext === "svg" && info.size > HEADER)
    throw previewError("format", "SVG is larger than the 64 KiB checked for preview.");
  const path = await cachePreview(info, ext);
  if (previous?.path === path) return previous;

  let header = await readImageHeader(path, ext, HEADER);
  if (!header && ext === "jpeg" && info.size > HEADER) {
    header = await readImageHeader(path, ext, Math.min(info.size, 512 * 1024));
  }
  if (!header) throw previewError("format", "Image format or dimensions cannot be previewed.");
  if (header.width * header.height > 100e6) throw previewError("format", "Image has more than 100 megapixels.");
  return { path, ...header };
}

export async function readPreviewText(source, previousPath, timeout) {
  const name = source.name ?? source.path ?? "";
  const info = await describePreview(source, timeout);
  const path = await cachePreview(info, isImage(name) ? extension(name) : "txt");
  if (path === previousPath) return { path };
  const fullPath = `${appHome()}/${path}`;
  const bytes = new Uint8Array(info.size);
  for (let offset = 0; offset < info.size; offset += CHUNK) {
    // The mod API returns text. Keep each Base64 response within its 8 MiB
    // output limit and decode UTF-8 only after joining the raw bytes.
    const result = await local("sh", ["-c",
      'dd if="$1" bs="$2" skip="$3" count=1 | base64', "preview-text",
      fullPath, String(CHUNK), String(offset / CHUNK)]);
    const block = Buffer.from(result.stdout.replace(/\s/g, ""), "base64");
    if (result.code !== 0 || block.length !== Math.min(CHUNK, info.size - offset))
      throw previewError("read", "Cannot read the cached preview. Refresh to try again.");
    bytes.set(block, offset);
  }
  const text = Buffer.from(bytes).toString("utf8");
  // Only replacement characters can indicate that the UTF-8 decoder lost bytes.
  if (text.includes("\0")) throw previewError("binary", "This file is not UTF-8 text.");
  if (text.includes("\ufffd")) {
    const encoded = Buffer.from(text, "utf8");
    if (encoded.length !== bytes.length || !bytes.every((byte, index) => byte === encoded[index]))
      throw previewError("binary", "This file is not UTF-8 text.");
  }
  return { path, text };
}
