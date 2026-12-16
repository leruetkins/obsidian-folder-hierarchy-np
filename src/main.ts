import { Menu, Notice, Plugin, TAbstractFile, TFile, TFolder, parseYaml } from 'obsidian';
import { extractTargetPath, isAncestorNote, listLinks } from './core';
import { defaultLinkProperty, getStrings } from './i18n';
import { FolderBuilderModal, ReportModal } from './modal';
import { HierarchyEngine, getFrontmatterData } from './planner';
import { FolderHierarchySettingTab } from './settings';
import type { FolderHierarchySettings, FolderNode, Journal, Plan, PlannedWrite } from './types';

function createDefaultSettings(): FolderHierarchySettings {
  return {
    linkProperty: defaultLinkProperty(),
    linkFormat: 'markdown',
    excludeFolders: ['.git', '.obsidian', '.trash', 'target', 'node_modules'],
  };
}

const EMPTY_JOURNAL: Journal = {
  version: 1,
  links: {},
  generatedNotes: [],
  createdFrontmatter: [],
  createdLinksProperty: [],
};

export default class FolderHierarchyPlugin extends Plugin {
  declare settings: FolderHierarchySettings;
  journal!: Journal;
  private hadSettings = false;
  private verifyTimer: number | null = null;
  private engine = new HierarchyEngine(
    this.app,
    () => this.settings,
    () => this.journal,
    () => this.getLinkProperty(),
  );

  getLinkProperty(): string {
    return this.settings.linkProperty.trim() || defaultLinkProperty();
  }

