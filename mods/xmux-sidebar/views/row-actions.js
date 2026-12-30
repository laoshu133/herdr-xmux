import { exec, notify, openOverlay, panes, run, terminals, window } from "herdr";
import { openInVsCode } from "../shared/vscode.js";
import { newTabClick } from "../shared/new-terminal.js";
import { keepChildTerminal, keepDestination } from "./child-preview.js";
import { item, submenu, danger } from "./context-menu.js";

function copy(label, value, hint) {
  return value && item(label, "copy", cx => cx.write_to_clipboard(value), hint);
}

export function copyActions(address, name, path, location, space, branch) {
  const id = address.split("/").pop();
  const more = [copy("Name", name), copy("Path", path), copy("Agent Path", location),
    copy("Space Name", space), copy("Branch", branch)].filter(Boolean);
  return [copy("Copy ID", id, id), copy("Copy Address", address, address),
    more.length && submenu("Copy As", "copy", more)];
}

function readAction(owner, address, status, turn) {
  if (status !== "idle" && status !== "done") return null;
  const unread = status === "idle";
  return item(unread ? "Mark as Unread" : "Mark as Read", unread ? "mail" : "check",
    () => owner.mark([{ address, turn }], unread));
}

function canPark(address, parent) {
  const all = terminals();
  const child = all.find(t => t.address === address && t.state === "live");
  return child?.parent === parent && all.some(t => t.address === parent && t.state === "live") &&
    panes().some(p => p.terminal === address);
}

function openCodeAction(space, root) {
  if (!space || !root) return null;
  return item("Open in VSCode", "terminal", async () => {
    try {
      await openInVsCode({ root, on: space.machine });
    } catch (error) {
      notify({ title: "Could not open folder", body: String(error), level: "error" });
    }
  });
}

export function agentActions(owner, a, view, name, location) {
  const { address, tab, pane } = a;
  const term = view.byAddress.get(address);
  const parent = term?.parent;
  const ps = view.panesByTab.get(tab) ?? [];
  const target = ps.find(p => p.pane === pane && p.terminal === address);
  const pinned = owner.pins.includes(address);
  const folded = owner.agentsFolded.has(address);
  const space = view.spaceByID.get(a.space);
  return [
    [item(pinned ? "Unpin" : "Pin to Top", pinned ? "pin-off" : "pin", () => owner.togglePin(address)),
      readAction(owner, address, a.status, term?.turn),
      view.trees.get(address)?.length && item(folded ? "Expand Children" : "Collapse Children",
        folded ? "chevron-right" : "chevron-down", () => owner.agentsFolded.toggle(address))],
    target ? [item("Rename Tab…", "square-pen", () => run("tab.rename", { id: tab })),
      ...["right", "down"].map(direction => item(direction === "right" ? "Split Right" : "Split Down",
        direction === "right" ? "panel-right" : "panel-bottom", () => run("pane.split", { pane, direction })))] : [],
    [openCodeAction(space, target?.cwd ?? term?.cwd ?? space?.folder),
      view.reveal && space && item("Reveal in Spaces", "layers", () => view.reveal(space)),
      parent && canPark(address, parent) && item("Show as Child", "branch", () => {
        if (canPark(address, parent)) run("terminal.park", { terminal: address });
      })],
    copyActions(address, name, target?.cwd ?? term?.cwd, location, a.space_name, target?.branch),
    target ? [ps.length > 1 && danger("Close Pane", () => run("pane.close", { pane })),
      danger("Close Tab", () => run("tab.close", { id: tab }))] : [],
  ];
}

export function childActions(owner, k, status, name, parent) {
  const { address, parent: parentAddress, turn } = k;
  const liveChild = () => !panes().some(p => p.terminal === address) &&
    terminals().some(t => t.address === address && t.state === "live" && t.parent === parentAddress && t.turn === turn);
  const preview = () => { if (liveChild()) owner.previewChild(address); };
  return [
    [item("Preview", "monitor", preview),
      keepDestination(address) && item("Open as Tab", "terminal", () => {
        const destination = keepDestination(address);
        if (destination && liveChild()) keepChildTerminal(address, destination);
      }),
      readAction(owner, address, status, turn)],
    copyActions(address, name, k.cwd, null, parent?.space_name, k.branch),
    [{ label: "Terminate Agent…", icon: "x", danger: true, confirm: [
      item("Cancel", "chevron-right", () => {}),
      danger("Terminate " + address, () => {
        if (liveChild()) run("terminal.kill", { terminal: address });
      }),
    ] }],
  ];
}

export function foldActions(folds, id, ids, noun) {
  const folded = folds.has(id);
  return [item((folded ? "Expand " : "Collapse ") + noun, folded ? "chevron-right" : "chevron-down",
    () => folds.set([id], !folded)),
    item("Collapse All " + noun + "s", "layers", () => folds.set(ids, true)),
    item("Expand All " + noun + "s", "layers", () => folds.set(ids, false))];
}

export function groupActions(owner, group, view) {
  const targets = group.members?.map(({ address }) => ({ address, turn: view.byAddress.get(address)?.turn }));
  return [foldActions(owner.groupsFolded, group.id, view.groups.map(g => g.id), "Group"),
    [group.id === "pinned" && item("Unpin All", "pin-off", () => owner.setPins([])),
      group.status === "done" && item("Mark All as Read", "check", () => {
        owner.mark(targets, false);
      })]];
}

export function machineActions(owner, machine, connected) {
  return [[connected && item("New Space…", "plus", () => run("space.new", { machine: machine ?? "" }))],
    foldActions(owner.folded, machine, owner.visibleMachines, "Machine"),
    [copy("Copy Machine Name", machine)]];
}

export function spaceActions(space, git, path, fold) {
  const id = space.id;
  const worktree = (label, action) => item(label, "git-branch", () => openOverlay({
    mod: "worktree", kind: "dialog", width: action === "open" ? 560 : 440, height: action === "open" ? 480 : 260,
    props: { space: id, action },
  }));
  const canOpen = path && window()?.platform === "macos";
  const reveal = async () => {
    try {
      const result = await exec("open", ["-R", path], {});
      if (result.code !== 0) throw new Error(result.stderr);
    } catch (error) {
      notify({ title: "Could not open folder", body: String(error), level: "error" });
    }
  };
  return [
    [item("New Tab…", "plus", () => newTabClick(space)),
      git && worktree("New Worktree…", "new"), git && worktree("Open Worktree…", "open")],
    [item("Rename Space…", "square-pen", () => run("space.rename", { id })),
      ...(fold ? foldActions(fold.folds, id, fold.ids, "Space") : [])],
    [copy("Copy Path", path), canOpen && !space.machine && item("Reveal in Finder", "search", reveal),
      openCodeAction(space, path)],
    [git?.linked && worktree("Remove Worktree…", "remove"),
      danger("Close Space", () => run("space.close", { id }))],
  ];
}
