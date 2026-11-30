/**
 * WebGL2 三维岩芯。
 *
 * 把展开图纹理卷成圆柱, 可旋转/缩放; 显示裂隙迹线 (作为 3D 平面与圆柱交线) 与破碎段。
 * 圆柱分段: 沿孔轴 N 段 × 圆周 M 段, 法线由解析式给出。
 */

export interface GLContext {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  attrs: Record<string, number>;
  uniforms: Record<string, WebGLUniformLocation | null>;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  ibo: WebGLBuffer;
  count: number;
}

const VS = `#version 300 es
precision highp float;
in vec3 aPos;
in vec3 aNormal;
in vec2 aUV;
uniform mat4 uProj;
uniform mat4 uView;
uniform mat4 uModel;
out vec3 vNormal;
out vec2 vUV;
out vec3 vPos;
void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vPos = wp.xyz;
  vNormal = mat3(uModel) * aNormal;
  vUV = aUV;
  gl_Position = uProj * uView * wp;
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec2 vUV;
in vec3 vPos;
uniform sampler2D uTex;
uniform vec3 uLight;
uniform vec3 uOverlay;
uniform float uOverlayA;
uniform float uRadius;
uniform float uHasTex;
out vec4 outColor;
void main() {
  vec3 n = normalize(vNormal);
  vec3 l = normalize(uLight);
  float diff = max(dot(n, l), 0.0);
  float amb = 0.58;
  vec3 base = vec3(0.72, 0.68, 0.62);
  if (uHasTex > 0.5) {
    base = texture(uTex, vec2(vUV.x, 1.0 - vUV.y)).rgb;
  }
  vec3 col = base * (amb + diff * 0.62);
  // 边缘暗化 (圆柱体积感)
  float rim = smoothstep(0.0, 0.45, abs(n.z));
  col *= 0.9 + 0.1 * rim;
  if (uOverlayA > 0.001) {
    col = mix(col, uOverlay, uOverlayA);
  }
  outColor = vec4(col, 1.0);
}`;

export function createGL(canvas: HTMLCanvasElement): GLContext | null {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
  if (!gl) return null;
  const program = link(gl, VS, FS);
  if (!program) return null;
  const attrs = {
    aPos: gl.getAttribLocation(program, 'aPos'),
    aNormal: gl.getAttribLocation(program, 'aNormal'),
    aUV: gl.getAttribLocation(program, 'aUV'),
  };
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  for (const u of ['uProj', 'uView', 'uModel', 'uTex', 'uLight', 'uOverlay', 'uOverlayA', 'uRadius', 'uHasTex']) {
    uniforms[u] = gl.getUniformLocation(program, u);
  }
  const vao = gl.createVertexArray()!;
  const vbo = gl.createBuffer()!;
  return { gl, program, attrs, uniforms, vao, vbo, ibo: vbo, count: 0 };
}

function link(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram | null {
  const compile = (type: number, src: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error('shader', gl.getShaderInfoLog(sh));
      return null;
    }
    return sh;
  };
  const v = compile(gl.VERTEX_SHADER, vs);
  const f = compile(gl.FRAGMENT_SHADER, fs);
  if (!v || !f) return null;
  const p = gl.createProgram()!;
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.error('link', gl.getProgramInfoLog(p));
    return null;
  }
  return p;
}

/** 生成圆柱网格 (沿 y 轴, 从 y=0 到 y=-length) */
export function buildCylinder(gl: WebGL2RenderingContext, ctx: GLContext, radial: number, axial: number): void {
  const verts: number[] = [];
  const indices: number[] = [];
  const R = 1;
  for (let j = 0; j <= axial; j++) {
    const tv = j / axial;
    const y = -tv;
    for (let i = 0; i <= radial; i++) {
      const tu = i / radial;
      const a = tu * Math.PI * 2;
      // 展开图 x (u) 沿圆周; 参照母线在 a=0
      const x = Math.cos(a) * R;
      const z = Math.sin(a) * R;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      verts.push(x, y, z, nx, 0, nz, tu, tv);
    }
  }
  const stride = radial + 1;
  for (let j = 0; j < axial; j++) {
    for (let i = 0; i < radial; i++) {
      const a = j * stride + i;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  gl.bindVertexArray(ctx.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, ctx.vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.DYNAMIC_DRAW);
  const FLOAT = 4;
  const strideBytes = 8 * FLOAT;
  gl.enableVertexAttribArray(ctx.attrs.aPos);
  gl.vertexAttribPointer(ctx.attrs.aPos, 3, gl.FLOAT, false, strideBytes, 0);
  gl.enableVertexAttribArray(ctx.attrs.aNormal);
  gl.vertexAttribPointer(ctx.attrs.aNormal, 3, gl.FLOAT, false, strideBytes, 3 * FLOAT);
  gl.enableVertexAttribArray(ctx.attrs.aUV);
  gl.vertexAttribPointer(ctx.attrs.aUV, 2, gl.FLOAT, false, strideBytes, 6 * FLOAT);
  const ibo = gl.createBuffer()!;
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(indices), gl.STATIC_DRAW);
  ctx.ibo = ibo;
  ctx.count = indices.length;
  gl.bindVertexArray(null);
}

/** 4x4 矩阵工具 (列主序) */
export function perspective(fovY: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

export function lookAt(eye: number[], center: number[], up: number[]): Float32Array {
  const z = norm3(sub3(eye, center));
  const x = norm3(cross3(up, z));
  const y = cross3(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot3(x, eye), -dot3(y, eye), -dot3(z, eye), 1,
  ]);
}

export function mul4(a: Float32Array, b: Float32Array): Float32Array {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  }
  return o;
}

function sub3(a: number[], b: number[]) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot3(a: number[], b: number[]) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross3(a: number[], b: number[]) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function norm3(a: number[]) {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

export function rotationY(angle: number): Float32Array {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
}

export function rotationX(angle: number): Float32Array {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
}

export function translation(x: number, y: number, z: number): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
}

export function scaling(x: number, y: number, z: number): Float32Array {
  return new Float32Array([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]);
}
