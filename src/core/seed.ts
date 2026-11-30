/**
 * 测试数据装载: 生成三个钻孔的真值记录 + 渲染岩芯箱照片并存入 IndexedDB。
 * 仅在"载入演示钻孔"时调用。照片生成在浏览器中完成。
 */

import { db } from './db';
import type { Borehole, BoxRecord, CellRecord, FractureRecord, LithoSegment, RqdInterval, SurveyRecord } from './types';
import { generateBoreholeTruth, TEST_SPECS, type BoreholeTruth } from '../gen/truth';
import { renderBoxJpeg } from '../gen/render';
import { CELLS_PER_BOX, BOX_LENGTH_M } from './config';

const COLORS = ['#5ec8d8', '#e0a44a', '#a08be0'];

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function lithoName(code: string): { name: string; color: string; grain: LithoSegment['grain']; alt: LithoSegment['alteration']; strength: LithoSegment['strength'] } {
  const map: Record<string, { name: string; color: string; grain: LithoSegment['grain']; alt: LithoSegment['alteration']; strength: LithoSegment['strength'] }> = {
    'γ': { name: '黑云母花岗岩', color: '#b08d74', grain: 'gravel', alt: 'none', strength: 'strong' },
    'γδ': { name: '花岗闪长岩', color: '#9c9088', grain: 'gravel', alt: 'weak', strength: 'strong' },
    Sch: { name: '绿泥片岩', color: '#5f7869', grain: 'silt', alt: 'moderate', strength: 'weak' },
    Phy: { name: '千枚岩', color: '#7a6f5c', grain: 'clay', alt: 'weak', strength: 'very_weak' },
    Sk: { name: '矽卡岩', color: '#9c8c62', grain: 'gravel', alt: 'strong', strength: 'moderate' },
    Qv: { name: '石英脉', color: '#cfcbc0', grain: 'gravel', alt: 'none', strength: 'very_strong' },
    Br: { name: '构造角砾岩', color: '#7a6656', grain: 'breccia', alt: 'strong', strength: 'very_weak' },
    Dk: { name: '闪长岩', color: '#848a88', grain: 'sand', alt: 'none', strength: 'very_strong' },
  };
  return map[code] ?? map['γ'];
}

/** 生成一个钻孔的全部记录 (不做像素渲染) */
export function buildBoreholeRecords(truth: BoreholeTruth, color: string): {
  borehole: Borehole;
  boxes: BoxRecord[];
  cells: CellRecord[];
  fractures: FractureRecord[];
  litho: LithoSegment[];
  survey: SurveyRecord[];
  rqd: RqdInterval[];
} {
  const now = Date.now();
  const borehole: Borehole = {
    id: truth.id,
    name: truth.name,
    x: truth.x,
    y: truth.y,
    elevation: truth.elevation,
    plannedDepth: truth.depth,
    finalDepth: truth.depth,
    diameterMm: 63.5,
    declination: 3.5,
    orientationMethod: 'oriented',
    date: '2024-03',
    note: '测试孔, 定向取芯',
    color,
    createdAt: now,
  };

  const boxes: BoxRecord[] = truth.boxes.map((b) => ({
    id: `${truth.id}-B${b.boxNo}`,
    boreholeId: truth.id,
    boxNo: b.boxNo,
    startDepth: b.startDepth,
    lengthM: Math.min(BOX_LENGTH_M, truth.depth - b.startDepth),
    rows: 2,
    cols: 3,
    imported: true,
    recognized: {
      boreholeName: truth.name,
      boxNoText: String(b.boxNo).padStart(2, '0'),
      startDepthText: b.startDepth,
      confidence: 0.97,
      source: 'code',
    },
  }));

  const cells: CellRecord[] = [];
  for (const b of truth.boxes) {
    for (const c of b.cells) {
      if (c.topDepth >= truth.depth) continue;
      const lengthM = Math.min(1, truth.depth - c.topDepth);
      const isGap = !!c.gap && c.gap[1] - c.gap[0] > 0.5;
      const isRub = !!c.rubble;
      const state: CellRecord['state'] = isGap ? 'noground' : isRub ? 'rubble' : 'core';
      cells.push({
        id: `${truth.id}-C${c.globalIndex}`,
        boxId: `${truth.id}-B${b.boxNo}`,
        boreholeId: truth.id,
        index: c.indexInBox,
        row: c.row,
        col: c.col,
        topDepth: c.topDepth,
        lengthM,
        state,
        rollOffsetDeg: c.rollOffsetDeg,
        coreFraction: isGap ? 0.55 + Math.random() * 0.2 : isRub ? 0.82 : 1,
      });
    }
  }

  const fractures: FractureRecord[] = truth.fractures.map((f) => {
    // 刻度: 拼接图 px/mm = 1
    const pxPerMm = 1;
    return {
      id: f.id,
      boreholeId: truth.id,
      depth: f.depth,
      sine: {
        a: f.photoSine.A * pxPerMm,
        b: f.photoSine.B * pxPerMm,
        c: f.photoSine.c * pxPerMm,
      },
      points: [],
      attitude: f.attitude,
      kind: f.kind,
      apertureMm: f.apertureMm,
      infill: f.kind === 'shear' ? '泥质' : f.kind === 'broken' ? '岩屑' : '',
      rms: 0.16,
      weight: 1,
      truth: f.attitude,
      method: 'imported',
      createdAt: Date.now(),
    };
  });

  // 岩性: 去重 + 限制最小厚度
  const litho: LithoSegment[] = [];
  const sorted = [...truth.litho].sort((a, b) => a.from - b.from);
  for (const l of sorted) {
    const meta = lithoName(l.code);
    const prev = litho[litho.length - 1];
    const from = Math.max(prev ? prev.to : 0, Math.round(l.from * 100) / 100);
    const to = Math.round(Math.min(truth.depth, l.to) * 100) / 100;
    if (to - from < 0.1) continue;
    const last = litho[litho.length - 1];
    if (last && last.code === l.code) {
      last.to = to; // 合并相邻同岩性段
      continue;
    }
    litho.push({
      id: `${truth.id}-L${litho.length}`,
      boreholeId: truth.id,
      from,
      to,
      code: l.code,
      name: meta.name,
      color: meta.color,
      grain: meta.grain,
      alteration: meta.alt,
      strength: meta.strength,
      recovery: 88 + Math.round(Math.random() * 10),
      note: '',
    });
  }

  const survey: SurveyRecord[] = truth.stations.map((s, i) => ({
    id: `${truth.id}-S${i}`,
    boreholeId: truth.id,
    depth: s.depth,
    dip: Math.round(s.dip * 10) / 10,
    azimuth: Math.round(s.azimuth * 10) / 10,
    topAzimuth: Math.round(s.topAzimuth * 10) / 10,
  }));

  const rqd = computeRqd(truth, fractures);

  return { borehole, boxes, cells, fractures, litho, survey, rqd };
}

