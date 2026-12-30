// Generated from lib/xmux/scroll-rows.js. Run node scripts/sync-common.mjs.
// Window a normal GPUI scroll area so rows can keep their own input handlers.
import { div } from "gpui-kit";
import { ScrollHandle, Scrollbar, v_flex } from "gpui-base";

const OVERSCAN = 240;
const MARGIN = 80;

export class ScrollRows {
  constructor() {
    this.handle = ScrollHandle.new();
    this.offset = 0;
    this.height = 400;
    this.windowBefore = 0;
    this.windowAfter = 0;
    this.total = 0;
    this.top = 0;
    this.observedOffset = 0;
  }

  needsRender(offset, height) {
    if (height !== this.height) return true;
    const minVisible = Math.max(0, offset - this.top);
    const maxVisible = offset + height - this.top;
    if (this.windowBefore > 0 && minVisible < this.windowBefore + MARGIN) return true;
    if (this.windowAfter < this.total && maxVisible > this.windowAfter - MARGIN) return true;
    return false;
  }

  sync(cx) {
    const height = this.handle.viewport_size?.().height || this.height;
    const offset = this.handle.offset?.().y ?? this.offset;
    this.observedOffset = offset;
    if (!this.needsRender(offset, height)) return;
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

  observeDrag(cx) {
    const offset = this.handle.offset?.().y;
    if (typeof offset !== "number" || offset === this.observedOffset) return;
    this.observedOffset = offset;
    this.afterScroll(cx);
  }

  render(id, rows, { x = 0, top = 0, bottom = 0, reveal = -1, revealStart = -1 } = {}) {
    const liveHeight = this.handle.viewport_size?.().height;
    const liveOffset = this.handle.offset?.().y;
    if (liveHeight) this.height = liveHeight;
    if (typeof liveOffset === "number") this.offset = this.observedOffset = liveOffset;

    const total = rows.reduce((sum, row) => sum + row.height, 0);
    // Include an offscreen reveal target in this frame's virtual window.
    // The leading spacer occupies child zero even when its height is zero.
    let target = rows[reveal];
    let requested = this.offset;
    if (target) {
      const y = rows.slice(0, reveal).reduce((sum, row) => sum + row.height, top);
      const end = y + target.height;
      let start = y;
      // GPUI reveals one child. When the range fits, reveal its first row
      // on upward scrolls and its last row on downward scrolls.
      if (revealStart >= 0 && revealStart < reveal) {
        const first = rows.slice(0, revealStart).reduce((sum, row) => sum + row.height, top);
        if (first < this.offset && end - first <= this.height) {
          start = first;
          target = rows[revealStart];
        }
      }
      requested = Math.max(end - this.height, Math.min(start, this.offset));
    }
    const offset = Math.min(Math.max(0, requested), Math.max(0, total + top + bottom - this.height));
    const before = Math.max(0, offset - top - OVERSCAN);
    const after = Math.min(total, offset + this.height - top + OVERSCAN);
    this.total = total;
    this.top = top;
    this.windowBefore = before;
    this.windowAfter = after;

    const visible = [];
    let first = null;
    let last = 0;
    let y = 0;
    for (const row of rows) {
      const end = y + row.height;
      if (end > before && y < after) {
        first ??= y;
        last = end;
        if (row === target) this.handle.scroll_to_item(visible.length + 1);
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
    return v_flex().id(`${id}-frame`).relative().flex_1().min_h(0)
      .on_window_mouse_move((event, cx) => {
        if (event.pressed_button === "left") this.observeDrag(cx);
      })
      .on_window_mouse_up("left", (_event, cx) => this.observeDrag(cx))
      .child(list).child(Scrollbar.vertical(id).mode("scrolling").absolute().inset_0());
  }
}
