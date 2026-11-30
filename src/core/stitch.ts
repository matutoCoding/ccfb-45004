/**
 * 整孔拼接引擎。
 *
 * 目标: 500m 孔在 20s 内完成拼接 (含照片分析)。
 * 策略:
 *   - 主线程只负责调度与 Blob 组装; 像素运算全部在 Worker 中
 *   - Worker 池按箱并行分析照片
 *   - 拼接图按"深度带"切成 tile (每 tile ≈ 8m 高), 用 OffscreenCanvas 直接输出 JPEG
 *   - 渐进式: 每完成一批 tile 就通知 UI 更新
 */

import { CORE_CIRC_MM } from './config';

export interface StitchTile {
  y0: number;
  height: number;
  blob: Blob;
  depthFrom: number;
  depthTo: number;
  width: number;
}

export interface StitchProgress {
  stage: 'analyze' | 'stitch' | 'encode' | 'done';
  cellsDone: number;
  cellsTotal: number;
  tilesDone: number;
  tilesTotal: number;
  message: string;
}

export interface StitchedCellInput {
  /** 全局格号 (0-based) */
  globalIndex: number;
  /** 格顶深度 m */
  topDepth: number;
  /** 校正+白平衡后的展开面像素 */
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  /** 该格有效长度 (缺芯时为 ~0.8) */
  fillFraction: number;
  /** 是否缺芯 */
  state: 'core' | 'noground' | 'rubble' | 'gap';
}

export interface StitchConfig {
  ppm: number;
  /** 每 tile 覆盖的深度 (m) */
  tileMeters: number;
  /** 标尺宽度 (px) */
  scaleBarPx: number;
}

export const DEFAULT_STITCH: StitchConfig = { ppm: 1.0, tileMeters: 8, scaleBarPx: 96 };

/** 拼接图总像素尺寸 */
export function stitchDimensions(totalDepthM: number, cfg: StitchConfig): { width: number; height: number; scaleW: number } {
  return {
    width: Math.round(CORE_CIRC_MM * cfg.ppm),
    height: Math.round(totalDepthM * 1000 * cfg.ppm),
    scaleW: cfg.scaleBarPx,
  };
}

/**
 * 在 OffscreenCanvas 上绘制一个 tile (深度从 y0Px 起, 高 heightPx), 返回 JPEG Blob。
 * 包含: 岩芯图像 (按格拼接) + 左侧深度标尺 + 缺芯/破碎标注。
 */
export async function renderTile(
  cells: StitchedCellInput[],
  cfg: StitchConfig,
  y0Px: number,
  heightPx: number,
): Promise<Blob> {
  const { width: coreW, scaleW } = stitchDimensions(0, cfg);
  const canvas = new OffscreenCanvas(coreW + scaleW, heightPx);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#141516';
  ctx.fillRect(0, 0, canvas.width, heightPx);

  const ppm = cfg.ppm;
  const pxPerM = 1000 * ppm;
  const yToDepth = (y: number) => y / pxPerM;

  // 标尺背景
  ctx.fillStyle = '#1c1e20';
  ctx.fillRect(0, 0, scaleW, heightPx);

  ctx.save();
  ctx.translate(scaleW, 0);
  // 岩芯
  for (const cell of cells) {
    const cellTopPx = cell.topDepth * pxPerM - y0Px;
    const cellHpx = cell.height;
    if (cellTopPx + cellHpx < 0 || cellTopPx > heightPx) continue;
    if (cell.state === 'gap' || cell.fillFraction <= 0.02) {
      // 缺芯: 深灰底 + 斜纹
      drawGapBand(ctx, 0, cellTopPx, coreW, cellHpx);
      continue;
    }
    // 把图像放进该深度段; fillFraction<1 时顶部按比例压缩
    const tmp = new OffscreenCanvas(cell.width, cell.height);
    const tctx = tmp.getContext('2d')!;
    tctx.putImageData(new ImageData(new Uint8ClampedArray(cell.pixels), cell.width, cell.height), 0, 0);
    const drawH = cellHpx * (cell.state === 'rubble' ? 1 : Math.min(1, Math.max(0.03, cell.fillFraction)));
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tmp, 0, 0, cell.width, cell.height, 0, cellTopPx, coreW, drawH);
    if (cell.state === 'rubble') {
      ctx.fillStyle = 'rgba(150,60,30,0.16)';
      ctx.fillRect(0, cellTopPx, coreW, cellHpx);
    }
    if (drawH < cellHpx - 1) {
      drawGapBand(ctx, 0, cellTopPx + drawH, coreW, cellHpx - drawH);
    }
  }
  ctx.restore();

  // 标尺刻度 (每 0.5m 小刻度, 1m 大刻度 + 标签)
  drawRuler(ctx, y0Px, heightPx, scaleW, pxPerM, yToDepth);

  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
}

function drawGapBand(ctx: OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  if (h <= 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = '#22252a';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(90,96,105,0.35)';
  ctx.lineWidth = 1;
  for (let d = -h; d < w; d += 8) {
    ctx.beginPath();
    ctx.moveTo(x + d, y + h);
    ctx.lineTo(x + d + h, y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawRuler(
  ctx: OffscreenCanvasRenderingContext2D,
  y0Px: number,
  hPx: number,
  scaleW: number,
  pxPerM: number,
  yToDepth: (y: number) => number,
) {
  const startDepth = Math.floor(yToDepth(y0Px) * 2) / 2;
  const endDepth = yToDepth(y0Px + hPx);
  ctx.save();
  ctx.strokeStyle = '#8a929c';
  ctx.fillStyle = '#c8ced6';
  ctx.lineWidth = 1;
  ctx.font = `${Math.max(9, Math.round(pxPerM * 0.011))}px ui-monospace, monospace`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let d = startDepth; d <= endDepth; d += 0.5) {
    const y = d * pxPerM - y0Px;
    if (y < 4 || y > hPx - 2) continue;
    const major = Math.abs(d - Math.round(d)) < 1e-6;
    ctx.beginPath();
    ctx.moveTo(scaleW, y);
    ctx.lineTo(scaleW - (major ? 14 : 7), y);
    ctx.stroke();
    if (major) {
      ctx.fillText(d.toFixed(0), scaleW - 18, y);
    }
  }
  ctx.restore();
}
