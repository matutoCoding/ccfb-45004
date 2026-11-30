/**
 * CoreLog 全局常量与物理参数。
 * 所有长度单位默认 mm,深度单位 m,角度单位 degree,内部计算使用 rad。
 * 坐标约定见 docs/CONVENTIONS.md。
 */

/** 岩芯直径 (HQ 绳索取芯, 63.5 mm) */
export const CORE_DIAMETER_MM = 63.5;
export const CORE_RADIUS_MM = CORE_DIAMETER_MM / 2;
/** 展开带宽度 = 整周长 (360° 滚拍展开) */
export const CORE_CIRC_MM = Math.PI * CORE_DIAMETER_MM;

/** 单格岩芯长度 */
export const CELL_LENGTH_MM = 1000;
export const CELL_LENGTH_M = CELL_LENGTH_MM / 1000;

/** 岩芯箱: 2 行 × 3 列, 每箱 6 m */
export const BOX_ROWS = 2;
export const BOX_COLS = 3;
export const CELLS_PER_BOX = BOX_ROWS * BOX_COLS;
export const BOX_LENGTH_M = CELLS_PER_BOX * CELL_LENGTH_M;

/** 合成照片渲染分辨率 (px per mm) */
export const RENDER_PX_PER_MM = 1.35;
/** 分析/拼接采样分辨率 (px per mm) */
export const ANALYSIS_PPM = 1.0;

/** 平铺岩芯箱版面 (mm) —— 生成器与检测器的物理参照 */
export const LAYOUT = {
  margin: 24,
  headerH: 56,
  headerGap: 16,
  gutter: 24,
  rulerGap: 12,
  rulerH: 22,
  cellLenMm: CELL_LENGTH_MM,
  cellWidthMm: CORE_CIRC_MM,
  rows: BOX_ROWS,
  cols: BOX_COLS,
} as const;

export const LAYOUT_W_MM =
  LAYOUT.margin * 2 + LAYOUT.cols * LAYOUT.cellLenMm + (LAYOUT.cols - 1) * LAYOUT.gutter;
export const LAYOUT_CORE_TOP_MM = LAYOUT.headerH + LAYOUT.headerGap;
export const LAYOUT_CORE_BOTTOM_MM =
  LAYOUT_CORE_TOP_MM + LAYOUT.rows * LAYOUT.cellWidthMm + (LAYOUT.rows - 1) * LAYOUT.gutter;
export const LAYOUT_H_MM =
  LAYOUT_CORE_BOTTOM_MM + LAYOUT.rulerGap + LAYOUT.rulerH + LAYOUT.margin;

/** 框线深色边框宽度 (mm) */
export const FRAME_BORDER_MM = 4;

/** 深度分辨率/显示参数 */
export const STRIP_MM_PER_PX_DEFAULT = 2.0; // 0.5 px/mm
export const ANALYSIS_PX_PER_MM = 1.35;

/** 颜色标定卡 (右上角, 相对 box 内容坐标 mm) */
export const CALIB_CARD = {
  x: LAYOUT_W_MM - LAYOUT.margin - 4 * 34,
  y: 8,
  patchW: 30,
  patchH: 38,
  gap: 4,
  colors: ['#f2f2f2', '#b8b8b8', '#3a3a3a', '#b07a3a'],
} as const;
