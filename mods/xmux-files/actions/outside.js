// Local apps open local paths directly. VS Code can also open a path through
// the SSH connection already configured for a Herdr machine.
import { appHome, exec, readTextFile, setShared, shared, window } from "herdr";
import { openInVsCode as launchVsCode } from "../shared/vscode.js";

// Editors found by app ID: a Nix or per-user install isn't in /Applications.
// More can be added under `settings.editors` in mod.json.
const EDITORS = [
  { name: "Zed", bundle: "dev.zed.Zed" },
  { name: "Cursor", bundle: "com.todesktop.230313mzl4w4u92" },
  { name: "Windsurf", bundle: "com.exafunction.windsurf" },
  { name: "Sublime Text", bundle: "com.sublimetext.4" },
  { name: "Nova", bundle: "com.panic.Nova" },
];

const FOUND = "xmux-files.editors";
const ERROR = "xmux-files.error";

// Always offer the CLI action, even before discovery finishes. Ignore old cached
// VS Code bundles and custom duplicates from earlier versions of the menu.
export const VS_CODE = { name: "VS Code", bundle: "com.microsoft.VSCode" };
export const foundEditors = () => (shared(FOUND) ?? []).filter(e => e.bundle !== VS_CODE.bundle);
export const editorChoices = on => on ? [VS_CODE] : [VS_CODE, ...foundEditors()];

export const outsideMethods = {
  // One lookup per app ID, done once: Spotlight knows apps wherever they're installed.
  findEditors(cx, extra = []) {
    if (window()?.platform === "windows") return;
    cx.spawn(async (cx) => {
      const found = [];
      for (const editor of [...EDITORS, ...extra]) {
        if (editor.bundle === VS_CODE.bundle) continue;
        const r = await exec(
          "mdfind",
          [`kMDItemCFBundleIdentifier == '${String(editor.bundle).replace(/'/g, "")}'`],
          {},
        ).catch(() => null);
        if (r?.code === 0 && r.stdout.trim()) found.push(editor);
      }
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
