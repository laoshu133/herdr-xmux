// Adapted from Herdr's shipped agents mod, with grouping by main space and by
// name prefix. Agents in grouped or priority views use top-level status.
// A viewed done agent stays in Done until left.

import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex, HoverCard, Popup } from "gpui-base";
import {
  agents,
  terminals,
  panes,
  focused,
  spaces,
  run,
  theme,
  shared,
  setShared,
  setAgentOrder,
} from "herdr";
import { TEXT, Icon, IconButton, GroupHeader, Menu, MenuLabel, MenuOption, Rail, RAIL_CENTER_FROM_ROW, SPACE_ROW, SpaceTreeRows } from "./ui.js";
import { ScrollRows } from "../shared/scroll-rows.js";
import { automaticTabTitle, floatingTerminalTitle, tabLead } from "../shared/tab-title.js";
import { focusedChildPreview, openChildPreview } from "../shared/child-preview.js";
import { keepChildTerminal, keepDestination, placeKeptTabs } from "./child-preview.js";

import { openTabMenu } from "../shared/tab-menu.js";
import { ReadMarks } from "../state/read-marks.js";
import { openMenu } from "./context-menu.js";
import { agentActions, groupActions, childActions } from "./row-actions.js";
import { Folds, readState } from "../state/folds.js";
import { press, advance, insideRow, tabTarget, watchRelease } from "../interactions/drag.js";
import { narrow, toggleSidebar } from "./chrome.js";

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

function indexByTab(panes) {
  const index = new Map();
  for (const pane of panes) {
    if (!index.has(pane.tab)) index.set(pane.tab, []);
    index.get(pane.tab).push(pane);
  }
  return index;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  const telling =
    live &&
    live !== prog &&
    !/^[~/]|^[A-Za-z]:\\/.test(live) &&
    !live.includes("@") &&
    live.toLowerCase() !== l?.program?.key;
  return tab.name === prog && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const CHILD_ROW = { height: 26, icon: 16, firstIndent: 26, indent: 16 };
const CHILD_ICON_CENTER = (CHILD_ROW.icon - 1) / 2;
// Core keeps the reported word after Herdr marks the turn as seen.
function kidStatus(terminal) {
  if (terminal.sidebarStatus) return terminal.sidebarStatus;
  if (terminal.status === "error") return "blocked";
  const seen = terminal.labels?.["herdr.seen"];
  if (terminal.status === "done" && Number.isInteger(terminal.turn) &&
      seen != null && /^\d+$/.test(seen) && Number(seen) >= terminal.turn) return "idle";
  return terminal.status;
}
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
  { id: "parent", label: "Grouped by main space", icon: "git-branch" },
  { id: "prefix", label: "Grouped by prefix", icon: "tag" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };
const SECTION_ICON = { done: "check", working: "spinner", idle: "clock" };

const machinePrefix = (address) => address.slice(0, address.lastIndexOf("/") + 1);

export function agentNumbers(list, allPanes) {
  const terminalPanes = new Map();
  for (const pane of allPanes) {
    if (!pane.terminal) continue;
    if (!terminalPanes.has(pane.tab)) terminalPanes.set(pane.tab, []);
    terminalPanes.get(pane.tab).push(pane.pane);
  }
  return new Map(list.map((agent) => {
    if (agent.tab_index == null) return [agent.address, ""];
    const panes = terminalPanes.get(agent.tab) ?? [];
    const paneIndex = panes.indexOf(agent.pane) + 1;
    const number = panes.length > 1 && paneIndex > 0
      ? `${agent.tab_index}.${paneIndex}`
      : String(agent.tab_index);
    return [agent.address, number];
  }));
}

function agentLocation(agent, number) {
  const space = `${machinePrefix(agent.address)}${agent.space_name}`;
  return number ? `${space}/${number}` : space;
}

function hintBody(t) {
  return v_flex().px(9).py(6).gap(2).rounded(6).border_1().border_color(t.border).bg(t.popover);
}

function locationHint(address, location, detail, t) {
  return hintBody(t)
    .child(div().text_size(TEXT.small).text_color(t.foreground).child(address))
    .child(div().text_size(TEXT.small).text_color(t.foreground).child(location))
    .child(div().text_size(TEXT.caption).text_color(t.muted).child(detail));
}

// Herdr's tab.move index is one-based and describes the insertion point after
// the dragged tab has been removed. Keep this calculation local to the
// sidebar so it can reorder the same-space tabs without coupling mods.
function tabMoveIndex(tabs, sourceID, targetID, after) {
  const from = tabs.findIndex((tab) => tab.id === sourceID);
  const target = tabs.findIndex((tab) => tab.id === targetID);
  if (from < 0 || target < 0) return null;
  const boundary = target + (after ? 1 : 0);
  const destination = boundary - (from < boundary ? 1 : 0);
  return destination === from ? null : destination + 1;
}

// PR-12, INS-4 and PLAT-work, also after a folder such as feature/INS-4: capitals
// need nothing more, while lower case needs a number so herdr-mods is no prefix.
const PREFIX = /(?:^|\/)(?:([A-Z][A-Z0-9]*)-\S|([A-Za-z][A-Za-z0-9]*)-\d)/;
export function namePrefix(...names) {
  for (const name of names) {
    const match = PREFIX.exec(name ?? "");
    if (match) return (match[1] ?? match[2]).toUpperCase();
  }
  return null;
}

// How `sort` gathers agents: a group's key and heading. Null keeps priority's sections.
function grouping(sort, tabName) {
  if (sort === "grouped") return (a) => ({ id: `sp-${a.space}`, label: a.space_name || "" });
  if (sort === "parent") {
    const parents = shared("xmux-sidebar.space-parents") ?? {};
    return (a) => {
      const parent = parents[a.space];
      return parent
        ? { id: `repo-${parent.key}`, label: parent.label }
        : { id: `sp-${a.space}`, label: a.space_name || "" };
    };
  }
  if (sort === "prefix")
    return (a) => {
      const prefix = namePrefix(a.space_name, tabName(a));
      return prefix
        ? { id: `prefix-${prefix}`, label: `${prefix}-` }
        : { id: "prefix-none", label: "No prefix" };
    };
  return null;
}

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint
    ? svg(p.icon).size(size).flex_none().text_color(color)
    : image(p.icon).w(size).h(size).flex_none();
}

