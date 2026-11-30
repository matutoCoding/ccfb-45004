/**
 * 测试数据真值生成器 (纯数据, 不依赖 canvas)。
 * 三个钻孔, 带裂隙组、破碎段、缺芯段与测斜数据。
 * 生成的真值既用于导入展示, 也用于误差评估 (倾角/倾向真值)。
 */

import { CORE_RADIUS_MM, CELL_LENGTH_MM, BOX_LENGTH_M, CELLS_PER_BOX, BOX_COLS } from '../core/config';
import { attitudeToNormal, frameAtDepth, worldToLocal, type Attitude, type SurveyStation } from '../core/orientation';
import { type Vec3, DEG, clamp, norm } from '../core/math';

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rnd: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** 以某方向为中心, 按角度散布 (deg) 产生随机法线 */
function perturbDirection(dir: Vec3, sigmaDeg: number, rnd: () => number): Vec3 {
  const axis = Math.abs(dir[2]) < 0.9 ? norm([0, 0, 1]) : norm([1, 0, 0]);
  // 构造与 dir 垂直的正交基
  const t1 = norm([axis[0] - dir[0] * (axis[0] * dir[0] + axis[1] * dir[1] + axis[2] * dir[2]), axis[1] - dir[1] * (axis[0] * dir[0] + axis[1] * dir[1] + axis[2] * dir[2]), axis[2] - dir[2] * (axis[0] * dir[0] + axis[1] * dir[1] + axis[2] * dir[2])]);
  const t2: Vec3 = [
    dir[1] * t1[2] - dir[2] * t1[1],
    dir[2] * t1[0] - dir[0] * t1[2],
    dir[0] * t1[1] - dir[1] * t1[0],
  ];
  const s1 = gauss(rnd) * sigmaDeg * DEG;
  const s2 = gauss(rnd) * sigmaDeg * DEG;
  return norm([
    dir[0] + t1[0] * s1 + t2[0] * s2,
    dir[1] + t1[1] * s1 + t2[1] * s2,
    dir[2] + t1[2] * s1 + t2[2] * s2,
  ]);
}

export interface TruthFracture {
  id: string;
  depth: number;
  attitude: Attitude;
  kind: 'joint' | 'bedding' | 'shear' | 'broken';
  /** 该裂隙所在的格 (0-based 全局格号) */
  cellIndex: number;
  /** 在照片格坐标系里的正弦 (单位 mm): depth = c + A cosθp + B sinθp, θp 为照片上的圆周角 */
  photoSine: { A: number; B: number; c: number };
  /** 该格照片 rollOffset (deg) */
  cellRollOffsetDeg: number;
  /** 是否因与孔轴近平行而不可测 */
  degenerate: boolean;
  apertureMm: number;
}

export interface TruthCell {
  globalIndex: number;
  boxNo: number;
  indexInBox: number;
  row: number;
  col: number;
  topDepth: number;
  rollOffsetDeg: number;
  /** 缺芯区间 (相对本格, m) */
  gap: [number, number] | null;
  /** 破碎区间 (相对本格, m) */
  rubble: [number, number] | null;
  lithoCode: string;
}

export interface TruthBox {
  boxNo: number;
  startDepth: number;
  cells: TruthCell[];
  /** 光照/色偏参数 (供渲染与质量评估) */
  lighting: {
    glare: { u: number; v: number; rx: number; ry: number; strength: number } | null;
    vignette: number;
    warmth: number;
    exposure: number;
  };
  /** 透视 disturb (归一化图像坐标的 4 角位移) */
  warp: { seed: number; rotateDeg: number; perspective: number };
}

export interface LithoTruth {
  from: number;
  to: number;
  code: string;
  name: string;
  color: string;
  grain: 'clay' | 'silt' | 'sand' | 'gravel' | 'breccia';
  alteration: 'none' | 'weak' | 'moderate' | 'strong';
  strength: 'very_weak' | 'weak' | 'moderate' | 'strong' | 'very_strong';
}

