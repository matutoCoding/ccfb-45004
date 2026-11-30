import { useEffect, useMemo, useState } from 'react';
import { useFullState } from './ui/hooks';
import { store } from './state/store';
import { HolesPage } from './pages/HolesPage';
import { BoxesPage } from './pages/BoxesPage';
import { MosaicPage } from './pages/MosaicPage';
import { CorePage } from './pages/CorePage';
import { FracturesPage } from './pages/FracturesPage';
import { LogPage } from './pages/LogPage';
import { SurveyPage } from './pages/SurveyPage';
import { IconHole, IconPhoto, IconStack, IconCube, IconFracture, IconChart, IconGauge, IconSettings, IconRefresh } from './ui/icons';

export type PageKey = 'holes' | 'boxes' | 'mosaic' | 'core' | 'fractures' | 'survey' | 'log';

const NAV: { key: PageKey; label: string; icon: React.ComponentType<{ size?: number }>; num: string; group: string }[] = [
  { key: 'holes', label: '钻孔列表', icon: IconHole, num: '1', group: '数据' },
  { key: 'boxes', label: '岩芯箱照片', icon: IconPhoto, num: '2', group: '数据' },
  { key: 'mosaic', label: '深度拼接', icon: IconStack, num: '3', group: '数据' },
  { key: 'core', label: '三维岩芯', icon: IconCube, num: '4', group: '分析' },
  { key: 'fractures', label: '裂隙编录', icon: IconFracture, num: '5', group: '分析' },
  { key: 'survey', label: '测斜与产状', icon: IconGauge, num: '6', group: '分析' },
  { key: 'log', label: '柱状图', icon: IconChart, num: '7', group: '输出' },
];

export function App() {
  const st = useFullState();
  const [page, setPage] = useState<PageKey>('holes');
  const [toasts, setToasts] = useState<{ id: number; msg: string; level?: 'ok' | 'warn' | 'error' }[]>([]);

  useEffect(() => {
    store.init();
  }, []);

  // 日志 → toast（只弹错误与关键信息）
  useEffect(() => {
    const last = st.log[st.log.length - 1];
    if (!last) return;
    if (last.level === 'error' || last.level === 'warn' || /完成|就绪|导出/.test(last.msg)) {
      const level = last.level === 'error' || last.level === 'warn' ? last.level : undefined;
      setToasts((prev) => [...prev.slice(-3), { id: last.t + Math.random(), msg: last.msg, level }]);
    }
  }, [st.log.length]);

  useEffect(() => {
    if (toasts.length === 0) return;
    const t = setTimeout(() => setToasts((x) => x.slice(1)), 3800);
    return () => clearTimeout(t);
  }, [toasts]);

  const groups = useMemo(() => {
    const g: Record<string, typeof NAV> = {};
    for (const n of NAV) (g[n.group] ??= []).push(n);
    return g;
  }, []);

  if (!st.ready) {
    return (
      <div className="app">
        <div className="header">
          <div className="brand">
            <span className="logo" /> CoreLog Studio
          </div>
        </div>
        <div className="empty" style={{ gridRow: 2 }}>
          <span className="spinner" />
          <div>正在初始化数据库与演示数据…</div>
          <div className="tiny">首次运行会生成三个合成钻孔（含真值），约需数秒</div>
        </div>
      </div>
    );
  }

  const holeId = st.activeHoleId;

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <span className="logo" /> CoreLog Studio <small>岩芯三维展开与编录</small>
        </div>
        <div className="hole-switch">
          <span className="tiny muted">当前钻孔</span>
          <select value={holeId ?? ''} onChange={(e) => store.set({ activeHoleId: e.target.value })}>
            {st.holes.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name} · {h.depthTo.toFixed(0)} m
              </option>
            ))}
          </select>
        </div>
        <div style={{ flex: 1 }} />
        <div className="row tiny muted" style={{ gap: 14 }}>
          <span>
            {st.holes.length} 孔 · {st.boxes.length} 箱
          </span>
          {st.busy && (
            <span className="row" style={{ gap: 6 }}>
              <span className="spinner" /> {st.busy}
            </span>
          )}
        </div>
        <button
          className="btn ghost icon"
          title="重新生成演示数据"
          onClick={async () => {
            if (!confirm('重新生成演示数据？当前裂隙编录将被清除。')) return;
            await store.resetAll();
          }}
        >
          <IconRefresh size={15} />
        </button>
      </header>

      <div className="main">
        <nav className="rail">
          {Object.entries(groups).map(([group, items]) => (
            <div key={group} style={{ display: 'contents' }}>
              <div className="rail-group">{group}</div>
              {items.map((n) => {
                const Icon = n.icon;
                return (
                  <button key={n.key} className={`nav-item ${page === n.key ? 'active' : ''}`} onClick={() => setPage(n.key)}>
                    <span className="nav-ico">
                      <Icon size={16} />
                    </span>
                    {n.label}
                    <span className="num">{n.num}</span>
                  </button>
                );
              })}
            </div>
          ))}
          <div className="rail-foot">
            <div className="row" style={{ gap: 6 }}>
              <IconSettings size={13} /> 设置
            </div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span>像素/米</span>
              <select
                value={st.pxPerMeter}
                onChange={(e) => store.set({ pxPerMeter: +e.target.value })}
                style={{ width: 88, padding: '2px 6px' }}
              >
                <option value={120}>120</option>
                <option value={240}>240</option>
                <option value={360}>360</option>
                <option value={600}>600</option>
              </select>
            </div>
            <div className="tiny" style={{ color: 'var(--fg-3)' }}>
              IndexedDB · v0.1
            </div>
          </div>
        </nav>

        {page === 'holes' && (
          <HolesPage
            onOpen={(id, p) => {
              store.set({ activeHoleId: id });
              if (p) setPage(p as PageKey);
            }}
          />
        )}
        {page === 'boxes' && <BoxesPage holeId={holeId} />}
        {page === 'mosaic' && <MosaicPage holeId={holeId} />}
        {page === 'core' && <CorePage holeId={holeId} />}
        {page === 'fractures' && <FracturesPage holeId={holeId} />}
        {page === 'survey' && <SurveyPage holeId={holeId} />}
        {page === 'log' && <LogPage holeId={holeId} />}
      </div>

      <div className="toast-stack">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.level ?? ''}`}>
            {t.msg}
          </div>
        ))}
      </div>
    </div>
  );
}
