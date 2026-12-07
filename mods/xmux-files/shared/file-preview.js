// Generated from lib/xmux/file-preview.js. Run node scripts/sync-common.mjs.
// Opening a file in the centre. Viewers share their tab IDs with the sidebar.
import { panes, run, shared, setShared, spaces } from "herdr";
const baseName = (path) => path.split("/").pop();

export const VIEWERS = "xmux-files.viewers";
const OPENING_MS = 1500;

export const viewerEntries = () => shared(VIEWERS) ?? {};

const pendingTabName = (id, file) => `${baseName(file.path).trim()} · ${id}`;

// Core syncs mod props verbatim between clients. A space seen as `m5/id` on
// another computer is just `id` here; paths belong to that space's machine.
export function restoreViewerSource(entry, list = spaces()) {
  const bare = (id) => id?.split("/").pop();
  const exact = list.find((s) => s.id === entry.space);
  const matches = list.filter((s) => bare(s.id) === bare(entry.space));
  const owner = exact ?? (matches.length === 1 ? matches[0] : null);
  if (!owner || !entry.file) return entry;
  const tab = owner.tabs?.find((t) => bare(t.id) === bare(entry.tab));
  return { ...entry, space: owner.id, tab: tab?.id ?? entry.tab,
    file: { ...entry.file, on: owner.machine ?? null } };
}

export function setViewer(id, change) {
  const entries = viewerEntries();
  setShared(VIEWERS, { ...entries, [id]: { ...entries[id], ...change } });
}

export function findViewerTab(id, entry, spaceList = spaces(), paneList = panes()) {
  if (!entry.file) return null;
  const space = spaceList.find((s) => s.id === entry.space);
  const modTabs = new Set(paneList.filter((p) => p.mod === "xmux-files").map((p) => p.tab));
  const tabs = (space?.tabs ?? []).filter((tab) => modTabs.has(tab.id));
  const pending = tabs.find((tab) => tab.name === pendingTabName(id, entry.file));
  if (pending) return pending;
  const saved = tabs.find((tab) => tab.id === entry.tab);
  if (entry.bound || entry.pending) return saved ?? null;

  // Earlier versions inferred ownership from focus, which could point to the
  // previous tab. Repair old bindings where the file name identifies one tab.
  const name = baseName(entry.file.path).trim();
  if (saved?.name === name) return saved;
  const claimed = new Set(Object.entries(viewerEntries())
    .filter(([otherId, other]) => otherId !== id && other.space === entry.space &&
      (other.bound || (other.file && baseName(other.file.path).trim() === name)))
    .map(([, other]) => other.tab));
  const matches = tabs.filter((tab) => tab.name === name && !claimed.has(tab.id));
  return matches.length === 1 ? matches[0] : saved ?? null;
}

export function bindViewerTab(id, entry) {
  const tab = findViewerTab(id, entry);
  if (!tab) return null;
  const pending = tab.name === pendingTabName(id, entry.file);
  if (pending || tab.id !== entry.tab) {
    setViewer(id, { tab: tab.id, bound: pending || entry.bound, pending: false });
  }
  if (pending) run("tab.rename", { id: tab.id, name: baseName(entry.file.path) });
  return tab.id;
}

export function viewerIsOpening(entry) {
  return !entry.tab && Date.now() - (entry.at ?? 0) < OPENING_MS;
}

function newViewer(file, space) {
  const id = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  // run() queues the command without returning the new tab ID. Use a unique
  // name until the tab appears in spaces(), then restore the file name.
  setViewer(id, { space, file, tab: null, pending: true, at: Date.now() });
  run("tab.new", {
    space,
    name: pendingTabName(id, file),
    mod: "xmux-files",
    props: { mode: "viewer", viewer: id, space, file },
  });
}

// The tree and terminal links share the same registry and pending tab.
export function openFilePreview(file, space) {
  for (const [id, entry] of Object.entries(viewerEntries())) {
    if (entry.space !== space || entry.file?.path !== file.path ||
        (entry.file?.on ?? null) !== (file.on ?? null)) continue;
    const tab = bindViewerTab(id, entry);
    if (!tab && !viewerIsOpening(entry)) continue;
    if (tab) run("tab.select", { id: tab });
    return;
  }
  newViewer(file, space);
}
