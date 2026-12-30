# XMux

A terminal-first Herdr layout with compact tabs, split panes, and a sidebar for
Spaces and Agents across machines.

![XMux preview](preview.png)

## Features

- Scrollable tabs, a collapsible sidebar, and Ghostty Solarized Dark.
- Go to search by `machine/space`, tab title, or Agent task, with direct focus
  for individual Agents in split tabs.
- A floating quick terminal and live titles for shells, SSH, and Agent tasks.
- File browsing, diffs, staging, commits, GitHub PRs, GitLab MRs, and issues.

## Install

Requires Herdr and Node.js.

```sh
git clone https://github.com/laoshu133/herdr-xmux.git ~/works/herdr-xmux
cd ~/works/herdr-xmux
./install.sh
```

The installer links XMux into `~/.config/herdr-app` and activates its layout.
`HERDR_APP_HOME` overrides the config directory. `HERDR_BIN` sets the Herdr
executable. Run `git pull --ff-only && ./install.sh` from the checkout to update.

## Shortcuts

The installer adds these bindings under `layout:XMux` in `keys.json` and
preserves custom bindings.

| Shortcut | Action |
| --- | --- |
| `Cmd+P` | Open Go to. |
| `Alt+F` (`Option+F` on macOS) | Toggle Files. |
| `Option+Cmd+←/→/↑/↓` | Focus a split pane in that direction. |
| `Ctrl+Cmd+←/→` | Select Spaces / Agents. |
| `Ctrl+Cmd+↑/↓` | Cycle through tabs in Spaces or Agents in list order. |
| `Ctrl+Cmd+S` | Focus the first blocked or errored Agent, then the first unread completed Agent once all blockers clear. Herdr notifies you when none need attention. |
| `Cmd+T` | Open a terminal in the active directory. |
| `Cmd+D` / `Shift+Cmd+D` | Split right / down. |

Click `+` on a sidebar Space row or the tab bar to open the quick creation menu.
Shift-click the same button to open a terminal directly in that Space.
In the combined Spaces list, click a Space icon to fold its tabs and Agents.
Alt-click (Option-click on macOS) folds or expands all listed Spaces together.
Folded Spaces show a count of hidden top-level rows and an `!` if an Agent
needs attention. When focus moves to another tab or pane, the sidebar expands
its ancestors and scrolls just enough to show the row. The Spaces list keeps
the Space heading in view too when both rows fit. `Ctrl+Cmd+S` and the
status bar Agent counts also reveal an already focused Agent. Manual scrolling
and unrelated folds stay unchanged between focus changes.

Machine, Space, Agent group and child terminal folds survive a restart.
XMux checks for stale sidebar preferences once at startup after machine
layouts have loaded, preserving offline machines. Sidebar drags start after
8px of movement. Agent numbers follow each Space's current tab order, with
a pane suffix for splits (e.g. `1.2`). XMux no longer updates the legacy
`xmux-sidebar.agent-aliases` map. Scripts should use terminal addresses.

The sidebar collapses to a 48px rail. On macOS the tabs clear the window
buttons when the sidebar is collapsed or hidden.

### Right panel commands

Bind these commands under `layout:XMux` in `keys.json`. Each command opens its
panel or switches to it. Invoking it again while that panel is visible hides
the right panel, just like clicking its toolbar button again.

| Panel | Command |
| --- | --- |
| Files | `xmux-tabs.button:files` |
| Changes | `xmux-tabs.button:changes` |
| PRs | `xmux-tabs.button:prs` |
| Issues | `xmux-tabs.button:issues` |

If your macOS input method intercepts `Option+F`, open Herdr's **Settings →
Keyboard** and set **Option as Alt** to **On** (`"option_as_alt": "on"` in
`settings.json`). This makes both Option keys act as Alt in Herdr.

### Optional macOS configuration

Merge these entries into your personal `keys.json`.

```json
{
  "global": {
    "cmd-b": "layout.toggle:sidebar"
  },
  "layout:XMux": {
    "cmd-ctrl-t": "xmux-tabs.new-menu",
    "cmd-shift-t": "xmux-status.reopen-closed",
    "cmd-`": "xmux-status.quick-dialog",
    "cmd-w": "xmux-status.close-current"
  },
  "terminal": {
    "cmd-r": "send:\f"
  }
}
```

- `Cmd+B` hides or shows the sidebar. `Ctrl+Cmd+T` opens the creation menu.
- Closing the active tab returns to the most recently visited open tab in
  that Space. Closing a background tab leaves focus alone.
- `Shift+Cmd+T` restores up to 30 closed tabs, most recent first, at their
  original positions. File previews reopen the file in its Space. Terminals
  start a fresh shell in the saved directory, without restarting agents.
- `` Cmd+` `` toggles the quick terminal and keeps its shell alive when hidden.
  If a child terminal preview is open from the sidebar, the shortcut dismisses
  it first. Clicking outside that preview dismisses it too.
  `Cmd+W` closes the focused quick terminal, dismisses an open child
  terminal preview, or closes the current tab.
- `Cmd+R` sends a form feed for shell screen clearing.

Herdr focuses the quick terminal when its dialog opens and restores the
underlying pane when it closes. Set `"pane_scrollbars": false` in Herdr's
`settings.json` to hide the terminal pane scrollbar thumb.

## Add to chat

File menus insert paths. PR and Issue views insert links. Both actions add a
space on each side and leave the text in the draft.

- **Add to chat** inserts at the cursor and requires a live Agent in the
  focused pane.
