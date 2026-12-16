import { describe, expect, it } from 'vitest';
import { Category, computeLinks, countCategories, edgePath, filterPaths, GraphWrite, LinkModel } from '../src/graph';

const scope = new Set(['P/P.md', 'P/a.md', 'P/x.md', 'P/S/S.md', 'P/S/b.md']);
const view = (m: LinkModel) => m.edges.map((e) => `${e.source}>${e.target}:${e.state}:${e.category}`).sort();
const links = { 'P/a.md': ['P/P.md'], 'P/x.md': ['P/P.md'], 'P/S/b.md': ['P/P.md'] };
const writes: GraphWrite[] = [
  { path: 'P/x.md', owned: [] },
  { path: 'P/S/b.md', owned: ['P/S/S.md'], targets: ['P/S/S.md'] },
  { path: 'P/S/S.md', owned: ['P/P.md'], targets: ['P/P.md'], created: true },
];

describe('модель связей', () => {
  it('различает новые, заменённые и удаляемые связи', () => {
    expect(view(computeLinks(scope, links, writes))).toEqual([
      'P/S/S.md>P/P.md:new:new',
      'P/S/b.md>P/P.md:removed:changed',
      'P/S/b.md>P/S/S.md:new:changed',
      'P/a.md>P/P.md:kept:null',
      'P/x.md>P/P.md:removed:removed',
    ]);
  });

  it('считает заметки по категориям и фильтрует с концами линий', () => {
    const model = computeLinks(scope, links, writes);
    expect(countCategories(scope, model)).toEqual({ new: 1, changed: 1, removed: 1 });
    const only = (category: Category) => filterPaths(model, new Set([category]));
    expect([...only('removed').matched]).toEqual(['P/x.md']);
    expect([...only('removed').shown].sort()).toEqual(['P/P.md', 'P/x.md']);
    expect([...only('changed').shown].sort()).toEqual(['P/P.md', 'P/S/S.md', 'P/S/b.md']);
  });

  it('переписывание той же ссылки — изменение, корзина — удаление, чужая область скрыта', () => {
    const rewritten = computeLinks(scope, links, [{ path: 'P/a.md', owned: ['P/P.md'], targets: ['P/P.md'] }]);
    expect(rewritten.nodes.get('P/a.md')!.categories).toEqual(new Set(['changed']));
    const trashed = computeLinks(scope, { 'P/S/S.md': ['P/P.md'], 'Z/z.md': ['Z/Z.md'] },
      [{ path: 'P/S/S.md', owned: [], trash: true }]);
    expect(view(trashed)).toEqual(['P/S/S.md>P/P.md:removed:removed']);
    expect(trashed.nodes.get('P/S/S.md')!.state).toBe('trash');
  });

  it('линия начинается у цели и заканчивается у дочерней точки', () => {
    expect(edgePath(12, 15, 32, 105, 30)).toBe('M 12 15 L 12 75 C 12 90 32 90 32 105');
  });
});
