import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import test from "node:test";
import { ReadMarks } from "../mods/xmux-sidebar/state/read-marks.js";
import * as foldState from "../mods/xmux-sidebar/state/folds.js";
import * as gestures from "../mods/xmux-sidebar/interactions/drag.js";
import * as hostingCli from "../lib/xmux/hosting-cli.js";
import * as imageFormat from "../lib/xmux/image-format.js";

async function moduleAt(path, names, deps = {}, clock = Date) {
  if (path.endsWith("/views/agents.js")) deps = { ReadMarks, ...gestures, ...foldState, ...deps };
  if (path.endsWith("/git-status.js")) deps = { recordResult() {}, ...deps };
  const source = (await readFile(new URL(path, import.meta.url), "utf8"))
    .replace(/^(?:import|export \{)[\s\S]*?;\n/gm, "").replace(/^export (?:default )?/gm, "");
  return new Function("deps", "Date", `const { ${Object.keys(deps).join(",")} } = deps;\n${source}\nreturn {${names.join(",")}};`)(deps, clock);
}

test("PRs and the sidebar use the same CLI and host overrides", async () => {
  const files = new Map([
    ["/app/mods/xmux-branch-pr/mod.json", JSON.stringify({ settings: {
      refresh: { every: "25s" }, tools: { github: "/global/gh", gitlab: "/global/glab" }, hosts: [],
    } })],
    ["/app/data/xmux-branch-pr/settings.json", JSON.stringify({
      tools: { gitlab: "/local/glab" }, hosts: [{ remote: "git-alias", kind: "gitlab", host: "code.example" }],
    })],
  ]);
  const { loadSettings } = await moduleAt("../lib/xmux/settings.js", ["loadSettings"], {
    appHome: () => "/app", readTextFile: async (path) => files.get(path) ?? null,
  });
  const { loadPRSettings } = await moduleAt("../lib/xmux/pr-settings.js", ["loadPRSettings"], { loadSettings });
  const panel = await loadPRSettings({ refresh: { every: "60s" } });
  const sidebar = await loadPRSettings();
  assert.deepEqual(panel.problems, []);
  assert.deepEqual(panel.settings.refresh, { every: "25s" });
  assert.deepEqual(panel.settings.tools, { github: "/global/gh", gitlab: "/local/glab" });
  assert.deepEqual(sidebar.settings, { tools: panel.settings.tools, hosts: panel.settings.hosts });
  assert.equal(sidebar.settings.hosts[0].host, "code.example");

  files.set("/app/data/xmux-branch-pr/settings.json", '{"hosts":{} }');
  const invalid = await loadPRSettings();
  assert.ok(invalid.problems.includes("hosts should be an array"));
  assert.deepEqual(invalid.settings.hosts, []);
});

test("Git footer reads all status markers from a single worktree scan", async () => {
  const calls = [];
  const exec = async (...args) => {
    calls.push(args);
    if (args[1][0] === "rev-parse") return { code: 0, stdout: "/project\n" };
    return { code: 0, stdout: ["# branch.oid abcdef0", "# branch.head topic",
      "# branch.upstream origin/topic", "# branch.ab +2 -1",
      "1 MM N... 100644 100644 100644 abc def staged-and-unstaged",
      "u UU N... 100644 100644 100644 100644 abc def abc conflict", "? untracked\nfile", ""].join("\0") };
  };
  const { readGitStatus } = await moduleAt("../lib/xmux/git-status.js", ["readGitStatus"], { exec });
  const { GitFooter } = await moduleAt("../mods/xmux-status/git-footer.js", ["GitFooter"], {
    window: () => ({ active: true }),
    activeWorkspace: () => ({ folder: "/project", machine: "remote", branch: "topic" }),
    readGitStatus,
    peekQuery: () => undefined,
    cachedQuery: (_key, _ttl, load) => load(),
  });
  const footer = new GitFooter();
  const jobs = [];
  const cx = { notify() {}, spawn: (job) => jobs.push(job(cx)) };
  footer.refresh(cx);
  await Promise.all(jobs);
  assert.deepEqual(footer.status, {
    branch: "topic", oid: "abcdef0", upstream: "origin/topic", ahead: 2, behind: 1,
    conflicted: true, modified: true, untracked: true,
  });
  assert.equal(calls.length, 2);
  const [command, args, options] = calls[1];
  assert.equal(command, "git");
  assert.ok(args.includes("status"));
  assert.equal(options.cwd, "/project");
  assert.equal(options.on, "remote");
});

test("Files, Changes and the status footer share Git scans within one machine and worktree", async () => {
  const calls = [];
  const pending = deferred();
  const root = "/shared-worktree";
  const status = [
    "# branch.oid (initial)", "# branch.head main",
    "1 .M N... 100644 100644 100644 abc def tracked file",
    "u AA N... 000000 100644 100644 100644 abc def abc conflict file",
    "? name\nwith a newline", "",
  ].join("\0");
  const exec = (_command, args, { cwd, on }) => {
    if (args[0] === "rev-parse") return { code: 0, stdout: root + "\n" };
    calls.push([cwd, on]);
    return pending.promise;
  };
  const [files, changes, footer] = await Promise.all(["xmux-files", "xmux-changes", "xmux-status"].map((mod) =>
    moduleAt(`../mods/${mod}/shared/git-status.js`, ["readWorktreeStatus", "invalidateWorktreeStatus", "readGitStatus"], { exec }),
  ));
  const fromFiles = files.readWorktreeStatus(root, null);
  const fromChanges = changes.readWorktreeStatus(root, null);
  const fromFooter = footer.readGitStatus(root + "/subdir", null);
  const remote = changes.readWorktreeStatus(root, "m4");
  const another = files.readWorktreeStatus(root + "-other", null);
  assert.equal(fromFiles, fromChanges);
  assert.notEqual(fromChanges, remote);
  assert.notEqual(fromFiles, another);
  pending.resolve({ code: 0, stdout: status });
  const [scan] = await Promise.all([fromFiles, fromChanges, remote, another]);
  assert.equal(await fromFooter, scan.status);
  assert.deepEqual(calls, [[root, null], [root, "m4"], [root + "-other", null]]);
  assert.deepEqual([...scan.files], [["tracked file", " M"], ["conflict file", "AA"], ["name\nwith a newline", "??"]]);
  assert.equal(scan.porcelain, [" M tracked file", "AA conflict file", "?? name\nwith a newline"].join("\0"));

  changes.invalidateWorktreeStatus(root, null);
  assert.notEqual(files.readWorktreeStatus(root, null), fromFiles);
  assert.equal(changes.readWorktreeStatus(root, "m4"), remote);
  await files.readWorktreeStatus(root, null);
  assert.equal(calls.length, 4);
});

test("one shared Git failure can recover under another mod", async () => {
  let calls = 0;
  const exec = () => ++calls === 1 ? { code: 1, stderr: "offline" } : { code: 0, stdout: "" };
  const events = [];
  const [files, sidebar] = await Promise.all(["xmux-files", "xmux-sidebar"].map(async mod => {
    const localStorage = { getItem: () => null, setItem: (_, value) => events.push([mod, JSON.parse(value)[0].event]) };
    const { recordResult } = await moduleAt(`../mods/${mod}/shared/diagnostics.js`, ["recordResult"], { localStorage });
    return moduleAt(`../mods/${mod}/shared/git-status.js`, ["readWorktreeStatus"], { exec, recordResult });
  }));
  const first = files.readWorktreeStatus("/diagnostics", null);
  assert.equal(first, sidebar.readWorktreeStatus("/diagnostics", null));
  await assert.rejects(first, /offline/);
  await sidebar.readWorktreeStatus("/diagnostics", null);
  await files.readWorktreeStatus("/diagnostics", null);
  assert.equal(calls, 2);
  assert.deepEqual(events, [["xmux-files", "failed"], ["xmux-sidebar", "recovered"]]);
});

test("an invalidated Git scan finishes without restarting or borrowing its timer", async () => {
  const requests = [];
  const { readWorktreeStatus, invalidateWorktreeStatus } = await moduleAt(
    "../lib/xmux/git-status.js", ["readWorktreeStatus", "invalidateWorktreeStatus"], {
      exec() {
        const request = deferred();
        requests.push(request);
        return request.promise;
      },
    });
  const schedule = [];
  const timer = { after: (delay) => {
    schedule.push(delay);
    return { cancel() {} };
  } };
  const status = (branch) => ({ code: 0, stdout: "# branch.head " + branch + "\0" });
  const root = "/worktree-invalidated-in-flight";
  const first = readWorktreeStatus(root, null, timer);
  await Promise.resolve();
  invalidateWorktreeStatus(root, null);
  requests[0].resolve(status("first"));
  await new Promise(setImmediate);
  assert.equal(requests.length, 1);
  assert.equal((await first).status.branch, "first");

  const prior = readWorktreeStatus(root, null, timer);
  await Promise.resolve();
  invalidateWorktreeStatus(root, null);
  const replacement = readWorktreeStatus(root, null);
  await Promise.resolve();
  requests[1].resolve(status("prior"));
  await new Promise(setImmediate);
  assert.equal(requests.length, 3);
  assert.equal(schedule.length, 2);
  requests[2].resolve(status("replacement"));
  assert.equal(await prior, await replacement);
  assert.equal((await replacement).status.branch, "replacement");
});

test("a live Changes view can expire a Git scan stranded by another view", async () => {
  const abandoned = deferred();
  const root = "/worktree-with-abandoned-scan";
  let reads = 0;
  const exec = () => ++reads === 1 ? abandoned.promise : { code: 0, stdout: "# branch.head main\0" };
  const clock = { now: () => 100 };
  const [files, changes] = await Promise.all(["xmux-files", "xmux-changes"].map((mod) =>
    moduleAt(`../mods/${mod}/shared/git-status.js`, ["readWorktreeStatus"], { exec }, clock),
  ));
  const timers = [];
  const timer = { after(delay, callback) {
    const task = { delay, callback, cancel() { this.cancelled = true; } };
    timers.push(task);
    return task;
  } };

  const owner = files.readWorktreeStatus(root, null);
  const waiting = changes.readWorktreeStatus(root, null, timer);
  assert.equal(waiting, owner);
  assert.equal(timers[0].delay, 11000);
  const failure = assert.rejects(waiting, /Git read timed out/);
  timers[0].callback();
  await failure;

  const fresh = await changes.readWorktreeStatus(root, null, timer);
  assert.equal(fresh.status.branch, "main");
  assert.equal(timers[1].cancelled, true);
  abandoned.resolve({ code: 0, stdout: "# branch.head stale\0" });
  await abandoned.promise;
  assert.equal(await files.readWorktreeStatus(root, null, timer), fresh);
  assert.equal(reads, 2);
});

test("Git footer ignores results for a checkout the user has left", async () => {
  const old = deferred();
  const updates = [];
  let workspace = { id: "a", folder: "/project", machine: "remote", branch: "main" };
  const { GitFooter } = await moduleAt("../mods/xmux-status/git-footer.js", ["GitFooter"], {
    window: () => ({ active: true }),
    activeWorkspace: () => workspace,
    window: () => ({ active: true }),
    peekQuery: () => undefined,
    cachedQuery: (key) => key.includes("remote") ? old.promise : Promise.resolve({ branch: "topic" }),
  });
  const git = new GitFooter();
  const cx = { notify() {}, spawn: (fn) => updates.push(fn(cx)) };
  git.refresh(cx);
  git.refresh(cx);
  assert.equal(updates.length, 1);
  workspace = { id: "b", folder: "/project", machine: null, branch: "topic" };
  git.refresh(cx);
  await updates[1];
  old.resolve({ branch: "main" });
  await updates[0];
  assert.deepEqual(git.status, { branch: "topic" });
});

test("switching Space renders its cached Git markers and schedules an immediate refresh", async () => {
  const first = { folder: "/first", branch: "main" };
  const next = { folder: "/next", branch: "main", machine: "remote" };
  const text = [], scheduled = [];
  const node = new Proxy({}, { get: (_target, key) => (child) => {
    if (key === "child" && typeof child === "string") text.push(child);
    return node;
  } });
  const key = JSON.stringify(["status-git", "remote", "/next", "main"]);
  const { GitFooter } = await moduleAt("../mods/xmux-status/git-footer.js", ["GitFooter"], {
    window: () => ({ active: true }),
    div: () => node, svg: () => node, h_flex: () => node,
    activeWorkspace: () => first,
    peekQuery: (candidate) => candidate === key ? { branch: "main", ahead: 5 } : undefined,
  });
  const footer = new GitFooter();
  footer.key = JSON.stringify(["status-git", null, "/first", "main"]);
  footer.status = { branch: "main", behind: 72 };
  const cx = { timer: { after: (delay, callback) => scheduled.push([delay, callback]) } };
  footer.render(next, {}, cx);
  footer.render(next, {}, cx);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0][0], 0);
  assert.ok(text.includes("⇡5"));
  assert.ok(!text.includes("⇣72"));
});

test("the tab bar reserves only the space still occupied by macOS controls", async () => {
  const { tabBarInset } = await moduleAt("../mods/xmux-tabs/views/tab-bar.js", ["tabBarInset"]);
  const sidebar = { id: "sidebar", size: { px: 48 } };
  const layout = { traffic_lights: [12, 11], children: [sidebar] };
  const window = { platform: "macos", titlebar: "none", fullscreen: false };
  assert.equal(tabBarInset(layout, window), 28);
  assert.equal(tabBarInset(layout, window, 0.8), 47);
  sidebar.hidden = true;
  assert.equal(tabBarInset(layout, window), 76);
  assert.equal(tabBarInset(layout, { ...window, fullscreen: true }), 0);
  assert.equal(tabBarInset(layout, { ...window, platform: "linux" }), 0);
});

