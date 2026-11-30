import { useEffect, useMemo, useRef, useState } from 'react';
import { useFullState } from '../ui/hooks';
import { store } from '../state/store';
import { BoxPhoto, Hole } from '../model/types';
import { IconPhoto, IconPlay, IconRefresh, IconZoomIn, IconZoomOut, IconLayers, IconWarn, IconCheck, IconCrosshair } from '../ui/icons';
import { workerPool } from '../workers/pool';
import { detectCellGrid } from '../core/processing';
import { GridDetection } from '../core/processing';

/** 岩芯箱照片：浏览、自动切格、透视校正预览 */
export function BoxesPage({ holeId }: { holeId: string | null }) {
  const st = useFullState();
  const hole = st.holes.find((h) => h.id === holeId) ?? null;
  const boxes = useMemo(() => st.boxes.filter((b) => b.holeId === holeId).sort((a, b) => a.boxNo - b.boxNo), [st.boxes, holeId]);
  const [boxNo, setBoxNo] = useState(1);
  const [photo, setPhoto] = useState<{ data: Uint8ClampedArray; width: number; height: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [grid, setGrid] = useState<GridDetection | null>(null);
  const [detectMs, setDetectMs] = useState<number | null>(null);
  const [showGrid, setShowGrid] = useState(true);
  const [showQuad, setShowQuad] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  const box = boxes.find((b) => b.boxNo === boxNo) ?? boxes[0];

  // 生成照片
  useEffect(() => {
    if (!box) {
      setPhoto(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setGrid(null);
    (async () => {
      const t0 = performance.now();
      const p = await store.getBoxPhoto(box);
      if (cancelled) return;
      setPhoto(p);
      setLoading(false);
      // 自动检测
      const res = await workerPool().request({ type: 'detect', img: { data: p.data, width: p.width, height: p.height } });
      if (cancelled || res.type !== 'detect') return;
      setGrid(res.grid as GridDetection);
      setDetectMs(Math.round(performance.now() - t0));
    })().catch((e) => {
      if (!cancelled) {
        store.log(`照片生成失败：${String(e)}`, 'error');
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [box?.id]);

  // 绘制
  useEffect(() => {
    const cv = canvasRef.current;
    const wrap = wrapRef.current;
    if (!cv || !wrap) return;
    const dpr = window.devicePixelRatio || 1;
    const W = wrap.clientWidth;
    const H = wrap.clientHeight;
    cv.width = W * dpr;
    cv.height = H * dpr;
    cv.style.width = `${W}px`;
    cv.style.height = `${H}px`;
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    // 背景网格
    ctx.fillStyle = '#0d0c0b';
    ctx.fillRect(0, 0, W, H);
    if (!photo) return;
    const img = new ImageData(new Uint8ClampedArray(photo.data), photo.width, photo.height);
    const tmp = document.createElement('canvas');
    tmp.width = photo.width;
    tmp.height = photo.height;
    tmp.getContext('2d')!.putImageData(img, 0, 0);

    const fit = Math.min(W / photo.width, H / photo.height);
    const scale = fit * zoom;
    const dw = photo.width * scale;
    const dh = photo.height * scale;
    const ox = (W - dw) / 2 + pan.x;
    const oy = (H - dh) / 2 + pan.y;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tmp, ox, oy, dw, dh);

    // 检测结果覆盖
    if (grid && showGrid) {
      for (const c of grid.cells) {
        const x = ox + c.box.x * scale;
        const y = oy + c.box.y * scale;
        const w = c.box.w * scale;
        const h = c.box.h * scale;
        ctx.strokeStyle = 'rgba(111, 179, 168, 0.95)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x, y, w, h);
        ctx.fillStyle = 'rgba(111,179,168,0.16)';
        ctx.fillRect(x, y, w, h);
        // 序号
        ctx.fillStyle = 'rgba(10,10,10,0.8)';
        ctx.fillRect(x + 2, y + 2, 26, 15);
        ctx.fillStyle = '#9fe3d6';
        ctx.font = '10px ui-monospace, monospace';
        ctx.fillText(`R${c.row + 1}C${c.col + 1}`, x + 5, y + 13);
        if (showQuad && c.quad) {
          ctx.beginPath();
          c.quad.forEach((p, i) => {
            const px = ox + p.x * scale;
            const py = oy + p.y * scale;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.closePath();
          ctx.strokeStyle = 'rgba(217,154,78,0.95)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
      }
    }
  }, [photo, grid, zoom, pan, showGrid, showQuad]);

  return (
    <div className="page">
      <div className="page-head">
        <IconPhoto size={18} />
        <h1>岩芯箱照片</h1>
        <span className="sub">
          {hole?.name ?? '未选择'} · {boxes.length} 箱
          {grid && ` · 检出 ${grid.cells.length} 格（${grid.rows} 行 × ${grid.cols} 列）`}
        </span>
        <div className="spacer" />
        <div className="row" style={{ gap: 6 }}>
          <select value={boxNo} onChange={(e) => { setBoxNo(+e.target.value); setZoom(1); setPan({ x: 0, y: 0 }); }} style={{ width: 160 }}>
            {boxes.map((b) => (
              <option key={b.id} value={b.boxNo}>
                第 {b.boxNo} 箱 · {b.depthFrom.toFixed(1)}–{b.depthTo.toFixed(1)} m
              </option>
            ))}
          </select>
          <button className="btn ghost icon" onClick={() => setZoom((z) => Math.min(6, z * 1.25))} title="放大">
            <IconZoomIn size={15} />
          </button>
          <button className="btn ghost icon" onClick={() => setZoom((z) => Math.max(0.5, z / 1.25))} title="缩小">
            <IconZoomOut size={15} />
          </button>
          <button className="btn ghost icon" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} title="复位">
            <IconRefresh size={15} />
          </button>
          <span className="sep" />
          <label className="row tiny" style={{ gap: 4, color: 'var(--fg-2)' }}>
            <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} /> 格子
          </label>
          <label className="row tiny" style={{ gap: 4, color: 'var(--fg-2)' }}>
            <input type="checkbox" checked={showQuad} onChange={(e) => setShowQuad(e.target.checked)} /> 校正框
          </label>
        </div>
      </div>
      <div className="page-body flush" style={{ display: 'grid', gridTemplateColumns: '1fr 300px', height: '100%' }}>
        <div
          ref={wrapRef}
          style={{ position: 'relative', overflow: 'hidden', cursor: drag ? 'grabbing' : 'grab', minHeight: 0 }}
          onMouseDown={(e) => setDrag({ x: e.clientX - pan.x, y: e.clientY - pan.y })}
          onMouseMove={(e) => {
            if (drag) setPan({ x: e.clientX - drag.x, y: e.clientY - drag.y });
          }}
          onMouseUp={() => setDrag(null)}
          onMouseLeave={() => setDrag(null)}
          onWheel={(e) => {
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            setZoom((z) => Math.max(0.5, Math.min(6, z * (e.deltaY < 0 ? 1.1 : 0.9))));
          }}
        >
          <canvas ref={canvasRef} style={{ display: 'block' }} />
          {(loading || !photo) && (
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: 'rgba(10,10,10,0.55)', gap: 10 }}>
              <div className="row" style={{ gap: 8 }}>
                <span className="spinner" /> <span className="muted">{loading ? '正在渲染岩芯箱照片…' : '无照片'}</span>
              </div>
            </div>
          )}
          {photo && (
            <div style={{ position: 'absolute', left: 12, bottom: 12 }} className="row">
              <span className="pill mono">{photo.width}×{photo.height}</span>
              <span className="pill mono">缩放 {zoom.toFixed(2)}×</span>
              {detectMs !== null && <span className="pill teal">检测 {detectMs} ms</span>}
            </div>
          )}
        </div>

        <div className="side-panel">
          <div className="toolbar" style={{ borderBottom: '1px solid var(--line)' }}>
            <IconLayers size={14} /> <span style={{ fontWeight: 600 }}>格子清单</span>
            <div className="spacer" />
            <span className="pill">{grid?.cells.length ?? 0}</span>
          </div>
          <div style={{ padding: 10, display: 'grid', gap: 6 }}>
            {grid?.cells.map((c) => {
              const b = box?.cells[c.row * (box.cols) + c.col];
              return (
                <div key={`${c.row}-${c.col}`} className="card" style={{ padding: '7px 10px' }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <span className="mono" style={{ fontSize: 11.5 }}>
                      R{c.row + 1}C{c.col + 1}
                    </span>
                    <span className={`pill ${c.quad ? 'ok' : ''}`}>{c.quad ? <IconCheck size={11} /> : <IconWarn size={11} />} {(c.confidence * 100).toFixed(0)}%</span>
                  </div>
                  <div className="tiny muted mono">
                    {b ? `${b.depthStart.toFixed(2)} – ${b.depthEnd.toFixed(2)} m` : '—'}
                  </div>
                </div>
              );
            })}
          </div>
          <div style={{ marginTop: 'auto', padding: 12, borderTop: '1px solid var(--line)' }}>
            <button
              className="btn primary"
              style={{ width: '100%', justifyContent: 'center' }}
              disabled={!box || loading}
              onClick={async () => {
                if (!box || !photo) return;
                store.set({ busy: 'process' });
                const res = await workerPool().request({
                  type: 'processBox',
                  img: { data: photo.data, width: photo.width, height: photo.height },
                  spec: { stripWidth: 256, cellHeight: 120, deglare: true, flatten: true, whiteBalance: true },
                });
                store.set({ busy: null });
                if (res.type === 'processBox') store.log(`第 ${box.boxNo} 箱处理完成：${res.strips.length} 条带，${res.ms} ms`);
              }}
            >
              <IconPlay size={14} /> 校正并生成条带
            </button>
            <div className="tiny muted" style={{ marginTop: 6, lineHeight: 1.5 }}>
              自动切格 → 透视校正 → 去反光 → 光照/色差拉平，全部在 Web Worker 中完成。
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
