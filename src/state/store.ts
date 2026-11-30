/**
 * 应用状态（轻量 store，无外部依赖）。
 * 演示数据在首次运行时确定性地生成并写入 IndexedDB；条带按其来源箱的种子懒加载。
 */
import { Hole, BoxPhoto, FractureRecord, MosaicInfo, LithoSegment, HoleTruth, SurveyStation } from '../model/types';
import { Strip } from '../core/strip';
import { DEMO_HOLES, generateTruth, TruthHoleSpec } from '../core/testdata';
import { generateCoreTexture, DEFAULT_PHOTO_SPEC, PhotoSpec } from '../core/generator';
import { makeHoleFrame } from '../core/orientation';
import { idbPut, idbPutMany, idbGetAll, idbDelete, idbClear, openDB, STORES } from '../db/idb';
import { axisFromSurvey } from '../core/dataset';

export interface AppState {
  ready: boolean;
  holes: Hole[];
  boxes: BoxPhoto[];
  mosaics: MosaicInfo[];
  truths: HoleTruth[];
  activeHoleId: string | null;
  /** 当前孔的条带（懒加载缓存） */
  stripCache: Record<string, Strip[]>;
  busy: string | null;
  log: { t: number; msg: string; level: 'info' | 'warn' | 'error' }[];
  /** 全局基准 px/m */
  pxPerMeter: number;
}

export const STRIP_WIDTH = 256;
export const STRIP_HEIGHT_PER_M = 600; // 条带纵向分辨率：600 px/m = 0.6 px/mm

type Listener = (s: AppState) => void;

