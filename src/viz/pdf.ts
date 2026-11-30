/**
 * 柱状图 PDF 导出。
 * 用 jsPDF（矢量文字 + 高位图嵌入）：A3 横向，超出单页时按深度分页、
 * 每页重复表头，并在页脚标注孔号与深度范围。
 */
import { jsPDF } from 'jspdf';
import { Hole } from '../model/types';
import { RqdInterval } from '../core/rqd';
import { computeLayout, logHeight, renderLog, LIGHT_THEME } from './LogRenderer';

export interface ExportInput {
  hole: Hole;
  rqd: RqdInterval[];
  gaps: { top: number; bottom: number }[];
  coreImage: HTMLCanvasElement | null;
}

export async function exportLogPdf(input: ExportInput): Promise<void> {
  const { hole, rqd, gaps, coreImage } = input;
  const pageW = 420; // A3 横向 mm
  const pageH = 297;
  const margin = 12;
  const contentW = pageW - margin * 2;
  const contentH = pageH - margin * 2 - 8; // 留页脚

  // 屏幕上按 760 px 宽布局；PDF 里按内容宽等比放缩
  const layoutPx = computeLayout(760);
  const scalePxPerMm = 760 / contentW; // 每 mm 对应多少 px
  const pxPerMmOnPage = 1 / scalePxPerMm;

  // 纵向：选择每页可容纳的深度
  const headerMm = 34;
  const footerMm = 10;
  const usableH = contentH - headerMm - footerMm;
  // 每米在 PDF 上占多少 mm —— 取适配 5 页左右
  const totalDepth = hole.depthTo - hole.depthFrom;
  const pagesTarget = Math.max(1, Math.ceil(totalDepth / 120));
  const mmPerM = Math.min(0.9, usableH / Math.max(1, totalDepth / pagesTarget));
  const depthPerPage = usableH / mmPerM;

  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3', compress: true });
  let page = 0;
  let d0 = hole.depthFrom;
  while (d0 < hole.depthTo - 1e-6) {
    const d1 = Math.min(hole.depthTo, d0 + depthPerPage);
    if (page > 0) pdf.addPage('a3', 'landscape');

    // 离屏画布：高 DPI
    const pxPerMeter = 240;
    const H = logHeight(d0, d1, pxPerMeter, layoutPx);
    const dpr = 2;
    const cv = document.createElement('canvas');
    cv.width = layoutPx.width * dpr;
    cv.height = Math.round(H * dpr);
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 裁剪核心图到本页深度范围
    let core: HTMLCanvasElement | null = null;
    if (coreImage) {
      const sy0 = ((d0 - hole.depthFrom) / (hole.depthTo - hole.depthFrom)) * coreImage.height;
      const sy1 = ((d1 - hole.depthFrom) / (hole.depthTo - hole.depthFrom)) * coreImage.height;
      const c2 = document.createElement('canvas');
      c2.width = coreImage.width;
      c2.height = Math.max(1, Math.round(sy1 - sy0));
      c2.getContext('2d')!.drawImage(coreImage, 0, -sy0);
      core = c2;
    }
    renderLog(
      ctx,
      { hole, depthFrom: d0, depthTo: d1, rqd, coreImage: core, gaps },
      { ...layoutPx, marginTop: 74, marginBottom: 30 },
      pxPerMeter,
      { theme: LIGHT_THEME, showGrid: true },
    );

    const imgData = cv.toDataURL('image/jpeg', 0.92);
    const drawW = contentW;
    const drawH = (cv.height / cv.width) * drawW;
    pdf.addImage(imgData, 'JPEG', margin, margin, drawW, Math.min(drawH, contentH), undefined, 'FAST');

    // 矢量页脚
    pdf.setFontSize(8);
    pdf.setTextColor(110, 104, 94);
    pdf.text(`CoreLog Studio · ${hole.name} · ${d0.toFixed(1)}–${d1.toFixed(1)} m · 第 ${page + 1} 页`, margin, pageH - 6);
    pdf.text(new Date().toLocaleString('zh-CN'), pageW - margin, pageH - 6, { align: 'right' });

    d0 = d1;
    page++;
  }
  pdf.save(`${hole.name}-柱状图.pdf`);
  void pxPerMmOnPage;
}
