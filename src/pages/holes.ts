/** 钻孔列表页。 */

import { h, icons, toast, clear, modal } from '../ui/dom';
import { store } from '../ui/store';
import { seedButton } from '../ui/common';
import { seedDemoData, resetAll } from '../core/seed';
import { db } from '../core/db';
import type { Borehole } from '../core/types';
import { parseSurveyCsv, saveSurvey } from '../core/importcsv';

export function renderHolesPage(root: HTMLElement): void {
  const head = h(
    'div',
    {
      style: {
        padding: '16px 20px',
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
        borderBottom: '1px solid var(--line)',
        background: 'var(--bg-1)',
      },
    },
    h('div', {}, h('div', { style: { fontSize: '15px', fontWeight: '600' } }, '钻孔台账'), h('div', { class: 'tiny muted' }, '测试数据含三个钻孔, 岩芯箱照片由程序合成生成')),
    h('div', { class: 'grow' }),
    seedButton(async () => {
      const overlay = makeOverlay();
      try {
        await seedDemoData((p) => overlay.update(p.step, p.progress));
        await store.init();
        if (store.state.boreholes[0]) await store.loadBorehole(store.state.boreholes[0].id);
        renderList();
        toast('演示数据已载入', 'ok');
      } catch (e) {
        toast('生成失败: ' + (e instanceof Error ? e.message : String(e)), 'err');
      } finally {
        overlay.close();
      }
    }),
    h(
      'button',
      {
        class: 'ghost',
        onclick: async () => {
          if (!confirm('确定清空所有钻孔数据?')) return;
          await resetAll();
          await store.init();
          await store.patch({ boreholes: [], currentId: null });
          renderList();
        },
      },
      icons.trash(),
      '清空',
    ),
  );

  const list = h('div', { class: 'grow scroll', style: { padding: '20px' } });
  root.append(head, list);

  async function renderList() {
    clear(list);
    const holes = store.state.boreholes;
    if (!holes.length) {
      list.appendChild(
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' } },
          h(
            'div',
            { class: 'empty-state' },
            icons.holes(),
            h('div', { class: 'big' }, '暂无钻孔'),
            h('div', { style: { maxWidth: '440px', lineHeight: 1.6 } }, '载入演示数据会生成 3 个钻孔 (180m / 500m / 300m), 包括完整岩芯箱照片、定向裂隙与破碎段。'),
          ),
        ),
      );
      return;
    }
    const grid = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: '14px', maxWidth: '1400px' } });
    for (const b of holes) {
      grid.appendChild(await holeCard(b));
    }
    list.appendChild(grid);
  }

  async function holeCard(b: Borehole): Promise<HTMLElement> {
    const [boxes, cells, fracs, litho] = await Promise.all([db.boxes(b.id), db.cells(b.id), db.fractures(b.id), db.litho(b.id)]);
    const covered = cells.reduce((s, c) => s + c.lengthM, 0);
    const gaps = cells.filter((c) => c.state === 'noground').length;
    const card = h(
      'div',
      { class: 'card', style: { overflow: 'hidden', cursor: 'pointer' } },
      h(
        'div',
        { style: { height: '4px', background: b.color } },
      ),
      h(
        'div',
        { style: { padding: '14px 16px' } },
        h(
          'div',
          { class: 'row', style: { alignItems: 'flex-start' } },
          h('div', { style: { fontSize: '17px', fontWeight: '600', fontFamily: 'var(--mono)' } }, b.name),
          h('div', { class: 'grow' }),
          h('span', { class: 'pill accent' }, `${b.finalDepth} m`),
          b.id === store.state.currentId ? h('span', { class: 'pill ok' }, '当前') : null,
        ),
        h('div', { class: 'tiny muted', style: { marginTop: '2px' } }, `X ${b.x.toFixed(1)}  Y ${b.y.toFixed(1)}  高程 ${b.elevation.toFixed(1)} m · φ${b.diameterMm} mm · ${b.orientationMethod === 'oriented' ? '定向取芯' : '非定向'}`),
        h('hr', { class: 'sep' }),
        h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px' } },
          miniStat('岩芯箱', String(boxes.length)),
          miniStat('裂隙', String(fracs.length)),
          miniStat('岩性段', String(litho.length)),
          miniStat('缺芯格', String(gaps), gaps > 0 ? 'warn' : ''),
        ),
        h('div', { style: { marginTop: '10px' } }, progressBar(covered / Math.max(1, b.finalDepth))),
        h('div', { class: 'tiny muted', style: { marginTop: '4px' } }, `已编录 ${covered.toFixed(0)} / ${b.finalDepth.toFixed(0)} m`),
        h(
          'div',
          { class: 'row', style: { marginTop: '12px', gap: '6px' } },
          h(
            'button',
            {
              class: 'primary small',
              onclick: async (e: Event) => {
                e.stopPropagation();
                await store.setCurrent(b.id);
                location.hash = 'boxes';
              },
            },
            '进入',
          ),
          h(
            'button',
            {
              class: 'small ghost',
              onclick: async (e: Event) => {
                e.stopPropagation();
                openDataDialog(b);
              },
            },
            '测斜/数据',
          ),
          h(
            'button',
            {
              class: 'small ghost',
              onclick: async (e: Event) => {
                e.stopPropagation();
                if (!confirm(`删除钻孔 ${b.name} 及其全部数据?`)) return;
                await store.removeBorehole(b.id);
                renderList();
              },
            },
            '删除',
          ),
        ),
      ),
    );
    card.addEventListener('click', async () => {
      await store.setCurrent(b.id);
      location.hash = 'boxes';
    });
    return card;
  }

  renderList();
}

