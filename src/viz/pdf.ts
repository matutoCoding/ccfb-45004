/**
 * 柱状图 PDF 导出。
 * A3 横向；按固定每页深度分页（默认 40 m/页），超出单页时自动分页、
 * 并在页脚标注孔号与深度范围。
 *
 * 注意：Canvas 有最大尺寸限制（Chrome ≈ 16384 px，且总像素有上限）。
 * 每页按"页面物理尺寸 × DPI"限制画布大小，绝不超出。
 */
import { jsPDF } from 'jspdf';
import { Hole } from '../model/types';
import { RqdInterval } from '../core/rqd';
import { computeLayout, renderLog, LIGHT_THEME } from './LogRenderer';

export interface ExportInput {
  hole: Hole;
  rqd: RqdInterval[];
  gaps: { top: number; bottom: number }[];
  coreImage: HTMLCanvasElement | null;
}

const MAX_CANVAS_SIDE = 12000;

export async function exportLogPdf(input: ExportInput): Promise<void> {
  const { hole, rqd, gaps } = input;
  const pageW = 420; // A3 横向 mm
  const pageH = 297;
  const margin = 12;
  const contentW = pageW - margin * 2;
  const contentH = pageH - margin * 2 - 10;

  const layout = computeLayout(1200); // 更高分辨率的版式基准

  // 每页承载的深度：保证画布高度不超限
  const dpr = 2;
  const pxPerMeter = 120;
  const headerPx = layout.marginTop + layout.marginBottom;
  const maxCanvasH = Math.min(MAX_CANVAS_SIDE, Math.round((contentH / contentW) * MAX_CANVAS_SIDE));
  const maxDepthPerPage = Math.max(5, (maxCanvasH / dpr - headerPx) / pxPerMeter);
  const depthPerPage = Math.min(maxDepthPerPage, 40); // 通常 40 m/页，A3 上约 1:500

  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3', compress: true });
  let page = 0;
  let d0 = hole.depthFrom;
  while (d0 < hole.depthTo - 1e-6) {
    const d1 = Math.min(hole.depthTo, d0 + depthPerPage);
    if (page > 0) pdf.addPage('a3', 'landscape');

    // 页内布局：把 depthFrom..depthTo 映射到物理页面上的可用高度
    const Hpx = Math.round(layout.marginTop + (d1 - d0) * pxPerMeter + layout.marginBottom);
    const cv = document.createElement('canvas');
    cv.width = layout.width * dpr;
    cv.height = Math.min(MAX_CANVAS_SIDE, Hpx * dpr);
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 裁剪核心图到本页深度
    let core: HTMLCanvasElement | null = null;
    if (input.coreImage) {
      const src = input.coreImage;
      const f0 = (d0 - hole.depthFrom) / Math.max(1e-9, hole.depthTo - hole.depthFrom);
      const f1 = (d1 - hole.depthFrom) / Math.max(1e-9, hole.depthTo - hole.depthFrom);
      const sy0 = Math.round(f0 * src.height);
      const sy1 = Math.max(sy0 + 1, Math.round(f1 * src.height));
      const c2 = document.createElement('canvas');
      c2.width = src.width;
      c2.height = sy1 - sy0;
      c2.getContext('2d')!.drawImage(src, 0, sy0, src.width, sy1 - sy0, 0, 0, src.width, sy1 - sy0);
      core = c2;
    }

    // 每页重新排布，让深度比例恰好填满页高
    const pagePxPerM = pxPerMeter;
    renderLog(
      ctx,
      { hole, depthFrom: d0, depthTo: d1, rqd, coreImage: core, gaps },
      { ...layout, marginTop: 118, marginBottom: 26 },
      pagePxPerM,
      { theme: LIGHT_THEME, showGrid: true },
    );

    // 只导出绘制区域（避免透明边）
    const imgData = cv.toDataURL('image/png');
    const drawW = contentW;
    const drawH = (cv.height / cv.width) * drawW;
    pdf.addImage(imgData, 'PNG', margin, margin + 8, drawW, Math.min(drawH, contentH - 8), undefined, 'FAST');

    pdf.setFontSize(8);
    pdf.setTextColor(100, 95, 86);
    pdf.text(`CoreLog Studio · ${hole.name} · ${d0.toFixed(1)}–${d1.toFixed(1)} m · 第 ${page + 1} 页`, margin, pageH - 5);
    pdf.text(new Date().toLocaleString('zh-CN'), pageW - margin, pageH - 5, { align: 'right' });

    d0 = d1;
    page++;
  }
  pdf.save(`${hole.name}-柱状图.pdf`);
}
