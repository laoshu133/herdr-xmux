// Herdr's shell check can miss user-local installs when the app has a shorter PATH.
export async function resolveAgy(agents, machine, exec) {
  const agy = agents.find(a => a.key === "antigravity");
  if (!agy || agy.installed) return agents;
  try {
    const result = await exec("sh", ["-c", 'command -v agy || { test -x "$HOME/.local/bin/agy" && echo "$HOME/.local/bin/agy"; }'],
      { on: machine, timeout: 1500 });
    const path = result.stdout.trim();
    if (result.code === 0 && path.startsWith("/")) {
      return agents.map(a => a === agy ? { ...a, installed: true, run: [path] } : a);
    }
  } catch { /* Keep Herdr's detection result if the machine is unavailable. */ }
  return agents;
}

const hiddenAgents = new Set(["opencode", "cursor", "copilot", "amp", "crush", "goose", "hermes", "omp", "pig"]);

export function menuAgents(agents, failed, draw) {
  const visible = agents.filter(a => !hiddenAgents.has(a.key));
  const installed = visible.filter(a => a.installed);
  if (failed || installed.length >= 3) return { installed, choices: installed };
  const missing = visible.filter(a => !a.installed);
  const suggestion = missing[Math.floor(draw * missing.length)];
  return { installed, choices: suggestion ? [...installed, suggestion] : installed };
}
