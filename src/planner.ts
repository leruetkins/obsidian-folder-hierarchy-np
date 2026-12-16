import { App, MarkdownView, TFile, TFolder, parseYaml } from 'obsidian';
import {
  ParseYaml,
  addLinkToFrontmatter,
  cleanupEmptyLinksProperty,
  extractTargetPath,
  formatYamlKey,
  getFrontmatter,
  hasFrontmatterProperty,
  isAncestorNote,
  isUnsafeObsidianPath,
  listLinks,
  makeLink,
  normalizePath,
  ownedTargetPath,
  parseFrontmatterObject,
  referencesNote,
  removeLinkFromFrontmatter,
  replaceLinkInFrontmatter,
} from './core';
import { getStrings } from './i18n';
import type { FolderHierarchySettings, FolderNode, Journal, Plan, PlannedWrite } from './types';

const parseYamlSafe: ParseYaml = parseYaml;

export function pathIsExcluded(path: string, exclusions: string[]): boolean {
  const normalized = normalizePath(path).toLowerCase();
  const parts = normalized.split('/');
  return exclusions.some((raw) => {
    const entry = normalizePath(raw.trim()).toLowerCase();
    if (!entry) return false;
    return normalized === entry || normalized.startsWith(`${entry}/`) || parts.includes(entry);
  });
}

export function getFrontmatterData(content: string): Record<string, unknown> | null {
  const first = content.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!first) return {};
  return parseFrontmatterObject(first[1], parseYamlSafe);
}

function addUniqueTarget(map: Map<string, Set<string>>, source: string, target: string): void {
  const targets = map.get(source) ?? new Set<string>();
  targets.add(normalizePath(target));
  map.set(source, targets);
}

export class HierarchyEngine {
  constructor(
    private app: App,
    private getSettings: () => FolderHierarchySettings,
    private getJournal: () => Journal,
    private getLinkProperty: () => string,
  ) {}

