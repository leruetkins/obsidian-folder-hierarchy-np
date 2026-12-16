import * as obsidian from 'obsidian';

export type AppLocale = 'en' | 'ru';

export function getAppLocale(): AppLocale {
  const api = obsidian as unknown as {
    getLanguage?: () => string;
    moment?: { locale?: () => string };
  };
  const lang = api.getLanguage?.() ?? api.moment?.locale?.() ?? 'en';
  return lang.toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

export function defaultLinkProperty(locale: AppLocale = getAppLocale()): string {
  return locale === 'ru' ? 'Ссылки' : 'Links';
}

export interface Strings {
  commandBuild: string;
  commandUndo: string;
  menuBuildHere: string;
  menuUndoHere: string;
  scanningFiles: string;
  noMarkdownNotes: string;
  noLinksToRemove: string;
  unresolvedLinksNotice: (count: number) => string;
  applySummary: (stats: {
    cancelled: boolean;
    created: number;
    modified: number;
    deleted: number;
    skipped: number;
    conflicts: number;
  }) => string;
  reportTitle: string;
  applyFailedNotice: (error: string) => string;
  searchPlaceholder: string;
  selectAll: string;
  deselectAll: string;
  expandAll: string;
  collapseAll: string;
  hintBuild: string;
  hintRemove: string;
  hintDrag: string;
  legendNew: string;
  legendKept: string;
  legendRemoved: string;
  changesHeading: string;
  cancel: string;
  stop: string;
  create: string;
  removeLinks: string;
  working: string;
  collapseFolder: string;
  expandFolder: string;
  folderAria: (path: string) => string;
  fileAria: (path: string) => string;
  selectedLabel: (parts: string) => string;
  foldersPart: (picked: number, total: number) => string;
  filesPart: (picked: number, total: number) => string;
  folderNotSelected: string;
  filesCount: (count: number) => string;
  statusConflict: string;
  statusUnlinked: string;
  statusNew: string;
  statusLinked: string;
  statusPartial: (linked: number, total: number) => string;
  statusWillCreate: string;
  statusToTrash: string;
  statusFileLinked: string;
  insidePrefix: (parts: string) => string;
  insideExisting: (count: number) => string;
  insideNew: (count: number) => string;
  insideChanged: (count: number) => string;
  insideRemoved: (count: number) => string;
  outsideRemove: string;
  outsideLink: string;
  manualBadge: (name: string) => string;
  manualResetAria: (source: string) => string;
  keepLink: string;
  unlink: string;
  keepLinkAria: (source: string) => string;
  unlinkAria: (source: string) => string;
  dragHandleTitle: string;
  showMore: (remaining: number) => string;
  nothingFound: string;
  nothingMatchesFilters: string;
  filterTitle: string;
  filterNew: string;
  filterChanged: string;
  filterRemoved: string;
  calculatingPreview: string;
  summaryText: (stats: {
    selectedFolders: number;
    selectedFiles: number;
    createCount: number;
    modifyCount: number;
    trashCount: number;
    conflictsCount: number;
  }) => string;
  applyingProgress: (done: number, total: number) => string;
  calculationError: (error: string) => string;
  noChanges: string;
  previewTrash: string;
  previewCreate: string;
  previewAddOrUpdate: (targets: string) => string;
  previewRemoveOutdated: (targets: string) => string;
  previewRemove: (targets: string) => string;
  settingsLinkPropertyName: string;
  settingsLinkPropertyDesc: string;
  settingsLinkPropertyPlaceholder: string;
  settingsLinkFormatName: string;
  settingsLinkFormatDesc: string;
  settingsFormatMarkdown: string;
  settingsFormatMarkdownPlain: string;
  settingsFormatWikilink: string;
  settingsExcludedName: string;
  settingsExcludedDesc: string;
  settingsVerifyHint: string;
  conflictMissingManualTarget: (target: string) => string;
  conflictUnsafeFolderNote: string;
  conflictNonMarkdownAtNotePath: string;
  conflictStrayNote: (folderName: string) => string;
  conflictUnsafePath: string;
  conflictUnsafeParentPath: string;
  conflictUnreadableFile: string;
  conflictMissingLinkOnRemove: (target: string) => string;
  conflictRemoveFailed: (target: string) => string;
  conflictEditFailed: string;
  conflictUnreadableForTrashCheck: string;
  errTargetNotUpdated: string;
  errNoteKeptChanged: string;
  errFileAlreadyExists: string;
  errFileDisappeared: string;
  errContentChanged: string;
}

const EN: Strings = {
  commandBuild: 'Build folder hierarchy',
  commandUndo: 'Remove hierarchy links',
  menuBuildHere: 'Build hierarchy from this folder',
  menuUndoHere: 'Remove hierarchy links here',
  scanningFiles: 'Scanning files…',
  noMarkdownNotes: 'No Markdown notes found in the selected scope.',
  noLinksToRemove: 'No hierarchy links found to remove.',
  unresolvedLinksNotice: (count) =>
    `Obsidian has not confirmed ${count} link(s) in the graph yet. Check the link format in plugin settings.`,
  applySummary: ({ cancelled, created, modified, deleted, skipped, conflicts }) =>
    `${cancelled ? 'Stopped' : 'Done'}. Created: ${created}; modified: ${modified}; trashed: ${deleted}; skipped: ${skipped}; conflicts: ${conflicts}.`,
  reportTitle: 'Folder hierarchy report',
  applyFailedNotice: (error) => `Apply failed: ${error}`,
  searchPlaceholder: 'Search folders and files…',
  selectAll: 'Select all',
  deselectAll: 'Deselect all',
  expandAll: 'Expand all',
  collapseAll: 'Collapse all',
  hintBuild:
    'Folder checkbox selects everything inside. Alt+click toggles only that folder and its files. Individual folders and files can be toggled separately.',
  hintRemove:
    'Folder checkbox selects everything inside. Alt+click toggles only that folder and its files. Selecting a file removes only its links.',
  hintDrag:
    'To link to any ancestor folder above, drag the dot on the left of a row onto the target folder.',
  legendNew: 'new link',
  legendKept: 'existing',
  legendRemoved: 'will be removed',
  changesHeading: 'Changes',
  cancel: 'Cancel',
  stop: 'Stop',
  create: 'Create',
  removeLinks: 'Remove links',
  working: 'Working…',
  collapseFolder: 'Collapse folder',
  expandFolder: 'Expand folder',
  folderAria: (path) => `Folder ${path}`,
  fileAria: (path) => `File ${path}`,
  selectedLabel: (parts) => `selected: ${parts}`,
  foldersPart: (picked, total) => `folders ${picked}/${total}`,
  filesPart: (picked, total) => `files ${picked}/${total}`,
  folderNotSelected: 'folder itself not selected',
  filesCount: (count) => `files: ${count}`,
  statusConflict: 'conflict',
  statusUnlinked: 'unlinked',
  statusNew: 'new',
  statusLinked: 'linked',
  statusPartial: (linked, total) => `linked ${linked} of ${total}`,
  statusWillCreate: 'will be created',
  statusToTrash: 'to trash',
  statusFileLinked: 'linked',
  insidePrefix: (parts) => `inside: ${parts}`,
  insideExisting: (count) => `links ${count}`,
  insideNew: (count) => `new ${count}`,
  insideChanged: (count) => `changed ${count}`,
  insideRemoved: (count) => `removed ${count}`,
  outsideRemove: 'remove link',
  outsideLink: 'link',
  manualBadge: (name) => `manual → ${name}`,
  manualResetAria: (source) => `Restore default link: ${source}`,
  keepLink: '↶ keep link',
  unlink: '✕ unlink',
  keepLinkAria: (source) => `Keep link: ${source}`,
  unlinkAria: (source) => `Remove link: ${source}`,
  dragHandleTitle: 'Drag onto an ancestor folder above to link to it',
  showMore: (remaining) => `Show more (${remaining})`,
  nothingFound: 'Nothing found.',
  nothingMatchesFilters: 'Nothing matches the selected filters.',
  filterTitle: 'Show only:',
  filterNew: 'New',
  filterChanged: 'Changed',
  filterRemoved: 'Removed',
  calculatingPreview: 'Calculating preview…',
  summaryText: ({ selectedFolders, selectedFiles, createCount, modifyCount, trashCount, conflictsCount }) =>
    `Selected folders: ${selectedFolders}\nSelected files: ${selectedFiles}\nNew notes: ${createCount}\nModified files: ${modifyCount}\nTo trash: ${trashCount}\nConflicts: ${conflictsCount}`,
  applyingProgress: (done, total) => `Applying: ${done} of ${total}`,
  calculationError: (error) => `Calculation error: ${error}`,
  noChanges: 'No changes.',
  previewTrash: 'Plugin-created empty note will be moved to trash',
  previewCreate: 'Folder note will be created',
  previewAddOrUpdate: (targets) => `Add or update: ${targets}`,
  previewRemoveOutdated: (targets) => `Remove outdated plugin links: ${targets}`,
  previewRemove: (targets) => `Remove links: ${targets}`,
  settingsLinkPropertyName: 'Link property',
  settingsLinkPropertyDesc: 'YAML frontmatter property used to store hierarchy links.',
  settingsLinkPropertyPlaceholder: 'Links',
  settingsLinkFormatName: 'Link format',
  settingsLinkFormatDesc:
    'Markdown is used by default. If Obsidian does not index property links in your vault, switch to wikilinks.',
  settingsFormatMarkdown: 'Markdown (URL-encoded): [Name](Folder%20Name/Note.md)',
  settingsFormatMarkdownPlain: 'Markdown (plain): [Name](Folder/Note.md)',
  settingsFormatWikilink: 'Wikilink: [[Folder/Note|Name]]',
  settingsExcludedName: 'Excluded folders',
  settingsExcludedDesc:
    'Comma-separated folder names or paths. Matching folders and all their contents are excluded.',
  settingsVerifyHint:
    'The plugin verifies written links using metadataCache.resolvedLinks. If a link does not appear in the graph, try another link format above.',
  conflictMissingManualTarget: (target) =>
    `Manually selected target note ${target} does not exist: select its folder. Link left unchanged.`,
  conflictUnsafeFolderNote: 'Name contains characters that Obsidian does not support in links',
  conflictNonMarkdownAtNotePath: 'Folder note path is occupied by a non-Markdown file',
  conflictStrayNote: (folderName) =>
    `Note was created by the plugin, but its name no longer matches folder "${folderName}" (was the folder renamed?). Left unchanged for manual review.`,
  conflictUnsafePath: 'Path contains characters that Obsidian does not support in links',
  conflictUnsafeParentPath: 'Parent note path contains unsupported characters',
  conflictUnreadableFile:
    'File not found, has conflicting unsaved versions in open tabs, or could not be read',
  conflictMissingLinkOnRemove: (target) =>
    `Previously added link to ${target} was not found; nothing removed`,
  conflictRemoveFailed: (target) => `Failed to remove plugin-owned link to ${target}`,
  conflictEditFailed: 'Failed to update frontmatter',
  conflictUnreadableForTrashCheck:
    'A file could not be read, so generated notes were not deleted for safety',
  errTargetNotUpdated: 'target note was not created or updated',
  errNoteKeptChanged: 'note kept (file changed or not all links could be removed)',
  errFileAlreadyExists: 'file already exists, creation cancelled',
  errFileDisappeared: 'file disappeared after preview',
  errContentChanged: 'content changed after preview',
};

const RU: Strings = {
  commandBuild: 'Построить иерархию папок',
  commandUndo: 'Удалить связи иерархии',
  menuBuildHere: 'Построить иерархию из этой папки',
  menuUndoHere: 'Удалить связи иерархии здесь',
  scanningFiles: 'Сканирование файлов…',
  noMarkdownNotes: 'В выбранной области нет Markdown-заметок.',
  noLinksToRemove: 'В файлах нет связей иерархии, которые можно удалить.',
  unresolvedLinksNotice: (count) =>
    `Obsidian пока не подтвердил ${count} связей в графе. Проверьте формат ссылок в настройках плагина.`,
  applySummary: ({ cancelled, created, modified, deleted, skipped, conflicts }) =>
    `${cancelled ? 'Остановлено' : 'Готово'}. Создано: ${created}; изменено: ${modified}; в корзине: ${deleted}; пропущено: ${skipped}; конфликтов: ${conflicts}.`,
  reportTitle: 'Отчёт построения иерархии',
  applyFailedNotice: (error) => `Ошибка применения: ${error}`,
  searchPlaceholder: 'Поиск папок и файлов…',
  selectAll: 'Выделить всё',
  deselectAll: 'Снять всё',
  expandAll: 'Развернуть всё',
  collapseAll: 'Свернуть всё',
  hintBuild:
    'Флажок папки отмечает всё внутри. Alt+щелчок — только эту папку и её файлы. Отдельные папки и файлы можно снять или отметить.',
  hintRemove:
    'Флажок папки отмечает всё внутри. Alt+щелчок — только эту папку и её файлы. Выбор файла удаляет только его связи.',
  hintDrag:
    'Чтобы связать с любой папкой выше, потяните мышью точку слева от строки на нужную папку.',
  legendNew: 'новая связь',
  legendKept: 'уже есть',
  legendRemoved: 'будет удалена',
  changesHeading: 'Изменения',
  cancel: 'Отмена',
  stop: 'Остановить',
  create: 'Создать',
  removeLinks: 'Удалить связи',
  working: 'Выполняется…',
  collapseFolder: 'Свернуть папку',
  expandFolder: 'Развернуть папку',
  folderAria: (path) => `Папка ${path}`,
  fileAria: (path) => `Файл ${path}`,
  selectedLabel: (parts) => `выбрано: ${parts}`,
  foldersPart: (picked, total) => `папки ${picked}/${total}`,
  filesPart: (picked, total) => `файлы ${picked}/${total}`,
  folderNotSelected: 'сама папка не выбрана',
  filesCount: (count) => `файлов: ${count}`,
  statusConflict: 'конфликт',
  statusUnlinked: 'не связана',
  statusNew: 'новая',
  statusLinked: 'связана',
  statusPartial: (linked, total) => `связано ${linked} из ${total}`,
  statusWillCreate: 'будет создана',
  statusToTrash: 'в корзину',
  statusFileLinked: 'связан',
  insidePrefix: (parts) => `внутри: ${parts}`,
  insideExisting: (count) => `связей ${count}`,
  insideNew: (count) => `новых ${count}`,
  insideChanged: (count) => `изменений ${count}`,
  insideRemoved: (count) => `удалений ${count}`,
  outsideRemove: 'убрать связь',
  outsideLink: 'связь',
  manualBadge: (name) => `вручную → ${name}`,
  manualResetAria: (source) => `Вернуть обычную связь: ${source}`,
  keepLink: '↶ оставить связь',
  unlink: '✕ убрать связь',
  keepLinkAria: (source) => `Оставить связь: ${source}`,
  unlinkAria: (source) => `Убрать связь: ${source}`,
  dragHandleTitle: 'Потяните на папку выше, чтобы связать с ней',
  showMore: (remaining) => `Показать ещё (${remaining})`,
  nothingFound: 'Ничего не найдено.',
  nothingMatchesFilters: 'Для выбранных фильтров ничего нет.',
  filterTitle: 'Показывать только:',
  filterNew: 'Новые',
  filterChanged: 'Изменения',
  filterRemoved: 'Удаления',
  calculatingPreview: 'Расчёт предпросмотра…',
  summaryText: ({ selectedFolders, selectedFiles, createCount, modifyCount, trashCount, conflictsCount }) =>
    `Выбрано папок: ${selectedFolders}\nВыбрано файлов: ${selectedFiles}\nНовых заметок: ${createCount}\nИзменяемых файлов: ${modifyCount}\nВ корзину: ${trashCount}\nКонфликтов: ${conflictsCount}`,
  applyingProgress: (done, total) => `Применение: ${done} из ${total}`,
  calculationError: (error) => `Ошибка расчёта: ${error}`,
  noChanges: 'Изменений нет.',
  previewTrash: 'Созданная плагином пустая заметка будет отправлена в корзину',
  previewCreate: 'Будет создана заметка папки',
  previewAddOrUpdate: (targets) => `Добавить или обновить: ${targets}`,
  previewRemoveOutdated: (targets) => `Удалить устаревшие связи плагина: ${targets}`,
  previewRemove: (targets) => `Удалить связи: ${targets}`,
  settingsLinkPropertyName: 'Свойство для ссылок',
  settingsLinkPropertyDesc: 'Имя свойства YAML frontmatter для хранения связей иерархии.',
  settingsLinkPropertyPlaceholder: 'Ссылки',
  settingsLinkFormatName: 'Формат ссылок',
  settingsLinkFormatDesc:
    'Markdown — формат по умолчанию. Если Obsidian не добавляет связи из свойства, переключите на wikilinks.',
  settingsFormatMarkdown: 'Markdown с кодированием: [Имя](%D0%9F…/…md)',
  settingsFormatMarkdownPlain: 'Markdown читаемый: [Имя](Путь/Файл.md)',
  settingsFormatWikilink: 'Wikilink: [[Путь/Файл|Имя]]',
  settingsExcludedName: 'Исключённые папки',
  settingsExcludedDesc:
    'Названия или пути папок через запятую. Совпадение исключает папку и всё её содержимое.',
  settingsVerifyHint:
    'Плагин проверяет результат через metadataCache.resolvedLinks. Если связь не появилась, попробуйте другой формат ссылок выше.',
  conflictMissingManualTarget: (target) =>
    `Выбранной вручную заметки ${target} нет: отметьте её папку. Связь не изменяется.`,
  conflictUnsafeFolderNote: 'Имя содержит символы, которые Obsidian не поддерживает в ссылках',
  conflictNonMarkdownAtNotePath: 'Путь заметки папки занят не Markdown-файлом',
  conflictStrayNote: (folderName) =>
    `Заметка создана плагином, но её имя не совпадает с папкой «${folderName}» (папку переименовали?). Она не изменяется: проверьте её вручную.`,
  conflictUnsafePath: 'Путь содержит символы, которые Obsidian не поддерживает в ссылках',
  conflictUnsafeParentPath: 'Путь родительской заметки содержит неподдерживаемые символы',
  conflictUnreadableFile:
    'Файл не найден, содержит разные несохранённые версии в открытых вкладках или не удалось прочитать',
  conflictMissingLinkOnRemove: (target) =>
    `Ранее добавленная ссылка на ${target} не найдена; ничего не удаляется`,
  conflictRemoveFailed: (target) => `Не удалось удалить принадлежащую плагину ссылку на ${target}`,
  conflictEditFailed: 'Не удалось изменить frontmatter',
  conflictUnreadableForTrashCheck:
    'Файл не прочитан, поэтому созданные заметки не удаляются',
  errTargetNotUpdated: 'целевая заметка не была создана или обновлена',
  errNoteKeptChanged: 'заметка оставлена (файл изменился или не все ссылки удалось убрать)',
  errFileAlreadyExists: 'файл уже существует, создание отменено',
  errFileDisappeared: 'файл исчез после предпросмотра',
  errContentChanged: 'содержимое изменилось после предпросмотра',
};

export function getStrings(locale: AppLocale = getAppLocale()): Strings {
  return locale === 'ru' ? RU : EN;
}
