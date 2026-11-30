/**
 * 岩性分段编录编辑器 (模态)。
 * 可增删/修改岩性段: 深度区间、代码、名称、颜色、粒度、蚀变、强度。
 * RQD 由裂隙自动计算 (此处只读展示)。
 */

import { h, clear, toast } from '../ui/dom';
import { db } from '../core/db';
import { store } from '../ui/store';
import type { LithoSegment, GrainSize, Alteration, RockStrength, Borehole } from '../core/types';
import { GRAIN_LABEL, ALTER_LABEL, STRENGTH_LABEL } from '../ui/labels';

const GRAINS = Object.keys(GRAIN_LABEL) as GrainSize[];
const ALTERS = Object.keys(ALTER_LABEL) as Alteration[];
const STRENGTHS = Object.keys(STRENGTH_LABEL) as RockStrength[];

const PRESET_COLORS = [
  '#b08d74', '#9c9088', '#5f7869', '#7a6f5c', '#9c8c62',
  '#cfcbc0', '#7a6656', '#848a88', '#c9a227', '#8a6db0',
];

export function openLithoEditor(hole: Borehole, onSaved: () => void) {
  const rows: LithoSegment[] = store.state.litho.map((s) => ({ ...s }));
  const dlg = h('dialog', { style: { width: 'min(1080px, 97vw)', maxWidth: 'none' } });
  const body = h('div', { class: 'card-b', style: { maxHeight: '66vh', overflow: 'auto' } });

  function rebuild() {
    clear(body);
    const table = h('table', { class: 'grid', style: { width: '100%' } });
    table.appendChild(
      h('thead', {}, h('tr', {},
        h('th', {}, '起深'), h('th', {}, '止深'), h('th', {}, '代码'), h('th', {}, '名称'),
        h('th', {}, '颜色'), h('th', {}, '粒度'), h('th', {}, '蚀变'), h('th', {}, '强度'), h('th', {}, ''),
      )),
    );
    const tb = h('tbody');
    rows.forEach((r, i) => {
      const tr = h('tr', {});
      const numCell = (val: number, set: (v: number) => void) =>
        h('td', {}, h('input', { type: 'number', value: String(val), step: '0.1', style: { width: '64px', padding: '2px 4px' }, onchange: (e: Event) => set(Number((e.target as HTMLInputElement).value)) }));
      tr.append(
        numCell(r.from, (v) => (r.from = v)),
        numCell(r.to, (v) => (r.to = v)),
        h('td', {}, h('input', { value: r.code, style: { width: '44px', padding: '2px 4px' }, onchange: (e: Event) => (r.code = (e.target as HTMLInputElement).value) })),
        h('td', { class: 'txt' }, h('input', { value: r.name, style: { width: '120px', padding: '2px 4px' }, onchange: (e: Event) => (r.name = (e.target as HTMLInputElement).value) })),
        h('td', {}, h('input', { type: 'color', value: r.color, style: { width: '34px', height: '24px', padding: '0' }, onchange: (e: Event) => (r.color = (e.target as HTMLInputElement).value) })),
        selectCell(GRAINS, GRAIN_LABEL, r.grain, (v) => (r.grain = v as GrainSize)),
        selectCell(ALTERS, ALTER_LABEL, r.alteration, (v) => (r.alteration = v as Alteration)),
        selectCell(STRENGTHS, STRENGTH_LABEL, r.strength, (v) => (r.strength = v as RockStrength)),
        h('td', {}, h('button', { class: 'small ghost danger', onclick: () => { rows.splice(i, 1); rebuild(); } }, '删')),
      );
      tb.appendChild(tr);
    });
    table.appendChild(tb);
    body.appendChild(table);

    body.append(
      h('div', { class: 'row', style: { marginTop: '10px', gap: '8px' } },
        h('button', { class: 'small', onclick: () => { rows.push(newSegment(hole, rows)); rebuild(); } }, '＋ 添加岩性段'),
        h('div', { class: 'grow' }),
        h('span', { class: 'tiny muted' }, `RQD 由裂隙间距自动计算; 共 ${rows.length} 段`),
      ),
    );
  }

  function selectCell(keys: string[], labels: Record<string, string>, val: string, set: (v: string) => void) {
    const sel = h('select', { style: { padding: '2px 4px' }, onchange: (e: Event) => set((e.target as HTMLSelectElement).value) },
      ...keys.map((k) => h('option', { value: k, selected: k === val ? true : false }, labels[k] ?? k)));
    return h('td', {}, sel);
  }

  rebuild();

  dlg.append(
    h('div', { class: 'card-h' }, h('span', { class: 't' }, `${hole.name} · 岩性分段编录`)),
    body,
    h('div', { class: 'row', style: { padding: '10px 12px', gap: '8px', justifyContent: 'flex-end', borderTop: '1px solid var(--line)' } },
      h('button', { class: 'small', onclick: () => dlg.close() }, '取消'),
      h('button', {
        class: 'small primary',
        onclick: async () => {
          // 校验并保存
          const clean = rows.filter((r) => r.to > r.from).map((r, i) => ({ ...r, id: r.id || `${hole.id}-L${Date.now()}-${i}`, boreholeId: hole.id }));
          clean.sort((a, b) => a.from - b.from);
          // 删除旧段, 写入新段
          const old = await db.litho(hole.id);
          const { del, putValues } = await import('../core/db');
          for (const o of old) await del('litho', o.id);
          await putValues('litho', clean);
          await store.reloadCurrent();
          onSaved();
          dlg.close();
          toast(`已保存 ${clean.length} 个岩性段`, 'ok');
        },
      }, '保存'),
    ),
  );
  document.body.appendChild(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.showModal();
}

function newSegment(hole: Borehole, rows: LithoSegment[]): LithoSegment {
  const last = rows.length ? rows[rows.length - 1].to : 0;
  const from = Math.min(hole.finalDepth - 0.5, last);
  return {
    id: '',
    boreholeId: hole.id,
    from,
    to: Math.min(hole.finalDepth, from + 10),
    code: 'X',
    name: '新岩性段',
    color: PRESET_COLORS[rows.length % PRESET_COLORS.length],
    grain: 'sand',
    alteration: 'none',
    strength: 'moderate',
    recovery: 90,
    note: '',
  };
}
