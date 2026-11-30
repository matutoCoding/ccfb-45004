/**
 * 钻孔柱状图渲染器（Canvas 2D）。
 * 同一套代码同时用于屏幕预览与 PDF 导出（导出时按高 DPI 重绘）。
 *
 * 图道：深度 · 岩性（颜色/花纹/粒度）· 岩芯图像 · 裂隙（倾向倾角）· RQD 曲线
 */
import { Hole } from '../model/types';
import { RqdInterval, rqdLabel } from '../core/rqd';

export interface LogData {
  hole: Hole;
  depthFrom: number;
  depthTo: number;
  rqd: RqdInterval[];
  /** 岩芯条带图像（按深度）—— 可选，用于"岩芯照片"道 */
  coreImage?: HTMLCanvasElement | null;
  /** 已识别的缺芯/破碎段 */
  gaps: { top: number; bottom: number }[];
}

export interface LogTheme {
  bg: string;
  fg: string;
  fgMuted: string;
  line: string;
  lineStrong: string;
  accent: string;
  trackBg: string;
  coreMissing: string;
  font: string;
  mono: string;
}

export const LIGHT_THEME: LogTheme = {
  bg: '#fbfaf7',
  fg: '#1f1d19',
  fgMuted: '#6d675d',
  line: '#c9c2b4',
  lineStrong: '#3d382f',
  accent: '#b06e22',
  trackBg: '#f3f0ea',
  coreMissing: '#ddd8cc',
  font: "'Inter','PingFang SC','Microsoft YaHei',system-ui,sans-serif",
  mono: "'JetBrains Mono','SFMono-Regular',Consolas,monospace",
};

export const DARK_THEME: LogTheme = { ...LIGHT_THEME, bg: '#191713', fg: '#ece7de', fgMuted: '#8f887c', line: '#3b3630', lineStrong: '#6a6357', trackBg: '#211f1b', coreMissing: '#2b2823' };

export interface LogLayout {
  width: number;
  height: number;
  marginTop: number;
  marginBottom: number;
  marginLeft: number;
  marginRight: number;
  /** 各图道宽度 */
  tracks: { key: string; label: string; x: number; w: number }[];
}

export function computeLayout(W: number): LogLayout {
  const mt = 118;
  const mb = 46;
  const headerH = 26;
  void headerH;
  const tracksDef = [
    { key: 'depth', label: '深度 (m)', w: 62 },
    { key: 'litho', label: '岩性', w: 78 },
    { key: 'grain', label: '粒度', w: 54 },
    { key: 'core', label: '岩芯图像', w: 120 },
    { key: 'frac', label: '裂隙 倾向/倾角', w: 150 },
    { key: 'rqd', label: 'RQD (%)', w: 128 },
  ];
  const total = tracksDef.reduce((a, t) => a + t.w, 0);
  const avail = W - 70;
  const scale = avail / total;
  let x = 60;
  const tracks = tracksDef.map((t) => {
    const w = Math.max(36, Math.floor(t.w * scale));
    const o = { key: t.key, label: t.label, x, w };
    x += w;
    return o;
  });
  return { width: W, height: 0, marginTop: mt, marginBottom: mb, marginLeft: 20, marginRight: 20, tracks };
}

export interface RenderOpts {
  theme?: LogTheme;
  showGrid?: boolean;
  /** 每米像素 */
  pxPerMeter?: number;
}

/** 计算按 depth 范围与 pxPerMeter 的总高 */
export function logHeight(depthFrom: number, depthTo: number, pxPerMeter: number, layout: LogLayout): number {
  return layout.marginTop + (depthTo - depthFrom) * pxPerMeter + layout.marginBottom;
}

