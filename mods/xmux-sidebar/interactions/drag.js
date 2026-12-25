// A press only becomes a drag after real pointer motion. Hover transitions
// also happen on scroll, focus changes and tree reflow.
export function press(event, source) {
  return { ...source, start: event.position, active: false, target: null };
}

export function advance(drag, event) {
  if (!drag || !event.position || !drag.start) return false;
  const { x, y } = event.position;
  drag.active ||= Math.hypot(x - drag.start.x, y - drag.start.y) >= 8;
  return drag.active;
}

export function insideRow(event) {
  if (!event.bounds || !event.position) return false;
  const { x, y, width, height } = event.bounds;
  const p = event.position;
  return p.x >= x && p.x < x + width && p.y >= y && p.y < y + height;
}

// Never reuse row coordinates across events. A fold or virtual scroll can
// replace a row under the pointer without moving the pointer at all.
export function tabTarget(drag, event, space, tab, terminal) {
  if (!drag.active || drag.id === tab.id || !insideRow(event)) return null;
  const y = (event.position.y - event.bounds.y) / event.bounds.height;
  const park = Boolean(drag.parent && terminal === drag.parent && y >= 0.25 && y <= 0.75);
  if (!park && space.id !== drag.space) return null;
  return { id: tab.id, terminal, after: y > 0.5, park };
}

// Window observers can fire before row handlers. Let the row consume the
// release first, then cancel only the original, still outstanding press.
export function watchRelease(root, current, cancel) {
  return root.on_window_mouse_up("left", (_event, cx) => {
    const pending = current();
    if (pending) cx.timer.after(0, next => {
      if (current() === pending) cancel(next);
    });
  }).on_window_mouse_move((event, cx) => {
    if (!current()) return;
    if (event.pressed_button !== "left") cancel(cx);
    else advance(current(), event);
  });
}
