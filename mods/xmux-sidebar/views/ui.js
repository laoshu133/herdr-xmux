// The design kit: Herdr's own conventions, measured from its shipped mods, as
// tokens and small components. UI only: values in, callbacks out, no Git or
// Herdr commands. Components return ordinary elements, so callers can chain.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Popover } from "gpui-base";
import { theme } from "herdr";

// Plain px: Herdr scales a mod's sizes by zoom itself.
export const TEXT = {
  badge: 10,
  avatar: 10.5,
  caption: 11,
  label: 11.5,
  small: 12,
  menu: 12.8,
  body: 13,
};
const RADIUS = { small: 4, control: 6, row: 7 };
export const SIZE = { menu: 31, row: 28, icon: 26, iconSmall: 20 };
export const SPACE_ROW = { height: 30, padding: 8, gap: 9, avatar: 18 };

export const Icon = (name, size = 14) =>
  svg(`mods/xmux-sidebar/icons/${name}.svg`).size(size).flex_none();

export function Badge(text, t = theme()) {
  return div()
    .flex_none()
    .px(5)
    .py(1)
    .rounded(RADIUS.small)
    .border_1()
    .border_color(t.border)
    .text_size(TEXT.badge)
    .text_color(t.muted)
    .child(String(text));
}

export function IconButton({ id, icon, label, onClick, iconSize = 15, muted = false }) {
  const t = theme();
  return div()
    .id(id)
    .size(SIZE.icon)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(RADIUS.control)
    .text_color(muted ? t.dim : t.foreground)
    .cursor_pointer()
    .accessibility_label(label)
    .tooltip(label)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .when(Boolean(onClick), (el) =>
      el.on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      }),
    )
    .child(Icon(icon, iconSize));
}

export function SectionHeader(id, t, icon, collapsed = false) {
  return h_flex()
    .id(id)
    .h(26)
    .flex_none()
    .px(collapsed ? 2 : 8)
    .gap(7)
    .items_center()
    .text_size(TEXT.caption)
    .text_color(t.dim)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .child(icon);
}

export function SectionChevron(folded) {
  return Icon(folded ? "chevron-right" : "chevron-down", 11);
}

export function SpaceRow(id, height = SPACE_ROW.height) {
  return v_flex()
    .id(id)
    .relative()
    .h(height)
    .flex_none()
    .px(SPACE_ROW.padding)
    .justify_center()
    .rounded(8)
    .cursor_pointer();
}

export function SpaceRowContents() {
  return h_flex().gap(SPACE_ROW.gap).items_center();
}

export function GroupHeader({
  id,
  label,
  count,
  icon,
  labelColor,
  folded = false,
  action,
  onClick,
}) {
  const t = theme();
  const contents = SpaceRowContents()
    .child(h_flex().size(SPACE_ROW.avatar).flex_none().items_center().justify_center().child(icon))
    .child(div().min_w(0).truncate().tooltip(label).text_color(labelColor ?? t.muted).child(label))
    .child(Badge(count, t))
    .child(div().flex_1())
    .when(Boolean(action), (el) => el.child(action))
    .child(SectionChevron(folded).text_color(t.dim));
  return SpaceRow(id)
    .text_size(TEXT.caption)
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => onClick(cx))
    .child(contents);
}

const RAIL_WIDTH = 24;
const RAIL_LINE_X = 15.5;
export const RAIL_CENTER_FROM_ROW = RAIL_LINE_X + 0.5 - RAIL_WIDTH;

// The line on a nested row turns toward its title.
export function Rail(kind, t, mid = 15, { width = RAIL_WIDTH, left = RAIL_LINE_X } = {}) {
  return div()
    .relative()
    .w(width)
    .flex_none()
    .self_stretch()
    .when(kind === "├" || kind === "└", (el) =>
      el.child(div().absolute().left(left).top(0).h(mid).w(7)
        .border_l(1).border_b(1).border_color(t.input).rounded_bl(6)),
    );
}

export function SpaceTreeRows(branches, t, before = [], continues = false) {
  const nest = (lines, row) => ({
    ...row,
    render: () => h_flex().flex_none().children(lines.map((line) => Rail(line, t)))
      .child(row.render().flex_1().min_w(0)),
  });
  return branches.flatMap(([row, ...subs], index) => {
    const last = index === branches.length - 1 && !continues;
    return [
      nest([...before, last ? "└" : "├"], row),
      ...subs.map(sub => nest([...before, last ? "" : "│"], sub)),
    ];
  });
}

// A popup anchored to its trigger.
export function Menu({ id, open, onOpenChange, focus, trigger, children, width = 220 }) {
  const t = theme();
  const body = v_flex()
    .id(`${id}-body`)
    .w(width)
    .p(5)
    .gap(1)
    .rounded(RADIUS.row)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .text_color(t.foreground)
    .track_focus(focus)
    .on_key_down((event, cx) => {
      if (event.key !== "escape") return;
      cx.stop_propagation();
      onOpenChange(false, cx);
    })
    .children(children);
  return Popover.new(id)
    .open(open)
    .anchor("top_right")
    .track_focus(focus)
    .on_open_change((value, cx) => onOpenChange(value, cx))
    .trigger(trigger)
    .when(open, (el) => el.content(body));
}

export function MenuLabel(text) {
  const t = theme();
  return div()
    .px(8)
    .pt(6)
    .pb(3)
    .text_size(TEXT.caption)
    .font_medium()
    .text_color(t.dim)
    .child(text);
}

export function MenuOption({ id, icon, label, selected, onClick }) {
  const t = theme();
  return h_flex()
    .id(id)
    .h(SIZE.menu)
    .flex_none()
    .px(8)
    .gap(9)
    .items_center()
    .rounded(RADIUS.row)
    .cursor_pointer()
    .text_size(TEXT.menu)
    .role("menu_item_radio")
    .aria_selected(Boolean(selected))
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => onClick(cx))
    .child(Icon(icon, 14).text_color(t.muted))
    .child(div().flex_1().child(label))
    .when(selected, (el) => el.child(Icon("check", 14)));
}