export interface BoreholeTruth {
  id: string;
  name: string;
  depth: number;
  x: number;
  y: number;
  elevation: number;
  stations: SurveyStation[];
  litho: LithoTruth[];
  fractures: TruthFracture[];
  boxes: TruthBox[];
  brokenZones: { from: number; to: number }[];
  lossZones: { from: number; to: number }[];
}

const LITHO_LIB: Record<string, Omit<LithoTruth, 'from' | 'to'>> = {
  gr: { code: 'γ', name: '黑云母花岗岩', color: '#b9a99a', grain: 'gravel', alteration: 'none', strength: 'strong' },
  gd: { code: 'γδ', name: '花岗闪长岩', color: '#a8a399', grain: 'gravel', alteration: 'weak', strength: 'strong' },
  sch: { code: 'Sch', name: '绿泥片岩', color: '#6d7d74', grain: 'silt', alteration: 'moderate', strength: 'weak' },
  phy: { code: 'Phy', name: '千枚岩', color: '#7d7466', grain: 'clay', alteration: 'weak', strength: 'very_weak' },
  sk: { code: 'Sk', name: '矽卡岩', color: '#8f8a6b', grain: 'gravel', alteration: 'strong', strength: 'moderate' },
  qv: { code: 'Qv', name: '石英脉', color: '#d9d6cd', grain: 'gravel', alteration: 'none', strength: 'very_strong' },
  br: { code: 'Br', name: '构造角砾岩', color: '#7c6f63', grain: 'breccia', alteration: 'strong', strength: 'very_weak' },
  dk: { code: 'Dk', name: '闪长岩', color: '#8b8d88', grain: 'sand', alteration: 'none', strength: 'very_strong' },
};

export interface BoreholeSpec {
  id: string;
  name: string;
  depth: number;
  x: number;
  y: number;
  elevation: number;
  seed: number;
  /** 孔口倾角 -> 终孔倾角 */
  dipFrom: number;
  dipTo: number;
  azFrom: number;
  azTo: number;
  /** 主导岩性序列 (代码, 段长范围 m) */
  sequence: [string, number, number][];
  /** 裂隙密度 (条/m) 基准 */
  jointDensity: number;
  bedding: boolean;
  /** 破碎带数量 */
  brokenZones: number;
  /** 缺芯段数量 */
  lossCount: number;
  jointSets: { dip: number; dipDir: number; sigma: number; weight: number }[];
  beddingSet: { dip: number; dipDir: number; sigma: number };
  fractureDipCap: number;
}

function buildStations(spec: BoreholeSpec, rnd: () => number): SurveyStation[] {
  const stations: SurveyStation[] = [];
  const step = 30;
  for (let d = 0; d <= spec.depth + step; d += step) {
    const t = clamp(d / spec.depth, 0, 1);
    // 井斜随深度非线性增大 (狗腿), 加小扰动
    const dip = spec.dipFrom + (spec.dipTo - spec.dipFrom) * Math.pow(t, 1.35) + gauss(rnd) * 0.25;
    const az = spec.azFrom + (spec.azTo - spec.azFrom) * t + gauss(rnd) * 0.6;
    // 顶部定向母线的方位: 沿孔呈缓慢漂移, 模拟定向记录
    const topAz = ((spec.azFrom + 180 + Math.sin(t * 3.1 + spec.seed) * 9 + gauss(rnd) * 1.2) % 360 + 360) % 360;
    stations.push({
      depth: Math.min(d, spec.depth),
      dip: clamp(dip, 0, 90),
      azimuth: ((az % 360) + 360) % 360,
      topAzimuth: topAz,
    });
  }
  return stations;
}

