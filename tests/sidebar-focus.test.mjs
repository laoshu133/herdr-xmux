import assert from "node:assert/strict";
import test from "node:test";
import { Folds, SpaceFolds } from "../mods/xmux-sidebar/state/folds.js";
import { followFocus, focusRow } from "../mods/xmux-sidebar/state/focus.js";

function fixture(tab = "spaces") {
  const storage = { getItem() {}, setItem() {} };
  const lists = {
    tab, folds: new SpaceFolds(storage),
    spaces: { settings: { combined: true }, folded: new Folds(storage, "machines") },
    agents: { groupsFolded: new Folds(storage, "groups"), agentsFolded: new Folds(storage, "agents") },
  };
  const space = { id: "work", machine: "m4" };
  const agents = ["left", "right"].map(pane => ({ pane, tab: "split", address: "m4/" + pane }));
  const view = {
    focus: { pane: "left", tab: "split", terminal: "m4/left" },
    unordered: agents, tabs: new Map([["split", { space }], ["file", { space }]]),
    trees: new Map([["m4/right", [{ t: { address: "m4/child" } }]]]),
    groups: [{ id: "done", members: agents }],
  };
  lists.spaces.folded.set(["m4", "m5"], true);
  lists.folds.set(["work", "other"], true);
  lists.agents.groupsFolded.set(["done", "pinned"], true);
  lists.agents.agentsFolded.set(["m4/right"], true);
  const follow = address => followFocus(lists, view, address);
  assert.equal(follow(), undefined);
  return { lists, view, follow };
}

test("pane changes reveal the right split exactly once and leave unrelated folds intact", () => {
  const { lists, view, follow } = fixture();
  assert.ok(lists.folds.has("work"));
  view.focus = { pane: "right", tab: "split", terminal: "m4/right" };
  const target = follow();
  assert.equal(focusRow([{ spaceId: "work" }, { address: "m4/left" }, { address: "m4/right" }], target), 2);
  assert.deepEqual([...lists.folds.ids], ["other"]);
  assert.deepEqual([...lists.spaces.folded.ids], ["m5"]);
  lists.folds.toggle("work");
  assert.equal(follow(), undefined);
  assert.ok(lists.folds.has("work"));
  assert.equal(follow("m4/right").address, "m4/right");
  assert.ok(!lists.folds.has("work"));
});

test("a plain file tab targets its own row or the Space on the compact rail", () => {
  const { view, follow } = fixture();
  view.focus = { tab: "file", pane: "viewer", terminal: null };
  const target = follow();
  assert.equal(focusRow([{ spaceId: "work" }, { tabId: "file" }], target), 1);
  assert.equal(focusRow([{ spaceId: "work" }], target), 0);
  assert.equal(focusRow([{ address: "m4/left" }], target), -1);
});

test("Agent attention expands the group and parent, without unfolding hidden Spaces", () => {
  const { lists, view, follow } = fixture("agents");
  const target = follow("m4/child");
  assert.equal(target.address, "m4/child");
  assert.deepEqual([...lists.agents.groupsFolded.ids], ["pinned"]);
  assert.ok(!lists.agents.agentsFolded.has("m4/right"));
  assert.ok(lists.folds.has("work"));
  view.collapsed = true;
  assert.equal(follow("m4/child").address, "m4/right");
});

test("pinned children reveal above Spaces, while preview and dialog focus leave scrolling alone", () => {
  const { lists, view, follow } = fixture();
  view.groups[0].id = "pinned";
  view.preview = "m4/child";
  assert.equal(follow(), undefined);
  view.preview = null;
  view.focus = { tab: "split", pane: null, terminal: "dialog" };
  assert.equal(follow(), undefined);
  view.focus = { tab: "split", pane: "right", shown: "m4/child" };
  assert.equal(follow().address, "m4/child");
  assert.ok(!lists.agents.groupsFolded.has("pinned"));
  assert.ok(lists.folds.has("work") && lists.spaces.folded.has("m4"));
});
