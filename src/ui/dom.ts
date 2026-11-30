/** 轻量 DOM 工具: 无框架, 直接建元素。 */

type Attrs = Record<string, unknown>;
type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset' && typeof v === 'object') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'html') el.innerHTML = String(v);
    else if (k in el) (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) append(el, c);
  return el;
}

function append(el: Element, c: Child) {
  if (c === null || c === undefined || c === false) return;
  if (c instanceof Node) el.appendChild(c);
  else el.appendChild(document.createTextNode(String(c)));
}

export function svg(path: string, size = 16, extra = ''): SVGSVGElement {
  const wrap = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  wrap.setAttribute('viewBox', '0 0 24 24');
  wrap.setAttribute('width', String(size));
  wrap.setAttribute('height', String(size));
  wrap.setAttribute('fill', 'none');
  wrap.setAttribute('stroke', 'currentColor');
  wrap.setAttribute('stroke-width', '1.7');
  wrap.setAttribute('stroke-linecap', 'round');
  wrap.setAttribute('stroke-linejoin', 'round');
  wrap.classList.add('ico');
  if (extra) wrap.innerHTML = `<path d="${path}" ${extra}/>`;
  else wrap.innerHTML = `<path d="${path}"/>`;
  return wrap;
}

export const icons = {
  holes: () => svg('M4 6h16M4 12h16M4 18h10', 15),
  boxes: () => svg('M3 5h18v6H3zM3 13h18v6H3z', 15),
  stitch: () => svg('M4 4v16M8 4v16M12 4v16M16 4v16M20 4v16', 15),
  core3d: () => svg('M7 4c-2 0-3 .8-3 2v12c0 1.2 1 2 3 2h10c2 0 3-.8 3-2V6c0-1.2-1-2-3-2zM7 4c0 2 1.3 3 2 3s2-1 2-3M13 4c0 2 1.3 3 2 3s2-1 2-3', 15),
  fracture: () => svg('M3 15c3-5 6 5 9 2s6-4 9-8', 15),
  log: () => svg('M4 20V8l4-3 4 3 4-3 4 3v12M4 20h16M8 12v8M12 11v9M16 12v8', 15),
  import: () => svg('M12 3v12m0 0l-4-4m4 4l4-4M4 21h16', 15),
  play: () => svg('M6 4l14 8-14 8z', 15),
  plus: () => svg('M12 5v14M5 12h14', 15),
  trash: () => svg('M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14', 15),
  download: () => svg('M12 3v12m0 0l-4-4m4 4l4-4M4 21h16', 15),
  fit: () => svg('M4 8V5h3M20 8V5h-3M4 16v3h3M20 16v3h-3', 15),
  cube: () => svg('M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 22V12', 15),
  eye: () => svg('M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 9a3 3 0 100 6 3 3 0 000-6z', 15),
  measure: () => svg('M3 3l18 18M7 3v4M3 7h4M17 21v-4M21 17h-4', 15),
  chart: () => svg('M4 20V4M4 20h16M8 16V9M12 16V6M16 16v-4', 15),
  pdf: () => svg('M6 2h8l4 4v16H6zM14 2v4h4M9 13h5M9 17h5', 15),
  settings: () => svg('M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 008 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 8a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9c.2.61.75 1.03 1.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z', 15),
};

export function toast(msg: string, kind: 'info' | 'ok' | 'err' = 'info', ms = 3200) {
  let wrap = document.querySelector('.toast-wrap');
  if (!wrap) {
    wrap = h('div', { class: 'toast-wrap' });
    document.body.appendChild(wrap);
  }
  const t = h('div', { class: `toast ${kind === 'err' ? 'err' : kind === 'ok' ? 'ok' : ''}` }, msg);
  wrap.appendChild(t);
  setTimeout(() => {
    t.style.opacity = '0';
    t.style.transition = 'opacity .25s';
    setTimeout(() => t.remove(), 260);
  }, ms);
}

export function clear(el: Element) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function fmtDepth(d: number, digits = 2): string {
  return d.toFixed(digits);
}

/** 简易模态框 */
export function modal(title: string, body: HTMLElement, actions: HTMLElement[]): void {
  const dlg = h('dialog', {}, h('div', { class: 'card-h' }, title), h('div', { class: 'card-b' }, body), h('div', { style: { padding: '0 12px 12px', display: 'flex', gap: '8px', justifyContent: 'flex-end' } }, ...actions));
  document.body.appendChild(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}