test("Go to searches machine-qualified spaces and focuses the matched split Agent", async () => {
  const program = { name: "Codex", key: "codex", agent: true };
  const first = { pane: "p1", tab: "t", terminal: "m5/t1", program, title: "Review docs | XMux" };
  const second = { pane: "p2", tab: "t", terminal: "m5/t2", program, title: "Fix split shortcuts | XMux" };
  const agents = [first, second].map((pane) => ({ ...pane, address: pane.terminal, status: "working" }));
  const spaces = [{ id: "s", name: "herdr-xmux", machine: "m5", status: "working",
    tabs: [{ id: "t", name: "1", active: true }] }];
  const commands = [];
  const titles = await moduleAt("../lib/xmux/tab-title.js", ["automaticTabTitle", "tabLead"], { terminals: () => [] });
  const { Picker } = await moduleAt("../mods/xmux-picker/main.js", ["Picker"], {
    ...titles, View: class {}, spaces: () => spaces, panes: () => [first, second], focused: () => first,
    agents: () => agents, terminals: () => [], shared: () => null, run: (...args) => commands.push(args),
  });
  const picker = new Picker();
  Object.assign(picker, { filter: "m5/herdr-xmux", localHost: "Mi-M2", machines: [], close() {} });
  const matching = picker.rows().filter((row) => row.kind === "head" || row.kind === "ctx");
  assert.deepEqual(matching.map((row) => row.title ?? row.label), ["m5/herdr-xmux", "Review docs", "Fix split shortcuts"]);
  picker.filter = "split shortcuts";
  const [target] = picker.rows().filter((row) => row.kind === "ctx");
  picker.go(target);
  assert.deepEqual(commands, [["pane.focus", { pane: "p2" }]]);
});

test("Go to submits the pending selection before rendering", async () => {
  const handlers = new Map();
  const commands = [];
  let filter = "";
  const input = { on: (event, callback) => handlers.set(event, callback), value: () => filter, focus() {} };
  const { Picker } = await moduleAt("../mods/xmux-picker/main.js", ["Picker"], {
    View: class {}, InputState: { new: () => input }, run: (...args) => commands.push(args),
  });
  const picker = new Picker();
  const earlier = { kind: "earlier" };
  const tab = { kind: "ctx", ctx: { id: "t" } };
  const create = { kind: "new" };
  let rows = [{ kind: "head" }, earlier, tab, create];
  picker.rows = () => rows;
  picker.close = () => {};
  const cx = { notify() {}, timer: { after() {} }, spawn() {}, focus_handle() {} };
  picker.init({}, cx);
  const submit = (query) => {
    filter = query;
    handlers.get("change")(null, cx);
    handlers.get("submit")(null, cx);
  };
  submit("");
  assert.equal(picker.showEarlier, true);
  assert.deepEqual(commands, []);
  submit("match");
  rows = [create];
  submit("no matches");
  assert.deepEqual(commands, [["tab.select", { id: "t" }], ["tab.new"]]);
});

test("sidebar mode routes the navigation keys to workspace tabs or native Agent order", async () => {
  let tab = "spaces";
  const calls = [];
  const { WorkspaceStatus } = await moduleAt("../mods/xmux-status/main.js", ["WorkspaceStatus"], {
    View: class {}, shared: () => ({ tab }), run: (...args) => calls.push(args),
  });
  const status = new WorkspaceStatus();
  status.crossTab = direction => calls.push(["cross-tab", direction]);
  status.navigate(-1);
  tab = "agents";
  status.navigate(-1);
  status.navigate(1);
  assert.deepEqual(calls, [["cross-tab", -1], ["agent.prev"], ["agent.next"]]);
});

test("sidebar numbering restarts per space and follows a reorder without alias storage", async () => {
  const { agentNumbers } = await moduleAt("../mods/xmux-sidebar/views/agents.js", ["agentNumbers"]);
  const list = [
    { address: "t3", space: "a", tab_index: 1 },
    { address: "t4", space: "a", tab_index: 2 },
    { address: "remote/t5", space: "remote/b", tab_index: 1 },
  ];
  assert.deepEqual([...agentNumbers(list, []).values()], ["1", "2", "1"]);
  list[0].tab_index = 2;
  list[1].tab_index = 1;
  assert.deepEqual([...agentNumbers(list, []).values()], ["2", "1", "1"]);
});

test("sidebar numbers follow tab positions, distinguish split terminals and omit missing indexes", async () => {
  const { agentNumbers, agentLocation } = await moduleAt("../mods/xmux-sidebar/views/agents.js",
    ["agentNumbers", "agentLocation"]);
  const first = { address: "t19m", space: "ccc-mi", tab: "local-first", tab_index: 1, pane: "p1" };
  const other = { address: "t17g", space: "other", tab: "other-first", tab_index: 1, pane: "p2" };
  const split = { address: "m4/t19m", space: "m4/remote", tab: "m4/remote-second", tab_index: 2, pane: "m4/p2" };
  const panes = [
    { tab: first.tab, pane: first.pane, terminal: first.address },
    { tab: other.tab, pane: other.pane, terminal: other.address },
    { tab: split.tab, pane: "m4/editor", terminal: null },
    { tab: split.tab, pane: "m4/p1", terminal: "m4/t3" },
    { tab: split.tab, pane: split.pane, terminal: split.address },
  ];
  assert.deepEqual(Object.fromEntries(agentNumbers([split, other, first], panes)), {
    t19m: "1", t17g: "1", "m4/t19m": "2.2",
  });
  const moved = { ...first, tab_index: 4 };
  assert.equal(agentNumbers([moved, other], panes).get(first.address), "4");
  const unindexed = { ...split, tab_index: undefined, space_name: "remote" };
  const numbers = agentNumbers([unindexed, { ...other, tab_index: null }], panes);
  assert.equal(numbers.get(split.address), "");
  assert.equal(numbers.get(other.address), "");
  assert.equal(agentLocation(unindexed, numbers.get(split.address)), "m4/remote");
});

test("sidebar numbers copy ID by default and address with Alt, with two-second feedback", async () => {
  const text = [];
  const clicks = new Map();
  const hovers = new Map();
  const anchors = [];
  const element = () => {
    let id;
    const row = new Proxy({}, { get: (_target, key) => (value, apply) => {
      if (key === "id") id = value;
      if (key === "child" && typeof value === "string") text.push(value);
      if (key === "on_click") clicks.set(id, value);
      if (key === "on_hover") hovers.set(id, value);
      if (key === "anchor") anchors.push(value);
      if (key === "when" && value) apply(row);
      return row;
    } });
    return row;
  };
  const { TEXT } = await moduleAt("../mods/xmux-sidebar/views/ui.js", ["TEXT"]);
  const { terminalCopy } = await moduleAt("../mods/xmux-sidebar/views/terminal-copy.js", ["terminalCopy"], {
    TEXT, div: element, v_flex: element, Popup: { new: element },
  });
  const { Agents } = await moduleAt("../mods/xmux-sidebar/views/agents.js", ["Agents"], {
    TEXT, div: element, terminalCopy,
  });
  const sidebar = new Agents();
  const copyHint = "Click to copy ID · Alt-click to copy address";
  for (const [address, terminalID, space_name, number, path] of [
    ["t19m", "t19m", "ccc-mi", "1", "ccc-mi/1"],
    ["m4/t2s", "t2s", "x-music", "2.1", "m4/x-music/2.1"],
  ]) {
    const id = `ag-number-${address}`;
    const timers = [];
    const copied = [];
    let redraws = 0;
    const cx = {
      stop_propagation() {}, notify() { redraws++; },
      write_to_clipboard: (value) => copied.push(value),
      timer: { after: (delay, callback) => timers.push({ delay, callback }) },
    };
    const render = () => {
      text.length = 0;
      anchors.length = 0;
      sidebar.numberBadge({ address, space_name }, number, {});
      return [...text];
    };
    const advance = (delay) => {
      const timer = timers.shift();
      assert.equal(timer.delay, delay);
      timer.callback(cx);
    };
    assert.deepEqual(render(), [number]);
    assert.deepEqual(anchors, ["bottom_left"]);
    hovers.get(id)(true, cx);
    hovers.get(id)(false, cx);
    advance(450);
    assert.equal(redraws, 0);
    assert.deepEqual(render(), [number]);
    hovers.get(id)(true, cx);
    assert.equal(redraws, 0);
    advance(450);
    assert.equal(redraws, 1);
    assert.deepEqual(render(), [number, address, path, copyHint]);
    clicks.get(id)({ modifiers: { shift: false } }, cx);
    assert.deepEqual(copied, [terminalID]);
    assert.deepEqual(render(), [number, "ID copied"]);
    advance(2000);
    assert.deepEqual(render(), [number]);
    hovers.get(id)(true, cx);
    assert.equal(timers.length, 0);
    hovers.get(id)(false, cx);
    hovers.get(id)(true, cx);
    advance(450);
    assert.deepEqual(render(), [number, address, path, copyHint]);
    const beforeLeave = redraws;
    hovers.get(id)(false, cx);
    assert.equal(redraws, beforeLeave + 1);
    clicks.get(id)({ modifiers: { shift: true } }, cx);
    assert.deepEqual(copied, [terminalID, terminalID]);
    assert.deepEqual(render(), [number, "ID copied"]);
    advance(2000);
    clicks.get(id)({ modifiers: { alt: true } }, cx);
    assert.deepEqual(copied, [terminalID, terminalID, address]);
    assert.deepEqual(render(), [number, "Address copied"]);
    advance(2000);
  }
});

test("agent pin follows the pointer regardless of adjacent hover event order", async () => {
  const hovers = new Map();
  const pins = [];
  const h_flex = () => {
    let id;
    const row = new Proxy({}, { get: (_, key) => (value, apply) => {
      if (key === "id") id = value;
      if (key === "on_hover") hovers.set(id, value);
      if (key === "when" && value) apply(row);
      return row;
    } });
    return row;
  };
  const { Agents } = await moduleAt("../mods/xmux-sidebar/views/agents.js", ["Agents"], {
    h_flex, SPACE_ROW: {},
  });
  const sidebar = new Agents();
  sidebar.changed = {};
  sidebar.agentName = sidebar.status = () => null;
  sidebar.pinButton = a => pins.push(a.address);
  const cx = { notify() {} };
  const view = { tabs: new Map(), spaceByID: new Map() };
  const render = () => {
    pins.length = 0;
    for (const address of ["a", "b"]) sidebar.agentRow({ address }, null, [], view, {});
    return [...pins];
  };
  render();
  hovers.get("ag-a")(true, cx);
  assert.deepEqual(render(), ["a"]);
  hovers.get("ag-b")(true, cx);
  hovers.get("ag-a")(false, cx);
  assert.deepEqual(render(), ["b"]);
  hovers.get("ag-b")(false, cx);
  hovers.get("ag-a")(true, cx);
  assert.deepEqual(render(), ["a"]);
  hovers.get("ag-a")(false, cx);
  assert.deepEqual(render(), []);
});

test("priority groups ignore children and defer seen Done rows until leaving the tab", async () => {
  const parent = { address: "parent", tab: "a", status: "idle" };
  const working = { address: "working", tab: "b", status: "working" };
  const focus = { tab: "b" };
  const child = { address: "child", parent: "parent", state: "live", status: "done" };
  const { Agents } = await moduleAt("../mods/xmux-sidebar/views/agents.js", ["Agents"], {
    agents: () => [parent, working], terminals: () => [child],
    shared: () => undefined, focused: () => focus, narrow: () => false,
    placeKeptTabs() {}, focusedChildPreview: () => null,
  });
  const sidebar = new Agents();
  sidebar.pins = [];
  sidebar.changed = {};
  const groups = () => {
    const view = sidebar.readView({ timer: { after() {} } }, [], []);
    assert.equal(view.count, 2);
    assert.equal(view.trees.get("parent")[0].t, child);
    return view.groups.map(g => [g.label, ...g.members.map(a => a.address)]);
  };
  assert.deepEqual(groups(), [["Working", "working"], ["Idle", "parent"]]);
  child.status = "error";
  parent.status = "done";
  assert.deepEqual(groups(), [["Done", "parent"], ["Working", "working"]]);
  // The first frame after selecting the Done row can already report Idle.
  focus.tab = "a";
  parent.status = "idle";
  assert.deepEqual(groups(), [["Done", "parent"], ["Working", "working"]]);
  assert.deepEqual(groups(), [["Done", "parent"], ["Working", "working"]]);
  focus.tab = "b";
  assert.deepEqual(groups(), [["Working", "working"], ["Idle", "parent"]]);
  focus.tab = "a";
  assert.deepEqual(groups(), [["Working", "working"], ["Idle", "parent"]]);
  parent.status = "done";
  assert.deepEqual(groups(), [["Done", "parent"], ["Working", "working"]]);
  parent.status = "idle";
  assert.deepEqual(groups(), [["Done", "parent"], ["Working", "working"]]);
  parent.status = "blocked";
  assert.deepEqual(groups(), [["Needs you", "parent"], ["Working", "working"]]);
  parent.status = "idle";
  assert.deepEqual(groups(), [["Working", "working"], ["Idle", "parent"]]);
});

