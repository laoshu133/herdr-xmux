import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Folds, readState } from "../mods/xmux-sidebar/state/folds.js";
import { ReadMarks } from "../mods/xmux-sidebar/state/read-marks.js";
import * as gestures from "../mods/xmux-sidebar/interactions/drag.js";

async function load(file, names, deps) {
  const source = (await readFile(new URL("../mods/" + file + ".js", import.meta.url), "utf8"))
    .replace(/^(?:import|export \{)[\s\S]*?;\n/gm, "").replace(/^export (?:default )?/gm, "");
  return new Function("deps", `const { ${Object.keys(deps)} } = deps;\n${source}\nreturn {${names}};`)(deps);
}

async function fixture(machines = [{ name: "m", target: "work-host" }]) {
  const calls = [], data = new Map();
  const localStorage = { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v) };
  const a = { address: "m/t1", space_name: "demo", space: "s", tab: "tab", pane: "pane", status: "idle", tab_index: 1 };
  const parent = { ...a, turn: 4, state: "live" };
  const child = { address: "m/t2", parent: a.address, status: "done", turn: 1, state: "live" };
  const space = { id: "s", name: "demo", tabs: [{ id: "tab" }] };
  const ps = [{ pane: a.pane, terminal: a.address, tab: a.tab, cwd: "/demo", branch: "main" }];
  const cx = { notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {} }),
    timer: { every() {}, after() {} }, write_to_clipboard: text => calls.push(text) };
  let overlay;
  const deps = { resolveCommand: async () => "/bin/code", ...gestures, Folds, ReadMarks, readState, localStorage, ScrollRows: class {},
    agents: () => [a], terminals: () => [parent, child], spaces: () => [space], panes: () => ps,
    focused: () => ({ tab: a.focused ? a.tab : "other" }), narrow: () => false,
    shared: () => undefined, focusedChildPreview: () => null, placeKeptTabs() {},
    keepDestination: () => ({ space }), keepChildTerminal: address => calls.push(["keep", address]),
    hc: async args => {
      calls.push(["hc", args]);
      return { code: 0, stdout: JSON.stringify({ machines }) };
    },
    notify: message => calls.push(["notify", message]),
    exec: async (...args) => { calls.push(args); return { code: 0 }; },
    window: () => ({ platform: "macos" }), run: (...args) => calls.push(args),
    openOverlay: spec => { overlay = { overlay: "popup", ...spec.props }; },
    closeOverlay: id => calls.push(["close", id]), props: () => overlay,
    tabLead: () => ps[0], automaticTabTitle: () => "Task" };
  const vscode = await load("xmux-sidebar/shared/vscode", "openInVsCode", deps);
  const menu = await load("xmux-sidebar/views/context-menu", "openMenu, ContextMenu, item, submenu, danger", deps);
  const actions = await load("xmux-sidebar/views/row-actions",
    "agentActions, childActions, groupActions, machineActions, spaceActions", { ...deps, ...menu, ...vscode });
  const { Agents, kidStatus } = await load("xmux-sidebar/views/agents", "Agents, kidStatus", { ...deps, ...menu, ...actions });
  const owner = new Agents();
  owner.init({}, cx);
  return { a, parent, child, ps, space, cx, calls, localStorage, owner, kidStatus, read: () => owner.readView(cx),
    ...menu, ...actions };
}

const items = groups => groups.flat().filter(Boolean);
const find = (groups, label) => items(groups).find(i => i.label === label);

test("opening an Agent menu cancels drag without focusing and Copy As stays on the captured target", async () => {
  const { owner, a, read, cx, calls, ContextMenu } = await fixture();
  owner.tabDrag = { active: true };
  owner.showAgentMenu(a, read(), cx);
  assert.equal(owner.tabDrag, null);
  assert.equal(owner.menuId, a.address);
  assert.deepEqual(calls, []);
  const menu = new ContextMenu();
  menu.init({}, cx);
  const rows = menu.menu.groups;
  const copies = rows.find(group => group[0].label === "Copy ID");
  assert.deepEqual(copies.map(i => i.label), ["Copy ID", "Copy Address", "Copy As"]);
  copies[0].run(cx);
  copies[1].run(cx);
  const more = find(rows, "Copy As");
  menu.choose(more, 5, cx);
  assert.deepEqual(menu.page.children.map(i => i.label), ["Name", "Path", "Agent Path", "Space Name", "Branch"]);
  menu.back(cx);
  assert.equal(menu.at, 5);
  menu.choose(more, 5, cx);
  menu.choose(find(menu.page.children, "Agent Path"), 3, cx);
  assert.deepEqual(calls, ["t1", "m/t1", "m/demo/1", ["close", "popup"]]);
  menu.close();
  assert.equal(owner.menuId, null);
});

