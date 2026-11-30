/**
 * 深度拼接页: 整孔连续展开图 + 深度刻度。
 *
 * 用 canvas 直接绘制 (虚拟滚动), 支持:
 *   - 整孔/区段视图, 缩放, 深度跳转
 *   - 选中格查看缺芯/破碎标注
 *   - 显示已编录裂隙 (正弦曲线)
 *   - 实时性能读数 (拼接耗时)
 */

import { h, clear } from '../ui/dom';
import { store } from '../ui/store';
import { db } from '../core/db';
import { CORE_CIRC_MM } from '../core/config';
import { stateLabel } from '../ui/labels';
import type { CellRecord } from '../core/types';
import { drawCellCrop } from '../core/cellCrop';

interface StripCache {
  width: number;
  height: number;
  ppm: number;
  data: Uint8ClampedArray | null;
  cells: { top: number; h: number; canvas: HTMLCanvasElement | null; state: CellRecord['state'] }[];
}

export function renderStitchPage(root: HTMLElement): () => void {
  let disposed = false;
  const state = {
    top: 0,
    depthPerPx: 0.12,
    selectedCell: -1,
    showFractures: true,
    cache: null as StripCache | null,
    building: false,
  };

  const head = h(
    'div',
    { class: 'row', style: { padding: '8px 14px', borderBottom: '1px solid var(--line)', background: 'var(--bg-1)', gap: '10px' } },
  );
  const status = h('div', { class: 'tiny mono muted', style: { marginLeft: 'auto' } });
  head.append(status);
  const stage = h('div', { class: 'grow', style: { position: 'relative', display: 'flex', minHeight: 0 } });
  const canvas = h('canvas', { style: { position: 'absolute', inset: 0, width: '100%', height: '100%' } });
  const overlay = h('div', { style: { position: 'absolute', top: '10px', right: '14px', pointerEvents: 'none' } });
  stage.append(canvas, overlay);
  const side = h('div', { class: 'scroll', style: { width: '244px', flex: '0 0 244px', borderLeft: '1px solid var(--line)', background: 'var(--bg-1)', padding: '12px' } });
  root.append(head, h('div', { class: 'row', style: { flex: 1, minHeight: 0, alignItems: 'stretch' } }, stage, side));

  const ctx = canvas.getContext('2d')!;

  // ---- 侧栏: 深度 / 缩放 / 状态 ----
  function buildSide() {
    clear(side);
    const hole = store.current;
    if (!hole) return;
    side.append(
      h('div', { class: 'tiny muted', style: { marginBottom: '4px' } }, '视图范围'),
      h('div', { class: 'mono', style: { marginBottom: '10px' } }, `${state.top.toFixed(1)} – ${(state.top + viewDepth()).toFixed(1)} m`),
      h(
        'div',
        { style: { marginBottom: '12px' } },
        h('input', {
          type: 'range',
          min: '0',
          max: String(Math.max(0, hole.finalDepth - viewDepth())),
          step: '0.5',
          value: String(state.top),
          style: { width: '100%' },
          oninput: (e: Event) => {
            state.top = Number((e.target as HTMLInputElement).value);
            draw();
            buildSide();
          },
        }),
      ),
      h('div', { class: 'tiny muted', style: { marginBottom: '4px' } }, '纵向缩放'),
      h(
        'div',
        { class: 'row', style: { marginBottom: '12px', gap: '4px' } },
        btn('−', () => zoom(1.6)),
        btn('+', () => zoom(1 / 1.6)),
        btn('全区', () => {
          state.top = 0;
          state.depthPerPx = hole.finalDepth / Math.max(100, canvasHeight());
          draw();
          buildSide();
        }),
      ),
      h('hr', { class: 'sep' }),
      h(
        'label',
        { class: 'row', style: { gap: '6px', marginBottom: '8px' } },
        h('input', {
          type: 'checkbox',
          checked: state.showFractures,
          onchange: (e: Event) => {
            state.showFractures = (e.target as HTMLInputElement).checked;
            draw();
          },
        }),
        h('span', {}, '显示裂隙迹线'),
      ),
      h(
        'div',
        { class: 'tiny muted', style: { lineHeight: 1.6 } },
        '整孔展开图按深度连续拼接, 左侧为深度刻度。缺芯与破碎段以斜纹/红底标注。',
      ),
    );

    // 选中格详情
    if (state.selectedCell >= 0) {
      const c = store.state.cells.find((x) => state.selectedCell === globalIndexOf(x));
      if (c) {
        const st = stateLabel(c.state);
        side.append(
          h('hr', { class: 'sep' }),
          h('div', { class: 'tiny muted' }, '选中格'),
          h('div', { class: 'mono', style: { fontWeight: '600' } }, `${c.topDepth.toFixed(2)} – ${(c.topDepth + c.lengthM).toFixed(2)} m`),
          h('div', { class: 'row', style: { marginTop: '4px', gap: '4px', flexWrap: 'wrap' } }, h('span', { class: `pill ${st.cls}` }, st.text), h('span', { class: 'pill' }, `滚拍 ${c.rollOffsetDeg}°`), h('span', { class: 'pill' }, `取芯 ${(c.coreFraction * 100).toFixed(0)}%`)),
        );
      }
    }
  }

  function btn(label: string, onClick: () => void) {
    const b = h('button', { class: 'small', style: { minWidth: '30px' } }, label);
    b.addEventListener('click', onClick);
    return b;
  }

  function zoom(f: number) {
    const centerDepth = state.top + viewDepth() / 2;
    state.depthPerPx /= f;
    state.top = Math.max(0, centerDepth - viewDepth() / 2);
    draw();
    buildSide();
  }

  function canvasHeight() {
    return stage.clientHeight;
  }

  function viewDepth() {
    return Math.max(0.5, canvasHeight() * state.depthPerPx);
  }

  // ---- 拼接缓存构建 ----
  // 每个"箱"照片解码一次 (ImageBitmap), 每格裁切为小 canvas 缓存。并行解码以加速。
  const cellCanvas = new Map<string, HTMLCanvasElement>();
  const bmpCache = new Map<string, ImageBitmap>();

  async function buildCache() {
    const hole = store.current;
    if (!hole || state.building) return;
    state.building = true;
    const ppm = 1.0;
    const width = Math.round(CORE_CIRC_MM * ppm);
    const t0 = performance.now();
    const cells = store.state.cells;
    const cache: StripCache = { width, height: Math.ceil(hole.finalDepth * 1000 * ppm), ppm, data: null, cells: [] };
    // 并行解码所有箱照片
    const photoKeys = [...new Set(cells.map((c) => store.state.boxes.find((b) => b.id === c.boxId)?.photoKey).filter(Boolean))] as string[];
    await Promise.all(photoKeys.map(async (k) => {
      if (bmpCache.has(k)) return;
      const rec = await db.photo(k);
      if (rec) {
        try { bmpCache.set(k, await createImageBitmap(rec.blob)); } catch { /* ignore */ }
      }
    }));
    if (disposed) { state.building = false; return; }
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      const box = store.state.boxes.find((b) => b.id === c.boxId);
      const hpx = Math.round(c.lengthM * 1000 * ppm);
      let cnv: HTMLCanvasElement | null = null;
      if (box?.photoKey && c.state !== 'noground') {
        const bmp = bmpCache.get(box.photoKey);
        if (bmp) {
          const key = c.id;
          let hit = cellCanvas.get(key);
          if (!hit || hit.height !== hpx) {
            hit = document.createElement('canvas');
            hit.width = width;
            hit.height = hpx;
            drawCellCrop(hit.getContext('2d')!, bmp as unknown as CanvasImageSource & { width: number; height: number }, c.row, c.col, width, hpx);
            cellCanvas.set(key, hit);
          }
          cnv = hit;
        }
      }
      cache.cells.push({ top: c.topDepth, h: hpx, canvas: cnv, state: c.state });
    }
    state.cache = cache;
    const ms = performance.now() - t0;
    status.textContent = `拼接: ${cells.length} 格 · ${ms.toFixed(0)} ms · ${ppm} px/mm`;
    state.building = false;
    if (!disposed) draw();
  }

  // ---- 绘制 ----
  function draw() {
    const hole = store.current;
    if (!hole) return;
    const W = stage.clientWidth;
    const H = stage.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0e1013';
    ctx.fillRect(0, 0, W, H);

    const rulerW = 64;
    const stripW = Math.min(Math.max(340, W * 0.56), W - rulerW - 340);
    const x0 = rulerW + 18;
    const depthPerPx = state.depthPerPx;

    // 标尺
    ctx.fillStyle = '#14171b';
    ctx.fillRect(0, 0, rulerW, H);
    ctx.strokeStyle = 'var(--line)';
    ctx.strokeStyle = '#2b3138';
    ctx.beginPath();
    ctx.moveTo(rulerW - 0.5, 0);
    ctx.lineTo(rulerW - 0.5, H);
    ctx.stroke();
    drawRuler(ctx, rulerW, H, state.top, depthPerPx);

    // 岩芯带
    ctx.fillStyle = '#16181b';
    ctx.fillRect(x0, 0, stripW, H);

    const cache = state.cache;
    if (cache) {
      for (const cell of cache.cells) {
        const yTop = (cell.top - state.top) / depthPerPx;
        const hh = cell.h / cache.ppm / 1000 / depthPerPx; // 深度->像素
        if (yTop + hh < -2 || yTop > H + 2) continue;
        const sy = Math.max(0, yTop);
        const shh = Math.min(H, yTop + hh) - sy;
        if (shh <= 0) continue;
        if (cell.state === 'noground' || !cell.canvas) {
          drawGap(ctx, x0, yTop, stripW, hh);
          continue;
        }
        const srcY = ((sy - yTop) / hh) * cell.canvas.height;
        const srcH = (shh / hh) * cell.canvas.height;
        ctx.drawImage(cell.canvas, 0, srcY, cell.canvas.width, Math.max(1, srcH), x0, sy, stripW, shh);
        if (cell.state === 'rubble') {
          ctx.fillStyle = 'rgba(224,104,92,0.16)';
          ctx.fillRect(x0, sy, stripW, shh);
        }
      }
    } else {
      ctx.fillStyle = '#737c87';
      ctx.font = '13px sans-serif';
      ctx.fillText('正在构建整孔拼接…', x0 + 16, 30);
    }

    // 裂隙迹线 (在 strip 坐标系中)
    if (state.showFractures) {
      drawFractures(ctx, x0, stripW, H, depthPerPx);
    }

    // 选中格高亮
    if (state.selectedCell >= 0) {
      const c = store.state.cells[state.selectedCell];
      if (c) {
        const yTop = (c.topDepth - state.top) / depthPerPx;
        const hh = c.lengthM / depthPerPx;
        ctx.strokeStyle = '#5ec8d8';
        ctx.lineWidth = 2;
        ctx.strokeRect(x0 - 1, yTop, stripW + 2, hh);
      }
    }

    // 右侧信息栏
    drawSidePanel(ctx, W, H, x0 + stripW + 24);
  }

  function drawRuler(g: CanvasRenderingContext2D, x: number, H: number, top: number, dpp: number) {
    const bottom = top + H * dpp;
    const stepChoices = [0.5, 1, 2, 5, 10, 20, 50, 100];
    const step = stepChoices.find((s) => s / dpp >= 46) ?? 100;
    g.save();
    g.strokeStyle = '#4e565f';
    g.fillStyle = '#a8b0ba';
    g.font = '11px var(--mono), monospace';
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    const start = Math.ceil(top / step) * step;
    for (let d = start; d <= bottom; d += step) {
      const y = (d - top) / dpp;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x - 10, y);
      g.stroke();
      g.fillText(d.toFixed(d % 1 ? 1 : 0), x - 14, y);
      // 次刻度
      for (let k = 1; k < 5; k++) {
        const y2 = ((d + (k * step) / 5 - top) / dpp);
        if (y2 < 0 || y2 > H) continue;
        g.beginPath();
        g.moveTo(x, y2);
        g.lineTo(x - 5, y2);
        g.stroke();
      }
    }
    g.fillStyle = '#737c87';
    g.textAlign = 'center';
    g.fillText('m', x - 22, 14);
    g.restore();
  }

  function drawGap(g: CanvasRenderingContext2D, x: number, y: number, w: number, hh: number) {
    g.save();
    g.beginPath();
    g.rect(x, y, w, hh);
    g.clip();
    g.fillStyle = '#1d2024';
    g.fillRect(x, y, w, hh);
    g.strokeStyle = 'rgba(90,96,105,0.3)';
    g.lineWidth = 1;
    for (let d = -hh; d < w; d += 9) {
      g.beginPath();
      g.moveTo(x + d, y + hh);
      g.lineTo(x + d + hh, y);
      g.stroke();
    }
    g.restore();
  }

  function drawFractures(g: CanvasRenderingContext2D, x0: number, stripW: number, H: number, dpp: number) {
    const fr = store.state.fractures;
    if (!fr.length) return;
    for (const f of fr) {
      const dTop = f.depth - 0.5;
      const dBot = f.depth + 0.5;
      if (dBot < state.top || dTop > state.top + H * dpp) continue;
      // 迹线: x=圆周 (0..circPx), y=深度= (c + a cos + b sin)/1000
      g.beginPath();
      let started = false;
      for (let i = 0; i <= 48; i++) {
        const theta = (i / 48) * Math.PI * 2;
        const depthMm = f.sine.c + f.sine.a * Math.cos(theta) + f.sine.b * Math.sin(theta);
        const depth = depthMm / 1000;
        const px = x0 + (theta / (Math.PI * 2)) * stripW;
        const py = (depth - state.top) / dpp;
        if (py < -20 || py > H + 20) {
          started = false;
          continue;
        }
        if (!started) {
          g.moveTo(px, py);
          started = true;
        } else g.lineTo(px, py);
      }
      g.strokeStyle = f.truth && Math.abs(f.attitude.dip - (f.truth?.dip ?? 0)) > 3 ? '#e0685c' : '#5ec8d8';
      g.strokeStyle = '#5ec8d8';
      g.globalAlpha = 0.9;
      g.lineWidth = 1.5;
      g.stroke();
      g.globalAlpha = 1;
    }
  }

  function drawSidePanel(g: CanvasRenderingContext2D, W: number, H: number, x: number) {
    const w = W - x - 16;
    if (w < 120) return;
    // 裂隙产状小表 (当前视图)
    const top = state.top;
    const bottom = state.top + H * state.depthPerPx;
    const vis = store.state.fractures.filter((f) => f.depth >= top && f.depth <= bottom);
    g.fillStyle = '#14171b';
    g.fillRect(x, 0, w, H);
    g.fillStyle = '#a8b0ba';
    g.font = '11px var(--mono), monospace';
    g.fillText(`视图内裂隙 ${vis.length}`, x + 12, 22);
    g.fillStyle = '#4e565f';
    g.fillText('深度   倾角  倾向', x + 12, 44);
    g.fillStyle = '#e3e7ec';
    g.font = '11px var(--mono), monospace';
    let y = 64;
    for (const f of vis.slice(0, Math.floor((H - 80) / 18))) {
      g.fillStyle = '#737c87';
      g.fillText(f.depth.toFixed(1).padStart(5), x + 12, y);
      g.fillStyle = '#e3e7ec';
      g.fillText(f.attitude.dip.toFixed(0).padStart(4) + '°', x + 64, y);
      g.fillText(f.attitude.dipDir.toFixed(0).padStart(4) + '°', x + 108, y);
      y += 18;
    }
  }

  // ---- 交互 ----
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const my = e.clientY - rect.top;
    const depthAtCursor = state.top + my * state.depthPerPx;
    const f = e.deltaY > 0 ? 1.15 : 1 / 1.15;
    state.depthPerPx = Math.min(2, Math.max(0.01, state.depthPerPx * f));
    state.top = Math.max(0, depthAtCursor - my * state.depthPerPx);
    draw();
  }

  function onScroll(e: WheelEvent) {
    e.preventDefault();
    state.top = Math.max(0, state.top + e.deltaY * state.depthPerPx * 2);
    draw();
  }

  // 滚轮缩放; shift+滚轮 平移
  canvas.addEventListener('wheel', (e) => {
    if (e.shiftKey) onScroll(e);
    else onWheel(e);
  });

  let dragY = 0;
  let dragging = false;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    dragY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointerup', (e) => {
    dragging = false;
    canvas.releasePointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (dragging) {
      state.top = Math.max(0, state.top - (e.clientY - dragY) * state.depthPerPx);
      dragY = e.clientY;
      draw();
    }
  });

  const ro = new ResizeObserver(() => draw());
  ro.observe(stage);

  buildSide();
  draw();
  buildCache();

  return () => {
    disposed = true;
    ro.disconnect();
  };
}

/** 全局格号 (与 truth cellIndex 一致: boxNo*6 + indexInBox). 简化: 用 cell 数组序号 */
function globalIndexOf(c: CellRecord): number {
  return store.state.cells.indexOf(c);
}
