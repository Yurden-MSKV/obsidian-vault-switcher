# Cross Vault Switcher

**English first · Русский ниже**

## English

A desktop-only Obsidian plugin for switching between registered vaults.

## Features

- **Left-click** a vault in the built-in Vault profile menu to switch the current window to it.
- **Ctrl+left-click** (or **Cmd+click** on macOS) to open the vault in a separate window and keep the current window open.
- If the target vault is already open, the plugin focuses its window and leaves the current one open.
- In the Command palette, run **Switch vault in this window**, then choose a vault to replace the one in the current window.

## Installation

Copy `main.js` and `manifest.json` into:

```text
<vault>/.obsidian/plugins/cross-vault-switcher/
```

Reload Obsidian and enable **Cross Vault Switcher**. Install and enable it in every vault from which you want to switch. Disable other vault-switching plugins that also intercept Obsidian's vault menu.

## Compatibility and limitations

- Desktop only; requires Obsidian 1.15.0 or later.
- The in-place switch relies on undocumented Obsidian/Electron internals. Obsidian updates may require compatibility changes.
- When switching in place, Obsidian's internal window-to-vault records may still refer to the original vault. External `obsidian://` links and CLI calls can therefore behave differently.
- No network requests or telemetry.

The plugin is based on [Same Window Vault Switcher](https://github.com/jonasflint/same-window-vault-switcher) by Jonas Flint and retains its MIT license.

## Build

Requires Node.js and npm. Run `npm ci`, followed by `npm run build`. The production bundle is written to `main.js`.

## Build attestations

Release builds are attested with GitHub Actions. To verify a downloaded release asset, run:

```sh
gh attestation verify main.js --repo Yurden-MSKV/obsidian-vault-switcher
```

## Versioning

Use semantic versions. Run `npm version patch --no-git-tag-version` for a fix, or `minor`/`major` for larger changes. The npm `version` hook updates `manifest.json` and adds the version-to-`minAppVersion` entry in `versions.json`.

## Русский

Плагин для Obsidian Desktop, который переключает зарегистрированные волты.

### Возможности

- **ЛКМ** по волту в меню профиля Obsidian переключает на него текущее окно.
- **Ctrl+ЛКМ** (на macOS — **Cmd+ЛКМ**) открывает волт в отдельном окне, оставляя текущее открытым.
- Если волт уже открыт, плагин переключает фокус на его окно, не закрывая текущее.
- В палитре команд запустите **Switch vault in this window** и выберите волт — он заменит текущий в этом же окне.

### Установка

Скопируйте `main.js` и `manifest.json` в:

```text
<волт>/.obsidian/plugins/cross-vault-switcher/
```

Перезагрузите Obsidian и включите **Cross Vault Switcher**. Плагин должен быть установлен и включён в каждом волте, из которого нужно переключаться. Отключите другие плагины переключения волтов, если они также перехватывают встроенное меню.

### Совместимость и ограничения

- Только Obsidian Desktop; требуется версия 1.15.0 или новее.
- Переключение в текущем окне использует недокументированные внутренние механизмы Obsidian/Electron; обновления Obsidian могут потребовать изменений.
- При переключении внутренние записи Obsidian о связи окна с волтом могут ссылаться на исходный волт. Поэтому внешние `obsidian://`-ссылки и команды CLI могут вести себя иначе.
- Плагин не отправляет сетевые запросы и не собирает телеметрию.

Плагин основан на [Same Window Vault Switcher](https://github.com/jonasflint/same-window-vault-switcher) Jonas Flint; лицензия MIT сохранена.

### Сборка

Нужны Node.js и npm. Выполните `npm ci`, затем `npm run build`. Готовая сборка создаётся в `main.js`.

### Проверка аттестации сборки

Релизные файлы аттестуются через GitHub Actions. Проверить скачанный файл можно командой:

```sh
gh attestation verify main.js --repo Yurden-MSKV/obsidian-vault-switcher
```

### Версии

Используется semver. Для исправления выполните `npm version patch --no-git-tag-version`, для более крупных изменений — `minor` или `major`. Скрипт `version` обновляет `manifest.json` и добавляет версию с минимальной версией Obsidian в `versions.json`.
