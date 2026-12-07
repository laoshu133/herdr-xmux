import { layout, run, shared, spaces } from "herdr";
import { panelPreference } from "../shared/panel-preferences.js";
import { find } from "../actions/engine.js";

export const panelMemoryMethods = {
  queuePanelSync(root, space, cx) {
    const memory = this.config().rememberPanels;
    if (!memory || !space) return;
    const layoutID = shared("layout") ?? root?.id;
    const key = JSON.stringify([layoutID, memory.container, memory.stack, space.id]);
    if (key === this.panelSpace) return;
    this.panelSpace = key;
    this.panelTimer?.cancel();
    this.panelTimer = cx.timer.after(0, () => {
      this.panelTimer = null;
      const current = spaces().find((entry) => entry.active);
      const shown = layout();
      if (current?.id !== space.id || (shared("layout") ?? shown?.id) !== layoutID) return;
      const panel = find(shown, memory.container);
      const stack = find(shown, memory.stack);
      if (!panel || !stack) return;
      const want = panelPreference(shown, current, memory.container, memory.stack);
      if (want === null && !panel.hidden) run("layout.hide", { id: memory.container });
      if (!stack.children?.some((child) => child.id === want)) return;
      if (stack.active !== want) run("layout.select", { stack: memory.stack, child: want });
      if (panel.hidden) run("layout.show", { id: memory.container });
    });
  },
};