test("an idle Agent held in Done offers Mark as Unread in both menus", async () => {
  const { owner, a, parent, read, cx, ContextMenu } = await fixture();
  a.status = parent.status = "done";
  assert.equal(read().groups[0].label, "Done");
  a.focused = true;
  a.status = "idle";
  const view = read();
  assert.equal(view.groups[0].label, "Done");
  for (const top of [false, true]) {
    if (top) owner.showTabMenu(a.space, a.tab, a.pane, view, cx);
    else owner.showAgentMenu(view.unordered[0], view, cx);
    const menu = new ContextMenu();
    menu.init({}, cx);
    const rows = menu.menu.groups;
    assert.equal(find(rows, "Mark as Read"), undefined);
    const unread = find(rows, "Mark as Unread");
    assert.ok(unread);
    if (top) unread.run();
    menu.close();
  }
  a.focused = false;
  assert.equal(read().unordered[0].status, "done");
});

test("manual unread persists, follows Done hold, clears immediately on explicit read and expires on a new turn", async () => {
  const { owner, a, parent, read, localStorage, agentActions } = await fixture();
  const action = label => {
    const view = read();
    return find(agentActions(owner, view.unordered[0], view), label);
  };
  action("Mark as Unread").run();
  owner.marks = new ReadMarks(localStorage);
  assert.equal(read().groups[0].label, "Done");
  assert.equal(a.status, "idle");
  a.focused = true;
  assert.equal(read().groups[0].label, "Done");
  a.focused = false;
  assert.equal(read().groups[0].label, "Idle");
  action("Mark as Unread").run();
  assert.equal(read().groups[0].label, "Done");
  a.focused = true;
  assert.equal(action("Mark as Read"), undefined);
  action("Mark as Unread").run();
  action("Mark as Read").run();
  assert.equal(read().groups[0].label, "Idle");
  action("Mark as Unread").run();
  assert.equal(read().groups[0].label, "Done");
  const stale = action("Mark as Read");
  parent.turn++;
  parent.status = a.status = "working";
  stale.run();
  assert.equal(action("Mark as Unread"), undefined);
  assert.equal(read().groups[0].label, "Working");
  assert.deepEqual(owner.marks.entries, {});
});

test("child actions are independent, require confirmation and recheck placement before terminating", async () => {
  const { child, ps, owner, read, childActions, kidStatus, calls, a } = await fixture();
  read();
  const rows = childActions(owner, child, "done", "Child", a);
  find(rows, "Mark as Read").run();
  const view = read();
  assert.equal(kidStatus(view.trees.get(a.address)[0].t), "idle");
  assert.equal(view.groups[0].label, "Idle");
  const terminate = find(rows, "Terminate Agent…");
  assert.equal(terminate.run, undefined);
  terminate.confirm[0].run();
  assert.deepEqual(calls, []);
  find(rows, "Open as Tab").run();
  ps.push({ pane: "child", terminal: child.address });
  terminate.confirm[1].run();
  assert.deepEqual(calls, [["keep", child.address]]);
  ps.pop();
  terminate.confirm[1].run();
  assert.deepEqual(calls.at(-1), ["terminal.kill", { terminal: child.address }]);
});

test("group actions only read current members and only change folds in this view", async () => {
  const { owner, a, parent, child, read, groupActions } = await fixture();
  a.status = parent.status = "done";
  const view = read();
  const rows = groupActions(owner, view.groups[0], view);
  owner.groupsFolded.toggle("other");
  find(rows, "Collapse All Groups").run();
  find(rows, "Expand All Groups").run();
  assert.deepEqual([...owner.groupsFolded.ids], ["other"]);
  find(rows, "Mark All as Read").run();
  assert.equal(read().groups[0].label, "Idle");
  assert.equal(owner.marks.entries[child.address], undefined);
});

test("menu targets a specific split, and Show as Child needs a live parent", async () => {
  const { owner, a, parent, child, read, ps, agentActions, calls } = await fixture();
  parent.parent = "m/t0";
  child.address = parent.parent;
  child.parent = null;
  ps.push({ tab: a.tab, terminal: child.address, pane: "second" });
  const view = read();
  view.reveal = space => calls.push(space.id);
  const rows = agentActions(owner, a, view);
  find(rows, "Reveal in Spaces").run();
  find(rows, "Split Down").run();
  find(rows, "Close Pane").run();
  find(rows, "Show as Child").run();
  assert.deepEqual(calls, ["s", ["pane.split", { pane: "pane", direction: "down" }],
    ["pane.close", { pane: "pane" }], ["terminal.park", { terminal: a.address }]]);
  child.state = "ended";
  assert.equal(find(agentActions(owner, a, view), "Show as Child"), undefined);
});

