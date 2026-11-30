/**
 * 产状数学核心。
 *
 * 地质坐标 (右手系 ENU):
 *   +X = 东, +Y = 北, +Z = 天顶。孔深方向 = -Z。
 *   方位角: 自北顺时针, 0 = 北, 90 = 东。
 *
 * 产状: dip (0..90) 倾角, dipDir (0..360) 倾向。
 *   平面向上法线 n = (sinδ·sinα, sinδ·cosα, cosδ), δ = dip, α = dipDir。
 *
 * 钻孔局部系 (随孔轴倾斜, 逐深度插值):
 *   u = 孔轴单位向量, 指向深部
 *   v = 参照母线方向 (垂直于 u, 其水平投影指向 topAzimuth)
 *   w = u × v
 *   岩芯面参数: P(θ, s) = s·u + R·(cosθ·v + sinθ·w)
 *   θ ∈ [0,2π) 为展开图 x 方向, s 为沿孔轴距离。
 *
 * 展开图 (strip) 像素坐标:
 *   x_px = θ · R · ppm,  y_px = (s - s0) · 1000 · ppm
 * 展开图上平面迹线为正弦:
 *   y_px(θ) = a·cosθ + b·sinθ + c
 *   n_local ∝ (-a, -b, R·ppm)   (单位化后与法线同向或反向, 平面相同)
 */

import {
  type Vec3,
  DEG,
  RAD,
  norm,
  dot,
  cross,
  clamp,
  angleDiffDeg,
  azDeltaDeg,
} from './math';

export interface Attitude {
  dip: number;
  dipDir: number;
}

export interface SurveyStation {
  depth: number;
  /** 孔轴倾角 (自水平向下, 0..90) */
  dip: number;
  /** 孔轴方位角 (0..360) */
  azimuth: number;
  /** 该段岩芯定向参照线方位 (顶部刻线方位) */
  topAzimuth: number;
}

export interface CoreFrame {
  u: Vec3;
  v: Vec3;
  w: Vec3;
  /** 该深度孔轴倾角/方位 */
  holeDip: number;
  holeAzimuth: number;
  topAzimuth: number;
}

export function azToEN(azDeg: number): [number, number] {
  const a = azDeg * DEG;
  return [Math.sin(a), Math.cos(a)];
}

export function enToAz(e: number, n: number): number {
  let a = Math.atan2(e, n) * RAD;
  if (a < 0) a += 360;
  return a;
}

export function attitudeToNormal(att: Attitude): Vec3 {
  const d = clamp(att.dip, 0, 90) * DEG;
  const a = att.dipDir * DEG;
  return [Math.sin(d) * Math.sin(a), Math.sin(d) * Math.cos(a), Math.cos(d)];
}

/** 法线 (任意朝向) -> 产状。倾角取 0..90, 倾向取向上法线的水平方位。 */
export function normalToAttitude(nRaw: Vec3): Attitude {
  let n = norm(nRaw);
  if (n[2] < 0 || (n[2] === 0 && (n[1] < 0 || (n[1] === 0 && n[0] < 0)))) {
    n = [-n[0], -n[1], -n[2]];
  }
  const horiz = Math.hypot(n[0], n[1]);
  const dip = Math.atan2(horiz, Math.abs(n[2])) * RAD;
  const dipDir = horiz < 1e-9 ? 0 : enToAz(n[0], n[1]);
  return { dip, dipDir };
}

/** 向量 (指向深部) -> 倾角/方位 */
export function vectorToHoleDipAz(v: Vec3): { dip: number; azimuth: number } {
  const n = norm(v);
  const down = n[2] > 0 ? ([-n[0], -n[1], -n[2]] as Vec3) : n;
  const dip = Math.asin(clamp(-down[2], -1, 1)) * RAD;
  const azimuth = Math.hypot(down[0], down[1]) < 1e-9 ? 0 : enToAz(down[0], down[1]);
  return { dip, azimuth };
}

export function holeVector(dipDeg: number, azimuthDeg: number): Vec3 {
  const d = clamp(dipDeg, -90, 90) * DEG;
  const a = azimuthDeg * DEG;
  return [Math.cos(d) * Math.sin(a), Math.cos(d) * Math.cos(a), -Math.sin(d)];
}

