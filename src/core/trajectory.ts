/**
 * 测斜数据换算：MD → TVD / 水平位移（最小曲率法），
 * 以及裂隙产状在真实地理坐标下的表示。
 */
import { makeSurveyTool, SurveyStation, makeHoleFrame, normalFromDip, dipFromNormal } from './orientation';
import { dot, DEG, RAD, norm, cross, Vec3 } from './vec';

export interface SurveySamples {
  md: number;
  inc: number;
  azi: number;
  /** 真垂深 */
  tvd: number;
  /** 累计水平位移（沿方位） */
  northing: number;
  easting: number;
  /** 累积走向（位移方向） */
  displacementAzimuth: number;
  /** 累积水平位移量 */
  displacement: number;
  /** 孔轴向下单位向量（ENU） */
  dir: Vec3;
}

/** 最小曲率法：由测斜表采样出轨迹 */
export function surveyTrajectory(stations: SurveyStation[], step = 1): SurveySamples[] {
  const st = [...stations].sort((a, b) => a.md - b.md);
  if (st.length === 0) return [];
  const dirOf = (s: SurveyStation): Vec3 => {
    const i = s.inc * DEG;
    const a = s.azi * DEG;
    return [Math.sin(i) * Math.sin(a), Math.sin(i) * Math.cos(a), -Math.cos(i)];
  };
  type Node = { md: number; n: number; e: number; tvd: number; dir: Vec3; inc: number; azi: number };
  const nodes: Node[] = [{ md: st[0].md, n: 0, e: 0, tvd: st[0].md, dir: dirOf(st[0]), inc: st[0].inc, azi: st[0].azi }];
  for (let i = 0; i + 1 < st.length; i++) {
    const a = st[i];
    const b = st[i + 1];
    const dmd = b.md - a.md;
    const d1 = dirOf(a);
    const d2 = dirOf(b);
    const dogleg = Math.acos(Math.min(1, Math.max(-1, dot(d1, d2))));
    const rf = dogleg < 1e-6 ? 1 : (2 / dogleg) * Math.tan(dogleg / 2);
    const disp: Vec3 = [
      ((d1[0] + d2[0]) / 2) * dmd * rf,
      ((d1[1] + d2[1]) / 2) * dmd * rf,
      ((d1[2] + d2[2]) / 2) * dmd * rf,
    ];
    const prev = nodes[nodes.length - 1];
    nodes.push({
      md: b.md,
      e: prev.e + disp[0],
      n: prev.n + disp[1],
      tvd: prev.tvd - disp[2], // 方向向量 z 向下为负，取负号后 TVD 随深度增大
      dir: d2,
      inc: b.inc,
      azi: b.azi,
    });
  }
  // 重采样到 step
  const out: SurveySamples[] = [];
  const interp = (md: number): SurveySamples => {
    // 找到所在段
    let k = 0;
    while (k + 1 < nodes.length && nodes[k + 1].md < md) k++;
    const A = nodes[k];
    const B = nodes[Math.min(k + 1, nodes.length - 1)];
    const t = B.md > A.md ? Math.min(1, Math.max(0, (md - A.md) / (B.md - A.md))) : 0;
    const n = A.n + (B.n - A.n) * t;
    const e = A.e + (B.e - A.e) * t;
    const tvd = A.tvd + (B.tvd - A.tvd) * t;
    const inc = A.inc + (B.inc - A.inc) * t;
    let daz = B.azi - A.azi;
    while (daz > 180) daz -= 360;
    while (daz < -180) daz += 360;
    let azi = A.azi + daz * t;
    azi = ((azi % 360) + 360) % 360;
    const displacement = Math.hypot(n, e);
    return {
      md,
      inc,
      azi,
      tvd,
      northing: n,
      easting: e,
      displacementAzimuth: displacement > 1e-9 ? ((Math.atan2(e, n) * RAD) % 360 + 360) % 360 : 0,
      displacement,
      dir: makeSurveyTool(st).axisAt(md),
    };
  };
  const end = st[st.length - 1].md;
  for (let md = st[0].md; md <= end + 1e-9; md += step) out.push(interp(md));
  if (out[out.length - 1].md < end) out.push(interp(end));
  return out;
}

/**
 * 把裂隙产状换算为"孔轴坐标系"中的视产状，以及真实地理坐标系中的倾向倾角。
 * 这里"真实坐标"= 地理 ENU：dipFromSinusoid 的结果已经是地理坐标，
 * 本函数额外给出：
 *  - 相对孔轴的夹角
 *  - 在地理坐标系中法向与孔轴夹角（用于判断是否与孔轴近平行）
 */
export function fractureGeometric(f: { dip: number; dipDir: number }, axisDown: Vec3) {
  const nUp = normalFromDip(f.dip, f.dipDir);
  const nDown: Vec3 = [-nUp[0], -nUp[1], -nUp[2]];
  const cosToAxis = dot(nDown, norm(axisDown));
  return {
    /** 面与孔轴夹角（度）：0 = 垂轴，90 = 平行轴 */
    angleToAxis: Math.acos(Math.min(1, Math.max(-1, Math.abs(cosToAxis)))) * RAD,
    /** 面法向与孔轴的锐角 */
    acuteToAxis: Math.acos(Math.min(1, Math.max(-1, Math.abs(cosToAxis)))) * RAD,
    /** 归一化法向 */
    normal: dipFromNormal(nUp),
  };
}

/** 由局部坐标（相对基准线的角度 θ）换算为地理方位角 */
export function localToGeographicAzimuth(theta: number, holeRefAzimuth: number, axisDown: Vec3, refAzimuth: number): number {
  // θ 是相对图像基准线的方位角；在（近）垂直孔中，基准线方位即 refAzimuth
  const frame = makeHoleFrame(axisDown, refAzimuth);
  const a = theta * DEG;
  const v: Vec3 = [0, 0, 0];
  const u = frame.u;
  const vv = frame.v;
  for (let i = 0; i < 3; i++) v[i] = u[i] * Math.cos(a) + vv[i] * Math.sin(a);
  void holeRefAzimuth;
  void cross;
  return ((Math.atan2(v[0], v[1]) * RAD) % 360 + 360) % 360;
}
