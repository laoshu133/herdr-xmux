// Resolve focus against the same tree used for drawing. A child terminal
// need not own a pane, and a split tab can have several Agent rows.
export function followFocus(lists, view, requested) {
  const focus = view.focus;
  if (!requested && (view.preview || !focus?.pane)) return;
  const address = requested ?? focus.shown ?? focus.terminal;
  const key = !view.preview && focus?.pane
    ? JSON.stringify([focus.tab, focus.pane, focus.shown, focus.terminal]) : null;
  if (!requested && lists.folds.lastFocus === key) return;
  const agent = view.unordered.find(a => a.address === address);
  const parent = !agent && address && view.unordered.find(a =>
    view.trees.get(a.address)?.some(child => child.t.address === address));
  const owner = agent || parent || (!requested && (
    view.unordered.find(a => a.pane === focus.pane) ??
    view.unordered.find(a => a.tab === focus.tab)));
  if (requested && !owner) return;
  const tab = owner?.tab ?? focus.tab;
  const space = view.tabs.get(tab)?.space;
  if (!space) return;

  const combined = lists.spaces.settings.combined;
  const both = !combined && !view.collapsed;
  const group = owner && view.groups.find(g => g.members.some(a => a.address === owner.address));
  const pinned = group?.id === "pinned";
  const showSpaces = both || lists.tab === "spaces";
  const showAgents = both || lists.tab === "agents";
  const nested = combined && !view.collapsed && showSpaces;
  const inSpace = nested && !pinned;
  if (!lists.folds.follow(key, inSpace ? space.id : null, Boolean(requested))) return;
  if (showSpaces && (!nested || inSpace)) lists.spaces.folded.expand(space.machine ?? null);
  if (group && !view.collapsed && (showAgents || (nested && pinned)))
    lists.agents.groupsFolded.expand(group.id);
  if (parent && !view.collapsed && (showAgents || nested))
    lists.agents.agentsFolded.expand(parent.address);
  return { address: parent && !view.collapsed ? address : owner?.address, tab, space: space.id };
}

export function focusRow(rows, target) {
  if (!target) return -1;
  if (target.address) {
    const index = rows.findIndex(row => row.address === target.address);
    if (index >= 0) return index;
  }
  const tab = rows.findIndex(row => row.tabId === target.tab);
  return tab >= 0 ? tab : rows.findIndex(row => row.spaceId === target.space);
}
