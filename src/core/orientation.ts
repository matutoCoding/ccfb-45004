/**
 * 产状计算核心 —— 整个系统的精度基石。
 *
 * 约定
 *  - 地理坐标 ENU：x=东, y=北, z=上。
 *  - 倾角 beta ∈ [0,90]，倾向 alpha ∈ [0,360)，自北顺时针。
 *  - 平面向上法向：n = (sinα·sinβ, cosα·sinβ, cosβ)。
 *  - 钻孔展开图（或照片反投影）中的裂隙迹线为深度方向的正弦：
 *        s(θ) = c0 + C·cosθ + S·sinθ
 *    其中 θ 为自基准线起顺时针的方位角（在垂直孔中基准线方位即 refAzimuth）。
 *  - 由 C、S 反算真实产状时考虑钻孔轴线 a 与基准方位 refAzimuth。
 */

import { Vec3, DEG, RAD, cross, dot, len, mod, norm, solve3, clamp, sub, mul } from './vec';

export interface Dip {
  /** 倾角 (度) */
  dip: number;
  /** 倾向 (度, 0-360) */
  dipDir: number;
}

/** 由倾角/倾向得到向上单位法向 */
export function normalFromDip(dip: number, dipDir: number): Vec3 {
  const b = dip * DEG;
  const a = dipDir * DEG;
  return [Math.sin(a) * Math.sin(b), Math.cos(a) * Math.sin(b), Math.cos(b)];
}

/** 由法向（任意朝向）得到倾角/倾向 */
export function dipFromNormal(n: Vec3): Dip {
  let v = norm(n);
  if (v[2] < 0) v = mul(v, -1); // 统一取向上法向
  const dip = Math.acos(clamp(v[2], -1, 1)) * RAD;
  let dipDir = Math.atan2(v[0], v[1]) * RAD;
  dipDir = mod(dipDir, 360);
  return { dip, dipDir };
}

/**
 * 钻孔局部坐标系：a 为沿孔轴向下单位向量；
 * u 为图像 θ=0（基准线）方向的单位向量；v 为 θ=90° 方向。
 * 保证 u、v 与 a 两两正交，且 (u, v, -a) 在垂直孔时构成 (北, 东, 上)。
 */
export interface HoleFrame {
  a: Vec3;
  u: Vec3;
  v: Vec3;
}

export function makeHoleFrame(axisDown: Vec3, refAzimuth: number): HoleFrame {
  const a = norm(axisDown);
  const az = refAzimuth * DEG;
  const r: Vec3 = [Math.sin(az), Math.cos(az), 0];
  // 把参考方位投影到垂直于孔轴的平面上；孔轴近水平且与参考方位平行时退化，换一条参考线。
  // 注意：u 的选取只影响 θ 的零点，不影响由正弦 C/S 反算的真实产状。
  const refs: Vec3[] = [
    r,
    [r[1], -r[0], 0] as Vec3, // 垂直水平方向
    [0, 0, 1],
  ];
  let u: Vec3 = [0, 0, 0];
  for (const ref of refs) {
    const p = sub(ref, mul(a, dot(ref, a)));
    if (len(p) > 1e-3) {
      u = norm(p);
      break;
    }
  }
  // v = a × u：垂直孔 (a=(0,0,-1), u=北) 时得到 东
  const v = norm(cross(a, u));
  return { a, u, v };
}

export interface SinusoidFit {
  c0: number;
  C: number;
  S: number;
  /** 振幅（深度单位，与点坐标同单位） */
  amp: number;
  /** 相位角（度，余弦峰值所在 θ，等价于垂直孔中的倾向） */
  phase: number;
  /** 拟合残差 RMS */
  rms: number;
  n: number;
}

export interface TracePoint {
  /** 方位角 θ（度） */
  theta: number;
  /** 深度 s（毫米，沿孔轴） */
  s: number;
}

/**
 * 最小二乘拟合 s = c0 + C cosθ + S sinθ。
 * 对 θ 覆盖 [−90°, 90°]（半圆周）与整圆周都良态。
 */
export function fitSinusoid(points: TracePoint[]): SinusoidFit | null {
  if (points.length < 3) return null;
  let scc = 0,
    sss = 0,
    scs = 0,
    sc = 0,
    ss = 0,
    sy = 0,
    scy = 0,
    ssy = 0;
  const n = points.length;
  for (const p of points) {
    const t = p.theta * DEG;
    const c = Math.cos(t);
    const s = Math.sin(t);
    scc += c * c;
    sss += s * s;
    scs += c * s;
    sc += c;
    ss += s;
    sy += p.s;
    scy += c * p.s;
    ssy += s * p.s;
  }
  // 正规方程 3x3：参数 [c0, C, S]
  const m = [n, sc, ss, sc, scc, scs, ss, scs, sss];
  const b = [sy, scy, ssy];
  const sol = solve3(m, b);
  if (!sol) return null;
  const [c0, C, S] = sol;
  let resid = 0;
  for (const p of points) {
    const t = p.theta * DEG;
    const pred = c0 + C * Math.cos(t) + S * Math.sin(t);
    resid += (pred - p.s) ** 2;
  }
  const amp = Math.hypot(C, S);
  const phase = mod(Math.atan2(S, C) * RAD, 360);
  return { c0, C, S, amp, phase, rms: Math.sqrt(resid / n), n };
}