test("the sidebar shows a kept child through its own pane and keeps unplaced descendants reachable", async () => {
  const terminal = (address, parent) => ({ address, parent, state: "live" });
  const parent = terminal("parent");
  const kept = terminal("kept", "parent");
  const grandchild = terminal("grandchild", "kept");
  const plain = terminal("plain", "parent");
  const other = terminal("other", "plain");
  const { Agents } = await moduleAt("../mods/xmux-sidebar/views/agents.js", ["Agents"], {
    ScrollRows: class {},
    agents: () => [parent, kept],
    terminals: () => [parent, kept, grandchild, plain, other],
    panes: () => [parent, kept, plain].map(({ address }) => ({ terminal: address })),
    spaces: () => [],
    shared: () => undefined,
    focused: () => null,
    narrow: () => false,
    placeKeptTabs: () => {},
    focusedChildPreview: () => null,
    localStorage: { getItem: () => null, setItem() {} },
  });
  const sidebar = new Agents();
  sidebar.init(null, { focus_handle: () => ({}), timer: { every() {} } });
  const { trees } = sidebar.readView({ timer: { after() {} } });
  assert.deepEqual(trees.get("parent").map(({ t }) => t.address), ["other"]);
  assert.deepEqual(trees.get("kept").map(({ t }) => t.address), ["grandchild"]);
});

test("sidebar drops send a kept terminal back only to its original parent", async () => {
  const placed = [{ terminal: "child", tab: "c" }, { terminal: "parent", tab: "p" }];
  const calls = [];
  const { Agents } = await moduleAt("../mods/xmux-sidebar/views/agents.js", ["Agents"], {
    panes: () => placed,
    terminals: () => [{ address: "child", parent: "parent", state: "live" }],
    spaces: () => [{ id: "space", tabs: [{ id: "p" }, { id: "c" }] }],
    run: (...args) => calls.push(args),
  });
  const sidebar = new Agents();
  const drop = terminal => {
    sidebar.tabDrag = {
      id: "c", space: "space", terminal: "child", active: true,
      target: { id: "p", terminal, park: true },
    };
    sidebar.commitTabDrag({ notify() {} });
  };
  drop("another-terminal");
  drop("parent");
  assert.deepEqual(calls, [["terminal.park", { terminal: "child" }]]);
});

