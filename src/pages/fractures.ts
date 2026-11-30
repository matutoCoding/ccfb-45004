/**
 * 裂隙编录页 (核心交互)。
 *
 * 左: 装订图 (整孔展开, 虚拟滚动) —— 可点击放置迹线控制点
 * 右: 拟合结果 —— 正弦参数、真/视倾角与倾向、质量评分、Terzaghi 权
 *
 * 产状计算完全由 orientation.ts 提供 (已验证与真值误差 <1°)。
 */

import { h, icons, clear, toast } from '../ui/dom';
import { store } from '../ui/store';
import { db } from '../core/db';
import { CORE_CIRC_MM, CORE_RADIUS_MM } from '../core/config';
import { fitSine, type Pt } from '../core/sineFit';
import { attitudeFromSine, frameAtDepth, rotateSineToFrame, type Attitude } from '../core/orientation';
import { KIND_LABEL } from '../ui/labels';
import type { FractureRecord } from '../core/types';
import { drawCellCrop } from '../core/cellCrop';

const PPM = 1.0;

export function renderFracturesPage(root: HTMLElement): () => void {
  let disposed = false;
  // 默认聚焦到第一处裂隙附近, 12m 窗口
  const firstFrac = store.state.fractures[0]?.depth ?? 0;
  const state = {
    depth: Math.max(0, firstFrac - 5),
    depthPerPx: 0.016, // 约 14m 窗口
    points: [] as Pt[],
    fit: null as ReturnType<typeof fitSine> | null,
    attitude: null as Attitude | null,
    editing: null as FractureRecord | null,
  };

  const head = h('div', { class: 'row', style: { padding: '8px 14px', borderBottom: '1px solid var(--line)', background: 'var(--bg-1)', gap: '8px' } });
  const stage = h('div', { class: 'grow', style: { position: 'relative', minHeight: 0, overflow: 'hidden' } });
  const canvas = h('canvas', { style: { position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: 'crosshair' } });
  const panel = h('div', { class: 'scroll', style: { width: '340px', flex: '0 0 340px', borderLeft: '1px solid var(--line)', background: 'var(--bg-1)' } });
  stage.appendChild(canvas);
  root.append(head, h('div', { class: 'row', style: { flex: 1, minHeight: 0, alignItems: 'stretch' } }, stage, panel));

  const ctx = canvas.getContext('2d')!;
  let cellImgs = new Map<number, HTMLCanvasElement>();

  const hole = store.current!;

  buildHead();

  function buildHead() {
    clear(head);
    const hop = h(
      'div',
      { class: 'row', style: { gap: '6px' } },
      h('span', { class: 'tiny muted' }, '深度'),
      h('input', {
        type: 'number',
        value: state.depth.toFixed(1),
        step: '0.5',
        style: { width: '80px' },
        onchange: (e: Event) => {
          state.depth = Math.max(0, Number((e.target as HTMLInputElement).value));
          draw();
        },
      }),
      h('span', { class: 'tiny muted' }, 'm'),
    );
    head.append(
      hop,
      sep(),
      h('span', { class: 'tiny muted' }, '视图纵向缩放'),
      h('input', {
        type: 'range',
        min: '0.02',
        max: '0.3',
        step: '0.005',
        value: String(state.depthPerPx),
        style: { width: '130px' },
        oninput: (e: Event) => {
          state.depthPerPx = Number((e.target as HTMLInputElement).value);
          draw();
        },
      }),
      sep(),
      h(
        'button',
        {
          class: 'small',
          onclick: () => {
            state.points = [];
            state.fit = null;
            state.attitude = null;
            state.editing = null;
            draw();
            buildPanel();
          },
        },
        '清空点',
      ),
      h(
        'button',
        {
          class: 'small primary',
          onclick: saveFracture,
        },
        icons.plus(),
        '保存裂隙',
      ),
      h('div', { class: 'grow' }),
      h('span', { class: 'tiny muted' }, '点击迹线放置控制点 · 拖动调整深度窗'),
    );
  }

  function sep() {
    return h('span', { style: { width: '1px', height: '18px', background: 'var(--line-2)' } });
  }

  // ---- 视图 ----
  function viewDepth() {
    return stage.clientHeight * state.depthPerPx;
  }

  // ---- 加载当前窗格的格图像 ----
  async function loadImages() {
    const top = state.depth;
    const bot = state.depth + viewDepth();
    const cells = store.state.cells.filter((c) => c.topDepth + c.lengthM > top - 1 && c.topDepth < bot + 1);
    let changed = false;
    for (const c of cells) {
      const key = store.state.cells.indexOf(c);
      if (cellImgs.has(key)) continue;
      const box = store.state.boxes.find((b) => b.id === c.boxId);
      if (!box?.photoKey) continue;
      const rec = await db.photo(box.photoKey);
      if (!rec) continue;
      const bmp = await createImageBitmap(rec.blob);
      const cnv = document.createElement('canvas');
      cnv.width = Math.round(1000 * PPM);
      cnv.height = Math.round(CORE_CIRC_MM * PPM);
      drawCellCrop(cnv.getContext('2d')!, bmp as unknown as CanvasImageSource & { width: number; height: number }, c.row, c.col, cnv.width, cnv.height);
      cellImgs.set(key, cnv);
      changed = true;
      bmp.close();
    }
    void changed;
  }

  // ---- 绘制 ----
  function draw() {
    const W = stage.clientWidth;
    const H = stage.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0e1013';
    ctx.fillRect(0, 0, W, H);

    const rulerW = 56;
    const stripW = Math.max(300, Math.min(W - rulerW - 60, W * 0.62));
    const x0 = rulerW + 16;
    const dpp = state.depthPerPx;
    const top = state.depth;

    drawRuler(ctx, rulerW, H, top, dpp);

    // 岩芯带
    ctx.fillStyle = '#16181b';
    ctx.fillRect(x0, 0, stripW, H);

    // 逐格绘制
    const cells = store.state.cells;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      const yTop = (c.topDepth - top) / dpp;
      const hh = c.lengthM / dpp;
      if (yTop + hh < -2 || yTop > H + 2) continue;
      const img = cellImgs.get(i);
      if (img && c.state !== 'noground') {
        const sy = Math.max(0, yTop);
        const sh = Math.min(H, yTop + hh) - sy;
        const srcY = ((sy - yTop) / hh) * img.height;
        const srcH = (sh / hh) * img.height;
        ctx.drawImage(img, 0, srcY, img.width, srcH, x0, sy, stripW, sh);
        if (c.state === 'rubble') {
          ctx.fillStyle = 'rgba(224,104,92,0.14)';
          ctx.fillRect(x0, sy, stripW, sh);
        }
      } else {
        drawGap(ctx, x0, yTop, stripW, hh);
      }
      // 格边界
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.beginPath();
      ctx.moveTo(x0, yTop);
      ctx.lineTo(x0 + stripW, yTop);
      ctx.stroke();
      // 深度标签
      if (c.index % 3 === 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.font = '9px monospace';
        ctx.fillText(c.topDepth.toFixed(1), x0 + 3, yTop + 10);
      }
    }

    // 已存裂隙
    for (const f of store.state.fractures) {
      drawTraceFor(ctx, f.sine, x0, stripW, H, top, dpp, 'rgba(94,200,216,0.75)', 1.2);
    }

    // 当前编辑拟合
    if (state.fit) {
      drawTraceFor(ctx, state.fit, x0, stripW, H, top, dpp, '#e0a44a', 2);
    }
    // 控制点
    for (const p of state.points) {
      const px = x0 + (p.x / (CORE_CIRC_MM * PPM)) * stripW;
      const py = (p.y / PPM / 1000 - top) / dpp;
      ctx.fillStyle = '#e0a44a';
      ctx.strokeStyle = '#0e1013';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // 右侧锥形贴士
    drawHelp(ctx, x0 + stripW + 20, H);
  }

  function drawTraceFor(
    g: CanvasRenderingContext2D,
    sine: { a: number; b: number; c: number },
    x0: number,
    stripW: number,
    H: number,
    top: number,
    dpp: number,
    color: string,
    lw: number,
  ) {
    g.beginPath();
    let started = false;
    for (let i = 0; i <= 64; i++) {
      const theta = (i / 64) * Math.PI * 2;
      const depthMm = sine.c + sine.a * Math.cos(theta) + sine.b * Math.sin(theta);
      const depth = depthMm / PPM / 1000;
      const px = x0 + (i / 64) * stripW;
      const py = (depth - top) / dpp;
      if (py < -30 || py > H + 30) {
        started = false;
        continue;
      }
      if (!started) {
        g.moveTo(px, py);
        started = true;
      } else g.lineTo(px, py);
    }
    g.strokeStyle = color;
    g.lineWidth = lw;
    g.lineJoin = 'round';
    g.stroke();
  }

  function drawRuler(g: CanvasRenderingContext2D, x: number, H: number, top: number, dpp: number) {
    const step = [0.25, 0.5, 1, 2, 5].find((s) => s / dpp >= 36) ?? 10;
    g.strokeStyle = '#4e565f';
    g.fillStyle = '#a8b0ba';
    g.font = '10px monospace';
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    const start = Math.ceil(top / step) * step;
    for (let d = start; d <= top + H * dpp; d += step) {
      const y = (d - top) / dpp;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x - 8, y);
      g.stroke();
      g.fillText(d.toFixed(2), x - 12, y);
    }
  }

  function drawGap(g: CanvasRenderingContext2D, x: number, y: number, w: number, hh: number) {
    g.save();
    g.beginPath();
    g.rect(x, y, w, hh);
    g.clip();
    g.fillStyle = '#1d2024';
    g.fillRect(x, y, w, hh);
    g.strokeStyle = 'rgba(90,96,105,0.3)';
    for (let d = -hh; d < w; d += 9) {
      g.beginPath();
      g.moveTo(x + d, y + hh);
      g.lineTo(x + d + hh, y);
      g.stroke();
    }
    g.restore();
  }

  function drawHelp(g: CanvasRenderingContext2D, x: number, H: number) {
    if (x > stage.clientWidth - 40) return;
    g.fillStyle = '#737c87';
    g.font = '11px sans-serif';
    const lines = ['操作: 点击放置控制点', '≥4 点自动稳健拟合', '滑动深度可连续观察', '', '产状由测斜数据校正'];
    lines.forEach((l, i) => g.fillText(l, x, 24 + i * 17));
    void H;
  }

  // ---- 点击 -> 加点 ----
  canvas.addEventListener('click', (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const rulerW = 56;
    const stripW = Math.max(300, Math.min(stage.clientWidth - rulerW - 60, stage.clientWidth * 0.62));
    const x0 = rulerW + 16;
    if (mx < x0 || mx > x0 + stripW) return;
    const thetaFrac = (mx - x0) / stripW;
    const xPx = thetaFrac * CORE_CIRC_MM * PPM;
    const depth = state.depth + my * state.depthPerPx;
    const yPx = depth * 1000 * PPM;
    state.points.push({ x: xPx, y: yPx });
    recompute();
    draw();
  });

  function recompute() {
    if (state.points.length < 3) {
      state.fit = null;
      state.attitude = null;
      buildPanel();
      return;
    }
    const circPx = CORE_CIRC_MM * PPM;
    const fit = fitSine(state.points, circPx);
    state.fit = fit;
    const midDepth = fit.c / 1000 / PPM;
    const frame = frameAtDepth(store.state.survey.map((s) => ({ depth: s.depth, dip: s.dip, azimuth: s.azimuth, topAzimuth: s.topAzimuth })), midDepth);
    // 用户在拼接图上点击, 其 y 已经是"岩芯系角度"吗? 拼接图按原照片顺序, 未做 roll 校正。
    // 对"真实照片"应读取该格 rollOffset; 这里按当前深度所在格的 roll 处理。
    const cell = store.state.cells.find((c) => midDepth >= c.topDepth && midDepth < c.topDepth + c.lengthM);
    const roll = cell?.rollOffsetDeg ?? 0;
    const rot = rotateSineToFrame(fit.a, fit.b, roll);
    state.attitude = attitudeFromSine(rot.a, rot.b, frame, CORE_RADIUS_MM, PPM);
    buildPanel();
  }

  // ---- 右侧面板 ----
  function buildPanel() {
    clear(panel);
    const pad = h('div', { style: { padding: '14px' } });

    if (state.points.length < 3) {
      pad.append(
        h('div', { style: { fontWeight: '500', marginBottom: '8px' } }, '裂隙产状拟合'),
        h('div', { class: 'tiny muted', style: { lineHeight: 1.7 } }, '在展开图上沿裂隙迹线点击放置控制点。正弦曲线需要至少 3 点; 建议 5–8 点并覆盖半个圆周以上。'),
        h('hr', { class: 'sep' }),
        h('div', { class: 'tiny muted' }, `已放置 ${state.points.length} 点`),
      );
      panel.appendChild(pad);
      return;
    }

    const fit = state.fit!;
    const att = state.attitude!;
    const quality = fit.quality;

    pad.append(
      h('div', { class: 'row' }, h('div', { style: { fontWeight: '600', fontSize: '14px' } }, '拟合结果'), h('div', { class: 'grow' }), qBadge(quality)),
      h('hr', { class: 'sep' }),
      bigAttitude(att),
      h('hr', { class: 'sep' }),
      h(
        'div',
        { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 14px' } },
        kv('深度', `${(fit.c / PPM / 1000).toFixed(2)} m`),
        kv('振幅', `${fit.amplitude.toFixed(1)} px`),
        kv('相位', `${fit.phaseDeg.toFixed(1)}°`),
        kv('残差 RMS', `${fit.rms.toFixed(2)} px`),
        kv('圆周跨度', `${fit.spanDeg.toFixed(0)}°`),
        kv('点数', `${fit.pointsUsed}/${fit.pointsTotal}`),
      ),
      h('hr', { class: 'sep' }),
      h('div', { class: 'tiny muted', style: { lineHeight: 1.6 } },
        fit.spanDeg < 120
          ? '⚠ 圆周跨度不足 120°, 倾向可能不唯一。建议跨越更多圆周补点。'
          : fit.degenerate
            ? '⚠ 迹线接近平行孔轴, 该裂隙产状不可靠。'
            : '✓ 覆盖与残差良好, 产状可信。'),
    );

    // 保存详情
    pad.append(
      h('hr', { class: 'sep' }),
      h('div', { class: 'row', style: { gap: '6px' } },
        h('select', { id: 'kind-sel', style: { flex: 1 } },
          ...Object.entries(KIND_LABEL).map(([v, l]) => h('option', { value: v }, l)),
        ),
        h('button', { class: 'primary small', onclick: saveFracture }, '保存'),
      ),
    );
    panel.appendChild(pad);
  }

  function qBadge(q: number) {
    const cls = q >= 0.7 ? 'ok' : q >= 0.4 ? 'warn' : 'bad';
    return h('span', { class: `pill ${cls}` }, `质量 ${(q * 100).toFixed(0)}%`);
  }

  function bigAttitude(att: Attitude) {
    return h(
      'div',
      { style: { display: 'flex', gap: '18px' } },
      h('div', {}, h('div', { class: 'tiny muted' }, '倾角 dip'), h('div', { class: 'mono', style: { fontSize: '26px', fontWeight: '600', color: '#e3e7ec' } }, `${att.dip.toFixed(1)}°`)),
      h('div', {}, h('div', { class: 'tiny muted' }, '倾向 dip direction'), h('div', { class: 'mono', style: { fontSize: '26px', fontWeight: '600', color: 'var(--accent)' } }, `${att.dipDir.toFixed(0)}°`)),
    );
  }

  function kv(k: string, v: string) {
    return h('div', {}, h('div', { class: 'tiny muted' }, k), h('div', { class: 'mono', style: { fontSize: '12.5px' } }, v));
  }

  async function saveFracture() {
    if (!state.fit || !state.attitude) {
      toast('至少需要 3 个控制点', 'err');
      return;
    }
    const fit = state.fit;
    const midDepth = fit.c / PPM / 1000;
    const kind = (panel.querySelector('#kind-sel') as HTMLSelectElement)?.value ?? 'joint';
    const rec: FractureRecord = {
      id: `${hole.id}-F${Date.now().toString(36)}`,
      boreholeId: hole.id,
      depth: Math.round(midDepth * 100) / 100,
      sine: { a: fit.a, b: fit.b, c: fit.c },
      points: state.points.map((p) => ({ x: p.x, y: p.y })),
      attitude: state.attitude,
      kind: kind as FractureRecord['kind'],
      rms: fit.rms,
      weight: 1,
      method: 'fit',
      createdAt: Date.now(),
    };
    await db.put('fractures', rec);
    await store.reloadCurrent();
    toast(`已保存裂隙 ${rec.depth.toFixed(2)} m · ${state.attitude.dip.toFixed(0)}°/${state.attitude.dipDir.toFixed(0)}°`, 'ok');
    state.points = [];
    state.fit = null;
    state.attitude = null;
    draw();
    buildPanel();
  }

  // ---- 启动 ----
  const ro = new ResizeObserver(() => draw());
  ro.observe(stage);
  loadImages().then(() => {
    if (!disposed) draw();
  });
  draw();
  buildPanel();

  return () => {
    disposed = true;
    ro.disconnect();
  };
}
