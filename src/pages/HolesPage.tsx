import { useEffect, useMemo, useRef, useState } from 'react';
import { useFullState } from '../ui/hooks';
import { store } from '../state/store';
import { Hole } from '../model/types';
import { IconHole, IconPlus, IconTrash, IconDownload, IconUpload, IconChart } from '../ui/icons';

/** 钻孔列表：全站首页 */
export function HolesPage({ onOpen }: { onOpen: (holeId: string, page?: string) => void }) {
  const st = useFullState();
  const [sel, setSel] = useState<string | null>(st.holes[0]?.id ?? null);
  const [q, setQ] = useState('');
  const holes = useMemo(
    () => st.holes.filter((h) => !q || h.name.includes(q) || String(h.x).includes(q)),
    [st.holes, q],
  );
  const cur = st.holes.find((h) => h.id === sel) ?? holes[0];

  return (
    <div className="page">
      <div className="page-head">
        <IconHole size={18} />
        <h1>钻孔列表</h1>
        <span className="sub">
          {st.holes.length} 个钻孔 · 总进尺 {st.holes.reduce((a, h) => a + (h.depthTo - h.depthFrom), 0).toFixed(0)} m
        </span>
        <div className="spacer" />
        <div className="row" style={{ gap: 6 }}>
          <input placeholder="搜索孔号 / 坐标" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 170 }} />
          <button className="btn" onClick={() => exportAllJSON(st.holes)} title="导出全部钻孔为 JSON">
            <IconDownload size={14} /> 导出
          </button>
          <label className="btn" style={{ cursor: 'pointer' }}>
            <IconUpload size={14} /> 导入
            <input
              type="file"
              accept="application/json"
              style={{ display: 'none' }}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                try {
                  const text = await f.text();
                  const data = JSON.parse(text) as Hole[];
                  for (const h of data) await store.updateHole(h.id, h);
                  store.log(`已导入 ${data.length} 个钻孔`);
                } catch (err) {
                  store.log(`导入失败：${String(err)}`, 'error');
                }
                e.target.value = '';
              }}
            />
          </label>
          <button className="btn primary" onClick={() => onOpen(cur?.id ?? '', 'boxes')}>
            <IconChart size={14} /> 打开
          </button>
        </div>
      </div>
      <div className="page-body">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 340px', gap: 14, alignItems: 'start' }}>
          <div className="card" style={{ minWidth: 0 }}>
            <div className="card-head">
              全部钻孔 <span className="sub">按孔号排序 · 点击行查看详情</span>
            </div>
            <div style={{ maxHeight: 'calc(100vh - 250px)', overflow: 'auto' }}>
              <table className="grid">
                <thead>
                  <tr>
                    <th>孔号</th>
                    <th className="num">孔口 X (E)</th>
                    <th className="num">孔口 Y (N)</th>
                    <th className="num">孔口 Z</th>
                    <th className="num">孔深</th>
                    <th className="num">井斜/方位</th>
                    <th className="num">箱数</th>
                    <th className="num">裂隙</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {holes.map((h) => {
                    const boxes = st.boxes.filter((b) => b.holeId === h.id);
                    const mos = st.mosaics.find((m) => m.holeId === h.id);
                    return (
                      <tr
                        key={h.id}
                        onClick={() => setSel(h.id)}
                        style={{ cursor: 'pointer', background: sel === h.id ? 'var(--accent-soft)' : undefined }}
                      >
                        <td style={{ fontWeight: 600 }}>{h.name}</td>
                        <td className="num">{h.x.toFixed(1)}</td>
                        <td className="num">{h.y.toFixed(1)}</td>
                        <td className="num">{h.elevation.toFixed(1)}</td>
                        <td className="num">{h.depthTo.toFixed(0)} m</td>
                        <td className="num">
                          {h.surveys[h.surveys.length - 1].inc.toFixed(1)}° / {h.surveys[h.surveys.length - 1].azi.toFixed(0)}°
                        </td>
                        <td className="num">{boxes.length}</td>
                        <td className="num">{h.fractures.length}</td>
                        <td>
                          {mos ? (
                            <span className="pill ok">已拼接</span>
                          ) : (
                            <span className="pill">待拼接</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {holes.length === 0 && (
                    <tr>
                      <td colSpan={9} className="muted" style={{ textAlign: 'center', padding: 30 }}>
                        没有匹配的钻孔
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {cur && <HoleDetail h={cur} onOpen={onOpen} />}
        </div>
      </div>
    </div>
  );
}

function HoleDetail({ h, onOpen }: { h: Hole; onOpen: (id: string, p?: string) => void }) {
  const st = useFullState();
  const boxes = st.boxes.filter((b) => b.holeId === h.id);
  const mos = st.mosaics.find((m) => m.holeId === h.id);
  const truth = st.truths.find((t) => t.holeId === h.id);
  const rec = h.fractures.filter((f) => f.truth);
  const avgErr = rec.length
    ? rec.reduce((a, f) => a + Math.abs(f.dip - (f.truth?.dip ?? f.dip)), 0) / rec.length
    : 0;

  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="card">
        <div className="card-head">
          <span style={{ fontSize: 15 }}>{h.name}</span>
          <span className="sub">{h.note}</span>
        </div>
        <div className="card-body col" style={{ gap: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <div className="tiny muted">孔口坐标 (E, N, Z)</div>
              <div className="mono" style={{ fontSize: 13 }}>
                {h.x.toFixed(1)}, {h.y.toFixed(1)}, {h.elevation.toFixed(1)}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div className="tiny muted">总进尺</div>
              <div className="mono" style={{ fontSize: 13 }}>
                {h.depthFrom.toFixed(0)} – {h.depthTo.toFixed(0)} m
              </div>
            </div>
          </div>
          <div>
            <div className="tiny muted" style={{ marginBottom: 4 }}>
              测斜（{h.surveys.length} 站）
            </div>
            <table className="grid">
              <thead>
                <tr>
                  <th className="num">MD</th>
                  <th className="num">井斜</th>
                  <th className="num">方位</th>
                </tr>
              </thead>
              <tbody>
                {h.surveys.map((s, i) => (
                  <tr key={i}>
                    <td className="num">{s.md.toFixed(1)}</td>
                    <td className="num">{s.inc.toFixed(2)}°</td>
                    <td className="num">{s.azi.toFixed(1)}°</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <span className="pill">{boxes.length} 箱</span>
            <span className="pill">{h.litho.length} 段岩性</span>
            <span className="pill">{h.fractures.length} 条裂隙</span>
            {truth && <span className="pill teal">{truth.fractures.length} 条真值</span>}
            {mos && <span className="pill ok">拼接 {mos.buildMs ?? 0} ms</span>}
          </div>
          {rec.length > 0 && (
            <div className="kpi">
              <div className="v">
                {avgErr.toFixed(2)}
                <small>°</small>
              </div>
              <div className="k">与生成真值的平均倾角误差（{rec.length} 条）</div>
            </div>
          )}
          <div className="row" style={{ gap: 6 }}>
            <button className="btn sm" onClick={() => onOpen(h.id, 'boxes')}>
              岩芯箱
            </button>
            <button className="btn sm" onClick={() => onOpen(h.id, 'mosaic')}>
              整孔拼接
            </button>
            <button className="btn sm" onClick={() => onOpen(h.id, 'fractures')}>
              裂隙编录
            </button>
            <button className="btn sm" onClick={() => onOpen(h.id, 'log')}>
              柱状图
            </button>
          </div>
        </div>
      </div>
      <div className="card">
        <div className="card-head">岩性序列</div>
        <div className="card-body" style={{ padding: 0 }}>
          <div style={{ maxHeight: 220, overflow: 'auto' }}>
            <table className="grid">
              <tbody>
                {h.litho.slice(0, 40).map((l) => (
                  <tr key={l.id}>
                    <td style={{ width: 36 }}>
                      <span style={{ display: 'inline-block', width: 14, height: 14, borderRadius: 3, background: l.color }} />
                    </td>
                    <td>{l.lithology}</td>
                    <td className="num muted">
                      {l.top.toFixed(1)}–{l.bottom.toFixed(1)} m
                    </td>
                    <td className="num">{(l.bottom - l.top).toFixed(1)} m</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

function exportAllJSON(holes: Hole[]) {
  const blob = new Blob([JSON.stringify(holes, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'holes.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