test("attention follows sidebar order and waits for every blocked Agent to clear", async () => {
  const agents = [
    { address: "done", status: "done" },
    { address: "a", status: "blocked" },
    { address: "b", status: "blocked" },
  ];
  const child = { address: "child", parent: "b", state: "live", status: "error" };
  const order = ["done", "b", "a"];
  const calls = [];
  const { WorkspaceStatus } = await moduleAt("../mods/xmux-status/main.js", ["WorkspaceStatus"], {
    View: class {}, agents: () => agents, terminals: () => [child], shared: () => ({ order }),
    run: (command, args) => calls.push(command === "agent.focus" ? args.terminal : command), notify: ({ title }) => calls.push(title),
  });
  const status = new WorkspaceStatus();
  assert.deepEqual(status.orderedAgents().map(({ status }) => status), ["done", "blocked", "blocked", "blocked"]);
  status.focusAttention();
  status.focusAttention();
  agents[2].status = "working";
  status.focusAttention();
  child.status = "done";
  assert.equal(status.orderedAgents().find(({ address }) => address === "child").status, "idle");
  status.focusAttention();
  agents[1].status = "idle";
  status.focusAttention();
  agents[0].status = "idle";
  status.focusAttention();
  assert.deepEqual(calls, [
    ...["b", "b", "child", "a", "done"].flatMap(id => [id, "xmux-sidebar.reveal-agent:" + id]),
    "No agents need attention",
  ]);
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

async function contextFixture() {
  const data = new Map(), calls = [];
  const state = {
    spaces: [{ id: "local", folder: "/home", active: true,
      tabs: [{ id: "shell" }, { id: "preview", active: true }] },
      { id: "remote", machine: "server", folder: "", tabs: [{ id: "remote-shell" }] }],
    panes: [{ pane: "p1", tab: "shell", cwd: "/work/project", branch: "main" },
      { pane: "preview-pane", tab: "preview", mod: "xmux-files" },
      { pane: "rp", tab: "remote-shell", cwd: "/remote/project" }],
    focused: { pane: "preview-pane", tab: "preview" },
  };
  const api = await moduleAt("../lib/xmux/context.js", ["terminalDirectory", "spaceDirectory", "activeWorkspace", "workspaceKey", "rememberRoot", "knownRoot", "openTerminalTab", "splitTerminal"], {
    spaces: () => state.spaces, panes: () => state.panes, focused: () => state.focused,
    shared: k => data.get(k), setShared: (k, v) => data.set(k, v),
    run: (...args) => calls.push(args),
  });
  return { ...api, state, data, calls };
}

test("preview terminal creation uses its space project, including remote spaces", async () => {
  const f = await contextFixture();
  f.openTerminalTab();
  assert.deepEqual(f.calls[0], ["tab.new", { space: "local", folder: "/work/project" }]);
  f.openTerminalTab(f.state.spaces[1]);
  assert.deepEqual(f.calls[1], ["tab.new", { space: "remote", folder: "/remote/project" }]);
});

test("a focused terminal keeps its exact subdirectory; a preview uses the known project root", async () => {
  const f = await contextFixture();
  f.state.spaces[0].tabs = [{ id: "shell", active: true }];
  f.state.panes[0].cwd = "/work/project/src";
  f.state.focused = f.state.panes[0];
  f.rememberRoot("/work/project/src", "/work/project", null);
  assert.equal(f.terminalDirectory(f.state.spaces[0]), "/work/project/src");
  f.state.spaces[0].tabs.push({ id: "preview", active: true });
  f.state.spaces[0].tabs[0].active = false;
  assert.equal(f.terminalDirectory(f.state.spaces[0]), "/work/project");
});

test("workspace identity survives preview tabs and stays isolated by machine", async () => {
  const f = await contextFixture();
  f.state.spaces[0].tabs = [{ id: "shell", active: true }, { id: "preview" }];
  const before = f.workspaceKey(f.activeWorkspace());
  f.state.spaces[0].tabs[0].active = false;
  f.state.spaces[0].tabs[1].active = true;
  assert.equal(f.workspaceKey(f.activeWorkspace()), before);
  f.rememberRoot("/same/src", "/same", "server");
  assert.equal(f.knownRoot("/same/src", null), "/same/src");
  assert.equal(f.knownRoot("/same/nested", "server"), "/same/nested");
});

test("preview split and an unfocused header target resolve the owning space", async () => {
  const f = await contextFixture();
  f.splitTerminal("right");
  assert.deepEqual(f.calls, [["pane.focus", { pane: "preview-pane" }],
    ["terminal.open", { place: "right", folder: "/work/project" }]]);
  f.calls.length = 0;
  f.splitTerminal("down", "rp");
  assert.deepEqual(f.calls, [["pane.focus", { pane: "rp" }],
    ["terminal.open", { place: "down", folder: "/remote/project" }]]);
});

test("spaces with no terminal still use their persisted directory, never another space", async () => {
  const f = await contextFixture();
  f.state.panes = f.state.panes.slice(1);
  assert.equal(f.terminalDirectory(f.state.spaces[0]), "/home");
  f.state.spaces[0].tabs = [];
  f.state.panes.push({ cwd: "/wrong", focused: true });
  assert.equal(f.terminalDirectory(f.state.spaces[0]), "/home");
});

async function cacheFixture(data = new Map()) {
  let now = 1000;
  const api = await moduleAt("../lib/xmux/query-cache.js", ["cachedQuery", "peekQuery", "invalidateQueries", "configureQueries", "queryKey", "panelShown"], {
    shared: k => data.get(k), setShared: (k, v) => data.set(k, v),
  }, { now: () => now });
  api.configureQueries({ timer: { after: (_ms, cb) => setTimeout(cb, 1) } });
  return { ...api, data, tick: ms => { now += ms; } };
}

test("cache joins simultaneous reads, hits inside TTL, and expires", async () => {
  const f = await cacheFixture(), gate = deferred();
  let count = 0;
  const load = () => { count++; return gate.promise; };
  const a = f.cachedQuery("repo", 100, load), b = f.cachedQuery("repo", 100, load);
  gate.resolve({ value: 1 });
  assert.strictEqual(await a, await b);
  assert.equal(count, 1);
  assert.deepEqual(await f.cachedQuery("repo", 100, () => { throw Error("unexpected read"); }), { value: 1 });
  f.tick(101);
  assert.equal(await f.cachedQuery("repo", 100, () => ++count), 2);
});

test("invalidating a pending read prevents it from replacing newer post-write data", async () => {
  const f = await cacheFixture(), gate = deferred();
  const old = f.cachedQuery("repo", 100, () => gate.promise);
  await Promise.resolve();
  f.invalidateQueries(k => k === "repo");
  assert.equal(await f.cachedQuery("repo", 100, () => "new"), "new");
  gate.resolve("old"); await old;
  assert.equal(f.peekQuery("repo"), "new");
});

test("failure backoff retains last good data; explicit refresh bypasses backoff", async () => {
  const f = await cacheFixture();
  await f.cachedQuery("repo", 100, () => "good");
  f.tick(101);
  await assert.rejects(f.cachedQuery("repo", 100, () => { throw Error("offline"); }), /offline/);
  assert.equal(f.peekQuery("repo"), "good");
  await assert.rejects(f.cachedQuery("repo", 100, () => "unexpected"), /offline/);
  assert.equal(await f.cachedQuery("repo", 100, () => "recovered", { force: true }), "recovered");
});

test("metadata is coalesced across runtimes and a dead owner expires", async () => {
  const data = new Map(), a = await cacheFixture(data), b = await cacheFixture(data), gate = deferred();
  const first = a.cachedQuery("meta", 100, () => gate.promise, { share: true });
  await Promise.resolve();
  let duplicates = 0;
  const second = b.cachedQuery("meta", 100, () => { duplicates++; return "duplicate"; }, { share: true });
  gate.resolve("shared");
  assert.equal(await first, "shared");
  assert.equal(await second, "shared");
  assert.equal(duplicates, 0);
  data.set("xmux.query-metadata.v1", { dead: { owner: "dead", until: 999 } });
  assert.equal(await b.cachedQuery("dead", 100, () => "reclaimed", { share: true }), "reclaimed");
});

test("oversized metadata releases its lease and API data stays runtime-local", async () => {
  const f = await cacheFixture();
  await f.cachedQuery("large", 100, () => "x".repeat(33000), { share: true });
  assert.equal(f.data.get("xmux.query-metadata.v1").large.owner, undefined);
  await f.cachedQuery("private", 100, () => ({ secret: "private payload" }));
  assert.equal(f.data.get("xmux.query-metadata.v1").private, undefined);
});

test("stable query keys merge equivalent requests; visibility respects stack selection", async () => {
  const f = await cacheFixture();
  assert.equal(f.queryKey({ repo: "a", action: "detail", number: 1 }), f.queryKey({ number: 1, repo: "a", action: "detail" }));
  const tree = { type: "stack", active: "pr", children: [
    { id: "changes", content: { mod: "xmux-changes" } }, { id: "pr", content: { mod: "xmux-branch-pr" } }] };
  assert.equal(f.panelShown(tree, "xmux-changes"), false);
  assert.equal(f.panelShown(tree, "xmux-branch-pr"), true);
  assert.equal(f.panelShown({ ...tree, hidden: true }, "xmux-branch-pr"), false);
});

test("decorated text preserves whitespace and escapes code instead of interpreting HTML", async () => {
  const t = { ansi1: "#ff0000", ansi2: "#00ff00", accent: "#0088ff", foreground: "#ffffff", raised: "#222222" };
  const f = await moduleAt("../lib/xmux/code-viewer.js", ["columnHtml"], { theme: () => t });
  const text = '\t  <img src="private"> & 中文  ';
  const html = f.columnHtml([{ kind: "+", text }, { kind: " ", text: "" }, { kind: "-", text: "next" }]);
  assert.ok(!html.includes("<img"));
  const decode = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  // Herdr minifies by parsing, then writes <pre> text raw and parses again.
  const decoded = decode(decode(html.replace(/<[^>]+>/g, "")));
  assert.equal(decoded, text + "\n\nnext");
});

test("peek keys match actual PR and Issue API calls", async () => {
  for (const path of ["../mods/xmux-branch-pr/github/reads.js", "../mods/xmux-branch-issue/provider/reads.js"]) {
    const cache = await cacheFixture();
    const { readMethods } = await moduleAt(path, ["readMethods"], { queryKey: cache.queryKey });
    const state = { ...readMethods, sp: { machine: "server" }, provider: { kind: "github", host: "github.com", repo: "a/b" }, settings: { tools: { github: "gh" } } };
    const request = { action: "detail", repo: "a/b", number: 1 };
    assert.equal(state.apiKey(request), state.apiKey({ tools: state.settings.tools, ...request, provider: state.provider }));
  }
});

test("PR reads use local hosting credentials, coalesce, and invalidate after a write", async () => {
  const cache = await cacheFixture();
  const calls = [];
  const { readMethods } = await moduleAt("../mods/xmux-branch-pr/github/reads.js", ["readMethods"], {
    ...cache,
    githubApi: async (request, _sp, provider) => {
      calls.push({ request, options: { on: null, cwd: undefined }, provider });
      return { number: request.number, revision: calls.length };
    },
  });
  const state = { ...readMethods, sp: { machine: "server", folder: "/remote/repo" },
    provider: { kind: "github", host: "github.com", repo: "owner/repo" }, settings: { tools: {} } };
  const request = { action: "detail", number: 1 };
  await Promise.all([state.api(request), state.api(request)]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.on, null);
  assert.equal(calls[0].options.cwd, undefined);
  await state.api({ action: "comment", number: 1, body: "test" });
  const fresh = await state.api(request);
  assert.equal(fresh.revision, 3);
  state.provider = { ...state.provider, host: "enterprise.example" };
  await state.api(request);
  assert.equal(calls.length, 4);
});

test("an Issue viewer response cannot change identity after navigation", async () => {
  const { readMethods } = await moduleAt("../mods/xmux-branch-issue/provider/reads.js", ["readMethods"]);
  const gate = deferred();
  const state = { ...readMethods, spaceKey: "old", me: null, api: () => gate.promise };
  const pending = state.ensureViewer();
  state.spaceKey = "new";
  gate.resolve({ viewer: "old-account", teams: ["old-team"] });
  await pending;
  assert.equal(state.me, null);
  assert.equal(state.teams, undefined);
});

test("provider discovery checks installed CLIs, their host login, and the repository", async () => {
  const cache = await cacheFixture();
  const calls = [];
  const f = await moduleAt("../lib/xmux/provider.js", ["resolveProvider"], { ...cache, ...hostingCli, home: () => "/home/me",
    exec: async (tool, args, options) => {
      calls.push({ tool, args, options });
      if (args[0] === "--version") return { code: 0, stdout: tool };
      if (args[0] === "auth") return { code: tool === "gh" ? 0 : 1 };
      return { code: 0, stdout: '{"full_name":"A/B"}' };
    },
  });
  const explicit = { remote: "git-alias", kind: "gitlab", host: "code.example" };
  assert.deepEqual(await f.resolveProvider("git@git-alias:a/b.git", { hosts: [explicit] }),
    { kind: "gitlab", host: "code.example", repo: "a/b" });
  assert.equal(calls.length, 0);
  const remote = "git@gitlab.example:a/b.git";
  const resolved = { kind: "github", host: "gitlab.example", repo: "A/B" };
  assert.deepEqual(await Promise.all([f.resolveProvider(remote), f.resolveProvider(remote)]), [resolved, resolved]);
  assert.deepEqual(calls.filter(({ args }) => args[0] === "--version").map(({ tool }) => tool), ["gh", "glab"]);
  assert.equal(calls.filter(({ args }) => args.join(" ") === "auth status --hostname gitlab.example").length, 2);
  const queries = calls.filter(({ args }) => args[0] === "api");
  assert.deepEqual(queries.map(({ tool, args }) => [tool, ...args]), [["gh", "api", "--hostname", "gitlab.example", "repos/a/b"]]);
  assert.ok(calls.every(({ options }) => options.on === null));
});

test("GitLab discovery uses exact host authorization and verifies the full project namespace", async () => {
  const cache = await cacheFixture();
  const calls = [];
  const { resolveProvider } = await moduleAt("../lib/xmux/provider.js", ["resolveProvider"], {
    ...cache, ...hostingCli, home: () => "/home/me",
    exec: async (tool, args) => {
      calls.push([tool, ...args]);
      if (tool.endsWith("gh")) return { code: 127 };
      if (args[0] === "api") return { code: 0, stdout: '{"path_with_namespace":"group/sub/project"}' };
      return { code: 0 };
    },
  });
  assert.deepEqual(await resolveProvider("ssh://git@code.example/group/sub/project.git"),
    { kind: "gitlab", host: "code.example", repo: "group/sub/project" });
  assert.deepEqual(calls.filter((call) => call[1] !== "--version"), [
    ["glab", "auth", "status", "--hostname", "code.example"],
    ["glab", "api", "--hostname", "code.example", "projects/group%2Fsub%2Fproject"],
  ]);
});

test("changes in decorations keep Editor selection state; wrap recreates its immutable config", async () => {
  const { viewerMethods } = await moduleAt("../mods/xmux-files/views/viewer.js", ["viewerMethods"], {
    languageOf: () => "javascript", codeFont: () => "Menlo", codeSize: () => 14,
  });
  let created = 0, replaced = 0, released = 0;
  const state = { syncCodeState: viewerMethods.syncCodeState, wrap: false,
    newCode: () => { created++; return { set_value: () => replaced++, release: () => released++ }; } };
  state.syncCodeState({ path: "test.js" }, "same source");
  state.syncCodeState({ path: "test.js" }, "same source");
  assert.equal(created, 1);
  assert.equal(replaced, 0);
  state.wrap = true;
  state.syncCodeState({ path: "test.js" }, "same source");
  assert.equal(created, 2);
  assert.equal(released, 1);
});

test("a reused preview reads the currently selected file rather than its original props", async () => {
  const reads = [];
  const { viewerMethods } = await moduleAt("../mods/xmux-files/views/viewer.js", ["viewerMethods"], {
    isImage: () => false, isSvg: () => false,
    readPreviewText: async (file) => { reads.push(file); return { text: "new content" }; },
    viewable: text => ({ text }),
  });
  const jobs = [];
  const cx = { spawn: fn => jobs.push(fn(cx)), notify() {} };
  const state = { file: { path: "/new.txt", on: "server" }, viewerFile: { path: "/old.txt" },
    readFile: viewerMethods.readFile, syncCodeState() {}, readMarkdownImages() {}, renderMermaid() {} };
  state.readFile(cx);
  await Promise.all(jobs);
  assert.deepEqual(reads, [{ path: "/new.txt", on: "server" }]);
  assert.equal(state.text, "new content");
});

test("a Files preview supplies Changes' directory before a stale home cache or shell", async () => {
  const f = await contextFixture();
  f.state.panes[0].cwd = "/home";
  f.data.set("xmux.workspace-contexts", { local: { folder: "/home", on: null } });
  f.data.set("xmux-files.viewers", { viewer: { space: "local", tab: "preview",
    file: { path: "/work/project/mods/xmux-sidebar/views/spaces.js", root: "/work/project", on: null } } });
  assert.equal(f.activeWorkspace().folder, "/work/project");
  f.state.panes = f.state.panes.filter(p => p.tab !== "shell");
  assert.equal(f.activeWorkspace().folder, "/work/project");
});

test("preview sources are limited to the active tab, owning space, mod and machine", async () => {
  const f = await contextFixture();
  for (const bad of [
    { space: "other", tab: "preview", file: { root: "/wrong" } },
    { space: "local", tab: "other", file: { root: "/wrong" } },
    { space: "local", tab: "preview", file: { root: "/wrong", on: "server" } },
  ]) {
    f.data.set("xmux-files.viewers", { bad });
    assert.equal(f.activeWorkspace().folder, "/work/project");
  }
  f.data.set("xmux-files.viewers", { valid: { space: "local", tab: "preview", file: { root: "/wrong" } } });
  f.state.panes[1].mod = "another-mod";
  assert.equal(f.activeWorkspace().folder, "/work/project");
});

test("a remote diff preview uses its saved source without leaking another machine's source", async () => {
  const f = await contextFixture();
  f.state.spaces[0].active = false;
  const sp = f.state.spaces[1];
  sp.active = true;
  sp.tabs.push({ id: "diff", active: true });
  f.state.panes.push({ tab: "diff", mod: "xmux-changes" });
  f.data.set("xmux-changes.diff-tabs", { remote: { source: { cwd: "/remote/checkout", on: "server" } } });
  assert.equal(f.activeWorkspace().folder, "/remote/checkout");
  f.data.set("xmux-changes.diff-tabs", { remote: { source: { cwd: "/wrong", on: null } } });
  assert.equal(f.activeWorkspace().folder, "/remote/project");
});

test("a preview without a registry recovers from a stale home cache using its own terminal", async () => {
  const f = await contextFixture();
  f.data.set("xmux.workspace-contexts", { local: { folder: "/home", on: null } });
  assert.equal(f.activeWorkspace().folder, "/work/project");
});

test("legacy generic agent names follow Core titles even while the rendered remote terminal is stale", async () => {
  const record = { address: "mi-ber/t1v", title: "梳理客户端布局适配需求、进展与结论 | gd-ai-fde" };
  const { automaticTabTitle } = await moduleAt("../lib/xmux/tab-title.js", ["automaticTabTitle"], {
    terminals: () => [record],
  });
  const pane = { terminal: record.address, title: "Codex", app: "codex",
    program: { name: "Codex", key: "codex", agent: true } };
  const tab = { name: "Codex", named: true };
  assert.equal(automaticTabTitle(tab, pane), "梳理客户端布局适配需求、进展与结论");
  assert.equal(automaticTabTitle({ ...tab, name: "我的任务" }, pane), "我的任务");
  assert.equal(automaticTabTitle({ name: "2", named: false }, pane), "梳理客户端布局适配需求、进展与结论");
  assert.equal(automaticTabTitle(tab, { ...pane, terminal: "another/t1v", title: "另一个任务 | repo" }), "另一个任务");
  assert.equal(automaticTabTitle({ name: "README.md", named: true }, { mod: "xmux-files" }), "README.md");
});

test("shell titles and active/focused pane selection retain their behavior", async () => {
  const { automaticTabTitle, tabLead } = await moduleAt("../lib/xmux/tab-title.js", ["automaticTabTitle", "tabLead"], {
    home: () => "/home/me", terminals: () => [],
  });
  const a = { tab: "tab", pane: "a", cwd: "/home/me/project", program: { name: "zsh", shell: true } };
  const b = { tab: "tab", pane: "b", focused: true, program: { agent: true } };
  assert.equal(automaticTabTitle({ name: "1" }, a), "zsh ~/project");
  assert.equal(tabLead({ id: "tab", active: true }, [a, b], a), a);
  assert.equal(tabLead({ id: "tab", active: false }, [a, b], a), b);
});

test("Pi tabs and floating terminals follow Core titles even when a session label is present", async () => {
  const agentProgram = { name: "Pi", key: "pi", agent: true };
  const shellProgram = { name: "zsh", key: "shell", shell: true, agent: false };
  const pane = { terminal: "mi-ber/t1", title: "π - project", app: "pi", program: agentProgram };
  const record = {
    address: pane.terminal, title: pane.title, program: agentProgram,
    labels: { "heeler.session": JSON.stringify({ file: "/sessions/old.jsonl" }) },
    foreground: { cwd: "/home/me/project" },
  };
  const { automaticTabTitle, floatingTerminalTitle } = await moduleAt(
    "../lib/xmux/tab-title.js", ["automaticTabTitle", "floatingTerminalTitle"],
    { home: () => "/home/me", terminals: () => [record] },
  );
  const tab = { name: "2" };
  assert.equal(automaticTabTitle(tab, pane), "π - project");
  assert.equal(floatingTerminalTitle(record), "π - project");

  record.title = "π - Fix login flow - project";
  assert.equal(automaticTabTitle(tab, pane), record.title);
  assert.equal(automaticTabTitle({ name: "Pi", named: true }, pane), record.title);
  assert.equal(automaticTabTitle({ name: "My tab", named: true }, pane), "My tab");
  assert.equal(floatingTerminalTitle(record), record.title);

  Object.assign(record, { title: "me@host: ~/project", program: shellProgram });
  assert.equal(automaticTabTitle(tab, { ...pane, program: shellProgram }), "me@host: ~/project");
  assert.equal(automaticTabTitle(tab, pane), "me@host: ~/project");
  assert.equal(floatingTerminalTitle(record), "me@host: ~/project");

  delete record.title;
  assert.equal(automaticTabTitle(tab, pane), "zsh ~/project");
  assert.equal(automaticTabTitle({ name: "My tab", named: true }, pane), "My tab");
});

test("sidebar children display the Core terminal title and reported state", async () => {
  const text = [];
  const row = new Proxy({}, { get: (_target, key) => (value, apply) => {
    if (key === "child" && typeof value === "string") text.push(value);
    if (key === "when" && value) apply(row);
    return row;
  } });
  const { childTerminalTitle } = await moduleAt(
    "../lib/xmux/tab-title.js", ["childTerminalTitle"], { home: () => "/home/me" },
  );
  const { SPACE_ROW, TEXT } = await moduleAt("../mods/xmux-sidebar/views/ui.js", ["SPACE_ROW", "TEXT"]);
  const { Agents } = await moduleAt("../mods/xmux-sidebar/views/agents.js", ["Agents"], {
    childTerminalTitle, SPACE_ROW, TEXT, div: () => row, h_flex: () => row,
  });
  const sidebar = new Agents();
  const statuses = [];
  sidebar.status = (_theme, { status }) => {
    statuses.push(status);
    return row;
  };
  const terminal = { address: "t2", name: "work-check", title: "π - 检查构建", status: "working" };
  for (const status of ["working", "done", "idle", "error"]) {
    terminal.status = status;
    sidebar.subRow({}, { t: terminal, lines: [] }, {});
  }
  terminal.status = "done";
  terminal.turn = 4;
  terminal.labels = { "herdr.seen": "3" };
  sidebar.subRow({}, { t: terminal, lines: [] }, {});
  terminal.labels["herdr.seen"] = "4";
  sidebar.subRow({}, { t: terminal, lines: [] }, {});
  terminal.turn = 5;
  sidebar.subRow({}, { t: terminal, lines: [] }, {});
  assert.deepEqual(statuses, ["working", "done", "idle", "blocked", "done", "idle", "done"]);
  assert.deepEqual(text, Array(7).fill("π - 检查构建"));
});

test("SSH login, directory changes, and exit update both titles from Core", async () => {
  const shell = { name: "zsh", key: "shell", shell: true };
  const ssh = { name: "ssh", key: "program" };
  const local = "xiaomi@Mi-M2: ~/works/herdr-xmux";
  const pane = { terminal: "t1", title: local, program: shell };
  const terminal = { address: "t1", cwd: "/Users/xiaomi/works/herdr-xmux" };
  const tab = { name: "1" };
  const { automaticTabTitle, floatingTerminalTitle } = await moduleAt(
    "../lib/xmux/tab-title.js", ["automaticTabTitle", "floatingTerminalTitle"],
    { home: () => "/Users/xiaomi", terminals: () => [terminal] },
  );

  for (const [program, title] of [
    [shell, local],
    [ssh, "gd@ai-m4:~"],
    [ssh, "gd@ai-m4:~/work"],
    [shell, local],
  ]) {
    Object.assign(terminal, { program, title });
    pane.program = program;
    assert.equal(floatingTerminalTitle(terminal), title);
    assert.equal(automaticTabTitle(tab, pane), title);
  }
  assert.equal(automaticTabTitle({ named: true, name: "Pinned name" }, pane), "Pinned name");
  assert.equal(automaticTabTitle(tab, { program: ssh, title: "gd@ai-m4:~" }), "gd@ai-m4:~");
  assert.equal(floatingTerminalTitle({ program: shell, foreground: { cwd: terminal.cwd } }), "zsh ~/works/herdr-xmux");
});

async function fileMenuFixture() {
  const overlays = [];
  const api = await moduleAt("../lib/xmux/file-menu.js", ["fileMenuTarget", "showFileMenu"], {
    spaces: () => [{ id: "owner", active: true }], openOverlay: o => overlays.push(o),
  });
  return { ...api, overlays };
}

test("all file menus carry absolute path, relative path, workspace, machine and owning space", async () => {
  const f = await fileMenuFixture();
  const target = f.fileMenuTarget({ path: "/repo/src/a b.js", root: "/repo", on: "server" }, { space: "remote", changed: true });
  assert.deepEqual(target, { path: "/repo/src/a b.js", root: "/repo", on: "server", space: "remote",
    top: "/repo", dir: false, relative: "src/a b.js", changed: true, staged: false });
  f.showFileMenu(target);
  assert.equal(f.overlays[0].mod, "xmux-files");
  assert.equal(f.overlays[0].props.target, target);
  assert.equal(f.fileMenuTarget({ path: "/a.js", root: "/" }).relative, "a.js");
});

test("Files menu replaces Open in new tab with one shared VS Code action", async () => {
  const f = await fileMenuFixture(), calls = [];
  const { contextMenuMethods } = await moduleAt("../mods/xmux-files/views/context-menu.js", ["contextMenuMethods"], {
    foundEditors: () => [{ bundle: "other", name: "Other Editor" }],
    shared: () => false, chatItems: () => [{ label: "Add to chat" }, { label: "Add to other chat" }],
  });
  const state = { menuSpace: "owner", spaceAgents: () => [], newAgentChoices: () => [],
    openInVsCode: file => calls.push(file) };
  for (const on of [null, "server"]) {
    const target = f.fileMenuTarget({ path: "/repo/a.js", root: "/repo", on });
    const groups = contextMenuMethods.menuItems.call(state, target);
    const items = groups.flat();
    assert.equal(items.some(i => i.label === "Open in new tab"), false);
    const vscode = items.filter(i => i.label === "Open in VS Code");
    assert.equal(vscode.length, 1);
    vscode[0].run();
    assert.deepEqual(calls.at(-1), { path: target.path, root: target.root, on, space: "owner" });
    assert.equal(items.some(i => i.label === "Open in Other Editor"), !on);
    assert.equal(groups[0].some(i => i.label === "Open in VS Code"), true);
    if (!on) assert.deepEqual(groups[1].map(i => i.label), ["Show in Finder"]);
    assert.deepEqual(groups.at(-1).map(i => i.label), ["Add to chat", "Add to other chat"]);
  }
});

test("Changes and Commits file rows open the menu without picking or staging", async () => {
  const f = await fileMenuFixture(), menus = [], rows = [];
  const node = () => new Proxy({}, { get: (_t, k) => (...args) => {
    if (k === "on_mouse_down") rows.at(-1).right = args[1];
    return node();
  } });
  const { sidebarMethods } = await moduleAt("../mods/xmux-changes/views/sidebar.js", ["sidebarMethods"], {
    theme: () => ({}), shared: () => null, TEXT: {},
    Row: config => { rows.push({ config }); return node(); },
    FileIcon: () => null, div: node, h_flex: node, DiffStat: () => null, StatusLetter: () => null,
    IconButton: () => null, fileMenuTarget: f.fileMenuTarget, showFileMenu: t => menus.push(t),
  });
  let stopped = 0, picked = 0, staged = 0;
  const state = { root: "/repo", on: "server", view: "flat", diffSpace: "remote", pick: () => picked++, indexAction: () => staged++ };
  for (const scope of ["unstaged", "staged", "commit", "committed"]) {
    sidebarMethods.fileRow.call(state, { path: "src/a.js" }, scope, 0);
    rows.at(-1).right({}, { stop_propagation: () => stopped++ });
    assert.equal(menus.at(-1).space, "remote");
    assert.equal(menus.at(-1).on, "server");
    assert.equal(menus.at(-1).relative, "src/a.js");
    assert.equal(menus.at(-1).changed, ["staged", "unstaged"].includes(scope));
  }
  assert.equal(stopped, 4);
  assert.equal(picked, 0);
  assert.equal(staged, 0);
});

test("VS Code opening keeps workspace and path separate, including remote SSH; failure is handled", async () => {
  const calls = [], errors = [];
  const vscode = await moduleAt("../lib/xmux/vscode.js", ["openInVsCode"], {
    resolveCommand: async () => "/Custom Apps/bin/code",
    exec: async (...args) => { calls.push(args); return { code: 0 }; },
    hc: async () => ({ code: 0, stdout: JSON.stringify({ machines: [{ name: "server", target: "my host" }] }) }),
  });
  const { outsideMethods: state } = await moduleAt("../mods/xmux-files/actions/outside.js", ["outsideMethods"], {
    ...vscode, launchVsCode: vscode.openInVsCode, setShared: (...args) => errors.push(args),
  });
  const file = { root: "/repo with spaces", path: "/repo with spaces/a b.js" };
  await state.openInVsCode(file);
  assert.deepEqual(calls.at(-1), ["/Custom Apps/bin/code",
    ["--reuse-window", file.root, file.path], {}]);
  await state.openInVsCode({ ...file, on: "server" });
  assert.deepEqual(calls.at(-1)[1], ["--remote", "ssh-remote+my host", file.root, file.path]);
  await assert.doesNotReject(state.openInVsCode({ ...file, on: "missing" }));
  assert.match(errors.at(-1)[1], /No SSH target/);
  assert.equal(calls.length, 2);
  await state.openInVsCode({ root: "/demo", on: "server" });
  assert.deepEqual(calls.at(-1), ["/Custom Apps/bin/code", ["--remote", "ssh-remote+my host", "/demo"], {}]);
  assert.deepEqual(errors.at(-1), ["xmux-files.error", null]);
});

test("shared VS Code launcher infers a workspace and never opens an unrelated local folder", async () => {
  const calls = [];
  const { openInVsCode } = await moduleAt("../lib/xmux/vscode.js", ["openInVsCode"], {
    resolveCommand: async () => "/bin/code",
    exec: async (...args) => { calls.push(args); return { code: 0 }; },
    hc: async () => ({ code: 1, stderr: "Machine lookup failed" }),
  });
  await openInVsCode({ path: "/repo/src/a b.js" });
  assert.deepEqual(calls[0], ["/bin/code",
    ["--reuse-window", "/repo/src", "/repo/src/a b.js"], {}]);
  await assert.rejects(openInVsCode({ root: "/repo", on: "offline" }), /Machine lookup failed/);
  await assert.rejects(openInVsCode({}), /Missing VS Code/);
  assert.equal(calls.length, 1);
});

test("shared VS Code launcher reports folder and file launch errors to the caller", async () => {
  const { openInVsCode } = await moduleAt("../lib/xmux/vscode.js", ["openInVsCode"], {
    resolveCommand: async () => "/bin/code",
    exec: async () => ({ code: 1, stderr: "VS Code missing" }),
  });
  await assert.rejects(openInVsCode({ root: "/repo" }), /VS Code missing/);
  await assert.rejects(openInVsCode({ path: "/repo/file" }), /VS Code missing/);
});

test("a preview restored on another client rebases machine, space and tab IDs to its owning space", async () => {
  const { restoreViewerSource } = await moduleAt("../lib/xmux/file-preview.js", ["restoreViewerSource"]);
  const entry = { space: "m5/space-id", tab: "m5/tab-id", file: { root: "/repo", path: "/repo/a.js", on: "m5" } };
  const local = restoreViewerSource(entry, [{ id: "space-id", machine: null, tabs: [{ id: "tab-id" }] }]);
  assert.deepEqual(local, { space: "space-id", tab: "tab-id", file: { root: "/repo", path: "/repo/a.js", on: null } });
  const remote = restoreViewerSource(local, [{ id: "server/space-id", machine: "server", tabs: [{ id: "server/tab-id" }] }]);
  assert.equal(remote.file.on, "server");
  assert.equal(remote.space, "server/space-id");
  assert.equal(remote.tab, "server/tab-id");
  assert.equal(restoreViewerSource(entry, [{ id: "other", machine: "wrong" }]), entry);
});

test("rapid Files clicks bind same-named previews to distinct tabs and reselect by path", async () => {
  const data = new Map();
  const requests = [];
  const space = { id: "space", active: true, tabs: [] };
  const panes = [];
  const deps = {
    spaces: () => [space], panes: () => panes,
    shared: (key) => data.get(key), setShared: (key, value) => data.set(key, value),
    run: (name, args) => requests.push([name, args]),
  };
  const registry = await moduleAt("../lib/xmux/file-preview.js",
    ["VIEWERS", "viewerEntries", "setViewer", "bindViewerTab", "findViewerTab", "viewerIsOpening", "openFilePreview"], deps);
  const { viewerEntries } = registry;
  const { openMethods } = await moduleAt("../mods/xmux-files/actions/open.js", ["openMethods"], { ...deps, ...registry });
  const first = { path: "/repo/a/main.js" };
  const second = { path: "/repo/b/main.js" };
  openMethods.openFile(first);
  openMethods.openFile(second);
  openMethods.openFile(first);
  assert.deepEqual(requests.map(([name]) => name), ["tab.new", "tab.new"]);

  // Herdr can publish the two new tabs before either viewer has bound its tab.
  for (const [index, [, request]] of requests.entries()) {
    const id = `tab-${index}`;
    space.tabs.push({ id, name: request.name });
    panes.push({ tab: id, mod: "xmux-files" });
  }
  for (const [id, entry] of Object.entries(viewerEntries()).reverse())
    openMethods.bindViewerTab(id, entry);
  for (const tab of space.tabs) tab.name = "main.js";
  requests.length = 0;
  openMethods.openFile(first);
  openMethods.openFile(second);
  assert.deepEqual(requests, [["tab.select", { id: "tab-0" }], ["tab.select", { id: "tab-1" }]]);
});

test("terminal links use the clicked Space and machine and share the Files tab registry", async () => {
  const folder = await mkdtemp(tmpdir() + "/xmux-links-");
  try {
    const path = (await realpath(folder)) + "/note #1.md";
    await writeFile(path, "# Link preview");
    const registry = new Map();
    const requests = [];
    const notices = [];
    const currentSpaces = [{ id: "local", machine: null, active: true }, { id: "m4/other", machine: "m4" }];
    const spaces = () => currentSpaces;
    const { openFilePreview } = await moduleAt("../lib/xmux/file-preview.js", ["openFilePreview"], {
      spaces, panes: () => [],
      shared: (key) => registry.get(key), setShared: (key, value) => registry.set(key, value),
      run: (name, args) => requests.push([name, args]),
    });
    const { handleLink } = await moduleAt("../mods/xmux-files/link.js", ["handleLink"], {
      spaces, openFilePreview, isImage: () => false, parentOf: (name) => name.slice(0, name.lastIndexOf("/")),
      viewable: (text) => ({ text }), notify: (notice) => notices.push(notice),
      exec: async (command, args, { on }) => {
        assert.equal(on, "m4");
        return promisify(execFile)(command, args).then(({ stdout }) => ({ code: 0, stdout }));
      },
      readPreviewText: async ({ path: name, on }) => {
        assert.equal(on, "m4");
        return { text: await readFile(name, "utf8") };
      },
    });
    const source = { space: "m4/other", machine: "m4", cwd: folder };
    assert.equal(await handleLink({ link: { kind: "file", raw: "./note #1.md", path: "/wrong.md" }, source }), "handled");
    assert.equal(await handleLink({ link: { kind: "file", raw: "file://" + encodeURI(path).replace("#", "%23") }, source }), "handled");
    assert.equal(requests.length, 1);
    assert.equal(requests[0][0], "tab.new");
    assert.equal(requests[0][1].space, source.space);
    assert.deepEqual(requests[0][1].props.file, { path, root: await realpath(folder), on: "m4" });
    assert.deepEqual(notices, []);
  } finally {
    await rm(folder, { recursive: true });
  }
});

test("terminal links pass editor positions and provide feedback for unavailable remote paths", async () => {
  const notices = [];
  const { handleLink } = await moduleAt("../mods/xmux-files/link.js", ["handleLink"], {
    spaces: () => [{ id: "s1" }, { id: "m4/s1", machine: "m4" }],
    exec: async () => ({ code: 1, stdout: "" }),
    notify: (notice) => notices.push(notice.body),
    openFilePreview: () => assert.fail("A rejected link must not open a preview"),
  });
  const source = { space: "s1", machine: null, cwd: "/repo" };
  assert.equal(await handleLink({ link: { kind: "url", raw: "vscode://file/repo/a.ts:42" }, source }), "pass");
  assert.equal(await handleLink({ link: { kind: "file", raw: "./a.ts:42:7", path: "/repo/a.ts" }, source }), "pass");
  assert.equal(await handleLink({
    link: { kind: "file", raw: "./a.ts#L42-L45", path: "/repo/a.ts", line: 42 },
    source,
  }), "pass");
  assert.equal(await handleLink({ link: { kind: "file", raw: "./gone.md", path: "/repo/gone.md" }, source }), "pass");
  assert.deepEqual(notices, []);
  assert.equal(await handleLink({
    link: { kind: "file", raw: "./gone.md", path: null },
    source: { ...source, space: "m4/s1", machine: "m4" },
  }), "pass");
  assert.deepEqual(notices, ["File does not exist on m4."]);
});

test("the popup stays alive until an asynchronous editor launch completes", async () => {
  const handlers = [], closed = [], gate = deferred();
  const node = () => new Proxy({}, { get: (_t, k) => (...args) => {
    if (k === "on_click") handlers.push(args[0]);
    if (k === "when" && args[0]) args[1](node());
    return node();
  } });
  const { contextMenuMethods } = await moduleAt("../mods/xmux-files/views/context-menu.js", ["contextMenuMethods"], {
    theme: () => ({}), props: () => ({ overlay: "popup" }), TEXT: {}, div: node, v_flex: node,
    closeOverlay: id => closed.push(id), setShared() {},
  });
  const state = { menuItems: () => [[{ id: "vscode", label: "Open in VS Code", run: () => gate.promise }]] };
  contextMenuMethods.menuView.call(state);
  const running = handlers[0]({}, {});
  assert.deepEqual(closed, []);
  gate.resolve();
  await running;
  assert.deepEqual(closed, ["popup"]);
});

test("chat references follow the receiving pane, space and machine", async () => {
  const agent = { address: "remote/t1", pane: "pane", space: "remote/one" };
  const state = { focus: { pane: "pane", terminal: agent.address } };
  const terminal = { address: agent.address, state: "live" };
  const overlays = [], commands = [], calls = [], sleeps = [];
  const { chatItems, chatText } = await moduleAt("../lib/xmux/chat-menu.js", ["chatItems", "chatText"], {
    focused: () => state.focus, agents: () => [agent], terminals: () => [terminal],
    panes: () => [{ pane: agent.pane, cwd: "/project/src" }],
    spaces: () => [{ id: agent.space, machine: "remote" }], openOverlay: o => overlays.push(o),
    run: command => commands.push(command),
    exec: async (...args) => { calls.push(args); return { code: 0, stdout: "Mi-Local\n" }; },
  });
  const target = { space: "remote/one", on: "remote", root: "/project", path: "/project/docs/file name.md" };
  assert.equal(chatText(target, agent), " ../docs/file name.md ");
  assert.equal(chatText({ ...target, space: "remote/two" }, agent), " /project/docs/file name.md ");
  assert.equal(chatText({ ...target, on: "mi-ber" }, agent), " mi-ber:/project/docs/file name.md ");
  assert.equal(chatText({ url: "https://example.org/issue" }, agent), " https://example.org/issue ");
  chatItems(target)[1].run();
  assert.deepEqual(overlays[0].props, { mode: "chat-picker", target });
  assert.ok(overlays[0].width > overlays[0].height);
  state.focus = { pane: "shell", terminal: "t0" };
  assert.equal(chatItems(target)[0].disabled, true);
  state.focus = { pane: agent.pane, terminal: agent.address };
  let clipboard = "previous";
  const cx = {
    read_from_clipboard: () => clipboard,
    write_to_clipboard: text => { clipboard = text; },
    spawn: task => task(cx),
    sleep: () => new Promise(resolve => sleeps.push(resolve)),
  };
  const pending = chatItems(target)[0].run(cx);
  assert.deepEqual(commands, ["terminal.paste"]);
  assert.equal(clipboard, " ../docs/file name.md ");
  sleeps.shift()();
  await pending;
  assert.equal(clipboard, "previous");

  const localToRemote = chatItems({ ...target, on: null })[0].run(cx);
  await Promise.resolve();
  assert.deepEqual(calls, [["hostname", [], { on: null, timeout: 2000 }]]);
  assert.equal(clipboard, " Mi-Local:/project/docs/file name.md ");
  sleeps.shift()();
  await localToRemote;
  assert.equal(clipboard, "previous");
});

test("chat picker defaults to the current space and navigates both columns with the keyboard", async () => {
  const chats = [
    { address: "remote/t1", space: "remote/earlier" },
    { address: "remote/t2", space: "remote/current" },
    { address: "remote/t3", space: "remote/current" },
  ];
  const spaces = [
    { id: "remote/earlier", machine: "remote" },
    { id: "remote/current", machine: "remote", active: true },
  ];
  const closed = [], accepted = [];
  const { chatPickerMethods } = await moduleAt("../mods/xmux-files/views/chat-picker.js", ["chatPickerMethods"], {
    agents: () => chats, machines: () => [{ name: "remote" }], spaces: () => spaces,
    closeOverlay: id => closed.push(id), ScrollHandle: { new: () => ({ scroll_to_item() {} }) },
  });
  const picker = { ...chatPickerMethods, addToPickedChat: agent => accepted.push(agent.address) };
  const cx = { focus_handle: () => ({ focus() {} }), stop_propagation() {}, notify() {} };
  picker.initChatPicker({}, cx);
  assert.equal(picker.chatAgent, "remote/t2");
  assert.equal(picker.chatColumn, "agent");
  const key = (name, selected = chats[1]) => picker.chatPickerKey({ key: name }, cx, [null, "remote"], chats, selected, "dialog");
  key("down");
  assert.equal(picker.chatAgent, "remote/t3");
  key("enter", chats[2]);
  assert.deepEqual(accepted, ["remote/t3"]);
  key("left");
  assert.equal(picker.chatColumn, "machine");
  key("up");
  assert.equal(picker.chatMachine, null);
  key("enter");
  assert.equal(picker.chatColumn, "agent");
  key("escape");
  assert.deepEqual(closed, ["dialog"]);
});

test("Files skips hidden refreshes and discards the first A read after switching A–B–A", async () => {
  const reads = [];
  const { readMethods } = await moduleAt("../mods/xmux-files/files/reads.js", ["readMethods"], {
    PER_FOLDER: 500,
    exec: (_cmd, args) => new Promise((reply) => reads.push({ folder: args.at(-1), reply })),
    resolveGitRoot: async () => null,
    sortEntries: (items) => items,
  });
  const tasks = [];
  const app = Object.assign({}, readMethods, {
    saved: new Map(),
    treeVisible: () => false,
    location: () => ({ cwd: "/a", on: "remote", space: "A" }),
  });
  const cx = { spawn: (run) => tasks.push(run(cx)), notify() {}, timer: {} };
  app.refresh(cx);
  assert.deepEqual(reads, []);
  app.treeVisible = () => true;
  app.refresh(cx);
  app.refresh(cx, false, { cwd: "/b", on: "remote", space: "B" });
  app.refresh(cx);
  assert.deepEqual(reads.map(({ folder }) => folder), ["/a", "/b", "/a"]);
  reads[2].reply({ code: 0, stdout: "f\0fresh\0" });
  await tasks[2];
  for (const read of reads.slice(0, 2)) read.reply({ code: 0, stdout: "f\0stale\0" });
  await Promise.all(tasks);
  assert.deepEqual(app.entries.get(""), [{ name: "fresh", dir: false }]);
  assert.equal(app.loading, null);
});

test("Files marks interrupted refreshes dirty when the tree is hidden", async (t) => {
  for (const phase of ["between folders", "after folders", "after Git root lookup"]) {
    await t.test(phase, async () => {
      const folder = deferred();
      const gitRoot = deferred();
      let visible = true;
      const read = [];
      const scanned = [];
      const { readMethods } = await moduleAt("../mods/xmux-files/files/reads.js", ["readMethods"], {
        resolveGitRoot: async (cwd) => { read.push(cwd); return gitRoot.promise; },
        readWorktreeStatus: async (top) => { scanned.push(top); return null; },
      });
      const place = { cwd: "/project", on: "remote", space: "space" };
      const app = {
        ...readMethods, key: JSON.stringify(place), folders: new Set(phase === "between folders" ? ["sub"] : []),
        location: () => place, treeVisible: () => visible,
        async loadFolder(path) { assert.equal(path, ""); await folder.promise; },
      };
      let job;
      const cx = { notify() {}, spawn: (run) => { job = run(cx); } };
      app.refresh(cx);
      assert.equal(app.treeDirty, false);
      if (phase === "after Git root lookup") {
        folder.resolve();
        await new Promise(setImmediate);
        assert.deepEqual(read, [place.cwd]);
      }
      visible = false;
      folder.resolve();
      gitRoot.resolve(place.cwd);
      await job;
      assert.equal(app.treeDirty, true);
      assert.equal(app.treeRequest, null);
      assert.deepEqual(scanned, []);
      if (phase !== "after Git root lookup") assert.deepEqual(read, []);
    });
  }
});

test("windowed scroll rows reach later entries and clamp after the list shrinks", async () => {
  const element = () => {
    const value = new Proxy({}, { get: () => () => value });
    return value;
  };
  let scrollY = 700;
  const handle = { viewport_size: () => ({ height: 100 }), offset: () => ({ y: scrollY }) };
  const { ScrollRows } = await moduleAt("../lib/xmux/scroll-rows.js", ["ScrollRows"], {
    div: element,
    v_flex: element,
    ScrollHandle: { new: () => handle },
    Scrollbar: { vertical: element },
  });
  const drawn = [];
  const rows = Array.from({ length: 100 }, (_, i) => ({
    height: 20,
    render() { drawn.push(i); return element(); },
  }));
  const view = new ScrollRows();
  let redraws = 0;
  const cx = { notify: () => redraws++ };
  view.sync(cx);
  view.sync(cx);
  assert.equal(redraws, 1);
  view.render("rows", rows);
  assert(drawn.includes(35));
  assert(!drawn.includes(0) && !drawn.includes(99));
  // Small scroll inside overscan margin skips redundant full-view redraws.
  scrollY = 740;
  view.sync(cx);
  assert.equal(redraws, 1);
  // Scrolling near the rendered window edge triggers a redraw.
  scrollY = 900;
  view.sync(cx);
  assert.equal(redraws, 2);
  drawn.length = 0;
  view.render("rows", rows.slice(0, 2));
  assert.deepEqual(drawn, [0, 1]);
  scrollY = 0;
  drawn.length = 0;
  view.render("rows", rows);
  assert(drawn.includes(0) && !drawn.includes(35));
  drawn.length = 0;
  let item;
  handle.scroll_to_item = index => { item = index; };
  view.render("rows", rows, { reveal: 93 });
  assert.equal(drawn[item - 1], 93);
  assert(!drawn.includes(0));
});

test("reveal includes the Space heading when it fits and always keeps the target visible", async () => {
  const element = () => {
    const el = new Proxy({}, { get: () => () => el });
    return el;
  };
  let offset, height, selected;
  const handle = {
    viewport_size: () => ({ height }), offset: () => ({ y: offset }),
    scroll_to_item: index => { selected = index; },
  };
  const { ScrollRows } = await moduleAt("../lib/xmux/scroll-rows.js", ["ScrollRows"], {
    div: element, v_flex: element, ScrollHandle: { new: () => handle }, Scrollbar: { vertical: element },
  });
  const view = new ScrollRows();
  const drawn = [];
  const rows = Array.from({ length: 100 }, (_, i) => ({
    height: i === 30 ? 34 : i === 32 ? 26 : 30,
    render() { drawn.push(i); return element(); },
  }));
  function reveal(y, h, start = 30) {
    offset = y;
    height = h;
    selected = null;
    drawn.length = 0;
    view.render("spaces", rows, { reveal: 32, revealStart: start });
    return drawn[selected - 1];
  }
  // Heading starts at 900, child ends at 990.
  assert.equal(reveal(2000, 90), 30);
  assert.equal(reveal(901, 120), 30);
  assert.equal(reveal(2000, 89), 32);
  assert.equal(reveal(0, 90), 32);
  assert.equal(reveal(2000, 120, 35), 32); // Pinned above its Space.
});

test("windowed rows sync window mouse events only when scroll offset actually moves", async () => {
  const element = () => {
    const handlers = {};
    const value = new Proxy({ handlers }, { get(target, key) {
      if (key in target) return target[key];
      return (...args) => {
        if (key.startsWith("on_")) handlers[key] = args;
        return value;
      };
    } });
    return value;
  };
  let scrollY = 0;
  const { ScrollRows } = await moduleAt("../lib/xmux/scroll-rows.js", ["ScrollRows"], {
    div: element, v_flex: element,
    ScrollHandle: { new: () => ({ viewport_size: () => ({ height: 100 }), offset: () => ({ y: scrollY }) }) },
    Scrollbar: { vertical: element },
  });
  const view = new ScrollRows();
  const handlers = view.render("rows", []).handlers;
  const [move] = handlers.on_window_mouse_move;
  const [releaseButton, release] = handlers.on_window_mouse_up;
  assert.equal(releaseButton, "left");
  const calls = [];
  const cx = {};
  view.afterScroll = (context) => calls.push(context);
  // Dragging elsewhere in the window leaves scrollY unchanged and schedules nothing.
  move({ pressed_button: "left" }, cx);
  release(null, cx);
  assert.deepEqual(calls, []);
  // Moving the scrollbar thumb changes scrollY and schedules sync, even without mouse_down bubbling.
  scrollY = 120;
  move({ pressed_button: "right" }, cx);
  move({}, cx);
  assert.deepEqual(calls, []);
  move({ pressed_button: "left" }, cx);
  move({ pressed_button: "left" }, cx);
  assert.deepEqual(calls, [cx]);
  scrollY = 240;
  release(null, cx);
  assert.deepEqual(calls, [cx, cx]);
});

test("Changes compares the Git image versions for each diff scope", async () => {
  const { imageVersions } = await moduleAt("../mods/xmux-changes/views/image-diff.js", ["imageVersions"]);
  const path = "folder/image.png";
  const refs = (scope, file = {}, commit) =>
    imageVersions(scope, file, path, commit).map((side) => side?.revision ?? side?.path ?? null);
  assert.deepEqual(refs("unstaged", { fresh: true }), [null, path]);
  assert.deepEqual(refs("unstaged"), [":" + path, path]);
  assert.deepEqual(refs("unstaged", { unstagedStatus: "D" }), [":" + path, null]);
  assert.deepEqual(refs("staged"), ["HEAD:" + path, ":" + path]);
  assert.deepEqual(refs("conflict"), [":2:" + path, ":3:" + path]);
  assert.deepEqual(refs("committed", {}, { base: "base" }), ["base:" + path, "HEAD:" + path]);
  assert.deepEqual(refs("commit", { previousPath: "old.png" }, { hash: "hash" }), ["hash^1:old.png", "hash:" + path]);
  assert.deepEqual(refs("patch", { added: true, after: "head" }), [null, "head:" + path]);
});

test("Changes reuses remote state until the branch changes or the repository is invalidated", async () => {
  const { cachedQuery, invalidateQueries } = await moduleAt("../lib/xmux/query-cache.js",
    ["cachedQuery", "invalidateQueries"], { shared: () => undefined });
  const branches = [];
  const { gitMethods } = await moduleAt("../mods/xmux-changes/git/repository.js", ["gitMethods"], {
    cachedQuery, invalidateQueries, invalidateWorktreeStatus() {},
    readCommitted: async () => [], readBranchAndRepo: async () => ({}),
    readRemoteState: async (_git, branch) => {
      branches.push(branch);
      return { branch };
    },
    remoteAction: async (_git, state) => ({ kind: "pull", branch: state.branch }),
  });
  const app = {
    ...gitMethods, source: { cwd: "/repo/subdir", on: "remote" },
    settings: { limits: { files: 100 } }, root: "/repo", on: "remote",
  };
  app.context = app.contextKey();
  const status = { branch: "main", oid: "head", upstream: null, ahead: 0, behind: 0 };
  const read = () => app.readSidebarState(null, status, () => true);
  await read();
  await read();
  assert.deepEqual(branches, ["main"]);
  status.branch = "topic";
  await read();
  assert.equal(app.remoteState.branch, "topic");
  assert.equal(app.remoteAction.branch, "topic");
  app.invalidateRepository();
  await read();
  assert.deepEqual(branches, ["main", "topic", "topic"]);
});

test("Changes conflict previews use bounded text reads and retry recoverable errors", async () => {
  let failure;
  const { diffMethods } = await moduleAt("../mods/xmux-changes/views/diff.js", ["diffMethods"], {
    isImage: () => false,
    readPreviewText: async (source) => {
      assert.deepEqual(source, { path: "/repo/conflict.txt", on: "remote" });
      if (failure) throw failure;
      return { text: "resolved" };
    },
    conflictRows: () => null,
  });
  const app = {
    ...diffMethods, root: "/repo", on: "remote", path: "conflict.txt", scope: "unstaged",
    selection: "conflict", diffToken: 0,
    diffFile: () => ({ conflict: true, unstaged: true }), fullFile: () => false, isCurrent: () => true,
    git: async () => ({ code: 0, stdout: "100644 abc 2\tconflict.txt\0" + "100644 def 3\tconflict.txt\0" }),
    showLines(lines) { this.rows = lines; },
  };
  let job;
  const cx = { notify() {}, spawn: (run) => { job = run(cx); } };
  const load = async (code, message) => {
    failure = code ? Object.assign(new Error(message), { code }) : null;
    app.loadDiff(cx, true);
    await job;
  };
  for (const code of ["limit", "changed", "transfer", "read", "unknown"]) {
    await load(code, code === "limit" ? "File exceeds the 12 MiB preview limit." : "Cannot read.");
    assert.equal(app.note, "Conflict: " + failure.message);
    assert.equal(app.retryableSelection, code === "unknown" ? null : app.selection);
  }
  await load("binary");
  assert.deepEqual(app.rows, ["Conflict: binary file, no text diff."]);
  await load("missing");
  assert.deepEqual(app.rows, ["Conflict: this file is no longer available."]);
  await load();
  assert.equal(app.retryableSelection, null);
  assert.deepEqual(app.rows, ["No conflict markers left. Stage the file to mark it resolved."]);
});

test("JPEG preview retries beyond 64 KiB within the 512 KiB cap and SVG keeps its limit", async (t) => {
  const home = await mkdtemp(tmpdir() + "/xmux-preview-image-");
  t.after(() => rm(home, { recursive: true, force: true }));
  const jpeg = Buffer.alloc(2 + 2 * (2 + 65535) + 9);
  jpeg.set([0xff, 0xd8]);
  for (const offset of [2, 2 + 2 + 65535]) jpeg.set([0xff, 0xe1, 0xff, 0xff], offset);
  jpeg.set([0xff, 0xc0, 0x00, 0x07, 0x08, 0x00, 0x40, 0x00, 0x80], jpeg.length - 9);
  const { dimensions } = imageFormat;
  assert.equal(dimensions(jpeg.subarray(0, 64 * 1024)), null);

  const probes = [];
  const exec = async (command, args) => {
    if (args[2] === "preview-header") probes.push(Number(args[4]));
    return promisify(execFile)(command, args, { maxBuffer: 8 * 1024 * 1024 })
      .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
        ({ code, stdout, stderr }) => ({ code, stdout, stderr }));
  };
  const { readPreviewImage } = await moduleAt("../lib/xmux/preview-cache.js", ["readPreviewImage"],
    { ...imageFormat, appHome: () => home, Buffer, createHash, exec });
  const path = home + "/metadata.jpg";
  await writeFile(path, jpeg);
  const { kind, width, height } = await readPreviewImage({ path });
  assert.deepEqual({ kind, width, height }, { kind: "jpeg", width: 128, height: 64 });
  assert.deepEqual(probes.splice(0), [64 * 1024, jpeg.length]);

  const large = home + "/large.jpeg";
  await writeFile(large, Buffer.concat([jpeg, Buffer.alloc(512 * 1024)]));
  await readPreviewImage({ path: large });
  assert.deepEqual(probes.splice(0), [64 * 1024, 512 * 1024]);

  const svg = home + "/large.svg";
  await writeFile(svg, "<svg/>" + " ".repeat(64 * 1024));
  await assert.rejects(readPreviewImage({ path: svg }), /64 KiB/);
  assert.deepEqual(probes, []);
});

test("preview bounds reads at 12 MiB and reuses the transfer and cached bytes for the same version", async (t) => {
  const home = await mkdtemp(`${tmpdir()}/xmux-preview-`);
  t.after(() => rm(home, { recursive: true, force: true }));
  let copies = 0;
  const exec = async (command, args) => {
    if (args[2] === "preview-copy") copies++;
    return promisify(execFile)(command, args, { maxBuffer: 8 * 1024 * 1024 })
      .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
        ({ code, stdout, stderr }) => ({ code, stdout, stderr }));
  };
  const { PREVIEW_LIMIT, readPreviewText } = await moduleAt("../lib/xmux/preview-cache.js",
    ["PREVIEW_LIMIT", "readPreviewText"], { appHome: () => home, Buffer, createHash, exec, isImage: () => false });
  const path = `${home}/note 'boundary'.txt`;
  const size = 12 * 1024 * 1024;
  assert.equal(PREVIEW_LIMIT, size);
  const text = "a".repeat(4 * 1024 * 1024 - 1) + "界" + "b".repeat(8 * 1024 * 1024 - 2);
  await writeFile(path, text);
  const [first, second] = await Promise.all([readPreviewText({ path }), readPreviewText({ path })]);
  assert.equal(first.text, text);
  assert.equal(first.path, second.path);
  assert.equal(copies, 1);
  assert.deepEqual(await readPreviewText({ path }, first.path), { path: first.path });
  await writeFile(path, text + "x");
  await assert.rejects(readPreviewText({ path }), { code: "limit" });
  assert.equal(copies, 1);
});

