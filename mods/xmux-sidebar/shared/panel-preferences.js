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
  const current = spaces();
  const space = current.find((entry) => entry.active);
  if (!space) return;
  const preferences = shared(KEY) ?? {};
  const id = key(root, space, container, stack);
  if (preferences[id] === panel) return;
  const spaceIds = new Set(current.map((entry) => entry.id));
  const onlineMachines = new Set(
    current.map((entry) => entry.machine ?? (entry.id.includes("/") ? entry.id.split("/")[0] : null)).filter(Boolean),
  );
  const kept = Object.fromEntries(Object.entries(preferences).filter(([name]) => {
    try {
      const spaceId = JSON.parse(name)[3];
      if (typeof spaceId !== "string") return false;
      if (spaceIds.has(spaceId)) return true;
      const slash = spaceId.indexOf("/");
      return slash > 0 && !onlineMachines.has(spaceId.slice(0, slash));
    } catch {
      return false;
    }
  }));
  setShared(KEY, { ...kept, [id]: panel });
}