export function generateBoreholeTruth(spec: BoreholeSpec): BoreholeTruth {
  const rnd = mulberry32(spec.seed);

  // ---- 岩性 ----
  const litho: LithoTruth[] = [];
  let d = 0;
  let seqIdx = 0;
  // 按顺序轮换岩性 (保证多样性), 每段长度在给定范围内随机
  while (d < spec.depth) {
    // 偶尔跳过一个单元制造不规则
    if (rnd() < 0.18 && spec.sequence.length > 1) seqIdx = (seqIdx + 1) % spec.sequence.length;
    const pick = spec.sequence[seqIdx % spec.sequence.length];
    seqIdx++;
    const [code, minL, maxL] = pick;
    const l = Math.min(spec.depth - d, minL + rnd() * (maxL - minL));
    const base = LITHO_LIB[code] ?? LITHO_LIB.gr;
    litho.push({ ...base, from: d, to: d + l });
    d += l;
  }
  // 少量石英脉
  for (let i = 0; i < Math.round(spec.depth / 45); i++) {
    const from = rnd() * spec.depth;
    const len = 0.2 + rnd() * 1.2;
    litho.push({ ...LITHO_LIB.qv, from, to: Math.min(spec.depth, from + len) });
  }

  const stations = buildStations(spec, rnd);

  // ---- 破碎带 / 缺芯段 ----
  const brokenZones: { from: number; to: number }[] = [];
  for (let i = 0; i < spec.brokenZones; i++) {
    const from = 12 + rnd() * (spec.depth - 60);
    const len = 3 + rnd() * 9;
    brokenZones.push({ from, to: from + len });
  }
  brokenZones.sort((a, b) => a.from - b.from);
  const lossZones: { from: number; to: number }[] = [];
  for (let i = 0; i < spec.lossCount; i++) {
    const from = 8 + rnd() * (spec.depth - 30);
    const len = 0.6 + rnd() * 2.2;
    lossZones.push({ from, to: from + len });
  }
  lossZones.sort((a, b) => a.from - b.from);

  const inZone = (z: { from: number; to: number }[], x: number) => z.some((q) => x >= q.from && x <= q.to);

  // ---- 裂隙 ----
  const fractures: TruthFracture[] = [];
  const beddingDir = attitudeToNormal({ dip: spec.beddingSet.dip, dipDir: spec.beddingSet.dipDir });
  const setDirs = spec.jointSets.map((s) => ({ ...s, n: attitudeToNormal({ dip: s.dip, dipDir: s.dipDir }) }));
  let fr = 0;
  const stepM = 0.1;
  for (let depth = 1; depth < spec.depth - 1; depth += stepM) {
    if (inZone(lossZones, depth)) continue;
    const broken = inZone(brokenZones, depth);
    const lith = litho.find((l) => depth >= l.from && depth < l.to);
    let rate = spec.jointDensity;
    if (lith?.code === 'Sch' || lith?.code === 'Br') rate *= 2.1;
    if (lith?.code === 'γ' || lith?.code === 'γδ' || lith?.code === 'Dk') rate *= 0.55;
    if (broken) rate *= 4;
    if (rnd() > rate * stepM) continue;

    // 选择裂隙组
    let n: Vec3;
    let kind: TruthFracture['kind'] = 'joint';
    const r = rnd();
    if (broken && r < 0.55) {
      n = perturbDirection(spec.bedding ? beddingDir : setDirs[0].n, 16, rnd);
      kind = 'broken';
    } else if (spec.bedding && r < 0.3) {
      n = perturbDirection(beddingDir, spec.beddingSet.sigma, rnd);
      kind = 'bedding';
    } else {
      const acc = [];
      let total = 0;
      for (const s of setDirs) {
        total += s.weight;
        acc.push({ n: s.n, sigma: s.sigma, w: total });
      }
      const pick = rnd() * total;
      const s = acc.find((a) => pick <= a.w) ?? acc[acc.length - 1];
      n = perturbDirection(s.n, s.sigma, rnd);
      kind = 'joint';
    }

    // 倾角上限 (避免与孔轴近平行导致迹线不可测)
    const axis = frameAtDepth(stations, depth).u;
    const nu = Math.abs(n[0] * axis[0] + n[1] * axis[1] + n[2] * axis[2]);
    if (nu < 0.16) {
      // 拉回: 朝孔轴法向混合
      const blend = 0.16 / Math.max(1e-6, nu);
      n = norm([
        n[0] + (axis[0] * Math.sign(nu || 1)) * blend * 0.6,
        n[1] + (axis[1] * Math.sign(nu || 1)) * blend * 0.6,
        n[2] + (axis[2] * Math.sign(nu || 1)) * blend * 0.6,
      ]);
    }
    const nu2 = Math.abs(n[0] * axis[0] + n[1] * axis[1] + n[2] * axis[2]);
    if (nu2 < 0.12) continue;

    const att = normalToAttitudeFromVec(n, spec.fractureDipCap);
    const cellIdx = Math.floor(depth / (CELL_LENGTH_MM / 1000));
    fractures.push({
      id: `${spec.id}-F${++fr}`,
      depth,
      attitude: att,
      kind,
      cellIndex: cellIdx,
      photoSine: { A: 0, B: 0, c: 0 },
      cellRollOffsetDeg: 0,
      degenerate: nu2 < 0.22,
      apertureMm: 0.3 + rnd() * 2.6,
    });
    depth += 0.25 + rnd() * 0.9; // 避免过密
  }

  // ---- 箱 / 格 ----
  const nBoxes = Math.ceil(spec.depth / BOX_LENGTH_M);
  const boxes: TruthBox[] = [];
  for (let b = 0; b < nBoxes; b++) {
    const startDepth = b * BOX_LENGTH_M;
    const cells: TruthCell[] = [];
    for (let i = 0; i < CELLS_PER_BOX; i++) {
      const row = Math.floor(i / BOX_COLS);
      const col = i % BOX_COLS;
      const top = startDepth + i * (CELL_LENGTH_MM / 1000);
      // 滚拍相位: 大部分为 0, 少数格有意旋转以验证处理
      const roll = rnd() < 0.35 ? Math.round(rnd() * 3) * 90 : 0;
      const gapHit = lossZones.find((z) => z.to > top && z.from < top + 1);
      const rub = brokenZones.find((z) => z.to > top && z.from < top + 1);
      const lith = litho.find((l) => top + 0.5 >= l.from && top + 0.5 < l.to) ?? litho[0];
      cells.push({
        globalIndex: b * CELLS_PER_BOX + i,
        boxNo: b + 1,
        indexInBox: i,
        row,
        col,
        topDepth: top,
        rollOffsetDeg: roll,
        gap: gapHit ? [Math.max(0, gapHit.from - top), Math.min(1, gapHit.to - top)] : null,
        rubble: rub ? [Math.max(0, rub.from - top), Math.min(1, rub.to - top)] : null,
        lithoCode: lith.code,
      });
    }
    boxes.push({
      boxNo: b + 1,
      startDepth,
      cells,
      lighting: {
        glare:
          rnd() < 0.35
            ? { u: 0.2 + rnd() * 0.6, v: 0.25 + rnd() * 0.5, rx: 0.05 + rnd() * 0.09, ry: 0.03 + rnd() * 0.05, strength: 0.35 + rnd() * 0.35 }
            : null,
        vignette: 0.1 + rnd() * 0.22,
        warmth: (rnd() - 0.5) * 0.16,
        exposure: 0.9 + rnd() * 0.22,
      },
      warp: { seed: Math.floor(rnd() * 1e9), rotateDeg: (rnd() - 0.5) * 2.6, perspective: 0.004 + rnd() * 0.014 },
    });
  }

  // ---- 填充裂隙的格内正弦 (照片坐标) ----
  const byCell = new Map<number, TruthFracture[]>();
  for (const f of fractures) {
    if (!byCell.has(f.cellIndex)) byCell.set(f.cellIndex, []);
    byCell.get(f.cellIndex)!.push(f);
  }
  for (const box of boxes) {
    for (const cell of box.cells) {
      const list = byCell.get(cell.globalIndex) ?? [];
      const frame = frameAtDepth(stations, cell.topDepth + 0.5);
      const phi = cell.rollOffsetDeg * DEG;
      const c0 = Math.cos(phi);
      const s0 = Math.sin(phi);
      for (const f of list) {
        f.cellRollOffsetDeg = cell.rollOffsetDeg;
        const nl = worldToLocal(attitudeToNormal(f.attitude), frame);
        const nu = nl[2];
        if (Math.abs(nu) < 1e-3) {
          f.photoSine = { A: 0, B: 0, c: f.depth * 1000 };
          continue;
        }
        const A = (-CORE_RADIUS_MM * nl[0]) / nu;
        const B = (-CORE_RADIUS_MM * nl[1]) / nu;
        f.photoSine = {
          A: A * c0 + B * s0,
          B: B * c0 - A * s0,
          c: (f.depth - cell.topDepth) * 1000,
        };
      }
    }
  }

  return {
    id: spec.id,
    name: spec.name,
    depth: spec.depth,
    x: spec.x,
    y: spec.y,
    elevation: spec.elevation,
    stations,
    litho,
    fractures,
    boxes,
    brokenZones,
    lossZones,
  };
}

