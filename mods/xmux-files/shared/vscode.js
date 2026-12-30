// Generated from lib/xmux/vscode.js. Run node scripts/sync-common.mjs.
import { exec, hc } from "herdr";
import { resolveCommand } from "./cli.js";

async function sshTarget(on) {
  const result = await hc(["machine", "ls", "--json"]);
  if (result.code !== 0) throw new Error(result.stderr?.trim() || "Could not read Herdr machines.");
  const machine = JSON.parse(result.stdout).machines?.find(entry => entry.name === on);
  // A relay name is not necessarily an SSH host on this client.
  if (machine?.via || !machine?.target) throw new Error(`No SSH target is configured for ${on}.`);
  return machine.target;
}

export function resolveCode() {
  return resolveCommand("code", exec, {
    extraPath: "/opt/homebrew/bin:/usr/local/bin:/Applications/Visual Studio Code.app/Contents/Resources/app/bin",
  });
}

// Always run the local CLI, including when the workspace lives on another machine.
export async function openInVsCode({ root, path, on }) {
  if (!root && !path) throw new Error("Missing VS Code folder or file path.");
  const target = on ? await sshTarget(on) : null;
  const cli = await resolveCode();
  if (!cli) throw new Error("VS Code CLI not found. Install the 'code' command in PATH and restart Herdr.");

  // Open the workspace and file together to avoid racing Remote-SSH startup.
  const folder = root || path.slice(0, Math.max(0, path.lastIndexOf("/"))) || "/";
  const args = target ? ["--remote", `ssh-remote+${target}`] : path ? ["--reuse-window"] : [];
  args.push(folder);
  if (path && path !== folder) args.push(path);
  const result = await exec(cli, args, {});
  if (result.code !== 0) throw new Error(result.stderr?.trim() || `VS Code exited with code ${result.code}.`);
}