- **Add to other chat** opens a picker on the current machine and selects the
  first Agent in the current Space when available. Use `↑/↓` to move,
  `←/→` or `Tab` to change columns, `Enter` in the Agent column or
  double-click an Agent to add, and `Esc` to cancel.

| Destination | Path format |
| --- | --- |
| Focused Agent or same Space | Relative to the Agent pane's working directory |
| Another Space on the same machine | Absolute path |
| Another machine | `source-machine:/absolute/path`, using the local `hostname` for a local source |

### Send a task to an Agent in the sidebar

Each space numbers tabs from 1 in tab order. Tabs with multiple terminal
panes add a pane position, such as `2.1` or `2.2`. Moving a tab updates its number.
The tooltip above the number shows the Core terminal address on the first line
and the current pane location on the second. The address is `t19m` locally or
`machine/t19m` remotely.
The pane location is `space/1` locally or `machine/space/1` remotely.
Click the number to copy the terminal ID, such as `t19m`. Alt-click
(Option-click on macOS) to copy the full address for `hc`, including the
machine name for remote terminals. Right-click an Agent in the sidebar or
the top tab bar for **Copy ID** and **Copy Address**. Hover over **Copy As**
to reveal the name, path and other available details. For split tabs, the
tab bar uses the focused Agent or the first Agent if another pane has focus.
**Open in VSCode** opens the Space folder or the Agent's working directory.
Files uses the same local `code` CLI for files and folders. XMux checks PATH,
user-local and standard install directories, including the macOS app's bundled CLI.
Remote workspaces use VS Code Remote - SSH with the machine’s configured SSH target. Relayed machines
without a direct SSH connection are unsupported.

In a child preview, click the origin text (e.g. `t294 from mi-ber/t28s`) to copy
the child's ID. Alt-click (Option-click on macOS) copies the child's full
address, such as `mi-ber/t294`.

Right-click a child for **Open as Tab**. **Show as Child** puts the running
terminal back under its parent. **Reveal in Spaces** expands and scrolls to
the owning Space. Right-click a Machine, Space or group heading for fold controls.

**Mark as Unread** puts an idle Agent in Done locally until viewed or until
a new task starts. Viewing keeps it in Done until you switch tabs. **Mark as Read**
removes it immediately. Child marks do not change the parent’s group.

```sh
hc get t19m
hc send t19m 'Your task'
```

## GitHub and GitLab

On the computer running XMux, sign in to the repository's API host with
`gh auth login --hostname HOST` or `glab auth login --hostname HOST`. XMux uses
local CLI authorization and repository access to identify the provider, even
for remote checkouts. Credentials stay with the CLI.

For SSH aliases or a different API hostname, configure PRs and the sidebar in
`${HERDR_APP_HOME:-$HOME/.config/herdr-app}/data/xmux-branch-pr/settings.json`.
Both apply settings from `mods/xmux-branch-pr/mod.json` over the built-in
defaults, then apply the local settings. Optional `tools.github` and
`tools.gitlab` entries override CLI paths.

```json
{
  "hosts": [
    { "remote": "git-company", "kind": "gitlab", "host": "code.example.com" }
  ]
}
```

Cache lifetimes are 10 minutes for CLI availability and provider detection,
1 minute for authorization, and 5 minutes for checkout discovery. PR and issue
lists cache for 60 seconds and details for 30 seconds. Use **Refresh** after
changing accounts or permissions.

## Local diagnostics

Run `node scripts/diagnostics.mjs` from the checkout to read XMux events in
time order as JSON Lines. It honors `HERDR_APP_HOME`. No output means there
are no recorded events. Review paths, branch names and error summaries
before sharing the output.

The sidebar records PR/MR refresh failures and recoveries. Git root and
status reads report once per shared operation, so the mod that records
recovery can differ from the one that recorded failure. Each local store
keeps at most 100 events and 64 KiB of UTF-8 JSON under `xmux.diagnostics.v1`.
Writes discard events older than seven days. The first operation after
startup or a day without a sweep also checks for expired events. Inactive
stores are cleaned on next use.

Identical failures write at most once per minute. All mods in a runtime
share a rolling limit of ten diagnostic writes per minute. Excess events
are counted in memory and reported as `suppressedBefore` on the next
recorded event. Counts and recovery tracking use the last 100 active
failures in memory and reset on restart. Persisted history survives.

For new operations, register the consumer in `scripts/sync-common.mjs` and
call `recordResult(operation, place, started, error, stage)` from the owner
of the operation on both success and failure. Use a stable operation name,
a start time in milliseconds and a short safe error. Keep arguments, API
payloads and credentials out of logs. Cache hits need no instrumentation.

## Shared mod code

Herdr confines each mod's imports to its own directory, including imports
through symlinks. XMux keeps shared source in `lib/xmux/` and generates
`mods/xmux-*/shared/` copies for the mods that use it. Each mod imports its
own copy. The shared title rules in `lib/xmux/tab-title.js` use the current
terminal program to derive automatic titles. When an Agent exits and the
shell resumes, the title follows the shell.

Edit the source in `lib/xmux/`. When adding a shared module or a new consumer,
register it in the `targets` map. Run the commands below and commit both the
source and the generated copies. The installer also runs the consistency check.
[Sync script](scripts/sync-common.mjs)

```sh
node scripts/sync-common.mjs
node scripts/sync-common.mjs --check
```

[Layout and development](RECIPE.md) · [Apache License 2.0](LICENSE)