// Same group next to each other, so the list reads, and next-agent keys move, in order.
function gatherGroups(list, groupOf, sortId) {
  const gathered = new Map();
  for (const a of list) {
    const { id } = groupOf(a);
    gathered.set(id, [...(gathered.get(id) ?? []), a]);
  }
  const ids = [...gathered.keys()];
  if (sortId === "prefix")
    ids.sort((x, y) => (x === "prefix-none") - (y === "prefix-none") || x.localeCompare(y));
  return ids.flatMap((id) => gathered.get(id));
}

export class Agents {
  init(_props, cx) {
    this.redraw = () => cx.notify();
    this.marks = new ReadMarks(localStorage);
    this.doneGroup = new Set();
    this.scrollRows = new ScrollRows();
    this.sortOpen = false;
    this.sortFocus = cx.focus_handle();
    this.groupsFolded = new Folds(localStorage, "groups");
    this.agentsFolded = new Folds(localStorage, "agents");
    this.tabDrag = null;
    // Each agent's last state and when it changed (ms), kept across restarts.
    this.changed = readState(localStorage, "changed", {});
    this.pins = readState(localStorage, "pins", []).filter(id => typeof id === "string");
    cx.timer.every(30000, (cx) => cx.notify());
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now, cx) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    if (this.saveChanged) return;
    this.saveChanged = true;
    cx.timer.after(0, () => {
      this.saveChanged = false;
      localStorage.setItem("changed", JSON.stringify(this.changed));
    });
  }

  setPins(pins) {
    this.pins = pins;
    localStorage.setItem("pins", JSON.stringify(pins));
  }

  togglePin(address) {
    this.setPins(this.pins.includes(address) ? this.pins.filter(p => p !== address) : [...this.pins, address]);
    this.hovered = null;
  }

  mark(targets, unread) {
    // Recheck once at dispatch. A menu can outlive the turn it was opened on.
    const current = new Map(terminals().map(t => [t.address, t]));
    for (const { address, turn } of targets) {
      const t = current.get(address);
      if (!t || t.turn !== turn || t.state !== "live" || !["idle", "done"].includes(t.status)) continue;
      this.marks.entries[address] = { turn, unread };
      if (!unread) this.doneGroup.delete(address);
    }
    this.marks.save();
  }

  visit(address) {
    if (!this.marks.entries[address]?.unread) return;
    this.marks.clear(address);
    this.redraw();
  }

  previewChild(address) {
    this.visit(address);
    openChildPreview(address);
  }

  showTabMenu(space, tab, pane, view, cx) {
    const candidates = view.unordered.filter(a => a.space === space && a.tab === tab);
    const agent = candidates.find(a => a.pane === pane) ?? candidates[0];
    if (!agent) return false;
    this.showAgentMenu(agent, view, cx);
    this.redraw();
    return true;
  }

  showAgentMenu(a, view, cx) {
    const tab = view.tabs.get(a.tab)?.tab;
    const lead = tab && view.leadFor(tab);
    const name = tab ? automaticTabTitle(tab, lead, view.heads[lead?.pane]?.title) : a.title;
    const location = agentLocation(a, view.numbers.get(a.address));
    openMenu(this, a.address, agentActions(this, a, view, name, location), cx);
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  // Sort menu for the lists view's tab bar.
  sortMenu() {
    return this.renderSortMenu(sortOf());
  }

  sortOptions() {
    const on = sortOf().id;
    return SORTS.map((s) =>
      MenuOption({
        id: `sort-${s.id}`,
        icon: s.icon,
        label: s.label,
        selected: s.id === on,
        onClick: (cx) => {
          setShared("agents.sort", s.id);
          this.sortOpen = false;
          cx.notify();
        },
      }),
    );
  }

  renderSortMenu(sort) {
    return Menu({
      id: "ag-sort-menu",
      open: this.sortOpen,
      focus: this.sortFocus,
      onOpenChange: (open, cx) => {
        this.sortOpen = open;
        cx.notify();
      },
      trigger: IconButton({
        id: "ag-sort",
        icon: sort.icon,
        label: `Sort agents: ${sort.label}`,
        iconSize: 14,
        muted: true,
      }),
      children: [MenuLabel("Sort agents"), ...this.sortOptions()],
    });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(children, addr, lead = [], ancestors = new Set([addr])) {
    const kids = (children.get(addr) ?? []).filter((child) => !ancestors.has(child.address));
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(children, k.address, [...lead, last ? "" : "│"], new Set([...ancestors, k.address])),
      ];
    });
  }

  subRow(t, s, view, parent) {
    const k = s.t;
    const st = kidStatus(k);
    const name = k.title ? floatingTerminalTitle(k) : k.name || k.template || k.program?.name || k.address;
    const height = CHILD_ROW.height;
    const pic = icon(k.program, CHILD_ROW.icon, t.foreground);
    const on = k.address === view.shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .h(height)
      .flex_none()
      .gap(0)
      .items_center()
      .cursor_pointer()
      .on_mouse_down("right", (_e, cx) => openMenu(this, k.address, childActions(this, k, st, name, parent), cx))
      .on_mouse_down("left", (event, cx) => this.beginChildDrag(k.address, event, cx))
      .on_mouse_up("left", (event, cx) => {
        if (!this.tabDrag?.lift) return;
        advance(this.tabDrag, event);
        if (!this.tabDrag.active) return;
        cx.stop_propagation();
        this.cancelTabDrag(cx);
      })
      .on_click(() => {
        if (!this.suppressClick) this.previewChild(k.address);
      })
      .children(
        s.lines.map((line, depth) => {
          const rail = depth === 0
            ? { width: CHILD_ROW.firstIndent, left: SPACE_ROW.padding + (SPACE_ROW.avatar - 1) / 2 }
            : { width: CHILD_ROW.indent, left: CHILD_ICON_CENTER };
          return Rail(line, t, height / 2, rail);
        }),
      )
      .child(
        h_flex()
          .id(`sub-content-${k.address}`)
          .flex_1()
          .min_w(0)
          .h_full()
          .pl(4)
          .pr(SPACE_ROW.padding)
          .rounded(8)
          .items_center()
          .text_size(12.5)
          .when(on || this.menuId === k.address, (el) => el.bg(view.preview ? t.selected : t.raised))
          .hover((s) => s.bg(t.hover))
          .when(Boolean(pic), (el) => el.child(div().mr(8).child(pic)))
          .child(div().flex_1().min_w(0).truncate()
            .text_color(on ? t.foreground : t.muted)
            .child(name))
          .child(this.status(t, { status: st }, view.byPriority)),
      );
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working")
      return Icon("spinner").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact)
      return div()
        .size(14)
        .flex_none()
        .rounded(4)
        .bg(t.blocked + "26")
        .text_size(TEXT.avatar)
        .font_bold()
        .text_color(t.blocked)
        .flex()
        .items_center()
        .justify_center()
        .child("!");
    if (a.status === "blocked")
      return div()
        .flex_none()
        .px(6)
        .h(18)
        .rounded(5)
        .bg(t.blocked + "26")
        .text_size(TEXT.avatar)
        .font_semibold()
        .text_color(t.blocked)
        .flex()
        .items_center()
        .child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle")
      return div()
        .size(7)
        .mx(3)
        .flex_none()
        .rounded(4)
        .border(1.5)
        .border_color(t.idle ?? t.dim);
    return div()
      .size(7)
      .mx(3)
      .flex_none()
      .rounded(4)
      .bg(a.status === "done" ? color : t.dim + "00");
  }

  // opts, from the lists view: `view` already read, `heading: false` under its tabs.
  render(cx, opts = {}) {
    const t = theme();
    const view = opts.view ?? this.readView(cx);
    setAgentOrder(view.list.map((a) => a.address));
    const rows = view.collapsed
      ? view.list.flatMap((a) => this.agentWithSubs(a, view, t))
      : view.groups.flatMap((group) => this.groupRows(group, view, t));

    const list = this.scrollRows.render("ag-list", rows, { x: view.collapsed ? 4 : 8, bottom: 14 });
    if (!opts.view) watchRelease(list, () => this.tabDrag, cx => this.cancelTabDrag(cx));
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      // Under the lists view's tabs, the tab bar's space divides it instead.
      .when(opts.heading !== false, (el) => el.border_t(1).border_color(t.border))
      .text_size(TEXT.body)
      .when(!view.collapsed && opts.heading !== false, (el) => el.child(this.heading(view.sort, t)))
      .when(view.list.length === 0 && !view.collapsed, (el) => el.child(this.emptyMessage(t)))
      .child(list)
      .when(view.collapsed && opts.expand !== false, (el) => el.child(this.expandRow(t)));
  }

  // ── What to show ──────────────────────────────────────────────────────────

  // Everything one render needs: the agents in order, in their groups.
  readView(cx, allSpaces = spaces(), allPanes = panes()) {
    const sort = sortOf();
    const all = terminals();
    placeKeptTabs(allSpaces, allPanes, tabMoveIndex);
    const focus = focused();
    const panesByTab = indexByTab(allPanes);
    const spaceByID = new Map(allSpaces.map((space) => [space.id, space]));
    const tabs = new Map(allSpaces.flatMap((space) => space.tabs.map((tab) => [tab.id, { tab, space }])));
    const now = Date.now();
    const preview = focusedChildPreview(focus);
    const byAddress = new Map(all.map(terminal => [terminal.address, terminal]));
    const raw = agents();
    const selected = preview ?? raw.find(a => a.focused)?.address;
    const unordered = raw.map(a => {
      if (!this.marks?.entries[a.address]) return a;
      const status = this.marks.status(a.address, a.status, byAddress.get(a.address)?.turn, selected === a.address);
      return { ...a, status };
    });
    const placed = new Set(allPanes.map(pane => pane.terminal));
    const agentAddresses = new Set(unordered.map(agent => agent.address));
    const children = new Map();
    for (const terminal of all) {
      if (terminal.state !== "live" || placed.has(terminal.address)) continue;
      // A plain kept tab has no agent row. Its unkept descendants can still
      // be reached from the closest agent above it without duplicating the tab.
      let parent = terminal.parent;
      const seen = new Set();
      while (placed.has(parent) && !agentAddresses.has(parent) && !seen.has(parent)) {
        seen.add(parent);
        parent = byAddress.get(parent)?.parent;
      }
      if (!children.has(parent)) children.set(parent, []);
      const { address, turn } = terminal;
      const sidebarStatus = this.marks?.entries[address]
        ? this.marks.status(address, kidStatus(terminal), turn, selected === address) : null;
      children.get(parent).push(sidebarStatus ? { ...terminal, sidebarStatus } : terminal);
    }
    if (this.marks) this.marks.selected = selected;
    this.track(unordered, now, cx);
    this.updateDoneGroup(unordered, focus?.tab);

    const byPriority = sort.id === "priority";
    const trees = new Map(unordered.map((agent) => [agent.address, this.tree(children, agent.address)]));
    const ordered = byPriority ? this.byUrgency(unordered) : unordered;
    const orderedByAddress = new Map(ordered.map((agent) => [agent.address, agent]));
    const pinSet = new Set(this.pins);
    const pinned = this.pins.map((address) => orderedByAddress.get(address)).filter(Boolean);
    const unpinned = ordered.filter((agent) => !pinSet.has(agent.address));

    const leadFor = (tab) => tabLead(tab, panesByTab.get(tab.id) ?? [], focus);
    const label = (agent) => {
      const entry = tabs.get(agent.tab);
      return entry ? title(entry.tab, leadFor(entry.tab)) : agent.title || agent.program?.name || "";
    };
    const groupOf = grouping(sort.id, label);
    const rest = groupOf ? gatherGroups(unpinned, groupOf, sort.id) : unpinned;
    const list = [...pinned, ...rest];
    return {
      byAddress,
      sort,
      count: unordered.length,
      trees,
      terminals: all,
      unordered,
      focus,
      spaceByID,
      tabs,
      panesByTab,
      leadFor,
      heads: shared("pane-heads") ?? {},
      modIcons: shared("mod-icons") ?? {},
      now,
      byPriority,
      collapsed: narrow(),
      preview,
      shown: preview ?? focus?.agent,
      list,
      label,
      numbers: agentNumbers(unordered, allPanes),
      groups: this.makeGroups(pinned, rest, groupOf, byPriority),
    };
  }

  // Selecting a Done row can mark it seen before the next render. Keep its
  // previous group while its tab is active, without changing the live status.
  updateDoneGroup(list, activeTab) {
    const done = new Set();
    for (const a of list) {
      const active = activeTab == null ? a.focused : a.tab === activeTab;
      if (a.status === "done" || (active && a.status === "idle" && this.doneGroup?.has(a.address)))
        done.add(a.address);
    }
    this.doneGroup = done;
  }

  rankOf(a) {
    return this.doneGroup.has(a.address) ? RANK.done : (RANK[a.status] ?? RANK.idle);
  }

  byUrgency(list) {
    return [...list].sort(
      (x, y) => this.rankOf(y) - this.rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq,
    );
  }

  // Groups in list order: spaces (grouped) or priority sections. Agents of a
  // space are next to each other in agents(), so neighbours make a group.
  makeGroups(pinned, rest, groupOf, byPriority) {
    const groups = pinned.length
      ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }]
      : [];
    for (const a of rest) {
      const rank = this.rankOf(a);
      const group = groupOf ? groupOf(a) : { id: `sec-${rank}`, label: SECTION[rank] };
      if (groups.at(-1)?.id === group.id) groups.at(-1).members.push(a);
      else
        groups.push({ ...group, status: byPriority ? SECTION_STATUS[rank] : null, members: [a] });
    }
    return groups;
  }

  dynamicGroups(view) {
    const prefix = grouping("prefix", view.label);
    const parent = grouping("parent", view.label);
    return new Set(view.unordered.flatMap(a => [prefix(a).id, parent(a).id]));
  }

  // ── Drawing ───────────────────────────────────────────────────────────────

  heading(sort, t) {
    return h_flex()
      .px(16)
      .h(41)
      .pt(14)
      .pb(5)
      .flex_none()
      .items_center()
      .justify_between()
      .child(div().text_size(TEXT.label).font_medium().text_color(t.dim).child("Agents"))
      .child(this.renderSortMenu(sort));
  }

  emptyMessage(t) {
    return div()
      .px(12)
      .text_size(TEXT.small)
      .text_color(t.dim)
      .child(
        "No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.",
      );
  }

  // Under the compact rail, the way back to the full sidebar.
  expandRow(t) {
    return h_flex()
      .h(28)
      .items_center()
      .justify_center()
      .child(
        div()
          .id("collapse")
          .text_size(TEXT.body)
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click(toggleSidebar)
          .child("»"),
      );
  }

  groupRows(group, view, t) {
    const members = this.groupsFolded.has(group.id)
      ? []
      : SpaceTreeRows(group.members.map(a => this.agentWithSubs(a, view, t)), t);
    return [{ height: SPACE_ROW.height, render: () => this.groupHeader(group, view, t) }, ...members];
  }

  // Folded, a group's header also says its most urgent state.
  groupHeader(group, view, t) {
    const folded = this.groupsFolded.has(group.id);
    const top = group.members.reduce(
      (most, a) => ((RANK[a.status] ?? 0) > (RANK[most] ?? 0) ? a.status : most),
      null,
    );
    const showTop = folded && !view.byPriority && top && top !== "idle";
    const iconName = group.id === "pinned" ? "pin"
      : view.byPriority ? (SECTION_ICON[group.status ?? "idle"]) : view.sort.icon;
    const graphic = group.status === "blocked" ? this.status(t, group, true).size(13)
      : Icon(iconName, 13).text_color(t[group.status] ?? t.dim);
    return GroupHeader({
      id: group.id,
      label: group.label,
      count: group.members.length,
      icon: graphic,
      labelColor: t[group.status],
      folded,
      action: showTop ? this.status(t, { status: top }, true) : null,
      onClick: (cx) => { this.groupsFolded.toggle(group.id); cx.notify(); },
    }).when(this.menuId === group.id, el => el.bg(t.selected))
      .on_mouse_down("right", (_e, cx) => openMenu(this, group.id, groupActions(this, group, view), cx));
  }

  agentWithSubs(a, view, t) {
    const number = view.numbers.get(a.address);
    if (view.collapsed) return [{ height: 36, render: () => this.railRow(a, number, view, t) }];
    const subs = view.trees.get(a.address) ?? [];
    const row = { height: SPACE_ROW.height, render: () => this.agentRow(a, number, subs, view, t) };
    if (this.agentsFolded.has(a.address)) return [row];
    return [row, ...subs.map((sub) => ({
      height: CHILD_ROW.height, render: () => this.subRow(t, sub, view, a),
    }))];
  }

  railRow(a, number, view, t) {
    const space = view.spaceByID.get(a.space);
    const tab = space?.tabs.find((item) => item.id === a.tab) ?? { name: a.program?.name || a.address };
    const title = automaticTabTitle(tab, { ...a, terminal: a.address });
    const location = agentLocation(a, number);
    const row = h_flex()
      .id(`ag-${a.address}`)
      .relative()
      .h(36)
      .rounded(6)
      .flex_none()
      .items_center()
      .justify_center()
      .cursor_pointer()
      .accessibility_label(`${title} · ${location} · ${a.address}`)
      .when(a.focused || this.menuId === a.address, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("right", (_e, cx) => this.showAgentMenu(a, view, cx))
      .on_click(() => { this.visit(a.address); run("agent.focus", { terminal: a.address }); })
      .child(icon(a.program, 18, t.foreground) ?? Icon("monitor", 18).text_color(t.muted))
      .when(a.status !== "idle", (el) => el.child(
        div().absolute().right(5).bottom(5).size(6).rounded_full().bg(t[a.status] ?? t.dim),
      ));
    return HoverCard.new(`ag-rail-location-${a.address}`)
      .anchor("bottom_left")
      .open_delay(450)
      .close_delay(100)
      .trigger(row)
      .content(locationHint(a.address, location, title, t));
  }

  hoverNumber(address, hovered, cx) {
    if (!hovered) {
      if (this.hoveredNumber === address) this.hoveredNumber = null;
      if (this.pendingNumberHint?.address === address) this.pendingNumberHint = null;
      if (this.numberHint?.address === address && this.numberHint.state !== "copied") {
        this.numberHint = null;
        cx.notify();
      }
      return;
    }
    if (this.hoveredNumber === address) return;
    this.hoveredNumber = address;
    if (this.numberHint?.address === address && this.numberHint.state === "copied") return;
    const hint = this.pendingNumberHint = { address, state: "pending" };
    cx.timer.after(450, (cx) => {
      if (this.pendingNumberHint !== hint) return;
      this.pendingNumberHint = null;
      hint.state = "open";
      this.numberHint = hint;
      cx.notify();
    });
  }

  copyTerminalAddress(address, event, cx) {
    const full = event?.modifiers?.alt;
    const value = full ? address : address.slice(machinePrefix(address).length);
    cx.write_to_clipboard(value);
    this.pendingNumberHint = null;
    const hint = { address, state: "copied", label: full ? "Address copied" : "ID copied" };
    this.numberHint = hint;
    cx.notify();
    cx.timer.after(2000, (cx) => {
      if (this.numberHint !== hint) return;
      this.numberHint = null;
      cx.notify();
    });
  }

  numberBadge(a, number, t) {
    const location = agentLocation(a, number);
    const trigger = div()
      .id(`ag-number-${a.address}`)
      .flex_none()
      .px(3)
      .h(18)
      .flex()
      .items_center()
      .text_size(TEXT.badge)
      .text_color(t.dim)
      .hover((s) => s.text_color(t.foreground))
      .cursor_copy()
      .accessibility_label(`${location} · Copy ID · Alt-click to copy address ${a.address}`)
      .on_hover((hovered, cx) => this.hoverNumber(a.address, hovered, cx))
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_click((event, cx) => {
        cx.stop_propagation();
        this.copyTerminalAddress(a.address, event, cx);
      })
      .child(number);
    const popup = Popup.new(`ag-location-${a.address}`, trigger).anchor("bottom_left");
    if (this.numberHint?.address !== a.address) return popup;
    if (this.numberHint.state === "copied") {
      return popup.content(hintBody(t).child(div().text_size(TEXT.small).text_color(t.foreground).child(this.numberHint.label)));
    }
    if (this.numberHint.state === "open") {
      return popup.content(locationHint(a.address, location, "Click to copy ID · Alt-click to copy address", t));
    }
    return popup;
  }

  agentRow(a, number, subs, view, t) {
    const iconSize = SPACE_ROW.avatar;
    const pic = icon(a.program, iconSize, t.foreground);
    const hovered = this.hovered === a.address;
    const when = this.since(a);
    const target = view.tabs.get(a.tab);
    const tab = target?.tab;
    const space = target?.space ?? view.spaceByID.get(a.space);
    // An agent row represents its tab whenever it is shown. Make that row
    // draggable too, otherwise tabs containing agents have no tab row.
    const dragEnabled = Boolean(tab && space);
    const row = h_flex()
      .id(`ag-${a.address}`)
      .px(SPACE_ROW.padding)
      .h(SPACE_ROW.height)
      .flex_none()
      .rounded(8)
      .items_center()
      .gap(SPACE_ROW.gap)
      .relative()
      .when(this.menuId === a.address || (view.preview ? view.preview === a.address : a.focused), (el) => el.bg(t.selected))
      .when(this.tabDrag?.active && this.tabDrag.id === tab?.id, (el) => el.opacity(0.45))
      .when(this.tabDrag?.active && dragEnabled, (el) => el.cursor_grab())
      .when(!this.tabDrag?.active, (el) => el.cursor_pointer())
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("right", (_e, cx) => this.showAgentMenu(a, view, cx))
      .on_hover((on, cx) => {
        if (on) this.hovered = a.address;
        // The next row can receive hover-in before this row receives hover-out.
        else if (this.hovered === a.address) this.hovered = null;
        else return;
        cx.notify();
      })
      .on_click(() => {
        if (dragEnabled && this.suppressClick) return;
        this.visit(a.address);
        run("pane.focus", { pane: a.pane });
      })
      .when(dragEnabled, (el) =>
        el
          .on_mouse_down("left", (event, cx) => this.beginTabDrag(space, tab, event, cx, a.address))
          .on_mouse_move((event, cx) => this.hoverTab(space, tab, event, cx, a.address))
          .on_mouse_up("left", (event, cx) => this.finishTabDrag(space, tab, event, cx, a.address)),
      )
      .when(Boolean(pic), (el) => el.child(pic))
      .child(this.agentName(a, view, t))
      .when(Boolean(number), (el) => el.child(this.numberBadge(a, number, t)))
      .when(subs.length > 0, (el) => el.child(this.foldButton(a, subs, t, RAIL_CENTER_FROM_ROW)))
      .when(hovered, (el) => el.child(this.pinButton(a, t)))
      .when(!hovered && Boolean(when), (el) =>
        el.child(
          div()
            .flex_none()
            .text_size(TEXT.caption)
            .text_color(t.dim)
            .child(duration(view.now - when)),
        ),
      )
      .child(this.status(t, a, view.byPriority && !this.pins.includes(a.address)));
    if (dragEnabled && this.tabDrag?.active && this.tabDrag.target?.id === tab.id && this.tabDrag.id !== tab.id)
      row.child(this.tabDropMark(this.tabDrag.target, t, a.address));
    return row;
  }

  // A tab with no agent, under its space in the lists view: its program and its name.
  tabRow(w, tab, lit, view, t) {
    const tabPanes = view.panesByTab.get(tab.id) ?? [];
    const terminal = tabPanes.length === 1 ? tabPanes[0].terminal : null;
    const l = view.leadFor(tab);
    // The tab's title, as Herdr's tab bar shows it.
    const name = automaticTabTitle(tab, l, view.heads[l?.pane]?.title);
    const prog = l?.program?.name;
    // A mod's pane runs no program, but the mod may publish an icon, as XMux Tabs reads it.
    const modIcon = view.modIcons[tabPanes.find((p) => p.mod)?.mod];
    const pic =
      icon(l?.program, 16, t.dim) ?? (modIcon ? svg(modIcon).size(16).flex_none().text_color(t.dim) : null);
    const row = h_flex()
      .id(`tab-${tab.id}`)
      .px(SPACE_ROW.padding)
      .h(SPACE_ROW.height)
      .flex_none()
      .rounded(6)
      .items_center()
      .gap(SPACE_ROW.gap)
      .relative()
      .when(lit, (el) => el.bg(t.selected))
      .when(this.tabDrag?.active && this.tabDrag.id === tab.id, (el) => el.opacity(0.45))
      .when(this.tabDrag?.active, (el) => el.cursor_grab())
      .when(!this.tabDrag?.active, (el) => el.cursor_pointer())
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("right", (_e, cx) => {
        this.cancelTabDrag(cx);
        openTabMenu(w, tab, l, cx);
      })
      .on_mouse_down("left", (event, cx) => this.beginTabDrag(w, tab, event, cx, terminal))
      .on_mouse_move((event, cx) => this.hoverTab(w, tab, event, cx, terminal))
      .on_mouse_up("left", (event, cx) => this.finishTabDrag(w, tab, event, cx, terminal))
      .child(pic ?? div().w(16).flex_none())
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(5)
          .items_center()
          .child(div().min_w(0).truncate().text_color(lit ? t.foreground : t.muted).child(name))
          .when(Boolean(prog) && prog !== name, (el) => el.child(this.programName(prog, t))),
      );
    if (this.tabDrag?.active && this.tabDrag.target?.id === tab.id && this.tabDrag.id !== tab.id)
      row.child(this.tabDropMark(this.tabDrag.target, t, terminal));
    return row;
  }

  tabDropMark(target, t, terminal) {
    if (target.park) {
      return target.terminal === terminal
        ? div().absolute().inset_0().rounded(6).border_1().border_color(t.accent)
        : div();
    }
    return div()
      .absolute()
      .left(0)
      .right(0)
      .h(2)
      .bg(t.accent)
      .when(target.after, (line) => line.bottom(0))
      .when(!target.after, (line) => line.top(0));
  }

  beginTabDrag(space, tab, event, cx, terminal = null) {
    cx.stop_propagation();
    this.suppressClick = false;
    this.tabDrag = press(event, {
      id: tab.id, space: space.id, terminal,
      parent: terminal ? terminals().find(item => item.address === terminal)?.parent : null,
    });
  }

  beginChildDrag(terminal, event, cx) {
    this.suppressClick = false;
    const destination = keepDestination(terminal);
    if (!destination) return;
    cx.stop_propagation();
    this.tabDrag = press(event, { terminal, space: destination.space.id, lift: true });
  }

  hoverTab(space, tab, event, cx, terminal) {
    const drag = this.tabDrag;
    if (!advance(drag, event)) return;
    const target = tabTarget(drag, event, space, tab, terminal);
    if (drag.target?.id !== target?.id || drag.target?.terminal !== target?.terminal ||
        drag.target?.after !== target?.after || drag.target?.park !== target?.park) {
      drag.target = target;
      cx.notify();
    }
  }

  finishTabDrag(space, tab, event, cx, terminal) {
    const drag = this.tabDrag;
    if (!drag) return;
    cx.stop_propagation();
    if (!insideRow(event)) return this.cancelTabDrag(cx);
    advance(drag, event);
    drag.target = tabTarget(drag, event, space, tab, terminal);
    this.commitTabDrag(cx, drag.id === tab.id ? tab.id : null, space.id);
  }

  commitTabDrag(cx, clickedID = null, spaceID = null) {
    const drag = this.tabDrag;
    if (!drag) return;
    this.tabDrag = null;
    this.suppressClick = drag.active;
    const current = spaces().find((candidate) => candidate.id === drag.space);
    const target = drag.target;
    if (target?.park) {
      const child = terminals().find(item => item.address === drag.terminal);
      const ps = panes();
      if (child?.state === "live" && child.parent === target.terminal &&
          ps.some(pane => pane.terminal === drag.terminal && pane.tab === drag.id) &&
          ps.some(pane => pane.terminal === target.terminal && pane.tab === target.id)) {
        run("terminal.park", { terminal: drag.terminal });
      }
    } else if (drag.lift && target) {
      const ps = panes();
      const all = terminals();
      const destination = keepDestination(drag.terminal, ps, all, spaces());
      if (destination?.space.id === drag.space && destination.space.tabs.some(tab => tab.id === target.id) &&
          !ps.some(pane => pane.terminal === drag.terminal) && all.some(item => item.address === drag.terminal && item.state === "live")) {
        keepChildTerminal(drag.terminal, destination, target);
      }
    } else if (current && target && (!spaceID || current.id === spaceID)) {
      const index = tabMoveIndex(current.tabs ?? [], drag.id, target.id, target.after);
      if (index !== null) run("tab.move", { id: drag.id, index });
    } else if (!drag.active && clickedID && current?.tabs.some(tab => tab.id === clickedID)) {
      run("space.select", { id: current.id });
      run("tab.select", { id: clickedID });
    }
    cx.notify();
  }

  cancelTabDrag(cx) {
    if (!this.tabDrag) return;
    this.suppressClick = this.tabDrag.active;
    this.tabDrag = null;
    cx.notify();
  }

  // The program, quietly after a row's name under its space.
  programName(prog, t) {
    return div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(t.dim).child(prog);
  }

  // The tab's title, then quietly its space; nested under its space's row, its program.
  agentName(a, view, t) {
    const namesSpace = !view.nested;
    // Keep agent rows on the same title rule as the tab bar. This matters for
    // terminals, file/diff panes, and split tabs whose active pane changes.
    const tab = view.tabs.get(a.tab)?.tab;
    const lead = tab ? view.leadFor(tab) : null;
    const name = tab
      ? automaticTabTitle(tab, lead, view.heads[lead?.pane]?.title)
      : a.title || a.program?.name || "";
    const prog = a.program?.name;
    const idle = a.status === "idle" && !a.focused;
    return h_flex()
      .flex_1()
      .min_w(0)
      .gap(5)
      .items_center()
      .child(
        div()
          .min_w(0)
          .max_w(namesSpace ? 140 : 200)
          .truncate()
          .text_color(idle ? t.muted : t.foreground)
          .child(name),
      )
      // The space, quietly after the name.
      .when(namesSpace && Boolean(a.space_name), (el) =>
        el.child(div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(t.dim).child(a.space_name)),
      )
      // Under its space, the program instead.
      .when(view.nested && Boolean(prog) && prog !== name, (el) => el.child(this.programName(prog, t)));
  }

  // Center the chevron on the connecting line, using the space rail when nested.
  foldButton(a, subs, t, centerX) {
    const statuses = subs.map((s) => kidStatus(s.t));
    const top = statuses.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
    const open = !this.agentsFolded.has(a.address);
    const inGutter = centerX < 0;
    const width = 16;
    return div()
      .id(`fold-${a.address}`)
      .absolute()
      .left(centerX - width / 2)
      .top(6)
      .w(width)
      .h(18)
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .bg(inGutter || !a.focused ? t.chrome : t.selected)
      .when(!inGutter && this.hovered === a.address, (el) => el.bg(t.hover))
      .text_color(open ? t.dim : (t[top] ?? t.dim))
      .cursor_pointer()
      .tooltip(open ? "Collapse children" : `Expand ${subs.length} children`)
      .accessibility_label(open ? "Collapse children" : "Expand children")
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.agentsFolded.toggle(a.address);
        cx.notify();
      })
      .child(Icon(`chevron-${open ? "down" : "right"}`, 11));
  }

  pinButton(a, t) {
    const pinned = this.pins.includes(a.address);
    return div()
      .id(`pin-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(pinned ? "Unpin" : "Pin to the top")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.togglePin(a.address);
        cx.notify();
      })
      .child(Icon(pinned ? "pin-off" : "pin", 13));
  }
}
