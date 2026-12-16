import { App, Modal, Notice, TFile, setIcon } from 'obsidian';
import { enableLinkDrag } from './drag-link';
import { Category, COLOR_COUNT, computeLinks, countCategories, filterPaths, LinkModel } from './graph';
import { getStrings } from './i18n';
import { drawTreeLines, TreeNode } from './tree-lines';
import type FolderHierarchyPlugin from './main';
import type { FolderNode, Plan } from './types';

export class ReportModal extends Modal {
  constructor(app: App, title: string, summary: string, lines: string[]) {
    super(app);
    this.titleEl.setText(title);
    this.contentEl.createEl('p', { text: summary });
    const list = this.contentEl.createEl('ul');
    lines.forEach((line) => list.createEl('li', { text: line }));
  }
}

export class FolderBuilderModal extends Modal {
  private plugin: FolderHierarchyPlugin;
  private root: FolderNode;
  private selected = new Set<string>();
  private pickedFiles = new Set<string>();
  /** Targets chosen via drag-to-link in this dialog and not yet written. */
  private overrides = new Map<string, string>();
  /** Folders auto-selected due to a selected child file; cleared when the last file is unchecked. */
  private autoFolders = new Set<string>();
  /** Sources whose link was explicitly removed via row button and not yet written. */
  private unlink = new Set<string>();
  private cancelDrag: (() => void) | null = null;
  private renderPending = false;
  private fileLimits = new Map<string, number>();
  private graphFilter = new Set<Category>();
  /** Rows already shown under the active filter: unchecking does not immediately hide the row. */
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

    // Pre-select existing hierarchy links in build mode so reopening the modal reflects current state.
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

    // Collapse deeper branches initially so large vaults remain scannable.
    const collapse = (node: FolderNode): void => {
      node.expanded = node === root;
      node.children.forEach(collapse);
    };
    collapse(root);

    // Expand branches that already contain hierarchy links.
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
    const s = getStrings();
    this.modalEl.addClass('folder-hierarchy-modal');
    this.titleEl.setText(this.mode === 'build' ? s.commandBuild : s.commandUndo);
    const { contentEl } = this;
    contentEl.empty();

