import { useEffect, useMemo, useRef, useState } from 'react';
import { useFullState } from '../ui/hooks';
import { store } from '../state/store';
import { IconFracture, IconTarget, IconCheck, IconTrash, IconPlus, IconZoomIn, IconZoomOut, IconCrosshair, IconGauge } from '../ui/icons';
import { buildMosaic, DEFAULT_MOSAIC_OPTIONS } from '../core/mosaic';
import {
  fitSinusoid,
  dipFromSinusoid,
  makeHoleFrame,
  makeSurveyTool,
  sinusoidFromDip,
  SinusoidFit,
} from '../core/orientation';
import { FractureRecord, FractureKind } from '../model/types';
import { Strip } from '../core/strip';

interface Pt {
  theta: number; // 0..180 可见半圈
  depth: number; // m
}

/** 展开图纵向分辨率：2 px/mm，足以细分到 0.5 mm 的取点精度 */
const PICK_ZOOM = 1.0;
const viewHDefault = 820;

/** 裂隙编录：在展开图上点选正弦迹线 → 自动拟合 → 真产状 */
export function FracturesPage({ holeId }: { holeId: string | null }) {
  const st = useFullState();
  const hole = st.holes.find((h) => h.id === holeId) ?? null;
  const [img, setImg] = useState<{ w: number; h: number; data: Uint8ClampedArray; d0: number; d1: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [d0, setD0] = useState(0);
  const [d1, setD1] = useState(10);
  const [points, setPoints] = useState<Pt[]>([]);
  const [kind, setKind] = useState<FractureKind>('open');
  const [aperture, setAperture] = useState(1.5);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [viewDepth, setViewDepth] = useState(0);
  const [editing, setEditing] = useState<FractureRecord | null>(null);
  const [pickMode, setPickMode] = useState<'pick' | 'pan'>('pick');
  const [panX, setPanX] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imgCache = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ x: number; y: number; panX: number } | null>(null);
  const pointDragRef = useRef<number | null>(null);

  useEffect(() => {
    if (!hole) return;
    setD0(hole.depthFrom);
    setD1(Math.min(hole.depthTo, hole.depthFrom + 3));
    setViewDepth(hole.depthFrom);
    setPoints([]);
    setImg(null);
  }, [holeId]);

  const loadImage = async (a: number, b: number) => {
    if (!hole) return;
    setLoading(true);
    const strips = await store.getStrips(hole.id);
    // 分辨率按"整段恰好铺满视口、每条屏幕像素约对应 1.5 个图像像素"选取：
    // 这样鼠标取点能落在 ~0.4 mm 的深度格点内，倾角误差远小于 2°。
    const viewH = canvasRef.current?.parentElement?.clientHeight ?? viewHDefault;
    // 取点精度要求：屏幕纵向 ≥200 px/m，否则倾角误差会超过 2°。
    // 3 m 窗口 + 1000 px/m 图像 + 整段适配 → 约 260 屏幕 px/m。
    const pxPerMeter = Math.max(1000, Math.min(4000, Math.round((viewH * 1.2) / Math.max(0.5, b - a))));
    const m = buildMosaic(strips, {
      ...DEFAULT_MOSAIC_OPTIONS,
      depthFrom: a,
      depthTo: b,
      pxPerMeter,
      width: 512,
      fillGaps: false,
    });
    setImg({ w: m.img.width, h: m.img.height, data: m.img.data, d0: a, d1: b });
    // 自动适配：让所选深度段在纵向完整可见。
    // 绘制时纵向比例 = (img.h/(d1-d0)) * zoom，故 zoom 取 viewH/img.h 即使整段填满。
    setZoom('fit');
    setViewDepth(a);
    setPanX(0);
    setLoading(false);
  };

  useEffect(() => {
    if (hole) loadImage(d0, d1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holeId, d0, d1]);

  // 拟合
  const fit: SinusoidFit | null = useMemo(() => {
    if (points.length < 3 || !hole) return null;
    const md = points.reduce((a, p) => a + p.depth, 0) / points.length;
    const f = fitSinusoid(points.map((p) => ({ theta: p.theta, s: p.depth * 1000 })));
    void md;
    return f;
  }, [points, hole]);

  const survey = useMemo(() => (hole ? makeSurveyTool(hole.surveys) : null), [hole]);
  const mdMid = points.length ? points.reduce((a, p) => a + p.depth, 0) / points.length : (d0 + d1) / 2;
  const frame = useMemo(
    () => (hole && survey ? makeHoleFrame(survey.axisAt(mdMid), hole.refAzimuth) : null),
    [hole, survey, mdMid],
  );
  const radiusMm = (hole?.diameter ?? 60) / 2;
  const dip = fit && frame ? dipFromSinusoid(fit, radiusMm, frame) : null;

  // 绘制
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const parent = cv.parentElement!;
    const dpr = window.devicePixelRatio || 1;
    const W = parent.clientWidth;
    const H = parent.clientHeight;
    cv.width = W * dpr;
    cv.height = H * dpr;
    cv.style.width = `${W}px`;
    cv.style.height = `${H}px`;
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0d0c0b';
    ctx.fillRect(0, 0, W, H);
    if (!img) return;

    if (!imgCache.current || imgCache.current.width !== img.w || imgCache.current.height !== img.h) {
      const c = document.createElement('canvas');
      c.width = img.w;
      c.height = img.h;
      c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.w, img.h), 0, 0);
      imgCache.current = c;
    }
    const gutter = 56;
    // 横向始终铺满可用宽度（岩芯展开图的 θ 轴不缩放）；zoom 只控制纵向放大。
    const drawW = W - gutter - 8;
    const z = zoom === 'fit' ? H / Math.max(1, img.h) : zoom;
    const pxPerM = (img.h / (img.d1 - img.d0)) * z;
    const totalH = (img.d1 - img.d0) * pxPerM;
    const offY = -((viewDepth - img.d0) * pxPerM);
    const x0 = gutter + panX;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(imgCache.current, x0, offY, drawW, totalH);

    // 网格：细线每 5°，每 30° 加粗；深度每 0.5 m
    const plotW = drawW;
    for (let th = 0; th <= 180; th += 10) {
      const x = x0 + (th / 180) * plotW;
      ctx.strokeStyle = th % 90 === 0 ? 'rgba(217,154,78,0.32)' : 'rgba(255,255,255,0.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, H);
      ctx.stroke();
      if (th % 30 === 0) {
        ctx.fillStyle = 'rgba(201,194,182,0.65)';
        ctx.font = '10px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`${th}°`, x, 12);
      }
    }
    // 深度刻度
    const mPerScreen = (img.d1 - img.d0) / ((H / pxPerM));
    const firstD = Math.floor(viewDepth / 0.5) * 0.5;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let dd = firstD; dd < viewDepth + mPerScreen + 0.5; dd += 0.5) {
      const y = offY + (dd - img.d0) * pxPerM;
      if (y < 0 || y > H) continue;
      const isMajor = Math.abs(dd - Math.round(dd)) < 1e-6;
      ctx.strokeStyle = isMajor ? 'rgba(160,152,138,0.6)' : 'rgba(110,104,94,0.35)';
      ctx.beginPath();
      ctx.moveTo(gutter - 8, Math.round(y) + 0.5);
      ctx.lineTo(gutter, Math.round(y) + 0.5);
      ctx.stroke();
      if (isMajor) {
        ctx.fillStyle = 'rgba(201,194,182,0.8)';
        ctx.font = '10px ui-monospace, monospace';
        ctx.fillText(dd.toFixed(0), gutter - 12, y);
      }
    }

    // 已有点 & 拟合曲线
    const toPx = (p: Pt) => ({ x: x0 + (p.theta / 180) * plotW, y: offY + (p.depth - img.d0) * pxPerM });
    if (fit) {
      ctx.beginPath();
      for (let i = 0; i <= 180; i++) {
        const th = i;
        const s = fit.c0 + fit.C * Math.cos((th * Math.PI) / 180) + fit.S * Math.sin((th * Math.PI) / 180);
        const p = { theta: th, depth: s / 1000 };
        const px = toPx(p);
        if (i === 0) ctx.moveTo(px.x, px.y);
        else ctx.lineTo(px.x, px.y);
      }
      ctx.strokeStyle = 'rgba(111,179,168,0.95)';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      // 峰值标注（倾向指示）
      ctx.fillStyle = 'rgba(111,179,168,1)';
      const peakTh = ((fit.phase % 360) + 360) % 360;
      if (peakTh <= 180) {
        const px = toPx({ theta: peakTh, depth: (fit.c0 + fit.amp) / 1000 });
        ctx.beginPath();
        ctx.arc(px.x, px.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    for (const p of points) {
      const px = toPx(p);
      ctx.beginPath();
      ctx.arc(px.x, px.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(217,154,78,0.95)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(20,16,10,0.9)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    // 已有裂隙的中心线
    for (const f of hole?.fractures ?? []) {
      if (f.depth < img.d0 || f.depth > img.d1) continue;
      const y = offY + (f.depth - img.d0) * pxPerM;
      ctx.strokeStyle = 'rgba(126,159,208,0.5)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.lineTo(x0 + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.textAlign = 'left';
  }, [img, points, fit, zoom, viewDepth, panX, hole]);

  const toData = (clientX: number, clientY: number): Pt | null => {
    const cv = canvasRef.current;
    if (!cv || !img) return null;
    const r = cv.getBoundingClientRect();
    const W = r.width;
    const H = r.height;
    const gutter = 56;
    const px = clientX - r.left - gutter - panX;
    const py = clientY - r.top;
    const drawW = W - gutter - 8;
    const z = zoom === 'fit' ? H / Math.max(1, img.h) : zoom;
    const pxPerM = (img.h / (img.d1 - img.d0)) * z;
    if (px < 0 || px > drawW) return null;
    const theta = (px / drawW) * 180;
    const depth = img.d0 + (py + (viewDepth - img.d0) * pxPerM) / pxPerM;
    if (theta < 0 || theta > 180) return null;
    return { theta, depth };
  };

  const nearestPointIndex = (clientX: number, clientY: number): number => {
    const cv = canvasRef.current;
    if (!cv || !img) return -1;
    const r = cv.getBoundingClientRect();
    const gutter = 56;
    const drawW = r.width - gutter - 8;
    const z = zoom === 'fit' ? r.height / Math.max(1, img.h) : (zoom as number);
    const pxPerM = (img.h / (img.d1 - img.d0)) * z;
    const offY = -((viewDepth - img.d0) * pxPerM);
    const x0 = gutter + panX;
    let best = -1;
    let bestD = 12; // 命中半径（像素）
    points.forEach((p, i) => {
      const px = r.left + x0 + (p.theta / 180) * drawW;
      const py = r.top + offY + (p.depth - img.d0) * pxPerM;
      const d = Math.hypot(clientX - px, clientY - py);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  };

  const save = async () => {
    if (!hole || !fit || !dip) return;
    const rec: FractureRecord = {
      id: editing?.id ?? `F-${hole.id}-${Date.now().toString(36)}`,
      holeId: hole.id,
      depth: fit.c0 / 1000,
      dip: +dip.dip.toFixed(2),
      dipDir: +dip.dipDir.toFixed(2),
      amplitude: fit.amp / 1000,
      rms: fit.rms,
      points: points.map((p) => ({ theta: p.theta, depth: p.depth })),
      kind,
      aperture,
      method: 'manual',
      usedInc: survey?.stationAt(mdMid).inc,
      usedAzi: survey?.stationAt(mdMid).azi,
    };
    await store.saveFracture(hole.id, rec);
    store.log(`已保存裂隙 ${rec.id}：倾角 ${rec.dip}° / 倾向 ${rec.dipDir}°`, 'info');
    setPoints([]);
    setEditing(null);
  };

  const loadForEdit = (f: FractureRecord) => {
    if (!hole) return;
    setEditing(f);
    setKind(f.kind);
    setAperture(f.aperture);
    if (f.points.length >= 3) {
      setPoints(f.points.map((p) => ({ theta: p.theta, depth: p.depth })));
    } else {
      // 用产状生成示意点
      const sur = makeSurveyTool(hole.surveys);
      const fr = makeHoleFrame(sur.axisAt(f.depth), hole.refAzimuth);
      const { C, S } = sinusoidFromDip(f.dip, f.dipDir, radiusMm, fr);
      const pts: Pt[] = [];
      for (let t = 10; t <= 170; t += 20) {
        const th = (t * Math.PI) / 180;
        pts.push({ theta: t, depth: (f.depth * 1000 + C * Math.cos(th) + S * Math.sin(th)) / 1000 });
      }
      setPoints(pts);
    }
    // 跳到该深度
    setViewDepth(Math.max(img ? img.d0 : f.depth - 1, f.depth - 2));
  };

  const screenPxPerM = img ? (((canvasRef.current?.parentElement?.clientHeight ?? 800) / Math.max(1, img.h)) * (img.h / (img.d1 - img.d0))) : 0;

  const errOf = (f: FractureRecord) => (f.truth ? Math.abs(f.dip - f.truth.dip) : null);
  const recs = hole?.fractures ?? [];
  const withTruth = recs.filter((f) => f.truth);
  const avgErr = withTruth.length ? withTruth.reduce((a, f) => a + Math.abs(f.dip - (f.truth?.dip ?? f.dip)), 0) / withTruth.length : 0;
  const maxErr = withTruth.length ? Math.max(...withTruth.map((f) => Math.abs(f.dip - (f.truth?.dip ?? f.dip)))) : 0;

  return (
    <div className="page">
      <div className="page-head" data-img-h={img?.h ?? 0} data-d0={img?.d0 ?? 0} data-d1={img?.d1 ?? 0}>
        <IconFracture size={18} />
        <h1>裂隙编录</h1>
        <span className="sub">
          {hole?.name ?? '未选择'} · 在展开图上点选迹线，自动拟合真实产状
        </span>
        <div className="spacer" />
        <div className="row" style={{ gap: 8 }}>
          <span className="pill mono">
            {d0.toFixed(1)} – {d1.toFixed(1)} m
          </span>
          <div className="row" style={{ gap: 4 }}>
            <button
              className="btn sm"
              onClick={() => {
                setD0((x) => Math.max(hole?.depthFrom ?? 0, +(x - (d1 - d0)).toFixed(2)));
                setD1((x) => Math.max(hole?.depthFrom ?? 0, +(x - (d1 - d0)).toFixed(2)) + (d1 - d0));
              }}
            >
              ▲ 上段
            </button>
            <button
              className="btn sm"
              onClick={() => {
                const step = d1 - d0;
                if (!hole) return;
                const nd0 = +(d0 + step).toFixed(2);
                if (nd0 >= hole.depthTo) return;
                setD0(nd0);
                setD1(Math.min(hole.depthTo, nd0 + step));
              }}
            >
              ▼ 下段
            </button>
          </div>
          <div className="row" style={{ gap: 4 }}>
            <button className="btn ghost icon" onClick={() => setZoom((z) => Math.min(4, (z === 'fit' ? 0.9 : z) * 1.2))}>
              <IconZoomIn size={15} />
            </button>
            <button className="btn ghost icon" onClick={() => setZoom((z) => Math.max(0.05, (z === 'fit' ? 0.9 : z) / 1.2))}>
              <IconZoomOut size={15} />
            </button>
          </div>
        </div>
      </div>
      <div className="page-body flush" style={{ display: 'grid', gridTemplateColumns: '1fr 360px', height: '100%' }}>
        <div
          style={{ position: 'relative', minHeight: 0, overflow: 'hidden', cursor: pickMode === 'pick' ? 'crosshair' : 'grab' }}
          onWheel={(e) => {
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            const d = toData(e.clientX, e.clientY);
            setZoom((z) => Math.max(0.05, Math.min(4, (z === 'fit' ? 0.9 : z) * (e.deltaY < 0 ? 1.1 : 0.9))));
            if (d) setViewDepth(Math.max(img?.d0 ?? 0, d.depth - 1));
          }}
          onPointerDown={(e) => {
            // 优先：若点到已有的点附近，则进入"拖拽精调"模式
            const hit = nearestPointIndex(e.clientX, e.clientY);
            if (hit >= 0) {
              pointDragRef.current = hit;
              (e.target as HTMLElement).setPointerCapture(e.pointerId);
              return;
            }
            if (e.button === 1 || e.shiftKey || pickMode === 'pan') {
              dragRef.current = { x: e.clientX, y: e.clientY, panX };
              (e.target as HTMLElement).setPointerCapture(e.pointerId);
            }
          }}
          onPointerMove={(e) => {
            if (pointDragRef.current !== null) {
              const p = toData(e.clientX, e.clientY);
              if (p) setPoints((prev) => prev.map((q, i) => (i === pointDragRef.current ? p : q)));
              return;
            }
            if (dragRef.current) setPanX(dragRef.current.panX + (e.clientX - dragRef.current.x));
          }}
          onPointerUp={() => {
            dragRef.current = null;
            pointDragRef.current = null;
          }}
          onClick={(e) => {
            if (pickMode !== 'pick' || dragRef.current) return;
            const p = toData(e.clientX, e.clientY);
            if (!p) return;
            setPoints((prev) => [...prev, p]);
          }}
          onScroll={(e) => {
            const el = e.currentTarget;
            setViewDepth((v) => Math.max(img?.d0 ?? 0, v + el.scrollTop * 0));
          }}
        >
          <canvas ref={canvasRef} style={{ display: 'block' }} />
          {loading && (
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(10,10,10,0.5)' }}>
              <div className="row">
                <span className="spinner" /> 构建展开图…
              </div>
            </div>
          )}
          <div style={{ position: 'absolute', left: 64, bottom: 12 }} className="row">
            <span className="pill mono">θ 0°–180°（可见半圈）</span>
            <span className="pill">点击取点 · 拖动圆点可精调 · Shift 平移</span>
            <button className={`btn sm ${pickMode === 'pick' ? 'primary' : ''}`} onClick={() => setPickMode('pick')}>
              <IconCrosshair size={12} /> 取点
            </button>
            <button className={`btn sm ${pickMode === 'pan' ? 'primary' : ''}`} onClick={() => setPickMode('pan')}>
              平移
            </button>
          </div>
        </div>

        <div className="side-panel" style={{ width: 'auto' }}>
          <div className="toolbar">
            <IconTarget size={14} /> <span style={{ fontWeight: 600 }}>{editing ? '编辑裂隙' : '新建裂隙'}</span>
            <div className="spacer" />
            <span className="pill">{points.length} 点</span>
          </div>
          <div className="card-body col" style={{ gap: 12 }}>
            <div className="kpis" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <div className="kpi">
                <div className="v" style={{ color: dip ? 'var(--teal)' : 'var(--fg-3)' }}>
                  {dip ? dip.dip.toFixed(1) : '—'}
                  <small>°</small>
                </div>
                <div className="k">倾角</div>
              </div>
              <div className="kpi">
                <div className="v" style={{ color: dip ? 'var(--teal)' : 'var(--fg-3)', fontSize: 18 }}>
                  {dip ? `${dip.dipDir.toFixed(0)}°` : '—'}
                </div>
                <div className="k">倾向</div>
              </div>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="tiny muted">拟合 RMS</span>
              <span className="mono tiny">{fit ? `${fit.rms.toFixed(2)} mm` : '—'}</span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="tiny muted">振幅（视倾）</span>
              <span className="mono tiny">{fit ? `${(fit.amp / 1000).toFixed(3)} m` : '—'}</span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="tiny muted">中心深度</span>
              <span className="mono tiny">{fit ? `${(fit.c0 / 1000).toFixed(2)} m` : '—'}</span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="tiny muted">屏幕分辨率</span>
              <span className="mono tiny" style={{ color: screenPxPerM >= 200 ? 'var(--ok)' : 'var(--accent)' }}>
                {screenPxPerM.toFixed(0)} px/m {screenPxPerM >= 200 ? '· 精度足够' : '· 建议缩小窗口或放大'}
              </span>
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="tiny muted">换算井斜 / 方位</span>
              <span className="mono tiny">
                {survey ? `${survey.stationAt(mdMid).inc.toFixed(1)}° / ${survey.stationAt(mdMid).azi.toFixed(0)}°` : '—'}
              </span>
            </div>

            <div className="row" style={{ gap: 8 }}>
              <label className="field" style={{ flex: 1 }}>
                <span>类型</span>
                <select value={kind} onChange={(e) => setKind(e.target.value as FractureKind)}>
                  <option value="open">张开</option>
                  <option value="filled">充填</option>
                  <option value="healed">愈合</option>
                </select>
              </label>
              <label className="field" style={{ flex: 1 }}>
                <span>缝宽 (mm)</span>
                <input type="number" step={0.1} value={aperture} onChange={(e) => setAperture(+e.target.value)} />
              </label>
            </div>

            <div className="row" style={{ gap: 6 }}>
              <button className="btn primary" style={{ flex: 1, justifyContent: 'center' }} disabled={!dip} onClick={save}>
                <IconCheck size={14} /> {editing ? '更新' : '保存裂隙'}
              </button>
              <button
                className="btn"
                onClick={() => {
                  setPoints([]);
                  setEditing(null);
                }}
                title="清空当前点"
              >
                <IconTrash size={14} />
              </button>
            </div>
            <button
              className="btn ghost sm"
              onClick={() => setPoints((p) => p.slice(0, -1))}
              disabled={points.length === 0}
            >
              撤销上一个点
            </button>

            <div style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <span className="tiny muted">已编录（{recs.length}）</span>
                {withTruth.length > 0 && (
                  <span className="pill" title="与生成真值对比">
                    <IconGauge size={11} /> 平均误差 {avgErr.toFixed(2)}° · 最大 {maxErr.toFixed(2)}°
                  </span>
                )}
              </div>
              <div style={{ maxHeight: 280, overflow: 'auto', display: 'grid', gap: 3 }}>
                {[...recs]
                  .sort((a, b) => a.depth - b.depth)
                  .map((f) => {
                    const e = errOf(f);
                    return (
                      <div
                        key={f.id}
                        className="row"
                        style={{ justifyContent: 'space-between', padding: '4px 8px', background: editing?.id === f.id ? 'var(--accent-soft)' : 'var(--bg-2)', borderRadius: 4, cursor: 'pointer', gap: 4 }}
                        onClick={() => loadForEdit(f)}
                      >
                        <span className="mono tiny" style={{ width: 52 }}>
                          {f.depth.toFixed(2)}m
                        </span>
                        <span className="mono tiny">
                          {f.dip.toFixed(1)}° / {f.dipDir.toFixed(0)}°
                        </span>
                        {e !== null && (
                          <span className={`pill ${e < 2 ? 'ok' : 'danger'}`} style={{ fontSize: 10 }}>
                            ±{e.toFixed(2)}°
                          </span>
                        )}
                        <button
                          className="btn ghost icon sm"
                          style={{ width: 22, padding: 2 }}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            hole && store.deleteFracture(hole.id, f.id);
                          }}
                        >
                          <IconTrash size={12} />
                        </button>
                      </div>
                    );
                  })}
                {recs.length === 0 && <div className="tiny muted">还没有编录裂隙。点击图上迹线取 3 个以上点。</div>}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
