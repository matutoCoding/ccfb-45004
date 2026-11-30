/**
 * 钻孔柱状图页。
 * 画布绘制: 深度 / 岩性柱 / 裂隙 (倾角玫瑰或散点) / RQD 曲线 / 采取率。
 * 导出 PDF (jsPDF, 矢量, 可打印)。
 */

import { h, icons, toast, clear } from '../ui/dom';
import { store } from '../ui/store';
import type { LithoSegment, RqdInterval } from '../core/types';
import { openLithoEditor } from './lithoEditor';

export function renderLogPage(root: HTMLElement): () => void {
  const hole = store.current!;
  const state = {
    from: 0,
    to: hole.finalDepth,
    showRqd: true,
    showFrac: true,
  };

  const head = h('div', { class: 'row', style: { padding: '8px 14px', borderBottom: '1px solid var(--line)', background: 'var(--bg-1)', gap: '10px' } });
  const stage = h('div', { class: 'grow scroll', style: { padding: '18px', display: 'flex', justifyContent: 'center', alignItems: 'flex-start' } });
  const canvas = h('canvas', { style: { boxShadow: 'var(--shadow)', borderRadius: '3px' } });
  stage.appendChild(canvas);
  root.append(head, stage);

  buildHead();

  function buildHead() {
    clear(head);
    head.append(
      h('span', { class: 'tiny muted' }, '深度范围'),
      numInput(String(state.from), (v) => {
        state.from = Math.max(0, Math.min(v, state.to - 1));
        draw();
      }, 64),
      h('span', { class: 'tiny muted' }, '–'),
      numInput(String(state.to), (v) => {
        state.to = Math.min(hole.finalDepth, Math.max(v, state.from + 1));
        draw();
      }, 64),
      h('span', { class: 'tiny muted' }, 'm'),
      h('div', { class: 'grow' }),
      h('button', { class: state.showRqd ? 'small primary' : 'small ghost', onclick: () => { state.showRqd = !state.showRqd; buildHead(); draw(); } }, 'RQD'),
      h('button', { class: state.showFrac ? 'small primary' : 'small ghost', onclick: () => { state.showFrac = !state.showFrac; buildHead(); draw(); } }, '裂隙'),
      h('button', { class: 'small', onclick: () => openLithoEditor(hole, () => draw()) }, '岩性编录'),
      h('button', { class: 'small primary', onclick: exportPdf }, icons.pdf(), '导出 PDF'),
    );
  }

  function numInput(val: string, set: (v: number) => void, w: number) {
    return h('input', {
      type: 'number',
      value: val,
      style: { width: `${w}px` },
      onchange: (e: Event) => set(Number((e.target as HTMLInputElement).value)),
    });
  }

  // ---- 绘制 ----
  const LAYOUT = {
    marginL: 64,
    headerH: 44,
    footerH: 24,
    colDepth: 54,
    colLitho: 74,
    colFrac: 74,
    colRqd: 66,
    colRec: 56,
    colNote: 150,
    gap: 8,
  };

  function draw() {
    const DPR = window.devicePixelRatio || 1;
    const plotH = Math.max(600, Math.min(1800, (state.to - state.from) * 5.2));
    const totalW =
      LAYOUT.marginL + LAYOUT.colDepth + LAYOUT.colLitho + LAYOUT.colFrac + LAYOUT.colRqd + LAYOUT.colRec + LAYOUT.colNote + LAYOUT.gap * 5 + 20;
    const totalH = LAYOUT.headerH + plotH + LAYOUT.footerH + 20;
    canvas.width = totalW * DPR;
    canvas.height = totalH * DPR;
    canvas.style.width = `${totalW}px`;
    canvas.style.height = `${totalH}px`;
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.fillStyle = '#f6f4ef';
    ctx.fillRect(0, 0, totalW, totalH);

    const litho = store.state.litho;
    const fractures = store.state.fractures;
    const rqd = store.state.rqd;
    drawContent(ctx, totalW, plotH, litho, fractures, rqd);
  }

  function drawContent(
    ctx: CanvasRenderingContext2D,
    totalW: number,
    plotH: number,
    litho: LithoSegment[],
    fractures: ReturnType<() => typeof store.state.fractures>,
    rqd: RqdInterval[],
  ) {
    const M = LAYOUT;
    const y0 = LAYOUT.headerH + 10;
    const depthToY = (d: number) => y0 + ((d - state.from) / (state.to - state.from)) * plotH;
    const cols: { key: string; x: number; w: number; label: string }[] = [];
    let x = M.marginL;
    cols.push({ key: 'depth', x, w: M.colDepth, label: '深度 (m)' }); x += M.colDepth + M.gap;
    cols.push({ key: 'litho', x, w: M.colLitho, label: '岩性' }); x += M.colLitho + M.gap;
    cols.push({ key: 'frac', x, w: M.colFrac, label: '裂隙' }); x += M.colFrac + M.gap;
    if (state.showRqd) { cols.push({ key: 'rqd', x, w: M.colRqd, label: 'RQD' }); x += M.colRqd + M.gap; }
    cols.push({ key: 'rec', x, w: M.colRec, label: '采取率' }); x += M.colRec + M.gap;
    cols.push({ key: 'note', x, w: M.colNote, label: '描述' }); x += M.colNote + M.gap;

    // 背景与标题
    ctx.fillStyle = '#f6f4ef';
    ctx.fillRect(0, 0, totalW, LAYOUT.headerH);
    ctx.fillStyle = '#1b1e22';
    ctx.font = '600 15px "Inter", sans-serif';
    ctx.fillText(`钻孔柱状图  ${hole.name}`, M.marginL, 22);
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#5a6067';
    ctx.fillText(`X ${hole.x.toFixed(0)}  Y ${hole.y.toFixed(0)}  高程 ${hole.elevation.toFixed(1)} m  φ${hole.diameterMm}  ${state.from.toFixed(1)}–${state.to.toFixed(1)} m`, M.marginL, 38);

    // 列标题
    ctx.font = '500 10px "Inter", sans-serif';
    ctx.fillStyle = '#4a5057';
    for (const c of cols) ctx.fillText(c.label, c.x, y0 - 6);
    ctx.strokeStyle = '#c9c4b8';
    ctx.beginPath();
    ctx.moveTo(M.marginL - 6, y0 - 2);
    ctx.lineTo(totalW - 20, y0 - 2);
    ctx.stroke();

    // 深度列
    const dc = cols.find((c) => c.key === 'depth')!;
    const step = niceStep(state.to - state.from);
    for (let d = Math.ceil(state.from / step) * step; d <= state.to; d += step) {
      const y = depthToY(d);
      ctx.strokeStyle = '#c9c4b8';
      ctx.beginPath();
      ctx.moveTo(dc.x + dc.w, y);
      ctx.lineTo(dc.x + dc.w + 4, y);
      ctx.stroke();
      ctx.fillStyle = '#4a5057';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(d.toFixed(step < 1 ? 1 : 0), dc.x + dc.w - 2, y + 3);
      ctx.textAlign = 'left';
      // 水平网格
      ctx.strokeStyle = 'rgba(201,196,184,0.35)';
      ctx.beginPath();
      ctx.moveTo(dc.x + dc.w + 6, y);
      ctx.lineTo(totalW - 20, y);
      ctx.stroke();
    }

    // 岩性柱
    const lc = cols.find((c) => c.key === 'litho')!;
    for (const seg of litho) {
      const a = Math.max(seg.from, state.from);
      const b = Math.min(seg.to, state.to);
      if (b <= a) continue;
      const ya = depthToY(a);
      const yb = depthToY(b);
      ctx.fillStyle = seg.color;
      ctx.fillRect(lc.x, ya, lc.w, yb - ya);
      ctx.strokeStyle = 'rgba(0,0,0,0.18)';
      ctx.strokeRect(lc.x, ya, lc.w, yb - ya);
      if (yb - ya > 14) {
        ctx.fillStyle = contrastColor(seg.color);
        ctx.font = '9px "Inter", sans-serif';
        ctx.fillText(seg.code, lc.x + 4, ya + 12);
      }
    }
    ctx.strokeStyle = '#8a857a';
    ctx.strokeRect(lc.x, y0, lc.w, plotH);

    // 裂隙列: 按倾向着色的短横线, 倾角决定斜率
    if (state.showFrac) {
      const fc = cols.find((c) => c.key === 'frac')!;
      ctx.strokeStyle = '#8a857a';
      ctx.strokeRect(fc.x, y0, fc.w, plotH);
      for (const f of fractures) {
        if (f.depth < state.from || f.depth > state.to) continue;
        const y = depthToY(f.depth);
        const color = attitudeColor(f.attitude.dipDir);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        const len = (f.attitude.dip / 90) * (fc.w * 0.42);
        ctx.beginPath();
        ctx.moveTo(fc.x + fc.w / 2 - len, y);
        ctx.lineTo(fc.x + fc.w / 2 + len, y);
        ctx.stroke();
      }
      ctx.lineWidth = 1;
    }

    // RQD 列
    if (state.showRqd) {
      const rc = cols.find((c) => c.key === 'rqd')!;
      ctx.strokeStyle = '#8a857a';
      ctx.strokeRect(rc.x, y0, rc.w, plotH);
      // 刻度
      for (const v of [0, 50, 100]) {
        const xx = rc.x + (v / 100) * rc.w;
        ctx.strokeStyle = 'rgba(201,196,184,0.5)';
        ctx.beginPath();
        ctx.moveTo(xx, y0);
        ctx.lineTo(xx, y0 + plotH);
        ctx.stroke();
        ctx.fillStyle = '#8a857a';
        ctx.font = '8px monospace';
        ctx.fillText(String(v), xx - 4, y0 - 6);
      }
      // 折线 (阶梯)
      ctx.strokeStyle = '#2a8f9c';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      let first = true;
      for (const seg of rqd) {
        if (seg.to < state.from || seg.from > state.to) continue;
        const ya = depthToY(Math.max(seg.from, state.from));
        const yb = depthToY(Math.min(seg.to, state.to));
        const xx = rc.x + (seg.rqd / 100) * rc.w;
        if (first) {
          ctx.moveTo(xx, ya);
          first = false;
        } else {
          ctx.lineTo(xx, ya);
        }
        ctx.lineTo(xx, yb);
      }
      ctx.stroke();
      // 填充
      ctx.lineTo(rc.x, depthToY(Math.min(state.to, rqd[rqd.length - 1]?.to ?? state.to)));
      ctx.lineTo(rc.x, depthToY(Math.max(state.from, rqd[0]?.from ?? state.from)));
      ctx.closePath();
      ctx.fillStyle = 'rgba(42,143,156,0.12)';
      ctx.fill();
      ctx.lineWidth = 1;
    }

    // 采取率列
    const ec = cols.find((c) => c.key === 'rec')!;
    ctx.strokeStyle = '#8a857a';
    ctx.strokeRect(ec.x, y0, ec.w, plotH);
    for (const seg of rqd) {
      if (seg.to < state.from || seg.from > state.to) continue;
      const ya = depthToY(Math.max(seg.from, state.from));
      const yb = depthToY(Math.min(seg.to, state.to));
      const w = (seg.recovery / 100) * ec.w;
      ctx.fillStyle = '#8c9e8f';
      ctx.fillRect(ec.x + 1, ya + 1, w - 2, Math.max(1, yb - ya - 2));
    }

    // 描述列
    const nc = cols.find((c) => c.key === 'note')!;
    for (const seg of litho) {
      const a = Math.max(seg.from, state.from);
      const b = Math.min(seg.to, state.to);
      if (b <= a) continue;
      const ya = depthToY(a);
      const yb = depthToY(b);
      if (yb - ya < 13) continue;
      ctx.fillStyle = '#3a3f45';
      ctx.font = '9px "Inter", sans-serif';
      const txt = `${seg.code} ${seg.name}`;
      ctx.fillText(clip(ctx, txt, nc.w), nc.x, ya + 11);
    }

    // 图例/页脚
    ctx.fillStyle = '#8a857a';
    ctx.font = '9px "Inter", sans-serif';
    const footY = y0 + plotH + 12;
    ctx.fillText(`图例: 岩性柱按段着色; 裂隙短线长度∝倾角, 颜色=倾向; RQD 折线 0–100%。`, M.marginL, footY);
    ctx.fillText(`生成: CoreLog · ${new Date().toLocaleString('zh-CN')}`, totalW - 220, footY);
    // 倾向色带
    for (let i = 0; i < 36; i++) {
      ctx.fillStyle = attitudeColor((i / 36) * 360);
      ctx.fillRect(totalW - 250 + i * 3, footY + 4, 3, 6);
    }
    ctx.fillStyle = '#8a857a';
    ctx.fillText('N', totalW - 256, footY + 10);
    ctx.fillText('E', totalW - 205, footY + 10);
    ctx.fillText('S', totalW - 160, footY + 10);
    ctx.fillText('W', totalW - 115, footY + 10);
  }

  function attitudeColor(az: number): string {
    // HSV: 色相随方位, 便于识别倾向
    const hue = ((az % 360) + 360) % 360;
    return `hsl(${hue}, 62%, 48%)`;
  }

  function contrastColor(hex: string): string {
    const c = hex.replace('#', '');
    const r = parseInt(c.slice(0, 2), 16);
    const g = parseInt(c.slice(2, 4), 16);
    const b = parseInt(c.slice(4, 6), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.55 ? '#1b1e22' : '#f6f4ef';
  }

  function clip(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
    if (ctx.measureText(text).width <= maxW) return text;
    let t = text;
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  }

  function niceStep(range: number): number {
    const target = range / 20;
    const steps = [0.25, 0.5, 1, 2, 5, 10, 20, 50, 100];
    return steps.find((s) => s >= target) ?? 100;
  }

  // ---- PDF ----
  async function exportPdf() {
    try {
      const { jsPDF } = await import('jspdf');
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pw = pdf.internal.pageSize.getWidth();
      const ph = pdf.internal.pageSize.getHeight();
      const margin = 12;
      // 页眉
      pdf.setFontSize(14);
      pdf.text(`钻孔柱状图  ${hole.name}`, margin, margin + 4);
      pdf.setFontSize(8);
      pdf.setTextColor(90);
      pdf.text(`X ${hole.x.toFixed(0)}  Y ${hole.y.toFixed(0)}  高程 ${hole.elevation.toFixed(1)} m   Ø${hole.diameterMm} mm`, margin, margin + 9);
      pdf.setTextColor(0);

      const totalRange = state.to - state.from;
      const contentTop = margin + 14;
      const contentBottom = ph - margin - 8;
      // 分页
      const depthPerPage = totalRange > 0 ? (totalRange / Math.ceil((contentBottom - contentTop) / 148)) : totalRange;
      void depthPerPage;
      const perPage = 120; // m/page for readability
      for (let d0 = state.from; d0 < state.to; d0 += perPage) {
        if (d0 > state.from) pdf.addPage();
        const d1 = Math.min(state.to, d0 + perPage);
        drawPdfPage(pdf, pw, ph, margin, d0, d1);
      }
      pdf.save(`${hole.name}_柱状图.pdf`);
      toast('已导出 PDF', 'ok');
    } catch (e) {
      toast('PDF 导出失败: ' + (e instanceof Error ? e.message : String(e)), 'err');
    }
  }

  function drawPdfPage(pdf: import('jspdf').jsPDF, pw: number, ph: number, margin: number, d0: number, d1: number) {
    const top = margin + 16;
    const bot = ph - margin - 6;
    const H = bot - top;
    const colX = [margin + 12, margin + 24, margin + 44, margin + 66, margin + 88, margin + 104, margin + 120];
    // 深度刻度
    pdf.setFontSize(6);
    pdf.setTextColor(70);
    const step = niceStep(d1 - d0);
    for (let d = Math.ceil(d0 / step) * step; d <= d1; d += step) {
      const y = top + ((d - d0) / (d1 - d0)) * H;
      pdf.text(d.toFixed(step < 1 ? 1 : 0), colX[0] - 2, y + 1, { align: 'right' });
      pdf.setDrawColor(210);
      pdf.line(colX[0] + 2, y, pw - margin, y);
      pdf.setDrawColor(0);
    }
    // 岩性
    for (const seg of store.state.litho) {
      const a = Math.max(seg.from, d0);
      const b = Math.min(seg.to, d1);
      if (b <= a) continue;
      const ya = top + ((a - d0) / (d1 - d0)) * H;
      const yb = top + ((b - d0) / (d1 - d0)) * H;
      const [r, g, bb] = hexRgb(seg.color);
      pdf.setFillColor(r, g, bb);
      pdf.rect(colX[1], ya, 16, yb - ya, 'F');
      pdf.setDrawColor(150);
      pdf.rect(colX[1], ya, 16, yb - ya, 'S');
      pdf.setTextColor(r + g + bb > 380 ? 20 : 245);
      pdf.setFontSize(5.5);
      pdf.text(seg.code, colX[1] + 1, ya + 2.6);
      pdf.setTextColor(0);
    }
    // 裂隙
    for (const f of store.state.fractures) {
      if (f.depth < d0 || f.depth > d1) continue;
      const y = top + ((f.depth - d0) / (d1 - d0)) * H;
      const [r, g, b] = hslToRgb(((f.attitude.dipDir % 360) + 360) % 360, 0.62, 0.48);
      pdf.setDrawColor(r, g, b);
      const len = (f.attitude.dip / 90) * 8;
      pdf.line(colX[2] + 8 - len, y, colX[2] + 8 + len, y);
    }
    // RQD
    pdf.setDrawColor(42, 143, 156);
    let first = true;
    for (const seg of store.state.rqd) {
      if (seg.to < d0 || seg.from > d1) continue;
      const ya = top + ((Math.max(seg.from, d0) - d0) / (d1 - d0)) * H;
      const yb = top + ((Math.min(seg.to, d1) - d0) / (d1 - d0)) * H;
      const xx = colX[3] + (seg.rqd / 100) * 18;
      if (first) {
        pdf.line(xx, ya, xx, yb);
        first = false;
      } else {
        pdf.line(xx, ya, xx, yb);
      }
    }
    pdf.setDrawColor(0);
    // 描述
    pdf.setFontSize(5.5);
    pdf.setTextColor(60);
    for (const seg of store.state.litho) {
      const a = Math.max(seg.from, d0);
      const b = Math.min(seg.to, d1);
      if (b <= a) continue;
      const ya = top + ((a - d0) / (d1 - d0)) * H;
      if ((b - a) / (d1 - d0) * H < 3) continue;
      pdf.text(`${seg.code} ${seg.name}`, colX[5], ya + 2.4);
    }
    pdf.setTextColor(0);
    // 页脚
    pdf.setFontSize(6);
    pdf.setTextColor(120);
    pdf.text(`深度 ${d0.toFixed(0)}–${d1.toFixed(0)} m`, margin, ph - margin + 2);
    pdf.text(`CoreLog · ${new Date().toLocaleDateString('zh-CN')}`, pw - margin, ph - margin + 2, { align: 'right' });
  }

  function hexRgb(hex: string): [number, number, number] {
    const c = hex.replace('#', '');
    return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)];
  }

  function hslToRgb(h: number, s: number, l: number): [number, number, number] {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }

  const ro = new ResizeObserver(() => draw());
  ro.observe(stage);
  draw();

  return () => {
    ro.disconnect();
  };
}
