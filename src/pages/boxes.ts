/**
 * 岩芯箱照片页。
 * 左: 箱列表 (缩略图 + 深度范围 + 识别信息)
 * 右: 照片查看器, 可切换"原图 / 检测框 / 校正后"三种图层, 显示每格状态与质量。
 */

import { h, clear, toast } from '../ui/dom';
import { store } from '../ui/store';
import { db } from '../core/db';
import type { BoxRecord } from '../core/types';
import { analyzePhoto } from '../core/photoAnalyze';
import { stateLabel } from '../ui/labels';

type LayerMode = 'photo' | 'detect' | 'rectified';

export function renderBoxesPage(root: HTMLElement): () => void {
  let disposed = false;
  const state = {
    selectedBoxId: null as string | null,
    layer: 'photo' as LayerMode,
    analyzing: false,
    cellIndex: -1,
  };

  const left = h('div', { class: 'scroll', style: { width: '248px', flex: '0 0 248px', borderRight: '1px solid var(--line)', background: 'var(--bg-1)' } });
  const stage = h('div', { class: 'grow', style: { position: 'relative', display: 'flex', flexDirection: 'column', minWidth: 0 } });
  const toolbar = h('div', { class: 'row', style: { padding: '8px 12px', borderBottom: '1px solid var(--line)', background: 'var(--bg-1)', gap: '6px' } });
  const canvasWrap = h('div', { class: 'grow scroll', style: { display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', background: 'var(--bg)' } });
  const info = h('div', { style: { padding: '8px 14px', borderTop: '1px solid var(--line)', background: 'var(--bg-1)', minHeight: '54px' } });
  stage.append(toolbar, canvasWrap, info);
  root.append(h('div', { class: 'row', style: { flex: '1', minHeight: 0, alignItems: 'stretch' } }, left, stage));

  const canvas = h('canvas', { style: { maxWidth: '100%', boxShadow: 'var(--shadow)', borderRadius: '4px', background: '#222' } });

  function buildLeft() {
    clear(left);
    const boxes = store.state.boxes;
    left.appendChild(h('div', { style: { padding: '10px 12px', borderBottom: '1px solid var(--line)', color: 'var(--fg-1)', fontSize: '12px', fontWeight: '500' } }, `岩芯箱 (${boxes.length})`));
    if (!boxes.length) {
      left.appendChild(h('div', { class: 'tiny muted', style: { padding: '16px' } }, '该钻孔没有照片。'));
      return;
    }
    for (const box of boxes) {
      const gaps = store.state.cells.filter((c) => c.boxId === box.id && c.state !== 'core').length;
      const item = h(
        'div',
        {
          class: 'box-item',
          style: {
            padding: '9px 12px',
            borderBottom: '1px solid var(--line)',
            cursor: 'pointer',
            background: state.selectedBoxId === box.id ? 'var(--bg-3)' : 'transparent',
            borderLeft: state.selectedBoxId === box.id ? '2px solid var(--accent)' : '2px solid transparent',
          },
          onclick: () => {
            state.selectedBoxId = box.id;
            state.cellIndex = -1;
            buildLeft();
            loadBox(box);
          },
        },
        h(
          'div',
          { class: 'row' },
          h('span', { class: 'mono', style: { fontWeight: '500' } }, `箱 ${String(box.boxNo).padStart(2, '0')}`),
          h('span', { class: 'grow' }),
          gaps ? h('span', { class: 'pill warn tiny' }, `${gaps} 异常格`) : null,
        ),
        h('div', { class: 'tiny muted mono', style: { marginTop: '2px' } }, `${box.startDepth.toFixed(1)}–${(box.startDepth + box.lengthM).toFixed(1)} m`),
      );
      left.appendChild(item);
    }
  }

  function buildToolbar() {
    clear(toolbar);
    const mk = (label: string, mode: LayerMode) => {
      const b = h('button', { class: state.layer === mode ? 'primary small' : 'small ghost' }, label);
      b.addEventListener('click', () => {
        state.layer = mode;
        buildToolbar();
        redraw();
      });
      return b;
    };
    toolbar.append(
      h('span', { class: 'tiny muted' }, '图层'),
      mk('原照片', 'photo'),
      mk('检测框', 'detect'),
      mk('透视校正', 'rectified'),
      h('div', { class: 'grow' }),
      h(
        'button',
        {
          class: 'small',
          onclick: () => {
            if (state.layer !== 'photo') redraw();
            const wrap = canvasWrap as HTMLElement;
            wrap.scrollLeft = 0;
            wrap.scrollTop = 0;
            canvas.style.maxWidth = 'none';
            toast('已切换 1:1 显示, 可滚动查看细节');
          },
        },
        '1:1',
      ),
      h(
        'button',
        {
          class: 'small',
          onclick: () => {
            canvas.style.maxWidth = '100%';
            redraw();
          },
        },
        '适应',
      ),
    );
  }

  let currentBox: BoxRecord | null = null;
  let analyzeResult: ReturnType<typeof analyzePhoto> | null = null;
  let rawData: ImageData | null = null;

  async function loadBox(box: BoxRecord) {
    currentBox = box;
    analyzeResult = null;
    rawData = null;
    clear(canvasWrap);
    canvasWrap.appendChild(h('div', { class: 'muted' }, '载入照片…'));
    info.textContent = '';
    const rec = box.photoKey ? await db.photo(box.photoKey) : undefined;
    if (!rec) {
      clear(canvasWrap);
      canvasWrap.appendChild(h('div', { class: 'muted' }, '未找到照片'));
      return;
    }
    const bmp = await createImageBitmap(rec.blob);
    const off = document.createElement('canvas');
    off.width = bmp.width;
    off.height = bmp.height;
    const octx = off.getContext('2d')!;
    octx.drawImage(bmp, 0, 0);
    rawData = octx.getImageData(0, 0, bmp.width, bmp.height);
    clear(canvasWrap);
    canvasWrap.appendChild(canvas);
    redraw();
    showInfo();
  }

  function redraw() {
    if (!rawData || !currentBox) return;
    const W = rawData.width;
    const H = rawData.height;
    const maxW = Math.min(W, canvasWrap.clientWidth - 40 || 1200);
    const scale = Math.min(1, maxW / W);
    canvas.width = W;
    canvas.height = H;
    canvas.style.width = `${Math.round(W * scale)}px`;
    canvas.style.height = `${Math.round(H * scale)}px`;
    const ctx = canvas.getContext('2d')!;
    ctx.putImageData(rawData, 0, 0);
    if (state.layer === 'detect' || state.layer === 'rectified') {
      if (!analyzeResult && !state.analyzing) {
        runAnalyze();
      }
      if (analyzeResult) drawDetection(ctx, W, H);
    }
  }

  async function runAnalyze() {
    if (!rawData || !currentBox || state.analyzing) return;
    state.analyzing = true;
    info.textContent = '正在分析照片 (找格 / 透视校正 / 反光修复)…';
    await new Promise((r) => setTimeout(r, 10));
    const t0 = performance.now();
    try {
      analyzeResult = analyzePhoto(rawData.data, rawData.width, rawData.height, {});
      const ms = performance.now() - t0;
      toast(`照片分析完成 ${ms.toFixed(0)} ms`, 'ok');
    } catch (e) {
      toast('分析失败: ' + (e instanceof Error ? e.message : String(e)), 'err');
    }
    state.analyzing = false;
    if (disposed) return;
    redraw();
    showInfo();
  }

  function drawDetection(ctx: CanvasRenderingContext2D, W: number, H: number) {
    if (!analyzeResult) return;
    const sw = W / 1;
    void sw;
    ctx.save();
    if (state.layer === 'rectified') {
      // 用校正后的格替换显示
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#0e1013';
      ctx.fillRect(0, 0, W, H);
      const cols = analyzeResult.cols;
      const rows = analyzeResult.rows;
      const gap = 6;
      const cw = (W - gap * (cols + 1)) / cols;
      const chh = (H - gap * (rows + 1)) / rows;
      for (const cell of analyzeResult.cells) {
        const c = cell.index % cols;
        const r = Math.floor(cell.index / cols);
        const x = gap + c * (cw + gap);
        const y = gap + r * (chh + gap);
        const tmp = document.createElement('canvas');
        tmp.width = cell.width;
        tmp.height = cell.height;
        tmp.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(cell.pixels), cell.width, cell.height), 0, 0);
        ctx.drawImage(tmp, x, y, cw, chh);
        ctx.strokeStyle = state.cellIndex === cell.index ? 'var(--accent)' : 'rgba(94,200,216,0.5)';
        ctx.strokeStyle = state.cellIndex === cell.index ? '#5ec8d8' : 'rgba(94,200,216,0.5)';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, y + 1, cw - 2, chh - 2);
      }
    } else {
      // 检测框: 画在原图上
      ctx.strokeStyle = 'rgba(94,200,216,0.9)';
      ctx.lineWidth = 4;
      for (const cell of analyzeResult.cells) {
        ctx.beginPath();
        cell.quad.corners.forEach((p, i) => {
          if (i === 0) ctx.moveTo(p[0], p[1]);
          else ctx.lineTo(p[0], p[1]);
        });
        ctx.closePath();
        ctx.stroke();
        // 角点
        ctx.fillStyle = '#e0a44a';
        for (const p of cell.quad.corners) {
          ctx.beginPath();
          ctx.arc(p[0], p[1], 9, 0, Math.PI * 2);
          ctx.fill();
        }
        const cx = cell.quad.corners.reduce((s, p) => s + p[0], 0) / 4;
        const cy = cell.quad.corners.reduce((s, p) => s + p[1], 0) / 4;
        ctx.fillStyle = 'rgba(10,12,14,0.8)';
        ctx.fillRect(cx - 34, cy - 16, 68, 32);
        ctx.fillStyle = '#e3e7ec';
        ctx.font = 'bold 22px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`#${cell.index + 1}`, cx, cy);
      }
      if (analyzeResult.warn.length) {
        ctx.fillStyle = 'rgba(224,164,74,0.92)';
        ctx.font = '18px sans-serif';
        ctx.textAlign = 'left';
        analyzeResult.warn.forEach((w, i) => ctx.fillText('⚠ ' + w, 24, 40 + i * 26));
      }
    }
    ctx.restore();
  }

  function showInfo() {
    clear(info);
    if (!currentBox) return;
    const boxCells = store.state.cells.filter((c) => c.boxId === currentBox!.id);
    const row = h('div', { class: 'row', style: { gap: '18px', alignItems: 'center', flexWrap: 'wrap' } });
    row.append(
      h('span', { class: 'mono', style: { fontWeight: '600' } }, `箱 ${String(currentBox.boxNo).padStart(2, '0')}`),
      h('span', { class: 'tiny muted mono' }, `${currentBox.startDepth.toFixed(1)}–${(currentBox.startDepth + currentBox.lengthM).toFixed(1)} m`),
      h('span', { class: 'tiny muted' }, `${currentBox.photoWidth}×${currentBox.photoHeight} px`),
    );
    if (currentBox.recognized) {
      row.append(h('span', { class: 'pill ok' }, `识别 ${(currentBox.recognized.confidence * 100).toFixed(0)}%`));
    }
    if (analyzeResult) {
      row.append(h('span', { class: 'pill accent' }, `倾斜 ${analyzeResult.skewDeg.toFixed(2)}°`));
      const glare = analyzeResult.cells.reduce((s, c) => s + c.glareFraction, 0) / Math.max(1, analyzeResult.cells.length);
      if (glare > 0.01) row.append(h('span', { class: 'pill warn' }, `反光 ${(glare * 100).toFixed(1)}%`));
      row.append(h('span', { class: 'tiny muted' }, `分析 ${analyzeResult.ms.toFixed(0)} ms`));
    }
    info.appendChild(row);
    // 每格状态
    if (boxCells.length) {
      const cellsRow = h('div', { class: 'row', style: { marginTop: '6px', gap: '6px', flexWrap: 'wrap' } });
      for (const c of boxCells.sort((a, b) => a.index - b.index)) {
        const st = stateLabel(c.state);
        cellsRow.appendChild(
          h(
            'span',
            { class: `pill ${st.cls}`, title: `${c.topDepth.toFixed(1)}m ${st.text} 滚拍${c.rollOffsetDeg}°` },
            h('span', { style: { opacity: 0.7 } }, `#${c.index + 1}`),
            st.text,
            c.state === 'core' ? null : h('span', { style: { opacity: 0.65 } }, `${(c.coreFraction * 100).toFixed(0)}%`),
          ),
        );
      }
      info.appendChild(cellsRow);
    }
  }

  buildLeft();
  buildToolbar();
  if (store.state.boxes.length) {
    state.selectedBoxId = store.state.boxes[0].id;
    buildLeft();
    loadBox(store.state.boxes[0]);
  } else {
    clear(canvasWrap);
    canvasWrap.appendChild(h('div', { class: 'muted' }, '该钻孔没有岩芯箱照片。'));
  }

  return () => {
    disposed = true;
  };
}