test("preview drops temporary data after an interrupted read or a changed working file", async (t) => {
  const home = await mkdtemp(`${tmpdir()}/xmux-preview-failure-`);
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = `${home}/note.txt`;
  await writeFile(path, "old");
  let fail = true;
  const exec = async (command, args) => {
    const copy = args[2] === "preview-copy";
    const result = await promisify(execFile)(command, args)
      .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
        ({ code, stdout, stderr }) => ({ code, stdout, stderr }));
    if (copy && fail) return { ...result, code: 1, stderr: "connection closed" };
    if (copy) await writeFile(path, "new text");
    return result;
  };
  const { readPreviewText } = await moduleAt("../lib/xmux/preview-cache.js",
    ["readPreviewText"], { appHome: () => home, Buffer, createHash, exec, isImage: () => false });
  await assert.rejects(readPreviewText({ path }), { code: "transfer" });
  assert.deepEqual(await readdir(`${home}/data/xmux-preview`), []);
  fail = false;
  await assert.rejects(readPreviewText({ path }), { code: "changed" });
  assert.deepEqual(await readdir(`${home}/data/xmux-preview`), []);
});

test("saving a panel choice prunes deleted Spaces while keeping offline remote machines", async () => {
  const key = "xmux.explicit-panels.v1";
  const preferenceKey = (id) => JSON.stringify(["root", "panel", "stack", id]);
  const state = new Map([[key, {
    [preferenceKey("deleted")]: "files",
    [preferenceKey("m4/live")]: "changes",
    [preferenceKey("m4/deleted")]: "files",
    [preferenceKey("m5/offline")]: "changes",
    "{malformed": "files",
  }]]);
  const { rememberPanel } = await moduleAt("../lib/xmux/panel-preferences.js", ["rememberPanel"], {
    spaces: () => [{ id: "active", active: true }, { id: "m4/live", machine: "m4" }],
    shared: (name) => state.get(name), setShared: (name, value) => state.set(name, value),
  });
  rememberPanel({ id: "root" }, "panel", "stack", "files");
  assert.deepEqual(state.get(key), {
    [preferenceKey("active")]: "files",
    [preferenceKey("m4/live")]: "changes",
    [preferenceKey("m5/offline")]: "changes",
  });
});

