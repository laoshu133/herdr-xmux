// The sidebar folder tree.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, shared, spaces, theme } from "herdr";
import { fileMenuTarget, showFileMenu } from "../shared/file-menu.js";
import { baseName, holdsChange, TOTAL_ROWS } from "../files/model.js";
import { viewerEntries } from "../actions/open.js";
import { VSCODE_BUNDLE } from "../shared/vscode.js";
import { foundEditors } from "../actions/outside.js";
import { TEXT, Badge, Chevron, FileIcon, Icon, markColor, IconButton, Message, Panel, PanelHeader, StatusLetter } from "./ui.js";

const INDENT = 14;
const FOLDER_LABEL = 28;

// The folder on show, short enough to leave the refresh button room.
const folderLabel = (root) => {
  const name = root ? baseName(root) : "";
  if (!name) return null;
  return name.length > FOLDER_LABEL ? `${name.slice(0, FOLDER_LABEL)}…` : name;
};

export const treeMethods = {
  // What a menu or an agent needs to know about a row, all of it plain data: it crosses to
  // the menu's own copy of this mod.
  targetOf(relative, dir) {
    const path = `${this.root}/${relative}`;
    const change = this.marks[path];
    return fileMenuTarget({ path, root: this.root, on: this.on }, {
      top: this.top,
      dir,
      changed: Boolean(change),
      staged: Boolean(change?.staged),
    });
  },

  showRowMenu(target) {
    showFileMenu(target);
  },

  fileOf(relative) {
    return { path: `${this.root}/${relative}`, root: this.root, on: this.on ?? null };
  },

  // Open elsewhere is still just a file row. Only the file shown by the active tab is selected;
  // focusing this sidebar does not clear it, but changing the tab or space does.
  activeFilePath() {
    const space = spaces().find((s) => s.active);
    const tab = space?.tabs.find((t) => t.active)?.id;
    if (!space || !tab || !panes().some((p) => p.tab === tab && p.mod === "xmux-files")) return null;
    return Object.values(viewerEntries()).find(
      (v) => v.space === space.id && v.tab === tab && (v.file?.on ?? null) === (this.on ?? null),
    )?.file?.path ?? null;
  },

  clickFile(relative, event, cx) {
    const file = this.fileOf(relative);
    this.openFile(file, cx);
  },

  row(relative, name, dir, depth, t, activeFile) {
    const path = `${this.root}/${relative}`;
    const open = this.folders.has(relative);
    const change = this.marks[path];
    const color = dir ? (holdsChange(this.marks, path) ? t.ansi3 : null) : markColor(change?.mark, t);
    const selected = !dir && path === activeFile;
    return h_flex()
      .id(`files-row-${relative}`)
      .h(26)
      .flex_none()
      .pl(8 + depth * INDENT)
      .pr(8)
      .gap(6)
      .min_w(0)
      .items_center()
      .rounded(7)
      .text_size(TEXT.small)
      .cursor_pointer()
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((event, cx) => {
        if (!dir) this.clickFile(relative, event, cx);
        else if (event?.click_count !== 2) this.toggleFolder(relative, cx);
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.showRowMenu(this.targetOf(relative, dir));
      })
      .child(dir ? Chevron(open) : div().w(14).flex_none())
      .child(FileIcon({ icons: this.fileIcons, path, dir, open, color: t.muted, t }))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .when(Boolean(color), (el) => el.text_color(color))
          .child(name),
      )
      .when(Boolean(change), (el) => el.child(StatusLetter(change.mark)))
      .when(dir && holdsChange(this.marks, path), (el) =>
        el.child(div().size(6).flex_none().rounded(3).bg(t.ansi3)),
      );
  },

  treeRows(prefix, depth, out) {
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL_ROWS) return;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      out.push({ relative, name: entry.name, dir: entry.dir, depth });
      if (entry.dir && this.folders.has(relative)) this.treeRows(relative, depth + 1, out);
    }
  },

  // The whole folder on show, locally or through VS Code Remote-SSH.
  folderMenu(t) {
    const FINDER = "finder";
    const remote = Boolean(this.on);
    const editors = remote
      ? foundEditors().filter((e) => e.bundle === VSCODE_BUNDLE)
      : foundEditors();
    return this.chooser({
      id: "files-folder",
      accessibilityLabel: "Open this folder",
      width: 200,
      trigger: div()
        .id("files-folder-trigger")
        .size(26)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .text_color(t.dim)
        .cursor_pointer()
        .accessibility_label("Open this folder")
        .tooltip("Open this folder")
        .hover((el) => el.bg(t.hover).text_color(t.foreground))
        .child(Icon("folder", 15)),
      choices: [
        ...editors.map((e) => ({ id: e.bundle, label: `Open in ${e.name}` })),
        ...(!remote ? [{ id: FINDER, label: "Open in Finder" }] : []),
      ],
      onChoose: (id) => {
        if (id === FINDER) this.openWithDefault(this.root);
        else if (id === VSCODE_BUNDLE) this.openInVsCode({ root: this.root, on: this.on });
        else this.openInEditor(editors.find((e) => e.bundle === id), this.root);
      },
    });
  },

  sidebarView() {
    const t = theme();
    const failure = this.error ?? this.treeError ?? shared("xmux-files.error");
    const root = Panel({ id: "xmux-files" }).child(
      PanelHeader()
        .child(
          h_flex()
            .id("files-title")
            .flex_1()
            .min_w(0)
            .gap(6)
            .items_center()
            .child(div().flex_none().font_medium().child("Files"))
            .when(Boolean(folderLabel(this.root)), (el) => el.child(Badge(folderLabel(this.root)))),
        )
        .when(Boolean(this.root), (el) => el.child(this.folderMenu(t)))
        .child(
          IconButton({
            id: "files-refresh",
            icon: "refresh",
            label: "Refresh",
            spinning: Boolean(this.loading),
            onClick: (cx) => this.refresh(cx),
          }),
        ),
    );
    if (failure) root.child(Message(failure, true));
    const rows = [];
    if (this.root) this.treeRows("", 0, rows);
    const id = "files-list";
    if (rows.length) {
      const activeFile = this.activeFilePath();
      root.child(this.scrollRows.render(id, rows.map(({ relative, name, dir, depth }) => ({
        height: 26, render: () => this.row(relative, name, dir, depth, t, activeFile),
      })), { x: 6, top: 6, bottom: 6 }));
    } else if (!this.root || !this.loading) {
      root.child(Message(this.root ? "This folder is empty." : "Select a space to see its files."));
    }
    if (rows.length >= TOTAL_ROWS) root.child(Message(`Showing the first ${TOTAL_ROWS} rows.`));
    return root;
  },
};

