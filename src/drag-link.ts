// Pointer drag-to-link: from a note dot onto any ancestor folder row above.
const SVG = 'http://www.w3.org/2000/svg';
const THRESHOLD = 4;
const EDGE = 36;

export interface DragOptions {
  tree: HTMLElement;
  canvas: HTMLElement;
  handle: HTMLElement;
  /** Keys of folder rows that can accept the dropped link. */
  targets: Set<string>;
  onStart(cancel: () => void): void;
  /** Key of the target folder under the pointer, or null if cancelled/missed. */
  onEnd(key: string | null): void;
}

export function enableLinkDrag(options: DragOptions): void {
  const { tree, canvas, handle, targets } = options;
  const doc = canvas.ownerDocument ?? document;
  const win = doc.defaultView ?? window;

  handle.addEventListener('pointerdown', (down: PointerEvent) => {
    if (down.button !== 0) return;
    down.preventDefault();
    let started = false;
    let over: HTMLElement | null = null;
    let pointer = { x: down.clientX, y: down.clientY };
    let svg: SVGElement | null = null;
    let line: SVGElement | null = null;
    let frame = 0;

    const rows = (): HTMLElement[] =>
      Array.from(canvas.querySelectorAll<HTMLElement>('[data-drop]'))
        .filter((row) => targets.has(row.dataset.drop!));

    // Convert viewport coordinates into scaled local canvas coordinates.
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
      const hit = doc.elementFromPoint(pointer.x, pointer.y)?.closest<HTMLElement>('[data-drop]') ?? null;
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
      frame = win.requestAnimationFrame(autoScroll);
    };

    const finish = (key: string | null): void => {
      win.removeEventListener('pointermove', move);
      win.removeEventListener('pointerup', up);
      win.removeEventListener('pointercancel', cancel);
      win.removeEventListener('keydown', keydown, true);
      if (!started) return;
      started = false;
      win.cancelAnimationFrame(frame);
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
        svg = doc.createElementNS(SVG, 'svg');
        svg.setAttribute('class', 'fh-drag-layer');
        line = doc.createElementNS(SVG, 'path');
        svg.appendChild(line);
        canvas.appendChild(svg);
        tree.classList.add('is-dragging');
        rows().forEach((row) => row.classList.add('is-drop-target'));
        options.onStart(() => finish(null));
        frame = win.requestAnimationFrame(autoScroll);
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

    win.addEventListener('pointermove', move);
    win.addEventListener('pointerup', up);
    win.addEventListener('pointercancel', cancel);
    win.addEventListener('keydown', keydown, true);
  });
}