    const toolbar = contentEl.createDiv({ cls: 'fh-toolbar' });
    const search = toolbar.createEl('input', { type: 'search', placeholder: s.searchPlaceholder, cls: 'fh-search' });
    search.addEventListener('input', () => {
      this.search = search.value.toLowerCase();
      this.renderTree();
    });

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
      if (next) {
        event.preventDefault();
        next.focus();
      }
    });

    this.addToolbarButton(toolbar, s.selectAll, () => this.setAll(true));
    this.addToolbarButton(toolbar, s.deselectAll, () => this.setAll(false));
    this.addToolbarButton(toolbar, s.expandAll, () => this.setExpanded(this.root, true));
    this.addToolbarButton(toolbar, s.collapseAll, () => this.setExpanded(this.root, false));

    contentEl.createDiv({ cls: 'fh-hint', text: this.mode === 'build' ? s.hintBuild : s.hintRemove });
    if (this.mode === 'build') contentEl.createDiv({ cls: 'fh-hint', text: s.hintDrag });

    const layout = contentEl.createDiv({ cls: 'fh-layout' });
    const left = layout.createDiv({ cls: 'fh-left' });
    this.filtersEl = left.createDiv({ cls: 'fh-graph-filters' });
    const legend = left.createDiv({ cls: 'fh-graph-legend' });
    for (const [cls, text] of [['new', s.legendNew], ['kept', s.legendKept], ['removed', s.legendRemoved]] as const) {
      const item = legend.createSpan({ cls: 'fh-legend-item' });
      item.createSpan({ cls: `fh-legend-line fh-legend-${cls}` });
      item.createSpan({ text });
    }
    this.treeEl = left.createDiv({ cls: 'fh-tree' });

    const right = layout.createDiv({ cls: 'fh-right' });
    this.summaryEl = right.createDiv({ cls: 'fh-summary' });
    right.createEl('h3', { text: s.changesHeading });
    this.previewEl = right.createDiv({ cls: 'fh-preview' });

    const footer = contentEl.createDiv({ cls: 'fh-footer' });
    this.cancelButton = footer.createEl('button', { text: s.cancel });
    this.cancelButton.addEventListener('click', () => {
      if (this.applying) this.cancelRequested = true;
      else this.close();
    });
    this.createButton = footer.createEl('button', {
      text: this.actionLabel(),
      cls: this.mode === 'build' ? 'mod-cta' : 'mod-warning',
    });
    this.createButton.disabled = true;
    this.createButton.addEventListener('click', () => void this.apply());

    this.renderTree();
    void this.refreshPlan();
  }

  onClose(): void {
    this.cancelDrag?.();
    this.disposeLines();
    this.contentEl.empty();
  }

  /** Pressing Esc or closing while applying requests cancellation after the current file. */
  close(): void {
    if (this.cancelDrag) {
      this.cancelDrag();
      return;
    }
    if (this.applying) {
      this.cancelRequested = true;
      return;
    }
    super.close();
  }

  private actionLabel(): string {
    const s = getStrings();
    return this.mode === 'build' ? s.create : s.removeLinks;
  }

  private addToolbarButton(parent: HTMLElement, label: string, action: () => void): void {
    const button = parent.createEl('button', { text: label });
    button.addEventListener('click', action);
  }

  private filesOf(node: FolderNode): TFile[] {
    return node.files
      .filter((file) => file.path !== node.notePath)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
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
    if (value) {
      this.selected.add(node.path);
      return;
    }
    this.selected.delete(node.path);
    this.overrides.delete(node.notePath);
    if (!this.app.vault.getAbstractFileByPath(node.notePath)) {
      for (const [source, target] of this.overrides) {
        if (target === node.notePath) this.overrides.delete(source);
      }
    }
  }

  private setBranch(node: FolderNode, value: boolean, deep: boolean): void {
    this.setFolder(node, value);
    for (const file of this.filesOf(node)) {
      if (value) {
        this.pickedFiles.add(file.path);
        this.unlink.delete(file.path);
      } else {
        this.pickedFiles.delete(file.path);
        this.overrides.delete(file.path);
      }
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
    if (this.mode === 'build' && !this.selected.has(node.path)) {
      this.setFolder(node, true);
      this.autoFolders.add(node.path);
    }
  }

  private linkTo(node: FolderNode, source: string, isFolder: boolean, target: FolderNode): void {
    if (isFolder) this.setFolder(node, true);
    else this.setFile(node, source, true);
    if (!this.app.vault.getAbstractFileByPath(target.notePath)) this.setFolder(target, true);
    this.chooseTarget(source, (isFolder ? node.parent! : node).notePath, target.notePath);
    if (isFolder && target === node.parent) this.setFolder(target, true);
  }

  private chooseTarget(source: string, usual: string, target: string): void {
    this.unlink.delete(source);
    if (target !== usual || this.plugin.journal.manual?.[source]) this.overrides.set(source, target);
    else this.overrides.delete(source);
  }

  private addLinkControls(
    canvas: HTMLElement,
    row: HTMLElement,
    anchor: HTMLElement,
    node: FolderNode,
    source: string,
    isFolder: boolean,
  ): void {
    if (this.mode !== 'build') return;
    const usual = isFolder ? node.parent : node;
    if (!usual) return;
    const s = getStrings();
    const apply = (): void => {
      this.renderTree();
      void this.refreshPlan();
    };

    const manual = this.plugin.manualTarget(source, usual.notePath, isFolder, this.overrides);
    if (manual) {
      const targetName = manual.split('/').pop()!.replace(/\.md$/i, '');
      const badge = row.createSpan({ cls: 'fh-manual', text: s.manualBadge(targetName) });
      badge.title = manual;
      const reset = badge.createEl('button', {
        text: '✕',
        cls: 'fh-manual-reset',
        attr: { type: 'button', 'aria-label': s.manualResetAria(source) },
      });
      reset.addEventListener('click', () => {
        if (this.applying) return;
        if (isFolder) this.setFolder(node, true);
        else this.setFile(node, source, true);
        this.chooseTarget(source, usual.notePath, usual.notePath);
        apply();
      });
    }

    if ((this.plugin.journal.links[source] ?? []).length > 0) {
      const pending = this.unlink.has(source);
      const button = row.createEl('button', {
        text: pending ? s.keepLink : s.unlink,
        cls: `fh-unlink${pending ? ' is-pending' : ''}`,
        attr: { type: 'button', 'aria-label': pending ? s.keepLinkAria(source) : s.unlinkAria(source) },
      });
      button.addEventListener('click', () => {
        if (this.applying) return;
        if (pending) this.unlink.delete(source);
        else this.unlink.add(source);
        apply();
      });
    }

    const targets = new Map<string, FolderNode>();
    for (let folder: FolderNode | null = usual; folder; folder = folder.parent) targets.set(`d:${folder.path}`, folder);
    anchor.classList.add('fh-drag-handle');
    anchor.title = s.dragHandleTitle;
    enableLinkDrag({
      tree: this.treeEl,
      canvas,
      handle: anchor,
      targets: new Set(targets.keys()),
      onStart: (cancel) => { this.cancelDrag = cancel; },
      onEnd: (key) => {
        this.cancelDrag = null;
        const target = key && !this.applying ? targets.get(key) : undefined;
        if (target) {
          this.linkTo(node, source, isFolder, target);
          apply();
        } else if (this.renderPending) {
          this.renderTree();
        }
      },
    });
  }

  private countBranch(node: FolderNode): { folders: number; pickedFolders: number; files: number; pickedFiles: number } {
    const files = this.filesOf(node);
    const total = {
      folders: 1,
      pickedFolders: this.selected.has(node.path) ? 1 : 0,
      files: files.length,
      pickedFiles: files.filter((file) => this.pickedFiles.has(file.path)).length,
    };
    for (const child of node.children) {
      const part = this.countBranch(child);
      total.folders += part.folders;
      total.pickedFolders += part.pickedFolders;
      total.files += part.files;
      total.pickedFiles += part.pickedFiles;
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
    const walk = (current: FolderNode): void => {
      current.expanded = value;
      current.children.forEach(walk);
    };
    walk(node);
    if (!value) node.expanded = true;
    this.renderTree();
  }

  private folderStatus(node: FolderNode, targets: Set<string>): [string, string] {
    const s = getStrings();
    const note = this.app.vault.getAbstractFileByPath(node.notePath);
    if (note && !(note instanceof TFile)) return [s.statusConflict, 'conflict'];
    const journal = this.plugin.journal;
    const member = !!note && (
      journal.generatedNotes.includes(node.notePath) ||
      (journal.links[node.notePath] ?? []).length > 0 ||
      targets.has(node.notePath)
    );
    if (!member) return note ? [s.statusUnlinked, 'exists'] : [s.statusNew, 'new'];
    const files = this.filesOf(node);
    const linked = files.filter((file) => (journal.links[file.path] ?? [])
      .some((target) => target === node.notePath || target === journal.manual?.[file.path])).length;
    return linked === files.length ? [s.statusLinked, 'linked'] : [s.statusPartial(linked, files.length), 'partial'];
  }

  private addCheckbox(
    row: HTMLElement,
    key: string,
    label: string,
    checked: boolean,
    mixed: boolean,
    onClick: (alt: boolean) => void,
  ): void {
    const win = row.ownerDocument.defaultView ?? window;
    const check = row.createEl('input', { type: 'checkbox', cls: 'fh-check', attr: { 'aria-label': label } });
    check.dataset.key = key;
    check.checked = checked;
    check.indeterminate = mixed;
    check.disabled = this.applying;
    check.addEventListener('click', (event: MouseEvent) => {
      if (this.applying) return;
      const alt = event.altKey;
      // Defer state updates until after the browser processes the native click.
      win.setTimeout(() => {
        onClick(alt);
        this.renderTree(key);
        void this.refreshPlan();
      }, 0);
    });
  }

  private renderTree(focusKey?: string): void {
    if (!this.treeEl) return;
    if (this.cancelDrag) {
      this.renderPending = true;
      return;
    }
    this.renderPending = false;
    const s = getStrings();
    const doc = this.treeEl.ownerDocument ?? document;
    const scroll = this.treeEl.scrollTop;
    const active = doc.activeElement as HTMLElement | null;
    if (!focusKey && active && this.treeEl.contains?.(active)) focusKey = active.dataset.key;
    this.disposeLines();
    this.treeEl.empty();
    const canvas = this.treeEl.createDiv({ cls: 'fh-tree-canvas' });
    const { model, order, colors } = this.linkModel();
    const filtering = this.graphFilter.size > 0;
    const { matched, shown } = filterPaths(model, this.graphFilter);
    if (filtering) shown.forEach((path) => this.stickyRows.add(path));
    const passes = (path: string): boolean => !filtering || this.stickyRows.has(path);
    const branchPasses = (node: FolderNode): boolean =>
      passes(node.notePath) ||
      this.filesOf(node).some((file) => passes(file.path)) ||
      node.children.some(branchPasses);
    const lineNodes = new Map<string, TreeNode>();
    const inTree = new Set(order);

    const register = (path: string, row: HTMLElement, anchor: HTMLElement, folder: boolean): void => {
      lineNodes.set(path, { row, anchor, folder, color: colors.get(path) ?? null });
      if (filtering && !matched.has(path)) row.classList.add('is-context');
      for (const edge of model.edges) {
        if (edge.source !== path || inTree.has(edge.target)) continue;
        row.createSpan({
          cls: `fh-outside fh-outside-${edge.state}`,
          text: `${edge.state === 'removed' ? s.outsideRemove : s.outsideLink} → ${edge.target}`,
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
      const isOpen = expandable && (!!query || node.expanded);
      const toggle = (): void => {
        node.expanded = !node.expanded;
        this.renderTree();
      };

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
        attr: {
          type: 'button',
          'aria-label': isOpen ? s.collapseFolder : s.expandFolder,
          'aria-expanded': String(isOpen),
        },
      });
      setIcon(folderIcon, isOpen ? 'folder-open' : 'folder-closed');
      if (expandable) folderIcon.addEventListener('click', toggle);
      else folderIcon.disabled = true;

      this.addCheckbox(row, `d:${node.path}`, s.folderAria(pathLabel), picked === total, mixed, (alt) => {
        if (alt) this.setBranch(node, !this.selected.has(node.path), false);
        else this.setBranch(node, picked < total, true);
      });
      const label = row.createSpan({ cls: 'fh-folder-name', text: node.name });
      label.title = pathLabel;
      if (expandable) label.addEventListener('click', toggle);

      if (mixed) {
        const parts: string[] = [];
        if (count.folders > 1) parts.push(s.foldersPart(count.pickedFolders, count.folders));
        if (count.files) parts.push(s.filesPart(count.pickedFiles, count.files));
        row.createSpan({ cls: 'fh-selection', text: s.selectedLabel(parts.join(', ')) });
        if (!own) row.createSpan({ cls: 'fh-selection fh-selection-off', text: s.folderNotSelected });
      } else {
        row.createSpan({ cls: 'fh-folder-count', text: s.filesCount(allFiles.length) });
      }

      const planned = model.nodes.get(node.notePath)?.state;
      let [status, statusClass] = this.folderStatus(node, targets);
      if (planned === 'create') [status, statusClass] = [s.statusWillCreate, 'new'];
      if (planned === 'trash') [status, statusClass] = [s.statusToTrash, 'conflict'];
      row.createSpan({ cls: `fh-status fh-status-${statusClass}`, text: status });

      if (!isOpen) {
        const inside = countCategories(this.branchPaths(node).slice(1), model);
        const existing = this.branchPaths(node).slice(1).filter((path) => (this.plugin.journal.links[path] ?? []).length).length;
        const parts = [
          existing ? s.insideExisting(existing) : '',
          inside.new ? s.insideNew(inside.new) : '',
          inside.changed ? s.insideChanged(inside.changed) : '',
          inside.removed ? s.insideRemoved(inside.removed) : '',
        ].filter(Boolean);
        if (parts.length) row.createSpan({ cls: 'fh-inside', text: s.insidePrefix(parts.join(' · ')) });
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
        this.addCheckbox(fileRow, `f:${file.path}`, s.fileAria(file.path), isPicked, false, () =>
          this.setFile(node, file.path, !this.pickedFiles.has(file.path)));
        const name = fileRow.createSpan({ cls: 'fh-folder-name', text: file.name.replace(/\.md$/i, '') });
        name.title = file.path;
        name.addEventListener('click', () => {
          if (this.applying) return;
          this.setFile(node, file.path, !this.pickedFiles.has(file.path));
          this.renderTree(`f:${file.path}`);
          void this.refreshPlan();
        });
        if ((this.plugin.journal.links[file.path] ?? []).length) {
          fileRow.createSpan({ cls: 'fh-status fh-status-linked', text: s.statusFileLinked });
        }
        this.addLinkControls(canvas, fileRow, fileAnchor, node, file.path, false);
        register(file.path, fileRow, fileAnchor, false);
      }
      if (files.length > limit) {
        const more = children.createEl('button', { cls: 'fh-more', text: s.showMore(files.length - limit) });
        more.addEventListener('click', () => {
          this.fileLimits.set(node.path, limit + 500);
          this.renderTree();
        });
      }
    };

    render(this.root, canvas);
    if (query && !this.hasMatch(this.root)) canvas.createEl('p', { text: s.nothingFound });
    else if (!branchPasses(this.root)) canvas.createEl('p', { text: s.nothingMatchesFilters });
    this.disposeLines = drawTreeLines(canvas, lineNodes, model.edges);
    this.renderFilters(countCategories(order, model));
    this.treeEl.scrollTop = scroll;
    if (focusKey) {
      Array.from(this.treeEl.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
        .find((box) => box.dataset.key === focusKey)?.focus({ preventScroll: true });
    }
  }

  private branchPaths(node: FolderNode): string[] {
    return [
      node.notePath,
      ...this.filesOf(node).map((file) => file.path),
      ...node.children.flatMap((child) => this.branchPaths(child)),
    ];
  }

  private linkModel(): { model: LinkModel; order: string[]; colors: Map<string, number> } {
    const order = this.branchPaths(this.root);
    const model = computeLinks(new Set(order), this.plugin.journal.links, this.plan?.writes ?? []);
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
    const s = getStrings();
    const doc = this.filtersEl.ownerDocument ?? document;
    const focused = (doc.activeElement as HTMLElement | null)?.dataset?.filter;
    this.filtersEl.empty();
    this.filtersEl.createSpan({ cls: 'fh-filter-title', text: s.filterTitle });
    const filters: Array<[Category, string]> = [
      ['new', s.filterNew],
      ['changed', s.filterChanged],
      ['removed', s.filterRemoved],
    ];
    for (const [category, text] of filters) {
      const label = this.filtersEl.createEl('label', { cls: 'fh-filter' });
      const box = label.createEl('input', { type: 'checkbox', cls: 'fh-check' });
      box.checked = this.graphFilter.has(category);
      box.dataset.filter = category;
      box.addEventListener('change', () => {
        if (box.checked) this.graphFilter.add(category);
        else this.graphFilter.delete(category);
        this.stickyRows.clear();
        if (this.graphFilter.size) this.expandMatches();
        this.renderTree();
      });
      label.createSpan({ text: `${text} (${counts[category]})` });
      if (focused === category) box.focus?.({ preventScroll: true });
    }
  }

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
    return (
      (node.path || node.name).toLowerCase().includes(query) ||
      node.files.some((file) => file.path !== node.notePath && file.path.toLowerCase().includes(query)) ||
      node.children.some((child) => this.hasMatch(child))
    );
  }

  private async refreshPlan(): Promise<void> {
    if (this.busy) {
      this.refreshQueued = true;
      return;
    }
    const s = getStrings();
    this.busy = true;
    this.createButton.disabled = true;
    if (!this.plan) this.summaryEl.setText(s.calculatingPreview);
    const snapshot = this.cloneTree(this.root, null);
    const picked = new Set(this.pickedFiles);
    const overrides = new Map(this.overrides);
    const unlink = new Set(this.unlink);
    try {
      this.plan = this.mode === 'build'
        ? await this.plugin.buildPlan(snapshot, picked, overrides, unlink)
        : await this.plugin.buildUndoPlan(snapshot, picked);
      const selectedFolders = this.plan.selectedCount;
      const createCount = this.plan.writes.filter((write) => write.created).length;
      const trashCount = this.plan.writes.filter((write) => write.trash).length;
      const modifyCount = this.plan.writes.filter((write) => !write.created && !write.trash).length;
      this.summaryEl.setText(s.summaryText({
        selectedFolders,
        selectedFiles: picked.size,
        createCount,
        modifyCount,
        trashCount,
        conflictsCount: this.plan.conflicts.length,
      }));
      const scroll = this.previewEl.scrollTop;
      this.previewEl.empty();
      this.renderPreview(this.plan);
      this.previewEl.scrollTop = scroll;
      this.renderTree();
      this.createButton.disabled = this.plan.writes.length === 0;
    } catch (error) {
      this.previewEl.empty();
      this.summaryEl.setText(s.calculationError(String(error)));
      this.createButton.disabled = true;
    } finally {
      this.busy = false;
      if (this.refreshQueued) {
        this.refreshQueued = false;
        void this.refreshPlan();
      }
    }
  }

  private renderPreview(plan: Plan): void {
    const s = getStrings();
    for (const conflict of plan.conflicts) {
      const item = this.previewEl.createDiv({ cls: 'fh-conflict' });
      item.createEl('strong', { text: conflict.path });
      item.createEl('div', { text: conflict.reason });
    }
    if (!plan.writes.length) this.previewEl.createEl('p', { text: s.noChanges });
    for (const write of plan.writes) {
      const item = this.previewEl.createDiv({ cls: 'fh-preview-item' });
      item.createEl('strong', { text: write.path });
      const changes: string[] = [];
      if (write.trash) changes.push(s.previewTrash);
      else if (write.created) changes.push(s.previewCreate);
      else {
        if (write.targets.length) changes.push(s.previewAddOrUpdate(write.targets.join(', ')));
        if (write.removedTargets.length) {
          const targets = write.removedTargets.join(', ');
          changes.push(this.mode === 'build' ? s.previewRemoveOutdated(targets) : s.previewRemove(targets));
        }
      }
      item.createEl('div', { text: changes.join(' · ') });
    }
  }

  private cloneTree(node: FolderNode, parent: FolderNode | null): FolderNode {
    const copy: FolderNode = {
      ...node,
      files: [...node.files],
      children: [],
      parent,
      implicit: this.autoFolders.has(node.path),
    };
    copy.children = node.children.map((child) => this.cloneTree(child, copy));
    return copy;
  }

  private async apply(): Promise<void> {
    if (!this.plan || this.createButton.disabled || this.busy) return;
    const s = getStrings();
    this.busy = true;
    this.applying = true;
    this.cancelRequested = false;
    this.createButton.disabled = true;
    this.createButton.setText(s.working);
    this.cancelButton.setText(s.stop);
    this.renderTree();
    try {
      await this.plugin.applyPlan(this.plan, () => this.cancelRequested, (done, total) => {
        this.summaryEl.setText(s.applyingProgress(done, total));
      });
    } catch (error) {
      console.error('[Folder Hierarchy] Apply failed', error);
      new Notice(s.applyFailedNotice(String(error)), 10000);
    } finally {
      this.applying = false;
      this.close();
    }
  }
}