test("a panel is restored only after a choice and a deferred restore checks the current Space", async () => {
  const panels = { id: "root", children: [{ id: "panel", hidden: true,
    children: [{ id: "stack", active: "changes", children: [{ id: "changes" }, { id: "files" }] }] }] };
  const find = (node, id) => node.id === id ? node : (node.children ?? []).map((child) => find(child, id)).find(Boolean);
  let active = { id: "a", active: true };
  const calls = [];
  const state = new Map();
  const deps = { spaces: () => [active], layout: () => panels, find,
    shared: (key) => state.get(key), setShared: (key, value) => state.set(key, value),
    run: (name, args) => calls.push([name, args]),
  };
  const { rememberPanel, panelPreference } = await moduleAt("../lib/xmux/panel-preferences.js",
    ["rememberPanel", "panelPreference"], deps);
  const { panelMemoryMethods } = await moduleAt("../mods/xmux-tabs/views/panel-memory.js",
    ["panelMemoryMethods"], { ...deps, panelPreference });
  const app = { ...panelMemoryMethods, config: () => ({ rememberPanels: { container: "panel", stack: "stack" } }) };
  let scheduled;
  const cx = { timer: { after: (_ms, callback) => { scheduled = callback; return { cancel() {} }; } } };
  const switchTo = (id) => { active = { id, active: true }; app.queuePanelSync(panels, active, cx); scheduled(); };
  switchTo("a");
  assert.equal(state.size, 0);
  rememberPanel(panels, "panel", "stack", "files");
  switchTo("b");
  assert.deepEqual(calls, []);
  switchTo("a");
  assert.deepEqual(calls, [["layout.select", { stack: "stack", child: "files" }], ["layout.show", { id: "panel" }]]);
  switchTo("b");
  active = { id: "a", active: true };
  app.queuePanelSync(panels, active, cx);
  active = { id: "remote/b", active: true };
  scheduled();
  assert.equal(calls.length, 2);
});

