// Generated from lib/xmux/tab-menu.js. Run node scripts/sync-common.mjs.
import { openOverlay } from "herdr";

// Keep pin, read and fold state in the live sidebar. The two mods share the
// window runtime, and an outgoing layout must not unregister its replacement.
const HANDLER = Symbol.for("xmux.sidebar.tab-menu");

export function registerTabMenu(handler) {
  globalThis[HANDLER] = handler;
  return () => {
    if (globalThis[HANDLER] === handler) delete globalThis[HANDLER];
  };
}

export function openTabMenu(space, tab, lead, cx) {
  cx.stop_propagation();
  if (globalThis[HANDLER]?.(space.id, tab.id, lead?.pane, cx)) return;
  openOverlay({ mod: "menu", kind: "popup", width: 200,
    props: { tab: "tab", target: { id: tab.id, space: space.id } } });
}