  getOpenEditors(path: string): MarkdownView[] {
    const result: MarkdownView[] = [];
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.file?.path === path) result.push(view);
    });
    return result;
  }

  async readText(path: string): Promise<string | null> {
    const openEditors = this.getOpenEditors(path);
    if (openEditors.length > 0) {
      const values = openEditors.map((view) => view.editor.getValue());
      if (values.every((value) => value === values[0])) return values[0];
      return null;
    }
    const abstract = this.app.vault.getAbstractFileByPath(path);
    if (!(abstract instanceof TFile)) return null;
    try {
      return await this.app.vault.read(abstract);
    } catch (error) {
      console.error(`[Folder Hierarchy] Read failed: ${path}`, error);
      return null;
    }
  }

  resolveLink = (link: string, source: string): string | null =>
    this.app.metadataCache.getFirstLinkpathDest(link, source)?.path ?? null;

  existingNote(path: string, source: string): string | null {
    const direct = this.app.vault.getAbstractFileByPath(path);
    if (direct instanceof TFile) return direct.path;
    return this.app.metadataCache.getFirstLinkpathDest(path.replace(/\.md$/i, ''), source)?.path ?? null;
  }

  getEffectiveExclusions(): string[] {
    const exclusions = [...this.getSettings().excludeFolders];
    if (this.app.vault.configDir) exclusions.push(this.app.vault.configDir);
    // These configuration accessors are not exposed in every Obsidian API version,
    // so they are guarded and the user-editable list remains the fallback.
    const vaultWithConfig = this.app.vault as unknown as { getConfig?: (key: string) => unknown };
    try {
      const attachments = vaultWithConfig.getConfig?.('attachmentFolderPath');
      if (typeof attachments === 'string' && attachments.trim() && attachments !== './') exclusions.push(attachments);
    } catch { /* Optional internal setting. */ }
    try {
      const appWithPlugins = this.app as unknown as {
        internalPlugins?: { getPluginById?: (id: string) => { instance?: { options?: { folder?: string } } } | null };
      };
      const templates = appWithPlugins.internalPlugins?.getPluginById?.('templates')?.instance?.options?.folder;
      if (typeof templates === 'string' && templates.trim()) exclusions.push(templates);
    } catch { /* Core Templates plugin may be unavailable. */ }
    return exclusions;
  }

  buildTree(scopePath = ''): FolderNode | null {
    const exclusions = this.getEffectiveExclusions();
    const root = this.app.vault.getRoot();
    const build = (folder: TFolder, parent: FolderNode | null): FolderNode | null => {
      if (folder.path && (folder.name.startsWith('.') || pathIsExcluded(folder.path, exclusions))) return null;
      const node: FolderNode = {
        path: folder.path,
        name: folder.path ? folder.name : this.app.vault.getName(),
        notePath: folder.path ? `${folder.path}/${folder.name}.md` : `${this.app.vault.getName()}.md`,
        files: [],
        children: [],
        selected: false,
        expanded: true,
        parent,
        totalNotes: 0,
      };
      for (const child of folder.children) {
        if (child instanceof TFile && child.extension.toLowerCase() === 'md' && !child.name.startsWith('.')) {
          node.files.push(child);
        } else if (child instanceof TFolder) {
          const nested = build(child, node);
          if (nested) node.children.push(nested);
        }
      }
      node.totalNotes = node.files.length + node.children.reduce((sum, child) => sum + child.totalNotes, 0);
      if (node.totalNotes === 0) return null;
      return node;
    };
    const tree = build(root, null);
    if (!tree) return null;
    if (!scopePath) return tree;
    const find = (node: FolderNode): FolderNode | null => {
      if (node.path === scopePath) return node;
      for (const child of node.children) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    return find(tree);
  }

  async isHierarchyFolderNote(path: string): Promise<boolean> {
    if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) return false;
    const journal = this.getJournal();
    if ((journal.links[path] ?? []).length > 0 || journal.generatedNotes.includes(path)) return true;
    if (Object.values(journal.links).some((targets) => targets.includes(path))) return true;
    const content = await this.readText(path);
    if (content === null) return false;
    const data = getFrontmatterData(content);
    return data?.['vc-generated'] === true;
  }

  manualTarget(
    source: string,
    usual: string | null,
    isFolderNote: boolean,
    overrides: ReadonlyMap<string, string>,
  ): string | null {
    const chosen = overrides.get(source) ?? this.getJournal().manual?.[source];
    if (!chosen || chosen === usual) return null;
    return isAncestorNote(source, chosen, this.app.vault.getName(), isFolderNote) ? chosen : null;
  }

  private removeOwned(content: string, source: string, target: string) {
    const prop = this.getLinkProperty();
    const written = this.getJournal().values?.[source]?.[target];
    const actual = ownedTargetPath(content, source, target, written, parseYaml, this.resolveLink, prop);
    return removeLinkFromFrontmatter(content, actual ?? target, parseYaml, prop);
  }

  private isOwnedMissing(content: string, source: string, target: string): boolean {
    const prop = this.getLinkProperty();
    const written = this.getJournal().values?.[source]?.[target];
    return (
      getFrontmatterData(content) !== null &&
      ownedTargetPath(content, source, target, written, parseYaml, this.resolveLink, prop) === null
    );
  }

  private cleanup(content: string, source: string): string {
    const journal = this.getJournal();
    const cleaned = cleanupEmptyLinksProperty(
      content,
      (journal.createdLinksProperty ?? []).includes(source),
      (journal.createdFrontmatter ?? []).includes(source),
      parseYaml,
      this.getLinkProperty(),
    );
    return cleaned.ok ? cleaned.content : content;
  }

  private async isStrayNote(path: string): Promise<boolean> {
    if (this.getJournal().generatedNotes.includes(path)) return true;
    const content = await this.readText(path);
    return content !== null && getFrontmatterData(content)?.['vc-generated'] === true;
  }

  async buildPlan(
    root: FolderNode,
    picked?: Set<string>,
    overrides: ReadonlyMap<string, string> = new Map(),
    unlink: ReadonlySet<string> = new Set(),
  ): Promise<Plan> {
    const s = getStrings();
    const settings = this.getSettings();
    const journal = this.getJournal();
    const prop = this.getLinkProperty();
    const yamlKey = formatYamlKey(prop);

    const selected: FolderNode[] = [];
    const all: FolderNode[] = [];
    const walk = (node: FolderNode): void => {
      all.push(node);
      if (node.selected) selected.push(node);
      node.children.forEach(walk);
    };
    walk(root);

    const selectedPaths = new Set(selected.map((node) => node.path));
    const targetsBySource = new Map<string, Set<string>>();
    const removalsBySource = new Map<string, Set<string>>();
    const creates = new Map<string, string>();
    const conflicts: Plan['conflicts'] = [];
    const manualBySource = new Map<string, string>();
    const selectedNotes = new Set(selected.map((node) => node.notePath));

    const available = (target: string): boolean =>
      selectedNotes.has(target) || this.app.vault.getAbstractFileByPath(target) instanceof TFile;
    const unavailable = (source: string, target: string): void => {
      if (conflicts.some((conflict) => conflict.path === source)) return;
      conflicts.push({ path: source, reason: s.conflictMissingManualTarget(target) });
    };

    const addRemoval = (source: string, target: string): void => {
      const values = removalsBySource.get(source) ?? new Set<string>();
      values.add(normalizePath(target));
      removalsBySource.set(source, values);
    };

    const shouldHaveParentLink = async (node: FolderNode): Promise<boolean> => {
      const parent = node.parent;
      if (!parent || conflicts.some((conflict) => conflict.path === parent.notePath)) return false;
      return selectedPaths.has(parent.path) || await this.isHierarchyFolderNote(parent.notePath);
    };

    // Create notes for selected folders. Existing folder notes are never overwritten.
    for (const node of selected) {
      if (isUnsafeObsidianPath(node.notePath)) {
        conflicts.push({ path: node.notePath, reason: s.conflictUnsafeFolderNote });
        continue;
      }
      const existing = this.app.vault.getAbstractFileByPath(node.notePath);
      if (!existing) {
        let content = '---\nvc-generated: true\n';
        let target: string | null = this.manualTarget(node.notePath, node.parent?.notePath ?? null, true, overrides);
        if (target && !available(target)) {
          unavailable(node.notePath, target);
          target = null;
        } else if (target) {
          manualBySource.set(node.notePath, target);
        } else if (node.parent && await shouldHaveParentLink(node)) {
          target = node.parent.notePath;
        }
        if (target) {
          const label = target.split('/').pop()!.replace(/\.md$/i, '');
          content += `${yamlKey}:\n  - ${JSON.stringify(makeLink(target, label, settings.linkFormat))}\n`;
          addUniqueTarget(targetsBySource, node.notePath, target);
        } else {
          content += `${yamlKey}: []\n`;
        }
        content += '---\n';
        creates.set(node.notePath, content);
      } else if (!(existing instanceof TFile)) {
        conflicts.push({ path: node.notePath, reason: s.conflictNonMarkdownAtNotePath });
      }
    }

    // Notes immediately inside a selected folder link to that folder's note.
    for (const node of selected) {
      if (conflicts.some((conflict) => conflict.path === node.notePath)) continue;
      for (const file of node.files) {
        if (file.path === node.notePath) continue;
        if (picked && !picked.has(file.path)) continue;
        if (await this.isStrayNote(file.path)) {
          conflicts.push({ path: file.path, reason: s.conflictStrayNote(node.name) });
          continue;
        }
        const manual = this.manualTarget(file.path, node.notePath, false, overrides);
        const target = manual ?? node.notePath;
        if (manual && !available(manual)) {
          unavailable(file.path, manual);
          continue;
        }
        if (isUnsafeObsidianPath(file.path) || isUnsafeObsidianPath(target)) {
          conflicts.push({ path: file.path, reason: s.conflictUnsafePath });
          continue;
        }
        if (manual) manualBySource.set(file.path, manual);
        addUniqueTarget(targetsBySource, file.path, target);
        for (const oldTarget of journal.links[file.path] ?? []) {
          if (normalizePath(oldTarget) !== normalizePath(target)) addRemoval(file.path, oldTarget);
        }
      }
    }

    // Connect folder notes upward. If the parent is not part of the hierarchy anymore,
    // remove only the old parent link owned by this plugin.
    for (const node of all) {
      if (!node.parent) continue;
      // An auto-selected folder with an existing folder note is only needed as a target for its files.
      const noteExists = this.app.vault.getAbstractFileByPath(node.notePath) instanceof TFile;
      const childSelected = selectedPaths.has(node.path) && !(node.implicit && noteExists);
      const manual = this.manualTarget(node.notePath, node.parent.notePath, true, overrides);
      // Unselected folders are never altered merely because their parent folder was selected.
      if (!childSelected && !(manual && selectedNotes.has(manual))) continue;
      const childNoteExists = creates.has(node.notePath) || this.app.vault.getAbstractFileByPath(node.notePath) instanceof TFile;
      if (!childNoteExists) continue;
      const hierarchyNote = childSelected || await this.isHierarchyFolderNote(node.notePath);
      if (!hierarchyNote) continue;
      if (manual && !available(manual)) {
        unavailable(node.notePath, manual);
        continue;
      }
      if (manual) {
        manualBySource.set(node.notePath, manual);
        if (!creates.has(node.notePath)) addUniqueTarget(targetsBySource, node.notePath, manual);
        for (const oldTarget of journal.links[node.notePath] ?? []) {
          if (normalizePath(oldTarget) !== manual) addRemoval(node.notePath, oldTarget);
        }
        continue;
      }
      const hasParent = await shouldHaveParentLink(node);
      const oldOwnedTargets = journal.links[node.notePath] ?? [];
      if (hasParent && !isUnsafeObsidianPath(node.parent.notePath)) {
        if (creates.has(node.notePath)) {
          // The parent link is already present in the newly-created file content.
        } else if (!childSelected && oldOwnedTargets.includes(node.parent.notePath)) {
          // Unselected folder already linked to this parent: leave untouched.
        } else {
          addUniqueTarget(targetsBySource, node.notePath, node.parent.notePath);
        }
      } else if (hasParent && isUnsafeObsidianPath(node.parent.notePath)) {
        conflicts.push({ path: node.notePath, reason: s.conflictUnsafeParentPath });
      }
      for (const oldTarget of oldOwnedTargets) {
        if (!hasParent || normalizePath(oldTarget) !== normalizePath(node.parent.notePath)) {
          addRemoval(node.notePath, oldTarget);
        }
      }
    }

    // Links explicitly unlinked via the row button: add nothing, remove old link.
    for (const source of unlink) {
      if (creates.has(source)) continue;
      targetsBySource.delete(source);
      manualBySource.delete(source);
      for (const target of journal.links[source] ?? []) addRemoval(source, target);
    }

    const writes: PlannedWrite[] = [];
    for (const [path, content] of creates) {
      const targets = [...(targetsBySource.get(path) ?? [])];
      const values: Record<string, string> = {};
      for (const link of listLinks(content, parseYaml, prop)) {
        const target = extractTargetPath(link);
        if (target) values[target] = link;
      }
      writes.push({
        path,
        before: '',
        after: content,
        targets,
        removedTargets: [],
        created: true,
        owned: targets,
        values,
        manual: manualBySource.get(path),
      });
    }

    const sourcePaths = new Set([...targetsBySource.keys(), ...removalsBySource.keys()]);
    for (const path of sourcePaths) {
      if (creates.has(path)) continue;
      const before = await this.readText(path);
      if (before === null) {
        conflicts.push({ path, reason: s.conflictUnreadableFile });
        continue;
      }
      let after = before;
      const removed: string[] = [];
      const added: string[] = [];
      let failed = false;

      let owned = [...(journal.links[path] ?? [])];
      const values = { ...(journal.values?.[path] ?? {}) };
      const forget = (target: string): void => {
        owned = owned.filter((item) => item !== target);
        delete values[target];
      };

      for (const target of removalsBySource.get(path) ?? []) {
        if (this.isOwnedMissing(after, path, target)) {
          conflicts.push({ path, reason: s.conflictMissingLinkOnRemove(target) });
          forget(target);
          continue;
        }
        const result = this.removeOwned(after, path, target);
        if (!result.ok) {
          conflicts.push({ path, reason: result.reason ?? s.conflictRemoveFailed(target) });
          failed = true;
          break;
        }
        if (result.changed) {
          after = result.content;
          removed.push(target);
          forget(target);
        }
      }
      if (failed) continue;

      for (const target of targetsBySource.get(path) ?? []) {
        const label = target.split('/').pop()?.replace(/\.md$/i, '') ?? target;
        const link = makeLink(target, label, settings.linkFormat);
        const actual = owned.includes(target)
          ? ownedTargetPath(after, path, target, values[target], parseYaml, this.resolveLink, prop)
          : null;
        const result = actual !== null
          ? replaceLinkInFrontmatter(after, actual, link, parseYaml, prop)
          : addLinkToFrontmatter(after, link, parseYaml, prop);
        if (!result.ok) {
          conflicts.push({ path, reason: result.reason ?? s.conflictEditFailed });
          failed = true;
          break;
        }
        if (result.changed) {
          after = result.content;
          added.push(target);
          if (!owned.includes(target)) owned.push(target);
          values[target] = link;
        }
      }
      if (!failed && !owned.length && removed.length) after = this.cleanup(after, path);
      if (!failed && after !== before) {
        const hadFrontmatter = getFrontmatter(before) !== null;
        const hadLinksProperty = hasFrontmatterProperty(before, prop, parseYaml);
        writes.push({
          path,
          before,
          after,
          targets: added,
          removedTargets: removed,
          owned,
          values,
          manual: manualBySource.get(path),
          createdFrontmatter: !hadFrontmatter && added.length > 0,
          createdLinksProperty: !hadLinksProperty && added.length > 0,
        });
      }
    }

    return { writes, conflicts, selectedCount: selected.length };
  }

  /**
   * Builds the undo plan. When the entire scope is selected, journaled links inside
   * excluded folders are also included.
   */
  async buildUndoPlan(root: FolderNode, picked?: Set<string>): Promise<Plan> {
    const s = getStrings();
    const journal = this.getJournal();
    const prop = this.getLinkProperty();

    const nodes: FolderNode[] = [];
    const walk = (node: FolderNode): void => {
      nodes.push(node);
      node.children.forEach(walk);
    };
    walk(root);
    const selected = nodes.filter((node) => node.selected);
    const allFiles = !picked || nodes.every((node) => node.files.every((file) => file.path === node.notePath || picked.has(file.path)));
    const full = !root.path && selected.length === nodes.length && allFiles;
    const removals = new Map<string, Set<string>>();
    const generatedCandidates = new Set<string>();
    const conflicts: Plan['conflicts'] = [];
    const removeAll = (source: string): void => {
      for (const target of journal.links[source] ?? []) addUniqueTarget(removals, source, target);
    };

    // Files are selected independently of folders: unlinking a single file does not unlink its folder.
    for (const node of nodes) {
      for (const file of node.files) {
        if (file.path === node.notePath) continue;
        if (picked ? picked.has(file.path) : node.selected) removeAll(file.path);
      }
    }
    for (const node of selected) {
      removeAll(node.notePath);
      if (node.files.some((file) => file.path === node.notePath) && journal.generatedNotes.includes(node.notePath)) {
        generatedCandidates.add(node.notePath);
      }
      const detach = (folder: FolderNode): void => {
        for (const child of folder.children) {
          if (!child.selected && (journal.links[child.notePath] ?? []).includes(node.notePath)) {
            addUniqueTarget(removals, child.notePath, node.notePath);
          }
          detach(child);
        }
      };
      detach(node);
    }
    if (full) {
      Object.keys(journal.links).forEach(removeAll);
      journal.generatedNotes.forEach((path) => generatedCandidates.add(path));
    }

    const changes = new Map<string, PlannedWrite>();
    for (const [source, targets] of removals) {
      const before = await this.readText(source);
      if (before === null) {
        conflicts.push({ path: source, reason: s.conflictUnreadableFile });
        continue;
      }
      let after = before;
      let owned = [...(journal.links[source] ?? [])];
      const values = { ...(journal.values?.[source] ?? {}) };
      const removed: string[] = [];
      for (const target of targets) {
        if (this.isOwnedMissing(after, source, target)) {
          conflicts.push({ path: source, reason: s.conflictMissingLinkOnRemove(target) });
          continue;
        }
        const result = this.removeOwned(after, source, target);
        if (!result.ok || !result.changed) {
          conflicts.push({ path: source, reason: result.reason ?? s.conflictRemoveFailed(target) });
          continue;
        }
        after = result.content;
        removed.push(target);
        owned = owned.filter((item) => item !== target);
        delete values[target];
      }
      if (!removed.length) continue;
      if (!owned.length) after = this.cleanup(after, source);
      changes.set(source, { path: source, before, after, targets: [], removedTargets: removed, owned, values });
    }

    // Compute incoming links against planned post-undo contents because metadataCache may lag.
    const contents = new Map<string, string>();
    if (generatedCandidates.size) {
      for (const file of this.app.vault.getMarkdownFiles()) {
        const text = changes.get(file.path)?.after ?? await this.readText(file.path);
        // An unreadable file might reference anything, so skip note deletion for safety.
        if (text === null) {
          conflicts.push({ path: file.path, reason: s.conflictUnreadableForTrashCheck });
          generatedCandidates.clear();
          break;
        }
        contents.set(file.path, text);
      }
    }
    const escapedProp = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const propEmptyPattern = new RegExp(`^(?:${escapedProp}|"${escapedProp}"|'${escapedProp}'):\\s*(?:\\[\\])?$`);

    const trashed: PlannedWrite[] = [];
    const gone = new Set<string>();
    // Deepest first: trashing a child folder note may drop the last incoming link to its parent.
    for (const path of [...generatedCandidates].sort((a, b) => b.split('/').length - a.split('/').length)) {
      const content = contents.get(path);
      if (content === undefined) continue;
      if ((changes.get(path)?.owned ?? journal.links[path] ?? []).length) continue;
      const data = getFrontmatterData(content);
      const body = content.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
      const onlyPluginData = data?.['vc-generated'] === true && !body &&
        (getFrontmatter(content)?.text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
          .every((line) => /^vc-generated:\s*true$/.test(line) || propEmptyPattern.test(line));
      if (!onlyPluginData) continue;
      const hasIncoming = [...contents].some(([source, text]) =>
        source !== path && !gone.has(source) && referencesNote(text, source, path, this.resolveLink));
      if (hasIncoming) continue;
      gone.add(path);
      const change = changes.get(path);
      trashed.push({
        path,
        before: change?.before ?? content,
        after: content,
        targets: [],
        removedTargets: change?.removedTargets ?? [],
        owned: [],
        values: {},
        trash: true,
      });
      changes.delete(path);
    }

    return { writes: [...changes.values(), ...trashed], conflicts, selectedCount: selected.length };
  }
}
