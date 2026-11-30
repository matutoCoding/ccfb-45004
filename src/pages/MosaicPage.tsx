import { useEffect, useMemo, useRef, useState } from 'react';
import { useFullState } from '../ui/hooks';
import { store } from '../state/store';
import { IconStack, IconPlay, IconDownload, IconZoomIn, IconZoomOut, IconCrosshair, IconRuler } from '../ui/icons';
import { workerPool } from '../workers/pool';
import { buildMosaic, DEFAULT_MOSAIC_OPTIONS } from '../core/mosaic';
import { Strip, detectGaps } from '../core/strip';
import type { MosaicInfo } from '../model/types';

interface Built {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  pxPerMeter: number;
  depthFrom: number;
  depthTo: number;
  ms: number;
  gaps: { top: number; bottom: number }[];
}

/** 深度拼接：整孔连续展开图 + 深度刻度 */
export function MosaicPage({ holeId }: { holeId: string | null }) {
  const st = useFullState();
  const hole = st.holes.find((h) => h.id === holeId) ?? null;
  const [built, setBuilt] = useState<Built | null>(null);
  const [building, setBuilding] = useState(false);
  const [pxPerMeter, setPxPerMeter] = useState(st.pxPerMeter);
  const [zoom, setZoom] = useState(1);
  const [scrollDepth, setScrollDepth] = useState(0);
  const [useWorker, setUseWorker] = useState(true);
  const [showGaps, setShowGaps] = useState(true);
  const [invert, setInvert] = useState(false);
  const [strips, setStrips] = useState<Strip[] | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const imgCache = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    setBuilt(null);
    setStrips(null);
    setScrollDepth(hole?.depthFrom ?? 0);
  }, [holeId]);

  const load = async () => {
    if (!hole) return;
    setBuilding(true);
    const t0 = performance.now();
    const s = await store.getStrips(hole.id);
    setStrips(s);
    const opts = { ...DEFAULT_MOSAIC_OPTIONS, depthFrom: hole.depthFrom, depthTo: hole.depthTo, pxPerMeter };
    let result: Built;
    if (useWorker) {
      try {
        const res = await workerPool().request({ type: 'mosaic', strips: s, opts });
        if (res.type !== 'mosaic') throw new Error('worker 返回异常');
        const gaps: { top: number; bottom: number }[] = [];
        for (const x of s) gaps.push(...detectGaps(x));
        result = {
          width: res.width,
          height: res.height,
          data: res.data,
          pxPerMeter,
          depthFrom: hole.depthFrom,
          depthTo: hole.depthTo,
          ms: res.ms,
          gaps,
        };
      } catch (e) {
        store.log(`Worker 失败，回退主线程：${String(e)}`, 'warn');
        const m = buildMosaic(s, opts);
        const gaps: { top: number; bottom: number }[] = [];
        for (const x of s) gaps.push(...detectGaps(x));
        result = { width: m.img.width, height: m.img.height, data: m.img.data, pxPerMeter, depthFrom: hole.depthFrom, depthTo: hole.depthTo, ms: m.ms, gaps };
      }
    } else {
      const m = buildMosaic(s, opts);
      const gaps: { top: number; bottom: number }[] = [];
      for (const x of s) gaps.push(...detectGaps(x));
      result = { width: m.img.width, height: m.img.height, data: m.img.data, pxPerMeter, depthFrom: hole.depthFrom, depthTo: hole.depthTo, ms: m.ms, gaps };
    }
    setBuilt(result);
    setBuilding(false);
    const total = performance.now() - t0;

    const info: MosaicInfo = {
      id: hole.id,
      holeId: hole.id,
      width: result.width,
      height: result.height,
      pxPerMeter,
      depthFrom: hole.depthFrom,
      depthTo: hole.depthTo,
      arcDeg: 180,
      radiusMm: hole.diameter / 2,
      boxIds: st.boxes.filter((b) => b.holeId === hole.id).map((b) => b.id),
      segments: [],
      buildMs: result.ms,
      updatedAt: Date.now(),
    };
    await store.saveMosaic(info);
    store.log(`${hole.name} 拼接完成：${result.width}×${result.height} px，${result.ms} ms（总计 ${total.toFixed(0)} ms）`, 'info');
  };

  // 绘制（虚拟滚动：只画可见区域）
  useEffect(() => {
    const cv = canvasRef.current;
    const wrap = wrapRef.current;
    if (!cv || !wrap || !built) return;
    const dpr = window.devicePixelRatio || 1;
    const W = wrap.clientWidth;
    const H = wrap.clientHeight;
    cv.width = W * dpr;
    cv.height = H * dpr;
    cv.style.width = `${W}px`;
    cv.style.height = `${H}px`;
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0e0d0c';
    ctx.fillRect(0, 0, W, H);

    if (!imgCache.current || imgCache.current.width !== built.width) {
      const c = document.createElement('canvas');
      c.width = built.width;
      c.height = built.height;
      c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(built.data), built.width, built.height), 0, 0);
      imgCache.current = c;
    }
    const img = imgCache.current;
    const gutter = 74;
    const drawW = W - gutter - 10;
    const imgScale = drawW / built.width;
    // 视口对应的像素/米 → 纵向显示比例
    const pxView = 1.6 * zoom; // 显示比例：1 px 图像 → pxView 屏幕像素
    const totalDrawH = built.height * pxView * (imgScale / 1);
    const maxScroll = Math.max(0, built.height * pxView - H);
    const sy = Math.min(maxScroll, Math.max(0, ((scrollDepth - built.depthFrom) / (built.depthTo - built.depthFrom)) * built.height * pxView));

    ctx.save();
    ctx.translate(gutter, 0);
    ctx.beginPath();
    ctx.rect(0, 0, drawW, H);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    const sySrc = sy / pxView;
    const hSrc = H / pxView;
    ctx.drawImage(img, 0, sySrc, built.width, hSrc, 0, 0, drawW, H);
    // 缺芯标注
    if (showGaps) {
      for (const g of built.gaps) {
        const gy = ((g.top - built.depthFrom) / (built.depthTo - built.depthFrom)) * built.height;
        const gh = ((g.bottom - g.top) / (built.depthTo - built.depthFrom)) * built.height;
        const py = (gy - sySrc) * pxView;
        const ph = gh * pxView;
        if (py + ph < 0 || py > H) continue;
        ctx.fillStyle = 'rgba(217,105,94,0.16)';
        ctx.fillRect(0, py, drawW, ph);
        ctx.strokeStyle = 'rgba(217,105,94,0.7)';
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1;
        ctx.strokeRect(0.5, py + 0.5, drawW - 1, ph - 1);
        ctx.setLineDash([]);
      }
    }
    ctx.restore();

    // 深度刻度
    const topDepth = built.depthFrom + (sySrc / built.height) * (built.depthTo - built.depthFrom);
    const pxPerScreenDepth = (H / hSrc) * (built.depthTo - built.depthFrom) / built.height;
    const x0 = gutter - 8;
    ctx.font = '10.5px ui-monospace, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    // 主刻度 1 m，次刻度 0.2 m
    const dPerPx = (built.depthTo - built.depthFrom) / built.height / pxView;
    const minor = 0.2;
    const major = 1;
    const first = Math.floor(topDepth / minor) * minor;
    for (let d = first; d < topDepth + H * dPerPx; d += minor) {
      const y = ((d - topDepth) / dPerPx) * 1;
      if (y < -10 || y > H + 10) continue;
      const isMajor = Math.abs(d / major - Math.round(d / major)) < 1e-6;
      ctx.strokeStyle = isMajor ? 'rgba(160,152,138,0.75)' : 'rgba(110,104,94,0.5)';
      ctx.beginPath();
      ctx.moveTo(isMajor ? x0 - 26 : x0 - 12, Math.round(y) + 0.5);
      ctx.lineTo(x0, Math.round(y) + 0.5);
      ctx.stroke();
      if (isMajor) {
        ctx.fillStyle = 'rgba(201,194,182,0.9)';
        ctx.fillText(d.toFixed(0), x0 - 30, Math.round(y));
      }
    }
    // 深度标签竖排标题
    ctx.save();
    ctx.translate(12, H / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(143,136,124,0.85)';
    ctx.font = '11px var(--font)';
    ctx.fillText('深度 (m，沿孔轴)', 0, 0);
    ctx.restore();
    // 顶部/底部当前深度
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(217,154,78,0.95)';
    ctx.font = '11px ui-monospace, monospace';
    ctx.fillText(`${topDepth.toFixed(2)} m`, gutter + 6, 14);
    void pxPerScreenDepth;
    void totalDrawH;
  }, [built, zoom, scrollDepth, showGaps, invert]);

  const stats = useMemo(() => {
    if (!built) return null;
    return {
      gaps: built.gaps.length,
      strips: strips?.length ?? 0,
      pxPerM: built.pxPerMeter,
    };
  }, [built, strips]);

  return (
    <div className="page">
      <div className="page-head">
        <IconStack size={18} />
        <h1>深度拼接</h1>
        <span className="sub">{hole?.name ?? '未选择'} · 整孔连续展开图</span>
        <div className="spacer" />
        <div className="row" style={{ gap: 6 }}>
          <label className="row tiny" style={{ gap: 4, color: 'var(--fg-2)' }}>
            <input type="checkbox" checked={useWorker} onChange={(e) => setUseWorker(e.target.checked)} /> Worker
          </label>
          <label className="row tiny" style={{ gap: 4, color: 'var(--fg-2)' }}>
            <input type="checkbox" checked={showGaps} onChange={(e) => setShowGaps(e.target.checked)} /> 缺芯标注
          </label>
          <span className="sep" />
          <label className="row tiny" style={{ gap: 4, color: 'var(--fg-2)' }}>
            分辨率
            <select value={pxPerMeter} onChange={(e) => setPxPerMeter(+e.target.value)} style={{ width: 78 }}>
              <option value={120}>120 px/m</option>
              <option value={240}>240 px/m</option>
              <option value={360}>360 px/m</option>
              <option value={600}>600 px/m</option>
            </select>
          </label>
          <button className="btn ghost icon" onClick={() => setZoom((z) => Math.min(6, z * 1.3))}>
            <IconZoomIn size={15} />
          </button>
          <button className="btn ghost icon" onClick={() => setZoom((z) => Math.max(0.4, z / 1.3))}>
            <IconZoomOut size={15} />
          </button>
          <button className="btn primary" onClick={load} disabled={!hole || building}>
            {building ? <span className="spinner" /> : <IconPlay size={14} />} 拼接
          </button>
          <button
            className="btn"
            disabled={!built}
            onClick={() => {
              if (!built) return;
              const c = document.createElement('canvas');
              c.width = built.width;
              c.height = built.height;
              c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(built.data), built.width, built.height), 0, 0);
              const a = document.createElement('a');
              a.href = c.toDataURL('image/png');
              a.download = `${hole?.name}-mosaic.png`;
              a.click();
            }}
          >
            <IconDownload size={14} /> PNG
          </button>
        </div>
      </div>
      <div className="page-body flush" style={{ display: 'grid', gridTemplateColumns: '1fr 300px', height: '100%' }}>
        <div style={{ position: 'relative', minHeight: 0 }} ref={wrapRef}>
          <canvas ref={canvasRef} style={{ display: 'block' }} />
          {!built && (
            <div className="empty" style={{ position: 'absolute', inset: 0 }}>
              <IconStack size={38} />
              <div>点击右上角「拼接」生成整孔连续展开图</div>
              <div className="tiny">条带按深度对齐 → 接缝增益拉平 → 缺芯段填充</div>
            </div>
          )}
          {built && (
            <input
              type="range"
              min={built.depthFrom}
              max={built.depthTo}
              step={0.01}
              value={scrollDepth}
              onChange={(e) => setScrollDepth(+e.target.value)}
              style={{ position: 'absolute', right: 14, top: 20, height: 'calc(100% - 40px)' }}
              className="vscroll"
              aria-label="深度滚动"
            />
          )}
        </div>
        <div className="side-panel">
          <div className="toolbar">
            <IconRuler size={14} /> <span style={{ fontWeight: 600 }}>拼接信息</span>
          </div>
          {built ? (
            <div className="card-body col" style={{ gap: 10 }}>
              <div className="kpis" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <div className="kpi">
                  <div className="v">
                    {built.ms.toFixed(0)}
                    <small>ms</small>
                  </div>
                  <div className="k">拼接耗时</div>
                </div>
                <div className="kpi">
                  <div className="v">
                    {stats?.strips}
                    <small>条</small>
                  </div>
                  <div className="k">条带数</div>
                </div>
                <div className="kpi">
                  <div className="v" style={{ fontSize: 15 }}>
                    {built.width}×{built.height}
                  </div>
                  <div className="k">图像尺寸</div>
                </div>
                <div className="kpi">
                  <div className="v">
                    {stats?.gaps}
                    <small>段</small>
                  </div>
                  <div className="k">缺芯/破碎</div>
                </div>
              </div>
              <div>
                <div className="tiny muted" style={{ marginBottom: 4 }}>
                  当前深度
                </div>
                <div className="mono" style={{ fontSize: 22, color: 'var(--accent)', letterSpacing: -0.5 }}>
                  {scrollDepth.toFixed(2)} <small style={{ fontSize: 12, color: 'var(--fg-2)' }}>m</small>
                </div>
              </div>
              <div>
                <div className="tiny muted" style={{ marginBottom: 6 }}>
                  缺芯 / 破碎段
                </div>
                <div style={{ maxHeight: 260, overflow: 'auto', display: 'grid', gap: 4 }}>
                  {[...built.gaps]
                    .sort((a, b) => a.top - b.top)
                    .map((g, i) => (
                      <div key={i} className="row" style={{ justifyContent: 'space-between', padding: '4px 8px', background: 'var(--bg-2)', borderRadius: 4, cursor: 'pointer' }} onClick={() => setScrollDepth(g.top)}>
                        <span className="mono tiny">
                          {g.top.toFixed(2)} – {g.bottom.toFixed(2)} m
                        </span>
                        <span className="pill danger">{(g.bottom - g.top).toFixed(2)} m</span>
                      </div>
                    ))}
                  {built.gaps.length === 0 && <div className="tiny muted">无</div>}
                </div>
              </div>
            </div>
          ) : (
            <div className="card-body tiny muted" style={{ lineHeight: 1.7 }}>
              拼接会把该孔所有条带按深度排布，并在箱间接缝处做亮度归一化，保证整孔展开图连续、深度刻度准确。
              <br />
              <br />
              参考性能：500 m 孔（约 170 箱 / 1000 条带）在 2 s 内完成。
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
