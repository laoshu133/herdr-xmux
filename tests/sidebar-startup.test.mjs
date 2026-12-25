import assert from "node:assert/strict";
import test from "node:test";
import { Folds } from "../mods/xmux-sidebar/state/folds.js";
import { startupReady, cleanStartup } from "../mods/xmux-sidebar/state/startup.js";

const local = { name: null, layout: "ready" };
const offline = { name: "m4", layout: "unavailable" };
const day = 86400000;
function store() {
  const map = new Map();
  return { getItem: k => map.get(k), setItem: (k,v) => map.set(k,v) };
}

test("startup waits for machines and local layout, skips duplicate copies and reloads", () => {
  const runtime = {};
  const remote = [{ name: "m4", state: "connected" }];
  assert.equal(startupReady(runtime, null, [local]), false);
  assert.equal(startupReady(runtime, remote, [local]), false);
  assert.equal(startupReady(runtime, remote, [offline]), false);
  assert.equal(startupReady(runtime, remote, [local, { name: "m4", layout: "loading" }]), false);
  assert.equal(startupReady(runtime, remote, [local, offline]), true);
  assert.equal(startupReady(runtime, remote, [local, offline]), false);
  assert.equal(startupReady({}, remote, [local, offline]), true);
});

test("legacy machine arrays, groups and child terminal folds persist separately", () => {
  const storage = store();
  storage.setItem("machines.folded", '[null,"remote"]');
  const machines = new Folds(storage, "machines");
  machines.toggle(null);
  assert.deepEqual([...new Folds(storage, "machines").ids], ["remote"]);
  new Folds(storage, "groups").toggle("t1");
  assert.equal(new Folds(storage, "agents").has("t1"), false);
  new Folds(storage, "agents").toggle("t1");
  new Folds(storage, "groups").toggle("t1");
  assert.equal(new Folds(storage, "agents").has("t1"), true);
  assert.equal(new Folds(storage, "groups").has("t1"), false);
});

test("only confirmed absence ages records, offline machines and active nodes survive", () => {
  const storage = store();
  function folded(type, ids) {
    const state = new Folds(storage, type);
    state.toggle(ids[0], ids);
    return state;
  }
  const sidebar = {
    spaces: { machines: [offline], folded: folded("machines", [null,"gone","m4"]), machineOrder: ["gone","m4"] },
    folds: folded("spaces", ["s","old","m4/s","back"]),
    agents: {
      groupsFolded: folded("groups", ["pinned","sp-old","sp-m4/s","sec-4"]),
      agentsFolded: folded("agents", ["live","lost","ended","m4/a"]),
      pins: ["live","lost","ended","m4/a"], setPins(pins) { this.pins = pins; },
      changed: { lost: { at: 0 }, "m4/a": { at: 0 }, live: { at: 0 } },
    },
  };
  const view = {
    spaceByID: new Map([["s", {}]]), unordered: [{address:"live"}],
    terminals: [{address:"ended",state:"exited"},{address:"live",state:"live"}],
  };
  const start = n => cleanStartup(storage, sidebar, view, [local, offline], new Set(), n * day);
  start(1);
  assert.deepEqual(sidebar.agents.pins, ["live","lost","m4/a"]);
  assert.ok(sidebar.folds.has("old"));
  view.spaceByID.set("back", {});
  start(9);
  assert.deepEqual([...sidebar.folds.ids], ["s","m4/s","back"]);
  assert.deepEqual([...sidebar.agents.groupsFolded.ids], ["pinned","sp-m4/s","sec-4"]);
  assert.deepEqual([...sidebar.agents.agentsFolded.ids], ["live","m4/a"]);
  assert.deepEqual(sidebar.spaces.machineOrder, ["gone","m4"]);
  start(35);
  assert.deepEqual(sidebar.spaces.machineOrder, ["m4"]);
  assert.deepEqual([...sidebar.spaces.folded.ids], [null,"m4"]);
  assert.deepEqual(Object.keys(sidebar.agents.changed), ["m4/a","live"]);
  assert.deepEqual(JSON.parse(storage.getItem("sidebar.missing")), {});
});
