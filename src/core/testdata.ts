/**
 * 三个钻孔的合成测试数据（含精确真值）。
 * 全部由确定性种子驱动，浏览器端与 Node 端生成结果一致。
 */
import { RGB } from './generator';

export interface TruthHoleSpec {
  id: string;
  name: string;
  x: number;
  y: number;
  elevation: number;
  diameter: number;
  refAzimuth: number;
  depthFrom: number;
  depthTo: number;
  /** 井斜：深度 → 井斜角/方位，线性插值 */
  surveys: { md: number; inc: number; azi: number }[];
  /** 每箱深度 */
  boxMeters: number;
  cols: number;
  rows: number;
  seed: number;
}

export const DEMO_HOLES: TruthHoleSpec[] = [
  {
    id: 'ZK1201',
    name: 'ZK1201',
    x: 500,
    y: 1200,
    elevation: 280,
    diameter: 60,
    refAzimuth: 0,
    depthFrom: 0,
    depthTo: 150,
    surveys: [
      { md: 0, inc: 0, azi: 0 },
      { md: 75, inc: 3.5, azi: 38 },
      { md: 150, inc: 6.2, azi: 62 },
    ],
    boxMeters: 3,
    cols: 3,
    rows: 2,
    seed: 20240112,
  },
  {
    id: 'ZK1202',
    name: 'ZK1202',
    x: 760,
    y: 1390,
    elevation: 262,
    diameter: 60,
    refAzimuth: 120,
    depthFrom: 0,
    depthTo: 210,
    surveys: [
      { md: 0, inc: 0, azi: 0 },
      { md: 105, inc: 8.1, azi: 145 },
      { md: 210, inc: 14.5, azi: 172 },
    ],
    boxMeters: 3,
    cols: 3,
    rows: 2,
    seed: 555111,
  },
  {
    id: 'ZK1301',
    name: 'ZK1301',
    x: 980,
    y: 980,
    elevation: 316,
    diameter: 60,
    refAzimuth: 250,
    depthFrom: 0,
    depthTo: 500,
    surveys: [
      { md: 0, inc: 0, azi: 0 },
      { md: 150, inc: 2.0, azi: 20 },
      { md: 300, inc: 4.4, azi: 55 },
      { md: 500, inc: 7.8, azi: 96 },
    ],
    boxMeters: 3,
    cols: 3,
    rows: 2,
    seed: 90210,
  },
];

/** 岩性序列（按比例随机切分深度） */
const LITHO_POOL: { name: string; color: RGB; lithoColor: string }[] = [
  { name: '泥岩', color: [121, 106, 84], lithoColor: '#8a7f6d' },
  { name: '粉砂岩', color: [150, 132, 100], lithoColor: '#a99a7c' },
  { name: '细砂岩', color: [176, 156, 108], lithoColor: '#c2b184' },
  { name: '中砂岩', color: [190, 172, 118], lithoColor: '#d3c08d' },
  { name: '粗砂岩', color: [204, 184, 128], lithoColor: '#e0cd96' },
  { name: '灰岩', color: [130, 142, 144], lithoColor: '#9fb3b8' },
  { name: '砂砾岩', color: [168, 140, 96], lithoColor: '#c9a878' },
  { name: '白云岩', color: [149, 158, 158], lithoColor: '#b9c6c9' },
];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GeneratedTruth {
  hole: TruthHoleSpec;
  bands: { top: number; bottom: number; name: string; color: RGB }[];
  fractures: { id: string; depth: number; dip: number; dipDir: number; kind: 'open' | 'filled' | 'healed'; aperture: number; roughness: number }[];
  broken: { top: number; bottom: number; severity: number }[];
  litho: { top: number; bottom: number; name: string; color: string }[];
}

export function generateTruth(cls: TruthHoleSpec): GeneratedTruth {
  const rnd = mulberry32(cls.seed);
  const bands: GeneratedTruth['bands'] = [];
  const litho: GeneratedTruth['litho'] = [];
  let d = cls.depthFrom;
  let poolIdx = Math.floor(rnd() * LITHO_POOL.length);
  while (d < cls.depthTo - 0.1) {
    const len = Math.min(cls.depthTo - d, 3 + rnd() * 22);
    const p = LITHO_POOL[poolIdx % LITHO_POOL.length];
    const shade = 0.94 + rnd() * 0.12;
    bands.push({
      top: +d.toFixed(3),
      bottom: +(d + len).toFixed(3),
      name: p.name,
      color: [p.color[0] * shade, p.color[1] * shade, p.color[2] * shade],
    });
    litho.push({ top: +d.toFixed(3), bottom: +(d + len).toFixed(3), name: p.name, color: p.lithoColor });
    d += len;
    if (rnd() < 0.35) poolIdx++;
  }

  // 裂隙：每 4~9 m 一条，倾角以 30~75° 为主，偶见近直立/缓倾
  const fractures: GeneratedTruth['fractures'] = [];
  let fd = 1.5 + rnd() * 3;
  let n = 0;
  while (fd < cls.depthTo - 1) {
    const dip = 18 + rnd() * 62; // 18..80
    const dipDir = rnd() * 360;
    const r = rnd();
    const kind = r < 0.5 ? 'open' : r < 0.82 ? 'filled' : 'healed';
    fractures.push({
      id: `${cls.id}-F${String(++n).padStart(3, '0')}`,
      depth: +fd.toFixed(3),
      dip: +dip.toFixed(2),
      dipDir: +dipDir.toFixed(2),
      kind,
      aperture: +(0.8 + rnd() * 3.2).toFixed(2),
      roughness: +(0.15 + rnd() * 0.5).toFixed(2),
    });
    fd += 4 + rnd() * 5.5;
  }

  // 破碎段
  const broken: GeneratedTruth['broken'] = [];
  let bd = cls.depthFrom + 8 + rnd() * 30;
  while (bd < cls.depthTo - 5) {
    const len = 0.5 + rnd() * 2.2;
    broken.push({ top: +bd.toFixed(3), bottom: +(bd + len).toFixed(3), severity: +(0.35 + rnd() * 0.6).toFixed(2) });
    bd += 12 + rnd() * 40;
  }

  return { hole: cls, bands, fractures, broken, litho };
}