function normalToAttitudeFromVec(n: Vec3, dipCap: number): Attitude {
  let v = norm(n);
  if (v[2] < 0) v = [-v[0], -v[1], -v[2]];
  const horiz = Math.hypot(v[0], v[1]);
  const dip = (Math.atan2(horiz, Math.abs(v[2])) / DEG);
  const dipDir = horiz < 1e-9 ? 0 : ((Math.atan2(v[0], v[1]) / DEG) % 360 + 360) % 360;
  return { dip: Math.min(dip, dipCap), dipDir };
}

export const TEST_SPECS: BoreholeSpec[] = [
  {
    id: 'bh-zk01',
    name: 'ZK-01',
    depth: 180,
    x: 528140,
    y: 3217650,
    elevation: 1284.6,
    seed: 20240117,
    dipFrom: 88,
    dipTo: 84,
    azFrom: 205,
    azTo: 212,
    sequence: [
      ['gr', 20, 45],
      ['sch', 6, 16],
      ['gr', 10, 30],
    ],
    jointDensity: 1.1,
    bedding: true,
    brokenZones: 2,
    lossCount: 3,
    jointSets: [
      { dip: 76, dipDir: 42, sigma: 9, weight: 1 },
      { dip: 68, dipDir: 285, sigma: 11, weight: 0.8 },
    ],
    beddingSet: { dip: 32, dipDir: 118, sigma: 7 },
    fractureDipCap: 84,
  },
  {
    id: 'bh-zk02',
    name: 'ZK-02',
    depth: 500,
    x: 528402,
    y: 3217912,
    elevation: 1291.2,
    seed: 771103,
    dipFrom: 72,
    dipTo: 63,
    azFrom: 118,
    azTo: 126,
    sequence: [
      ['gd', 18, 40],
      ['sch', 5, 14],
      ['gd', 12, 28],
      ['sk', 4, 11],
      ['dk', 8, 20],
    ],
    jointDensity: 1.35,
    bedding: false,
    brokenZones: 4,
    lossCount: 6,
    jointSets: [
      { dip: 62, dipDir: 75, sigma: 10, weight: 1 },
      { dip: 55, dipDir: 240, sigma: 8, weight: 0.9 },
      { dip: 80, dipDir: 155, sigma: 7, weight: 0.5 },
    ],
    beddingSet: { dip: 40, dipDir: 210, sigma: 9 },
    fractureDipCap: 86,
  },
  {
    id: 'bh-zk03',
    name: 'ZK-03',
    depth: 300,
    x: 528690,
    y: 3218205,
    elevation: 1302.8,
    seed: 45012,
    dipFrom: 61,
    dipTo: 52,
    azFrom: 305,
    azTo: 297,
    sequence: [
      ['sch', 4, 12],
      ['phy', 5, 15],
      ['br', 2, 6],
      ['sch', 8, 20],
      ['sk', 5, 12],
    ],
    jointDensity: 2.2,
    bedding: true,
    brokenZones: 5,
    lossCount: 4,
    jointSets: [
      { dip: 48, dipDir: 15, sigma: 12, weight: 1 },
      { dip: 66, dipDir: 190, sigma: 14, weight: 0.7 },
    ],
    beddingSet: { dip: 52, dipDir: 310, sigma: 10 },
    fractureDipCap: 86,
  },
];
