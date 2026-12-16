# Folder Hierarchy Links NP

An Obsidian plugin for building folder-note hierarchies and linking notes upward through a YAML frontmatter property (`Links` by default, configurable in plugin settings).

## Features

- Creates a folder note (`Folder/Folder.md`, or `<VaultName>.md` for the vault root) only if one does not already exist.
- Links Markdown notes inside a selected folder to that folder's note via frontmatter.
- Connects folder notes upward from child folders to parent folders.
- Interactive tree modal with independent folder and file checkboxes, `Alt+click` single-folder toggle, search by name/path, and `Select all` / `Deselect all` / `Expand all` / `Collapse all`.
- Drag-to-link: drag the dot at the left of any note or folder row onto any ancestor folder above to override its target across levels.
- Live preview before applying: no files are modified until you click **Create** (or **Remove links**).
- Tracks only hierarchy links added by the plugin; unrelated user links in the same frontmatter property are preserved.
- Undo removes only plugin-owned links and moves plugin-generated notes (`vc-generated: true`) to trash only when they have no remaining user content or incoming links.
- Re-running updates outdated plugin-owned links and link formats without touching manual user links.
- Verifies written links via `metadataCache.resolvedLinks` after applying changes.
- Supports English and Russian UI automatically based on Obsidian's language setting.

## Link formats

By default, the plugin writes URL-encoded Markdown links in frontmatter:

```yaml
---
Links:
  - "[Server](Projects/Server/Server.md)"
---
```

Path segments are percent-encoded (for example, spaces become `%20`) to match Obsidian's internal Markdown link rules. In plugin settings, you can also switch to:

- **Wikilink**: `[[Projects/Server/Server|Server]]`
- **Markdown (plain)**: `[June 2025](Work/June 2025.md)` (unencoded paths; test on a copy of your vault if you rely on graph indexing for spaces or non-ASCII paths)

Re-running the builder updates the format of plugin-owned links only.

## Commands

- **Build folder hierarchy** (also available from the ribbon icon) — scans the entire vault.
- Folder context menu → **Build hierarchy from this folder** — scopes the tree to the selected folder.
- **Remove hierarchy links** (and folder context menu → **Remove hierarchy links here**) — opens the same tree with a live preview of links and generated notes to remove.
- Pressing `Esc` or clicking **Stop** during writes halts safely after the current file.

## Exclusions

Hidden folders (`.git`, `.obsidian`, `.trash`, etc.), `target`, and `node_modules` are excluded by default. When available from Obsidian configuration, the configured attachments folder and core Templates folder are also excluded. Additional folder names or paths can be listed as comma-separated values in plugin settings.

## Installation

### From Community Plugins (once listed)

1. Open **Settings → Community plugins** in Obsidian.
2. Search for **Folder Hierarchy Links**, install, and enable it.

### Manual installation from source

1. Install Node.js 18 or newer.
2. Build the plugin:

   ```bash
   npm install
   npm run build
   ```

3. Copy `main.js`, `manifest.json`, and `styles.css` into `<your-vault>/.obsidian/plugins/folder-hierarchy-links-np/`.
4. Reload plugins in **Settings → Community plugins** and enable **Folder Hierarchy Links**.

## Development

```bash
npm test
npm run typecheck
npm run build
```

- `tests/core.test.ts` covers pure frontmatter and link formatting logic.
- `tests/graph.test.ts` covers graph edge categorization and filtering.
- `tests/plugin.test.ts` covers full plugin workflows using a minimal Obsidian API mock.

See [CHANGELOG.md](CHANGELOG.md) for release history.
