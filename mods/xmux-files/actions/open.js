import { panes, run, shared, setShared, spaces } from "herdr";
import { baseName } from "../files/model.js";
import { VIEWERS, viewerEntries, setViewer, findViewerTab, bindViewerTab, viewerIsOpening, openFilePreview } from "../shared/file-preview.js";
export { openFilePreview, restoreViewerSource, viewerEntries } from "../shared/file-preview.js";

const PRUNE_AFTER_MS = 15000;

export const openMethods = {
  setViewer,
  bindViewerTab,

  // Tabs that have closed take their entries with them. Not at first: after a restart the
  // tabs come back a moment after this runs, and would lose their place in the registry,
  // so a click would open a file again that's already open.
  pruneViewers() {
    if (Date.now() - this.startedAt < PRUNE_AFTER_MS) return;
    const entries = viewerEntries();
    const spaceList = spaces();
    const paneList = panes();
    const live = Object.entries(entries).filter(([id, entry]) =>
      viewerIsOpening(entry) || findViewerTab(id, entry, spaceList, paneList));
    if (live.length !== Object.keys(entries).length) setShared(VIEWERS, Object.fromEntries(live));
  },

  openFile(file, cx) {
    const space = file.space ?? spaces().find((s) => s.active)?.id;
    if (!space) return;
    openFilePreview(file, space);
    cx?.notify();
  },

  // Hands a changed file to XMux Changes, the way its own list does. `top` is the Git
  // root, which is what it knows a file by.
  showDiff(target, cx) {
    const space = target.space ? spaces().find((s) => s.id === target.space) : spaces().find((s) => s.active);
    if (!space || !target.top) return;
    const source = { cwd: target.top, on: target.on ?? null };
    const selection = {
      context: JSON.stringify(source),
      root: target.top,
      on: target.on ?? null,
      path: target.path.slice(target.top.length + 1),
      scope: target.staged ? "staged" : "unstaged",
      at: Date.now(),
    };
    const entries = shared("xmux-changes.diff-tabs") ?? {};
    const ids = new Set((space.tabs ?? []).map((t) => t.id));
    const tab = panes().find((p) => p.mod === "xmux-changes" && ids.has(p.tab))?.tab;
    const name = baseName(target.path);
    setShared("xmux-changes.selection", selection);
    setShared("xmux-changes.diff-tabs", {
      ...entries,
      [space.id]: { source, selection, pending: tab ? null : Date.now() },
    });
    if (tab) {
      run("tab.rename", { id: tab, name });
      run("tab.select", { id: tab });
    } else
      run("tab.new", {
        space: space.id,
        name,
        mod: "xmux-changes",
        props: { mode: "diff", space: space.id, source, selection },
      });
    cx?.notify();
  },
};
