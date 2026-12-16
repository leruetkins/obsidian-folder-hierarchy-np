// Перетаскивание связи мышью: от точки заметки на строку папки выше.
const SVG = 'http://www.w3.org/2000/svg';
const THRESHOLD = 4;
const EDGE = 36;

export interface DragOptions {
  tree: HTMLElement;
  canvas: HTMLElement;
  handle: HTMLElement;
  /** Ключи строк папок, на которые можно бросить связь. */
  targets: Set<string>;
  onStart(cancel: () => void): void;
  /** key — строка под указателем или null, если связь отпущена мимо или отменена. */
  onEnd(key: string | null): void;
}

export function enableLinkDrag(options: DragOptions): void {
  const { tree, canvas, handle, targets } = options;
  handle.addEventListener('pointerdown', (down: PointerEvent) => {
    if (down.button !== 0) return;
    down.preventDefault();
    let started = false;
    let over: HTMLElement | null = null;
    let pointer = { x: down.clientX, y: down.clientY };
    let svg: SVGElement | null = null;
    let line: SVGElement | null = null;
    let frame = 0;

    const rows = (): HTMLElement[] => Array.from(canvas.querySelectorAll<HTMLElement>('[data-drop]'))
      .filter((row) => targets.has(row.dataset.drop!));

    // Положения пересчитываются в координаты дерева с учётом прокрутки и масштаба окна.
    const local = (x: number, y: number): [number, number] => {
      const box = canvas.getBoundingClientRect();
      const scale = canvas.offsetWidth ? box.width / canvas.offsetWidth : 1;
      return [(x - box.left) / scale, (y - box.top) / scale];
    };
    const center = (element: Element): [number, number] => {
      const rect = element.getBoundingClientRect();
      return local(rect.left + rect.width / 2, rect.top + rect.height / 2);
    };

    const update = (): void => {
      const hit = document.elementFromPoint(pointer.x, pointer.y)?.closest<HTMLElement>('[data-drop]') ?? null;
      const next = hit && canvas.contains(hit) && targets.has(hit.dataset.drop!) ? hit : null;
      if (next !== over) {
        over?.classList.remove('is-drop-over');
        next?.classList.add('is-drop-over');
        over = next;
      }
      const [x1, y1] = center(handle);
      const anchor = over?.querySelector('.fh-node');
      const [x2, y2] = anchor ? center(anchor) : local(pointer.x, pointer.y);
      line?.setAttribute('d', `M ${x1} ${y1} C ${x1 - 24} ${y1} ${x2 - 24} ${y2} ${x2} ${y2}`);
    };

    const autoScroll = (): void => {
      const rect = tree.getBoundingClientRect();
      const speed = pointer.y < rect.top + EDGE ? -9 : pointer.y > rect.bottom - EDGE ? 9 : 0;
      if (speed) { tree.scrollTop += speed; update(); }
      frame = window.requestAnimationFrame(autoScroll);
    };

    const finish = (key: string | null): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', keydown, true);
      if (!started) return;
      started = false;
      window.cancelAnimationFrame(frame);
      svg?.parentNode?.removeChild(svg);
      rows().forEach((row) => row.classList.remove('is-drop-target', 'is-drop-over'));
      tree.classList.remove('is-dragging');
      options.onEnd(key);
    };

    const move = (event: PointerEvent): void => {
      pointer = { x: event.clientX, y: event.clientY };
      if (!started) {
        if (Math.hypot(pointer.x - down.clientX, pointer.y - down.clientY) < THRESHOLD) return;
        started = true;
        svg = document.createElementNS(SVG, 'svg') as SVGElement;
        svg.setAttribute('class', 'fh-drag-layer');
        line = document.createElementNS(SVG, 'path') as SVGElement;
        svg.appendChild(line);
        canvas.appendChild(svg);
        tree.classList.add('is-dragging');
        rows().forEach((row) => row.classList.add('is-drop-target'));
        options.onStart(() => finish(null));
        frame = window.requestAnimationFrame(autoScroll);
      }
      update();
    };
    const up = (event: PointerEvent): void => {
      pointer = { x: event.clientX, y: event.clientY };
      if (started) update();
      finish(over?.dataset.drop ?? null);
    };
    const cancel = (): void => finish(null);
    const keydown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !started) return;
      event.preventDefault();
      event.stopPropagation();
      finish(null);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', keydown, true);
  });
}
