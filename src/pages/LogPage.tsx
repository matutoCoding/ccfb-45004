import { useEffect, useMemo, useRef, useState } from 'react';
import { useFullState } from '../ui/hooks';
import { store } from '../state/store';
import { IconChart, IconDownload, IconLayers, IconRuler } from '../ui/icons';
import { buildMosaic, DEFAULT_MOSAIC_OPTIONS } from '../core/mosaic';
import { computeRqd, DEFAULT_RQD } from '../core/rqd';
import { detectGaps } from '../core/strip';
import { computeLayout, logHeight, renderLog, DARK_THEME, LIGHT_THEME } from '../viz/LogRenderer';
import { exportLogPdf } from '../viz/pdf';

/** 柱状图：岩性 / 岩芯 / 裂隙 / RQD，可导出 PDF */
export function LogPage({ holeId }: { holeId: string | null }) {
  const st = useFullState();
  const hole = st.holes.find((h) => h.id === holeId) ?? null;
  const [pxPerMeter, setPxPerMeter] = useState(34);
  const [light, setLight] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [buildMs, setBuildMs] = useState<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const coreCanvas = useRef<HTMLCanvasElement | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [prepared, setPrepared] = useState<{ rqd: ReturnType<typeof computeRqd>; gaps: { top: number; bottom: number }[] } | null>(null);

  const theme = light ? LIGHT_THEME : DARK_THEME;
  const layout = useMemo(() => computeLayout(760), []);

  // 准备岩芯条纹图与 RQD
  useEffect(() => {
    if (!hole) return;
    let cancelled = false;
    (async () => {
      const t0 = performance.now();
      const strips = await store.getStrips(hole.id);
      // 岩芯图像道：低分辨率拼接（宽度 96，足以看清色带）
      const m = buildMosaic(strips, {
        ...DEFAULT_MOSAIC_OPTIONS,
        depthFrom: hole.depthFrom,
        depthTo: hole.depthTo,
        pxPerMeter: 60,
        width: 96,
        fillGaps: true,
        gapColor: light ? [221, 216, 204] : [43, 40, 35],
      });
      const c = document.createElement('canvas');
      c.width = m.img.width;
      c.height = m.img.height;
      c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(m.img.data), m.img.width, m.img.height), 0, 0);
      coreCanvas.current = c;
      const rqd = computeRqd(strips, { ...DEFAULT_RQD, runLength: 3 });
      const gaps: { top: number; bottom: number }[] = [];
      for (const s of strips) gaps.push(...detectGaps(s));
      const merged: { top: number; bottom: number }[] = [];
      for (const g of gaps.sort((a, b) => a.top - b.top)) {
        const last = merged[merged.length - 1];
        if (last && g.top - last.bottom < 0.25) last.bottom = Math.max(last.bottom, g.bottom);
        else merged.push({ ...g });
      }
      if (cancelled) return;
      setPrepared({ rqd, gaps: merged });
      setBuildMs(Math.round(performance.now() - t0));
    })();
    return () => {
      cancelled = true;
    };
  }, [holeId, light]);

  // 绘制：超长柱状图用"分片渲染 + 纵向滚动"，避免超过 Canvas 最大尺寸
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !hole || !prepared) return;
    const fullH = logHeight(hole.depthFrom, hole.depthTo, pxPerMeter, layout);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // 单张 canvas 的高度上限（Chrome 约 32767 px；留足余量）
    const MAX_CANVAS = 16000;
    const scale = Math.min(1, MAX_CANVAS / (fullH * dpr));
    const effDpr = dpr * scale;
    cv.width = layout.width * effDpr;
    cv.height = Math.round(fullH * effDpr);
    cv.style.width = `${layout.width}px`;
    cv.style.height = `${fullH}px`;
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(effDpr, 0, 0, effDpr, 0, 0);
    renderLog(
      ctx,
      { hole, depthFrom: hole.depthFrom, depthTo: hole.depthTo, rqd: prepared.rqd, coreImage: coreCanvas.current, gaps: prepared.gaps },
      layout,
      pxPerMeter,
      { theme, showGrid: true },
    );
    if (scale < 1) store.log(`柱状图较长，已按 ${(scale * 100).toFixed(0)}% 缩放渲染以适配画布上限`, 'info');
  }, [hole, prepared, pxPerMeter, light, layout, theme]);

  const doExport = async () => {
    if (!hole || !prepared) return;
    setExporting(true);
    try {
      await exportLogPdf({
        hole,
        rqd: prepared.rqd,
        gaps: prepared.gaps,
        coreImage: coreCanvas.current,
      });
      store.log(`已导出 ${hole.name} 柱状图 PDF`);
    } catch (e) {
      store.log(`PDF 导出失败：${String(e)}`, 'error');
    }
    setExporting(false);
  };

  const kpi = useMemo(() => {
    if (!prepared) return null;
    const avg = prepared.rqd.reduce((a, r) => a + r.rqd, 0) / Math.max(1, prepared.rqd.length);
    return { avg, runs: prepared.rqd.length, gaps: prepared.gaps.length, frac: hole?.fractures.length ?? 0 };
  }, [prepared, hole]);

  return (
    <div className="page">
      <div className="page-head">
        <IconChart size={18} />
        <h1>钻孔柱状图</h1>
        <span className="sub">{hole?.name ?? '未选择'} · 岩性 · 岩芯 · 裂隙 · RQD</span>
        <div className="spacer" />
        <div className="row" style={{ gap: 8 }}>
          <label className="row tiny" style={{ gap: 4, color: 'var(--fg-2)' }}>
            纵向比例
            <select value={pxPerMeter} onChange={(e) => setPxPerMeter(+e.target.value)} style={{ width: 96 }}>
              <option value={12}>1:1000</option>
              <option value={24}>1:500</option>
              <option value={34}>1:350</option>
              <option value={48}>1:250</option>
              <option value={70}>1:170</option>
            </select>
          </label>
          <label className="row tiny" style={{ gap: 4, color: 'var(--fg-2)' }}>
            <input type="checkbox" checked={light} onChange={(e) => setLight(e.target.checked)} /> 浅色（打印）
          </label>
          <button className="btn primary" onClick={doExport} disabled={!hole || !prepared || exporting}>
            {exporting ? <span className="spinner" /> : <IconDownload size={14} />} 导出 PDF
          </button>
        </div>
      </div>
      <div className="page-body flush" style={{ display: 'grid', gridTemplateColumns: '1fr 280px', height: '100%' }}>
        <div ref={scrollRef} style={{ overflow: 'auto', background: theme.bg, minHeight: 0 }}>
          <canvas ref={canvasRef} style={{ display: 'block', margin: '0 auto' }} />
        </div>
        <div className="side-panel">
          <div className="toolbar">
            <IconLayers size={14} /> <span style={{ fontWeight: 600 }}>统计</span>
          </div>
          <div className="card-body col" style={{ gap: 10 }}>
            {kpi ? (
              <>
                <div className="kpis" style={{ gridTemplateColumns: '1fr 1fr' }}>
                  <div className="kpi">
                    <div className="v">
                      {kpi.avg.toFixed(0)}
                      <small>%</small>
                    </div>
                    <div className="k">平均 RQD</div>
                  </div>
                  <div className="kpi">
                    <div className="v">
                      {kpi.frac}
                      <small>条</small>
                    </div>
                    <div className="k">裂隙</div>
                  </div>
                  <div className="kpi">
                    <div className="v">
                      {kpi.runs}
                      <small>回次</small>
                    </div>
                    <div className="k">RQD 统计段</div>
                  </div>
                  <div className="kpi">
                    <div className="v">
                      {kpi.gaps}
                      <small>段</small>
                    </div>
                    <div className="k">缺芯/破碎</div>
                  </div>
                </div>
                {buildMs !== null && (
                  <div className="row tiny muted">
                    <IconRuler size={12} /> 数据准备 {buildMs} ms
                  </div>
                )}
                <div style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
                  <div className="tiny muted" style={{ marginBottom: 6 }}>
                    RQD 分段（每 3 m）
                  </div>
                  <div style={{ maxHeight: 320, overflow: 'auto', display: 'grid', gap: 2 }}>
                    {prepared?.rqd.map((r) => (
                      <div key={r.top} className="row" style={{ justifyContent: 'space-between', padding: '3px 6px', background: 'var(--bg-2)', borderRadius: 4 }}>
                        <span className="mono tiny">
                          {r.top.toFixed(0)}–{r.bottom.toFixed(0)}
                        </span>
                        <span className="pill mono tiny" style={{ minWidth: 46, justifyContent: 'center' }}>
                          {r.rqd.toFixed(0)}%
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="row">
                <span className="spinner" /> <span className="muted tiny">正在计算 RQD…</span>
              </div>
            )}
            <div className="tiny muted" style={{ lineHeight: 1.65, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
              RQD = 长度 ≥ 10 cm 的完整岩芯累计长度 ÷ 回次长度 × 100%。
              缺芯与破碎段按亮度/纹理自动判定，不计入完整段。
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
