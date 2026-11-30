/**
 * 数据集构建：把真值规格 → 岩芯箱照片 + 条带 + 钻孔记录。
 * 既用于浏览器"生成演示数据"，也是 Node 端基准测试的同一套代码。
 */
import {
  generateCoreTexture,
  renderCoreBoxPhoto,
  PhotoSpec,
  DEFAULT_PHOTO_SPEC,
  HoleTruth,
  FractureTruth,
  BrokenZoneTruth,
  BandSpec,
  TextureSpec,
} from './generator';
import { Strip } from './strip';
import { Hole, BoxPhoto, CoreCell, SurveyStation, LithoSegment, FractureRecord, HoleTruth as TruthModel } from '../model/types';
import { generateTruth, TruthHoleSpec } from './testdata';
import { Img, makeImg } from './image';
import { makeHoleFrame } from './orientation';

export const STRIP_WIDTH = 256;

/** 由真值生成条带：直接渲染圆柱展开纹理（相当于"完美的照片处理结果"） */
export function stripsFromTruth(cls: TruthHoleSpec, tex: ReturnType<typeof generateTruth>, boxesPerHole: number) {
  const strips: Strip[] = [];
  const cells: CoreCell[] = [];
  let cellIdx = 0;
  const frame = makeHoleFrame(
    axisFromSurvey(cls.surveys, (cls.depthFrom + cls.depthTo) / 2),
    cls.refAzimuth,
  );
  for (let b = 0; b < boxesPerHole; b++) {
    const depthFrom = cls.depthFrom + b * cls.boxMeters;
    const depthTo = Math.min(cls.depthTo, depthFrom + cls.boxMeters);
    const perCell = cls.boxMeters / (cls.cols * cls.rows);
    for (let r = 0; r < cls.rows; r++) {
      for (let c = 0; c < cls.cols; c++) {
        const k = r * cls.cols + c;
        const d0 = depthFrom + k * perCell;
        const d1 = Math.min(depthTo, d0 + perCell);
        if (d1 <= d0) continue;
        const tex2 = generateCoreTexture({
          width: STRIP_WIDTH,
          height: Math.max(2, Math.round((d1 - d0) * 1000)),
          startMm: d0 * 1000,
          mmPerPixel: 1,
          radiusMm: cls.diameter / 2,
          arcDeg: 180,
          bands: tex.bands as BandSpec[],
          fractures: tex.fractures as FractureTruth[],
          broken: tex.broken as BrokenZoneTruth[],
          frame,
          seed: cls.seed + b * 100 + k,
        });
        strips.push({
          cellId: `S-${cls.id}-B${b}-${k}`,
          depthStart: d0,
          depthEnd: d1,
          arcDeg: 180,
          arcOffset: 0,
          data: tex2.data,
          width: tex2.width,
          height: tex2.height,
          mPerPixel: (d1 - d0) / tex2.height,
        });
        cells.push({
          id: `C-${cls.id}-B${b}-${k}`,
          index: cellIdx++,
          row: r,
          col: c,
          box: { x: 0, y: 0, w: 0, h: 0 },
          quad: null,
          depthStart: d0,
          depthEnd: d1,
          arcDeg: 180,
          status: 'ok',
          confidence: 1,
        });
      }
    }
  }
  return { strips, cells };
}

export function axisFromSurvey(surveys: { md: number; inc: number; azi: number }[], md: number): [number, number, number] {
  const st = [...surveys].sort((a, b) => a.md - b.md);
  let inc = 0,
    azi = 0;
  if (md <= st[0].md) {
    inc = st[0].inc;
    azi = st[0].azi;
  } else if (md >= st[st.length - 1].md) {
    inc = st[st.length - 1].inc;
    azi = st[st.length - 1].azi;
  } else {
    for (let i = 0; i + 1 < st.length; i++) {
      if (md >= st[i].md && md <= st[i + 1].md) {
        const t = (md - st[i].md) / (st[i + 1].md - st[i].md);
        inc = st[i].inc + (st[i + 1].inc - st[i].inc) * t;
        let da = st[i + 1].azi - st[i].azi;
        while (da > 180) da -= 360;
        while (da < -180) da += 360;
        azi = st[i].azi + da * t;
        break;
      }
    }
  }
  const i = (inc * Math.PI) / 180;
  const a = (azi * Math.PI) / 180;
  return [Math.sin(i) * Math.sin(a), Math.sin(i) * Math.cos(a), -Math.cos(i)];
}

