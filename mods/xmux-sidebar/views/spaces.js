// The spaces list: nested worktrees and right-aligned Git and PR status.
// Repository facts follow each space's first terminal.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  spaces,
  machines,
  panes,
  run,
  hc,
  theme,
  shared,
  setShared,
  watchFolder,
  window,
  layout,
} from "herdr";
import { requestNumber } from "../shared/provider.js";
import { PRStatusObserver, prPlaceKey, prAppearance } from "../git/pr-status.js";
import { spaceFolder, checkoutKey, readCheckout } from "../git/checkouts.js";
import { panelShown } from "../shared/query-cache.js";
import { loadSettings, duration } from "../shared/settings.js";
import { findNode } from "./find-node.js";
import { TEXT, Icon, IconButton, Badge, Rail, SPACE_ROW, SectionHeader, SectionChevron, SpaceRow, SpaceRowContents } from "./ui.js";
import { openMenu } from "./context-menu.js";
import { machineActions, spaceActions } from "./row-actions.js";
import { Folds, readState } from "../state/folds.js";
import { press, advance, insideRow, watchRelease } from "../interactions/drag.js";
import { focusRow } from "../state/focus.js";
import { ScrollRows } from "../shared/scroll-rows.js";
import { NEW_TAB_HINT, newTabClick } from "../shared/new-terminal.js";

const rowHeight = ({ tree }) => (tree ? 28 : SPACE_ROW.height);

// Watches and terminal events handle most changes. Poll visible repositories
// occasionally to catch edits and commits made outside Herdr.
const GIT_FALLBACK_MS = 15000;
// Preferences a person may change in the installed mod.json under `settings`.
// `combined` is read by the lists view: tabs, or spaces above agents.
const DEFAULT_SETTINGS = { git: { retry_after: "15s" }, pull_request_status: true, combined: true };

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const AVATAR_COLORS = {
  ansi6: "#22a99a",
  ansi3: "#e3814f",
  ansi4: "#5b8def",
  ansi5: "#8b7cf6",
  ansi2: "#3fae6a",
  ansi1: "#d9649a",
};

function tone(t, status) {
  return t[status] ?? t.unknown;
}

export class Spaces {
  // ── Lifecycle and refresh scheduling ──────────────────────────────────────

