import assert from "node:assert/strict";
import test from "node:test";
import { SpaceFolds, needsAttention } from "../mods/xmux-sidebar/state/folds.js";

function storage(value) {
  return {
    getItem: () => value,
    setItem(key, next) {
      assert.equal(key, "spaces.folded");
      value = next;
    },
  };
}

test("manual folds survive redraw and restart until focus changes tabs", () => {
  const store = storage();
  const folds = new SpaceFolds(store);
  folds.follow("tab1", "main");
  folds.toggle("main");
  folds.follow("tab1", "main");
  assert.ok(folds.ids.has("main"));
  const restored = new SpaceFolds(store);
  restored.follow("tab1", "main");
  restored.follow(null, null);
  assert.ok(restored.ids.has("main"));
  restored.follow("tab2", "main");
  assert.equal(new SpaceFolds(store).ids.size, 0);
});

test("batch follows clicked space, navigation reveals only its destination", () => {
  const folds = new SpaceFolds(storage("bad JSON"));
  const ids = ["main", "worktree", "remote"];
  folds.follow("one", "main");
  folds.toggle("main", ids);
  folds.follow("two", "remote");
  assert.deepEqual([...folds.ids], ["main", "worktree"]);
  folds.toggle("worktree", ids);
  assert.equal(folds.ids.size, 0);
});

test("summary checks nested errors as well as blocked agents", () => {
  const items = [{ tab: {} }, { a: { address: "a", status: "working" } }];
  const trees = new Map();
  assert.equal(needsAttention(items, trees), false);
  trees.set("a", [{ t: { status: "error" } }]);
  assert.equal(needsAttention(items, trees), true);
  items[1].a.status = "blocked";
  assert.equal(needsAttention(items, new Map()), true);
});
