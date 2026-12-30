import { div } from "gpui-kit";
import { Popup, v_flex } from "gpui-base";
import { TEXT } from "./ui.js";

function hintBody(t) {
  return v_flex().px(9).py(6).gap(2).rounded(6).border_1().border_color(t.border).bg(t.popover);
}

export function locationHint(address, location, detail, t) {
  return hintBody(t)
    .child(div().text_size(TEXT.small).text_color(t.foreground).child(address))
    .child(div().text_size(TEXT.small).text_color(t.foreground).child(location))
    .child(div().text_size(TEXT.caption).text_color(t.muted).child(detail));
}

// Each view owns its timers so a preview cannot dismiss a sidebar hint.
class CopyHint {
  hover(address, hovered, cx) {
    if (!hovered) {
      if (this.hovered === address) this.hovered = null;
      if (this.pending?.address === address) this.pending = null;
      if (this.hint?.address === address && this.hint.state !== "copied") {
        this.hint = null;
        cx.notify();
      }
      return;
    }
    if (this.hovered === address) return;
    this.hovered = address;
    if (this.hint?.address === address && this.hint.state === "copied") return;
    const hint = this.pending = { address, state: "pending" };
    cx.timer.after(450, (cx) => {
      if (this.pending !== hint) return;
      this.pending = null;
      hint.state = "open";
      this.hint = hint;
      cx.notify();
    });
  }

  copy(address, event, cx) {
    const full = event?.modifiers?.alt;
    const value = full ? address : address.split("/").pop();
    cx.write_to_clipboard(value);
    this.pending = null;
    const hint = { address, state: "copied", label: full ? "Address copied" : "ID copied" };
    this.hint = hint;
    cx.notify();
    cx.timer.after(2000, (cx) => {
      if (this.hint !== hint) return;
      this.hint = null;
      cx.notify();
    });
  }
}

export function terminalCopy(owner, trigger, address, location, t) {
  const state = owner.terminalCopyHint ??= new CopyHint();
  trigger.text_color(t.dim)
    .hover(s => s.text_color(t.foreground))
    .cursor_copy()
    .accessibility_label(`${location} · Copy ID · Alt-click to copy address ${address}`)
    .on_hover((hovered, cx) => state.hover(address, hovered, cx))
    .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
    .on_click((event, cx) => {
      cx.stop_propagation();
      state.copy(address, event, cx);
    });
  const popup = Popup.new(`ag-location-${address}`, trigger).anchor("bottom_left");
  if (state.hint?.address !== address) return popup;
  if (state.hint.state === "copied") {
    return popup.content(hintBody(t).child(div().text_size(TEXT.small).text_color(t.foreground).child(state.hint.label)));
  }
  return popup.content(locationHint(address, location, "Click to copy ID · Alt-click to copy address", t));
}
