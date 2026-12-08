// Generated from lib/xmux/scroll-rows.js. Run node scripts/sync-common.mjs.
// Window a normal GPUI scroll area so rows can keep their own input handlers.
import { div } from "gpui-kit";
import { ScrollHandle, Scrollbar, v_flex } from "gpui-base";

export class ScrollRows {
  constructor() {
    this.handle = ScrollHandle.new();
    this.offset = 0;
    this.height = 400;
    this.dragging = false;
    this.hovered = false;
  }

  sync(cx) {
    const height = this.handle.viewport_size().height || this.height;
    const offset = this.handle.offset().y;
    if (this.height === height && this.offset === offset) return;
    this.height = height;
    this.offset = offset;
    cx.notify();
  }

  afterScroll(cx) {
    if (this.queued) return;
    this.queued = true;
    cx.timer.after(0, (cx) => {
      this.queued = false;
      this.sync(cx);
    });
  }

  render(id, rows, { x = 0, top = 0, bottom = 0 } = {}) {
    const overscan = 54;
    const total = rows.reduce((sum, row) => sum + row.height, 0);
    const offset = this.offset = Math.min(this.offset, Math.max(0, total + top + bottom - this.height));
    const before = Math.max(0, offset - top - overscan);
    const after = offset + this.height - top + overscan;
    const visible = [];
    let first = null;
    let last = 0;
    let y = 0;
    for (const row of rows) {
      const end = y + row.height;
      if (end > before && y < after) {
        first ??= y;
        last = end;
        visible.push(row.render());
      }
      y = end;
    }
    const list = v_flex().id(id).size_full().min_h(0)
      .overflow_y_scroll().track_scroll(this.handle).px(x).pt(top).pb(bottom)
      .on_scroll_wheel((_event, cx) => this.afterScroll(cx))
      .on_size_change((_size, cx) => this.afterScroll(cx))
      .child(div().h(first ?? y).flex_none())
      .children(visible)
      .child(div().h(y - (first === null ? y : last)).flex_none());
    return v_flex().relative().flex_1().min_h(0)
      .on_hover((hovered) => { this.hovered = hovered; })
      .on_mouse_down("left", () => { this.dragging = true; })
      .on_window_mouse_move((event, cx) => {
        if (event.pressed_button !== "left" || (!this.dragging && !this.hovered)) return;
        this.dragging = true;
        this.afterScroll(cx);
      })
      .on_window_mouse_up("left", (_event, cx) => {
        if (!this.dragging) return;
        this.dragging = false;
        this.afterScroll(cx);
      })
      .child(list).child(Scrollbar.vertical(id).mode("scrolling").absolute().inset_0());
  }
}
