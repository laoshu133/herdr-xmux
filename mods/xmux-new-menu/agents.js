import { resolveCommand } from "./shared/cli.js";

// Herdr's shell check can miss user-local installs when the app has a shorter PATH.
export async function resolveAgy(agents, machine, exec) {
  const agy = agents.find(a => a.key === "antigravity");
  if (!agy || agy.installed) return agents;
  const path = await resolveCommand("agy", exec, { on: machine });
  return path ? agents.map(a => a === agy ? { ...a, installed: true, run: [path] } : a) : agents;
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
