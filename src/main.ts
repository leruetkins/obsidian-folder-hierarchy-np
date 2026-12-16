import {
  App, MarkdownView, Menu, Modal, Notice, Plugin, PluginSettingTab, Setting,
  TAbstractFile, TFile, TFolder, parseYaml, setIcon
} from 'obsidian';
import {
  addLinkToFrontmatter, isUnsafeObsidianPath,
  makeLink, normalizePath, removeLinkFromFrontmatter, replaceLinkInFrontmatter,
  getFrontmatter, hasFrontmatterProperty, cleanupEmptyLinksProperty, LinkFormat,
  listLinks, ownedTargetPath, referencesNote, extractTargetPath, isAncestorNote
} from './core';
import { Category, COLOR_COUNT, computeLinks, countCategories, filterPaths, LinkModel } from './graph';
import { drawTreeLines, TreeNode } from './tree-lines';
import { enableLinkDrag } from './drag-link';

interface FolderHierarchySettings {
  linkFormat: LinkFormat;
  excludeFolders: string[];
}

interface Journal {
  version: 1;
  links: Record<string, string[]>;
  generatedNotes: string[];
  createdFrontmatter?: string[];
  createdLinksProperty?: string[];
  /** Какими строками плагин записал свои ссылки: файл -> цель -> строка. */
  values?: Record<string, Record<string, string>>;
  /** Цели, выбранные перетаскиванием вместо обычной папки уровнем выше: источник -> цель. */
  manual?: Record<string, string>;
}

interface FolderNode {
  path: string;
  name: string;
  notePath: string;
  files: TFile[];
  children: FolderNode[];
  selected: boolean;
  expanded: boolean;
  parent: FolderNode | null;
  totalNotes: number;
  /** Папка отмечена автоматически из-за отмеченного файла, а не пользователем. */
  implicit?: boolean;
}

interface PlannedWrite {
  path: string;
  before: string;
  after: string;
  targets: string[];
  removedTargets: string[];
  createdFrontmatter?: boolean;
  createdLinksProperty?: boolean;
  created?: boolean;
  trash?: boolean;
  /** Выбранная вручную цель этого файла, если она отличается от обычной. */
  manual?: string;
  /** Записи плагина в этом файле после изменения. */
  owned: string[];
  values: Record<string, string>;
}

interface Plan {
  writes: PlannedWrite[];
  conflicts: Array<{ path: string; reason: string }>;
  selectedCount: number;
}

const DEFAULT_SETTINGS: FolderHierarchySettings = {
  linkFormat: 'markdown',
  excludeFolders: ['.git', '.obsidian', '.trash', 'target', 'node_modules'],
};

const EMPTY_JOURNAL: Journal = { version: 1, links: {}, generatedNotes: [], createdFrontmatter: [], createdLinksProperty: [] };

function pathIsExcluded(path: string, exclusions: string[]): boolean {
  const normalized = normalizePath(path).toLowerCase();
  const parts = normalized.split('/');
  return exclusions.some((raw) => {
    const entry = normalizePath(raw.trim()).toLowerCase();
    if (!entry) return false;
    return normalized === entry || normalized.startsWith(`${entry}/`) || parts.includes(entry);
  });
}

function getFrontmatterData(content: string): Record<string, unknown> | null {
  const first = content.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!first) return {};
  try {
    const parsed = parseYaml(first[1]);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return null;
  }
}


function addUniqueTarget(map: Map<string, Set<string>>, source: string, target: string): void {
  const targets = map.get(source) ?? new Set<string>();
  targets.add(normalizePath(target));
  map.set(source, targets);
}

export default class FolderHierarchyPlugin extends Plugin {
  declare settings: FolderHierarchySettings;
  journal!: Journal;
  private hadSettings = false;

  async onload(): Promise<void> {
    const stored = await this.loadData() as { settings?: Partial<FolderHierarchySettings>; journal?: Journal } | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(stored?.settings ?? {}) };
    this.hadSettings = !!stored?.settings;
    const saved = stored?.journal;
    this.journal = saved?.version === 1 ? saved : structuredClone(EMPTY_JOURNAL);

    this.addCommand({
      id: 'build-folder-hierarchy',
      name: 'Построить иерархию папок',
      callback: () => this.openBuilder()
    });
    this.addCommand({
      id: 'undo-folder-hierarchy',
      name: 'Удалить связи иерархии',
      callback: () => this.undoHierarchy()
    });
    this.addRibbonIcon('network', 'Построить иерархию папок', () => this.openBuilder());
    this.addSettingTab(new FolderHierarchySettingTab(this.app, this));