test("Space and Machine menus respect remote paths and preserve worktree operations", async () => {
  const { space, spaceActions, machineActions, localStorage, calls } = await fixture();
  const owner = { folded: new Folds(localStorage, "machines"), visibleMachines: [null, "m"] };
  const rows = machineActions(owner, "m", true);
  find(rows, "Collapse All Machines").run();
  assert.deepEqual([...owner.folded.ids], [null, "m"]);
  find(rows, "New Space…").run();
  assert.deepEqual(calls, [["space.new", { machine: "m" }]]);
  const local = spaceActions(space, { linked: true }, "/demo");
  assert(find(local, "Reveal in Finder"));
  const code = find(local, "Open in VSCode");
  assert(!code.children);
  await code.run();
  assert.deepEqual(calls.at(-1), ["/bin/code", ["/demo"], {}]);
  assert(find(local, "Remove Worktree…"));
  const remote = spaceActions({ ...space, machine: "m" }, null, "/项目/a b#c'd");
  assert.deepEqual(items(remote).map(i => i.label),
    ["New Tab…", "Rename Space…", "Copy Path", "Open in VSCode", "Close Space"]);
  assert.equal(calls.length, 2);
  await find(remote, "Open in VSCode").run();
  assert.deepEqual(calls.slice(2), [
    ["hc", ["machine", "ls", "--json"]],
    ["/bin/code", ["--remote", "ssh-remote+work-host", "/项目/a b#c'd"], {}],
  ]);
});

test("remote Space with missing or relayed SSH target never opens a local folder", async () => {
  for (const machines of [[], [{ name: "m" }], [{ name: "m", target: "host", via: "relay" }]]) {
    const { spaceActions, calls } = await fixture(machines);
    const rows = spaceActions({ id: "s", machine: "m" }, null, "/demo");
    await find(rows, "Open in VSCode").run();
    assert.deepEqual(calls.map(([name]) => name), ["hc", "notify"]);
    assert.match(calls[1][1].body, /No SSH target is configured for m/);
  }
});

test("attention counts honor local marks only for the matching idle or finished turn", async () => {
  const { a, parent, child } = await fixture();
  const mark = { turn: parent.turn, unread: true };
  const { WorkspaceStatus } = await load("xmux-status/main", "WorkspaceStatus", {
    View: class {}, agents: () => [a], terminals: () => [parent, child],
    shared: () => ({ order: [a.address], marks: { [a.address]: mark } }),
  });
  const status = new WorkspaceStatus();
  const states = () => status.orderedAgents().map(entry => entry.status);
  assert.deepEqual(states(), ["done", "idle"]);
  a.status = "blocked";
  assert.deepEqual(states(), ["blocked", "idle"]);
  a.status = "done";
  mark.unread = false;
  assert.deepEqual(states(), ["idle", "idle"]);
  parent.turn++;
  assert.deepEqual(states(), ["done", "idle"]);
});

test("an open menu cannot mark a later turn or terminate a reparented child", async () => {
  const { owner, a, read, parent, child, agentActions, childActions, calls } = await fixture();
  const rows = agentActions(owner, a, read());
  const children = childActions(owner, child, "done", "Child", a);
  parent.turn++;
  child.parent = "new-parent";
  find(rows, "Mark as Unread").run();
  find(children, "Terminate Agent…").confirm[1].run();
  assert.deepEqual(owner.marks.entries, {});
  assert.deepEqual(calls, []);
});

test("Copy As opens on hover, ignores fly-bys and keeps keyboard navigation inside the submenu", async () => {
  const { owner, a, read, cx, calls, ContextMenu } = await fixture();
  owner.showAgentMenu(a, read(), cx);
  const menu = new ContextMenu();
  menu.init({}, cx);
  const entries = items(menu.menu.groups);
  const index = entries.findIndex(entry => entry.label === "Copy As");
  const more = entries[index];
  const timers = [];
  cx.timer.after = (_, fn) => timers.push(fn);
  menu.hover(more, index, true, cx);
  menu.hover(more, index, false, cx);
  timers.shift()(cx);
  assert(!menu.page);
  menu.hover(more, index, true, cx);
  timers.shift()(cx);
  assert.equal(menu.page, more);
  menu.hover(entries[0], 0, true, cx);
  menu.hover(entries[0], 0, false, cx);
  timers.shift()(cx);
  assert.equal(menu.page, more);
  const key = key => menu.keyDown({ key }, entries, cx);
  key("down");
  assert.equal(menu.childAt, 0);
  key("left");
  assert.equal(menu.at, index);
  assert(!menu.page);
  key("right");
  key("down");
  key("enter");
  assert.deepEqual(calls, ["/demo", ["close", "popup"]]);
  menu.close();
});