/** 由孔轴与参照方位构造正交岩芯系 */
export function makeFrame(axis: Vec3, topAzimuth: number): CoreFrame {
  const u = norm(axis);
  const [e, n] = azToEN(topAzimuth);
  const refHoriz: Vec3 = [e, n, 0];
  const proj = dot(refHoriz, u);
  let v = norm([refHoriz[0] - proj * u[0], refHoriz[1] - proj * u[1], refHoriz[2] - proj * u[2]]);
  // 孔轴近铅直时水平参照退化, 用任意垂直向量兜底 (不会发生: 近铅直时投影仍有效)
  if (!Number.isFinite(v[0]) || Math.hypot(v[0], v[1], v[2]) < 1e-6) {
    v = Math.abs(u[2]) < 0.9 ? norm(cross(u, [0, 0, 1])) : norm(cross(u, [0, 1, 0]));
  }
  const w = norm(cross(u, v));
  const ha = vectorToHoleDipAz(u);
  return { u, v, w, holeDip: ha.dip, holeAzimuth: ha.azimuth, topAzimuth };
}

/** 在测斜站间插值 (方位角按最短弧插值), 返回该深度岩芯系 */
export function frameAtDepth(stations: SurveyStation[], depth: number): CoreFrame {
  if (stations.length === 0) {
    return makeFrame([0, 0, -1], 0);
  }
  const s = [...stations].sort((x, y) => x.depth - y.depth);
  if (depth <= s[0].depth) return stationFrame(s[0]);
  const last = s[s.length - 1];
  if (depth >= last.depth) return stationFrame(last);
  let i = 0;
  while (i < s.length - 1 && s[i + 1].depth < depth) i++;
  const A = s[i];
  const B = s[i + 1];
  const t = (depth - A.depth) / Math.max(1e-9, B.depth - A.depth);
  const dip = A.dip + (B.dip - A.dip) * t;
  const azimuth = (((A.azimuth + azDeltaDeg(B.azimuth, A.azimuth) * t) % 360) + 360) % 360;
  const topAzimuth = (((A.topAzimuth + azDeltaDeg(B.topAzimuth, A.topAzimuth) * t) % 360) + 360) % 360;
  return makeFrame(holeVector(dip, azimuth), topAzimuth);
}

function stationFrame(st: SurveyStation): CoreFrame {
  return makeFrame(holeVector(st.dip, st.azimuth), st.topAzimuth);
}

/**
 * 展开图正弦拟合系数 -> 局部法线。
 * a,b,c 为像素单位 (y_px = a cosθ + b sinθ + c)。
 */
export function localNormalFromSine(aPx: number, bPx: number, radiusMm: number, ppm: number): Vec3 {
  return norm([-aPx, -bPx, radiusMm * ppm]);
}

/**
 * 展开图正弦拟合 -> 真实产状。
 *
 * 拼接图 (strip) 约定: x_px = 圆周, y_px = 深度 (向下为正)。
 * 在照片格内约定相反: x 是深度, y 是圆周。因此采样时:
 *   x_fit = 圆周像素, y_fit = 深度像素
 *
 * 拟合模型 y = a cosθ + b sinθ + c, 局部法线 ∝ (-a, -b, R·ppm)。
 * 若调用方以"深度向下为正"的采样 (y 越大越深), 法线的 u 分量为正;
 * 若 y 轴方向相反 (y 越大越浅), 则必须翻转 a,b。通过参数处理。
 */
export function attitudeFromSine(
  aPx: number,
  bPx: number,
  frame: CoreFrame,
  radiusMm: number,
  ppm: number,
  opts: { depthAxisReversed?: boolean } = {},
): Attitude {
  const s = opts.depthAxisReversed ? -1 : 1;
  const nl = localNormalFromSine(aPx * s, bPx * s, radiusMm, ppm);
  return normalToAttitude(localToWorld(nl, frame));
}

/** 局部法线 -> 世界法线 */
export function localToWorld(nLocal: Vec3, frame: CoreFrame): Vec3 {
  return norm([
    nLocal[0] * frame.v[0] + nLocal[1] * frame.w[0] + nLocal[2] * frame.u[0],
    nLocal[0] * frame.v[1] + nLocal[1] * frame.w[1] + nLocal[2] * frame.u[1],
    nLocal[0] * frame.v[2] + nLocal[1] * frame.w[2] + nLocal[2] * frame.u[2],
  ]);
}

