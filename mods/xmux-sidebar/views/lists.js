// Spaces and agents in one block. Combined (the default): tabs for Spaces, with
// each space's tabs and agents under it, and Agents. With `combined: false` in the settings: the
// two lists one above the other, as two blocks of this mod would draw them.
import { v_flex, h_flex } from "gpui-base";
import { checking, machines, panes, spaces, nextCommand, theme, setAgentOrder, setShared } from "herdr";
import { hasStarted, startupReady, cleanStartup } from "../state/startup.js";
import { followFocus } from "../state/focus.js";
import { SpaceFolds, needsAttention } from "../state/folds.js";
import { registerTabMenu } from "../shared/tab-menu.js";
import { watchRelease } from "../interactions/drag.js";
import { toggleSidebar } from "./chrome.js";
import { Spaces } from "./spaces.js";
import { Agents } from "./agents.js";
import { TEXT, Badge, IconButton, SpaceTreeRows, SPACE_ROW } from "./ui.js";

const TABS = ["spaces", "agents"];

export class Lists {
  init(props, cx) {
    this.awaitingStartup = !checking() && !hasStarted(globalThis);
    this.folds = new SpaceFolds(localStorage);
    this.spaces = new Spaces();
    this.spaces.init(props, cx);
    this.spaces.prVisible = () => this.tab === "spaces" || !this.spaces.settings.combined;
    this.agents = new Agents();
    this.agents.init(props, cx);
    this.reveal = space => {
      this.spaces.folded.set([space.machine ?? null], false);
      this.folds.set([space.id], false);
      this.spaces.revealSpace = this.spaces.revealed = space.id;
      if (this.spaces.collapsed()) toggleSidebar();
      this.pick("spaces", cx);
      cx.timer.after(1500, cx => {
        this.spaces.revealed = null;
        cx.notify();
      });
    };
    this.unregisterTabMenu = registerTabMenu((space, tab, pane, eventCx) => {
      const view = this.agentView(cx);
      return this.agents.showTabMenu(space, tab, pane, view, eventCx);
    });
    const saved = localStorage.getItem("lists.tab");
    this.tab = TABS.includes(saved) ? saved : "spaces";
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "show-spaces") this.pick("spaces", cx);
        else if (command === "show-agents") this.pick("agents", cx);
        else if (command.startsWith("reveal-agent:")) {
          this.requestedAgent = command.slice("reveal-agent:".length);
          cx.notify();
        }
      }
    });
  }

  close() {
    this.unregisterTabMenu?.();
  }

  agentView(cx, spaceList, paneList) {
    const view = this.agents.readView(cx, spaceList, paneList);
    if (this.tab === "agents" && this.spaces.settings.combined) view.reveal = this.reveal;
    return view;
  }

  pick(tab, cx) {
    this.tab = tab;
    localStorage.setItem("lists.tab", tab);
    cx.notify();
  }

  render(cx) {
    const t = theme();
    const collapsed = this.spaces.collapsed();
    const root = v_flex()
      .id("xmux-sidebar-lists")
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(TEXT.body)
      .on_mouse_down_out((_event, cx) => this.agents.cancelTabDrag(cx))
      .on_size_change((size, cx) => this.spaces.resized(size, cx));
    watchRelease(root, () => this.agents.tabDrag, cx => this.agents.cancelTabDrag(cx));
    this.spaces.under = null;
    this.spaces.quiet = null;
    this.spaces.above = null;
    const spaceList = spaces();
    const paneList = panes();
    const view = this.agentView(cx, spaceList, paneList);
    if (this.awaitingStartup && this.spaces.inventoryReady) {
      const layouts = machines();
      if (hasStarted(globalThis)) this.awaitingStartup = false;
      if (startupReady(globalThis, this.spaces.machines, layouts)) {
        this.awaitingStartup = false;
        cleanStartup(localStorage, this, view, layouts, this.agents.dynamicGroups(view));
      }
    }
    view.revealTarget = followFocus(this, view, this.requestedAgent);
    this.requestedAgent = null;
    const navigation = {
      tab: this.spaces.settings.combined || collapsed ? this.tab : "spaces",
      order: view.list.map((agent) => agent.address),
      marks: Object.fromEntries(view.unordered.filter(a => this.agents.marks.entries[a.address])
        .map(a => [a.address, this.agents.marks.entries[a.address]])),
    };
    const signature = JSON.stringify(navigation);
    if (signature !== this.navigationSignature) {
      this.navigationSignature = signature;
      cx.timer.after(0, () => {
        if (this.navigationSignature === signature) setShared("xmux-sidebar.navigation", navigation);
      });
    }
    if (collapsed) {
      root.child(v_flex().id("sidebar-rail-tabs").items_center().gap(4).py(4).flex_none()
        .border_b(1).border_color(t.border)
        .children([
          { id: "spaces", icon: "layers", label: "Spaces" },
          { id: "agents", icon: "agent", label: "Agents" },
        ].map(({ id, icon, label }) => IconButton({
          id: `rail-${id}`, icon, label, muted: this.tab !== id, onClick: (cx) => this.pick(id, cx),
        }).when(this.tab === id, (el) => el.bg(t.selected)))));
      if (this.tab === "agents") return root.child(this.agents.render(cx, { view, heading: false, expand: false }));
      return root.child(this.spaces.body(t, true, spaceList, paneList, view.revealTarget));
    }

    if (!this.spaces.settings.combined)
      return root
        .child(
          v_flex()
            .flex_1()
            .min_h(0)
            .child(this.spaces.header(t, collapsed))
            .child(this.spaces.body(t, collapsed, spaceList, paneList, view.revealTarget)),
        )
        .child(v_flex().flex_1().min_h(0).child(this.agents.render(cx, { view })));

    root.child(this.tabBar(t, view));
    if (this.tab !== "spaces") return root.child(this.agents.render(cx, { view, heading: false }));

    // Spaces, each with its tabs and agents beneath in tab order, so rows don't move as
    // their state changes; next-agent keys follow that order.
    const nested = { ...view, sort: { id: "grouped" }, byPriority: false, nested: true };
    const order = [];
    const agentsByTab = new Map();
    const focusedSpaces = new Set();
    for (const agent of view.unordered) {
      if (!agentsByTab.has(agent.tab)) agentsByTab.set(agent.tab, []);
      agentsByTab.get(agent.tab).push(agent);
      if (agent.focused) focusedSpaces.add(agent.space);
    }
    // Pinned agents go above every space, in the Agents tab's Pinned group.
    const pinned = view.groups.find((g) => g.id === "pinned");
    const pins = new Set(pinned?.members.map((a) => a.address));
    order.push(...pins);
    this.spaces.above = () => (pinned ? this.agents.groupRows(pinned, view, t) : []);
    // A space's agents hang from its line; a main space's worktrees come after them,
    // so its line carries on, and a worktree's own agents sit one step further in.
    // Every tab shows: a tab with agents as its agents, any other as itself.
    const shownTab = view.preview ? null : view.focus?.tab;
    const plain = (tab) => !agentsByTab.has(tab.id);
    const foldable = [];
    this.spaces.under = (row) => {
      const { w, tree, kids } = row;
      const items = w.tabs.flatMap((tab) =>
        plain(tab)
          ? tab.settled ? [] : [{ tab }]
          : agentsByTab.get(tab.id).filter((a) => !pins.has(a.address)).map((a) => ({ a })),
      );
      order.push(...items.filter((x) => x.a).map((x) => x.a.address));
      if (!items.length) return [];
      foldable.push(w.id);
      const closed = this.folds.has(w.id);
      row.fold = {
        closed, count: items.length, folds: this.folds, ids: foldable,
        alert: closed && needsAttention(items, view.trees),
        toggle: all => this.folds.toggle(w.id, all ? foldable : undefined),
      };
      if (closed) return [];
      const before = tree ? [tree.startsWith("└") ? "" : "│"] : [];
      const branches = items.map(x => x.a
        ? this.agents.agentWithSubs(x.a, nested, t)
        : [{ tabId: x.tab.id, height: SPACE_ROW.height,
            render: () => this.agents.tabRow(w, x.tab, x.tab.id === shownTab, view, t) }]);
      return SpaceTreeRows(branches, t, before, Boolean(kids));
    };
    // One row lit: a space whose focused agent or tab shows beneath it leaves it to that row.
    this.spaces.quiet = (w) =>
      Boolean(view.preview) || (!this.folds.has(w.id) && (focusedSpaces.has(w.id) ||
      w.tabs.some((tab) => tab.id === shownTab && plain(tab))));
    const body = this.spaces.body(t, false, spaceList, paneList, view.revealTarget);
    setAgentOrder(order);
    return root.child(body);
  }

  // Tabs side by side from the left, the picked one filled.
  tabBar(t, view) {
    const tab = (id, label, count) =>
      h_flex()
        .id(`lists-tab-${id}`)
        .px(8)
        .h(30)
        .gap(9)
        .justify_center()
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .text_size(TEXT.label)
        .font_medium()
        .text_color(this.tab === id ? t.foreground : t.dim)
        .when(this.tab === id, (el) => el.bg(t.selected))
        .when(this.tab !== id, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => this.pick(id, cx))
        .child(label)
        // The count badge the group headers use.
        .when(count !== null, (el) => el.child(Badge(count, t)));
    return h_flex()
      .px(8)
      .pt(6)
      .pb(6)
      .mb(4)
      .border_b(1)
      .border_color(t.border)
      .flex_none()
      .gap(6)
      .items_center()
      .child(
        h_flex()
          .flex_1()
          .gap(2)
          .child(tab("spaces", "Spaces", null))
          .child(tab("agents", "Agents", view.count)),
      )
      .child(this.tab === "spaces" ? this.spaces.newSpaceButton() : this.agents.sortMenu());
  }
}
