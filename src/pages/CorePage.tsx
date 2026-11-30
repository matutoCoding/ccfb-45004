import { useEffect, useRef, useState } from 'react';
import { useFullState } from '../ui/hooks';
import { store } from '../state/store';
import { IconCube, IconPlay, IconLayers } from '../ui/icons';
import { CoreViewer } from '../viz/CoreViewer';
import { buildMosaic, DEFAULT_MOSAIC_OPTIONS } from '../core/mosaic';
import { unwrapToFullCircle } from '../core/strip';

/** 三维岩芯：把展开图卷回圆柱 */
export function CorePage({ holeId }: { holeId: string | null }) {
  const st = useFullState();
  const hole = st.holes.find((h) => h.id === holeId) ?? null;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewerRef = useRef<CoreViewer | null>(null);
  const [ready, setReady] = useState(false);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRotate, setAutoRotate] = useState(false);
  const [gloss, setGloss] = useState(0.35);
  const [sliceStart, setSliceStart] = useState(0);
  const [sliceEnd, setSliceEnd] = useState(1);
  const [showFX, setShowFX] = useState(true);
  const [depthRange, setDepthRange] = useState<[number, number] | null>(null);
  const [texInfo, setTexInfo] = useState<{ w: number; h: number; ms: number } | null>(null);
  const dragRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setDepthRange(null);
    setReady(false);
    setError(null);
  }, [holeId]);

  useEffect(() => {
    if (!canvasRef.current) return;
    try {
      const v = new CoreViewer(canvasRef.current, {
        depthFrom: 0,
        depthTo: 1,
        diameterMm: hole?.diameter ?? 60,
      });
      viewerRef.current = v;
      v.start();
      setReady(true);
    } catch (e) {
      setError(String(e));
    }
    return () => {
      viewerRef.current?.dispose();
      viewerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (viewerRef.current) {
      viewerRef.current.gloss = gloss;
      viewerRef.current.autoRotate = autoRotate;
      viewerRef.current.slice = { start: sliceStart, end: sliceEnd };
    }
  }, [gloss, autoRotate, sliceStart, sliceEnd]);

  const build = async () => {
    if (!hole || !viewerRef.current) return;
    setBuilding(true);
    const t0 = performance.now();
    try {
      const strips = await store.getStrips(hole.id);
      const [d0, d1] = depthRange ?? [hole.depthFrom, Math.min(hole.depthFrom + 30, hole.depthTo)];
      // 三维贴图只需中等分辨率：每米 400 px，宽度 512（覆盖整圈）
      const m = buildMosaic(strips, {
        ...DEFAULT_MOSAIC_OPTIONS,
        pxPerMeter: 400,
        width: 384,
        depthFrom: d0,
        depthTo: d1,
        fillGaps: true,
      });
      const full = unwrapToFullCircle({
        cellId: 'mosaic',
        depthStart: d0,
        depthEnd: d1,
        arcDeg: 180,
        arcOffset: 0,
        data: m.img.data,
        width: m.img.width,
        height: m.img.height,
        mPerPixel: (d1 - d0) / m.img.height,
      });
      viewerRef.current.opts = { depthFrom: d0, depthTo: d1, diameterMm: hole.diameter };
      // 让整段圆柱落在视野内
      const lens = Math.min(5.5, Math.max(1.5, Math.log10(1 + (d1 - d0)) * 2.4));
      viewerRef.current.camera.dist = Math.min(8, Math.max(1.6, lens * 0.78 + 1.2));
      viewerRef.current.camera.pitch = 0.18;
      viewerRef.current.camera.yaw = 0.5;
      viewerRef.current.setTexture({ data: full.data, width: full.width, height: full.height });
      if (showFX) {
        viewerRef.current.setFractureLines(
          hole.fractures.filter((f) => f.depth >= d0 && f.depth <= d1).map((f) => ({ depth: f.depth, dip: f.dip, dipDir: f.dipDir })),
        );
      } else viewerRef.current.setFractureLines([]);
      setTexInfo({ w: full.width, h: full.height, ms: Math.round(performance.now() - t0) });
      store.log(`${hole.name} 三维纹理就绪 ${full.width}×${full.height}，${Math.round(performance.now() - t0)} ms`);
    } catch (e) {
      store.log(`三维纹理构建失败：${String(e)}`, 'error');
    }
    setBuilding(false);
  };

  useEffect(() => {
    if (ready && hole && depthRange && viewerRef.current) {
      // 深度范围变化后重建
      build();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depthRange]);

  return (
    <div className="page">
      <div className="page-head">
        <IconCube size={18} />
        <h1>三维岩芯</h1>
        <span className="sub">{hole?.name ?? '未选择'} · 展开图卷回圆柱</span>
        <div className="spacer" />
        <div className="row" style={{ gap: 6 }}>
          <label className="row tiny" style={{ gap: 4, color: 'var(--fg-2)' }}>
            <input type="checkbox" checked={showFX} onChange={(e) => setShowFX(e.target.checked)} /> 裂隙环
          </label>
          <label className="row tiny" style={{ gap: 4, color: 'var(--fg-2)' }}>
            <input type="checkbox" checked={autoRotate} onChange={(e) => setAutoRotate(e.target.checked)} /> 自动旋转
          </label>
          <select
            value={depthRange ? `${depthRange[0]}-${depthRange[1]}` : ''}
            onChange={(e) => {
              const [a, b] = e.target.value.split('-').map(Number);
              setDepthRange([a, b]);
            }}
            style={{ width: 150 }}
          >
            <option value="">选择深度段</option>
            {hole &&
              chunkRanges(hole.depthFrom, hole.depthTo, Math.max(5, (hole.depthTo - hole.depthFrom) / 10)).map(([a, b]) => (
                <option key={`${a}-${b}`} value={`${a}-${b}`}>
                  {a.toFixed(0)} – {b.toFixed(0)} m
                </option>
              ))}
          </select>
          <button className="btn primary" onClick={build} disabled={!hole || building || !ready}>
            {building ? <span className="spinner" /> : <IconPlay size={14} />} 生成纹理
          </button>
        </div>
      </div>
      <div className="page-body flush" style={{ display: 'grid', gridTemplateColumns: '1fr 280px', height: '100%' }}>
        <div
          style={{ position: 'relative', minHeight: 0, overflow: 'hidden' }}
          onPointerDown={(e) => {
            dragRef.current = { x: e.clientX, y: e.clientY };
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!dragRef.current || !viewerRef.current) return;
            const dx = e.clientX - dragRef.current.x;
            const dy = e.clientY - dragRef.current.y;
            dragRef.current = { x: e.clientX, y: e.clientY };
            viewerRef.current.camera.yaw += dx * 0.008;
            viewerRef.current.camera.pitch = Math.max(-1.3, Math.min(1.3, viewerRef.current.camera.pitch - dy * 0.008));
          }}
          onPointerUp={() => (dragRef.current = null)}
          onWheel={(e) => {
            if (!viewerRef.current) return;
            e.preventDefault();
            viewerRef.current.camera.dist = Math.max(0.8, Math.min(9, viewerRef.current.camera.dist * (e.deltaY > 0 ? 1.1 : 0.9)));
          }}
        >
          <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none', cursor: 'grab' }} />
          {error && (
            <div className="empty" style={{ position: 'absolute', inset: 0 }}>
              <div style={{ color: 'var(--danger)' }}>WebGL2 不可用</div>
              <div className="tiny">{error}</div>
            </div>
          )}
          {!texInfo && !error && (
            <div className="empty" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
              <IconCube size={44} />
              <div>选择深度段并点击「生成纹理」</div>
              <div className="tiny">拖拽旋转 · 滚轮缩放</div>
            </div>
          )}
          <div style={{ position: 'absolute', left: 12, bottom: 12 }} className="row">
            {texInfo && <span className="pill mono">{texInfo.w}×{texInfo.h}</span>}
            {texInfo && <span className="pill teal">{texInfo.ms} ms</span>}
            <span className="pill">WebGL2</span>
          </div>
        </div>
        <div className="side-panel">
          <div className="toolbar">
            <IconLayers size={14} /> <span style={{ fontWeight: 600 }}>显示控制</span>
          </div>
          <div className="card-body col" style={{ gap: 14 }}>
            <label className="field">
              <span>高光强度 {gloss.toFixed(2)}</span>
              <input type="range" min={0} max={1} step={0.01} value={gloss} onChange={(e) => setGloss(+e.target.value)} />
            </label>
            <label className="field">
              <span>剖切起始 {sliceStart.toFixed(2)}</span>
              <input type="range" min={0} max={1} step={0.005} value={sliceStart} onChange={(e) => setSliceStart(Math.min(+e.target.value, sliceEnd - 0.02))} />
            </label>
            <label className="field">
              <span>剖切结束 {sliceEnd.toFixed(2)}</span>
              <input type="range" min={0} max={1} step={0.005} value={sliceEnd} onChange={(e) => setSliceEnd(Math.max(+e.target.value, sliceStart + 0.02))} />
            </label>
            <button
              className="btn"
              onClick={() => {
                setSliceStart(0);
                setSliceEnd(1);
              }}
            >
              恢复完整圆柱
            </button>
            <div className="tiny muted" style={{ lineHeight: 1.7, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
              圆柱贴图由展开图逐列映射到圆周（u → θ），并沿孔轴按深度缩放。剖切时可看到内壁。
              <br />
              <br />
              裂隙环按拟合的倾向倾角绘制，用于直观核对产状。
            </div>
            {hole && (
              <div className="tiny muted">
                岩芯直径 {hole.diameter} mm · 基准方位 {hole.refAzimuth}°
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function chunkRanges(a: number, b: number, n: number): [number, number][] {
  const out: [number, number][] = [];
  const step = (b - a) / n;
  for (let i = 0; i < n; i++) out.push([+(a + i * step).toFixed(2), +(Math.min(b, a + (i + 1) * step)).toFixed(2)]);
  return out;
}
