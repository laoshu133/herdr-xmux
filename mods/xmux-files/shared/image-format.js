// Generated from lib/xmux/image-format.js. Run node scripts/sync-common.mjs.
// Image signatures, dimensions, and SVG validation used by Files and Changes.
const imageExtensions = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"]);

export function isImage(path) {
  const name = path.split("/").pop();
  return name.includes(".") && imageExtensions.has(name.split(".").pop().toLowerCase());
}

const MAGIC = { png: [0x89, 0x50, 0x4e, 0x47], jpeg: [0xff, 0xd8, 0xff], gif: [0x47, 0x49, 0x46, 0x38], bmp: [0x42, 0x4d] };
const at = (b, i, s) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
const u16 = (b, i) => b[i] | (b[i + 1] << 8), u24 = (b, i) => u16(b, i) | (b[i + 2] << 16);
const b16 = (b, i) => (b[i] << 8) | b[i + 1], b32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const i32 = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);
const format = (b) => Object.keys(MAGIC).find((k) => MAGIC[k].every((v, i) => b[i] === v)) ?? (at(b, 0, "RIFF") && at(b, 8, "WEBP") ? "webp" : b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0 && u16(b, 4) > 0 ? "ico" : null);

// The first 4 KiB as text, one char per byte (the runtime documents no TextDecoder), without a UTF-8 BOM.
const head = (b) => String.fromCharCode(...b.subarray(0, 4096)).replace(/^\xef\xbb\xbf/, "");

// All given bytes as lower-case text, one char per byte, in chunks (a spread of 64 K arguments is no sure thing).
function lower(b) {
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s.toLowerCase();
}

// Where the attributes of the root element start (just behind "<svg") when the text is, after whitespace, XML
// prolog, comments and DOCTYPE, an <svg> element; else -1. One pass, no regex backtracking: a hostile header must
// not freeze the UI.
function svgStart(s) {
  for (let i = 0; ;) {
    while (/\s/.test(s[i] ?? "")) i++;
    const low = s.slice(i, i + 9).toLowerCase(), end = low.startsWith("<?") ? "?>" : low.startsWith("<!--") ? "-->" : low === "<!doctype" ? ">" : null;
    if (!end) return low.startsWith("<svg") && !/\w/.test(low[4] ?? "") ? i + 4 : -1;
    const j = s.indexOf(end, i + 2);
    if (j < 0) return -1;
    i = j + end.length;
  }
}

// The format when the header matches the extension (jpg counts as jpeg), else null.
const isSvg = (s) => svgStart(s) >= 0;

