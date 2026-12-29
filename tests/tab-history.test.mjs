import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../mods/xmux-status/reopen.js", import.meta.url), "utf8");
const viewer = await readFile(new URL("../lib/xmux/file-preview.js", import.meta.url), "utf8");
const load = new Function("api", "const { machines, notify, panes, run, setShared, shared, spaces } = api;\n" +
  (viewer + "\n" + source).replace(/^import .+;\n/gm, "").replaceAll("export ", "") + "\nreturn ReopenTab;");
const file = { path: "/work/a.md", root: "/work", on: "m4" };
function fixture() {
  const calls = [];
  const shared = new Map();
  const home = { id: "s", active: true, machine: "m4" };
  let list = [home];
  let ready = true;
  const ReopenTab = load({
    machines: () => [{ name: "m4", layout: ready ? "ready" : "unavailable" }],
    spaces: () => list,
    panes: () => list.flatMap(s => s.tabs.map(t => t.id === "p"
      ? { tab: t.id, mod: "xmux-files" } : { tab: t.id, cwd: "/" + t.id })),
    run: (...args) => calls.push(args),
    notify: info => calls.push(["notify", info]),
    shared: key => shared.get(key),
    setShared: (key, value) => shared.set(key, value),
  });
  const tracker = new ReopenTab();
  function show(ids, active, space = home) {
    space.tabs = [...ids].map((id, i) => ({ id, name: id, named: true, index: i + 1, active: id === active }));
    if (tracker.previous) tracker.observe();
  }
  show("abc", "a");
  tracker.init({ timer: { every() {} } });
  return { calls, shared, tracker, show, home, list, disconnect() { ready = false; list = []; tracker.observe(); } };
}

test("closing a file preview returns to its source, ignoring positional fallback, then restores the file", () => {
  const { show, shared, calls, tracker } = fixture();
  shared.set("xmux-files.viewers", { v: { space: "s", tab: "p", file, bound: true } });
  show("abcp", "p");
  shared.delete("xmux-files.viewers");
  show("abc", "c");
  assert.deepEqual(calls.shift(), ["tab.select", { id: "a" }]);
  show("abc", "a");
  tracker.reopen();
  const [action, args] = calls.shift();
  assert.equal(action, "tab.new");
  assert.equal(args.mod, "xmux-files");
  assert.deepEqual(args.props.file, file);
  assert.equal(args.space, "s");
  assert.equal(calls.length, 0);
  show("apbc", "p");
  assert.deepEqual(calls, [["tab.move", { id: "p", index: 4 }]]);
});

test("visits survive reordering, background closes don't select, and undo is LIFO", () => {
  const { show, calls, tracker } = fixture();
  show("abc", "c");
  show("bac", "b");
  show("ba", "b");
  assert.deepEqual(calls, []);
  show("a", "a");
  tracker.reopen();
  assert.deepEqual(calls.shift(), ["tab.new", { space: "s", name: "b", folder: "/b" }]);
  show("ax", "x");
  assert.deepEqual(calls.shift(), ["tab.move", { id: "x", index: 1 }]);
  tracker.reopen();
  assert.deepEqual(calls.shift(), ["tab.new", { space: "s", name: "c", folder: "/c" }]);
  tracker.reopen();
  assert.equal(calls.shift()[0], "notify");
});

test("repeated active closes follow actual visits, skipping the host's automatic selections", () => {
  const { show, calls } = fixture();
  show("abcd", "d");
  show("abcd", "b");
  show("acd", "c");
  show("acd", "d");
  show("ac", "c");
  assert.deepEqual(calls, [["tab.select", { id: "d" }], ["tab.select", { id: "a" }]]);
});

test("switching Spaces preserves each history, and disconnection is not a close", () => {
  const { show, calls, list, home, disconnect, shared } = fixture();
  show("abc", "c");
  home.active = false;
  const other = { id: "other", active: true, machine: "m4" };
  list.push(other);
  show("ef", "f", other);
  home.active = true;
  other.active = false;
  show("abc", "c");
  show("ab", "b");
  assert.deepEqual(calls, [["tab.select", { id: "a" }]]);
  disconnect();
  assert.deepEqual(shared.get("xmux.closed-tabs").map(t => t.id), ["c"]);
});

test("reopening while offline keeps the saved terminal and never creates a local shell", () => {
  const { show, disconnect, shared, tracker, calls } = fixture();
  show("ab", "a");
  disconnect();
  tracker.reopen();
  assert.deepEqual(calls.map(([action]) => action), ["notify"]);
  assert.deepEqual(shared.get("xmux.closed-tabs").map(t => t.id), ["c"]);
});

test("the last tab can restore its Space, and a cancelled close is never recorded", () => {
  const { list, tracker, calls, show, shared } = fixture();
  tracker.observe();
  assert.equal(shared.has("xmux.closed-tabs"), false);
  show("a", "a");
  list.pop();
  tracker.reopen();
  assert.deepEqual(calls, [["space.new", { machine: "m4", name: undefined, folder: "/a", tab: "a" }]]);
});

test("a preview closed before binding can be immediately reopened", () => {
  const { home, show, shared, tracker, calls } = fixture();
  shared.set("xmux-files.viewers", { v: { space: "s", pending: true, at: Date.now(), file } });
  home.tabs = [...home.tabs.map(t => ({ ...t, active: false })),
    { id: "p", name: "a.md · v", active: true, index: 4 }];
  tracker.observe();
  show("abc", "a");
  tracker.reopen();
  assert.equal(calls[0]?.[0], "tab.new");
  assert.deepEqual(calls[0][1].props.file, file);
});