export function renderLog(ctx: CanvasRenderingContext2D, data: LogData, layout: LogLayout, pxPerMeter: number, opts: RenderOpts = {}) {
  const th = opts.theme ?? LIGHT_THEME;
  const { hole, depthFrom, depthTo, rqd } = data;
  const W = layout.width;
  const top = layout.marginTop;
  const H = logHeight(depthFrom, depthTo, pxPerMeter, layout);
  const yOf = (d: number) => top + (d - depthFrom) * pxPerMeter;

  ctx.save();
  ctx.fillStyle = th.bg;
  ctx.fillRect(0, 0, W, H);

  // ---------- 标题 ----------
  ctx.fillStyle = th.fg;
  ctx.font = `600 19px ${th.font}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(`钻孔柱状图  ${hole.name}`, 60, 34);
  ctx.font = `12px ${th.font}`;
  ctx.fillStyle = th.fgMuted;
  ctx.fillText(
    `孔口坐标 E ${hole.x.toFixed(1)}  N ${hole.y.toFixed(1)}  Z ${hole.elevation.toFixed(1)} m      终孔 ${hole.depthTo.toFixed(0)} m      绘制范围 ${depthFrom.toFixed(1)}–${depthTo.toFixed(1)} m`,
    60,
    54,
  );
  ctx.textAlign = 'right';
  ctx.fillText(new Date().toLocaleDateString('zh-CN'), W - 24, 34);
  ctx.textAlign = 'left';

  // ---------- 表头 ----------
  const hy = top - 26;
  ctx.fillStyle = th.trackBg;
  ctx.fillRect(layout.tracks[0].x - 4, hy - 17, layout.tracks[layout.tracks.length - 1].x + layout.tracks[layout.tracks.length - 1].w - layout.tracks[0].x + 8, 26);
  for (const t of layout.tracks) {
    ctx.fillStyle = th.fg;
    ctx.font = `600 11.5px ${th.font}`;
    ctx.textAlign = 'center';
    ctx.fillText(t.label, t.x + t.w / 2, hy);
    ctx.strokeStyle = th.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(t.x) + 0.5, hy - 17);
    ctx.lineTo(Math.round(t.x) + 0.5, yOf(depthTo));
    ctx.stroke();
  }
  const rx = layout.tracks[layout.tracks.length - 1].x + layout.tracks[layout.tracks.length - 1].w;
  ctx.beginPath();
  ctx.moveTo(rx + 0.5, hy - 17);
  ctx.lineTo(rx + 0.5, yOf(depthTo));
  ctx.stroke();
  ctx.textAlign = 'left';

  // ---------- 深度道 ----------
  const depthT = layout.tracks[0];
  const step = pxPerMeter > 100 ? 1 : pxPerMeter > 45 ? 2 : pxPerMeter > 22 ? 5 : 10;
  ctx.font = `10.5px ${th.mono}`;
  for (let d = Math.ceil(depthFrom / step) * step; d <= depthTo; d += step) {
    const y = yOf(d);
    ctx.strokeStyle = opts.showGrid === false ? 'transparent' : th.line;
    ctx.beginPath();
    ctx.moveTo(depthT.x + depthT.w - 14, Math.round(y) + 0.5);
    ctx.lineTo(rx, Math.round(y) + 0.5);
    ctx.stroke();
    ctx.fillStyle = th.fg;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(d.toFixed(0), depthT.x + depthT.w - 18, y);
  }
  // 深度轴竖线
  ctx.strokeStyle = th.lineStrong;
  ctx.beginPath();
  ctx.moveTo(depthT.x + depthT.w - 6.5, top);
  ctx.lineTo(depthT.x + depthT.w - 6.5, yOf(depthTo));
  ctx.stroke();

  // ---------- 岩性道 + 粒度道 ----------
  const lithoT = layout.tracks[1];
  const grainT = layout.tracks[2];
  for (const l of hole.litho) {
    const a = Math.max(depthFrom, l.top);
    const b = Math.min(depthTo, l.bottom);
    if (b <= a) continue;
    const y0 = yOf(a);
    const y1 = yOf(b);
    ctx.fillStyle = l.color;
    ctx.fillRect(lithoT.x, y0, lithoT.w, y1 - y0);
    // 岩性花纹
    drawLithoPattern(ctx, l.lithology, lithoT.x, y0, lithoT.w, y1 - y0, th);
    ctx.strokeStyle = th.fg;
    ctx.lineWidth = 1;
    ctx.strokeRect(lithoT.x + 0.5, y0 + 0.5, lithoT.w - 1, y1 - y0 - 1);
    // 粒度纹理（按粒度画不同密度的点）
    const gx = grainT.x;
    const density = grainDensity(l.grain);
    ctx.fillStyle = '#00000022';
    for (let yy = y0 + 3; yy < y1 - 2; yy += density) {
      for (let xx = gx + 4; xx < gx + grainT.w - 3; xx += density) {
        const jx = ((yy * 7 + xx * 13) % 5) - 2;
        const jy = ((yy * 11 + xx * 3) % 5) - 2;
        ctx.beginPath();
        ctx.arc(xx + jx, yy + jy, grainRadius(l.grain), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.strokeStyle = th.line;
    ctx.strokeRect(grainT.x + 0.5, y0 + 0.5, grainT.w - 1, y1 - y0 - 1);
    // 文字（道够宽才写）
    if (b - a > 0.35) {
      ctx.save();
      ctx.fillStyle = pickTextColor(l.color);
      ctx.font = `600 10.5px ${th.font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const label = l.lithology;
      const cxm = lithoT.x + lithoT.w / 2;
      const cym = (y0 + y1) / 2;
      ctx.translate(cxm, cym);
      if (y1 - y0 > 34) ctx.fillText(label, 0, 0);
      else {
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(label, 0, 0);
      }
      ctx.restore();
      if (y1 - y0 > 34 && l.alteration !== '无') {
        ctx.fillStyle = th.fgMuted;
        ctx.font = `9px ${th.font}`;
        ctx.textAlign = 'center';
        ctx.fillText(`蚀变:${l.alteration}`, cxm, cym + 13);
      }
    }
  }

  // ---------- 岩芯图像道 ----------
  const coreT = layout.tracks[3];
  ctx.save();
  ctx.beginPath();
  ctx.rect(coreT.x, top, coreT.w, yOf(depthTo) - top);
  ctx.clip();
  if (data.coreImage) {
    const cv = data.coreImage;
    // cv 覆盖 depthFrom..depthTo
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(cv, coreT.x, top, coreT.w, yOf(depthTo) - top);
  } else {
    ctx.fillStyle = th.trackBg;
    ctx.fillRect(coreT.x, top, coreT.w, yOf(depthTo) - top);
  }
  // 缺芯覆盖
  for (const g of data.gaps) {
    const a = Math.max(depthFrom, g.top);
    const b = Math.min(depthTo, g.bottom);
    if (b <= a) continue;
    ctx.fillStyle = th.coreMissing;
    ctx.fillRect(coreT.x, yOf(a), coreT.w, yOf(b) - yOf(a));
    ctx.strokeStyle = th.accent;
    ctx.setLineDash([3, 3]);
    ctx.strokeRect(coreT.x + 0.5, yOf(a) + 0.5, coreT.w - 1, yOf(b) - yOf(a) - 1);
    ctx.setLineDash([]);
  }
  ctx.restore();
  ctx.strokeStyle = th.fg;
  ctx.strokeRect(coreT.x + 0.5, top + 0.5, coreT.w - 1, yOf(depthTo) - top - 1);

  // ---------- 裂隙道 ----------
  const fracT = layout.tracks[4];
  ctx.save();
  ctx.beginPath();
  ctx.rect(fracT.x, top, fracT.w, yOf(depthTo) - top);
  ctx.clip();
  // 固定刻度：以 0..180 度映射到道宽（倾角）
  const dipMax = 90;
  const plotX = fracT.x + 30;
  const plotW = fracT.w - 40;
  ctx.fillStyle = th.fgMuted;
  ctx.font = `9px ${th.font}`;
  ctx.textAlign = 'center';
  ctx.fillText('0', plotX, top - 6);
  ctx.fillText('30', plotX + (plotW * 30) / dipMax, top - 6);
  ctx.fillText('60', plotX + (plotW * 60) / dipMax, top - 6);
  ctx.fillText('90', plotX + plotW, top - 6);
  for (const f of hole.fractures) {
    if (f.depth < depthFrom || f.depth > depthTo) continue;
    const y = yOf(f.depth);
    const x = plotX + (Math.min(dipMax, f.dip) / dipMax) * plotW;
    const kindColor = f.kind === 'open' ? '#c8452f' : f.kind === 'filled' ? '#3f7fbf' : '#7a7a7a';
    // 矢量符号：一条线 + 倾向上方的短刻度
    ctx.strokeStyle = kindColor;
    ctx.fillStyle = kindColor;
    ctx.lineWidth = Math.max(1, Math.min(2.2, pxPerMeter * 0.02));
    ctx.beginPath();
    ctx.moveTo(x - 9, y);
    ctx.lineTo(x + 9, y);
    ctx.stroke();
    // 倾向的箭头：朝向与倾角成正比
    const dirLen = 5 + (f.dip / 90) * 6;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - dirLen);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y - dirLen, 1.8, 0, Math.PI * 2);
    ctx.fill();
    // 缝宽用透明度/粗细表示
    void f.aperture;
  }
  ctx.restore();
  ctx.strokeStyle = th.fg;
  ctx.strokeRect(fracT.x + 0.5, top + 0.5, fracT.w - 1, yOf(depthTo) - top - 1);

  // ---------- RQD 道 ----------
  const rqdT = layout.tracks[5];
  ctx.save();
  ctx.beginPath();
  ctx.rect(rqdT.x, top, rqdT.w, yOf(depthTo) - top);
  ctx.clip();
  const rqdX = rqdT.x + 8;
  const rqdW = rqdT.w - 30;
  // 背景刻度
  ctx.strokeStyle = th.line;
  ctx.lineWidth = 1;
  for (const v of [25, 50, 75]) {
    const x = rqdX + (rqdW * v) / 100;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, top);
    ctx.lineTo(Math.round(x) + 0.5, yOf(depthTo));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = th.fgMuted;
    ctx.font = `8.5px ${th.mono}`;
    ctx.textAlign = 'center';
    ctx.fillText(String(v), x, top - 6);
  }
  ctx.fillStyle = th.fgMuted;
  ctx.textAlign = 'right';
  ctx.font = `8.5px ${th.mono}`;
  ctx.fillText('100', rqdX + rqdW, top - 6);
  // 阶梯曲线
  if (rqd.length) {
    ctx.beginPath();
    for (let i = 0; i < rqd.length; i++) {
      const r = rqd[i];
      const a = Math.max(depthFrom, r.top);
      const b = Math.min(depthTo, r.bottom);
      if (b <= a) continue;
      const x = rqdX + (rqdW * Math.max(0, Math.min(100, r.rqd))) / 100;
      const ya = yOf(a);
      const yb = yOf(b);
      if (i === 0) ctx.moveTo(x, ya);
      else ctx.lineTo(x, ya);
      ctx.lineTo(x, yb);
    }
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = 2;
    ctx.stroke();
    // 填充
    ctx.lineTo(rqdX + rqdW, yOf(depthTo));
    ctx.lineTo(rqdX + rqdW, yOf(depthFrom));
    ctx.closePath();
    ctx.fillStyle = 'rgba(176,110,34,0.12)';
    ctx.fill();
    // 数值标注
    ctx.font = `9px ${th.mono}`;
    ctx.textAlign = 'left';
    for (const r of rqd) {
      const a = Math.max(depthFrom, r.top);
      const b = Math.min(depthTo, r.bottom);
      if (b - a < 0.4) continue;
      const x = rqdX + (rqdW * Math.max(0, Math.min(100, r.rqd))) / 100;
      ctx.fillStyle = rqdLabel(r.rqd).color;
      ctx.fillText(r.rqd.toFixed(0), Math.min(rqdX + rqdW + 2, x + 4), (yOf(a) + yOf(b)) / 2 + 3);
    }
  }
  ctx.restore();
  ctx.strokeStyle = th.fg;
  ctx.strokeRect(rqdT.x + 0.5, top + 0.5, rqdT.w - 1, yOf(depthTo) - top - 1);

  // ---------- 图例 ----------
  const ly = yOf(depthTo) + 20;
  ctx.font = `10px ${th.font}`;
  ctx.textBaseline = 'middle';
  let lx = layout.tracks[0].x;
  const legend: [string, string][] = [
    ['#c8452f', '张开裂隙'],
    ['#3f7fbf', '充填裂隙'],
    ['#7a7a7a', '愈合裂隙'],
    [th.coreMissing, '缺芯/破碎段'],
  ];
  for (const [c, t] of legend) {
    ctx.fillStyle = c;
    ctx.fillRect(lx, ly - 4, 12, 8);
    ctx.fillStyle = th.fg;
    ctx.fillText(t, lx + 16, ly);
    lx += ctx.measureText(t).width + 38;
  }
  ctx.textAlign = 'right';
  ctx.fillStyle = th.fgMuted;
  ctx.fillText('CoreLog Studio · 基于岩芯箱照片自动拼接与编录', W - 24, ly);
  ctx.restore();
}

