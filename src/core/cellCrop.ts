/**
 * 从岩芯箱照片中裁出一格 (展开面) 的像素。
 * 使用 config 中的权威版面常量, 避免各页面硬编码不一致。
 */

import { LAYOUT, LAYOUT_W_MM, LAYOUT_H_MM, LAYOUT_CORE_TOP_MM, CORE_CIRC_MM } from './config';

export interface CellCropParams {
  row: number;
  col: number;
  /** 输出像素尺寸 */
  outW: number;
  outH: number;
}

/** 返回照片中该格的源矩形 (像素) */
export function cellSourceRect(photoW: number, photoH: number, row: number, col: number) {
  const pxPerMmX = photoW / LAYOUT_W_MM;
  const pxPerMmY = photoH / LAYOUT_H_MM;
  const x = (LAYOUT.margin + col * (LAYOUT.cellLenMm + LAYOUT.gutter)) * pxPerMmX;
  const y = (LAYOUT_CORE_TOP_MM + row * (LAYOUT.cellWidthMm + LAYOUT.gutter)) * pxPerMmY;
  const w = LAYOUT.cellLenMm * pxPerMmX;
  const h = LAYOUT.cellWidthMm * pxPerMmY;
  return { x, y, w, h };
}

/** 把照片 (已解码的 bitmap/canvas) 中的一格画到目标 canvas 的 (0,0)-(outW,outH) */
export function drawCellCrop(
  dest: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  src: CanvasImageSource & { width: number; height: number },
  row: number,
  col: number,
  outW: number,
  outH: number,
) {
  const r = cellSourceRect(src.width, src.height, row, col);
  dest.imageSmoothingEnabled = true;
  dest.imageSmoothingQuality = 'high';
  dest.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, outW, outH);
}

export { CORE_CIRC_MM };
