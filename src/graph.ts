// Link model for the tree overlay in Git Graph style. No Obsidian or DOM dependencies.
export interface GraphWrite {
  path: string;
  owned: string[];
  /** Targets whose links are being added or rewritten. */
  targets?: string[];
  created?: boolean;
  trash?: boolean;
}

export type EdgeState = 'new' | 'kept' | 'removed';
export type Category = 'new' | 'changed' | 'removed';
export type NodeState = 'create' | 'trash' | 'change' | 'same';

export interface LinkEdge { source: string; target: string; state: EdgeState; category: Category | null }
export interface NodeInfo { state: NodeState; categories: Set<Category> }
export interface LinkModel { edges: LinkEdge[]; nodes: Map<string, NodeInfo> }

export const COLOR_COUNT = 7;

/** Computes plugin-owned edges as they will appear after applying the plan; removals are marked. */
export function computeLinks(inScope: ReadonlySet<string>, links: Record<string, string[]>, writes: GraphWrite[]): LinkModel {
  const byPath = new Map(writes.map((write) => [write.path, write]));
  const edges: LinkEdge[] = [];
  const nodes = new Map<string, NodeInfo>();
  const node = (path: string): NodeInfo => {
    let info = nodes.get(path);
    if (!info) nodes.set(path, info = { state: 'same', categories: new Set() });
    return info;
  };

  for (const write of writes) {
    if (!inScope.has(write.path)) continue;
    const info = node(write.path);
    info.state = write.trash ? 'trash' : write.created ? 'create' : 'change';
    if (write.created) info.categories.add('new');
    if (write.trash) info.categories.add('removed');
  }

  for (const source of new Set([...Object.keys(links), ...byPath.keys()])) {
    if (!inScope.has(source)) continue;
    const write = byPath.get(source);
    const before = links[source] ?? [];
    const after = write ? (write.trash ? [] : write.owned) : before;
    // Replacing one target with another is categorized as changed rather than new + removed.
    const replaced = after.some((target) => !before.includes(target)) && before.some((target) => !after.includes(target));
    for (const target of new Set([...before, ...after])) {
      const state: EdgeState = !after.includes(target) ? 'removed' : before.includes(target) ? 'kept' : 'new';
      let category: Category | null = null;
      if (state === 'kept') category = write?.targets?.includes(target) ? 'changed' : null;
      else category = replaced ? 'changed' : state;
      edges.push({ source, target, state, category });
      if (category) node(source).categories.add(category);
    }
  }
  // Draw removed edges underneath kept and new edges.
  const weight: Record<EdgeState, number> = { removed: 0, kept: 1, new: 2 };
  edges.sort((a, b) => weight[a.state] - weight[b.state]);
  return { edges, nodes };
}

export function countCategories(paths: Iterable<string>, model: LinkModel): Record<Category, number> {
  const counts: Record<Category, number> = { new: 0, changed: 0, removed: 0 };
  for (const path of paths) for (const category of model.nodes.get(path)?.categories ?? []) counts[category]++;
  return counts;
}

/** matched: notes matching the active filter; shown: matched notes plus the other endpoint of their edges. */
export function filterPaths(model: LinkModel, filter: ReadonlySet<Category>): { matched: Set<string>; shown: Set<string> } {
  const matched = new Set<string>();
  for (const [path, info] of model.nodes) {
    if ([...info.categories].some((category) => filter.has(category))) matched.add(path);
  }
  const shown = new Set(matched);
  for (const edge of model.edges) {
    if (edge.category && filter.has(edge.category)) { shown.add(edge.source); shown.add(edge.target); }
  }
  return { matched, shown };
}

/** SVG path: straight down along the target lane, then a smooth curve to the child dot. */
export function edgePath(x1: number, y1: number, x2: number, y2: number, bendHeight: number): string {
  const direction = y2 >= y1 ? 1 : -1;
  const bend = Math.min(bendHeight, Math.abs(y2 - y1));
  const turn = y2 - direction * bend;
  const middle = turn + (direction * bend) / 2;
  return `M ${x1} ${y1} L ${x1} ${turn} C ${x1} ${middle} ${x2} ${middle} ${x2} ${y2}`;
}
