// Generated from lib/xmux/panel-preferences.js. Run node scripts/sync-common.mjs.
import { setShared, shared, spaces } from "herdr";

// Earlier versions observed the whole layout and saved its defaults as choices.
const KEY = "xmux.explicit-panels.v1";

function key(root, space, container, stack) {
  return JSON.stringify([shared("layout") ?? root?.id, container, stack, space.id]);
}

export function panelPreference(root, space, container, stack) {
  return (shared(KEY) ?? {})[key(root, space, container, stack)];
}

export function rememberPanel(root, container, stack, panel) {
  const space = spaces().find((entry) => entry.active);
  if (!space) return;
  const preferences = shared(KEY) ?? {};
  const id = key(root, space, container, stack);
  if (preferences[id] !== panel) setShared(KEY, { ...preferences, [id]: panel });
}
