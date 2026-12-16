import { beforeAll, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import Plugin from '../src/main';
import { TFile, TFolder, setMockLanguage } from './obsidian-mock';

beforeAll(() => {
  vi.stubGlobal('window', { setTimeout: () => 0, clearTimeout: () => undefined });
});

async function make(initial: Record<string, string>, options?: { lang?: string; savedData?: unknown }) {
  setMockLanguage(options?.lang ?? 'ru');
  const files = new Map(Object.entries(initial));
  // Intentionally freeze the link index on reindex() to simulate Obsidian's lagging metadataCache.
  let cache: Record<string, Record<string, number>> = {};
  const reindex = () => {
    cache = {};
    for (const [path, text] of files) {
      cache[path] = {};
      for (const m of text.matchAll(/\]\(([^)\n]+\.md)\)"/g)) cache[path][decodeURIComponent(m[1])] = 1;
    }
  };
  const tree = () => {
    const root = new TFolder('');
    const folders = new Map([['', root]]);
    const ensure = (path: string): TFolder => {
      let folder = folders.get(path);
      if (!folder) {
        folder = new TFolder(path); folders.set(path, folder);
        ensure(path.split('/').slice(0, -1).join('/')).children.push(folder);
      }
      return folder;
    };
    for (const path of files.keys()) ensure(path.split('/').slice(0, -1).join('/')).children.push(new TFile(path));
    return root;
  };
  const app = {
    vault: {
      configDir: '.obsidian',
      getName: () => 'V', getRoot: tree, on() {},
      getMarkdownFiles: () => [...files.keys()].map((path) => new TFile(path)),
      getAbstractFileByPath: (path: string) => files.has(path) ? new TFile(path) : null,
      read: async (file: TFile) => files.get(file.path)!,
      create: async (path: string, text: string) => { files.set(path, text); },
      process: async (file: TFile, fn: (text: string) => string) => { files.set(file.path, fn(files.get(file.path)!)); },
    },
    fileManager: {
      trashFile: async (file: TFile) => { files.delete(file.path); return true; },
    },
    workspace: { on() {}, iterateAllLeaves() {} },
    metadataCache: { get resolvedLinks() { return cache; }, getFirstLinkpathDest: () => null },
  };
  const plugin = new (Plugin as any)(app) as any;
  if (options?.savedData !== undefined) {
    plugin.loadData = async () => options.savedData;
  }
  await plugin.onload();
  const prepare = (selected: string[] | 'all') => {
    const root = plugin.buildTree('');
    const walk = (node: any) => { node.selected = selected === 'all' || selected.includes(node.path); node.children.forEach(walk); };
    walk(root);
    return root;
  };
  const build = async (selected: string[]) => {
    const plan = await plugin.buildPlan(prepare(selected));
    await plugin.applyPlan(plan);
    return plan;
  };
  const undo = async (selected: string[] | 'all' = 'all') => {
    reindex();
    const plan = await plugin.buildUndoPlan(prepare(selected));
    await plugin.applyPlan(plan);
    return plan;
  };
  const links = (path: string): string[] => {
    const match = files.get(path)!.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---/);
    return match ? (parse(match[1])?.['Ссылки'] ?? []).map((v: string) => decodeURIComponent(v)) : [];
  };
  return { files, plugin, build, undo, links, prepare };
}

const sample = () => ({ 'P/plan.md': 'план', 'P/S/api.md': 'api', 'P/S/C/ui.md': 'ui' });
const ALL = ['P', 'P/S', 'P/S/C'];
const snapshot = (files: Map<string, string>) => Object.fromEntries([...files].sort());

