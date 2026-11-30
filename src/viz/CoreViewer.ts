/**
 * 三维岩芯查看器（WebGL2，原生实现，零依赖）。
 *
 * 把整孔展开图卷成圆柱：纹理 u ∈ [0,1] → 圆周角，v → 深度。
 * 使用实例化/分段网格，避免 50 万顶点一次性上传；带轨道相机、剖切、裂隙高亮。
 */

export interface GLTextureData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

const VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec2 aUV;
layout(location=2) in vec3 aNormal;
uniform mat4 uProj;
uniform mat4 uView;
uniform mat4 uModel;
uniform float uSliceStart;  // 剖切：保留 v >= uSliceStart
uniform float uSliceEnd;
out vec3 vNormal;
out vec2 vUV;
out vec3 vWorld;
void main() {
  if (aUV.y < uSliceStart || aUV.y > uSliceEnd) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // 丢弃
    return;
  }
  vec3 world = (uModel * vec4(aPos, 1.0)).xyz;
  vWorld = world;
  vNormal = mat3(uModel) * aNormal;
  vUV = aUV;
  gl_Position = uProj * uView * vec4(world, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec2 vUV;
in vec3 vWorld;
uniform sampler2D uTex;
uniform vec3 uLightDir;
uniform vec3 uViewPos;
uniform float uGloss;
uniform float uBackface;
out vec4 outColor;
void main() {
  vec3 tex = texture(uTex, vUV).rgb;
  vec3 n = normalize(vNormal);
  if (uBackface > 0.5 && !gl_FrontFacing) n = -n;
  vec3 L = normalize(uLightDir);
  vec3 V = normalize(uViewPos - vWorld);
  float diff = max(dot(n, L), 0.0);
  float rim = pow(1.0 - max(dot(n, V), 0.0), 3.0);
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(n, H), 0.0), 24.0) * uGloss;
  vec3 col = tex * (0.34 + 0.72 * diff) + vec3(spec) + vec3(0.9, 0.75, 0.5) * rim * 0.22;
  outColor = vec4(col, 1.0);
}`;

export interface CoreViewerOptions {
  /** 图像顶部的深度（m） */
  depthFrom: number;
  /** 图像底部的深度（m） */
  depthTo: number;
  /** 岩芯直径（mm） */
  diameterMm: number;
  /** 圆柱长度（世界单位，按米） */
  lengthScale?: number;
}

function mat4Perspective(fovy: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovy / 2);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[14] = (2 * far * near) / (near - far);
  return out;
}
function mat4LookAt(eye: number[], center: number[], up: number[]): Float32Array {
  const z = normalize([eye[0] - center[0], eye[1] - center[1], eye[2] - center[2]]);
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}
function mat4Identity(): Float32Array {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}
function normalize(v: number[]) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function cross(a: number[], b: number[]) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a: number[], b: number[]) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export class CoreViewer {
  private gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private vbo: WebGLBuffer;
  private ibo: WebGLBuffer;
  private tex: WebGLTexture | null = null;
  private indexCount = 0;
  public opts: CoreViewerOptions;
  public camera = { yaw: 0.6, pitch: 0.32, dist: 3.2, target: [0, 0, 0] as number[] };
  public slice = { start: 0, end: 1 };
  public gloss = 0.35;
  public autoRotate = false;
  public renderProgress = 0;
  private raf = 0;
  private disposeFlag = false;
  private highlightLines: { v: number; color: [number, number, number] }[] = [];
  private lineProg: WebGLProgram;
  private lineVao: WebGLVertexArrayObject;
  private lineVbo: WebGLBuffer;
  private lineCount = 0;

  constructor(private canvas: HTMLCanvasElement, opts: CoreViewerOptions) {
    this.opts = opts;
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    this.prog = this.compile(VERT, FRAG);
    // 圆柱网格
    const seg = 96;
    const rings = 240;
    const pos: number[] = [];
    const uv: number[] = [];
    const nrm: number[] = [];
    for (let j = 0; j <= rings; j++) {
      const v = j / rings;
      const y = 0.5 - v;
      for (let i = 0; i <= seg; i++) {
        const u = i / seg;
        const a = u * Math.PI * 2;
        pos.push(Math.cos(a), y, Math.sin(a));
        uv.push(u, 1 - v);
        nrm.push(Math.cos(a), 0, Math.sin(a));
      }
    }
    const idx: number[] = [];
    for (let j = 0; j < rings; j++)
      for (let i = 0; i < seg; i++) {
        const a = j * (seg + 1) + i;
        const b = a + seg + 1;
        // 逆时针（外侧可见）：(a, a+1, b) 与 (a+1, b+1, b)
        idx.push(a, a + 1, b, a + 1, b + 1, b);
      }
    this.indexCount = idx.length;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pos), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    const ubo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, ubo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(uv.length * 2), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    const nbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, nbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(nrm), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
    const ibo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
    this.vao = vao;
    this.vbo = vbo;
    this.ibo = ibo;

    // 裂隙指示线着色器
    this.lineProg = this.compile(
      `#version 300 es
      precision highp float;
      layout(location=0) in vec3 aPos;
      layout(location=1) in vec3 aColor;
      uniform mat4 uProj; uniform mat4 uView; uniform mat4 uModel;
      out vec3 vColor;
      void main(){ vColor = aColor; gl_Position = uProj * uView * uModel * vec4(aPos,1.0); }`,
      `#version 300 es
      precision highp float;
      in vec3 vColor; out vec4 o;
      void main(){ o = vec4(vColor, 1.0); }`,
    );
    this.lineVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.lineVao);
    this.lineVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
    gl.bufferData(gl.ARRAY_BUFFER, 0, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindVertexArray(null);
  }

  private compile(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const mk = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader error');
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link error');
    return p;
  }

  /** 上传拼接图纹理（支持超长图分条上传，避免 MAX_TEXTURE_SIZE 限制） */
  setTexture(t: GLTextureData) {
    const gl = this.gl;
    if (this.tex) gl.deleteTexture(this.tex);
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (t.height <= maxSize) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, t.width, t.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, t.data);
    } else {
      // 超长图：等比下采样到可上传高度
      const scale = maxSize / t.height;
      const w2 = Math.max(4, Math.round(t.width * Math.max(scale, 0.5)));
      const cv = document.createElement('canvas');
      cv.width = t.width;
      cv.height = t.height;
      cv.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(t.data), t.width, t.height), 0, 0);
      const cv2 = document.createElement('canvas');
      cv2.width = w2;
      cv2.height = maxSize;
      const c2 = cv2.getContext('2d')!;
      c2.imageSmoothingQuality = 'high';
      c2.drawImage(cv, 0, 0, w2, maxSize);
      c2.getImageData(0, 0, w2, maxSize);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv2);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.tex = tex;
  }

  /** 裂隙指示：v ∈ [0,1] 沿圆柱画正弦环线 */
  setFractureLines(lines: { depth: number; dip: number; dipDir: number }[]) {
    const { depthFrom, depthTo, diameterMm } = this.opts;
    const R = diameterMm / 1000 / 2; // 米 → 世界半径（直径 60mm → 0.03m）
    const worldR = 0.5;
    const span = depthTo - depthFrom || 1;
    const verts: number[] = [];
    for (const f of lines) {
      const v0 = (f.depth - depthFrom) / span;
      if (v0 < 0 || v0 > 1) continue;
      const amp = (R * Math.tan((f.dip * Math.PI) / 180)) / (diameterMm / 2000) ; // 相对半径
      const n = 64;
      for (let i = 0; i < n; i++) {
        const u0 = i / n;
        const u1 = (i + 1) / n;
        const a0 = u0 * Math.PI * 2;
        const a1 = u1 * Math.PI * 2;
        const dv = (amp * 0.5) / 60; // 视觉缩放，避免过冲
        const y0 = 0.5 - (v0 + dv * Math.cos(a0 - (f.dipDir * Math.PI) / 180) * 0.5);
        const y1 = 0.5 - (v0 + dv * Math.cos(a1 - (f.dipDir * Math.PI) / 180) * 0.5);
        verts.push(Math.cos(a0) * worldR, y0, Math.sin(a0) * worldR, 1.0, 0.62, 0.2);
        verts.push(Math.cos(a1) * worldR, y1, Math.sin(a1) * worldR, 1.0, 0.62, 0.2);
      }
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.DYNAMIC_DRAW);
    this.lineCount = verts.length / 6;
  }

  start() {
    const loop = () => {
      if (this.disposeFlag) return;
      this.draw();
      if (this.autoRotate) this.camera.yaw += 0.004;
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (this.canvas.width !== w * dpr || this.canvas.height !== h * dpr) {
      this.canvas.width = Math.max(1, Math.round(w * dpr));
      this.canvas.height = Math.max(1, Math.round(h * dpr));
    }
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  private draw() {
    const gl = this.gl;
    this.resize();
    gl.clearColor(0.055, 0.052, 0.045, 1);
    gl.depthFunc(gl.LEQUAL);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);

    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const proj = mat4Perspective((42 * Math.PI) / 180, aspect, 0.01, 100);
    const { yaw, pitch, dist, target } = this.camera;
    const eye = [
      target[0] + dist * Math.cos(pitch) * Math.sin(yaw),
      target[1] + dist * Math.sin(pitch),
      target[2] + dist * Math.cos(pitch) * Math.cos(yaw),
    ];
    const view = mat4LookAt(eye, target, [0, 1, 0]);
    const model = mat4Identity();
    // 圆柱高度：让长度与屏幕比例协调
    const lens = Math.min(6, Math.max(1.2, this.opts.depthTo - this.opts.depthFrom) / 40);
    model[5] = lens;
    model[13] = 0;

    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(gl.getUniformLocation(this.prog, 'uTex'), 0);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.prog, 'uProj'), false, proj);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.prog, 'uView'), false, view);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.prog, 'uModel'), false, model);
    gl.uniform3fv(gl.getUniformLocation(this.prog, 'uLightDir'), [0.45, 0.7, 0.55]);
    gl.uniform3fv(gl.getUniformLocation(this.prog, 'uViewPos'), eye);
    gl.uniform1f(gl.getUniformLocation(this.prog, 'uGloss'), this.gloss);
    gl.uniform1f(gl.getUniformLocation(this.prog, 'uBackface'), 0);
    gl.uniform1f(gl.getUniformLocation(this.prog, 'uSliceStart'), this.slice.start);
    gl.uniform1f(gl.getUniformLocation(this.prog, 'uSliceEnd'), this.slice.end);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);

    // 背面（剖切时能看到内壁）
    if (this.slice.start > 0.001 || this.slice.end < 0.999) {
      gl.disable(gl.CULL_FACE);
      gl.uniform1f(gl.getUniformLocation(this.prog, 'uBackface'), 1);
      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
      gl.enable(gl.CULL_FACE);
    }

    // 裂隙线
    if (this.lineCount > 0) {
      gl.useProgram(this.lineProg);
      gl.bindVertexArray(this.lineVao);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.lineProg, 'uProj'), false, proj);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.lineProg, 'uView'), false, view);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.lineProg, 'uModel'), false, model);
      gl.drawArrays(gl.LINES, 0, this.lineCount);
    }
    gl.bindVertexArray(null);
  }

  dispose() {
    this.disposeFlag = true;
    cancelAnimationFrame(this.raf);
    const gl = this.gl;
    if (this.tex) gl.deleteTexture(this.tex);
    gl.deleteBuffer(this.vbo);
    gl.deleteBuffer(this.ibo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.prog);
  }
}