/** 由裂隙间距计算 RQD (>100mm 完整段之和 / 回次长度) */
export function computeRqd(truth: BoreholeTruth, fractures: FractureRecord[]): RqdInterval[] {
  const out: RqdInterval[] = [];
  const runLen = 3; // 回次 3m
  for (let from = 0; from < truth.depth; from += runLen) {
    const to = Math.min(truth.depth, from + runLen);
    const depths = fractures.filter((f) => f.depth > from && f.depth < to).map((f) => f.depth * 1000);
    depths.sort((a, b) => a - b);
    let intact = 0;
    let prev = from * 1000;
    for (const d of depths) {
      if (d - prev >= 100) intact += d - prev;
      prev = d;
    }
    if (to * 1000 - prev >= 100) intact += to * 1000 - prev;
    const runMm = (to - from) * 1000;
    // 破碎带内 RQD 显著降低
    const inBroken = truth.brokenZones.some((z) => z.to > from && z.from < to);
    const rqdVal = Math.min(100, Math.round(((intact / runMm) * 100) * (inBroken ? 0.55 : 1)));
    out.push({ id: `${truth.id}-R${out.length}`, boreholeId: truth.id, from, to, rqd: rqdVal, recovery: 90 + Math.round(Math.random() * 8), intactMm: Math.round(intact), runMm });
  }
  return out;
}

export interface SeedProgress {
  step: string;
  progress: number;
}

/** 完整装载 (含照片渲染)。照片以 1.35 px/mm 渲染后存 JPEG。 */
export async function seedDemoData(onProgress: (p: SeedProgress) => void, specIndices = [0, 1, 2]): Promise<void> {
  const allSpecs = TEST_SPECS;
  let done = 0;
  const totalBoxes = specIndices.reduce((s, i) => s + Math.ceil(allSpecs[i].depth / BOX_LENGTH_M), 0);
  for (const si of specIndices) {
    const spec = allSpecs[si];
    onProgress({ step: `生成 ${spec.name} 真值…`, progress: done / totalBoxes });
    const truth = generateBoreholeTruth(spec);
    const recs = buildBoreholeRecords(truth, COLORS[si % COLORS.length]);
    if (await db.listBoreholes().then((l) => l.some((b) => b.id === truth.id))) {
      // 已存在, 跳过
      done += truth.boxes.length;
      continue;
    }
    await db.saveBorehole(recs.borehole);
    const boxRecs: BoxRecord[] = [];
    for (let bi = 0; bi < truth.boxes.length; bi++) {
      const box = truth.boxes[bi];
      onProgress({ step: `渲染 ${spec.name} 箱 ${box.boxNo}/${truth.boxes.length}`, progress: done / totalBoxes });
      const { blob, width, height } = await renderBoxJpeg(truth, box, { ppm: 1.0, seed: box.boxNo * 17 }, makeCanvas, 0.8);
      const photoKey = `${truth.id}-B${box.boxNo}`;
      await db.savePhoto(photoKey, truth.id, blob, width, height);
      const boxRec = recs.boxes[bi];
      boxRec.photoKey = photoKey;
      boxRec.photoWidth = width;
      boxRec.photoHeight = height;
      boxRecs.push(boxRec);
      done++;
      // 每 4 箱让出一次主线程 (节流开销远大于渲染)
      if (bi % 4 === 3) await new Promise((r) => setTimeout(r, 0));
    }
    await db.putMany('boxes', boxRecs);
    await db.putMany('cells', recs.cells);
    await db.putMany('fractures', recs.fractures);
    await db.putMany('litho', recs.litho);
    await db.putMany('survey', recs.survey);
    await db.putMany('rqd', recs.rqd);
    // 存储真值以便精度评估
    await db.saveBlob(`truth:${truth.id}`, new Blob([JSON.stringify(truth)], { type: 'application/json' }));
  }
  onProgress({ step: '完成', progress: 1 });
}

/** 读取真值 (测试用) */
export async function loadTruth(id: string): Promise<BoreholeTruth | null> {
  const rec = await db.blob(`truth:${id}`);
  if (!rec) return null;
  return JSON.parse(await rec.blob.text()) as BoreholeTruth;
}

export { CELLS_PER_BOX };

/** 清空所有钻孔 (重置) */
export async function resetAll() {
  const list = await db.listBoreholes();
  for (const b of list) await db.deleteBorehole(b.id);
}