/**
 * 把照片圆周角下的正弦系数旋转到岩芯参照系角度。
 *
 * 照片上的圆周角 θp 与岩芯系角度 θ 的关系: θ = θp + φ, φ = 滚拍/定向偏移。
 * 若 y = a·cosθp + b·sinθp, 则在岩芯系中:
 *   A = a·cosφ − b·sinφ,  B = b·cosφ + a·sinφ
 */
export function rotateSineToFrame(a: number, b: number, rollOffsetDeg: number): { a: number; b: number } {
  const p = rollOffsetDeg * DEG;
  const c = Math.cos(p);
  const s = Math.sin(p);
  return { a: a * c - b * s, b: b * c + a * s };
}

/** 世界法线 -> 局部 */
export function worldToLocal(nWorld: Vec3, frame: CoreFrame): Vec3 {
  const n = norm(nWorld);
  return norm([dot(n, frame.v), dot(n, frame.w), dot(n, frame.u)]);
}

/**
 * 由世界法线生成展开图正弦系数 (像素)。用于生成器绘制与三维迹线。
 * 返回 a,b 使 y_px(θ) = a cosθ + b sinθ + c。
 */
export function sineFromLocalNormal(nLocal: Vec3, ppm: number, radiusMm: number): { a: number; b: number } {
  const nu = nLocal[2];
  if (Math.abs(nu) < 1e-6) return { a: 0, b: 0 };
  const k = (radiusMm * ppm) / nu;
  return { a: -k * nLocal[0], b: -k * nLocal[1] };
}

/** 与孔轴夹角 α: 平面与孔轴锐夹角 (0..90) */
export function planeAxisAngle(normalWorld: Vec3, frame: CoreFrame): number {
  const nl = worldToLocal(normalWorld, frame);
  return Math.abs(Math.asin(clamp(nl[2], -1, 1))) * RAD;
}

/** Terzaghi 采样权 1/cos(法线与孔轴夹角) */
export function terzaghiWeight(normalWorld: Vec3, frame: CoreFrame): number {
  const nl = worldToLocal(normalWorld, frame);
  const c = Math.abs(nl[2]);
  return c < 0.02 ? 50 : 1 / c;
}

/** 视倾角: 沿给定方位观察的倾角 (deg)。az 与倾向正交时为 0。 */
export function apparentDip(att: Attitude, azimuthDeg: number): number {
  const delta = azDeltaDeg(azimuthDeg, att.dipDir) * DEG;
  const t = Math.abs(Math.tan(clamp(att.dip, 0, 89.999) * DEG) * Math.cos(delta));
  return Math.atan(t) * RAD;
}

/** 两面 (法线) 的无向夹角 0..90 */
export function acutePlaneAngle(n1: Vec3, n2: Vec3): number {
  const d = Math.abs(dot(norm(n1), norm(n2)));
  return Math.acos(clamp(d, -1, 1)) * RAD;
}

export interface AttitudeError {
  /** 倾角绝对误差 (deg) */
  dipErr: number;
  /** 倾向误差 (deg, 0..180) */
  dipDirErr: number;
  /** 无向法线夹角 (deg, 0..90), 平面姿态的总体误差 */
  normalErr: number;
}

export function compareAttitude(est: Attitude, truth: Attitude): AttitudeError {
  return {
    dipErr: Math.abs(est.dip - truth.dip),
    dipDirErr: angleDiffDeg(est.dipDir, truth.dipDir),
    normalErr: acutePlaneAngle(attitudeToNormal(est), attitudeToNormal(truth)),
  };
}

/**
 * 在给定深度上把世界产状换算到岩芯表面迹线 (供三维显示/校验)。
 * 返回 y(θ) 的函数参数: depthMm = c + a cosθ + b sinθ。
 */
export function traceParamsFromAttitude(
  att: Attitude,
  frame: CoreFrame,
  depthMm: number,
  radiusMm: number,
): { a: number; b: number; c: number } {
  const nl = worldToLocal(attitudeToNormal(att), frame);
  const { a, b } = sineFromLocalNormal(nl, 1, radiusMm);
  return { a, b, c: depthMm };
}
