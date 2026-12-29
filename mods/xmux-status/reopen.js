import { machines, notify, panes, run, setShared, shared, spaces } from "herdr";
import { openFilePreview, setViewer, viewerEntries } from "./shared/file-preview.js";

const CLOSED = "xmux.closed-tabs";
const LIMIT = 30;

function history() {
  const stack = shared(CLOSED);
  if (Array.isArray(stack)) return stack.slice();
  const old = shared("xmux.closed-tab");
  return old?.cwd ? [{ space: old.space.id, machine: old.space.machine,
    spaceName: old.space.named ? old.space.name : undefined, index: old.tab.index,
    name: old.tab.named ? old.tab.name : undefined, cwd: old.cwd }] : [];
}

function paneSources() {
  const sources = new Map();
  for (const pane of panes()) {
    const source = sources.get(pane.tab) ?? {};
    if (pane.cwd && (!source.cwd || pane.focused)) source.cwd = pane.cwd;
    if (pane.mod === "xmux-files") source.viewer = true;
    sources.set(pane.tab, source);
  }
  return sources;
}

function snapshot(space, tab, source, viewers, previous) {
  // A preview can close before its viewer has renamed the temporary tab.
  const viewer = source?.viewer && viewers.find(([id, entry]) =>
    entry.space === space.id && (entry.tab === tab.id || (entry.pending && tab.name.endsWith(" · " + id))));
  return {
    id: tab.id, index: tab.index, name: tab.named ? tab.name : undefined,
    space: space.id, machine: space.machine, spaceName: space.named ? space.name : undefined,
    cwd: source?.cwd || previous?.cwd, file: viewer?.[1]?.file ?? previous?.file,
    pendingViewer: viewer?.[1]?.pending ? viewer[0] : undefined,
  };
}

function sameLayout(before, after) {
  return before?.length === after.length && after.every((t, i) => {
    const prev = before[i];
    return prev.id === t.id && prev.name === t.name && prev.named === t.named && prev.panes === t.panes;
  });
}

export class ReopenTab {
  init(cx) {
    this.previous = new Map();
    this.observe();
    // Refresh working directories even when the tab layout stays the same.
    cx.timer.every(1000, () => this.observe(true));
  }

  observe(refresh = false) {
    const list = spaces();
    const current = new Map();
    const closed = [];
    let sources, viewers;
    let select;
    for (const space of list) {
      const tabs = space.tabs ?? [];
      const active = tabs.find(t => t.active)?.id;
      const old = this.previous.get(space.id);
      const same = sameLayout(old?.layout, tabs);
      if (same && !refresh && old.active === active) {
        old.shown = space.active;
        current.set(space.id, old);
        continue;
      }
      const ids = new Map(tabs.map(t => [t.id, t]));
      const recent = (old?.recent ?? []).filter(id => ids.has(id));
      if (old && !same) {
        for (const tab of old.tabs.values()) {
          if (!ids.has(tab.id)) closed.push(tab);
        }
        // Ignore Herdr's positional fallback: it was never a user visit.
        const target = recent.find(id => !ids.get(id).settled);
        if (space.active && old.shown && old.active && !ids.has(old.active) &&
            target && active !== target && old.tabs.has(active)) select = target;
      }
      const visited = select && space.active ? select : active;
      if (visited) {
        const index = recent.indexOf(visited);
        if (index >= 0) recent.splice(index, 1);
        recent.unshift(visited);
      }
      sources ??= paneSources();
      viewers ??= Object.entries(viewerEntries());
      const snapshots = new Map(tabs.map(tab => [tab.id,
        snapshot(space, tab, sources.get(tab.id), viewers, old?.tabs.get(tab.id))]));
      current.set(space.id, { layout: tabs, active, recent, tabs: snapshots, shown: space.active });
    }
    for (const [id, old] of this.previous) {
      if (!current.has(id) && old.tabs.size === 1) closed.push(old.tabs.get(old.active));
    }
    this.previous = current;
    if (closed.length) {
      const ready = new Set(machines().filter(m => m.layout === "ready").map(m => m.name));
      const entries = closed.filter(t => t && ready.has(t.machine) && (t.cwd || (t.file && current.has(t.space))));
      // Release the Files double-click guard for a tab that already came and went.
      for (const entry of entries) {
        if (entry.pendingViewer && viewerEntries()[entry.pendingViewer]?.pending)
          setViewer(entry.pendingViewer, { pending: false, tab: entry.id, bound: true });
      }
      if (entries.length) setShared(CLOSED, [...history(), ...entries].slice(-LIMIT));
    }
    if (select) run("tab.select", { id: select });
    if (this.pending) this.restorePosition();
  }

  // tab.new is queued. Wait for the active tab's ID before moving it.
  restorePosition() {
    const { space, existing, active, index, until } = this.pending;
    const state = this.previous.get(space);
    if (state && state.active === active && Date.now() <= until) return;
    this.pending = null;
    const created = state?.tabs.get(state.active);
    if (created && Date.now() <= until && !existing.has(created.id) && created.index !== index)
      run("tab.move", { id: created.id, index });
  }

  reopen() {
    this.observe(true);
    const stack = history();
    const ready = new Set(machines().filter(m => m.layout === "ready").map(m => m.name));
    while (stack.length) {
      const entry = stack.pop();
      if (!ready.has(entry.machine)) {
        notify({ title: "XMux", body: "The original machine is unavailable. Try again after reconnecting.", level: "info" });
        return;
      }
      const space = this.previous.get(entry.space);
      if (space?.tabs.has(entry.id)) continue;
      if (entry.file && (!space || [...space.tabs.values()].some(t => t.file?.path === entry.file.path))) continue;
      if (!space) {
        run("space.new", { name: entry.spaceName, machine: entry.machine, folder: entry.cwd, tab: entry.name });
      } else {
        const existing = new Set(space.tabs.keys());
        if (entry.file) openFilePreview(entry.file, entry.space);
        else run("tab.new", { space: entry.space, name: entry.name, folder: entry.cwd });
        this.pending = {
          space: entry.space, active: space.active, existing,
          index: Math.min(entry.index, existing.size + 1), until: Date.now() + 2000,
        };
      }
      setShared(CLOSED, stack);
      return;
    }
    setShared(CLOSED, []);
    notify({ title: "XMux", body: "No recently closed tabs.", level: "info" });
  }
}
