/**
 * 三维岩芯页。用 WebGL2 把展开图纹理卷成圆柱。
 * 支持: 旋转/缩放/拖动, 显示裂隙迹线, 切换"贴纹理 / 示意"。
 */

import { h, clear } from '../ui/dom';
import { store } from '../ui/store';
import { db } from '../core/db';
import { CORE_CIRC_MM } from '../core/config';
import { drawCellCrop } from '../core/cellCrop';
import {
  createGL,
  buildCylinder,
  perspective,
  lookAt,
  rotationY,
  rotationX,
  scaling,
  mul4,
} from '../webgl/core3d';

export function renderCore3dPage(root: HTMLElement): () => void {
  let disposed = false;
  const hole = store.current!;

  const head = h('div', { class: 'row', style: { padding: '8px 14px', borderBottom: '1px solid var(--line)', background: 'var(--bg-1)', gap: '10px' } });
  const stage = h('div', { class: 'grow', style: { position: 'relative', minHeight: 0, background: 'radial-gradient(circle at 50% 40%, #171b20, #0b0d10)' } });
  const canvas = h('canvas', { style: { position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: 'grab' } });
  const hud = h('div', { style: { position: 'absolute', left: '14px', bottom: '14px', pointerEvents: 'none' } });
  const side = h('div', { class: 'scroll', style: { width: '280px', flex: '0 0 280px', borderLeft: '1px solid var(--line)', background: 'var(--bg-1)', padding: '12px' } });
  stage.append(canvas, hud);
  root.append(head, h('div', { class: 'row', style: { flex: 1, minHeight: 0, alignItems: 'stretch' } }, stage, side));

  const glctx = createGL(canvas);
  if (!glctx) {
    stage.appendChild(h('div', { class: 'empty-state' }, h('div', { class: 'big' }, '此浏览器不支持 WebGL2'), h('div', {}, '请使用最新版 Chrome / Edge / Firefox。')));
    return () => {};
  }

  const state = {
    yaw: 0.6,
    pitch: -0.2,
    dist: 3.0,
    windowTop: 0,
    windowDepth: 12,
    texture: true,
    showTraces: true,
    glow: true,
  };

  // 纹理: 当前窗口的整孔拼接 (含标尺) 作为圆柱贴图
  let tex: WebGLTexture | null = null;
  let texReady = false;

  const { gl, program, uniforms } = glctx;
  const cyl = glctx;
  buildCylinder(gl, cyl, 96, 96);

  const texCanvas = document.createElement('canvas');

  async function buildTexture() {
    const top = state.windowTop;
    const bot = top + state.windowDepth;
    // 水平 (圆周) 分辨率固定较高以提高清晰度; 垂直受 MAX_TEXTURE_SIZE 限制, 随窗口深度自适应
    const maxDim = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, 8192);
    const W = Math.min(maxDim, Math.round(CORE_CIRC_MM * 4)); // 4 px/mm ≈ 800px 周长
    // 垂直分辨率: 沿深度约 200 px/m (清晰), 再 clamp 到纹理上限
    let H = Math.round(state.windowDepth * 200);
    if (H > maxDim) H = maxDim;
    texCanvas.width = W;
    texCanvas.height = H;
    const ctx = texCanvas.getContext('2d')!;
    ctx.fillStyle = '#2a2d31';
    ctx.fillRect(0, 0, W, H);
    const cells = store.state.cells.filter((c) => c.topDepth + c.lengthM > top && c.topDepth < bot);
    for (const c of cells) {
      const box = store.state.boxes.find((b) => b.id === c.boxId);
      const y = ((c.topDepth - top) / state.windowDepth) * H;
      const hh = (c.lengthM / state.windowDepth) * H;
      if (box?.photoKey && c.state !== 'noground') {
        const rec = await db.photo(box.photoKey);
        if (rec) {
          const bmp = await createImageBitmap(rec.blob);
          const off = document.createElement('canvas');
          off.width = W;
          off.height = Math.max(8, Math.round(hh));
          drawCellCrop(off.getContext('2d')!, bmp as unknown as CanvasImageSource & { width: number; height: number }, c.row, c.col, off.width, off.height);
          ctx.drawImage(off, 0, y);
          bmp.close();
        }
      }
      if (c.state !== 'core') {
        ctx.fillStyle = c.state === 'noground' ? 'rgba(30,34,40,0.75)' : 'rgba(200,70,50,0.3)';
        ctx.fillRect(0, y, W, hh);
      }
    }
    if (disposed) return;
    if (!tex) tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texCanvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    texReady = true;
    render();
    hud.textContent = `窗口 ${top.toFixed(0)}–${bot.toFixed(0)} m · 纹理 ${W}×${H}`;
  }

  // ---- 渲染循环 ----
  function render() {
    if (disposed) return;
    const W = stage.clientWidth;
    const H = stage.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.05, 0.06, 0.075, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(program);

    const aspect = W / Math.max(1, H);
    const proj = perspective((45 * Math.PI) / 180, aspect, 0.02, 100);
    const view = lookAt([0, 0, state.dist], [0, 0, 0], [0, 1, 0]);
    // 圆柱网格沿 y 从 0 到 -1。先平移到以原点为中心 (y+0.5), 再缩放成长度 cylLen、半径 rad。
    const cylLen = 1.9;
    const rad = 0.42;
    let model = rotationY(state.yaw);
    model = mul4(rotationX(state.pitch), model);
    model = mul4(model, scaling(rad, cylLen, rad));
    model = mul4(model, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.5, 0, 1]));
    gl.uniformMatrix4fv(uniforms.uProj, false, proj);
    gl.uniformMatrix4fv(uniforms.uView, false, view);
    gl.uniformMatrix4fv(uniforms.uModel, false, model);
    gl.uniform3f(uniforms.uLight, 0.4, 0.6, 1.0);
    gl.uniform1f(uniforms.uRadius, rad);
    gl.uniform1f(uniforms.uOverlayA, 0);
    gl.uniform3f(uniforms.uOverlay, 0, 0, 0);
    if (tex && texReady && state.texture) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(uniforms.uTex, 0);
      gl.uniform1f(uniforms.uHasTex, 1);
    } else {
      gl.uniform1f(uniforms.uHasTex, 0);
    }
    gl.bindVertexArray(cyl.vao);
    gl.drawElements(gl.TRIANGLES, cyl.count, gl.UNSIGNED_INT, 0);
  }

  // ---- 交互 ----
  let dragging = false;
  let lx = 0;
  let ly = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lx = e.clientX;
    ly = e.clientY;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointerup', (e) => {
    dragging = false;
    canvas.releasePointerCapture(e.pointerId);
    canvas.style.cursor = 'grab';
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    state.yaw += (e.clientX - lx) * 0.01;
    state.pitch = clamp(state.pitch + (e.clientY - ly) * 0.008, -1.2, 1.2);
    lx = e.clientX;
    ly = e.clientY;
    render();
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    state.dist = clamp(state.dist * (e.deltaY > 0 ? 1.08 : 0.925), 1.4, 9);
    render();
  }, { passive: false });

  // ---- 顶栏 ----
  function buildHead() {
    clear(head);
    head.append(
      h('span', { class: 'tiny muted' }, '深度窗口'),
      h('input', {
        type: 'range',
        min: '0',
        max: String(Math.max(0, hole.finalDepth - 2)),
        step: '1',
        value: String(state.windowTop),
        style: { width: '160px' },
        oninput: (e: Event) => {
          state.windowTop = Number((e.target as HTMLInputElement).value);
          (head.querySelector('#win-label') as HTMLElement).textContent = `${state.windowTop}–${state.windowTop + state.windowDepth} m`;
        },
        onchange: () => buildTexture(),
      }),
      h('span', { class: 'mono tiny', id: 'win-label' }, `${state.windowTop}–${state.windowTop + state.windowDepth} m`),
      h('span', { class: 'tiny muted' }, '窗长'),
      h('select', {
        onchange: (e: Event) => {
          state.windowDepth = Number((e.target as HTMLSelectElement).value);
          buildTexture();
        },
      }, ...[2, 5, 12, 30].map((v) => h('option', { value: String(v), selected: v === state.windowDepth ? true : false }, `${v} m`))),
      h('div', { class: 'grow' }),
      toggle('贴纹理', state.texture, (v) => {
        state.texture = v;
        render();
      }),
      toggle('裂隙迹线', state.showTraces, (v) => {
        state.showTraces = v;
        render();
      }),
    );
  }

  function toggle(label: string, on: boolean, set: (v: boolean) => void) {
    const b = h('button', { class: on ? 'small primary' : 'small ghost' }, label);
    b.addEventListener('click', () => {
      set(!on);
      b.className = !on ? 'small primary' : 'small ghost';
    });
    return b;
  }

  // ---- 侧栏: 裂隙与说明 ----
  function buildSide() {
    clear(side);
    const top = state.windowTop;
    const bot = top + state.windowDepth;
    const vis = store.state.fractures.filter((f) => f.depth >= top && f.depth <= bot);
    side.append(
      h('div', { class: 'tiny muted' }, '操作'),
      h('div', { class: 'tiny', style: { lineHeight: 1.7, color: 'var(--fg-1)' } }, '拖动旋转 · 滚轮缩放 · 展开图卷回圆柱后可直接观察裂隙与破碎段的真实空间关系。'),
      h('hr', { class: 'sep' }),
      h('div', { class: 'row' }, h('span', { class: 'tiny muted' }, '窗口内裂隙'), h('span', { class: 'grow' }), h('span', { class: 'pill accent' }, String(vis.length))),
    );
    const list = h('div', { style: { marginTop: '8px' } });
    for (const f of vis.slice(0, 60)) {
      list.appendChild(
        h('div', { class: 'row', style: { padding: '3px 0', borderBottom: '1px solid var(--line)', gap: '6px' } },
          h('span', { class: 'mono tiny', style: { width: '46px' } }, f.depth.toFixed(1)),
          h('span', { class: 'mono tiny', style: { color: 'var(--accent)', width: '42px' } }, `${f.attitude.dip.toFixed(0)}°`),
          h('span', { class: 'mono tiny', style: { width: '44px' } }, `${f.attitude.dipDir.toFixed(0)}°`),
        ),
      );
    }
    side.appendChild(list);
  }

  const ro = new ResizeObserver(() => render());
  ro.observe(stage);
  buildHead();
  buildSide();
  buildTexture();

  return () => {
    disposed = true;
    ro.disconnect();
    const lose = gl.getExtension('WEBGL_lose_context');
    lose?.loseContext();
  };
}

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}