function drawLithoPattern(ctx: CanvasRenderingContext2D, name: string, x: number, y: number, w: number, h: number, th: LogTheme) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.strokeStyle = 'rgba(0,0,0,0.22)';
  ctx.lineWidth = 1;
  if (name.includes('砂')) {
    // 砂：水平层理细线
    for (let yy = y + 4; yy < y + h; yy += 6) {
      ctx.beginPath();
      ctx.moveTo(x, yy + 0.5);
      for (let xx = x; xx < x + w; xx += 8) ctx.lineTo(xx, yy + Math.sin(xx * 0.3) * 0.8 + 0.5);
      ctx.stroke();
    }
  } else if (name.includes('泥')) {
    for (let yy = y + 5; yy < y + h; yy += 5) {
      ctx.beginPath();
      ctx.moveTo(x, yy + 0.5);
      ctx.lineTo(x + w, yy + 0.5);
      ctx.stroke();
    }
  } else if (name.includes('灰') || name.includes('白云')) {
    // 碳酸盐岩：砖块
    const bh = 7;
    for (let yy = y, row = 0; yy < y + h; yy += bh, row++) {
      ctx.beginPath();
      ctx.moveTo(x, yy + 0.5);
      ctx.lineTo(x + w, yy + 0.5);
      ctx.stroke();
      const off = row % 2 ? 8 : 0;
      for (let xx = x + off; xx < x + w; xx += 16) {
        ctx.beginPath();
        ctx.moveTo(xx + 0.5, yy);
        ctx.lineTo(xx + 0.5, Math.min(y + h, yy + bh));
        ctx.stroke();
      }
    }
  } else if (name.includes('花岗') || name.includes('麻')) {
    for (let yy = y + 3; yy < y + h; yy += 5) {
      for (let xx = x + 3; xx < x + w; xx += 6) {
        if ((xx * 7 + yy * 13) % 3 === 0) {
          ctx.beginPath();
          ctx.arc(xx, yy, 1.4, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
  }
  ctx.restore();
  void th;
}

function grainDensity(grain: string): number {
  switch (grain) {
    case '砾':
      return 11;
    case '粗砂':
      return 8;
    case '中砂':
      return 6;
    case '细砂':
      return 5;
    case '粉砂':
      return 4;
    case '泥':
      return 3;
    default:
      return 7;
  }
}
function grainRadius(grain: string): number {
  switch (grain) {
    case '砾':
      return 2.4;
    case '粗砂':
      return 1.8;
    case '中砂':
      return 1.4;
    case '细砂':
      return 1.05;
    case '粉砂':
      return 0.85;
    case '泥':
      return 0.6;
    default:
      return 1.2;
  }
}
function pickTextColor(hex: string): string {
  const c = hex.replace('#', '');
  const r = parseInt(c.slice(0, 2), 16),
    g = parseInt(c.slice(2, 4), 16),
    b = parseInt(c.slice(4, 6), 16);
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  return l > 150 ? '#141210' : '#f4f1ea';
}
