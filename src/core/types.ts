/** 领域数据结构。所有深度 m, 长度 mm, 角度 degree; 图像坐标 px。 */

import type { Attitude, SurveyStation } from './orientation';

export type Id = string;

export interface Borehole {
  id: Id;
  name: string;
  /** 孔口坐标 (任意平面坐标) */
  x: number;
  y: number;
  elevation: number;
  /** 设计孔深 m */
  plannedDepth: number;
  /** 终孔深度 m */
  finalDepth: number;
  /** 孔径 mm */
  diameterMm: number;
  /** 磁偏角 deg (磁北 -> 真北) */
  declination: number;
  /** 定向方式 */
  orientationMethod: 'oriented' | 'unoriented';
  /** 施工日期 */
  date: string;
  note: string;
  color: string;
  createdAt: number;
}

export interface BoxRecord {
  id: Id;
  boreholeId: Id;
  /** 箱号, 从 1 起 */
  boxNo: number;
  /** 起始深度 m (箱内第 1 格顶) */
  startDepth: number;
  lengthM: number;
  rows: number;
  cols: number;
  /** 照片 blob key (IndexedDB photos) */
  photoKey?: string;
  photoWidth?: number;
  photoHeight?: number;
  /** 生成器真值 JSON key (仅测试数据) */
  truthKey?: string;
  imported: boolean;
  /** 质量/识别信息 */
  recognized?: {
    boreholeName?: string;
    boxNoText?: string;
    startDepthText?: number;
    confidence: number;
    source: 'code' | 'ocr' | 'manual';
  };
}

export type CellState = 'core' | 'noground' | 'rubble' | 'gap' | 'recut';

export interface CellRecord {
  id: Id;
  boxId: Id;
  boreholeId: Id;
  /** 格序号 0..5 (row-major, 与箱照片顺序一致) */
  index: number;
  row: number;
  col: number;
  /** 格顶深度 m */
  topDepth: number;
  lengthM: number;
  state: CellState;
  /** 该格照片在箱照片中的四边形 (tl,tr,br,bl, 全图像素坐标) */
  quad?: [number, number][];
  /** 拼接图 x 方向相位偏移 (滚拍起始方位与参照线夹角, deg) */
  rollOffsetDeg: number;
  /** 核心长度占比 (缺芯时 <1) */
  coreFraction: number;
  /** 平均 RQD 贡献片段 (mm) —— 由裂隙/破碎带生成 */
  piecesMm?: number[];
  /** 图像质量指标 */
  quality?: { exposure: number; glare: number; contrast: number };
}

export interface FractureRecord {
  id: Id;
  boreholeId: Id;
  /** 深度 m (迹线中点或层位深度) */
  depth: number;
  /** 展开图正弦拟合系数 (像素): y = a cosθ + b sinθ + c */
  sine: { a: number; b: number; c: number };
  /** 拟合用的点 (拼接图像素: x, y) */
  points: { x: number; y: number }[];
  /** 换算后的产状 (测斜校正后) */
  attitude: Attitude;
  /** 未校正产状 (孔轴铅直假定) */
  rawAttitude?: Attitude;
  /** 视倾角 (沿钻孔倾向投影) */
  apparentDip?: number;
  /** 类型: 构造节理 / 层面 / 破碎带 */
  kind: 'joint' | 'bedding' | 'shear' | 'broken';
  /** 裂隙张开/充填 */
  apertureMm?: number;
  infill?: string;
  /** 拟合残差 RMS (px) */
  rms: number;
  /** 采样权 (Terzaghi) */
  weight: number;
  /** 生成器真值 (仅测试数据) */
  truth?: Attitude;
  method: 'fit' | 'manual' | 'imported';
  createdAt: number;
  note?: string;
}

export type GrainSize = 'clay' | 'silt' | 'sand' | 'gravel' | 'breccia';
export type Alteration = 'none' | 'weak' | 'moderate' | 'strong';
export type RockStrength = 'very_weak' | 'weak' | 'moderate' | 'strong' | 'very_strong';

export interface LithoSegment {
  id: Id;
  boreholeId: Id;
  from: number;
  to: number;
  /** 岩性代码, 如 "γ" 花岗岩, "Sch" 片岩 */
  code: string;
  name: string;
  /** 显示颜色 #rrggbb */
  color: string;
  grain: GrainSize;
  alteration: Alteration;
  strength: RockStrength;
  /** 岩芯采取率 % */
  recovery: number;
  /** 说明 */
  note: string;
}

export interface RqdInterval {
  id?: Id;
  boreholeId?: Id;
  from: number;
  to: number;
  /** RQD % */
  rqd: number;
  /** 回次采取率 % */
  recovery: number;
  /** >100mm 完整段总长 mm */
  intactMm: number;
  runMm: number;
}

export interface SurveyRecord extends SurveyStation {
  boreholeId: Id;
  id: Id;
}

/** 拼接作业状态 */
export interface StitchJob {
  boreholeId: Id;
  ppm: number;
  fromDepth: number;
  toDepth: number;
  status: 'idle' | 'running' | 'done' | 'error';
  progress: number;
  startedAt?: number;
  finishedAt?: number;
  stage: string;
  tiles: number;
  cellsDone: number;
  cellsTotal: number;
  message?: string;
}

export interface TileRecord {
  boreholeId: Id;
  ppm: number;
  /** 像素 y 起点 (整孔坐标) */
  y0: number;
  width: number;
  height: number;
  /** JPEG blob */
  blob: Blob;
  /** 该 tile 覆盖的深度范围 */
  fromDepth: number;
  toDepth: number;
}