test("the tab bar and Space row open the menu by default and a terminal on Shift-click", async () => {
  const calls = [];
  const space = { id: "target" };
  const { newTabClick } = await moduleAt("../lib/xmux/new-terminal.js", ["newTabClick"], {
    openOverlay: overlay => calls.push([overlay.mod, overlay.props.space]),
    openTerminalTab: target => calls.push(["terminal", target.id]),
  });
  newTabClick(space, { modifiers: { shift: false } });
  newTabClick(space, { modifiers: { shift: true } });
  newTabClick(space);
  assert.deepEqual(calls, [["xmux-new-menu", "target"], ["terminal", "target"], ["xmux-new-menu", "target"]]);
});

async function sidebarDragFixture() {
  const space = { id: "s", tabs: ["A", "B", "C"].map(id => ({ id })) };
  const calls = [];
  const { Agents } = await moduleAt("../mods/xmux-sidebar/views/agents.js", ["Agents"], {
    spaces: () => [space], terminals: () => [], run: (...args) => calls.push(args),
    ScrollRows: class {}, localStorage: { getItem: () => null },
  });
  const cx = { notify() {}, stop_propagation() {}, focus_handle() {}, timer: { every() {} } };
  const view = new Agents();
  view.init(null, cx);
  const event = (y, offset) => ({ position: { x: 10, y: y + offset }, bounds: { x: 0, y, width: 100, height: 30 } });
  return { view, cx, space, event, calls };
}

