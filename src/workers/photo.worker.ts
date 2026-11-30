/**
 * 照片分析 Worker。接收: 照片像素 (已解码) + 空间参数;
 * 返回: 各格的透视校正 + 光照校正像素, 通过 transferable 零拷贝传回。
 */

import { analyzePhoto, type CellAnalysis } from '../core/photoAnalyze';

export interface AnalyzeRequest {
  id: number;
  type: 'analyze';
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  outW?: number;
  outH?: number;
}

export interface AnalyzeResponse {
  id: number;
  type: 'analyze';
  ok: boolean;
  error?: string;
  skewDeg: number;
  warn: string[];
  ms: number;
  cells: {
    index: number;
    width: number;
    height: number;
    pixels: Uint8ClampedArray;
    exposure: number;
    glareFraction: number;
    contrast: number;
    colorCast: number;
    corners: [number, number][];
  }[];
}

self.onmessage = (ev: MessageEvent<AnalyzeRequest>) => {
  const msg = ev.data;
  if (msg.type !== 'analyze') return;
  try {
    const res = analyzePhoto(msg.rgba, msg.width, msg.height, { outW: msg.outW, outH: msg.outH });
    const cells = res.cells.map((c: CellAnalysis) => ({
      index: c.index,
      width: c.width,
      height: c.height,
      pixels: c.pixels,
      exposure: c.exposure,
      glareFraction: c.glareFraction,
      contrast: c.contrast,
      colorCast: c.colorCast,
      corners: c.quad.corners,
    }));
    const transfer = cells.map((c) => c.pixels.buffer);
    const out: AnalyzeResponse = {
      id: msg.id,
      type: 'analyze',
      ok: true,
      skewDeg: res.skewDeg,
      warn: res.warn,
      ms: res.ms,
      cells,
    };
    (self as unknown as Worker).postMessage(out, transfer);
  } catch (e) {
    const out: AnalyzeResponse = {
      id: msg.id,
      type: 'analyze',
      ok: false,
      error: e instanceof Error ? e.message : String(e),
      skewDeg: 0,
      warn: [],
      ms: 0,
      cells: [],
    };
    (self as unknown as Worker).postMessage(out);
  }
};
