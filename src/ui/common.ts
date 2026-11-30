/** 页面共用的小组件。 */

import { h, icons } from './dom';

export function emptyState(title: string, desc: string, ...actions: HTMLElement[]): HTMLElement {
  return h(
    'div',
    { class: 'empty-state' },
    icons.core3d(),
    h('div', { class: 'big' }, title),
    h('div', { style: { maxWidth: '460px', lineHeight: '1.6' } }, desc),
    actions.length ? h('div', { class: 'row', style: { marginTop: '10px' } }, ...actions) : null,
  );
}

export function seedButton(onClick: () => void | Promise<void>): HTMLElement {
  const btn = h('button', { class: 'primary' }, icons.import(), h('span', {}, '载入演示钻孔'));
  btn.addEventListener('click', async () => {
    btn.setAttribute('disabled', 'true');
    try {
      await onClick();
    } finally {
      btn.removeAttribute('disabled');
    }
  });
  return btn;
}

export function section(title: string, ...body: (HTMLElement | string | null)[]): HTMLElement {
  return h('div', { class: 'card' }, h('div', { class: 'card-h' }, h('span', { class: 't' }, title)), h('div', { class: 'card-b' }, ...body));
}

export function field(label: string, control: HTMLElement): HTMLElement {
  return h('label', { class: 'col', style: { gap: '4px' } }, h('span', { class: 'tiny muted' }, label), control);
}

export function stat(label: string, value: string, cls = ''): HTMLElement {
  return h(
    'div',
    { class: 'col', style: { gap: '2px' } },
    h('span', { class: 'tiny muted' }, label),
    h('span', { class: `mono ${cls}`, style: { fontSize: '15px' } }, value),
  );
}
