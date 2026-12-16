import { edgePath, LinkEdge } from './graph';

const SVG = 'http://www.w3.org/2000/svg';
const BEND = 24;

export interface TreeNode {
  row: HTMLElement;
  /** Место точки в начале строки. */
  anchor: HTMLElement;
  folder: boolean;
  /** Цвет линий, входящих в эту заметку; null — на неё в дереве не ссылаются. */
  color: number | null;
}

function svgElement(parent: Element, tag: string, attributes: Record<string, string | number>): SVGElement {
  const element = document.createElementNS(SVG, tag) as SVGElement;
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  parent.appendChild(element);
  return element;
}

/**
 * Рисует линии поверх дерева. Положение точек берётся из самой разметки, потому что строки
 * бывают разной высоты. Возвращает функцию, которую нужно вызвать перед следующей перерисовкой.
 */
export function drawTreeLines(canvas: HTMLElement, nodes: Map<string, TreeNode>, edges: LinkEdge[]): () => void {
  const svg = document.createElementNS(SVG, 'svg') as SVGElement;
  svg.setAttribute('class', 'fh-tree-lines');
  svg.setAttribute('aria-hidden', 'true');
  canvas.appendChild(svg);

  const visible = edges.filter((edge) => nodes.has(edge.source) && nodes.has(edge.target));
  const sourceColor = new Map<string, number>();
  for (const edge of visible) {
    if (edge.state !== 'removed' || !sourceColor.has(edge.source)) sourceColor.set(edge.source, nodes.get(edge.target)!.color ?? 0);
  }
  const draw = (): void => {
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const box = canvas.getBoundingClientRect();
    // Анимация открытия окна может масштабировать его; координаты переводятся в обычные.
    const scale = canvas.offsetWidth ? box.width / canvas.offsetWidth : 1;
    const position = new Map<string, [number, number]>();
    nodes.forEach((item, key) => {
      const rect = item.anchor.getBoundingClientRect();
      position.set(key, [(rect.left - box.left + rect.width / 2) / scale, (rect.top - box.top + rect.height / 2) / scale]);
    });
    svg.setAttribute('width', String(canvas.offsetWidth));
    svg.setAttribute('height', String(canvas.offsetHeight));
    visible.forEach((edge) => {
      const [x1, y1] = position.get(edge.target)!;
      const [x2, y2] = position.get(edge.source)!;
      svgElement(svg, 'path', {
        class: `fh-edge fh-edge-${edge.state} fh-color-${nodes.get(edge.target)!.color ?? 0}`,
        d: edgePath(x1, y1, x2, y2, BEND),
      });
    });
    nodes.forEach((item, key) => {
      const [cx, cy] = position.get(key)!;
      const color = item.color ?? sourceColor.get(key);
      svgElement(svg, 'circle', {
        class: `fh-dot ${item.folder ? 'fh-dot-folder' : 'fh-dot-file'} ${color === undefined ? 'fh-dot-unlinked' : `fh-color-${color}`}`,
        cx, cy, r: item.folder ? 5.5 : 3.5,
      });
    });
  };

  draw();
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  const observer = new ResizeObserver(() => draw());
  observer.observe(canvas);
  return () => observer.disconnect();
}
