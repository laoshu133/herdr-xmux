import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../lib/xmux/diagnostics.js", import.meta.url), "utf8");
function runtime() {
  let now = Date.now();
  const globalThis = {};
  class Clock extends Date { static now() { return now; } }
  function mod() {
    const writes = [];
    const localStorage = {
      getItem: () => writes.at(-1) ?? null,
      setItem: (_, value) => writes.push(value),
    };
    const record = runInNewContext(source.replace("export function", "function") + "\nrecordResult",
      { globalThis, localStorage, Date: Clock });
    return { writes, rows: () => JSON.parse(writes.at(-1)),
      emit: error => record("git.status", { folder: "/测试🚀" }, now, error) };
  }
  return { mod, advance: ms => { now += ms; } };
}

test("two mods share a rolling ten-write budget and report dropped events", () => {
  const { mod, advance } = runtime();
  const a = mod(), b = mod();
  for (let i = 0; i < 1000; i++) (i % 2 ? a : b).emit("error " + i);
  advance(59999);
  a.emit("still limited");
  assert.equal(a.writes.length + b.writes.length, 10);
  advance(1);
  b.emit("again");
  assert.equal(b.rows().at(-1).suppressedBefore, 991);
});

test("keep the newest 100 records within 64 KiB of serialized UTF-8", () => {
  const { mod, advance } = runtime();
  const a = mod();
  for (let i = 0; i < 110; i++) {
    a.emit(String(i));
    advance(60000);
  }
  assert.equal(a.rows().length, 100);
  for (let i = 0; i < 100; i++) {
    a.emit(i + '中文🚀"'.repeat(75));
    advance(60000);
  }
  assert.ok(a.rows().length < 100);
  assert.match(a.rows().at(-1).error, /^99/);
  assert.ok(a.writes.every(json => Buffer.byteLength(json) <= 65536));
});

test("healthy operations clean expired history without repeated writes", () => {
  const { mod, advance } = runtime();
  const a = mod();
  a.emit("offline");
  a.emit();
  advance(7 * 86400000);
  a.emit();
  assert.equal(a.writes.length, 2);
  advance(86400000);
  a.emit();
  a.emit();
  assert.deepEqual(a.rows(), []);
  assert.equal(a.writes.length, 3);
});