  async onload(): Promise<void> {
    const s = getStrings();
    const stored = await this.loadData() as { settings?: Partial<FolderHierarchySettings>; journal?: Journal } | null;
    const defaults = createDefaultSettings();
    const saved = stored?.journal;
    const hasLegacyLinks = !!(saved && Object.keys(saved.links ?? {}).length > 0);
    // Preserve compatibility with vaults created before linkProperty was configurable (0.1.18 used 'Ссылки').
    const legacyProperty = !stored?.settings?.linkProperty && hasLegacyLinks ? 'Ссылки' : undefined;

    this.settings = {
      ...defaults,
      ...(stored?.settings ?? {}),
      linkProperty: stored?.settings?.linkProperty?.trim() || legacyProperty || defaults.linkProperty,
    };
    this.hadSettings = !!stored?.settings;
    this.journal = saved?.version === 1 ? saved : structuredClone(EMPTY_JOURNAL);

    this.addCommand({
      id: 'build-folder-hierarchy',
      name: s.commandBuild,
      callback: () => this.openBuilder(),
    });
    this.addCommand({
      id: 'undo-folder-hierarchy',
      name: s.commandUndo,
      callback: () => this.undoHierarchy(),
    });
    this.addRibbonIcon('network', s.commandBuild, () => this.openBuilder());
    this.addSettingTab(new FolderHierarchySettingTab(this.app, this));

    this.registerEvent(this.app.workspace.on('file-menu', (menu: Menu, file: TAbstractFile) => {
      if (!(file instanceof TFolder)) return;
      menu.addItem((item) => item
        .setTitle(s.menuBuildHere)
        .setIcon('network')
        .onClick(() => this.openBuilder(file.isRoot() ? '' : file.path)));
      menu.addItem((item) => item
        .setTitle(s.menuUndoHere)
        .setIcon('unlink')
        .onClick(() => void this.undoHierarchy(file.isRoot() ? '' : file.path)));
    }));

    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      void this.remapJournalPath(oldPath, file.path);
    }));
  }

  onunload(): void {
    if (this.verifyTimer !== null) {
      window.clearTimeout(this.verifyTimer);
      this.verifyTimer = null;
    }
  }

  /**
   * Rebuilds the journal from actual note contents: only hierarchy links (pointing to an ancestor
   * folder note) are tracked. Unrelated links in the property are never read or altered.
   */
  async syncFromFiles(): Promise<void> {
    const vaultName = this.app.vault.getName();
    const prop = this.getLinkProperty();
    const dir = (path: string): string => path.slice(0, Math.max(path.lastIndexOf('/'), 0));
    const noteOf = (folder: string): string =>
      folder ? `${folder}/${folder.slice(folder.lastIndexOf('/') + 1)}.md` : `${vaultName}.md`;
    const old = this.journal;
    const links: Record<string, string[]> = {};
    const values: Record<string, Record<string, string>> = {};
    const manual: Record<string, string> = {};
    const generated: string[] = [];
    const unreadable: string[] = [];
    const raws: string[] = [];
    const soleLinks: string[] = [];

    for (const file of this.app.vault.getMarkdownFiles()) {
      const content = await this.readText(file.path);
      const data = content === null ? null : getFrontmatterData(content);
      if (content === null || data === null) {
        unreadable.push(file.path);
        continue;
      }
      const isNote = noteOf(dir(file.path)) === file.path;
      if (isNote && data['vc-generated'] === true) generated.push(file.path);
      let best: { target: string; raw: string } | null = null;
      for (const raw of listLinks(content, parseYaml, prop)) {
        const path = extractTargetPath(raw);
        const target = path ? this.engine.existingNote(path, file.path) : null;
        if (!target || !isAncestorNote(file.path, target, vaultName, isNote)) continue;
        if (!best || dir(target).length > dir(best.target).length) best = { target, raw };
      }
      if (!best) continue;
      links[file.path] = [best.target];
      values[file.path] = { [best.target]: best.raw };
      raws.push(best.raw);
      // Only the link property is present in frontmatter: safe to remove the entire frontmatter on undo.
      if (Object.keys(data).every((key) => key === prop)) soleLinks.push(file.path);
      const folder = dir(file.path);
      const usual = isNote ? (folder ? noteOf(dir(folder)) : null) : noteOf(folder);
      if (best.target !== usual) manual[file.path] = best.target;
    }

    for (const path of unreadable) {
      if (old.links[path]) links[path] = old.links[path];
      if (old.values?.[path]) values[path] = old.values[path];
      if (old.manual?.[path]) manual[path] = old.manual[path];
      if (old.generatedNotes.includes(path)) generated.push(path);
    }
    const exists = (path: string): boolean => this.app.vault.getAbstractFileByPath(path) instanceof TFile;
    this.journal = {
      version: 1,
      links,
      values,
      manual,
      generatedNotes: [...new Set(generated)].filter(exists),
      createdFrontmatter: [...new Set([...(old.createdFrontmatter ?? []).filter((path) => links[path]), ...soleLinks])],
      createdLinksProperty: [...new Set([...(old.createdLinksProperty ?? []).filter((path) => links[path]), ...soleLinks])],
    };
    if (!this.hadSettings && raws.length) {
      const count = (test: (raw: string) => boolean): number => raws.filter(test).length;
      const wiki = count((raw) => raw.startsWith('[['));
      const encoded = count((raw) => /%[0-9A-Fa-f]{2}/.test(raw));
      const plain = raws.length - wiki - encoded;
      this.settings.linkFormat = wiki >= encoded && wiki >= plain ? 'wikilink' : encoded >= plain ? 'markdown' : 'markdown-plain';
      this.hadSettings = true;
    }
    if (JSON.stringify(old) !== JSON.stringify(this.journal)) await this.savePluginData();
  }

  async savePluginData(): Promise<void> {
    await this.saveData({ settings: this.settings, journal: this.journal });
  }

  async remapJournalPath(oldPath: string, newPath: string): Promise<void> {
    const remap = (path: string): string => {
      if (path === oldPath) return newPath;
      if (path.startsWith(`${oldPath}/`)) return `${newPath}${path.slice(oldPath.length)}`;
      return path;
    };
    const next: Record<string, string[]> = {};
    for (const [source, targets] of Object.entries(this.journal.links)) {
      const mappedSource = remap(source);
      next[mappedSource] = [...new Set([...(next[mappedSource] ?? []), ...targets.map(remap)])];
    }
    this.journal.links = next;
    const values: Record<string, Record<string, string>> = {};
    for (const [source, byTarget] of Object.entries(this.journal.values ?? {})) {
      values[remap(source)] = Object.fromEntries(Object.entries(byTarget).map(([target, value]) => [remap(target), value]));
    }
    this.journal.values = values;
    this.journal.manual = Object.fromEntries(
      Object.entries(this.journal.manual ?? {}).map(([source, target]) => [remap(source), remap(target)]),
    );
    this.journal.generatedNotes = [...new Set(this.journal.generatedNotes.map(remap))];
    this.journal.createdFrontmatter = [...new Set((this.journal.createdFrontmatter ?? []).map(remap))];
    this.journal.createdLinksProperty = [...new Set((this.journal.createdLinksProperty ?? []).map(remap))];
    await this.savePluginData();
  }

  buildTree(scopePath = ''): FolderNode | null {
    return this.engine.buildTree(scopePath);
  }

  readText(path: string): Promise<string | null> {
    return this.engine.readText(path);
  }

  isHierarchyFolderNote(path: string): Promise<boolean> {
    return this.engine.isHierarchyFolderNote(path);
  }

  manualTarget(
    source: string,
    usual: string | null,
    isFolderNote: boolean,
    overrides: ReadonlyMap<string, string>,
  ): string | null {
    return this.engine.manualTarget(source, usual, isFolderNote, overrides);
  }

  buildPlan(
    root: FolderNode,
    picked?: Set<string>,
    overrides: ReadonlyMap<string, string> = new Map(),
    unlink: ReadonlySet<string> = new Set(),
  ): Promise<Plan> {
    return this.engine.buildPlan(root, picked, overrides, unlink);
  }

  buildUndoPlan(root: FolderNode, picked?: Set<string>): Promise<Plan> {
    return this.engine.buildUndoPlan(root, picked);
  }

  async applyPlan(
    plan: Plan,
    isCancelled: () => boolean = () => false,
    onProgress: (done: number, total: number) => void = () => undefined,
  ): Promise<void> {
    const s = getStrings();
    let created = 0;
    let modified = 0;
    let deleted = 0;
    let skipped = 0;
    let unlinkFailed = false;
    const errors: string[] = [];
    const failedPaths = new Set<string>();
    const appliedWrites: PlannedWrite[] = [];
    let completed = 0;

    for (const write of plan.writes) {
      if (isCancelled()) break;
      if (write.trash && plan.writes.some((other) => !other.trash && other.removedTargets.length && !appliedWrites.includes(other))) {
        unlinkFailed = true;
      }
      if (write.targets.some((target) => failedPaths.has(target))) {
        skipped++;
        failedPaths.add(write.path);
        errors.push(`${write.path}: ${s.errTargetNotUpdated}`);
        completed++;
        onProgress(completed, plan.writes.length);
        continue;
      }
      try {
        if (write.trash) {
          const file = this.app.vault.getAbstractFileByPath(write.path);
          if (unlinkFailed || !(file instanceof TFile) || await this.readText(write.path) !== write.before) {
            skipped++;
            errors.push(`${write.path}: ${s.errNoteKeptChanged}`);
          } else {
            await this.app.fileManager.trashFile(file);
            deleted++;
            this.forgetFile(write.path);
            await this.savePluginData();
          }
          completed++;
          onProgress(completed, plan.writes.length);
          continue;
        }
        if (write.created) {
          if (this.app.vault.getAbstractFileByPath(write.path)) {
            skipped++;
            failedPaths.add(write.path);
            errors.push(`${write.path}: ${s.errFileAlreadyExists}`);
            completed++;
            onProgress(completed, plan.writes.length);
            continue;
          }
          await this.app.vault.create(write.path, write.after);
          created++;
          this.journal.generatedNotes = [...new Set([...this.journal.generatedNotes, write.path])];
        } else {
          const abstract = this.app.vault.getAbstractFileByPath(write.path);
          if (!(abstract instanceof TFile)) {
            skipped++;
            failedPaths.add(write.path);
            errors.push(`${write.path}: ${s.errFileDisappeared}`);
            completed++;
            onProgress(completed, plan.writes.length);
            continue;
          }
          const openEditors = this.engine.getOpenEditors(write.path);
          if (openEditors.length > 0) {
            if (openEditors.some((view) => view.editor.getValue() !== write.before)) {
              skipped++;
              failedPaths.add(write.path);
              errors.push(`${write.path}: ${s.errContentChanged}`);
              completed++;
              onProgress(completed, plan.writes.length);
              continue;
            }
            for (const view of openEditors) {
              const editor = view.editor;
              const cursor = editor.getCursor();
              const from = editor.getCursor('from');
              const to = editor.getCursor('to');
              const selection = editor.getSelection();
              editor.setValue(write.after);
              if (selection) editor.setSelection(from, to);
              else editor.setCursor(cursor);
            }
          } else {
            let changed = false;
            await this.app.vault.process(abstract, (current) => {
              if (current !== write.before) return current;
              changed = true;
              return write.after;
            });
            if (!changed) {
              skipped++;
              failedPaths.add(write.path);
              errors.push(`${write.path}: ${s.errContentChanged}`);
              completed++;
              onProgress(completed, plan.writes.length);
              continue;
            }
          }
          modified++;
        }
        const values = this.journal.values ??= {};
        const manual = this.journal.manual ??= {};
        if (write.manual && write.owned.includes(write.manual)) manual[write.path] = write.manual;
        else delete manual[write.path];
        if (write.owned.length) {
          this.journal.links[write.path] = [...write.owned];
          values[write.path] = { ...write.values };
        } else {
          delete this.journal.links[write.path];
          delete values[write.path];
        }
        if (write.createdFrontmatter) {
          this.journal.createdFrontmatter = [...new Set([...(this.journal.createdFrontmatter ?? []), write.path])];
        }
        if (write.createdLinksProperty) {
          this.journal.createdLinksProperty = [...new Set([...(this.journal.createdLinksProperty ?? []), write.path])];
        }
        if (!write.owned.length) {
          this.journal.createdFrontmatter = (this.journal.createdFrontmatter ?? []).filter((path) => path !== write.path);
          this.journal.createdLinksProperty = (this.journal.createdLinksProperty ?? []).filter((path) => path !== write.path);
        }
        await this.savePluginData();
        appliedWrites.push(write);
      } catch (error) {
        skipped++;
        failedPaths.add(write.path);
        errors.push(`${write.path}: ${String(error)}`);
        console.error('[Folder Hierarchy] Apply error', write.path, error);
      }
      completed++;
      onProgress(completed, plan.writes.length);
    }

    await this.savePluginData();
    const conflictCount = plan.conflicts.length;
    const cancelled = isCancelled();
    const summary = s.applySummary({
      cancelled,
      created,
      modified,
      deleted,
      skipped,
      conflicts: conflictCount,
    });
    new Notice(summary, 10000);
    if (errors.length || conflictCount) {
      const lines = [...plan.conflicts.map((c) => `${c.path}: ${c.reason}`), ...errors];
      new ReportModal(this.app, s.reportTitle, summary, lines).open();
    }
    if (appliedWrites.length) {
      if (this.verifyTimer !== null) window.clearTimeout(this.verifyTimer);
      this.verifyTimer = window.setTimeout(() => {
        this.verifyTimer = null;
        this.verifyLinks({ ...plan, writes: appliedWrites });
      }, 1200);
    }
  }

  private forgetFile(path: string): void {
    delete this.journal.links[path];
    delete this.journal.values?.[path];
    delete this.journal.manual?.[path];
    this.journal.generatedNotes = this.journal.generatedNotes.filter((item) => item !== path);
    this.journal.createdFrontmatter = (this.journal.createdFrontmatter ?? []).filter((item) => item !== path);
    this.journal.createdLinksProperty = (this.journal.createdLinksProperty ?? []).filter((item) => item !== path);
  }

  private verifyLinks(plan: Plan): void {
    const unresolved: string[] = [];
    for (const write of plan.writes) {
      if (!write.targets.length) continue;
      const resolved = this.app.metadataCache.resolvedLinks[write.path] ?? {};
      for (const target of write.targets) if (!resolved[target]) unresolved.push(`${write.path} → ${target}`);
    }
    if (unresolved.length) {
      new Notice(getStrings().unresolvedLinksNotice(unresolved.length), 10000);
      console.warn('[Folder Hierarchy] Links not confirmed in metadataCache.resolvedLinks:', unresolved);
    }
  }

  private async openBuilder(scopePath = '', mode: 'build' | 'remove' = 'build'): Promise<void> {
    const s = getStrings();
    const notice = new Notice(s.scanningFiles, 0);
    try {
      await this.syncFromFiles();
    } catch (error) {
      console.error('[Folder Hierarchy] Scan failed', error);
    } finally {
      notice.hide();
    }
    const tree = this.buildTree(scopePath);
    if (!tree) {
      new Notice(s.noMarkdownNotes);
      return;
    }
    new FolderBuilderModal(this.app, this, tree, mode).open();
  }

  async undoHierarchy(scopePath = ''): Promise<void> {
    await this.syncFromFiles();
    if (!Object.keys(this.journal.links).length && !this.journal.generatedNotes.length) {
      new Notice(getStrings().noLinksToRemove);
      return;
    }
    await this.openBuilder(scopePath, 'remove');
  }
}
