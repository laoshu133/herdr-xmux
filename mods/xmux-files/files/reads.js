// Reading the folder tree, and Git's view of it, for the focused pane's folder.
import { spaces, panes, focused, exec, watchFolder } from "herdr";
import { PER_FOLDER, parseStatus, sortEntries } from "./model.js";
import { resolveGitRoot, readWorktreeStatus, invalidateWorktreeStatus } from "../shared/git-status.js";

// Each read of a folder is bounded, and the names come back null-separated, so no file name
// can break the list. Adapted from Herdr's shipped Files mod.
// shortcut: needs `sh`, so a Windows machine shows an error; add a PowerShell listing if one is used.
async function directory(path, on) {
  const script = `n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=\${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt ${PER_FOLDER} ] && break; done; test -d "$1"`;
  const r = await exec("sh", ["-c", script, "files", path], { on });
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder.");
  const fields = r.stdout.split("\0");
  const out = [];
  for (let i = 0; i + 1 < fields.length; i += 2)
    out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export const readMethods = {
  // The focused pane's folder. A file or diff tab has no folder of its own, so looking at
  // one keeps the tree where it was instead of jumping back to the space's.
  location() {
    const space = spaces().find((s) => s.active);
    const f = focused();
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const on =
      f?.pane === null
        ? f.terminal?.includes("/")
          ? f.terminal.split("/")[0]
          : null
        : (space?.machine ?? null);
    const cwd = pane?.cwd || f?.cwd;
    if (!cwd && this.place?.space === space?.id && this.place?.cwd) return this.place;
    return (this.place = { cwd: cwd || space?.folder, on, space: space?.id });
  },

  // A folder's expanded paths are kept when the context changes.
  refresh(cx, force = false, place) {
    if (!force && !this.treeVisible()) { this.treeDirty = true; return; }
    place ??= this.location();
    const { cwd, on } = place;
    const key = JSON.stringify(place);
    if (key !== this.key) {
      if (this.key) this.saved.set(this.key, { folders: this.folders });
      const kept = this.saved.get(key);
      this.stopWatchingTree();
      this.key = key;
      this.root = cwd;
      this.on = on;
      this.entries = new Map();
      this.folders = kept?.folders ?? new Set();
      this.marks = {};
      this.top = null;
      this.treeError = null;
      this.treeRequest = null;
    }
    if (this.treeVisible()) this.watch(cx);
    if (!cwd || this.treeRequest) return;

    const request = this.treeRequest = {};
    const entries = this.entries;
    const canContinue = () => {
      if (this.treeRequest !== request) return false;
      if (force || this.treeVisible()) return true;
      this.treeDirty = true;
      return false;
    };
    this.treeDirty = false;
    this.loading = key;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        for (const path of ["", ...this.folders]) {
          if (!canContinue()) return;
          await this.loadFolder(path, cwd, on, entries, () => this.treeRequest === request);
        }
        if (!canContinue()) return;
        const top = await resolveGitRoot(cwd, on, cx.timer);
        if (!canContinue()) return;
        const scan = top ? await readWorktreeStatus(top, on, cx.timer) : null;
        if (this.treeRequest !== request) return;
        this.top = top;
        this.marks = scan ? parseStatus(scan.porcelain, top) : {};
        this.treeError = null;
      } catch (error) {
        if (this.treeRequest === request) this.treeError = error.message ?? String(error);
      } finally {
        if (this.treeRequest === request) {
          this.treeRequest = null;
          this.loading = null;
          cx.notify();
        }
      }
    });
  },

  async loadFolder(path, root, on, entries, isCurrent) {
    const list = await directory(path ? `${root}/${path}` : root, on);
    if (isCurrent()) entries.set(path, sortEntries(list));
  },

  stopWatchingTree() {
    const watcher = this.treeWatcher;
    this.treeWatcher = null;
    watcher?.pending?.cancel();
    watcher?.refresh?.cancel();
  },

  // Local watches invalidate the scan. Remote workspaces use the timer.
  watch(cx) {
    const { root, on } = this;
    if (on || !root || this.treeWatcher) return;
    const watcher = this.treeWatcher = {};
    cx.spawn(async (cx) => {
      try {
        while (this.treeWatcher === watcher && this.treeVisible()) {
          watcher.pending = watchFolder(root);
          await watcher.pending;
          if (this.treeWatcher !== watcher) break;
          const observedAt = Date.now();
          watcher.refresh?.cancel();
          watcher.refresh = cx.timer.after(300, (cx) => {
            if (this.treeWatcher !== watcher) return;
            invalidateWorktreeStatus(this.top, on, observedAt);
            this.treeDirty = true;
            if (this.treeVisible()) this.refresh(cx);
          });
        }
      } catch {
        // The timer still refreshes when a watch cannot be installed.
      } finally {
        if (this.treeWatcher === watcher) this.treeWatcher = null;
      }
    });
  },

  toggleFolder(path, cx) {
    if (!this.folders.delete(path)) {
      this.folders.add(path);
      const { root, on, entries } = this;
      const isCurrent = () => this.entries === entries;
      cx.spawn(async (cx) => {
        try {
          await this.loadFolder(path, root, on, entries, isCurrent);
        } catch (error) {
          if (isCurrent()) this.treeError = error.message ?? String(error);
        }
        if (isCurrent()) cx.notify();
      });
    }
    cx.notify();
  },

};
