// Generated from lib/xmux/new-terminal.js. Run node scripts/sync-common.mjs.
import { openOverlay } from "herdr";
import { openTerminalTab } from "./context.js";

export const NEW_TAB_HINT = "Open new tab menu · Shift-click for a terminal";

export function newTabClick(space, event) {
  if (event?.modifiers?.shift) return openTerminalTab(space);
  openOverlay({
    mod: "xmux-new-menu",
    kind: "popup",
    width: 250,
    height: 512,
    props: { space: space?.id },
  });
}