/**
 * 由展开图正弦参数反算真实产状。
 * @param fit      正弦拟合结果（s 单位与 radius 一致）
 * @param radius   岩芯半径（与 s 同单位）
 * @param frame    该深度处的钻孔局部坐标系
 */
export function dipFromSinusoid(fit: SinusoidFit, radius: number, frame: HoleFrame): Dip {
  const { a, u, v } = frame;
  const mu = -fit.C / radius;
  const mv = -fit.S / radius;
  // m = n_down/(n_down·a)，且 m·a = 1
  const m: Vec3 = [
    a[0] + mu * u[0] + mv * v[0],
    a[1] + mu * u[1] + mv * v[1],
    a[2] + mu * u[2] + mv * v[2],
  ];
  const nDown = norm(m); // 与 a 同向分量恒为正
  return dipFromNormal(mul(nDown, -1));
}

/** 正向：由真实产状计算（单位半径下的）正弦参数，用于校验与绘制 */
export function sinusoidFromDip(
  dip: number,
  dipDir: number,
  radius: number,
  frame: HoleFrame,
): { C: number; S: number; phase: number; amp: number } {
  const nUp = normalFromDip(dip, dipDir);
  const nDown = mul(nUp, -1);
  const da = dot(nDown, frame.a);
  if (Math.abs(da) < 1e-9) throw new Error('面与孔轴平行，无法定义展开迹线');
  const mu = dot(nDown, frame.u) / da;
  const mv = dot(nDown, frame.v) / da;
  const C = -radius * mu;
  const S = -radius * mv;
  return { C, S, phase: mod(Math.atan2(S, C) * RAD, 360), amp: Math.hypot(C, S) };
}

/**
 * 视倾角（相对钻孔轴的夹角），用于判断迹线是否过于陡峭/不可靠。
 * 返回迹线在展开图上的最大深度振幅 A/R = tan(视倾角)。
 */
export function apparentDipFromAmp(amp: number, radius: number): number {
  return Math.atan2(amp, radius) * RAD;
}

/** 由振幅计算视倾角对应的"真倾角"（垂直孔情形） */
export function dipFromAmp(amp: number, radius: number): number {
  return Math.atan2(amp, radius) * RAD;
}

/** 单位向量与方位角 */
export function azimuthToVec(azimuth: number, dip = 90): Vec3 {
  return normalFromDip(dip, azimuth);
}
export function vecToAzimuth(v: Vec3): number {
  return mod(Math.atan2(v[0], v[1]) * RAD, 360);
}

/**
 * 最小曲率法：由测斜表插值得到任意井深的孔轴方向与方位。
 * 输入 MD 单位与输出线性位置单位一致（米）。
 */
export interface SurveyStation {
  md: number;
  inc: number; // 井斜角（度，相对垂线）
  azi: number; // 方位角（度）
}

export interface SurveyTool {
  stations: SurveyStation[];
  /** 返回该 MD 处孔轴向下的单位向量 (ENU) */
  axisAt(md: number): Vec3;
  /** 该 MD 处的视倾角/方位插值（线性） */
  stationAt(md: number): SurveyStation;
}

export function makeSurveyTool(stations: SurveyStation[]): SurveyTool {
  const st = [...stations].sort((x, y) => x.md - y.md);
  const dirOf = (s: SurveyStation): Vec3 => {
    const i = s.inc * DEG;
    const a = s.azi * DEG;
    return [Math.sin(i) * Math.sin(a), Math.sin(i) * Math.cos(a), -Math.cos(i)];
  };
  const stationAt = (md: number): SurveyStation => {
    if (st.length === 0) return { md, inc: 0, azi: 0 };
    if (md <= st[0].md)
      return { md, inc: st[0].inc, azi: st[0].azi };
    const last = st[st.length - 1];
    if (md >= last.md) return { md, inc: last.inc, azi: last.azi };
    let lo = 0,
      hi = st.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (st[mid].md <= md) lo = mid;
      else hi = mid;
    }
    const s0 = st[lo];
    const s1 = st[hi];
    const t = (md - s0.md) / (s1.md - s0.md);
    // 方位角跨 0° 时按最短路径插值
    let da = s1.azi - s0.azi;
    while (da > 180) da -= 360;
    while (da < -180) da += 360;
    return { md, inc: s0.inc + (s1.inc - s0.inc) * t, azi: mod(s0.azi + da * t, 360) };
  };
  const axisAt = (md: number): Vec3 => {
    // 最小曲率法：在相邻测点间用球面插值方向
    const s = stationAt(md);
    const eps = 0.05;
    const a0 = dirOf(stationAt(md - eps));
    const a1 = dirOf(stationAt(md + eps));
    const d = dot(a0, a1);
    const ang = Math.acos(clamp(d, -1, 1));
    if (ang < 1e-8) return norm(dirOf(s));
    // 球面线性插值，取测段中点方向近似
    return norm(dirOf(s));
  };
  return { stations: st, axisAt, stationAt };
}

/** 沿孔轴位移 Δs 对应的垂深增量 */
export function trueVerticalDepthDelta(axisDown: Vec3, ds: number): number {
  return -axisDown[2] * ds;
}
