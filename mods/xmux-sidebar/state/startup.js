import { readState } from "./folds.js";

const DAY = 86400000;
const STARTED = Symbol.for("xmux.sidebar.startup");
const owner = id => id.includes("/") ? id.split("/")[0] : null;

// Shared by all copies in the Herdr JS runtime, including mod reloads.
// Only run after the inventory and initial layout reads have settled.
export const hasStarted = runtime => Boolean(runtime[STARTED]);

export function startupReady(runtime, inventory, layouts) {
  if (hasStarted(runtime) || !inventory || !layouts.some(m => m.name === null && m.layout === "ready")) return false;
  if (layouts.some(m => m.layout === "loading")) return false;
  if (inventory.some(m => m.state === "connected" && !layouts.some(l => l.name === m.name))) return false;
  runtime[STARTED] = true;
  return true;
}

// Age missing IDs from the first confirmed absence, never from a user's
// last click. Rebuild the small missing-ID map only at startup.
export function cleanStartup(storage, sidebar, view, layouts, dynamicGroups, now = Date.now()) {
  const { spaces, agents, folds } = sidebar;
  const previous = readState(storage, "sidebar.missing", {});
  const missing = {};
  function retain(kind, id, days) {
    const key = JSON.stringify([kind, id]);
    const since = Number.isFinite(previous[key]) ? Math.min(now, previous[key]) : now;
    if (now - since >= days * DAY) return false;
    missing[key] = since;
    return true;
  }

  const known = new Set([...spaces.machines, ...layouts].map(m => m.name));
  const ready = new Set(layouts.filter(m => m.layout === "ready").map(m => m.name));
  const unavailable = machine => known.has(machine) && !ready.has(machine);
  const keepMachine = name => known.has(name) || retain("machine", name, 30);
  spaces.folded.prune(keepMachine);
  const order = spaces.machineOrder.filter(keepMachine);
  if (order.length !== spaces.machineOrder.length) {
    spaces.machineOrder = order;
    storage.setItem("machines.order", JSON.stringify(order));
  }

  const keepSpace = id => view.spaceByID.has(id) || unavailable(owner(id)) || retain("space", id, 7);
  folds.prune(keepSpace);
  const incomplete = [...known].some(unavailable);
  agents.groupsFolded.prune(id => {
    if (id.startsWith("sp-")) return keepSpace(id.slice(3));
    if (!id.startsWith("repo-") && !id.startsWith("prefix-")) return true;
    // Prefixes can span machines. A partial inventory cannot prove absence.
    if (incomplete) return true;
    return dynamicGroups.has(id) || retain("group", id, 30);
  });

  const terminals = new Map(view.terminals.map(t => [t.address, t.state]));
  const live = new Set(view.unordered.map(a => a.address));
  const keepTerminal = id => {
    if (unavailable(owner(id)) || live.has(id) || terminals.get(id) === "live") return true;
    if (["exited", "closed", "ended"].includes(terminals.get(id))) return false;
    return retain("terminal", id, 7);
  };
  agents.agentsFolded.prune(keepTerminal);
  for (const id of Object.keys(agents.marks?.entries ?? {})) {
    if (!keepTerminal(id)) agents.marks.clear(id);
  }
  const pins = agents.pins.filter(keepTerminal);
  if (pins.length !== agents.pins.length) agents.setPins(pins);

  let dirty = false;
  for (const [id, record] of Object.entries(agents.changed)) {
    if (live.has(id) || unavailable(owner(id)) || now - record?.at < 30 * DAY) continue;
    delete agents.changed[id];
    dirty = true;
  }
  if (dirty) storage.setItem("changed", JSON.stringify(agents.changed));
  if (JSON.stringify(previous) !== JSON.stringify(missing))
    storage.setItem("sidebar.missing", JSON.stringify(missing));
}