    this.registerEvent(this.app.workspace.on('file-menu', (menu: Menu, file: TAbstractFile) => {
      if (!(file instanceof TFolder)) return;
      menu.addItem((item) => item
        .setTitle('Построить иерархию из этой папки')
        .setIcon('network')
        .onClick(() => this.openBuilder(file.isRoot() ? '' : file.path)));
      menu.addItem((item) => item
        .setTitle('Удалить связи иерархии здесь')
        .setIcon('unlink')
        .onClick(() => void this.undoHierarchy(file.isRoot() ? '' : file.path)));
    }));

    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      this.remapJournalPath(oldPath, file.path);
    }));
  }

  private existingNote(path: string, source: string): string | null {
    const direct = this.app.vault.getAbstractFileByPath(path);
    if (direct instanceof TFile) return direct.path;
    return this.app.metadataCache.getFirstLinkpathDest(path.replace(/\.md$/i, ''), source)?.path ?? null;
  }

  /**
   * Строит журнал по реальному содержимому файлов: в нём остаются только иерархические ссылки
   * (на заметку одной из папок выше). Прочие ссылки свойства «Ссылки» не читаются и не меняются.
   * Файлы, которые не удалось прочитать или разобрать, сохраняют прежние записи.
   */
  async syncFromFiles(): Promise<void> {
    const vaultName = this.app.vault.getName();
    const dir = (path: string): string => path.slice(0, Math.max(path.lastIndexOf('/'), 0));
    const noteOf = (folder: string): string => folder ? `${folder}/${folder.slice(folder.lastIndexOf('/') + 1)}.md` : `${vaultName}.md`;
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
      if (content === null || data === null) { unreadable.push(file.path); continue; }
      const isNote = noteOf(dir(file.path)) === file.path;
      if (isNote && data['vc-generated'] === true) generated.push(file.path);
      let best: { target: string; raw: string } | null = null;
      for (const raw of listLinks(content, parseYaml)) {
        const path = extractTargetPath(raw);
        const target = path ? this.existingNote(path, file.path) : null;
        if (!target || !isAncestorNote(file.path, target, vaultName, isNote)) continue;
        if (!best || dir(target).length > dir(best.target).length) best = { target, raw };
      }
      if (!best) continue;
      links[file.path] = [best.target];
      values[file.path] = { [best.target]: best.raw };
      raws.push(best.raw);
      // Во frontmatter только «Ссылки»: почти наверняка его создал плагин, при откате уберём целиком.
      if (Object.keys(data).every((key) => key === 'Ссылки')) soleLinks.push(file.path);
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
      version: 1, links, values, manual,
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

  private async remapJournalPath(oldPath: string, newPath: string): Promise<void> {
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
    this.journal.manual = Object.fromEntries(Object.entries(this.journal.manual ?? {})
      .map(([source, target]) => [remap(source), remap(target)]));
    this.journal.generatedNotes = [...new Set(this.journal.generatedNotes.map(remap))];
    this.journal.createdFrontmatter = [...new Set((this.journal.createdFrontmatter ?? []).map(remap))];
    this.journal.createdLinksProperty = [...new Set((this.journal.createdLinksProperty ?? []).map(remap))];
    await this.savePluginData();
  }

  private getEffectiveExclusions(): string[] {
    const exclusions = [...this.settings.excludeFolders];
    // These configuration accessors are not exposed in every Obsidian API version,
    // so they are guarded and the user-editable list remains the fallback.
    const vaultWithConfig = this.app.vault as unknown as { getConfig?: (key: string) => unknown };
    try {
      const attachments = vaultWithConfig.getConfig?.('attachmentFolderPath');
      if (typeof attachments === 'string' && attachments.trim() && attachments !== './') exclusions.push(attachments);
    } catch { /* Optional internal setting. */ }
    try {
      const appWithPlugins = this.app as unknown as { internalPlugins?: { getPluginById?: (id: string) => { instance?: { options?: { folder?: string } } } | null } };
      const templates = appWithPlugins.internalPlugins?.getPluginById?.('templates')?.instance?.options?.folder;
      if (typeof templates === 'string' && templates.trim()) exclusions.push(templates);
    } catch { /* Core Templates plugin may be unavailable. */ }
    return exclusions;
  }

  private buildTree(scopePath = ''): FolderNode | null {
    const exclusions = this.getEffectiveExclusions();
    const root = this.app.vault.getRoot();
    const build = (folder: TFolder, parent: FolderNode | null): FolderNode | null => {
      if (folder.path && (folder.name.startsWith('.') || pathIsExcluded(folder.path, exclusions))) return null;
      const node: FolderNode = {
        path: folder.path,
        name: folder.path ? folder.name : this.app.vault.getName(),
        notePath: folder.path ? `${folder.path}/${folder.name}.md` : `${this.app.vault.getName()}.md`,
        files: [], children: [], selected: false, expanded: true, parent, totalNotes: 0
      };
      for (const child of folder.children) {
        if (child instanceof TFile && child.extension.toLowerCase() === 'md' && !child.name.startsWith('.')) node.files.push(child);
        else if (child instanceof TFolder) {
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

  async readText(path: string): Promise<string | null> {
    const openEditors = this.getOpenEditors(path);
    if (openEditors.length > 0) {
      const values = openEditors.map((view) => view.editor.getValue());
      if (values.every((value) => value === values[0])) return values[0];
      return null;
    }
    const abstract = this.app.vault.getAbstractFileByPath(path);
    if (!(abstract instanceof TFile)) return null;
    try { return await this.app.vault.read(abstract); }
    catch (error) { console.error(`[Folder Hierarchy] Read failed: ${path}`, error); return null; }
  }

  async isHierarchyFolderNote(path: string): Promise<boolean> {
    if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) return false;
    if ((this.journal.links[path] ?? []).length > 0 || this.journal.generatedNotes.includes(path)) return true;
    if (Object.values(this.journal.links).some((targets) => targets.includes(path))) return true;
    const content = await this.readText(path);
    if (content === null) return false;
    const data = getFrontmatterData(content);
    return data?.['vc-generated'] === true;
  }

  private resolveLink = (link: string, source: string): string | null =>
    this.app.metadataCache.getFirstLinkpathDest(link, source)?.path ?? null;

  /** Удаляет одну запись из журнала плагина; ссылки пользователя не затрагиваются. */
  private removeOwned(content: string, source: string, target: string) {
    const written = this.journal.values?.[source]?.[target];
    const actual = ownedTargetPath(content, source, target, written, parseYaml, this.resolveLink);
    return removeLinkFromFrontmatter(content, actual ?? target, parseYaml);
  }

  private isOwnedMissing(content: string, source: string, target: string): boolean {
    const written = this.journal.values?.[source]?.[target];
    return getFrontmatterData(content) !== null &&
      ownedTargetPath(content, source, target, written, parseYaml, this.resolveLink) === null;
  }

  private cleanup(content: string, source: string): string {
    const cleaned = cleanupEmptyLinksProperty(content,
      (this.journal.createdLinksProperty ?? []).includes(source),
      (this.journal.createdFrontmatter ?? []).includes(source), parseYaml);
    return cleaned.ok ? cleaned.content : content;
  }

  /** Заметка, созданная плагином, имя которой больше не совпадает с именем папки. */
  private async isStrayNote(path: string): Promise<boolean> {
    if (this.journal.generatedNotes.includes(path)) return true;
    const content = await this.readText(path);
    return content !== null && getFrontmatterData(content)?.['vc-generated'] === true;
  }

  /** Цель, выбранная вручную (сейчас или раньше), если она всё ещё находится выше источника. */
  manualTarget(source: string, usual: string | null, isFolderNote: boolean, overrides: ReadonlyMap<string, string>): string | null {
    const chosen = overrides.get(source) ?? this.journal.manual?.[source];
    if (!chosen || chosen === usual) return null;
    return isAncestorNote(source, chosen, this.app.vault.getName(), isFolderNote) ? chosen : null;
  }

  async buildPlan(root: FolderNode, picked?: Set<string>, overrides: ReadonlyMap<string, string> = new Map(), unlink: ReadonlySet<string> = new Set()): Promise<Plan> {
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
      conflicts.push({ path: source, reason: `Выбранной вручную заметки ${target} нет: отметьте её папку. Связь не изменяется.` });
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
        conflicts.push({ path: node.notePath, reason: 'Имя содержит символы, которые Obsidian не поддерживает в ссылках' });
        continue;
      }
      const existing = this.app.vault.getAbstractFileByPath(node.notePath);
      if (!existing) {
        let content = '---\nvc-generated: true\n';
        let target: string | null = this.manualTarget(node.notePath, node.parent?.notePath ?? null, true, overrides);
        if (target && !available(target)) { unavailable(node.notePath, target); target = null; }
        else if (target) manualBySource.set(node.notePath, target);
        else if (node.parent && await shouldHaveParentLink(node)) target = node.parent.notePath;
        if (target) {
          const label = target.split('/').pop()!.replace(/\.md$/i, '');
          content += `Ссылки:\n  - ${JSON.stringify(makeLink(target, label, this.settings.linkFormat))}\n`;
          addUniqueTarget(targetsBySource, node.notePath, target);
        } else {
          content += 'Ссылки: []\n';
        }
        content += '---\n';
        creates.set(node.notePath, content);
      } else if (!(existing instanceof TFile)) {
        conflicts.push({ path: node.notePath, reason: 'Путь заметки папки занят не Markdown-файлом' });
      }
    }

    // Notes immediately inside a selected folder link to that folder's note.
    for (const node of selected) {
      if (conflicts.some((conflict) => conflict.path === node.notePath)) continue;
      for (const file of node.files) {
        if (file.path === node.notePath) continue;
        if (picked && !picked.has(file.path)) continue;
        if (await this.isStrayNote(file.path)) {
          conflicts.push({ path: file.path, reason: `Заметка создана плагином, но её имя не совпадает с папкой «${node.name}» (папку переименовали?). Она не изменяется: проверьте её вручную.` });
          continue;
        }
        const manual = this.manualTarget(file.path, node.notePath, false, overrides);
        const target = manual ?? node.notePath;
        if (manual && !available(manual)) { unavailable(file.path, manual); continue; }
        if (isUnsafeObsidianPath(file.path) || isUnsafeObsidianPath(target)) {
          conflicts.push({ path: file.path, reason: 'Путь содержит символы, которые Obsidian не поддерживает в ссылках' });
          continue;
        }
        if (manual) manualBySource.set(file.path, manual);
        addUniqueTarget(targetsBySource, file.path, target);
        for (const oldTarget of this.journal.links[file.path] ?? []) {
          if (normalizePath(oldTarget) !== normalizePath(target)) addRemoval(file.path, oldTarget);
        }
      }
    }

    // Connect folder notes upward. If the parent is not part of the hierarchy anymore,
    // remove only the old parent link owned by this plugin.
    for (const node of all) {
      if (!node.parent) continue;
      const parentSelected = selectedPaths.has(node.parent.path);
      // Автоматически отмеченная папка с готовой заметкой нужна только своим файлам: вверх её не связываем.
      const noteExists = this.app.vault.getAbstractFileByPath(node.notePath) instanceof TFile;
      const childSelected = selectedPaths.has(node.path) && !(node.implicit && noteExists);
      const manual = this.manualTarget(node.notePath, node.parent.notePath, true, overrides);
      // Папка, которую не отмечали, не меняется только из-за того, что отмечен её родитель.
      if (!childSelected && !(manual && selectedNotes.has(manual))) continue;
      void parentSelected;
      const childNoteExists = creates.has(node.notePath) || this.app.vault.getAbstractFileByPath(node.notePath) instanceof TFile;
      if (!childNoteExists) continue;
      const hierarchyNote = childSelected || await this.isHierarchyFolderNote(node.notePath);
      if (!hierarchyNote) continue;
      if (manual && !available(manual)) { unavailable(node.notePath, manual); continue; }
      if (manual) {
        manualBySource.set(node.notePath, manual);
        if (!creates.has(node.notePath)) addUniqueTarget(targetsBySource, node.notePath, manual);
        for (const oldTarget of this.journal.links[node.notePath] ?? []) {
          if (normalizePath(oldTarget) !== manual) addRemoval(node.notePath, oldTarget);
        }
        continue;
      }
      const hasParent = await shouldHaveParentLink(node);
      const oldOwnedTargets = this.journal.links[node.notePath] ?? [];
      if (hasParent && !isUnsafeObsidianPath(node.parent.notePath)) {
        if (creates.has(node.notePath)) {
          // The parent link is already present in the newly-created file content.
        } else if (!childSelected && oldOwnedTargets.includes(node.parent.notePath)) {
          // Папка не выбрана и уже связана с родителем: её заметку не трогаем.
        } else {
          addUniqueTarget(targetsBySource, node.notePath, node.parent.notePath);
        }
      } else if (hasParent && isUnsafeObsidianPath(node.parent.notePath)) {
        conflicts.push({ path: node.notePath, reason: 'Путь родительской заметки содержит неподдерживаемые символы' });
      }
      for (const oldTarget of oldOwnedTargets) {
        if (!hasParent || normalizePath(oldTarget) !== normalizePath(node.parent.notePath)) addRemoval(node.notePath, oldTarget);
      }
    }

    // Связи, которые пользователь убрал кнопкой: ничего не добавляем, старую удаляем.
    for (const source of unlink) {
      if (creates.has(source)) continue;
      targetsBySource.delete(source);
      manualBySource.delete(source);
      for (const target of this.journal.links[source] ?? []) addRemoval(source, target);
    }

    const writes: PlannedWrite[] = [];
    for (const [path, content] of creates) {
      const targets = [...(targetsBySource.get(path) ?? [])];
      const values: Record<string, string> = {};
      for (const link of listLinks(content, parseYaml)) {
        const target = extractTargetPath(link);
        if (target) values[target] = link;
      }
      writes.push({ path, before: '', after: content, targets, removedTargets: [], created: true, owned: targets, values, manual: manualBySource.get(path) });
    }

    const sourcePaths = new Set([...targetsBySource.keys(), ...removalsBySource.keys()]);
    for (const path of sourcePaths) {
      if (creates.has(path)) continue;
      const before = await this.readText(path);
      if (before === null) {
        conflicts.push({ path, reason: 'Файл не найден, содержит разные несохранённые версии в открытых вкладках или не удалось прочитать' });
        continue;
      }
      let after = before;
      const removed: string[] = [];
      const added: string[] = [];
      let failed = false;

      let owned = [...(this.journal.links[path] ?? [])];
      const values = { ...(this.journal.values?.[path] ?? {}) };
      const forget = (target: string): void => {
        owned = owned.filter((item) => item !== target);
        delete values[target];
      };

      for (const target of removalsBySource.get(path) ?? []) {
        if (this.isOwnedMissing(after, path, target)) {
          // Удалять нечего: это не должно мешать добавить новую ссылку.
          conflicts.push({ path, reason: `Ранее добавленная ссылка на ${target} не найдена; ничего не удаляется` });
          forget(target);
          continue;
        }
        const result = this.removeOwned(after, path, target);
        if (!result.ok) {
          conflicts.push({ path, reason: result.reason ?? `Не удалось удалить принадлежащую плагину ссылку на ${target}` });
          failed = true;
          break;
        }
        if (result.changed) { after = result.content; removed.push(target); forget(target); }
      }
      if (failed) continue;

      for (const target of targetsBySource.get(path) ?? []) {
        const label = target.split('/').pop()?.replace(/\.md$/i, '') ?? target;
        const link = makeLink(target, label, this.settings.linkFormat);
        const actual = owned.includes(target)
          ? ownedTargetPath(after, path, target, values[target], parseYaml, this.resolveLink)
          : null;
        const result = actual !== null
          ? replaceLinkInFrontmatter(after, actual, link, parseYaml)
          : addLinkToFrontmatter(after, link, parseYaml);
        if (!result.ok) {
          conflicts.push({ path, reason: result.reason ?? 'Не удалось изменить frontmatter' });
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
        const hadLinksProperty = hasFrontmatterProperty(before, 'Ссылки', parseYaml);
        writes.push({
          path, before, after, targets: added, removedTargets: removed, owned, values, manual: manualBySource.get(path),
          createdFrontmatter: !hadFrontmatter && added.length > 0,
          createdLinksProperty: !hadLinksProperty && added.length > 0
        });
      }
    }

    return { writes, conflicts, selectedCount: selected.length };
  }

  /**
   * План удаления связей. full — выбрана вся область хранилища: тогда обрабатываются и записи журнала
   * из папок, которых нет в дереве (исключённые папки).
   */
  async buildUndoPlan(root: FolderNode, picked?: Set<string>): Promise<Plan> {
    const nodes: FolderNode[] = [];
    const walk = (node: FolderNode): void => { nodes.push(node); node.children.forEach(walk); };
    walk(root);
    const selected = nodes.filter((node) => node.selected);
    const allFiles = !picked || nodes.every((node) => node.files.every((file) => file.path === node.notePath || picked.has(file.path)));
    const full = !root.path && selected.length === nodes.length && allFiles;
    const removals = new Map<string, Set<string>>();
    const generatedCandidates = new Set<string>();
    const conflicts: Plan['conflicts'] = [];
    const removeAll = (source: string): void => {
      for (const target of this.journal.links[source] ?? []) addUniqueTarget(removals, source, target);
    };

    // Файлы выбираются независимо от папок: снятие ссылки с одного файла не отсоединяет всю папку.
    for (const node of nodes) {
      for (const file of node.files) {
        if (file.path === node.notePath) continue;
        if (picked ? picked.has(file.path) : node.selected) removeAll(file.path);
      }
    }
    for (const node of selected) {
      removeAll(node.notePath);
      if (node.files.some((file) => file.path === node.notePath) && this.journal.generatedNotes.includes(node.notePath)) {
        generatedCandidates.add(node.notePath);
      }
      const detach = (folder: FolderNode): void => {
        for (const child of folder.children) {
          if (!child.selected && (this.journal.links[child.notePath] ?? []).includes(node.notePath)) {
            addUniqueTarget(removals, child.notePath, node.notePath);
          }
          detach(child);
        }
      };
      detach(node);
    }
    if (full) {
      Object.keys(this.journal.links).forEach(removeAll);
      this.journal.generatedNotes.forEach((path) => generatedCandidates.add(path));
    }

    const changes = new Map<string, PlannedWrite>();
    for (const [source, targets] of removals) {
      const before = await this.readText(source);
      if (before === null) {
        conflicts.push({ path: source, reason: 'Файл не найден или его не удалось однозначно прочитать' });
        continue;
      }
      let after = before;
      let owned = [...(this.journal.links[source] ?? [])];
      const values = { ...(this.journal.values?.[source] ?? {}) };
      const removed: string[] = [];
      for (const target of targets) {
        if (this.isOwnedMissing(after, source, target)) {
          conflicts.push({ path: source, reason: `Ранее добавленная ссылка на ${target} не найдена; ничего не удаляется` });
          continue;
        }
        const result = this.removeOwned(after, source, target);
        if (!result.ok || !result.changed) {
          conflicts.push({ path: source, reason: result.reason ?? `Не удалось удалить ссылку на ${target}` });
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

    // Входящие ссылки считаем по содержимому файлов с учётом этого плана: индекс приложения может отставать.
    const contents = new Map<string, string>();
    if (generatedCandidates.size) {
      for (const file of this.app.vault.getMarkdownFiles()) {
        const text = changes.get(file.path)?.after ?? await this.readText(file.path);
        // Непрочитанный файл может ссылаться на что угодно, поэтому тогда ничего не удаляем.
        if (text === null) {
          conflicts.push({ path: file.path, reason: 'Файл не прочитан, поэтому созданные заметки не удаляются' });
          generatedCandidates.clear();
          break;
        }
        contents.set(file.path, text);
      }
    }
    const trashed: PlannedWrite[] = [];
    const gone = new Set<string>();
    // Сначала самые глубокие: удаление дочерней заметки освобождает родительскую.
    for (const path of [...generatedCandidates].sort((a, b) => b.split('/').length - a.split('/').length)) {
      const content = contents.get(path);
      if (content === undefined) continue;
      if ((changes.get(path)?.owned ?? this.journal.links[path] ?? []).length) continue;
      const data = getFrontmatterData(content);
      const body = content.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
      const onlyPluginData = data?.['vc-generated'] === true && !body &&
        (getFrontmatter(content)?.text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
          .every((line) => /^vc-generated:\s*true$/.test(line) || /^Ссылки:\s*(?:\[\])?$/.test(line));
      if (!onlyPluginData) continue;
      const hasIncoming = [...contents].some(([source, text]) =>
        source !== path && !gone.has(source) && referencesNote(text, source, path, this.resolveLink));
      if (hasIncoming) continue;
      gone.add(path);
      const change = changes.get(path);
      trashed.push({ path, before: change?.before ?? content, after: content, targets: [],
        removedTargets: change?.removedTargets ?? [], owned: [], values: {}, trash: true });
      changes.delete(path);
    }

    return { writes: [...changes.values(), ...trashed], conflicts, selectedCount: selected.length };
  }

  async applyPlan(plan: Plan, isCancelled: () => boolean = () => false, onProgress: (done: number, total: number) => void = () => undefined): Promise<void> {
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
        skipped++; failedPaths.add(write.path); errors.push(`${write.path}: целевая заметка не была создана или обновлена`);
        completed++; onProgress(completed, plan.writes.length); continue;
      }
      try {
        if (write.trash) {
          const file = this.app.vault.getAbstractFileByPath(write.path);
          if (unlinkFailed || !(file instanceof TFile) || await this.readText(write.path) !== write.before) {
            skipped++; errors.push(`${write.path}: заметка оставлена (файл изменился или не все ссылки удалось убрать)`);
          } else {
            await this.app.vault.trash(file, false);
            deleted++;
            this.forgetFile(write.path);
            await this.savePluginData();
          }
          completed++; onProgress(completed, plan.writes.length);
          continue;
        }
        if (write.created) {
          if (this.app.vault.getAbstractFileByPath(write.path)) {
            skipped++; failedPaths.add(write.path);
            errors.push(`${write.path}: файл уже существует, создание отменено`);
            completed++; onProgress(completed, plan.writes.length);
            continue;
          }
          await this.app.vault.create(write.path, write.after);
          created++;
          this.journal.generatedNotes = [...new Set([...this.journal.generatedNotes, write.path])];
        } else {
          const abstract = this.app.vault.getAbstractFileByPath(write.path);
          if (!(abstract instanceof TFile)) { skipped++; failedPaths.add(write.path); errors.push(`${write.path}: файл исчез после предпросмотра`); completed++; onProgress(completed, plan.writes.length); continue; }
          const openEditors = this.getOpenEditors(write.path);
          if (openEditors.length > 0) {
            if (openEditors.some((view) => view.editor.getValue() !== write.before)) { skipped++; failedPaths.add(write.path); errors.push(`${write.path}: содержимое изменилось после предпросмотра`); completed++; onProgress(completed, plan.writes.length); continue; }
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
            if (!changed) { skipped++; failedPaths.add(write.path); errors.push(`${write.path}: содержимое изменилось после предпросмотра`); completed++; onProgress(completed, plan.writes.length); continue; }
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
        if (write.createdFrontmatter) this.journal.createdFrontmatter = [...new Set([...(this.journal.createdFrontmatter ?? []), write.path])];
        if (write.createdLinksProperty) this.journal.createdLinksProperty = [...new Set([...(this.journal.createdLinksProperty ?? []), write.path])];
        if (!write.owned.length) {
          this.journal.createdFrontmatter = (this.journal.createdFrontmatter ?? []).filter((path) => path !== write.path);
          this.journal.createdLinksProperty = (this.journal.createdLinksProperty ?? []).filter((path) => path !== write.path);
        }
        await this.savePluginData();
        appliedWrites.push(write);
      } catch (error) {
        skipped++; failedPaths.add(write.path);
        errors.push(`${write.path}: ${String(error)}`);
        console.error('[Folder Hierarchy] Apply error', write.path, error);
      }
      completed++;
      onProgress(completed, plan.writes.length);
    }
    await this.savePluginData();
    const conflictCount = plan.conflicts.length;
    const cancelled = isCancelled();
    const summary = `${cancelled ? 'Остановлено' : 'Готово'}. Создано: ${created}; изменено: ${modified}; в корзине: ${deleted}; пропущено: ${skipped}; конфликтов: ${conflictCount}.`;
    new Notice(summary, 10000);
    if (errors.length || conflictCount) {
      const lines = [...plan.conflicts.map((c) => `${c.path}: ${c.reason}`), ...errors];
      new ReportModal(this.app, 'Отчёт построения иерархии', summary, lines).open();
    }
    if (appliedWrites.length) window.setTimeout(() => this.verifyLinks({ ...plan, writes: appliedWrites }), 1200);
  }

  private forgetFile(path: string): void {
    delete this.journal.links[path];
    delete this.journal.values?.[path];
    delete this.journal.manual?.[path];
    this.journal.generatedNotes = this.journal.generatedNotes.filter((item) => item !== path);
    this.journal.createdFrontmatter = (this.journal.createdFrontmatter ?? []).filter((item) => item !== path);
    this.journal.createdLinksProperty = (this.journal.createdLinksProperty ?? []).filter((item) => item !== path);
  }

  private getOpenEditors(path: string): MarkdownView[] {
    const result: MarkdownView[] = [];
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.file?.path === path) result.push(view);
    });
    return result;
  }

  private verifyLinks(plan: Plan): void {
    const unresolved: string[] = [];
    for (const write of plan.writes) {
      if (!write.targets.length) continue;
      const resolved = this.app.metadataCache.resolvedLinks[write.path] ?? {};
      for (const target of write.targets) if (!resolved[target]) unresolved.push(`${write.path} → ${target}`);
    }
    if (unresolved.length) {
      new Notice(`Obsidian пока не подтвердил ${unresolved.length} связей в графе. Проверьте формат ссылок в настройках плагина.`, 10000);
      console.warn('[Folder Hierarchy] Links not confirmed in metadataCache.resolvedLinks:', unresolved);
    }
  }

  private async openBuilder(scopePath = '', mode: 'build' | 'remove' = 'build'): Promise<void> {
    const notice = new Notice('Сканирование файлов…', 0);
    try { await this.syncFromFiles(); }
    catch (error) { console.error('[Folder Hierarchy] Scan failed', error); }
    finally { notice.hide(); }
    const tree = this.buildTree(scopePath);
    if (!tree) { new Notice('В выбранной области нет Markdown-заметок.'); return; }
    new FolderBuilderModal(this.app, this, tree, mode).open();
  }

  async undoHierarchy(scopePath = ''): Promise<void> {
    await this.syncFromFiles();
    if (!Object.keys(this.journal.links).length && !this.journal.generatedNotes.length) {
      new Notice('В файлах нет связей иерархии, которые можно удалить.');
      return;
    }
    await this.openBuilder(scopePath, 'remove');
  }

}

class FolderBuilderModal extends Modal {
  private plugin: FolderHierarchyPlugin;
  private root: FolderNode;
  private selected = new Set<string>();
  private pickedFiles = new Set<string>();
  /** Цели, выбранные перетаскиванием в этом окне и ещё не записанные. */
  private overrides = new Map<string, string>();
  /** Папки, отмеченные автоматически из-за отмеченного файла: снимаются вместе с последним файлом. */
  private autoFolders = new Set<string>();
  /** Источники, у которых связь убрана кнопкой и ещё не записана. */
  private unlink = new Set<string>();
  private cancelDrag: (() => void) | null = null;
  private renderPending = false;
  private fileLimits = new Map<string, number>();
  private graphFilter = new Set<Category>();
  /** Строки, уже показанные текущим фильтром: снятый флажок не должен сразу прятать строку. */
  private stickyRows = new Set<string>();
  private filtersEl!: HTMLElement;
  private disposeLines: () => void = () => undefined;
  private search = '';
  private plan: Plan | null = null;
  private previewEl!: HTMLElement;
  private summaryEl!: HTMLElement;
  private createButton!: HTMLButtonElement;
  private treeEl!: HTMLElement;
  private busy = false;
  private applying = false;
  private refreshQueued = false;
  private cancelRequested = false;
  private cancelButton!: HTMLButtonElement;

  constructor(app: App, plugin: FolderHierarchyPlugin, root: FolderNode, private mode: 'build' | 'remove' = 'build') {
    super(app);
    this.plugin = plugin;
    this.root = root;

    // В режиме построения показываем фактическое состояние связей сразу:
    // уже связанные заметки должны быть отмечены, чтобы повторное открытие
    // окна не выглядело так, будто связи отсутствуют.
    if (this.mode === 'build') {
      const initializeSelection = (node: FolderNode): void => {
        if ((plugin.journal.links[node.notePath] ?? []).length > 0) {
          this.setFolder(node, true);
        }
        for (const file of this.filesOf(node)) {
          if (file.path !== node.notePath && (plugin.journal.links[file.path] ?? []).length > 0) {
            this.pickedFiles.add(file.path);
          }
        }
        node.children.forEach(initializeSelection);
      };
      initializeSelection(root);
    }

    // Сначала раскрыт только верхний уровень: иначе список файлов слишком длинный.
    const collapse = (node: FolderNode): void => { node.expanded = node === root; node.children.forEach(collapse); };
    collapse(root);
    // Ветки, где уже есть связи, раскрываем, чтобы они были видны сразу.
    const linked = (path: string): boolean => (plugin.journal.links[path] ?? []).length > 0;
    const reveal = (node: FolderNode): boolean => {
      const inFiles = node.files.some((file) => file.path !== node.notePath && linked(file.path));
      const inChildren = node.children.map((child) => reveal(child) || linked(child.notePath)).some(Boolean);
      if (inFiles || inChildren) node.expanded = true;
      return inFiles || inChildren;
    };
    reveal(root);
  }

  onOpen(): void {
    this.modalEl.addClass('folder-hierarchy-modal');
    this.titleEl.setText(this.mode === 'build' ? 'Построить иерархию папок' : 'Удалить связи иерархии');
    const { contentEl } = this;
    contentEl.empty();
    const toolbar = contentEl.createDiv({ cls: 'fh-toolbar' });
    const search = toolbar.createEl('input', { type: 'search', placeholder: 'Поиск папок и файлов…', cls: 'fh-search' });
    search.addEventListener('input', () => { this.search = search.value.toLowerCase(); this.renderTree(); });
    this.modalEl.addEventListener('keydown', (event: KeyboardEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== 'checkbox' || !this.treeEl.contains(target)) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        const node = this.findNode(this.root, target.dataset.key ?? '');
        if (!node) return;
        event.preventDefault();
        node.expanded = event.key === 'ArrowRight';
        this.renderTree(target.dataset.key);
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const checkboxes = Array.from(this.treeEl.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
      const next = checkboxes[checkboxes.indexOf(target) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) { event.preventDefault(); next.focus(); }
    });
    this.addToolbarButton(toolbar, 'Выделить всё', () => this.setAll(true));
    this.addToolbarButton(toolbar, 'Снять всё', () => this.setAll(false));
    this.addToolbarButton(toolbar, 'Развернуть всё', () => this.setExpanded(this.root, true));
    this.addToolbarButton(toolbar, 'Свернуть всё', () => this.setExpanded(this.root, false));

    contentEl.createDiv({ cls: 'fh-hint', text: this.mode === 'build'
      ? 'Флажок папки отмечает всё внутри. Alt+щелчок — только эту папку и её файлы. Отдельные папки и файлы можно снять или отметить.'
      : 'Флажок папки отмечает всё внутри. Alt+щелчок — только эту папку и её файлы. Выбор файла удаляет только его связи.' });
    if (this.mode === 'build') contentEl.createDiv({ cls: 'fh-hint', text: 'Чтобы связать с любой папкой выше, потяните мышью точку слева от строки на нужную папку.' });
    const layout = contentEl.createDiv({ cls: 'fh-layout' });
    const left = layout.createDiv({ cls: 'fh-left' });
    this.filtersEl = left.createDiv({ cls: 'fh-graph-filters' });
    const legend = left.createDiv({ cls: 'fh-graph-legend' });
    for (const [cls, text] of [['new', 'новая связь'], ['kept', 'уже есть'], ['removed', 'будет удалена']]) {
      const item = legend.createSpan({ cls: 'fh-legend-item' });
      item.createSpan({ cls: `fh-legend-line fh-legend-${cls}` });
      item.createSpan({ text });
    }
    this.treeEl = left.createDiv({ cls: 'fh-tree' });
    const right = layout.createDiv({ cls: 'fh-right' });
    this.summaryEl = right.createDiv({ cls: 'fh-summary' });
    right.createEl('h3', { text: 'Изменения' });
    this.previewEl = right.createDiv({ cls: 'fh-preview' });
    const footer = contentEl.createDiv({ cls: 'fh-footer' });
    this.cancelButton = footer.createEl('button', { text: 'Отмена' });
    this.cancelButton.addEventListener('click', () => { if (this.applying) this.cancelRequested = true; else this.close(); });
    this.createButton = footer.createEl('button', { text: this.actionLabel(), cls: this.mode === 'build' ? 'mod-cta' : 'mod-warning' });
    this.createButton.disabled = true;
    this.createButton.addEventListener('click', () => void this.apply());
    this.renderTree();
    void this.refreshPlan();
  }

  onClose(): void { this.cancelDrag?.(); this.disposeLines(); this.contentEl.empty(); }

  /** Esc и крестик во время записи только останавливают её. */
  close(): void {
    // Esc во время перетаскивания отменяет только его.
    if (this.cancelDrag) { this.cancelDrag(); return; }
    if (this.applying) { this.cancelRequested = true; return; }
    super.close();
  }

  private actionLabel(): string { return this.mode === 'build' ? 'Создать' : 'Удалить связи'; }

  private addToolbarButton(parent: HTMLElement, label: string, action: () => void): void {
    const button = parent.createEl('button', { text: label });
    button.addEventListener('click', action);
  }

  private filesOf(node: FolderNode): TFile[] {
    return node.files.filter((file) => file.path !== node.notePath).sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
  }

  private findNode(node: FolderNode, key: string): FolderNode | null {
    if (key === `d:${node.path}`) return node;
    for (const child of node.children) {
      const found = this.findNode(child, key);
      if (found) return found;
    }
    return null;
  }

  private setFolder(node: FolderNode, value: boolean): void {
    this.autoFolders.delete(node.path);
    node.selected = value;
    if (value) { this.selected.add(node.path); return; }
    this.selected.delete(node.path);
    this.overrides.delete(node.notePath);
    // Если заметка этой папки ещё не существует, ручные связи на неё теряют смысл.
    if (!this.app.vault.getAbstractFileByPath(node.notePath)) {
      for (const [source, target] of this.overrides) if (target === node.notePath) this.overrides.delete(source);
    }
  }

  /** Папка вместе со своими файлами; deep — вместе со всеми вложенными. */
  private setBranch(node: FolderNode, value: boolean, deep: boolean): void {
    this.setFolder(node, value);
    for (const file of this.filesOf(node)) {
      if (value) { this.pickedFiles.add(file.path); this.unlink.delete(file.path); }
      else { this.pickedFiles.delete(file.path); this.overrides.delete(file.path); }
    }
    if (value) this.unlink.delete(node.notePath);
    if (deep) node.children.forEach((child) => this.setBranch(child, value, true));
  }

  private setFile(node: FolderNode, path: string, value: boolean): void {
    if (!value) {
      this.pickedFiles.delete(path);
      this.overrides.delete(path);
      if (this.autoFolders.has(node.path) && !this.filesOf(node).some((file) => this.pickedFiles.has(file.path))) {
        this.setFolder(node, false);
      }
      return;
    }
    this.pickedFiles.add(path);
    this.unlink.delete(path);
    // При построении файлу нужна заметка его папки; при удалении выбор файла папку не затрагивает.
    if (this.mode === 'build' && !this.selected.has(node.path)) {
      this.setFolder(node, true);
      this.autoFolders.add(node.path);
    }
  }

  /** Бросили связь от source (заметка папки node или файл в ней) на папку target. */
  private linkTo(node: FolderNode, source: string, isFolder: boolean, target: FolderNode): void {
    if (isFolder) this.setFolder(node, true);
    else this.setFile(node, source, true);
    if (!this.app.vault.getAbstractFileByPath(target.notePath)) this.setFolder(target, true);
    this.chooseTarget(source, (isFolder ? node.parent! : node).notePath, target.notePath);
    // Обычная связь вверх требует выбранного или уже связанного родителя.
    if (isFolder && target === node.parent) this.setFolder(target, true);
  }

  private chooseTarget(source: string, usual: string, target: string): void {
    this.unlink.delete(source);
    // Возврат к обычной цели нужно запомнить, только если раньше была записана другая.
    if (target !== usual || this.plugin.journal.manual?.[source]) this.overrides.set(source, target);
    else this.overrides.delete(source);
  }

  /** Подпись ручной связи с кнопкой возврата к обычной и перетаскивание от точки строки. */
  private addLinkControls(
    canvas: HTMLElement, row: HTMLElement, anchor: HTMLElement, node: FolderNode, source: string, isFolder: boolean,
  ): void {
    if (this.mode !== 'build') return;
    const usual = isFolder ? node.parent : node;
    if (!usual) return;
    const apply = (): void => { this.renderTree(); void this.refreshPlan(); };

    const manual = this.plugin.manualTarget(source, usual.notePath, isFolder, this.overrides);
    if (manual) {
      const badge = row.createSpan({ cls: 'fh-manual', text: `вручную → ${manual.split('/').pop()!.replace(/\.md$/i, '')}` });
      badge.title = manual;
      const reset = badge.createEl('button', {
        text: '✕', cls: 'fh-manual-reset', attr: { type: 'button', 'aria-label': `Вернуть обычную связь: ${source}` },
      });
      reset.addEventListener('click', () => {
        if (this.applying) return;
        if (isFolder) this.setFolder(node, true); else this.setFile(node, source, true);
        this.chooseTarget(source, usual.notePath, usual.notePath);
        apply();
      });
    }

    if ((this.plugin.journal.links[source] ?? []).length > 0) {
      const pending = this.unlink.has(source);
      const button = row.createEl('button', {
        text: pending ? '↶ оставить связь' : '✕ убрать связь', cls: `fh-unlink${pending ? ' is-pending' : ''}`,
        attr: { type: 'button', 'aria-label': `${pending ? 'Оставить' : 'Убрать'} связь: ${source}` },
      });
      button.addEventListener('click', () => {
        if (this.applying) return;
        if (pending) this.unlink.delete(source); else this.unlink.add(source);
        apply();
      });
    }

    const targets = new Map<string, FolderNode>();
    for (let folder: FolderNode | null = usual; folder; folder = folder.parent) targets.set(`d:${folder.path}`, folder);
    anchor.classList.add('fh-drag-handle');
    anchor.title = 'Потяните на папку выше, чтобы связать с ней';
    enableLinkDrag({
      tree: this.treeEl, canvas, handle: anchor, targets: new Set(targets.keys()),
      onStart: (cancel) => { this.cancelDrag = cancel; },
      onEnd: (key) => {
        this.cancelDrag = null;
        const target = key && !this.applying ? targets.get(key) : undefined;
        if (target) { this.linkTo(node, source, isFolder, target); apply(); }
        else if (this.renderPending) this.renderTree();
      },
    });
  }

  private countBranch(node: FolderNode): { folders: number; pickedFolders: number; files: number; pickedFiles: number } {
    const files = this.filesOf(node);
    const total = {
      folders: 1, pickedFolders: this.selected.has(node.path) ? 1 : 0,
      files: files.length, pickedFiles: files.filter((file) => this.pickedFiles.has(file.path)).length,
    };
    for (const child of node.children) {
      const part = this.countBranch(child);
      total.folders += part.folders; total.pickedFolders += part.pickedFolders;
      total.files += part.files; total.pickedFiles += part.pickedFiles;
    }
    return total;
  }

  private setAll(value: boolean): void {
    if (this.applying) return;
    this.setBranch(this.root, value, true);
    if (!value) this.overrides.clear();
    this.renderTree();
    void this.refreshPlan();
  }

  private setExpanded(node: FolderNode, value: boolean): void {
    const walk = (current: FolderNode): void => { current.expanded = value; current.children.forEach(walk); };
    walk(node);
    if (!value) node.expanded = true;
    this.renderTree();
  }

  private folderStatus(node: FolderNode, targets: Set<string>): [string, string] {
    const note = this.app.vault.getAbstractFileByPath(node.notePath);
    if (note && !(note instanceof TFile)) return ['конфликт', 'conflict'];
    const journal = this.plugin.journal;
    const member = !!note && (journal.generatedNotes.includes(node.notePath) ||
      (journal.links[node.notePath] ?? []).length > 0 || targets.has(node.notePath));
    if (!member) return note ? ['не связана', 'exists'] : ['новая', 'new'];
    const files = this.filesOf(node);
    const linked = files.filter((file) => (journal.links[file.path] ?? [])
      .some((target) => target === node.notePath || target === journal.manual?.[file.path])).length;
    return linked === files.length ? ['связана', 'linked'] : [`связано ${linked} из ${files.length}`, 'partial'];
  }

  private addCheckbox(row: HTMLElement, key: string, label: string, checked: boolean, mixed: boolean, onClick: (alt: boolean) => void): void {
    const check = row.createEl('input', { type: 'checkbox', cls: 'fh-check', attr: { 'aria-label': label } });
    check.dataset.key = key;
    check.checked = checked;
    check.indeterminate = mixed;
    check.disabled = this.applying;
    check.addEventListener('click', (event: MouseEvent) => {
      if (this.applying) return;
      const alt = event.altKey;
      // Состояние меняем после обработки щелчка, иначе браузер перезапишет флажок.
      window.setTimeout(() => {
        onClick(alt);
        this.renderTree(key);
        void this.refreshPlan();
      }, 0);
    });
  }

  private renderTree(focusKey?: string): void {
    if (!this.treeEl) return;
    if (this.cancelDrag) { this.renderPending = true; return; }
    this.renderPending = false;
    const scroll = this.treeEl.scrollTop;
    const active = typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null;
    if (!focusKey && active && this.treeEl.contains?.(active)) focusKey = active.dataset.key;
    this.disposeLines();
    this.treeEl.empty();
    const canvas = this.treeEl.createDiv({ cls: 'fh-tree-canvas' });
    const { model, order, colors } = this.linkModel();
    const filtering = this.graphFilter.size > 0;
    const { matched, shown } = filterPaths(model, this.graphFilter);
    if (filtering) shown.forEach((path) => this.stickyRows.add(path));
    const passes = (path: string): boolean => !filtering || this.stickyRows.has(path);
    const branchPasses = (node: FolderNode): boolean => passes(node.notePath) ||
      this.filesOf(node).some((file) => passes(file.path)) || node.children.some(branchPasses);
    const lineNodes = new Map<string, TreeNode>();
    const inTree = new Set(order);
    const register = (path: string, row: HTMLElement, anchor: HTMLElement, folder: boolean): void => {
      lineNodes.set(path, { row, anchor, folder, color: colors.get(path) ?? null });
      if (filtering && !matched.has(path)) row.classList.add('is-context');
      // Цель вне дерева (выше выбранной области или старый путь) линией не показать.
      for (const edge of model.edges) {
        if (edge.source !== path || inTree.has(edge.target)) continue;
        row.createSpan({
          cls: `fh-outside fh-outside-${edge.state}`,
          text: `${edge.state === 'removed' ? 'убрать связь' : 'связь'} → ${edge.target}`,
        });
      }
    };
    const targets = new Set(Object.values(this.plugin.journal.links).flat());
    const query = this.search.trim();

    const render = (node: FolderNode, parent: HTMLElement): void => {
      if (query && !this.hasMatch(node)) return;
      if (!branchPasses(node)) return;
      const pathLabel = node.path || this.app.vault.getName();
      const folderMatches = !!query && pathLabel.toLowerCase().includes(query);
      const allFiles = this.filesOf(node);
      const files = (query && !folderMatches ? allFiles.filter((file) => file.path.toLowerCase().includes(query)) : allFiles)
        .filter((file) => passes(file.path));
      const expandable = node.children.length > 0 || allFiles.length > 0;
      // При поиске ветки с совпадениями раскрываются временно.
      const isOpen = expandable && (!!query || node.expanded);
      const toggle = (): void => { node.expanded = !node.expanded; this.renderTree(); };

      const item = parent.createDiv({ cls: 'fh-tree-item' });
      const count = this.countBranch(node);
      const total = count.folders + count.files;
      const picked = count.pickedFolders + count.pickedFiles;
      const own = this.selected.has(node.path);
      const mixed = picked > 0 && picked < total;
      const row = item.createDiv({ cls: `fh-tree-row${own ? ' is-selected' : ''}` });

      const anchor = row.createSpan({ cls: 'fh-node' });
      const arrow = row.createSpan({ cls: 'fh-arrow', text: expandable ? (isOpen ? '▾' : '▸') : '' });
      if (expandable) arrow.addEventListener('click', toggle);
      const folderIcon = row.createEl('button', {
        cls: `fh-folder-icon ${isOpen ? 'is-open' : 'is-closed'}${expandable ? ' is-expandable' : ' is-leaf'}`,
        attr: { type: 'button', 'aria-label': isOpen ? 'Свернуть папку' : 'Развернуть папку', 'aria-expanded': String(isOpen) },
      });
      setIcon(folderIcon, isOpen ? 'folder-open' : 'folder-closed');
      if (expandable) folderIcon.addEventListener('click', toggle);
      else folderIcon.disabled = true;

      this.addCheckbox(row, `d:${node.path}`, `Папка ${pathLabel}`, picked === total, mixed, (alt) => {
        if (alt) this.setBranch(node, !this.selected.has(node.path), false);
        else this.setBranch(node, picked < total, true);
      });
      const label = row.createSpan({ cls: 'fh-folder-name', text: node.name });
      label.title = pathLabel;
      if (expandable) label.addEventListener('click', toggle);

      if (mixed) {
        const parts: string[] = [];
        if (count.folders > 1) parts.push(`папки ${count.pickedFolders}/${count.folders}`);
        if (count.files) parts.push(`файлы ${count.pickedFiles}/${count.files}`);
        row.createSpan({ cls: 'fh-selection', text: `выбрано: ${parts.join(', ')}` });
        if (!own) row.createSpan({ cls: 'fh-selection fh-selection-off', text: 'сама папка не выбрана' });
      } else {
        row.createSpan({ cls: 'fh-folder-count', text: `файлов: ${allFiles.length}` });
      }
      const planned = model.nodes.get(node.notePath)?.state;
      let [status, statusClass] = this.folderStatus(node, targets);
      if (planned === 'create') [status, statusClass] = ['будет создана', 'new'];
      if (planned === 'trash') [status, statusClass] = ['в корзину', 'conflict'];
      row.createSpan({ cls: `fh-status fh-status-${statusClass}`, text: status });
      if (!isOpen) {
        // Свёрнутая ветка не должна скрывать, что внутри неё что-то изменится.
        const inside = countCategories(this.branchPaths(node).slice(1), model);
        const existing = this.branchPaths(node).slice(1).filter((path) => (this.plugin.journal.links[path] ?? []).length).length;
        const parts = [
          existing ? `связей ${existing}` : '',
          inside.new ? `новых ${inside.new}` : '', inside.changed ? `изменений ${inside.changed}` : '',
          inside.removed ? `удалений ${inside.removed}` : '',
        ].filter(Boolean);
        if (parts.length) row.createSpan({ cls: 'fh-inside', text: `внутри: ${parts.join(' · ')}` });
      }
      row.dataset.drop = `d:${node.path}`;
      this.addLinkControls(canvas, row, anchor, node, node.notePath, true);
      register(node.notePath, row, anchor, true);

      if (!isOpen) return;
      const children = item.createDiv({ cls: 'fh-tree-children' });
      node.children.forEach((child) => render(child, children));

      const limit = this.fileLimits.get(node.path) ?? 200;
      for (const file of files.slice(0, limit)) {
        const isPicked = this.pickedFiles.has(file.path);
        const fileRow = children.createDiv({ cls: 'fh-tree-item' })
          .createDiv({ cls: `fh-tree-row fh-file-row${isPicked ? ' is-selected' : ''}` });
        const fileAnchor = fileRow.createSpan({ cls: 'fh-node' });
        fileRow.createSpan({ cls: 'fh-arrow' });
        setIcon(fileRow.createSpan({ cls: 'fh-file-icon' }), 'file-text');
        this.addCheckbox(fileRow, `f:${file.path}`, `Файл ${file.path}`, isPicked, false,
          () => this.setFile(node, file.path, !this.pickedFiles.has(file.path)));
        const name = fileRow.createSpan({ cls: 'fh-folder-name', text: file.name.replace(/\.md$/i, '') });
        name.title = file.path;
        name.addEventListener('click', () => {
          if (this.applying) return;
          this.setFile(node, file.path, !this.pickedFiles.has(file.path));
          this.renderTree(`f:${file.path}`);
          void this.refreshPlan();
        });
        if ((this.plugin.journal.links[file.path] ?? []).length) fileRow.createSpan({ cls: 'fh-status fh-status-linked', text: 'связан' });
        this.addLinkControls(canvas, fileRow, fileAnchor, node, file.path, false);
        register(file.path, fileRow, fileAnchor, false);
      }
      if (files.length > limit) {
        const more = children.createEl('button', { cls: 'fh-more', text: `Показать ещё (${files.length - limit})` });
        more.addEventListener('click', () => { this.fileLimits.set(node.path, limit + 500); this.renderTree(); });
      }
    };

    render(this.root, canvas);
    if (query && !this.hasMatch(this.root)) canvas.createEl('p', { text: 'Ничего не найдено.' });
    else if (!branchPasses(this.root)) canvas.createEl('p', { text: 'Для выбранных фильтров ничего нет.' });
    this.disposeLines = drawTreeLines(canvas, lineNodes, model.edges);
    this.renderFilters(countCategories(order, model));
    this.treeEl.scrollTop = scroll;
    if (focusKey) {
      Array.from(this.treeEl.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
        .find((box) => box.dataset.key === focusKey)?.focus({ preventScroll: true });
    }
  }

  /** Пути ветки в порядке дерева; первым идёт путь заметки самой папки. */
  private branchPaths(node: FolderNode): string[] {
    return [node.notePath, ...this.filesOf(node).map((file) => file.path),
      ...node.children.flatMap((child) => this.branchPaths(child))];
  }

  private linkModel(): { model: LinkModel; order: string[]; colors: Map<string, number> } {
    const order = this.branchPaths(this.root);
    const model = computeLinks(new Set(order), this.plugin.journal.links, this.plan?.writes ?? []);
    // Цвет закрепляется за папкой и не меняется при сворачивании и фильтрации.
    const colors = new Map<string, number>();
    let next = 0;
    const walk = (node: FolderNode): void => {
      colors.set(node.notePath, next++ % COLOR_COUNT);
      node.children.forEach(walk);
    };
    walk(this.root);
    const targets = new Set(model.edges.map((edge) => edge.target));
    for (const path of colors.keys()) if (!targets.has(path)) colors.delete(path);
    return { model, order, colors };
  }

  private renderFilters(counts: Record<Category, number>): void {
    const focused = typeof document === 'undefined' ? undefined : (document.activeElement as HTMLElement | null)?.dataset?.filter;
    this.filtersEl.empty();
    this.filtersEl.createSpan({ cls: 'fh-filter-title', text: 'Показывать только:' });
    const filters: Array<[Category, string]> = [['new', 'Новые'], ['changed', 'Изменения'], ['removed', 'Удаления']];
    for (const [category, text] of filters) {
      const label = this.filtersEl.createEl('label', { cls: 'fh-filter' });
      const box = label.createEl('input', { type: 'checkbox', cls: 'fh-check' });
      box.checked = this.graphFilter.has(category);
      box.dataset.filter = category;
      box.addEventListener('change', () => {
        if (box.checked) this.graphFilter.add(category); else this.graphFilter.delete(category);
        this.stickyRows.clear();
        if (this.graphFilter.size) this.expandMatches();
        this.renderTree();
      });
      label.createSpan({ text: `${text} (${counts[category]})` });
      if (focused === category) box.focus?.({ preventScroll: true });
    }
  }

  /** Один раз раскрывает ветки с подходящими строками; потом их можно свернуть. */
  private expandMatches(): void {
    const { matched } = filterPaths(this.linkModel().model, this.graphFilter);
    const walk = (node: FolderNode): boolean => {
      const inFiles = this.filesOf(node).some((file) => matched.has(file.path));
      const inChildren = node.children.map(walk).some(Boolean);
      if (inFiles || inChildren) node.expanded = true;
      return inFiles || inChildren || matched.has(node.notePath);
    };
    walk(this.root);
  }

  private hasMatch(node: FolderNode): boolean {
    const query = this.search.trim();
    if (!query) return true;
    return (node.path || node.name).toLowerCase().includes(query) ||
      node.files.some((file) => file.path !== node.notePath && file.path.toLowerCase().includes(query)) ||
      node.children.some((child) => this.hasMatch(child));
  }

  private async refreshPlan(): Promise<void> {
    if (this.busy) { this.refreshQueued = true; return; }
    this.busy = true;
    this.createButton.disabled = true;
    // Прежняя сводка остаётся на экране, пока считается новая.
    if (!this.plan) this.summaryEl.setText('Расчёт предпросмотра…');
    const snapshot = this.cloneTree(this.root, null);
    const picked = new Set(this.pickedFiles);
    const overrides = new Map(this.overrides);
    const unlink = new Set(this.unlink);
    try {
      this.plan = this.mode === 'build'
        ? await this.plugin.buildPlan(snapshot, picked, overrides, unlink)
        : await this.plugin.buildUndoPlan(snapshot, picked);
      const selectedCount = this.plan.selectedCount;
      const createCount = this.plan.writes.filter((write) => write.created).length;
      const trashCount = this.plan.writes.filter((write) => write.trash).length;
      const modifyCount = this.plan.writes.filter((write) => !write.created && !write.trash).length;
      this.summaryEl.setText(`Выбрано папок: ${selectedCount}\nВыбрано файлов: ${picked.size}\nНовых заметок: ${createCount}\nИзменяемых файлов: ${modifyCount}\nВ корзину: ${trashCount}\nКонфликтов: ${this.plan.conflicts.length}`);
      const scroll = this.previewEl.scrollTop;
      this.previewEl.empty();
      this.renderPreview(this.plan);
      this.previewEl.scrollTop = scroll;
      this.renderTree();
      this.createButton.disabled = this.plan.writes.length === 0;
    } catch (error) {
      this.previewEl.empty();
      this.summaryEl.setText(`Ошибка расчёта: ${String(error)}`);
      this.createButton.disabled = true;
    } finally {
      this.busy = false;
      if (this.refreshQueued) { this.refreshQueued = false; void this.refreshPlan(); }
    }
  }

  private renderPreview(plan: Plan): void {
    // Конфликты видны на обеих вкладках.
    for (const conflict of plan.conflicts) {
      const item = this.previewEl.createDiv({ cls: 'fh-conflict' });
      item.createEl('strong', { text: conflict.path });
      item.createEl('div', { text: conflict.reason });
    }
      if (!plan.writes.length) this.previewEl.createEl('p', { text: 'Изменений нет.' });
      for (const write of plan.writes) {
        const item = this.previewEl.createDiv({ cls: 'fh-preview-item' });
        item.createEl('strong', { text: write.path });
        const changes: string[] = [];
        if (write.trash) changes.push('Созданная плагином пустая заметка будет отправлена в корзину');
        else if (write.created) changes.push('Будет создана заметка папки');
        else {
          if (write.targets.length) changes.push(`Добавить или обновить: ${write.targets.join(', ')}`);
          if (write.removedTargets.length) changes.push(`${this.mode === 'build' ? 'Удалить устаревшие связи плагина' : 'Удалить связи'}: ${write.removedTargets.join(', ')}`);
        }
        item.createEl('div', { text: changes.join(' · ') });
      }
  }

  private cloneTree(node: FolderNode, parent: FolderNode | null): FolderNode {
    const copy: FolderNode = { ...node, files: [...node.files], children: [], parent, implicit: this.autoFolders.has(node.path) };
    copy.children = node.children.map((child) => this.cloneTree(child, copy));
    return copy;
  }

  private async apply(): Promise<void> {
    if (!this.plan || this.createButton.disabled || this.busy) return;
    this.busy = true;
    this.applying = true;
    this.cancelRequested = false;
    this.createButton.disabled = true;
    this.createButton.setText('Выполняется…');
    this.cancelButton.setText('Остановить');
    this.renderTree();
    try {
      await this.plugin.applyPlan(this.plan, () => this.cancelRequested, (done, total) => {
        this.summaryEl.setText(`Применение: ${done} из ${total}`);
      });
    } catch (error) {
      console.error('[Folder Hierarchy] Apply failed', error);
      new Notice(`Ошибка применения: ${String(error)}`, 10000);
    } finally {
      this.applying = false;
      this.close();
    }
  }
}

class ReportModal extends Modal {
  constructor(app: App, title: string, summary: string, lines: string[]) {
    super(app);
    this.titleEl.setText(title);
    this.contentEl.createEl('p', { text: summary });
    const list = this.contentEl.createEl('ul');
    lines.forEach((line) => list.createEl('li', { text: line }));
  }
}

class FolderHierarchySettingTab extends PluginSettingTab {
  plugin: FolderHierarchyPlugin;
  constructor(app: App, plugin: FolderHierarchyPlugin) { super(app, plugin); this.plugin = plugin; }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl('h2', { text: 'Иерархия папок' });
    new Setting(containerEl)
      .setName('Формат ссылок')
      .setDesc('Markdown — формат по умолчанию. Если Obsidian не добавляет связи из свойства, переключите на wikilinks.')
      .addDropdown((dropdown) => dropdown
        .addOption('markdown', 'Markdown с кодированием: [Имя](%D0%9F…/…md)')
        .addOption('markdown-plain', 'Markdown читаемый: [Имя](Путь/Файл.md)')
        .addOption('wikilink', 'Wikilink: [[Путь/Файл|Имя]]')
        .setValue(this.plugin.settings.linkFormat)
        .onChange(async (value: string) => { this.plugin.settings.linkFormat = value as LinkFormat; await this.plugin.savePluginData(); }));
    new Setting(containerEl)
      .setName('Исключённые папки')
      .setDesc('Названия папок через запятую. Совпадение исключает папку и всё её содержимое.')
      .addTextArea((text) => text
        .setValue(this.plugin.settings.excludeFolders.join(', '))
        .onChange(async (value: string) => { this.plugin.settings.excludeFolders = value.split(',').map((part: string) => part.trim()).filter(Boolean); await this.plugin.savePluginData(); }));
    containerEl.createEl('p', { text: 'Плагин проверяет результат через metadataCache.resolvedLinks. Если связь не появилась, откройте настройки и попробуйте другой формат.' });
  }
}
