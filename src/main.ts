/** 应用入口: 顶栏、路由、状态栏。 */

import './ui/styles.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import { h, icons, toast, clear } from './ui/dom';
import { store } from './ui/store';
import { seedDemoData, resetAll } from './core/seed';
import { db } from './core/db';
import { emptyState, seedButton } from './ui/common';

import { renderHolesPage } from './pages/holes';
import { renderBoxesPage } from './pages/boxes';
import { renderStitchPage } from './pages/stitch';
import { renderCore3dPage } from './pages/core3d';
import { renderFracturesPage } from './pages/fractures';
import { renderLogPage } from './pages/log';

interface Route {
  key: string;
  label: string;
  icon: () => SVGElement;
  render: (root: HTMLElement) => void | (() => void);
  needsHole: boolean;
}

const ROUTES: Route[] = [
  { key: 'holes', label: '钻孔', icon: icons.holes, render: renderHolesPage, needsHole: false },
  { key: 'boxes', label: '岩芯箱照片', icon: icons.boxes, render: renderBoxesPage, needsHole: true },
  { key: 'stitch', label: '深度拼接', icon: icons.stitch, render: renderStitchPage, needsHole: true },
  { key: 'core3d', label: '三维岩芯', icon: icons.core3d, render: renderCore3dPage, needsHole: true },
  { key: 'fractures', label: '裂隙编录', icon: icons.fracture, render: renderFracturesPage, needsHole: true },
  { key: 'log', label: '柱状图', icon: icons.log, render: renderLogPage, needsHole: true },
];

const app = document.getElementById('app')!;
let disposer: (() => void) | null = null;

function buildShell() {
  const nav = h('nav', { class: 'nav' });
  for (const r of ROUTES) {
    const a = h(
      'a',
      { href: `#${r.key}`, dataset: { route: r.key } },
      r.icon(),
      h('span', {}, r.label),
    );
    nav.appendChild(a);
  }

  const select = h('select', { id: 'bh-select', style: { minWidth: '150px' } });
  select.addEventListener('change', async () => {
    await store.setCurrent(select.value);
  });

  const topbar = h(
    'header',
    { class: 'topbar' },
    h(
      'div',
      { class: 'brand' },
      h('img', { class: 'logo', src: makeLogo(), alt: '' }),
      h('div', {}, h('div', { class: 'title' }, '岩芯编录台'), h('div', { class: 'sub' }, 'CoreLog · 三维展开与产状')),
    ),
    nav,
    h('div', { class: 'spacer' }),
    h('div', { class: 'bh-select' }, h('span', { class: 'muted tiny' }, '当前钻孔'), select),
  );

  const statusDots = h('span', {}, h('i', { class: 'dot' }), h('span', { id: 'status-text' }, '就绪'));
  const statusStats = h('span', { class: 'muted', id: 'status-stats' });
  const statusRight = h('span', { class: 'grow' });
  const statusbar = h('footer', { class: 'statusbar' }, statusDots, statusStats, statusRight, h('span', { id: 'status-clock' }));

  const main = h('main', { class: 'main', id: 'main' });
  app.append(topbar, main, statusbar);
  return { nav, select, main, statusText: statusDots.querySelector('#status-text') as HTMLElement, stats: statusStats };
}

let shell: ReturnType<typeof buildShell>;

