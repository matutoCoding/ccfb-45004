import { useMemo, useState } from 'react';
import { useFullState } from '../ui/hooks';
import { store } from '../state/store';
import { IconGauge, IconRuler, IconDownload, IconCheck } from '../ui/icons';
import { surveyTrajectory, fractureGeometric } from '../core/trajectory';
import { SurveyStation } from '../model/types';
import { makeSurveyTool } from '../core/orientation';

/** 测斜与产状换算：测斜表编辑、轨迹、裂隙真实坐标 */
export function SurveyPage({ holeId }: { holeId: string | null }) {
  const st = useFullState();
  const hole = st.holes.find((h) => h.id === holeId) ?? null;
  const [draft, setDraft] = useState<SurveyStation[] | null>(null);
  const [importText, setImportText] = useState('');
  const [err, setErr] = useState<string | null>(null);

  const stations = draft ?? hole?.surveys ?? [];
  const traj = useMemo(() => (hole ? surveyTrajectory(stations, Math.max(1, (hole.depthTo - hole.depthFrom) / 40)) : []), [stations, hole]);
  const tool = useMemo(() => makeSurveyTool(stations), [stations]);
  const end = traj[traj.length - 1];

  return (
    <div className="page">
      <div className="page-head">
        <IconGauge size={18} />
        <h1>测斜与产状换算</h1>
        <span className="sub">{hole?.name ?? '未选择'} · 最小曲率法轨迹 · 裂隙真产状</span>
        <div className="spacer" />
        <div className="row" style={{ gap: 6 }}>
          <button
            className="btn"
            onClick={() => {
              if (!hole) return;
              setDraft(hole.surveys);
              setErr(null);
            }}
            disabled={!hole || !!draft}
          >
            编辑测斜表
          </button>
          {draft && (
            <>
              <button className="btn ghost sm" onClick={() => setDraft(null)}>
                取消
              </button>
              <button
                className="btn primary sm"
                onClick={async () => {
                  if (!hole) return;
                  await store.updateHole(hole.id, { surveys: draft });
                  setDraft(null);
                  store.log(`${hole.name} 测斜表已更新（${draft.length} 站）`);
                }}
              >
                <IconCheck size={13} /> 保存
              </button>
            </>
          )}
          <button
            className="btn"
            onClick={() => {
              if (!hole) return;
              const header = 'MD(m),Inc(deg),Azi(deg)\n';
              const body = hole.surveys.map((s) => `${s.md},${s.inc},${s.azi}`).join('\n');
              const blob = new Blob([header + body], { type: 'text/csv' });
              const a = document.createElement('a');
              a.href = URL.createObjectURL(blob);
              a.download = `${hole.name}-survey.csv`;
              a.click();
            }}
            disabled={!hole}
          >
            <IconDownload size={13} /> 导出 CSV
          </button>
        </div>
      </div>
      <div className="page-body flush" style={{ display: 'grid', gridTemplateColumns: '330px 1fr 320px', height: '100%' }}>
        <div style={{ overflow: 'auto', borderRight: '1px solid var(--line)', background: 'var(--bg-1)' }}>
          <div className="toolbar">
            <IconRuler size={14} /> <span style={{ fontWeight: 600 }}>测斜站</span>
            <div className="spacer" />
            <button
              className="btn ghost sm"
              onClick={() => {
                const base = draft ?? hole?.surveys ?? [];
                const lastMd = base.length ? base[base.length - 1].md : 0;
                setDraft([...base, { md: +(lastMd + 50).toFixed(1), inc: base.length ? base[base.length - 1].inc : 0, azi: base.length ? base[base.length - 1].azi : 0 }]);
              }}
            >
              + 加一站
            </button>
          </div>
          <table className="grid">
            <thead>
              <tr>
                <th className="num">MD (m)</th>
                <th className="num">井斜 (°)</th>
                <th className="num">方位 (°)</th>
              </tr>
            </thead>
            <tbody>
              {stations.map((s, i) => (
                <tr key={i}>
                  <td className="num">
                    {draft ? (
                      <input
                        type="number"
                        value={s.md}
                        onChange={(e) => {
                          const v = +e.target.value;
                          setDraft(draft.map((x, k) => (k === i ? { ...x, md: v } : x)));
                        }}
                        style={{ width: 72, padding: '2px 4px' }}
                      />
                    ) : (
                      s.md.toFixed(1)
                    )}
                  </td>
                  <td className="num">
                    {draft ? (
                      <input
                        type="number"
                        step={0.1}
                        value={s.inc}
                        onChange={(e) => {
                          const v = +e.target.value;
                          setDraft(draft.map((x, k) => (k === i ? { ...x, inc: v } : x)));
                        }}
                        style={{ width: 66, padding: '2px 4px' }}
                      />
                    ) : (
                      s.inc.toFixed(2)
                    )}
                  </td>
                  <td className="num">
                    {draft ? (
                      <input
                        type="number"
                        step={1}
                        value={s.azi}
                        onChange={(e) => {
                          const v = +e.target.value;
                          setDraft(draft.map((x, k) => (k === i ? { ...x, azi: v } : x)));
                        }}
                        style={{ width: 66, padding: '2px 4px' }}
                      />
                    ) : (
                      s.azi.toFixed(1)
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ padding: 12, display: 'grid', gap: 8 }}>
            <div className="tiny muted">批量导入（每行：MD, 井斜, 方位）</div>
            <textarea
              rows={5}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder={'0, 0, 0\n100, 3.2, 45\n200, 6.5, 62'}
              className="mono"
              style={{ fontSize: 11.5 }}
            />
            <button
              className="btn sm"
              onClick={() => {
                try {
                  const rows = importText
                    .split(/\n/)
                    .map((l) => l.trim())
                    .filter(Boolean)
                    .map((l) => l.split(/[,\s;]+/).map(Number))
                    .filter((r) => r.length >= 3 && r.every((x) => Number.isFinite(x)));
                  if (rows.length < 2) throw new Error('至少需要 2 行有效数据');
                  const s = rows.map((r) => ({ md: r[0], inc: r[1], azi: r[2] })).sort((a, b) => a.md - b.md);
                  setDraft(s);
                  setErr(null);
                  store.log(`已解析 ${s.length} 个测斜站`);
                } catch (e) {
                  setErr(String(e instanceof Error ? e.message : e));
                }
              }}
            >
              解析并预览
            </button>
            {err && <div className="tiny" style={{ color: 'var(--danger)' }}>{err}</div>}
          </div>
        </div>

        <div style={{ position: 'relative', overflow: 'hidden', minHeight: 0 }}>
          <TrajectoryCanvas traj={traj} depthTo={hole?.depthTo ?? 100} />
        </div>

        <div className="side-panel" style={{ width: 'auto', borderLeft: '1px solid var(--line)', borderRight: 'none' }}>
          <div className="toolbar">
            <IconGauge size={14} /> <span style={{ fontWeight: 600 }}>孔底偏差</span>
          </div>
          <div className="card-body col" style={{ gap: 8 }}>
            {end && (
              <>
                <div className="kpis" style={{ gridTemplateColumns: '1fr 1fr' }}>
                  <div className="kpi">
                    <div className="v" style={{ fontSize: 18 }}>
                      {end.tvd.toFixed(1)}
                      <small>m</small>
                    </div>
                    <div className="k">孔底垂深 TVD</div>
                  </div>
                  <div className="kpi">
                    <div className="v" style={{ fontSize: 18 }}>
                      {end.displacement.toFixed(1)}
                      <small>m</small>
                    </div>
                    <div className="k">水平位移</div>
                  </div>
                  <div className="kpi">
                    <div className="v" style={{ fontSize: 15 }}>
                      {end.displacementAzimuth.toFixed(0)}°
                    </div>
                    <div className="k">位移方位</div>
                  </div>
                  <div className="kpi">
                    <div className="v" style={{ fontSize: 15 }}>
                      {tool.axisAt(end.md).map((v) => v.toFixed(2)).join(',')}
                    </div>
                    <div className="k">孔底轴向</div>
                  </div>
                </div>
              </>
            )}
          </div>
          <div className="toolbar">
            <IconRuler size={14} /> <span style={{ fontWeight: 600 }}>裂隙真产状</span>
          </div>
          <div style={{ overflow: 'auto', maxHeight: '50%' }}>
            <table className="grid">
              <thead>
                <tr>
                  <th className="num">深度</th>
                  <th className="num">倾角</th>
                  <th className="num">倾向</th>
                  <th className="num">与轴夹角</th>
                </tr>
              </thead>
              <tbody>
                {(hole?.fractures ?? []).slice(0, 200).map((f) => {
                  const axis = tool.axisAt(f.depth);
                  const g = fractureGeometric(f, axis);
                  return (
                    <tr key={f.id}>
                      <td className="num">{f.depth.toFixed(1)}</td>
                      <td className="num">{f.dip.toFixed(1)}°</td>
                      <td className="num">{f.dipDir.toFixed(0)}°</td>
                      <td className="num">{g.angleToAxis.toFixed(1)}°</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="card-body tiny muted" style={{ lineHeight: 1.65 }}>
            产状由展开图正弦拟合反算，已按该深度孔轴方向（测斜插值）与基准线方位换算到地理坐标；
            「与轴夹角」为面法向与孔轴夹角，接近 0° 表示面近水平。
          </div>
        </div>
      </div>
    </div>
  );
}

function TrajectoryCanvas({ traj, depthTo }: { traj: ReturnType<typeof surveyTrajectory>; depthTo: number }) {
  const W = 600;
  const H = 460;
  if (traj.length === 0) return <div className="empty">无测斜数据</div>;
  const maxE = Math.max(1, ...traj.map((t) => Math.abs(t.easting)));
  const maxN = Math.max(1, ...traj.map((t) => Math.abs(t.northing)));
  const spanE = Math.max(maxE, maxN) * 1.25;
  const cx = W / 2;
  const cy = H / 2;
  const sc = Math.min(W, H) / 2 / spanE;
  return (
    <svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} style={{ display: 'block', background: '#0e0d0c' }}>
      {/* 网格（每 10m 水平） */}
      {Array.from({ length: 11 }, (_, i) => {
        const step = spanE / 2.5;
        const g = (i - 5) * step * sc;
        return (
          <g key={i}>
            <line x1={cx + g} y1={20} x2={cx + g} y2={H - 20} stroke="#2a2722" strokeWidth={1} />
            <line x1={20} y1={cy + g} x2={W - 20} y2={cy + g} stroke="#2a2722" strokeWidth={1} />
          </g>
        );
      })}
      <line x1={cx} y1={30} x2={cx} y2={H - 30} stroke="#463f35" strokeDasharray="4 4" />
      <line x1={30} y1={cy} x2={W - 30} y2={cy} stroke="#463f35" strokeDasharray="4 4" />
      <text x={cx + 6} y={34} fill="#8f887c" fontSize={11}>
        北 N
      </text>
      <text x={W - 26} y={cy - 6} fill="#8f887c" fontSize={11}>
        东 E
      </text>
      {/* 轨迹 */}
      <polyline
        points={traj.map((t) => `${cx + t.easting * sc},${cy - t.northing * sc}`).join(' ')}
        fill="none"
        stroke="#d99a4e"
        strokeWidth={2.4}
        strokeLinejoin="round"
      />
      {traj.map((t, i) =>
        i % Math.max(1, Math.floor(traj.length / 12)) === 0 ? (
          <circle key={i} cx={cx + t.easting * sc} cy={cy - t.northing * sc} r={2.6} fill="#d99a4e" />
        ) : null,
      )}
      <text x={cx} y={H - 8} fill="#635d54" fontSize={10} textAnchor="middle">
        平面投影 · 水平位移比例 1:{Math.round(1 / (sc / 10))}（每 {spanE.toFixed(0)} m 对应宽度）
      </text>
      <text x={12} y={20} fill="#8f887c" fontSize={11}>
        孔深 {depthTo.toFixed(0)} m
      </text>
    </svg>
  );
}