test("top tabs reuse the sidebar menu for the matching split, with native fallback for plain tabs", async () => {
  const { owner, a, ps, space, read, cx, ContextMenu, calls } = await fixture();
  const fallback = [];
  const { registerTabMenu, openTabMenu } = await load("xmux-tabs/shared/tab-menu", "registerTabMenu, openTabMenu",
    { openOverlay: spec => fallback.push(spec) });
  const view = read();
  const second = { ...a, address: "m/t3", pane: "second" };
  ps.push({ pane: second.pane, terminal: second.address, tab: a.tab });
  view.panesByTab.set(a.tab, ps);
  view.unordered.push(second);
  const old = registerTabMenu(() => false);
  const unregister = registerTabMenu((space, tab, pane, event) => owner.showTabMenu(space, tab, pane, view, event));
  old();
  try {
    openTabMenu(space, space.tabs[0], ps[1], cx);
    const menu = new ContextMenu();
    menu.init({}, cx);
    assert.equal(menu.menu.id, second.address);
    const labels = items(menu.menu.groups).map(row => row.label);
    assert(!labels.includes("Move to Space"));
    assert.deepEqual(calls, []);
    menu.close();
    owner.showAgentMenu(second, view, cx);
    const sidebar = new ContextMenu();
    sidebar.init({}, cx);
    assert.deepEqual(items(sidebar.menu.groups).map(row => row.label), labels);
    sidebar.close();
    openTabMenu(space, { id: "shell" }, null, cx);
    assert.deepEqual(fallback.map(spec => spec.props.target), [{ id: "shell", space: space.id }]);
  } finally {
    unregister();
  }
});

test("hover never opens a termination confirmation or executes it", async () => {
  const { owner, child, a, read, cx, childActions, openMenu, ContextMenu, calls } = await fixture();
  read();
  openMenu(owner, child.address, childActions(owner, child, "done", "Child", a), cx);
  const menu = new ContextMenu();
  menu.init({}, cx);
  const entries = items(menu.menu.groups);
  const entry = entries.at(-1);
  menu.hover(entry, entries.length - 1, true, cx);
  assert(!menu.confirmation && !menu.page);
  menu.choose(entry, entries.length - 1, cx);
  assert.equal(menu.confirmation.confirm[menu.at].label, "Cancel");
  menu.keyDown({ key: "escape" }, entry.confirm, cx);
  assert(!menu.confirmation);
  assert.deepEqual(calls, []);
  menu.close();
});

test("Open in VSCode keeps the popup alive through SSH lookup and launch", async () => {
  const { owner, cx, calls, ContextMenu, openMenu, spaceActions } = await fixture([{ name: "m4", target: "m4" }]);
  const space = { id: "m4/s", machine: "m4" };
  const rows = spaceActions(space, null, "/Users/xiaomi/works/ccc-xm");
  openMenu(owner, space.id, rows, cx);
  const menu = new ContextMenu();
  menu.init({}, cx);
  const entries = items(menu.menu.groups);
  const code = find(rows, "Open in VSCode");
  const task = menu.choose(code, entries.indexOf(code), cx);
  assert.deepEqual(calls.map(([op]) => op), ["hc"]);
  await task;
  assert.deepEqual(calls, [
    ["hc", ["machine", "ls", "--json"]],
    ["/bin/code", ["--remote", "ssh-remote+m4", "/Users/xiaomi/works/ccc-xm"], {}],
    ["close", "popup"],
  ]);
  menu.close();
});

test("Agent tab and sidebar menus use the pane working directory on the right SSH host", async () => {
  const { owner, space, a, read, cx, calls, ContextMenu } = await fixture();
  space.machine = "m";
  const view = read();
  for (const top of [true, false]) {
    if (top) owner.showTabMenu(a.space, a.tab, a.pane, view, cx);
    else owner.showAgentMenu(a, view, cx);
    const menu = new ContextMenu();
    menu.init({}, cx);
    await find(menu.menu.groups, "Open in VSCode").run();
    assert.deepEqual(calls.at(-1), ["/bin/code", ["--remote", "ssh-remote+work-host", "/demo"], {}]);
    menu.close();
  }
});