function tickClock() {
  const el = document.getElementById('status-clock');
  if (el) el.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function updateChrome() {
  const s = store.state;
  // 导航激活
  for (const a of shell.nav.querySelectorAll('a')) {
    a.classList.toggle('active', a.getAttribute('href') === `#${s.route}`);
  }
  // 钻孔下拉
  const sel = shell.select as HTMLSelectElement;
  if (sel.options.length !== s.boreholes.length || [...sel.options].some((o, i) => o.value !== s.boreholes[i]?.id)) {
    clear(sel);
    for (const b of s.boreholes) sel.appendChild(h('option', { value: b.id }, `${b.name} · ${b.finalDepth}m`));
  }
  sel.value = s.currentId ?? '';
  sel.disabled = s.boreholes.length === 0;
  // 状态栏
  (shell.stats as HTMLElement).textContent = s.boreholes.length
    ? `${s.boreholes.length} 孔 · 当前 ${s.boxes.length} 箱 · ${s.fractures.length} 裂隙`
    : '无数据';
}

function renderRoute() {
  const s = store.state;
  const route = ROUTES.find((r) => r.key === s.route) ?? ROUTES[0];
  if (disposer) {
    try {
      disposer();
    } catch {
      /* ignore */
    }
    disposer = null;
  }
  clear(shell.main);
  if (route.needsHole && !s.currentId) {
    shell.main.appendChild(
      emptyState(
        '尚未载入钻孔',
        '岩芯编录需要钻孔数据。载入内置的三个测试钻孔(含岩芯箱照片、裂隙与破碎段)。',
        seedButton(async () => {
          await runSeed();
        }),
      ),
    );
    return;
  }
  const root = h('div', { class: 'page' });
  shell.main.appendChild(root);
  disposer = route.render(root) ?? null;
}

async function runSeed() {
  const statusText = shell.statusText;
  statusText.textContent = '正在生成演示数据…';
  const overlay = showSeedOverlay();
  try {
    await seedDemoData((p) => overlay.update(p.step, p.progress));
    await store.init();
    if (store.state.boreholes[0]) await store.setCurrent(store.state.boreholes[0].id);
    overlay.close();
    toast('演示数据载入完成: 3 个钻孔', 'ok', 4000);
    renderRoute();
  } catch (e) {
    overlay.close();
    toast('载入失败: ' + (e instanceof Error ? e.message : String(e)), 'err', 6000);
  } finally {
    statusText.textContent = '就绪';
  }
}

function showSeedOverlay() {
  const bar = h('i', { style: { width: '0%' } });
  const label = h('div', { class: 'muted tiny', style: { marginBottom: '8px' } }, '准备中…');
  const box = h(
    'div',
    { style: { position: 'fixed', inset: '0', background: 'rgba(8,10,12,0.78)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200 } },
    h(
      'div',
      { class: 'card', style: { width: '420px' } },
      h('div', { class: 'card-h' }, h('span', { class: 't' }, '生成测试岩芯照片')),
      h('div', { class: 'card-b' }, label, h('div', { class: 'progress' }, bar)),
    ),
  );
  document.body.appendChild(box);
  return {
    update(step: string, progress: number) {
      label.textContent = step;
      bar.style.width = `${Math.round(progress * 100)}%`;
    },
    close() {
      box.remove();
    },
  };
}

function makeLogo(): string {
  const svgStr = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="7" fill="#12313a"/>
    <rect x="6" y="6" width="20" height="20" rx="3" fill="#1d4550"/>
    <path d="M6 13h20M6 19h20" stroke="#5ec8d8" stroke-width="1.2" opacity="0.65"/>
    <path d="M8 17c3-4 6 4 9 1s5-3 7-6" stroke="#e0a44a" stroke-width="1.8" fill="none" stroke-linecap="round"/>
    <circle cx="24.5" cy="8.5" r="2.2" fill="#5ec8d8"/>
  </svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svgStr);
}

async function init() {
  shell = buildShell();
  await store.init();

  // 首次运行自动提示 (不自动生成, 避免卡顿)
  store.subscribe(() => {
    updateChrome();
  });
  let lastRoute = '';
  store.subscribe((s) => {
    if (s.route !== lastRoute) {
      lastRoute = s.route;
      updateChrome();
      renderRoute();
    }
  });
  // 数据变化时若在同一页面也重绘 (轻量: 仅在关键计数变化时)
  let lastSig = '';
  store.subscribe((s) => {
    const sig = `${s.currentId}|${s.boxes.length}|${s.cells.length}|${s.fractures.length}|${s.litho.length}|${s.survey.length}`;
    if (sig !== lastSig && lastSig !== '') {
      lastSig = sig;
      if (!s.loading) renderRoute();
    } else {
      lastSig = sig;
    }
  });

  updateChrome();
  renderRoute();
  tickClock();
  setInterval(tickClock, 1000);

  // 键盘路由
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
    const idx = Number(e.key);
    if (idx >= 1 && idx <= ROUTES.length && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      location.hash = ROUTES[idx - 1].key;
    }
  });

  // 暴露调试钩子
  (window as unknown as Record<string, unknown>).__corelog = { store, db, seed: runSeed, reset: resetAll };
}

init().catch((e) => {
  console.error(e);
  toast('初始化失败: ' + (e instanceof Error ? e.message : String(e)), 'err', 8000);
});
