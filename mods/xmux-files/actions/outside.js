// Local apps open local paths directly. VS Code can also open a path through
// the SSH connection already configured for a Herdr machine.
import { appHome, exec, readTextFile, setShared, shared, window } from "herdr";
import { EDITOR_PATHS, VSCODE_BUNDLE, openInVsCode as launchVsCode } from "../shared/vscode.js";

// Editors found by app ID: a Nix or per-user install isn't in /Applications.
// More can be added under `settings.editors` in mod.json.
const EDITORS = [
  { name: "Zed", bundle: "dev.zed.Zed" },
  { name: "VS Code", bundle: VSCODE_BUNDLE },
  { name: "Cursor", bundle: "com.todesktop.230313mzl4w4u92" },
  { name: "Windsurf", bundle: "com.exafunction.windsurf" },
  { name: "Sublime Text", bundle: "com.sublimetext.4" },
  { name: "Nova", bundle: "com.panic.Nova" },
];

const FOUND = "xmux-files.editors";
const ERROR = "xmux-files.error";

export const foundEditors = () => shared(FOUND) ?? [];

export const outsideMethods = {
  // One lookup per app ID, done once: Spotlight knows apps wherever they're installed.
  findEditors(cx, extra = []) {
    if (window()?.platform === "windows") return;
    cx.spawn(async (cx) => {
      const found = [], paths = {};
      for (const editor of [...EDITORS, ...extra]) {
        const r = await exec(
          "mdfind",
          [`kMDItemCFBundleIdentifier == '${String(editor.bundle).replace(/'/g, "")}'`],
          {},
        ).catch(() => null);
        if (r?.code === 0 && r.stdout.trim()) {
          found.push(editor);
          paths[editor.bundle] = r.stdout.trim().split("\n")[0];
        }
      }
      setShared(EDITOR_PATHS, paths);
      setShared(FOUND, found);
      cx.notify();
    });
  },

  // Show diff is only offered where XMux Changes can answer it.
  findChanges(cx) {
    cx.spawn(async (cx) => {
      const manifest = await readTextFile(`${appHome()}/mods/xmux-changes/mod.json`).catch(
        () => null,
      );
      setShared("xmux-files.has-changes", Boolean(manifest));
      cx.notify();
    });
  },

  async outside(args, what) {
    const r = await exec("open", args, {}).catch((e) => ({ code: 1, stderr: String(e) }));
    if (r.code !== 0) setShared(ERROR, `Could not ${what}: ${r.stderr?.trim() || "it failed"}`);
    else setShared(ERROR, null);
  },

  async openInVsCode(target) {
    try {
      await launchVsCode(target);
      setShared(ERROR, null);
    } catch (error) {
      setShared(ERROR, `Could not open ${target.path || target.root} in VS Code: ${error.message}`);
    }
  },

  openInEditor(editor, path) {
    return this.outside(["-b", editor.bundle, path], `open it in ${editor.name}`);
  },

  openWithDefault(path) {
    return this.outside([path], "open it");
  },

  revealInFinder(path) {
    return this.outside(["-R", path], "show it in Finder");
  },
};
