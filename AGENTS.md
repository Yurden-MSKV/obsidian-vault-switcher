# Repository instructions

## Releasing this Obsidian plugin

- Keep `package.json` and `manifest.json` versions identical. `versions.json` must contain the same plugin version mapped to `manifest.json`'s `minAppVersion`.
- Before releasing, run `npm ci`, `npm run build`, and `node --check main.js`.
- The Git tag and GitHub Release tag **must exactly match** `manifest.json`'s `version`, with **no `v` prefix**. For version `0.1.4`, use tag `0.1.4`, not `v0.1.4`. Obsidian's community plugin catalog matches the release tag to the manifest version literally.
- Attach the built `main.js` and matching `manifest.json` to that GitHub Release.
- Bump versions with `npm version patch --no-git-tag-version` (or `minor`/`major` when appropriate); the `version` hook updates `manifest.json` and `versions.json`.

The historical `v0.1.4` release has a mismatched tag. The canonical catalog-compatible release is `0.1.4`; preserve the old tag unless explicitly asked to remove it.