function miniStat(label: string, value: string, cls = ''): HTMLElement {
  return h(
    'div',
    {},
    h('div', { class: 'tiny muted' }, label),
    h('div', { class: `mono ${cls}`, style: { fontSize: '15px', color: cls === 'warn' ? 'var(--warn)' : undefined } }, value),
  );
}

function progressBar(frac: number): HTMLElement {
  return h('div', { class: 'progress' }, h('i', { style: { width: `${Math.round(Math.min(1, frac) * 100)}%` } }));
}

function makeOverlay() {
  const bar = h('i', { style: { width: '0%' } });
  const label = h('div', { class: 'muted tiny', style: { marginBottom: '8px' } }, '准备中…');
  const box = h(
    'div',
    { style: { position: 'fixed', inset: 0, background: 'rgba(8,10,12,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200 } },
    h('div', { class: 'card', style: { width: '440px' } }, h('div', { class: 'card-h' }, h('span', { class: 't' }, '生成测试岩芯照片')), h('div', { class: 'card-b' }, label, h('div', { class: 'progress' }, bar))),
  );
  document.body.appendChild(box);
  return {
    update(step: string, p: number) {
      label.textContent = step;
      bar.style.width = `${Math.round(p * 100)}%`;
    },
    close() {
      box.remove();
    },
  };
}

// ---- 测斜 / 数据对话框 ----
async function openDataDialog(b: Borehole) {
  const rows = await db.survey(b.id);
  const table = h('div', { class: 'scroll', style: { maxHeight: '320px', border: '1px solid var(--line)', borderRadius: '6px' } });
  const renderTable = () => {
    clear(table);
    if (!rows.length) {
      table.appendChild(h('div', { class: 'tiny muted', style: { padding: '12px' } }, '无测斜数据。可导入 CSV。'));
      return;
    }
    const t = h('table', { class: 'grid' });
    t.appendChild(h('thead', {}, h('tr', {}, h('th', {}, '深度 m'), h('th', {}, '孔轴倾角°'), h('th', {}, '方位°'), h('th', {}, '参照方位°'))));
    const tb = h('tbody');
    for (const r of rows) {
      tb.appendChild(h('tr', {}, h('td', {}, r.depth.toFixed(1)), h('td', {}, r.dip.toFixed(1)), h('td', {}, r.azimuth.toFixed(1)), h('td', {}, r.topAzimuth.toFixed(1))));
    }
    t.appendChild(tb);
    table.appendChild(t);
  };
  renderTable();

  const fileInput = h('input', { type: 'file', accept: '.csv,.txt', style: { display: 'none' } });
  fileInput.addEventListener('change', async () => {
    const f = (fileInput as HTMLInputElement).files?.[0];
    if (!f) return;
    const text = await f.text();
    const parsed = parseSurveyCsv(text, b.id);
    if (!parsed.rows.length) {
      toast('导入失败: ' + parsed.errors.join('; '), 'err');
      return;
    }
    await saveSurvey(parsed.rows);
    rows.splice(0, rows.length, ...parsed.rows);
    await store.reloadCurrent();
    renderTable();
    toast(`已导入 ${parsed.rows.length} 条测斜记录`, 'ok');
  });

  const body = h(
    'div',
    {},
    h('div', { class: 'tiny muted', style: { marginBottom: '8px', lineHeight: 1.6 } }, '测斜数据用于把展开图上的裂隙产状换算到真实空间坐标。CSV 表头需含 深度/倾角/方位 (depth, dip, azimuth)，可选 参照方位 (topAzimuth)。'),
    table,
  );
  modal(
    `${b.name} · 测斜数据`,
    body,
    [
      h('button', { class: 'small', onclick: () => fileInput.click() }, '导入 CSV'),
      h('button', { class: 'small primary', onclick: () => (document.querySelector('dialog[open]') as HTMLDialogElement)?.close() }, '关闭'),
    ],
  );
  document.body.appendChild(fileInput);
}