// The attributes of the root <svg> as a Map name -> value, read in one anchored, quote-aware pass from `i`.
// null (fail closed) for a duplicate name or anything that is not a well-formed attribute list.
function svgAttrs(s, i) {
  const re = /\s*(?:([^\s=>/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?|(\/?>))/y, map = new Map();
  for (re.lastIndex = i; ;) {
    const m = re.exec(s);
    if (!m || m[0] === "") return null;
    if (m[5]) return map;
    if (map.has(m[1])) return null;
    map.set(m[1], m[2] ?? m[3] ?? m[4] ?? "");
  }
}

// CSS text (a <style> body or a style attribute) that sets no size and pulls in nothing. Comments are dropped first
// (`width/**/:` is still width), CDATA markers too. Any `&` (a character reference could spell `width`), `@import`,
// `url(` or backslash (CSS escape) fails; so does a size property name (not `stroke-width`, `line-height`: no
// letter, digit, `_` or `-` before the name) followed by `:`.
const SIZE_PROP = /(?:^|[^\w-])(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|zoom)\s*:/;
function cssOk(css) {
  css = css.toLowerCase();
  let t = "";
  for (let i = 0; ;) {
    const j = css.indexOf("/*", i);
    if (j < 0) { t += css.slice(i); break; }
    t += css.slice(i, j);
    const k = css.indexOf("*/", j + 2);
    if (k < 0) break;
    i = k + 2;
  }
  t = t.replace(/<!\[cdata\[|\]\]>/g, "");
  return !/[&\\]|@import|url\(/.test(t) && !SIZE_PROP.test(t);
}

// Whether the (lower-cased) SVG text is safe to draw as an image: see dimensions().
function svgSafe(low, attrs) {
  if (low.includes("<?xml-stylesheet") || low.includes("<!entity") || low.includes("<foreignobject") || low.includes(":foreignobject")
    || low.includes("http://www.w3.org/1999/xhtml")) return false;
  for (let i = low.indexOf("<!doctype"); i >= 0; i = low.indexOf("<!doctype", i + 9)) {
    const m = /[>[]/.exec(low.slice(i + 9));
    if (m && m[0] === "[") return false;
  }
  if (attrs.has("style") && !cssOk(attrs.get("style"))) return false;
  const open = /<(?:[a-z_][\w.-]*:)?style(?![\w.:-])/g, close = /<\/(?:[a-z_][\w.-]*:)?style\s*>/g;
  for (let m; (m = open.exec(low));) {
    const gt = low.indexOf(">", m.index);
    if (gt < 0) return false;
    if (low[gt - 1] === "/") { open.lastIndex = gt; continue; }
    close.lastIndex = gt;
    const c = close.exec(low), end = c ? c.index : low.length;
    if (!cssOk(low.slice(gt + 1, end))) return false;
    open.lastIndex = c ? c.index + c[0].length : low.length;
  }
  return true;
}

export function sniff(bytes, ext) {
  const f = format(bytes) ?? (isSvg(head(bytes)) ? "svg" : null);
  return f && f === (ext === "jpg" ? "jpeg" : ext) ? f : null;
}

// { width, height } from the header, null when unknown. svgCheck false (setting svg_check) skips svgSafe: an SVG then
// opens even when it could set its own size through CSS or load more than itself; its size still comes from the root.
export function dimensions(bytes, { svgCheck = true } = {}) {
  const f = format(bytes);
  let w = 0, h = 0;
  if (f === "ico") {
    // The directory: 16 bytes per entry from offset 6, byte 0 the width and byte 1 the height (0 means 256), the data
    // offset (u32 LE) at +12. An entry may hold a PNG or a BMP whose header says more than the directory, so that size counts
    // too; the largest entry wins. A payload we cannot see (behind the probe) could be such a PNG: unknown.
    const n = u16(bytes, 4);
    if (6 + 16 * n > bytes.length) return null;
    for (let i = 0; i < n; i++) {
      const e = 6 + 16 * i, off = bytes[e + 12] + bytes[e + 13] * 256 + bytes[e + 14] * 65536 + bytes[e + 15] * 16777216;
      let [ew, eh] = [bytes[e] || 256, bytes[e + 1] || 256];
      if (off + 16 > bytes.length) return null;
      if (MAGIC.png.every((v, k) => bytes[off + k] === v) && at(bytes, off + 4, "\x0d\x0a\x1a\x0a")) {
        // A PNG payload: the IHDR size counts, but only behind a real IHDR chunk type; else the size is unknown.
        if (off + 24 > bytes.length || !at(bytes, off + 12, "IHDR")) return null;
        [ew, eh] = [b32(bytes, off + 16), b32(bytes, off + 20)];
      } else {
        // A BMP payload: the BITMAPINFOHEADER holds biWidth and biHeight (twice the image height: XOR and AND mask)
        // and the decoder may use them instead of the directory, so the larger value counts.
        const bw = i32(bytes, off + 4), bh = Math.abs(i32(bytes, off + 8)) / 2;
        if (bw <= 0) return null;
        [ew, eh] = [Math.max(ew, bw), Math.max(eh, bh)];
      }
      if (ew * eh > w * h) [w, h] = [ew, eh];
    }
  } else if (f === "png") [w, h] = [b32(bytes, 16), b32(bytes, 20)];
  else if (f === "gif") [w, h] = [u16(bytes, 6), u16(bytes, 8)];
  else if (f === "bmp") {
    const headerSize = i32(bytes, 14);
    if (headerSize === 12 && bytes.length >= 26) [w, h] = [u16(bytes, 18), u16(bytes, 20)];
    else if (headerSize >= 40 && bytes.length >= 54) [w, h] = [i32(bytes, 18), Math.abs(i32(bytes, 22))];
  } else if (f === "webp") {
    if (at(bytes, 12, "VP8X")) [w, h] = [u24(bytes, 24) + 1, u24(bytes, 27) + 1];
    else if (at(bytes, 12, "VP8L")) { const v = b32(bytes.slice(21, 25).reverse(), 0); [w, h] = [(v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1]; }
    else if (at(bytes, 12, "VP8 ")) [w, h] = [u16(bytes, 26) & 0x3fff, u16(bytes, 28) & 0x3fff];
  } else if (f === "jpeg") {
    for (let i = 2; i + 8 < bytes.length;) {
      const m = bytes[i + 1];
      if (bytes[i] !== 0xff || m === 0xff) i++;
      else if (m === 0x01 || (m >= 0xd0 && m <= 0xd9)) i += 2;
      else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { [h, w] = [b16(bytes, i + 5), b16(bytes, i + 7)]; break; }
      else i += 2 + b16(bytes, i + 2);
    }
  } else {
    // An SVG opens as an image unless it could set its own size through CSS or load more than itself. The renderer
    // draws the real width and height, and any CSS size property (width, min-width, inline-size, zoom, ...) on the
    // root would win over the attributes, so a <style> element or a style attribute on the root is fine only if its
    // text sets no such property (svgStyleOk). Fail closed on everything else: xml-stylesheet, a DOCTYPE with an
    // internal subset or any entity, foreignObject, the XHTML namespace. The scan covers every byte we have (the
    // 64 KiB of the probe); load() sends an SVG larger than that to the text view, since a <style> could sit behind it.
    // A plain number (or px) is a size; a percentage or a missing value takes its size from the viewBox; any other
    // unit (mm, em, 1e5, ...) is no size, never a fall back to a small viewBox. Only the root's own attributes count.
    const text = head(bytes), at0 = svgStart(text), attrs = at0 >= 0 ? svgAttrs(text, at0) : null;
    if (!attrs || (svgCheck && !svgSafe(lower(bytes), attrs))) return null;
    const plain = /^\s*(\d+\.?\d*|\.\d+)(?:px)?\s*$/, percent = /^\s*(\d+\.?\d*|\.\d+)%\s*$/, num = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)";
    const kind = (v) => v === undefined || percent.test(v) ? "box" : plain.test(v) ? "num" : "bad";
    const [aw, ah] = [attrs.get("width"), attrs.get("height")], [kw, kh] = [kind(aw), kind(ah)];
    if (kw === "bad" || kh === "bad") return null;
    if (kw === "num" && kh === "num") [w, h] = [parseFloat(aw), parseFloat(ah)];
    else {
      const m = (attrs.get("viewBox") ?? "").match(new RegExp(`^\\s*${num}[\\s,]+${num}[\\s,]+(${num})[\\s,]+(${num})\\s*$`)), [bw, bh] = m ? [+m[1], +m[2]] : [0, 0];
      if (!(bw > 0 && bh > 0)) return null;
      // One plain size scales the other by the viewBox aspect ratio, as the renderer does.
      if (kw === "num") [w, h] = [parseFloat(aw), parseFloat(aw) * bh / bw];
      else if (kh === "num") [w, h] = [parseFloat(ah) * bw / bh, parseFloat(ah)];
      else [w, h] = [bw, bh];
    }
  }
  return +w > 0 && +h > 0 ? { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) } : null;
}