  init(_props, cx) {
    this.redraw = () => cx.notify();
    this.scrollRows = new ScrollRows();
    this.prObserver = new PRStatusObserver();
    this.settings = DEFAULT_SETTINGS;
    this.applySettings(cx);
    // Repository caches are keyed by [machine, folder], so equal paths on
    // different machines cannot share Git or PR state. null means not a repo.
    this.git = Object.create(null);
    this.checked = {}; // Checkout key -> last Git read time.
    this.unsure = new Set(); // Transient failures, eligible for retry.
    this.pending = new Set(); // Deduplicated queue for the single Git reader.

    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // Space ID -> checkout key at the previous refresh.
    this.watching = new Set(); // local repos' git folders
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.drag = null;
    this.hoverMachine = undefined;
    this.machineOrder = readState(localStorage, "machines.order", []).filter(name => typeof name === "string");
    this.hoverSpace = null;
    this.machines = [];
    this.folded = new Folds(localStorage, "machines");
    this.refreshMachines(cx);
    cx.timer.every(15000, (cx) => this.refreshMachines(cx));
    // `git status` walks the whole tree, on another machine a process there:
    // only when its answer could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  // Read the installed mod.json once; Herdr restarts the mod when it changes.
  applySettings(cx) {
    cx.spawn(async (cx) => {
      const { settings, problems } = await loadSettings("xmux-sidebar", DEFAULT_SETTINGS);
      this.settings = settings;
      for (const problem of problems) console.warn(`xmux-sidebar mod.json settings: ${problem}`);
      cx.notify();
    });
  }

  checkNew(cx) {
    const active = window()?.active !== false && panelShown(layout(), "xmux-sidebar");
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!active) return;
    const now = Date.now();
    const sp = spaces();
    this.updateColors(sp);
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const ps = panes();
    this.publishParents(sp, ps);
    const showPR = () => window()?.active !== false && panelShown(layout(), "xmux-sidebar") &&
      this.settings.pull_request_status && this.prVisible?.() !== false;
    if (showPR()) {
      const places = sp.map((s) => {
        const tabs = new Set((s.tabs ?? []).map((tab) => tab.id));
        const folder = spaceFolder(s, ps);
        const branch = ps.find((p) => tabs.has(p.tab) && p.cwd === folder)?.branch ??
          this.git[prPlaceKey(s.machine, folder)]?.branch;
        return { folder, machine: s.machine, branch };
      });
      this.prObserver.refresh(places, cx, showPR);
    }
    const due = this.due(now, sp, ps);
    const selected = sp.find((space) => space.active);
    if (refocused && selected && spaceFolder(selected, ps)) due.add(checkoutKey(selected, ps));
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id))) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, spaceList, paneList) {
    const places = Object.create(null);
    for (const space of spaceList) places[space.id] = checkoutKey(space, paneList);
    const used = new Set(Object.values(places).filter((key) => JSON.parse(key)[1]));
    const due = new Set([...used].filter((key) => !(key in this.git)));

    this.addChangedBranches(due, now, spaceList, paneList, places);
    this.addRevisited(due, places, used);
    this.addFinishedWork(due, spaceList, paneList, places, used);
    this.addReconnected(due, used);
    this.addFallbacks(due, now, used);
    return due;
  }

  // Branch names arrive live from Herdr. Refresh richer Git metadata promptly
  // after a checkout, without waiting for the slower fallback poll.
  addChangedBranches(due, now, spaceList, paneList, places) {
    for (const space of spaceList) {
      const key = places[space.id];
      const folder = spaceFolder(space, paneList);
      const tabIDs = new Set((space.tabs ?? []).map((tab) => tab.id));
      const branch = paneList.find((pane) => tabIDs.has(pane.tab) && pane.cwd === folder)?.branch;
      const stale = branch && !this.unsure.has(key) && this.git[key]?.branch !== branch;
      if (stale && now - (this.checked[key] ?? 0) > 1000) due.add(key);
    }
  }

  // Returning to a previously visited folder still requires a fresh read.
  addRevisited(due, places, used) {
    for (const [id, key] of Object.entries(places)) {
      if (this.at[id] && this.at[id] !== key && used.has(key)) due.add(key);
    }
    this.at = places;
  }

  // A completed command may have changed sibling worktrees' ahead/behind too.
  addFinishedWork(due, spaceList, paneList, places, used) {
    const spaceByTab = {};
    for (const space of spaceList) {
      for (const tab of space.tabs ?? []) spaceByTab[tab.id] = space;
    }
    const busy = {};
    for (const pane of paneList) {
      if (!pane.terminal || !spaceByTab[pane.tab]) continue;
      busy[pane.pane] = pane.status === "working" || !(pane.program?.shell || pane.program?.agent);
      if (this.busy[pane.pane] && !busy[pane.pane]) {
        const key = places[spaceByTab[pane.tab].id];
        this.sameRepo(key, used).forEach((k) => due.add(k));
      }
    }
    this.busy = busy;
  }

  addReconnected(due, used) {
    for (const machine of machines()) {
      const ready = machine.layout === "ready";
      if (ready && this.ready[machine.name] === false) {
        for (const key of used) if (JSON.parse(key)[0] === machine.name) due.add(key);
      }
      this.ready[machine.name] = ready;
    }
  }

  addFallbacks(due, now, used) {
    if (window()?.active === false) return;
    const every = duration(this.settings.git.retry_after, GIT_FALLBACK_MS);
    for (const key of used) {
      const watched = this.git[key] || this.unsure.has(key);
      const shown = !this.folded.has(JSON.parse(key)[0]);
      if (watched && shown && now - (this.checked[key] ?? 0) > every) due.add(key);
    }
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) {
          const list = JSON.parse(r.stdout).machines;
          if (Array.isArray(list)) {
            this.machines = list.filter(m => !m.temporary);
            this.inventoryReady = true;
          }
        }
      } catch {
        // Keep the last machine list if core is temporarily unavailable.
      }
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        for (const key of keys) await this.check(key, cx);
      }
      const used = new Set(
        Object.values(this.git)
          .filter(Boolean)
          .map((g) => JSON.parse(g.repo))
          .filter(([on]) => !on)
          .map(([, repo]) => repo),
      );
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  // ── Read-only Git metadata and local watches ──────────────────────────────

  // One place's git. A failure to ask (the machine is away) keeps what it showed.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      const info = await readCheckout(cwd, on, cx.timer);
      this.git[key] = info;
      if (info && !on) this.watch(JSON.parse(info.repo)[1], cx);
    } catch {
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo) && window()?.active !== false && panelShown(layout(), "xmux-sidebar"))
            this.refreshGit(
              Object.keys(this.git).filter((k) => this.git[k]?.repo === mine),
              cx,
            );
        }
      } catch {
        this.watching.delete(repo);
      }
    });
  }

  // ── Space navigation and worktree/machine grouping ────────────────────────

  // Tells the agents block, a separate copy, which main space each space belongs
  // to: the repository's open main checkout, else the repository's folder name.
  publishParents(sp, ps) {
    const known = sp.map((w) => ({ w, g: this.git[checkoutKey(w, ps)] })).filter((r) => r.g);
    const parents = {};
    for (const { w, g } of known) {
      const main = known.find((r) => r.g.repo === g.repo && !r.g.linked);
      const folder = JSON.parse(g.repo)[1]
        .replace(/\/\.git\/?$/, "")
        .split("/")
        .pop();
      parents[w.id] = { key: g.repo, label: main?.w.name || folder };
    }
    const text = JSON.stringify(parents);
    if (text === this.parentsText) return;
    this.parentsText = text;
    setShared("xmux-sidebar.space-parents", parents);
  }

  menu(w, g, fold, ps, cx) {
    openMenu(this, w.id, spaceActions(w, g, spaceFolder(w, ps), fold), cx);
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered(sp, ps) {
    const ready = (w) =>
      this.shown.has(w.id) ||
      checkoutKey(w, ps) in this.git ||
      Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp
      .map((w, i) => ({ w, i, g: this.git[checkoutKey(w, ps)] ?? null }))
      .filter((r) => this.shown.has(r.w.id));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      const first = r.g && !r.g.linked && !placed.has(r.g.repo);
      const kids = first ? list.filter((k) => nested(k) && k.g.repo === r.g.repo) : [];
      out.push({ ...r, tree: null, kids: kids.length });
      if (!first) continue;
      placed.add(r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    return out;
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed, sp, ps) {
    const rows = this.ordered(sp, ps);
    const colors = shared("space.colors") ?? {};
    const layouts = new Map(machines().map((machine) => [machine.name, machine.layout]));
    // `under`, set by the lists view, adds rows beneath a space: its agents.
    const describe = (r) => {
      const row = { spaceId: r.w.id, height: collapsed ? 36 : rowHeight(r),
        render: () => collapsed ? this.compact(r, t, colors, ps) : this.row(r, t, colors, ps) };
      return [row, ...(!collapsed ? this.under?.(r) ?? [] : [])];
    };
    const placeholder = (machine) => ({
      height: 28,
      render: this.machineLoading(machine, sp, layouts)
        ? () => this.loadingRow(machine, t, collapsed)
        : () => this.newSpaceRow(machine, t, collapsed),
    });
    const remote = [
      ...new Set([
        ...rows.map((r) => r.w.machine).filter(Boolean),
        ...this.machines.map((m) => m.name),
      ]),
    ];
    // Keep dormant entries through loading and reconnects.
    const available = new Set(remote);
    const missing = remote.filter(name => !this.machineOrder.includes(name)).sort();
    if (missing.length) {
      this.machineOrder.push(...missing);
      localStorage.setItem("machines.order", JSON.stringify(this.machineOrder));
    }
    const orderedRemote = this.machineOrder.filter(name => available.has(name));
    this.visibleMachines = [null, ...orderedRemote];
    if (!remote.length) {
      return this.machineLoading(null, sp, layouts) && !rows.length
        ? [placeholder(null)]
        : rows.flatMap(describe);
    }
    return this.visibleMachines.flatMap((m) => {
      const head = { height: 26,
        render: () => this.machineHeader(m, t, collapsed) };
      if (this.folded.has(m)) return [head];
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      return [head, ...(mine.length ? mine.flatMap(describe) : [placeholder(m)])];
    });
  }

  machineLoading(m, sp, layouts) {
    const layout = layouts.get(m);
    // A loaded space list is usable even while the machine health probe is
    // still pending. Keep the list visible instead of replacing it with an
    // indefinite Loading row.
    const hasShown = sp.some((s) => (s.machine ?? null) === m && this.shown.has(s.id));
    if (hasShown) return false;
    return (
      layout === "loading" ||
      (!layout && this.machines.some((k) => k.name === m && k.state === "connected")) ||
      sp.some((s) => (s.machine ?? null) === m && !this.shown.has(s.id))
    );
  }

  loadingRow(m, t, collapsed) {
    return div()
      .id(`machine-loading-${m ?? "local"}`)
      .h(28)
      .flex_none()
      .px(8)
      .text_size(TEXT.small)
      .text_color(t.dim)
      .child(collapsed ? "…" : "Loading…");
  }

  newSpaceRow(m, t, collapsed) {
    return h_flex()
      .id(`machine-new-${m ?? "local"}`)
      .h(28)
      .flex_none()
      .px(8)
      .gap(7)
      .items_center()
      .rounded(7)
      .text_size(TEXT.small)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => run("space.new", { machine: m ?? "" }))
      .child(Icon("plus", 12))
      .when(!collapsed, (el) => el.child("New space there"));
  }

  machineHeader(m, t, collapsed) {
    const machine = this.machines.find((k) => k.name === m);
    const connected = !m || machine?.state === "connected";
    const moving = this.drag?.kind === "machine" && this.drag.active;
    const dragging = moving && this.drag.id === m;
    const dropTarget = moving && this.drag.over === m && !dragging && m !== null && this.drag.id !== null;
    const head = SectionHeader(`machine-${m ?? "local"}`, t, Icon(m ? "server" : "monitor", 13), collapsed)
      .when(this.menuId === `machine-${m}`, el => el.bg(t.selected))
      .on_mouse_down("right", (_e, cx) =>
        openMenu(this, `machine-${m}`, machineActions(this, m, connected), cx))
      .when(dragging, (el) => el.opacity(0.45))
      .when(dropTarget, (el) => el.border_t(2).border_color(t.accent))
      .on_hover((hovered, cx) => {
        this.hoverMachine = hovered ? m ?? null : undefined;
        cx.notify();
      })
      .on_mouse_down("left", (event, cx) => {
        this.drag = press(event, { kind: "machine", id: m });
        cx.stop_propagation();
      })
      .on_mouse_move((event, cx) => this.hoverDrag("machine", m, event, cx))
      .on_mouse_up("left", (event, cx) => {
        const drag = this.drag;
        if (drag?.kind !== "machine") return;
        this.cancelDrag(cx);
        cx.stop_propagation();
        if (!insideRow(event)) return;
        if (advance(drag, event) && drag.id && drag.id !== m) {
          const order = [...this.machineOrder];
          const from = order.indexOf(drag.id);
          const to = order.indexOf(m);
          if (from !== -1 && to !== -1) {
            order.splice(to, 0, order.splice(from, 1)[0]);
            this.machineOrder = order;
            localStorage.setItem("machines.order", JSON.stringify(order));
          }
        } else if (!drag.active && drag.id === m) {
          this.folded.toggle(m);
        }
        cx.notify();
      });
    if (collapsed) return head.justify_center().tooltip(m ?? "This computer");
    return head
      .child(
        div()
          .flex_1()
          .truncate()
          .child(m ?? "This computer"),
      )
      .when(!connected, (el) =>
        el.child(
          div()
            .flex_none()
            .child((machine?.state ?? "asleep").replace(/_/g, " ")),
        ),
      )
      .when(connected, (el) =>
        el.child(this.machineAddButton(m, t, this.hoverMachine === (m ?? null))),
      )
      .when(!connected, (el) =>
        el.child(div().size(6).rounded(3).flex_none().bg(t.dim)),
      )
      .child(SectionChevron(this.folded.has(m)));
  }

  machineAddButton(m, t, shown) {
    return div()
      .id(`machine-add-${m ?? "local"}`)
      .flex_none()
      .px(4)
      .rounded(4)
      .when(!shown, (el) => el.opacity(0))
      .accessibility_label("New space")
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run("space.new", { machine: m ?? "" });
      })
      .child("+");
  }

  // ── Git and PR status ────────────────────────────────────────────────────

  // At the right: the checkout's pull request, and ahead/behind on the selected space.
  gitTail(g, active, t, w, status) {
    const pr = this.prBadge(w, status?.prs ?? [], t);
    return h_flex()
      .flex_none()
      .gap(5)
      .items_center()
      .text_size(TEXT.label)
      .text_color(t.dim)
      .when(Boolean(pr), (el) => el.child(pr))
      .when(active && g?.ahead > 0, (el) => el.child(Badge(`\u2191${g.ahead}`, t)))
      .when(active && g?.behind > 0, (el) => el.child(Badge(`\u2193${g.behind}`, t)));
  }

  // The branch and PR must describe the same checkout: the space's first
  // terminal, matching Herdr's space naming and worktree grouping semantics.
  checkoutStatus(w, ps) {
    const folder = spaceFolder(w, ps);
    const tabs = new Set((w.tabs ?? []).map((tab) => tab.id));
    const branch =
      ps.find((pane) => tabs.has(pane.tab) && pane.cwd === folder)?.branch ??
      this.git[prPlaceKey(w.machine, folder)]?.branch;
    const status = this.prObserver.entries.get(prPlaceKey(w.machine, folder));
    return status?.branch === branch ? status : null;
  }

  // Keep ordinary clicks available to the enclosing space row. Modified link
  // presses must stop both mouse events: the row selects on mouse-up, not click.
  isPRLinkClick(event) {
    return window().platform === "macos"
      ? Boolean(event.modifiers?.platform)
      : Boolean(event.modifiers?.control || event.modifiers?.platform);
  }

  prNumber(w, pr, status) {
    const url = pr.url || `https://github.com/${pr.repository}/pull/${pr.number}`;
    const shortcut = window().platform === "macos" ? "Cmd" : "Ctrl";
    return div()
      .id(`space-pr-link-${w.id}-${pr.repository}-${pr.number}`)
      .text_size(TEXT.caption)
      .cursor_pointer()
      .tooltip(
        `${pr.provider?.host || "github.com"}/${pr.repository}${requestNumber(pr)} · ${status.label}\n${pr.title}\n${url}\n${shortcut}-click to open`,
      )
      .on_mouse_down("left", (event, cx) => {
        if (!this.isPRLinkClick(event)) return;
        cx.stop_propagation();
        this.drag = null;
      })
      .on_mouse_up("left", (event, cx) => {
        if (this.isPRLinkClick(event)) cx.stop_propagation();
      })
      .on_click((event, cx) => {
        if (!this.isPRLinkClick(event)) return;
        cx.stop_propagation();
        cx.open_url(url);
      })
      .child(status.ready ? `${requestNumber(pr)} ✓` : requestNumber(pr));
  }

  prBadge(w, prs, t) {
    if (!prs.length) return null;
    const badge = h_flex().gap(5).flex_none().items_center();
    // Keep the sidebar width bounded when a branch targets several base repos.
    for (const pr of prs.slice(0, 1)) {
      const status = prAppearance(pr, t);
      badge.child(
        h_flex()
          .id(`space-pr-${w.id}-${pr.repository}-${pr.number}`)
          .gap(3)
          .items_center()
          .text_color(status.color)
          .tooltip(`${pr.provider?.host || "github.com"}/${pr.repository}${requestNumber(pr)} · ${status.label}\n${pr.title}`)
          .child(Icon(`${status.icon}`).size(13).flex_none())
          .child(this.prNumber(w, pr, status)),
      );
    }
    if (prs.length > 1)
      badge.child(
        div()
          .text_size(TEXT.caption)
          .text_color(t.dim)
          .tooltip(
            prs
              .slice(1)
              .map((pr) => `${pr.provider?.host || "github.com"}/${pr.repository}${requestNumber(pr)} · ${pr.title}`)
              .join("\n"),
          )
          .child(`+${prs.length - 1}`),
      );
    return badge;
  }

  // Keep a failed PR refresh on the title row so it does not create a second
  // line or an extra divider beneath the space.
  prError(status, t) {
    return div()
      .flex_none()
      .truncate()
      .text_size(TEXT.caption)
      .text_color(t.dim)
      .tooltip(`PR / MR refresh failed: ${status.error}`)
      .child(status.prs.length ? "PR / MR may be stale" : "PR / MR unavailable");
  }
  // ── Expanded/compact rows and sidebar rendering ──────────────────────────

  row({ w, i, g, tree, fold }, t, colors, ps) {
    // One row is lit: under the lists view, the focused agent beneath takes it.
    const lit = w.active && !this.quiet?.(w);
    const row = SpaceRow(`space-${w.id}`, rowHeight({ tree }))
      .when(lit, (el) => el.bg(t.selected))
      .when(!lit, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.drag?.active && this.drag.kind === "space" && this.drag.id === w.id, (el) => el.opacity(0.5))
      .on_hover((hovered, cx) => {
        this.hoverSpace = hovered ? w.id : null;
        cx.notify();
      })
      .when(this.menuId === w.id || this.revealed === w.id, el => el.bg(t.selected))
      .on_mouse_down("right", (_e, cx) => this.menu(w, g, fold, ps, cx))
      .child(this.rowTitle(w, g, tree, t, colors, this.checkoutStatus(w, ps), fold));
    if (this.drag?.kind === "space" && this.drag.over === w.id && this.drag.id !== w.id)
      row.child(this.dropLine(i, t));
    const dragged = this.withDragging(row, w, i);
    // Nested under the lists view, a worktree hangs from its main space's line.
    if (!(tree && this.under)) return dragged;
    return h_flex().child(Rail(tree.startsWith("└") ? "└" : "├", t, 14)).child(dragged.flex_1().min_w(0));
  }

  // Where the dragged space would land.
  dropLine(i, t) {
    return div()
      .absolute()
      .left(0)
      .right(0)
      .h(2)
      .bg(t.accent)
      .when(this.drag.index < i, (line) => line.bottom(0))
      .when(this.drag.index > i, (line) => line.top(0));
  }

  cancelDrag(cx) {
    if (!this.drag) return;
    this.drag = null;
    cx.notify();
  }

  hoverDrag(kind, id, event, cx, machine) {
    const drag = this.drag;
    if (drag?.kind !== kind || !advance(drag, event)) return;
    const over = insideRow(event) && drag.machine === machine ? id : undefined;
    if (drag.over === over) return;
    drag.over = over;
    cx.notify();
  }

  withDragging(row, w, index) {
    return row
      .on_mouse_down("left", event => {
        this.drag = press(event, { kind: "space", id: w.id, index, machine: w.machine ?? null });
      })
      .on_mouse_move((event, cx) => this.hoverDrag("space", w.id, event, cx, w.machine ?? null))
      .on_mouse_up("left", (event, cx) => {
        const drag = this.drag;
        if (drag?.kind !== "space") return;
        this.cancelDrag(cx);
        if (!insideRow(event)) return;
        if (!advance(drag, event)) {
          if (drag.id === w.id) run("space.select", { id: w.id });
          return;
        }
        if (drag.id === w.id) return;
        const live = spaces();
        const source = live.find(space => space.id === drag.id);
        const target = live.findIndex(space => space.id === w.id);
        if (source && target >= 0 && (source.machine ?? null) === (live[target].machine ?? null))
          run("space.move", { id: drag.id, index: target + 1 });
      });
  }

  rowTitle(w, g, tree, t, colors, status, fold) {
    const add = this.hoverSpace === w.id;
    const icon = tree ? Icon("branch", 13).text_color(t.dim) : this.avatar(w, t, colors);
    const trigger = fold
      ? h_flex().id(`space-fold-${w.id}`).flex_none().items_center().cursor_pointer()
          .tooltip(`${fold.closed ? "Expand" : "Collapse"} space\nAlt/Option-click for all spaces`)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
          .on_click((event, cx) => {
            cx.stop_propagation();
            fold.toggle(event.modifiers?.alt);
            cx.notify();
          })
          .child(icon)
      : icon;
    return SpaceRowContents()
      .when(Boolean(tree && !this.under), el => el.pl(22))
      .child(trigger)
      .child(
        div().min_w(0).flex_1().truncate().tooltip(w.name).text_color(t.foreground).child(w.name),
      )
      .when(fold?.closed, el => el.child(
        Badge(fold.alert ? `! ${fold.count}` : fold.count, t)
          .when(fold.alert, badge => badge.text_color(t.blocked).border_color(t.blocked)
            .tooltip("Agent needs attention")),
      ))
      .child(this.gitTail(g, w.active, t, w, status))
      .when(Boolean(status?.error), (el) => el.child(this.prError(status, t)))
      .when(add, (el) =>
        el.child(
          div()
            .id(`space-new-tab-${w.id}`)
            .w(16)
            .h(20)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .text_color(t.dim)
            .cursor_pointer()
            .tooltip(NEW_TAB_HINT)
            .on_mouse_down("left", (_e, cx) => {
              this.drag = null;
              cx.stop_propagation();
            })
            .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
            .on_click((event, cx) => {
              cx.stop_propagation();
              newTabClick(w, event);
            })
            .child(Icon("plus", 13)),
        ),
      );
  }

  avatar(w, t, colors) {
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (AVATAR_COLORS[color] ?? t[color]);
    return h_flex()
      .size(SPACE_ROW.avatar)
      .flex_none()
      .rounded(5)
      .bg(fill)
      .items_center()
      .justify_center()
      .text_size(TEXT.avatar)
      .font_bold()
      .text_color("#ffffff")
      .child([...w.name][0]?.toUpperCase() ?? "?");
  }

  compact({ w, i, g }, t, colors, ps) {
    const label = `${w.machine ?? "Local"}/${w.name}`;
    const row = h_flex()
      .id(`space-${w.id}`)
      .relative()
      .h(36)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .accessibility_label(label)
      .tooltip(label)
      .when(w.active || this.menuId === w.id, (el) => el.bg(t.selected))
      .on_mouse_down("right", (_e, cx) => this.menu(w, g, null, ps, cx))
      .hover((s) => s.bg(t.hover))
      .when(this.drag?.active && this.drag.kind === "space" && this.drag.id === w.id, (el) => el.opacity(0.5))
      .child(this.avatar(w, t, colors).size(20))
      .when(Boolean(w.status && w.status !== "idle"), (el) => el.child(
        div().absolute().right(5).bottom(5).size(6).rounded_full().bg(tone(t, w.status)),
      ))
      .when(this.drag?.kind === "space" && this.drag.over === w.id && this.drag.id !== w.id, (el) =>
        el.child(this.dropLine(i, t)),
      );
    return this.withDragging(row, w, i);
  }

  // Share avatar colors with Herdr's own space menus. Do this during data
  // synchronization, never render: setShared itself schedules a redraw.
  updateColors(sp) {
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const ids = new Set(sp.map((p) => p.id));
    const kept = Object.fromEntries(
      Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)),
    );
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = (c) => Object.values(kept).filter((v) => v === c).length;
      kept[p.id] = palette.reduce((best, c) => (uses(c) < uses(best) ? c : best));
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
  }

  collapsed() {
    return (this.width ?? findNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
  }

  render() {
    const t = theme();
    const collapsed = this.collapsed();
    return v_flex()
      .id("xmux-sidebar-root")
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(TEXT.body)
      .on_size_change((size, cx) => this.resized(size, cx))
      .child(this.header(t, collapsed))
      .child(this.body(t, collapsed));
  }

  resized(size, cx) {
    const wasCollapsed = (this.width ?? Infinity) < 160;
    this.width = size.width;
    if (wasCollapsed !== this.width < 160) cx.notify();
  }

  newSpaceButton() {
    return IconButton({
      id: "space-new",
      icon: "plus",
      label: "New space",
      iconSize: 14,
      muted: true,
      onClick: () => run("space.new"),
    });
  }

  header(t, collapsed) {
    return h_flex()
      .h(31)
      .pl(16)
      .pr(10)
      .items_center()
      .justify_between()
      .text_size(TEXT.label)
      .text_color(t.dim)
      .when(!collapsed, (el) => el.child("Spaces"))
      .child(this.newSpaceButton());
  }

  body(t, collapsed, sp = spaces(), ps = panes(), target) {
    // A new Space can receive focus before its first Git lookup finishes.
    if (target) this.shown.add(target.space);
    const rows = [...(this.above?.() ?? []), ...this.grouped(t, collapsed, sp, ps)];
    const reveal = this.revealSpace ? rows.findIndex(row => row.spaceId === this.revealSpace) : focusRow(rows, target);
    if (reveal >= 0) this.revealSpace = null;
    const revealStart = target && reveal > 0 ? rows.findIndex(row => row.spaceId === target.space) : -1;
    const list = this.scrollRows.render("spaces-list", rows, {
      x: collapsed ? 4 : 8, bottom: 14, reveal, revealStart,
    });
    watchRelease(list, () => this.drag, cx => this.cancelDrag(cx));
    return list;
  }
}
