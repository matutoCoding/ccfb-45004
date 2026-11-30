/**
 * Web Worker：承担一切重计算 ——
 *   - 岩芯箱切格 + 透视校正 + 反光/光照/色差拉平 → 条带
 *   - 整孔拼接
 *   - 二维像素统计
 * 主线程只做 UI 与三维渲染，保证 60 fps 不卡顿。
 */
import { detectCellGrid, processCell } from '../core/processing';
import { buildMosaic, DEFAULT_MOSAIC_OPTIONS, MosaicOptions } from '../core/mosaic';
import { Strip, detectGaps } from '../core/strip';
import { generateCoreTexture, renderCoreBoxPhoto, PhotoSpec } from '../core/generator';

export type WorkerRequest =
  | { type: 'detect'; id: number; img: { data: Uint8ClampedArray; width: number; height: number } }
  | {
      type: 'processBox';
      id: number;
      img: { data: Uint8ClampedArray; width: number; height: number };
      spec: {
        stripWidth: number;
        cellHeight: number;
        deglare: boolean;
        flatten: boolean;
        whiteBalance: boolean;
      };
    }
  | { type: 'mosaic'; id: number; strips: Strip[]; opts: Partial<MosaicOptions> }
  | { type: 'renderPhoto'; id: number; tex: { data: Uint8ClampedArray; width: number; height: number; mmPerPixel: number; startMm: number }; firstCellMm: number; spec: PhotoSpec; label?: { holeName: string; boxNo: number } }
  | { type: 'gaps'; id: number; strips: Strip[] };

export type WorkerResponse =
  | { type: 'detect'; id: number; grid: unknown }
  | { type: 'processBox'; id: number; strips: Strip[]; gaps: { top: number; bottom: number }[]; rotation: number; ms: number }
  | { type: 'mosaic'; id: number; width: number; height: number; data: Uint8ClampedArray; segments: unknown; ms: number }
  | { type: 'renderPhoto'; id: number; data: Uint8ClampedArray; width: number; height: number; cells: unknown }
  | { type: 'gaps'; id: number; gaps: { top: number; bottom: number }[] }
  | { type: 'error'; id: number; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    switch (req.type) {
      case 'detect': {
        const grid = detectCellGrid(req.img);
        post({ type: 'detect', id: req.id, grid });
        break;
      }
      case 'processBox': {
        const t0 = performance.now();
        const grid = detectCellGrid(req.img);
        // 按检测到的每个岩芯段，做透视校正 + 拉平，得到统一宽度的条带
        const strips: Strip[] = [];
        const gaps: { top: number; bottom: number }[] = [];
        const cellH = Math.max(16, Math.round(req.spec.cellHeight));
        for (const cell of grid.cells) {
          const quad = cell.quad ?? rectToQuad(cell.box, req.img);
          const out = processCell(req.img, quad, req.spec.stripWidth, cellH, {
            deglare: req.spec.deglare,
            shadingSigma: 0.1,
            whiteBalance: req.spec.whiteBalance,
          });
          strips.push({
            cellId: `auto-${cell.row}-${cell.col}`,
            depthStart: 0,
            depthEnd: 1,
            arcDeg: 180,
            arcOffset: 0,
            data: out.data,
            width: out.width,
            height: out.height,
            mPerPixel: 1 / out.height,
          });
        }
        post({
          type: 'processBox',
          id: req.id,
          strips,
          gaps,
          rotation: (grid as unknown as { rotation?: number }).rotation ?? 0,
          ms: Math.round(performance.now() - t0),
        });
        break;
      }
      case 'mosaic': {
        const t0 = performance.now();
        const opts = { ...DEFAULT_MOSAIC_OPTIONS, ...req.opts };
        const m = buildMosaic(req.strips, opts);
        post({
          type: 'mosaic',
          id: req.id,
          width: m.img.width,
          height: m.img.height,
          data: m.img.data,
          segments: m.segments,
          ms: Math.round(performance.now() - t0),
        });
        break;
      }
      case 'renderPhoto': {
        const photo = renderCoreBoxPhoto(req.tex as any, req.tex.startMm, req.firstCellMm, req.spec, req.label);
        post({ type: 'renderPhoto', id: req.id, data: photo.data, width: photo.width, height: photo.height, cells: photo.cells });
        break;
      }
      case 'gaps': {
        const gaps: { top: number; bottom: number }[] = [];
        for (const s of req.strips) gaps.push(...detectGaps(s));
        post({ type: 'gaps', id: req.id, gaps });
        break;
      }
      default:
        break;
    }
  } catch (err) {
    post({ type: 'error', id: req.id, message: String(err instanceof Error ? err.message : err) });
  }
};

function post(msg: WorkerResponse) {
  if (msg.type === 'mosaic') {
    ctx.postMessage(msg, [msg.data.buffer]);
  } else if (msg.type === 'renderPhoto') {
    ctx.postMessage(msg, [msg.data.buffer]);
  } else {
    ctx.postMessage(msg);
  }
}

function rectToQuad(box: { x: number; y: number; w: number; h: number }, img: { width: number; height: number }) {
  const x0 = Math.max(0, Math.min(img.width - 1, box.x));
  const y0 = Math.max(0, Math.min(img.height - 1, box.y));
  const x1 = Math.max(x0 + 1, Math.min(img.width - 1, box.x + box.w));
  const y1 = Math.max(y0 + 1, Math.min(img.height - 1, box.y + box.h));
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ] as [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }];
}