/** 构建完整演示数据集（含照片） */
export interface DemoDataset {
  holes: Hole[];
  boxes: BoxPhoto[];
  truths: TruthModel[];
  /** 每孔条带（不落盘，UI 直接使用） */
  stripsByHole: Record<string, Strip[]>;
  photoByBox: Record<string, { data: Uint8ClampedArray; width: number; height: number; depthFrom: number; depthTo: number; cellDepth: { x: number; y: number; w: number; h: number; depthStart: number; depthEnd: number }[] }>;
  ms: number;
}

export const PHOTO_SPEC: PhotoSpec = { ...DEFAULT_PHOTO_SPEC, width: 1600, height: 1200 };

export function buildDemoDataset(opts: { photoSpec?: Partial<PhotoSpec>; withPhotos?: boolean } = {}): DemoDataset {
  const t0 = Date.now();
  const photoSpec: PhotoSpec = { ...PHOTO_SPEC, ...(opts.photoSpec ?? {}) };
  const holes: Hole[] = [];
  const boxes: BoxPhoto[] = [];
  const truths: TruthModel[] = [];
  const stripsByHole: Record<string, Strip[]> = {};
  const photoByBox: DemoDataset['photoByBox'] = {};

  for (const cls of DEMO_HOLES_SHIM) {
    const tr = generateTruth(cls);
    const nBoxes = Math.ceil((cls.depthTo - cls.depthFrom) / cls.boxMeters);
    const md = (cls.depthFrom + cls.depthTo) / 2;
    const frame = makeHoleFrame(axisFromSurvey(cls.surveys, md), cls.refAzimuth);
    const holeStrips: Strip[] = [];
    const holeBoxes: BoxPhoto[] = [];

    for (let b = 0; b < nBoxes; b++) {
      const depthFrom = cls.depthFrom + b * cls.boxMeters;
      const depthTo = Math.min(cls.depthTo, depthFrom + cls.boxMeters);
      const perCell = cls.boxMeters / (cls.cols * cls.rows);
      const boxId = `B-${cls.id}-${String(b + 1).padStart(3, '0')}`;
      // 整箱纹理（一次生成，供照片与条带共用）
      // 纹理：整箱沿轴长度 / 每段照片像素数 —— 与照片的 cellMm/pxPerMm 严格对应
      const texHeight = Math.max(2, Math.round(cls.cols * photoSpec.pxPerMm * photoSpec.coreDiameter));
      const texMmPerPixel = ((depthTo - depthFrom) * 1000) / texHeight;
      const tex = generateCoreTexture({
        width: STRIP_WIDTH,
        height: texHeight,
        startMm: depthFrom * 1000,
        mmPerPixel: texMmPerPixel,
        radiusMm: cls.diameter / 2,
        arcDeg: 180,
        bands: tr.bands as BandSpec[],
        fractures: tr.fractures as FractureTruth[],
        broken: tr.broken as BrokenZoneTruth[],
        frame,
        seed: cls.seed * 7919 + 3,
      });
      const photo = opts.withPhotos === false ? null : renderCoreBoxPhoto(tex, depthFrom * 1000, depthFrom * 1000, photoSpec, { holeName: cls.name, boxNo: b + 1 });
      const cells: CoreCell[] = [];
      const cellDepth: DemoDataset['photoByBox'][string]['cellDepth'] = [];
      for (let r = 0; r < cls.rows; r++) {
        for (let c = 0; c < cls.cols; c++) {
          const idx = r * cls.cols + c;
          const d0 = depthFrom + idx * perCell;
          const d1 = Math.min(depthTo, d0 + perCell);
          if (d1 <= d0 + 0.01) continue;
          // 条带：从箱纹理按深度裁切
          const y0 = Math.max(0, Math.round((d0 - depthFrom) * 1000 / tex.mmPerPixel));
          const y1 = Math.min(tex.height, Math.round((d1 - depthFrom) * 1000 / tex.mmPerPixel));
          const hh = Math.max(1, y1 - y0);
          const data = new Uint8ClampedArray(photoSpec.cellMm > 0 ? STRIP_WIDTH * hh * 4 : 0);
          data.set(tex.data.subarray(y0 * STRIP_WIDTH * 4, (y0 + hh) * STRIP_WIDTH * 4));
          holeStrips.push({
            cellId: `S-${boxId}-${idx}`,
            depthStart: d0,
            depthEnd: d1,
            arcDeg: 180,
            arcOffset: 0,
            data,
            width: STRIP_WIDTH,
            height: hh,
            mPerPixel: (d1 - d0) / hh,
          });
          const cellMeta = photo?.cells[idx];
          cells.push({
            id: `C-${boxId}-${idx}`,
            index: idx,
            row: r,
            col: c,
            box: cellMeta ? { x: cellMeta.box.x, y: cellMeta.box.y, w: cellMeta.box.w, h: cellMeta.box.h } : { x: 0, y: 0, w: 0, h: 0 },
            quad: null,
            depthStart: d0,
            depthEnd: d1,
            arcDeg: 180,
            status: 'ok',
            confidence: 1,
          });
          if (photo && cellMeta) {
            cellDepth.push({ ...cellMeta.box, depthStart: d0, depthEnd: d1 });
          }
        }
      }
      holeBoxes.push({
        id: boxId,
        holeId: cls.id,
        name: `${cls.name} 第 ${b + 1} 箱`,
        boxNo: b + 1,
        width: photo?.width ?? 0,
        height: photo?.height ?? 0,
        imageKey: boxId,
        cols: cls.cols,
        rows: cls.rows,
        cells,
        depthFrom,
        depthTo,
        refAzimuth: cls.refAzimuth,
        rotation: 0,
        createdAt: Date.now(),
      });
      if (photo) {
        photoByBox[boxId] = { data: photo.data, width: photo.width, height: photo.height, depthFrom, depthTo, cellDepth };
      }
    }

    const surveys: SurveyStation[] = cls.surveys.map((s) => ({ ...s }));
    const litho: LithoSegment[] = tr.litho.map((l, i) => ({
      id: `${cls.id}-L${i}`,
      holeId: cls.id,
      top: l.top,
      bottom: l.bottom,
      lithology: l.name,
      color: l.color,
      grain: (['砾', '粗砂', '中砂', '细砂', '粉砂', '泥'] as const)[Math.min(5, Math.floor(Math.random() * 0))],
      alteration: '无',
    }));
    // grain 用确定性映射
    for (const l of litho) {
      l.grain = l.lithology.includes('泥')
        ? '泥'
        : l.lithology.includes('粉')
          ? '粉砂'
          : l.lithology.includes('细')
            ? '细砂'
            : l.lithology.includes('中')
              ? '中砂'
              : l.lithology.includes('粗')
                ? '粗砂'
                : l.lithology.includes('砾')
                  ? '砾'
                  : '';
    }
    const fractures: FractureRecord[] = tr.fractures.map((f) => ({
      id: f.id,
      holeId: cls.id,
      depth: f.depth,
      dip: f.dip,
      dipDir: f.dipDir,
      amplitude: 0,
      rms: 0,
      points: [],
      kind: f.kind,
      aperture: f.aperture,
      method: 'manual',
      truth: { dip: f.dip, dipDir: f.dipDir },
    }));

    holes.push({
      id: cls.id,
      name: cls.name,
      x: cls.x,
      y: cls.y,
      elevation: cls.elevation,
      azimuth: cls.surveys[cls.surveys.length - 1].azi,
      dip: cls.surveys[cls.surveys.length - 1].inc,
      diameter: cls.diameter,
      depthFrom: cls.depthFrom,
      depthTo: cls.depthTo,
      refAzimuth: cls.refAzimuth,
      surveys,
      litho,
      fractures,
      boxMeters: cls.boxMeters,
      createdAt: Date.now(),
    });
    truths.push({
      holeId: cls.id,
      fractures: tr.fractures.map((f) => ({ id: f.id, depth: f.depth, dip: f.dip, dipDir: f.dipDir, kind: f.kind })),
      broken: tr.broken.map((b) => ({ top: b.top, bottom: b.bottom })),
    });
    stripsByHole[cls.id] = holeStrips;
    boxes.push(...holeBoxes);
  }

  return { holes, boxes, truths, stripsByHole, photoByBox, ms: Date.now() - t0 };
}

import { DEMO_HOLES as DEMO_HOLES_SHIM } from './testdata';
