// Generated from lib/xmux/cli.js. Run node scripts/sync-common.mjs.
// GUI apps often inherit a shorter PATH. Keep user arguments out of shell source.
export async function resolveCommand(command, exec, { on, extraPath } = {}) {
  const script = 'PATH="$PATH:$HOME/.local/bin${2:+:$2}"; command -v "$1"';
  try {
    const result = await exec("sh", ["-c", script, "xmux", command, extraPath ?? ""], { on, timeout: 1500 });
    const path = result.stdout.trim();
    return result.code === 0 && path.startsWith("/") ? path : null;
  } catch {
    return null;
  }
}
