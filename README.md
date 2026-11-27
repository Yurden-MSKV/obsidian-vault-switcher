# Cross Vault Switcher

Desktop-only Obsidian plugin for switching between registered vaults:

- **Left-click** a vault in the built-in Vault profile menu to load it in the current window.
- **Ctrl+left-click** (or **Cmd+click** on macOS) to open the vault in another window and keep the current window open.
- The command **Switch vault in this window** always switches the current window.

The plugin is based on [Same Window Vault Switcher](https://github.com/jonasflint/same-window-vault-switcher) by Jonas Flint and retains its MIT license. The in-place swap uses undocumented Obsidian/Electron internals and may need updates if Obsidian changes those internals.

## Build

Requires Node.js and npm:

```sh
npm install
npm run build
```

Copy `main.js`, `manifest.json`, and `styles.css` (if present) into:

```text
<vault>/.obsidian/plugins/cross-vault-switcher/
```

Reload Obsidian and enable **Cross Vault Switcher**. Install and enable it in every vault from which you want the click behavior.

## Versioning

Use semantic versions. For a release, run `npm version patch --no-git-tag-version` for a fix, or `minor`/`major` for larger changes. The npm `version` hook updates `manifest.json` and adds the version-to-`minAppVersion` entry in `versions.json`.