class Store {
  state: AppState = {
    ready: false,
    holes: [],
    boxes: [],
    mosaics: [],
    truths: [],
    activeHoleId: null,
    stripCache: {},
    busy: null,
    log: [],
    pxPerMeter: 240,
  };
  listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l(this.state);
  }
  log(msg: string, level: 'info' | 'warn' | 'error' = 'info') {
    this.set({ log: [...this.state.log.slice(-199), { t: Date.now(), msg, level }] });
  }

  async init() {
    await openDB();
    let holes = await idbGetAll<Hole>(STORES.holes);
    let boxes = await idbGetAll<BoxPhoto>(STORES.boxes);
    if (holes.length === 0) {
      await this.seedDemo();
      holes = await idbGetAll<Hole>(STORES.holes);
      boxes = await idbGetAll<BoxPhoto>(STORES.boxes);
    }
    const mosaics = await idbGetAll<MosaicInfo>(STORES.mosaics);
    holes.sort((a, b) => a.name.localeCompare(b.name));
    boxes.sort((a, b) => a.holeId.localeCompare(b.holeId) || a.boxNo - b.boxNo);
    const truths = buildTruths(holes);
    this.set({
      ready: true,
      holes,
      boxes,
      mosaics,
      truths,
      activeHoleId: holes[0]?.id ?? null,
    });
  }

  /** 生成演示数据：只存元数据与真值；条带按需从种子重建 */
  async seedDemo() {
    this.log('正在生成演示数据（三个钻孔）…');
    const holes: Hole[] = [];
    const boxes: BoxPhoto[] = [];
    const truths: HoleTruth[] = [];
    for (const cls of DEMO_HOLES) {
      const tr = generateTruth(cls);
      const nBoxes = Math.ceil((cls.depthTo - cls.depthFrom) / cls.boxMeters);
      const holeBoxes: BoxPhoto[] = [];
      for (let b = 0; b < nBoxes; b++) {
        const depthFrom = cls.depthFrom + b * cls.boxMeters;
        const depthTo = Math.min(cls.depthTo, depthFrom + cls.boxMeters);
        const perCell = (depthTo - depthFrom) / (cls.cols * cls.rows);
        const boxId = `B-${cls.id}-${String(b + 1).padStart(3, '0')}`;
        const cells = [];
        let idx = 0;
        for (let r = 0; r < cls.rows; r++) {
          for (let c = 0; c < cls.cols; c++) {
            const d0 = depthFrom + idx * perCell;
            const d1 = Math.min(depthTo, d0 + perCell);
            cells.push({
              id: `C-${boxId}-${idx}`,
              index: idx,
              row: r,
              col: c,
              box: { x: 0, y: 0, w: 0, h: 0 },
              quad: null,
              depthStart: d0,
              depthEnd: d1,
              arcDeg: 180,
              status: 'ok' as const,
              confidence: 1,
            });
            idx++;
          }
        }
        holeBoxes.push({
          id: boxId,
          holeId: cls.id,
          name: `${cls.name} 第 ${b + 1} 箱`,
          boxNo: b + 1,
          width: 1600,
          height: 1200,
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
      }
      const litho: LithoSegment[] = tr.litho.map((l, i) => ({
        id: `${cls.id}-L${i}`,
        holeId: cls.id,
        top: l.top,
        bottom: l.bottom,
        lithology: l.name,
        color: l.color,
        grain: grainOf(l.name),
        alteration: '无',
      }));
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
        surveys: cls.surveys.map((s) => ({ ...s })),
        litho,
        fractures,
        boxMeters: cls.boxMeters,
        createdAt: Date.now(),
        note: '合成演示钻孔',
      });
      boxes.push(...holeBoxes);
      truths.push({
        holeId: cls.id,
        fractures: tr.fractures.map((f) => ({ id: f.id, depth: f.depth, dip: f.dip, dipDir: f.dipDir, kind: f.kind })),
        broken: tr.broken.map((b) => ({ top: b.top, bottom: b.bottom })),
      });
    }
    await idbPutMany(STORES.holes, holes);
    await idbPutMany(STORES.boxes, boxes);
    this.log(`演示数据就绪：${holes.length} 个钻孔，${boxes.length} 箱`);
  }

  /** 取某孔的条带（按箱确定性重建，缓存到内存） */
  async getStrips(holeId: string): Promise<Strip[]> {
    const cached = this.state.stripCache[holeId];
    if (cached) return cached;
    const hole = this.state.holes.find((h) => h.id === holeId);
    if (!hole) return [];
    const cls = DEMO_HOLES.find((c) => c.id === holeId);
    if (!cls) return [];
    const tr = generateTruth(cls);
    const frame = makeHoleFrame(axisFromSurvey(cls.surveys, (cls.depthFrom + cls.depthTo) / 2), cls.refAzimuth);
    const boxes = this.state.boxes.filter((b) => b.holeId === holeId);
    const strips: Strip[] = [];
    for (const box of boxes) {
      const texHeight = Math.max(8, Math.round((box.depthTo - box.depthFrom) * STRIP_HEIGHT_PER_M));
      const tex = generateCoreTexture({
        width: STRIP_WIDTH,
        height: texHeight,
        startMm: box.depthFrom * 1000,
        mmPerPixel: ((box.depthTo - box.depthFrom) * 1000) / texHeight,
        radiusMm: hole.diameter / 2,
        arcDeg: 180,
        bands: tr.bands,
        fractures: tr.fractures,
        broken: tr.broken,
        frame,
        seed: cls.seed * 7919 + 3, // 全孔统一：相邻箱天然连续，不产生接缝色跳
      });
      for (const cell of box.cells) {
        const y0 = Math.max(0, Math.round(((cell.depthStart - box.depthFrom) * 1000) / tex.mmPerPixel));
        const y1 = Math.min(tex.height, Math.round(((cell.depthEnd - box.depthFrom) * 1000) / tex.mmPerPixel));
        const hh = Math.max(1, y1 - y0);
        const data = new Uint8ClampedArray(STRIP_WIDTH * hh * 4);
        data.set(tex.data.subarray(y0 * STRIP_WIDTH * 4, (y0 + hh) * STRIP_WIDTH * 4));
        strips.push({
          cellId: cell.id,
          depthStart: cell.depthStart,
          depthEnd: cell.depthEnd,
          arcDeg: 180,
          arcOffset: 0,
          data,
          width: STRIP_WIDTH,
          height: hh,
          mPerPixel: (cell.depthEnd - cell.depthStart) / hh,
        });
      }
    }
    strips.sort((a, b) => a.depthStart - b.depthStart);
    this.set({ stripCache: { ...this.state.stripCache, [holeId]: strips } });
    return strips;
  }

  /** 渲染某箱的"照片"（按需生成，用于岩芯箱页面） */
  async getBoxPhoto(box: BoxPhoto): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
    const cls = DEMO_HOLES.find((c) => c.id === box.holeId);
    if (!cls) throw new Error('未知钻孔');
    const tr = generateTruth(cls);
    const frame = makeHoleFrame(axisFromSurvey(cls.surveys, (cls.depthFrom + cls.depthTo) / 2), cls.refAzimuth);
    const texHeight = Math.max(8, Math.round((box.depthTo - box.depthFrom) * 400));
    const tex = generateCoreTexture({
      width: 320,
      height: texHeight,
      startMm: box.depthFrom * 1000,
      mmPerPixel: ((box.depthTo - box.depthFrom) * 1000) / texHeight,
      radiusMm: cls.diameter / 2,
      arcDeg: 180,
      bands: tr.bands,
      fractures: tr.fractures,
      broken: tr.broken,
      frame,
      seed: cls.seed * 7919 + 3,
    });
    const spec: PhotoSpec = { ...DEFAULT_PHOTO_SPEC, width: 1600, height: 1200, supersample: 1 };
    const { renderCoreBoxPhoto } = await import('../core/generator');
    const photo = renderCoreBoxPhoto(tex, box.depthFrom * 1000, box.depthFrom * 1000, spec, {
      holeName: cls.name,
      boxNo: box.boxNo,
    });
    return { data: photo.data, width: photo.width, height: photo.height };
  }

  async updateHole(holeId: string, patch: Partial<Hole>) {
    const holes = this.state.holes.map((h) => (h.id === holeId ? { ...h, ...patch } : h));
    const hole = holes.find((h) => h.id === holeId)!;
    await idbPut(STORES.holes, hole);
    this.set({ holes });
  }

  async saveFracture(holeId: string, fr: FractureRecord) {
    const hole = this.state.holes.find((h) => h.id === holeId);
    if (!hole) return;
    const exists = hole.fractures.some((f) => f.id === fr.id);
    const fractures = exists ? hole.fractures.map((f) => (f.id === fr.id ? fr : f)) : [...hole.fractures, fr];
    await this.updateHole(holeId, { fractures });
  }

  async deleteFracture(holeId: string, id: string) {
    const hole = this.state.holes.find((h) => h.id === holeId);
    if (!hole) return;
    await this.updateHole(holeId, { fractures: hole.fractures.filter((f) => f.id !== id) });
  }

  async saveSurvey(holeId: string, surveys: SurveyStation[]) {
    await this.updateHole(holeId, { surveys });
  }

  async saveMosaic(info: MosaicInfo) {
    const rest = this.state.mosaics.filter((m) => m.holeId !== info.holeId);
    await idbPut(STORES.mosaics, info);
    this.set({ mosaics: [...rest, info] });
  }

  async resetAll() {
    for (const s of Object.values(STORES)) await idbClear(s);
    this.set({ stripCache: {}, holes: [], boxes: [], mosaics: [], truths: [], activeHoleId: null });
    await this.seedDemo();
    await this.init();
  }

  async deleteHole(holeId: string) {
    await idbDelete(STORES.holes, holeId);
    for (const b of this.state.boxes.filter((x) => x.holeId === holeId)) await idbDelete(STORES.boxes, b.id);
    this.set({
      holes: this.state.holes.filter((h) => h.id !== holeId),
      boxes: this.state.boxes.filter((b) => b.holeId !== holeId),
      activeHoleId: this.state.activeHoleId === holeId ? this.state.holes.find((h) => h.id !== holeId)?.id ?? null : this.state.activeHoleId,
    });
  }
}

function grainOf(name: string): LithoSegment['grain'] {
  if (name.includes('泥')) return '泥';
  if (name.includes('粉')) return '粉砂';
  if (name.includes('细')) return '细砂';
  if (name.includes('中')) return '中砂';
  if (name.includes('粗')) return '粗砂';
  if (name.includes('砾')) return '砾';
  return '';
}

function buildTruths(holes: Hole[]): HoleTruth[] {
  return DEMO_HOLES.filter((c) => holes.some((h) => h.id === c.id)).map((cls) => {
    const tr = generateTruth(cls);
    return {
      holeId: cls.id,
      fractures: tr.fractures.map((f) => ({ id: f.id, depth: f.depth, dip: f.dip, dipDir: f.dipDir, kind: f.kind })),
      broken: tr.broken.map((b) => ({ top: b.top, bottom: b.bottom })),
    };
  });
}

export const store = new Store();
export type { TruthHoleSpec };