test("sidebar crossing a row by two pixels does not activate drag", async () => {
  const { view, cx, space, event } = await sidebarDragFixture();
  const [a, b] = space.tabs;
  view.beginTabDrag(space, a, event(0, 29), cx);
  view.hoverTabRow?.(space, b, true, cx);
  view.hoverTab(space, b, event(30, 1), cx);
  assert.equal(view.tabDrag.active, false);
});

test("sidebar drop hits the current row after another row vacates its bounds", async () => {
  const { view, cx, space, event, calls } = await sidebarDragFixture();
  const [a, b, c] = space.tabs;
  view.hoverTab(space, b, event(30, 20), cx);
  view.beginTabDrag(space, a, event(0, 15), cx);
  view.hoverTab(space, c, event(30, 20), cx);
  view.finishTabDrag(space, c, event(30, 20), cx);
  assert.deepEqual(calls, [["tab.move", { id: "A", index: 3 }]]);
});

test("invalid releases cancel a sidebar reorder without swallowing the next click", async () => {
  const { view, cx, space, event, calls } = await sidebarDragFixture();
  const [a, b] = space.tabs;
  for (const [destination, release] of [[{ id: "other" }, event(30, 20)], [space, event(30, 60)]]) {
    view.beginTabDrag(space, a, event(0, 15), cx);
    view.hoverTab(space, b, event(30, 20), cx);
    view.finishTabDrag(destination, b, release, cx);
    assert.equal(view.tabDrag, null);
    assert.deepEqual(calls, []);
  }
  view.beginTabDrag(space, a, event(0, 15), cx);
  view.finishTabDrag(space, a, event(0, 17), cx);
  assert.equal(view.suppressClick, false);
  assert.deepEqual(calls, [["space.select", { id: "s" }], ["tab.select", { id: "A" }]]);
});

test("window release cancels only the unconsumed gesture, even with a fresh press", () => {
  let drag = {}, release, move, flush;
  const root = {
    on_window_mouse_up(_button, callback) { release = callback; return this; },
    on_window_mouse_move(callback) { move = callback; return this; },
  };
  const cx = { timer: { after(_delay, callback) { flush = callback; } } };
  gestures.watchRelease(root, () => drag, () => { drag = null; });
  release({}, cx);
  const next = drag = {};
  flush();
  assert.equal(drag, next);
  release({}, cx);
  flush();
  assert.equal(drag, null);
  drag = {};
  move({}, cx);
  assert.equal(drag, null);
});

test("machine and Space rows distinguish selection from sorting and reject cross-machine moves", async () => {
  const row = () => ({
    when() { return this; }, tooltip() { return this; }, justify_center() { return this; },
    on_hover() { return this; }, on_mouse_move() { return this; },
    on_mouse_down(_, fn) { this.down = fn; return this; },
    on_mouse_up(_, fn) { this.up = fn; return this; },
  });
  const localStorage = { getItem: () => null, setItem() {} };
  const calls = [];
  const spaces = [{ id: "a" }, { id: "b" }, { id: "m/c", machine: "m" }];
  const { Spaces } = await moduleAt("../mods/xmux-sidebar/views/spaces.js", ["Spaces"], {
    ...gestures, SectionHeader: row, Icon() {}, localStorage, spaces: () => spaces,
    run: (...args) => calls.push(args),
  });
  const sidebar = new Spaces();
  sidebar.machines = [];
  sidebar.machineOrder = ["m", "n"];
  sidebar.folded = new foldState.Folds(localStorage, "machines");
  const cx = { notify() {}, stop_propagation() {} };
  function release(from, to, distance) {
    const event = y => ({ position: { x: 10, y }, bounds: { x: 0, y: 0, width: 100, height: 40 } });
    from.down(event(10), cx);
    to.up(event(10 + distance), cx);
    assert.equal(sidebar.drag, null);
  }
  const [local, m, n] = [null, "m", "n"].map(name => sidebar.machineHeader(name, {}, true));
  release(local, local, 2);
  assert.ok(sidebar.folded.has(null));
  release(m, n, 2);
  assert.deepEqual(sidebar.machineOrder, ["m", "n"]);
  release(m, n, 8);
  assert.deepEqual(sidebar.machineOrder, ["n", "m"]);
  const [a, b, c] = spaces.map((s, i) => sidebar.withDragging(row(), s, i));
  release(a, b, 2);
  release(a, c, 12);
  release(a, a, 2);
  release(a, b, 8);
  assert.deepEqual(calls, [["space.select", { id: "a" }], ["space.move", { id: "a", index: 2 }]]);
});

test("remote Files folder menu always offers VS Code even when Spotlight finds no editors", async () => {
  let cached = [];
  const { VS_CODE, editorChoices } = await moduleAt("../mods/xmux-files/actions/outside.js",
    ["VS_CODE", "editorChoices"], { shared: () => cached });
  const trigger = new Proxy({}, { get: () => () => trigger });
  const { treeMethods } = await moduleAt("../mods/xmux-files/views/tree.js", ["treeMethods"], {
    VS_CODE, editorChoices, div: () => trigger, Icon: () => trigger,
  });
  const calls = [];
  const state = { root: "/folder with spaces", on: "server", chooser: spec => spec,
    openInVsCode: target => calls.push(target) };
  const menu = treeMethods.folderMenu.call(state, {});
  assert.deepEqual(menu.choices.map(item => item.label), ["Open in VS Code"]);
  menu.onChoose(menu.choices[0].id);
  assert.deepEqual(calls, [{ root: state.root, on: state.on }]);
  cached = [VS_CODE, { name: "Zed", bundle: "dev.zed.Zed" }];
  assert.deepEqual(editorChoices("server"), [VS_CODE]);
  state.on = null;
  assert.deepEqual(treeMethods.folderMenu.call(state, {}).choices.map(item => item.label),
    ["Open in VS Code", "Open in Zed", "Open in Finder"]);
});

test("empty shared chooser shows a disabled explanation", async () => {
  const { menuMethods } = await import("../lib/xmux/menu.js");
  const menu = menuMethods(spec => spec).chooser({ id: "empty", choices: [] });
  assert.equal(menu.choices.length, 1);
  assert.ok(menu.choices[0].disabled && menu.choices[0].label);
});

test("CLI lookup honors PATH before fallbacks and handles spaces in install paths", async () => {
  const { resolveCommand } = await import("../lib/xmux/cli.js");
  const dir = await mkdtemp(tmpdir() + "/xmux cli ");
  try {
    await writeFile(dir + "/sh", "#!/bin/sh\n", { mode: 0o755 });
    const run = path => async (_, args) => ({
      code: 0, ...await promisify(execFile)("/bin/sh", args, { env: { PATH: path, HOME: dir } }),
    });
    assert.equal(await resolveCommand("sh", run("/bin"), { extraPath: dir }), "/bin/sh");
    assert.equal(await resolveCommand("sh", run(dir + "/missing"), { extraPath: dir }), dir + "/sh");
    assert.equal(await resolveCommand("code", run(dir)), null);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test("missing code CLI gives an actionable error without attempting to open anything", async () => {
  const { openInVsCode } = await moduleAt("../lib/xmux/vscode.js", ["openInVsCode"], {
    resolveCommand: async () => null, exec: () => assert.fail("unexpected launch"),
  });
  await assert.rejects(openInVsCode({ root: "/demo" }), /Install the 'code' command in PATH/);
});

test("Worker sidebar and preview follow the live task, keeping the hc name in the tooltip", async () => {
  const terminal = {
    address: "mi-ber/t2mb", parent: "mi-ber/t126", name: "meta-inspiration-fallback",
    program: { agent: true, name: "Codex", key: "codex" }, status: "working",
    title: "⠏ 执行灵感兜底任务并回调 t126 | gd-ai-fde",
  };
  const text = [], tips = [];
  const row = new Proxy({}, { get: (_, key) => (value, apply) => {
    if (key === "child" && typeof value === "string") text.push(value);
    if (key === "tooltip") tips.push(value);
    if (key === "when" && value) apply(row);
    return row;
  } });
  const titles = await moduleAt("../lib/xmux/tab-title.js", ["childTerminalTitle"]);
  const { terminalCopy } = await moduleAt("../mods/xmux-sidebar/views/terminal-copy.js", ["terminalCopy"], {
    TEXT: {}, div: () => row, v_flex: () => row, Popup: { new: () => row },
  });
  const deps = { ...titles, terminalCopy, div: () => row, h_flex: () => row, SPACE_ROW: { padding: 4 },
    agents: () => [], panes: () => [], spaces: () => [], theme: () => ({}),
    terminals: () => [terminal, { address: terminal.parent }],
    dialogTitlebar: () => row, dialogTitlebarButton: () => row };
  const { Agents } = await moduleAt("../mods/xmux-sidebar/views/agents.js", ["Agents"], deps);
  const { ChildPreview } = await moduleAt("../mods/xmux-sidebar/views/child-preview.js", ["ChildPreview"], deps);
  const sidebar = new Agents();
  sidebar.status = () => row;
  const preview = Object.assign(new ChildPreview(), { focus: {}, terminal: terminal.address });
  for (const [raw, expected] of [
    [terminal.title, "执行灵感兜底任务并回调 t126"],
    ["⠴ 新任务 | gd-ai-fde", "新任务"],
    ["Codex", terminal.name], ["  ", terminal.name],
  ]) {
    terminal.title = raw;
    text.length = tips.length = 0;
    sidebar.subRow({}, { t: terminal, lines: [] }, {});
    preview.render();
    assert.deepEqual(text, [expected, expected, "working", "t2mb from mi-ber/t126"]);
    assert.ok(tips.includes(expected === terminal.name ? expected : expected + "\n" + terminal.name));
  }
  delete terminal.name;
  terminal.template = "worker";
  assert.equal(titles.childTerminalTitle(terminal), "worker");
  delete terminal.template;
  assert.equal(titles.childTerminalTitle(terminal), "Codex");
  delete terminal.program;
  assert.equal(titles.childTerminalTitle(terminal), "t2mb");
});

test("preview origin copies the child ID or full child address, never the parent", async () => {
  const child = { address: "mi-ber/t294", parent: "mi-ber/t28s" };
  const actions = {}, copied = [], timers = [], text = [];
  const element = () => {
    let id;
    const row = new Proxy({}, { get: (_, key) => (value, apply) => {
      if (key === "id") id = value;
      if (key === "child" && typeof value === "string") text.push(value);
      if (key === "when" && value) apply(row);
      if (id === "child-preview-origin" && key === "on_click") actions.click = value;
      if (id === "child-preview-origin" && key === "on_hover") actions.hover = value;
      return row;
    } });
    return row;
  };
  const { terminalCopy } = await moduleAt("../mods/xmux-sidebar/views/terminal-copy.js", ["terminalCopy"], {
    TEXT: {}, div: element, v_flex: element, Popup: { new: element },
  });
  const { ChildPreview } = await moduleAt("../mods/xmux-sidebar/views/child-preview.js", ["ChildPreview"], {
    terminalCopy, childTerminalTitle: () => "ART首页", div: element, h_flex: element,
    agents: () => [], panes: () => [], spaces: () => [], theme: () => ({}),
    terminals: () => [child, { address: child.parent }],
    dialogTitlebar: element, dialogTitlebarButton: element,
  });
  const preview = Object.assign(new ChildPreview(), { focus: {}, terminal: child.address });
  const cx = { write_to_clipboard: value => copied.push(value), stop_propagation() {}, notify() {},
    timer: { after: (delay, callback) => timers.push({ delay, callback }) } };
  const render = () => { text.length = 0; preview.render(); return [...text]; };
  const advance = delay => {
    const next = timers.shift();
    assert.equal(next.delay, delay);
    next.callback(cx);
  };
  const initial = render();
  assert.ok(initial.includes("t294 from mi-ber/t28s"));
  actions.hover(true, cx);
  advance(450);
  assert.ok(render().includes("mi-ber/t294"));
  actions.click({ modifiers: {} }, cx);
  assert.ok(render().includes("ID copied"));
  actions.click({ modifiers: { alt: true } }, cx);
  assert.deepEqual(copied, ["t294", "mi-ber/t294"]);
  advance(2000);
  assert.ok(render().includes("Address copied"));
  advance(2000);
  assert.deepEqual(render(), initial);
});
