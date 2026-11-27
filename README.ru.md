# Cross Vault Switcher

Плагин для Obsidian Desktop, который меняет поведение меню хранилищ:

- **ЛКМ** по волту в меню профиля — переключить текущее окно на этот волт.
- **Ctrl+ЛКМ** (на macOS — **Cmd+ЛКМ**) — открыть волт в отдельном окне, оставив текущее открытым.
- Команда **Switch vault in this window** всегда переключает текущее окно.

Плагин основан на [Same Window Vault Switcher](https://github.com/jonasflint/same-window-vault-switcher) Jonas Flint и сохраняет его лицензию MIT. Переключение в том же окне использует недокументированные внутренние механизмы Obsidian/Electron; после обновлений Obsidian совместимость может потребовать исправлений.

## Сборка

Нужны Node.js и npm:

```sh
npm install
npm run build
```

Скопируйте `main.js` и `manifest.json` в папку:

```text
<волт>/.obsidian/plugins/cross-vault-switcher/
```

Перезагрузите Obsidian и включите **Cross Vault Switcher**. Плагин должен быть установлен и включён в каждом волте, из которого нужно переключаться.

## Версии

Используется семантическая нумерация. Для выпуска исправления выполните `npm version patch --no-git-tag-version`; для более крупного обновления — `minor` или `major`. Скрипт `version` синхронно обновит `manifest.json` и добавит версию с минимальной версией Obsidian в `versions.json`.
