import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Popup } from "gpui-base";
import { closeOverlay, openOverlay, props, theme } from "herdr";
import { Icon, TEXT } from "./ui.js";

// Overlay copies share the window's JS runtime. Keep callbacks in memory, never
// in serialized props, and discard them even on outside click or Escape.
const ACTIVE = Symbol.for("xmux.sidebar.menu");
const native = new Set(["square-pen", "panel-bottom", "x", "terminal"]);
export const item = (label, icon, run, hint) => ({ label, icon, run, hint });
export const submenu = (label, icon, children) => ({ label, icon, children });
export const danger = (label, run) => ({ ...item(label, "x", run), danger: true });

export function openMenu(owner, id, groups, cx) {
  cx.stop_propagation();
  owner.cancelTabDrag?.(cx);
  owner.cancelDrag?.(cx);
  const token = String(Date.now()) + "-" + id;
  const menu = { owner, id, token, groups: groups.map(g => g.filter(Boolean)).filter(g => g.length) };
  const previous = globalThis[ACTIVE];
  if (previous && previous.owner !== owner) {
    previous.owner.menuId = null;
    previous.owner.redraw();
  }
  globalThis[ACTIVE] = menu;
  owner.menuId = id;
  cx.notify();
  openOverlay({ mod: "xmux-sidebar", kind: "popup", width: 246, height: 492,
    props: { view: "context-menu", token } });
}

export class ContextMenu {
  init(_given, cx) {
    const { overlay, token } = props();
    this.overlay = overlay;
    const menu = globalThis[ACTIVE];
    if (!menu || menu.token !== token) return;
    this.menu = menu;
    this.focus = cx.focus_handle();
    this.focus.focus();
    this.at = 0;
  }

  close() {
    if (!this.menu || globalThis[ACTIVE] !== this.menu) return;
    delete globalThis[ACTIVE];
    this.menu.owner.menuId = null;
    this.menu.owner.redraw();
  }

  back(cx) {
    this.pending = null;
    this.at = this.previous;
    this.page = this.confirmation = null;
    cx.notify();
  }

  // Allow a diagonal path across a neighbouring row into the floating panel.
  // An old timer must never reopen a submenu after a click or keyboard action.
  hover(entry, index, on, cx) {
    if (!on) {
      if (this.pending === entry) this.pending = null;
      return;
    }
    this.pending = null;
    if (this.page === entry) return;
    const select = cx => {
      this.page = entry.children ? entry : null;
      this.at = this.previous = index;
      this.childAt = -1;
      cx.notify();
    };
    if (!this.page && this.at !== index) {
      this.at = index;
      cx.notify();
    }
    if (!this.page && !entry.children) return;
    this.pending = entry;
    cx.timer.after(this.page ? 190 : 120, cx => {
      if (this.pending !== entry || this.menu !== globalThis[ACTIVE]) return;
      this.pending = null;
      select(cx);
    });
  }

  async choose(entry, index, cx) {
    if (!entry || this.busy || this.menu !== globalThis[ACTIVE]) return;
    this.pending = null;
    if (entry.children) {
      this.previous = this.at = index;
      this.page = entry;
      this.childAt = 0;
      cx.notify();
      return;
    }
    // Confirmation requires an explicit press, even when hovering a danger row.
    if (entry.confirm) {
      this.previous = index;
      this.confirmation = entry;
      this.at = 0;
      cx.notify();
      return;
    }
    this.busy = true;
    try {
      // Herdr cancels outstanding host calls when the popup closes. In
      // particular, remote launches must complete both hc and exec first.
      const result = entry.run(cx);
      if (result?.then) await result;
    } finally {
      closeOverlay(this.overlay);
    }
  }

  keyDown(e, entries, cx) {
    const list = this.page?.children ?? entries;
    const cursor = this.page ? "childAt" : "at";
    const i = this[cursor];
    if (e.key === "escape" || e.key === "left") {
      if (this.page || this.confirmation) this.back(cx);
      else closeOverlay(this.overlay);
    } else if (e.key === "enter" || e.key === "right") {
      if (i < 0 && this.page) {
        this.childAt = 0;
        cx.notify();
      } else if (e.key === "enter" || list[i]?.children) {
        cx.stop_propagation();
        return this.choose(list[i], i, cx);
      }
    } else if (e.key === "up" || e.key === "down") {
      this[cursor] = e.key === "up" ? (i <= 0 ? list.length - 1 : i - 1) : (i + 1) % list.length;
      cx.notify();
    } else return;
    this.pending = null;
    cx.stop_propagation();
  }

  row(entry, index, t, child = false) {
    const color = entry.danger ? t.blocked : t.muted;
    const graphic = native.has(entry.icon) ? svg(`mods/workspace-chrome/${entry.icon}.svg`).size(14)
      : Icon(entry.icon);
    const selected = (child ? this.childAt : this.at) === index;
    const row = h_flex().id(`menu-${child ? "child" : this.confirmation ? "confirm" : "main"}-${index}`)
      .h(29).w_full().flex_none().px(8).gap(9).items_center().rounded(6).cursor_pointer()
      .when(entry.danger, el => el.text_color(color))
      .when(selected, el => el.bg(t.selected))
      .on_hover((on, cx) => {
        if (!child) return this.hover(entry, index, on, cx);
        if (!on) return;
        this.pending = null;
        if (this.childAt !== index) { this.childAt = index; cx.notify(); }
      })
      .on_click((_event, cx) => {
        cx.stop_propagation();
        return this.choose(entry, index, cx);
      })
      .child(graphic.text_color(color))
      .child(div().flex_1().min_w(0).truncate().child(entry.label))
      .when(Boolean(entry.hint), el => el.child(div().max_w(92).truncate().text_size(TEXT.caption).text_color(t.dim).child(entry.hint)))
      .when(Boolean(entry.children), el => el.child(Icon("chevron-right", 12).text_color(t.dim)));
    if (!entry.children) return row;
    const popup = Popup.new(`submenu-${index}`, row).anchor("left_center").w_full().flex_none();
    if (this.page !== entry) return popup;
    return popup.content(v_flex().id("sidebar-submenu").w(176).p(5).rounded(7).shadow_lg()
      .border_1().border_color(t.border).bg(t.popover).text_size(TEXT.menu).text_color(t.foreground)
      .on_hover(on => { if (on) this.pending = null; })
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .children(entry.children.map((it, i) => this.row(it, i, t, true))));
  }

  render() {
    if (!this.menu) return div();
    const t = theme();
    const groups = this.confirmation ? [this.confirmation.confirm] : this.menu.groups;
    const entries = groups.flat();
    const root = v_flex().id("sidebar-popup").track_focus(this.focus)
      .w_full().max_h(492).overflow_y_scrollbar().mode("scrolling")
      .p(5).bg(t.popover).text_size(TEXT.menu).text_color(t.foreground)
      .on_key_down((e, cx) => this.keyDown(e, entries, cx));
    let index = 0;
    for (const group of groups) {
      if (index) root.child(div().h(1).flex_none().mx(6).my(4).bg(t.border));
      for (const entry of group) root.child(this.row(entry, index++, t));
    }
    return root;
  }
}
