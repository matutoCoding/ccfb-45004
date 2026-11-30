/** 全系统共享的数据模型 */

export type CellStatus = 'ok' | 'missing' | 'broken' | 'empty';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Pt {
  x: number;
  y: number;
}
export type Quad = [Pt, Pt, Pt, Pt];

/** 岩芯箱中的一格（一段连续岩芯在照片中的位置） */
export interface CoreCell {
  id: string;
  /** 在该箱内的序号 */
  index: number;
  row: number;
  col: number;
  /** 在照片中的外框（用于裁剪） */
  box: Rect;
  /** 透视校正四边形 */
  quad: Quad | null;
  /** 该格起始深度（沿轴，m） */
  depthStart: number;
  /** 该格结束深度（沿轴，m） */
  depthEnd: number;
  /** 格内实际岩芯段的可见角度范围（度），默认 180 */
  arcDeg: number;
  status: CellStatus;
  /** 置信度 */
  confidence: number;
  /** 质量指标 */
  quality?: { brightness: number; contrast: number; sharpness: number; glare: number };
  /** 人工修正标记 */
  manual?: boolean;
}

/** 一张岩芯箱照片 */
export interface BoxPhoto {
  id: string;
  holeId: string;
  name: string;
  boxNo: number;
  width: number;
  height: number;
  /** 原始图片（存 IndexedDB Blob，这里只存引用 id） */
  imageKey: string;
  /** 缩略图 dataURL（小，可随记录存） */
  thumb?: string;
  cols: number;
  rows: number;
  cells: CoreCell[];
  /** 该箱的深度范围 */
  depthFrom: number;
  depthTo: number;
  /** 拍照时的基准线方位（度） */
  refAzimuth: number;
  /** 相机 roll 校正（弧度） */
  rotation: number;
  createdAt: number;
}

export interface SurveyStation {
  md: number;
  inc: number;
  azi: number;
}

export interface LithoSegment {
  id: string;
  holeId: string;
  top: number;
  bottom: number;
  lithology: string;
  color: string;
  grain: '砾' | '粗砂' | '中砂' | '细砂' | '粉砂' | '泥' | '';
  alteration: '无' | '弱' | '中' | '强';
  /** 人工 RQD（未填则自动计算） */
  rqd?: number;
  note?: string;
}

export type FractureKind = 'open' | 'filled' | 'healed';

export interface FractureRecord {
  id: string;
  holeId: string;
  /** 正弦均值处深度（沿轴，m） */
  depth: number;
  /** 真倾角 */
  dip: number;
  /** 真倾向（度，自北顺时针） */
  dipDir: number;
  /** 拟合振幅（米，展开面上） */
  amplitude: number;
  /** 拟合 RMS（毫米） */
  rms: number;
  /** 参与拟合的点（θ 度, 深度 m） */
  points: { theta: number; depth: number }[];
  kind: FractureKind;
  aperture: number;
  method: 'manual' | 'auto';
  /** 用于换算的孔轴方位/井斜（记录当时使用值） */
  usedInc?: number;
  usedAzi?: number;
  note?: string;
  /** 合成数据真值（仅用于精度校验） */
  truth?: { dip: number; dipDir: number };
}

/** 拼接后的整孔展开图元信息 */
export interface MosaicInfo {
  /** 主键（= holeId，保持一孔一份拼接记录） */
  id: string;
  holeId: string;
  width: number;
  height: number;
  /** 每米对应的像素数 */
  pxPerMeter: number;
  depthFrom: number;
  depthTo: number;
  /** 一条竖直像素覆盖的圆周角（度），整圆周为 360 */
  arcDeg: number;
  /** 岩芯半径 mm */
  radiusMm: number;
  /** 已包含的箱照片 id */
  boxIds: string[];
  /** 各箱在拼接图中的纵向像素范围 */
  segments: { boxId: string; y0: number; y1: number; depthFrom: number; depthTo: number; alignedDepth?: number }[];
  /** 拼接耗时（毫秒） */
  buildMs?: number;
  updatedAt: number;
}

export interface Hole {
  id: string;
  name: string;
  x: number;
  y: number;
  elevation: number;
  /** 孔口方位（度） */
  azimuth: number;
  /** 设计井斜（度） */
  dip: number;
  /** 岩芯直径 mm */
  diameter: number;
  depthFrom: number;
  depthTo: number;
  /** 基准线方位 */
  refAzimuth: number;
  surveys: SurveyStation[];
  litho: LithoSegment[];
  fractures: FractureRecord[];
  /** 每箱覆盖深度 m */
  boxMeters: number;
  createdAt: number;
  note?: string;
}

/** 合成数据集里的真值（不参与计算，仅用于校验） */
export interface HoleTruth {
  holeId: string;
  fractures: { id: string; depth: number; dip: number; dipDir: number; kind: FractureKind }[];
  broken: { top: number; bottom: number }[];
}

export interface ProjectState {
  version: 1;
  holes: Hole[];
  boxes: BoxPhoto[];
  mosaics: MosaicInfo[];
  truths: HoleTruth[];
}

export const LITHOLOGY_PRESETS: { name: string; color: string }[] = [
  { name: '泥岩', color: '#8a7f6d' },
  { name: '粉砂岩', color: '#a99a7c' },
  { name: '细砂岩', color: '#c2b184' },
  { name: '中砂岩', color: '#d3c08d' },
  { name: '粗砂岩', color: '#e0cd96' },
  { name: '砂砾岩', color: '#c9a878' },
  { name: '灰岩', color: '#9fb3b8' },
  { name: '白云岩', color: '#b9c6c9' },
  { name: '花岗岩', color: '#c79d9d' },
  { name: '片麻岩', color: '#a58fa5' },
  { name: '玄武岩', color: '#6f7480' },
  { name: '煤', color: '#3a3a38' },
];

export const GRAIN_SIZES = ['砾', '粗砂', '中砂', '细砂', '粉砂', '泥'] as const;
export const ALTERATION_LEVELS = ['无', '弱', '中', '强'] as const;
