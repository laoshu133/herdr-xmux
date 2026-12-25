# XMux layout and development

| Path | Contents |
| --- | --- |
| `layouts/XMux.json` | 36px tabs, 268px sidebar (48px collapsed), 368px right panel, and 28px status bar. |
| `themes/ghostty-solarized-dark.json` | App and terminal theme. |
| `mods/xmux-*` | XMux navigation, terminals, and repository panels. |
| `lib/xmux/` | Shared source for the mods. |

Run `node scripts/sync-common.mjs` after editing `lib/xmux/` and commit the
generated `mods/*/shared/` copies. Herdr's local `gpui-kit.d.ts` files are
Git-ignored.

```sh
node scripts/sync-common.mjs --check
node --test tests/*.test.mjs
for mod in mods/xmux-*; do herdr-app check "$mod/main.js"; done
```

Use `openInVsCode` from the mod’s `shared/vscode.js` to open a folder with
`{ root, on }` or a file with `{ root, path, on }`. Omit `on` for local paths.
For a remote path, pass the Herdr machine name. The helper resolves the SSH
target and rejects on failure. Run it from a view that stays alive until it
finishes, and display errors in the calling view.

For a symlink installation, `touch -h ~/.config/herdr-app/mods/xmux-*` triggers
mod reload. Use the matching path if `HERDR_APP_HOME` is set.

[Install](README.md#install) · [Shortcuts](README.md#shortcuts) · [Hosting setup](README.md#github-and-gitlab)