describe('сценарии плагина целиком', () => {
  it('строит цепочку и не меняет ничего при повторе', async () => {
    const v = await make(sample());
    await v.build(ALL);
    expect(v.links('P/S/C/C.md')).toEqual(['[S](P/S/S.md)']);
    expect(v.links('P/S/S.md')).toEqual(['[P](P/P.md)']);
    expect((await v.build(ALL)).writes).toEqual([]);
  });

  it('один откат возвращает исходное хранилище даже при отстающем индексе', async () => {
    const v = await make(sample());
    await v.build(ALL);
    await v.undo();
    expect(snapshot(v.files)).toEqual(snapshot(new Map(Object.entries(sample()))));
    expect(v.plugin.journal.links).toEqual({});
    expect(v.plugin.journal.generatedNotes).toEqual([]);
    expect((await v.build(ALL)).conflicts).toEqual([]);
  });

  it('предпросмотр отката ничего не меняет', async () => {
    const v = await make(sample());
    await v.build(ALL);
    const before = snapshot(v.files);
    const plan = await v.plugin.buildUndoPlan(v.prepare('all'));
    expect(plan.writes.filter((w: any) => w.trash)).toHaveLength(3);
    expect(snapshot(v.files)).toEqual(before);
  });

  it('частичный откат отсоединяет дочернюю папку и сохраняет заметку, на которую ссылаются', async () => {
    const v = await make(sample());
    await v.build(ALL);
    await v.undo(['P']);
    expect(v.links('P/plan.md')).toEqual([]);
    expect(v.links('P/S/S.md')).toEqual([]);
    expect(v.links('P/S/api.md')).toEqual(['[S](P/S/S.md)']);
    expect(v.files.has('P/P.md')).toBe(false);
  });

  it('перемещённый файл получает новую ссылку', async () => {
    const v = await make(sample());
    await v.build(ALL);
    v.files.set('P/api.md', v.files.get('P/S/api.md')!);
    v.files.delete('P/S/api.md');
    await v.plugin.remapJournalPath('P/S/api.md', 'P/api.md');
    expect((await v.build(['P', 'P/S/C'])).conflicts).toEqual([]);
    expect(v.links('P/api.md')).toEqual(['[P](P/P.md)']);
  });

  for (const value of ['', ' null', ' ~', ' []', ' # заметка']) {
    it(`пустое свойство «Ссылки:${value}» считается списком`, async () => {
      const v = await make({ 'A/n.md': `---\nСсылки:${value}\ntags: [x]\n---\nt` });
      expect((await v.build(['A'])).conflicts).toEqual([]);
      expect(v.links('A/n.md')).toEqual(['[A](A/A.md)']);
    });
  }

  it('существующая заметка родителя входит в иерархию', async () => {
    const v = await make({ ...sample(), 'P/P.md': 'мой текст' });
    await v.build(['P']);
    await v.build(['P/S']);
    expect(v.links('P/S/S.md')).toEqual(['[P](P/P.md)']);
  });

  it('список без отступа откатывается без изменения чужих строк', async () => {
    const original = '---\nСсылки:\n- "[u: 1](u.md)"\ntitle: x\n---\nt';
    const v = await make({ 'A/n.md': original });
    await v.build(['A']);
    expect(v.links('A/n.md')).toEqual(['[u: 1](u.md)', '[A](A/A.md)']);
    await v.undo();
    expect(v.files.get('A/n.md')).toBe(original);
  });

  it('после переименования папки старая заметка не связывается, а ссылки обновляются', async () => {
    const v = await make({ 'Old/a.md': '' });
    await v.build(['Old']);
    for (const [path, text] of [...v.files]) { v.files.delete(path); v.files.set(path.replace(/^Old\//, 'New/'), text); }
    await v.plugin.remapJournalPath('Old', 'New');
    const plan = await v.build(['New']);
    expect(plan.conflicts.map((c: any) => c.path)).toEqual(['New/Old.md']);
    expect(v.links('New/a.md')).toEqual(['[New](New/New.md)']);
    expect(v.links('New/Old.md')).toEqual([]);
  });

  it('читаемый формат и переключение обратно на кодированный', async () => {
    const v = await make({ 'Работа/Июнь 2025/a.md': '' });
    v.plugin.settings.linkFormat = 'markdown-plain';
    await v.build(['Работа/Июнь 2025']);
    expect(v.files.get('Работа/Июнь 2025/a.md')).toContain('"[Июнь 2025](Работа/Июнь 2025/Июнь 2025.md)"');
    v.plugin.settings.linkFormat = 'markdown';
    await v.build(['Работа/Июнь 2025']);
    expect(v.files.get('Работа/Июнь 2025/a.md')).toContain('%D0%98');
    expect(v.links('Работа/Июнь 2025/a.md')).toHaveLength(1);
  });

  it('ссылка пользователя в тексте не даёт удалить созданную заметку', async () => {
    const v = await make(sample());
    await v.build(ALL);
    v.files.set('x.md', 'см. [[C]]');
    await v.undo();
    expect(v.files.has('P/S/C/C.md')).toBe(true);
  });

  it('ручная ссылка переживает построение и откат', async () => {
    const original = '---\nСсылки:\n  - "[A](A/A.md)"\n---\n';
    const v = await make({ 'A/n.md': original });
    await v.build(['A']);
    await v.undo();
    expect(v.files.get('A/n.md')).toBe(original);
  });

  it('если файл изменился после предпросмотра, заметка папки не удаляется', async () => {
    const v = await make(sample());
    await v.build(ALL);
    const plan = await v.plugin.buildUndoPlan(v.prepare('all'));
    v.files.set('P/plan.md', v.files.get('P/plan.md') + 'правка');
    await v.plugin.applyPlan(plan);
    expect(v.files.has('P/P.md')).toBe(true);
    expect(v.links('P/plan.md')).toEqual(['[P](P/P.md)']);
  });

  it('откат по всему хранилищу очищает и исключённые позже папки', async () => {
    const v = await make({ ...sample(), 'Z/z.md': '' });
    await v.build([...ALL, 'Z']);
    v.plugin.settings.excludeFolders.push('Z');
    await v.undo();
    expect(v.files.get('Z/z.md')).toBe('');
    expect(v.files.has('Z/Z.md')).toBe(false);
  });
});

describe('выбор отдельных файлов', () => {
  const two = () => ({ 'A/one.md': '1', 'A/two.md': '2', 'A/B/three.md': '3' });

  it('связывает только выбранные файлы, остальные не меняет', async () => {
    const v = await make(two());
    await v.plugin.applyPlan(await v.plugin.buildPlan(v.prepare(['A']), new Set(['A/one.md'])));
    expect(v.links('A/one.md')).toEqual(['[A](A/A.md)']);
    expect(v.files.get('A/two.md')).toBe('2');
    expect(v.files.get('A/B/three.md')).toBe('3');
  });

  it('снятый файл сохраняет прежнюю связь при повторном построении', async () => {
    const v = await make(two());
    await v.build(['A']);
    const plan = await v.plugin.buildPlan(v.prepare(['A']), new Set(['A/one.md']));
    expect(plan.writes).toEqual([]);
    expect(v.links('A/two.md')).toEqual(['[A](A/A.md)']);
  });

  it('удаляет связь только у выбранного файла, не затрагивая папки', async () => {
    const v = await make(two());
    await v.build(['A', 'A/B']);
    await v.plugin.applyPlan(await v.plugin.buildUndoPlan(v.prepare([]), new Set(['A/one.md'])));
    expect(v.files.get('A/one.md')).toBe('1');
    expect(v.links('A/two.md')).toEqual(['[A](A/A.md)']);
    expect(v.links('A/B/B.md')).toEqual(['[A](A/A.md)']);
    expect(v.files.has('A/A.md')).toBe(true);
  });

  it('все папки без одного файла — это не полный откат', async () => {
    const v = await make(two());
    await v.build(['A', 'A/B']);
    const picked = new Set(['A/one.md', 'A/B/three.md']);
    await v.plugin.applyPlan(await v.plugin.buildUndoPlan(v.prepare('all'), picked));
    expect(v.links('A/two.md')).toEqual(['[A](A/A.md)']);
    expect(v.files.has('A/A.md')).toBe(true);
  });
});

describe('связь на любой уровень выше', () => {
  const deep = () => ({ 'P/p.md': '', 'P/S/s.md': '', 'P/S/C/ui.md': '' });
  const levels = ['P', 'P/S', 'P/S/C'];
  const choose = async (v: Awaited<ReturnType<typeof make>>, entries: Array<[string, string]>, selected = levels) => {
    const plan = await v.plugin.buildPlan(v.prepare(selected), undefined, new Map(entries));
    await v.plugin.applyPlan(plan);
    return plan;
  };

  it('папка и файл связываются через уровень и это переживает повторный запуск', async () => {
    const v = await make(deep());
    await choose(v, [['P/S/C/C.md', 'P/P.md'], ['P/S/C/ui.md', 'P/P.md']]);
    expect(v.links('P/S/C/C.md')).toEqual(['[P](P/P.md)']);
    expect(v.links('P/S/C/ui.md')).toEqual(['[P](P/P.md)']);
    expect((await v.build(levels)).writes).toEqual([]);
    expect((await v.build(['P/S'])).writes).toEqual([]);
  });

  it('меняет уже существующую связь и умеет вернуть обычную', async () => {
    const v = await make(deep());
    await v.build(levels);
    await choose(v, [['P/S/C/C.md', 'P/P.md']]);
    expect(v.links('P/S/C/C.md')).toEqual(['[P](P/P.md)']);
    await choose(v, [['P/S/C/C.md', 'P/S/S.md']]);
    expect(v.links('P/S/C/C.md')).toEqual(['[S](P/S/S.md)']);
    expect(v.plugin.journal.manual).toEqual({});
  });

  it('не принимает цель, которая не находится выше источника', async () => {
    const v = await make({ ...deep(), 'Z/z.md': '' });
    await choose(v, [['P/S/C/C.md', 'Z/Z.md'], ['P/S/S.md', 'P/S/S.md']], [...levels, 'Z']);
    expect(v.links('P/S/C/C.md')).toEqual(['[S](P/S/S.md)']);
    expect(v.links('P/S/S.md')).toEqual(['[P](P/P.md)']);
  });

  it('если заметки выбранной цели нет, связь не меняется и есть конфликт', async () => {
    const v = await make(deep());
    await v.build(['P/S']);
    const plan = await choose(v, [['P/S/s.md', 'P/P.md']], ['P/S']);
    expect(plan.conflicts.map((c: any) => c.path)).toEqual(['P/S/s.md']);
    expect(v.links('P/S/s.md')).toEqual(['[S](P/S/S.md)']);
  });

  it('откат верхней папки убирает дальнюю связь невыбранной, полный — возвращает всё', async () => {
    const v = await make(deep());
    await choose(v, [['P/S/C/C.md', 'P/P.md']]);
    await v.undo(['P']);
    expect(v.links('P/S/C/C.md')).toEqual([]);
    expect(v.plugin.journal.manual).toEqual({});
    await v.undo();
    expect(snapshot(v.files)).toEqual(snapshot(new Map(Object.entries(deep()))));
  });

  it('ручная цель переносится при переименовании файла', async () => {
    const v = await make(deep());
    await choose(v, [['P/S/C/ui.md', 'P/P.md']]);
    await v.plugin.remapJournalPath('P/S/C/ui.md', 'P/S/C/view.md');
    expect(v.plugin.journal.manual).toEqual({ 'P/S/C/view.md': 'P/P.md' });
  });
});

describe('связи по реальному содержимому файлов', () => {
  const wipe = (v: Awaited<ReturnType<typeof make>>) => {
    v.plugin.journal = { version: 1, links: {}, generatedNotes: [], createdFrontmatter: [], createdLinksProperty: [] };
  };

  it('без журнала находит всю иерархию, повторное построение ничего не меняет', async () => {
    const v = await make(sample());
    await v.build(ALL);
    const before = structuredClone(v.plugin.journal.links);
    wipe(v);
    await v.plugin.syncFromFiles();
    expect(v.plugin.journal.links).toEqual(before);
    expect(v.plugin.journal.generatedNotes.sort()).toEqual(['P/P.md', 'P/S/C/C.md', 'P/S/S.md']);
    expect((await v.build(ALL)).writes).toEqual([]);
  });

  it('после потери журнала откат убирает связи и созданные заметки', async () => {
    const v = await make(sample());
    await v.build(ALL);
    wipe(v);
    await v.plugin.syncFromFiles();
    await v.undo();
    expect(snapshot(v.files)).toEqual(snapshot(new Map(Object.entries(sample()))));
  });

  it('ссылки не по иерархии не попадают в журнал и не трогаются', async () => {
    const v = await make({ ...sample(), 'X/x.md': 'x', 'P/plan.md': '---\nСсылки:\n  - "[x](X/x.md)"\n---\nплан' });
    wipe(v);
    await v.plugin.syncFromFiles();
    expect(v.plugin.journal.links).toEqual({});
    await v.build(ALL);
    expect(v.files.get('P/plan.md')).toContain('X/x.md');
    expect(v.links('P/plan.md')).toEqual(['[x](X/x.md)', '[P](P/P.md)']);
  });

  it('ссылка через уровень сохраняется как ручная', async () => {
    const v = await make(sample());
    await v.build(ALL);
    v.files.set('P/S/C/ui.md', '---\nСсылки:\n  - "[P](P/P.md)"\n---\nui');
    wipe(v);
    await v.plugin.syncFromFiles();
    expect(v.plugin.journal.links['P/S/C/ui.md']).toEqual(['P/P.md']);
    expect(v.plugin.journal.manual).toEqual({ 'P/S/C/ui.md': 'P/P.md' });
    expect((await v.build(ALL)).writes).toEqual([]);
  });

  it('определяет формат ссылок, если настроек нет', async () => {
    const v = await make({ 'P/P.md': '', 'P/a.md': '---\nСсылки:\n  - "[[P/P|P]]"\n---\n' });
    await v.plugin.syncFromFiles();
    expect(v.plugin.settings.linkFormat).toBe('wikilink');
  });

  it('связь можно убрать отдельно: файл теряет её, остальные остаются', async () => {
    const v = await make(sample());
    await v.build(ALL);
    const plan = await v.plugin.buildPlan(v.prepare(ALL), undefined, new Map(), new Set(['P/plan.md']));
    expect(plan.writes.map((w: any) => w.path)).toEqual(['P/plan.md']);
    await v.plugin.applyPlan(plan);
    expect(v.files.get('P/plan.md')).toBe('план');
    expect(v.plugin.journal.links['P/plan.md']).toBeUndefined();
    expect(v.links('P/S/api.md')).toEqual(['[S](P/S/S.md)']);
  });
});

describe('чужой формат ссылок не переписывается', () => {
  it('выбор родителя не трогает уже связанные соседние папки', async () => {
    const v = await make({ 'S/S.md': '', 'S/D/D.md': '---\nСсылки:\n  - "[Soft](S/S.md)"\n---\n', 'S/D/a.md': '---\nСсылки:\n  - "[D](S/D/D.md)"\n---\n', 'S/H/H.md': '---\nСсылки:\n  - "[[S/S|Soft]]"\n---\n', 'S/H/b.md': 'b', 'S/N/n.md': 'n' });
    await v.plugin.syncFromFiles();
    const before = new Map(v.files);
    const plan = await v.plugin.buildPlan(v.prepare(['S', 'S/N']));
    expect(plan.writes.map((w: any) => w.path).sort()).toEqual(['S/N/N.md', 'S/N/n.md']);
    await v.plugin.applyPlan(plan);
    expect(v.files.get('S/H/H.md')).toBe(before.get('S/H/H.md'));
    expect(v.files.get('S/D/D.md')).toBe(before.get('S/D/D.md'));
  });

  it('выбор родителя не подключает невыбранные папки, у которых заметка ни на что не ссылается', async () => {
    const v = await make({ 'S/S.md': '', 'S/D/D.md': '', 'S/D/a.md': '---\nСсылки:\n  - "[D](S/D/D.md)"\n---\n', 'S/N/n.md': 'n' });
    await v.plugin.syncFromFiles();
    const plan = await v.plugin.buildPlan(v.prepare(['S', 'S/N']));
    expect(plan.writes.map((w: any) => w.path).sort()).toEqual(['S/N/N.md', 'S/N/n.md']);
  });

  it('автоматически отмеченная папка (из-за файла) не подключается к выбранному родителю', async () => {
    const v = await make({ 'S/S.md': '', 'S/H/H.md': '', 'S/H/b.md': 'b', 'S/L/L.md': '', 'S/L/c.md': 'c' });
    const root = v.prepare(['S', 'S/H', 'S/L']);
    const mark = (node: any): void => { if (node.path === 'S/H') node.implicit = true; node.children.forEach(mark); };
    mark(root);
    const plan = await v.plugin.buildPlan(root, new Set(['S/H/b.md']));
    expect(plan.writes.map((w: any) => w.path).sort()).toEqual(['S/H/b.md', 'S/L/L.md']);
  });
});

describe('localization and configurable link property', () => {
  it('uses "Links" by default when Obsidian language is English and supports undo', async () => {
    const v = await make({ 'Projects/note.md': 'content' }, { lang: 'en' });
    expect(v.plugin.settings.linkProperty).toBe('Links');
    await v.build(['Projects']);
    expect(v.files.get('Projects/note.md')).toContain('Links:\n  - "[Projects](Projects/Projects.md)"');
    expect(v.files.get('Projects/Projects.md')).toContain('Links: []');
    await v.undo();
    expect(v.files.get('Projects/note.md')).toBe('content');
    expect(v.files.has('Projects/Projects.md')).toBe(false);
  });

  it('supports custom property names with spaces', async () => {
    const v = await make({ 'Docs/intro.md': 'hi' }, { lang: 'en' });
    v.plugin.settings.linkProperty = 'Parent Links';
    await v.build(['Docs']);
    expect(v.files.get('Docs/intro.md')).toContain('"Parent Links":\n  - "[Docs](Docs/Docs.md)"');
    v.plugin.journal = { version: 1, links: {}, generatedNotes: [], createdFrontmatter: [], createdLinksProperty: [] };
    await v.plugin.syncFromFiles();
    expect(v.plugin.journal.links['Docs/intro.md']).toEqual(['Docs/Docs.md']);
    await v.undo();
    expect(v.files.get('Docs/intro.md')).toBe('hi');
  });

  it('preserves legacy "Ссылки" property when upgrading with existing journal data', async () => {
    const v = await make(
      { 'P/a.md': '---\nСсылки:\n  - "[P](P/P.md)"\n---\n' },
      {
        lang: 'en',
        savedData: {
          settings: { linkFormat: 'markdown', excludeFolders: [] },
          journal: { version: 1, links: { 'P/a.md': ['P/P.md'] }, generatedNotes: [] },
        },
      },
    );
    expect(v.plugin.settings.linkProperty).toBe('Ссылки');
  });
});
