// Generated from lib/xmux/vscode.js. Run node scripts/sync-common.mjs.
import { exec, hc, shared } from "herdr";

export const VSCODE_BUNDLE = "com.microsoft.VSCode";
// Files publishes discovered application paths here, including nonstandard installs.
export const EDITOR_PATHS = "xmux-files.editor-paths";

async function sshTarget(on) {
  const result = await hc(["machine", "ls", "--json"]);
  if (result.code !== 0) throw new Error(result.stderr?.trim() || "Could not read Herdr machines.");
  const machine = JSON.parse(result.stdout).machines?.find(entry => entry.name === on);
  // A relay name is not necessarily an SSH host on this client.
  if (machine?.via || !machine?.target) throw new Error(`No SSH target is configured for ${on}.`);
  return machine.target;
}

function remoteFolder(target, root) {
  const encoded = root.split("/").map(part => encodeURIComponent(part).replace(/'/g, "%27"))
    .join("/").replace(/^\//, "");
  return `vscode://vscode-remote/ssh-remote+${target}/${encoded}`;
}

// Pass { root, on } for a folder or { path, root?, on? } for a file.
// The caller owns the async task and presents errors in its own UI.
export async function openInVsCode({ root, path, on }) {
  if (!root && !path) throw new Error("Missing VS Code folder or file path.");
  const target = on ? await sshTarget(on) : null;
  let result;
  if (!path) {
    const folder = target ? remoteFolder(target, root) : root;
    result = await exec("open", ["-b", VSCODE_BUNDLE, folder], {});
  } else {
    // One CLI request avoids racing file opening against Remote-SSH startup.
    const folder = root || path.slice(0, Math.max(0, path.lastIndexOf("/"))) || "/";
    const app = shared(EDITOR_PATHS)?.[VSCODE_BUNDLE] || "/Applications/Visual Studio Code.app";
    const cli = `${app}/Contents/Resources/app/bin/code`;
    const args = target ? ["--remote", `ssh-remote+${target}`] : ["--reuse-window"];
    args.push(folder);
    if (path !== folder) args.push(path);
    result = await exec(cli, args, {});
  }
  if (result.code !== 0) throw new Error(result.stderr?.trim() || `VS Code exited with code ${result.code}.`);
}
