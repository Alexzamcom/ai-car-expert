export const CAR_VS = `
attribute vec3 aPos; attribute vec3 aNor; attribute float aMat;
uniform mat4 uMvp;
varying vec3 vNor; varying float vMat; varying vec3 vPos;
void main(){ vNor = aNor; vMat = aMat; vPos = aPos; gl_Position = uMvp * vec4(aPos, 1.0); }`;

/* Освещение в координатах модели: ключевой свет сзади-сверху-слева (машинка одинаково читается при любом курсе),
   направление на камеру uView — из поворота и наклона карты; отражения — простое «небо/земля» по отражённому лучу. */
export const CAR_FS = `
precision mediump float;
varying vec3 vNor; varying float vMat; varying vec3 vPos;
uniform vec3 uBody; uniform vec4 uMats[8]; uniform vec3 uView; uniform float uNight;
vec3 env(vec3 r){
  vec3 sky = mix(vec3(0.62, 0.70, 0.80), vec3(0.95, 0.97, 1.0), smoothstep(0.0, 0.8, r.z));
  vec3 ground = vec3(0.16, 0.17, 0.19);
  return mix(ground, sky, smoothstep(-0.15, 0.12, r.z));
}
void main(){
  vec3 n = normalize(vNor);
  int m = int(vMat + 0.5);
  vec4 mc = uMats[0];
  for (int i = 1; i < 8; i++) if (i == m) mc = uMats[i];
  vec3 base = m == 0 ? uBody : mc.rgb;
  // Светодиодные полосы рисуются по поверхности кузова (чётко при любой сетке): фонари сзади во всю ширину, фары спереди.
  if (m == 0) {
    if ((n.y < -0.35 && vPos.z > 0.855 && vPos.z < 0.905) || (vPos.y < -1.98 && abs(vPos.x) > 0.6 && vPos.z > 0.8 && vPos.z < 0.95 && n.y < 0.2)) { mc = uMats[5]; base = mc.rgb; }
    else if (n.y > 0.3 && vPos.z > 0.712 && vPos.z < 0.742 && abs(vPos.x) < 0.88) { mc = uMats[4]; base = mc.rgb; }
    else {
      // Тёмные накладки: арки колёс (оси 1.42 и −1.40 м, радиус 0.37) и пороги.
      float arch = min(length(vec2(vPos.y - 1.42, vPos.z - 0.37)), length(vec2(vPos.y + 1.40, vPos.z - 0.37)));
      if ((arch < 0.5 && abs(n.x) > 0.25) || vPos.z < 0.42) { m = 6; mc = uMats[6]; base = mc.rgb; }
    }
  }
  // Остекление: стойка D цвета кузова (наклонная граница), панорамная крыша — по нормали (плавные границы).
  if (m == 1 || m == 7) {
    if (vPos.y < -1.42 - 0.35 * (vPos.z - 1.05) && abs(n.x) > 0.5 && n.z < 0.8) { m = 0; base = uBody; mc = uMats[0]; }
    else {
      // Плавный переход стекло → панорамная крыша (без «ступенек» сетки).
      float roof = smoothstep(0.78, 0.9, n.z);
      base = mix(uMats[1].rgb, uMats[7].rgb, roof);
      m = roof > 0.5 ? 7 : 1;
    }
  }
  // Фары и фонари светятся.
  if (mc.a > 0.5) { gl_FragColor = vec4(min(base * (1.15 + 0.35 * uNight) + 0.08, 1.0), 1.0); return; }
  vec3 V = normalize(uView);
  vec3 Lk = normalize(vec3(-0.35, -0.45, 0.82));
  vec3 Lf = normalize(vec3(0.6, 0.3, 0.5));
  float diff = max(dot(n, Lk), 0.0) * 0.75 + max(dot(n, Lf), 0.0) * 0.25;
  float hemi = 0.5 + 0.5 * n.z;
  float ao = mix(0.55, 1.0, smoothstep(0.25, 1.05, vPos.z));
  vec3 H = normalize(Lk + V);
  float fres = pow(1.0 - max(dot(n, V), 0.0), 3.0);
  vec3 R = reflect(-V, n);
  vec3 col;
  if (m == 0) {
    // Кузов: краска + лак — мягкий блик и отражение неба по краям.
    float spec = pow(max(dot(n, H), 0.0), 48.0) * 0.55;
    col = base * (0.24 + 0.5 * diff + 0.16 * hemi) * ao;
    col = mix(col, env(R) * 0.92, 0.06 + 0.3 * fres) + spec;
  } else if (m == 1 || m == 7) {
    // Стёкла и панорамная крыша: тёмные, с отражением неба.
    float spec = pow(max(dot(n, H), 0.0), 80.0) * 0.9;
    col = base * (0.5 + 0.5 * diff) + env(R) * (m == 7 ? 0.28 : 0.22) * (0.35 + 0.65 * fres) + spec;
  } else if (m == 3) {
    // Диски — металл.
    float spec = pow(max(dot(n, H), 0.0), 30.0) * 0.6;
    col = base * (0.35 + 0.5 * diff) + env(R) * 0.25 + spec;
  } else {
    col = base * (0.45 + 0.55 * diff) * ao + pow(max(dot(n, H), 0.0), 16.0) * 0.06;
  }
  // Ночью кузов чуть темнее и холоднее (как под лунным светом), но остаётся хорошо заметным; фары — ярче.
  col = mix(col, col * vec3(0.72, 0.78, 0.92), uNight);
  gl_FragColor = vec4(col, 1.0);
}`;

export function compileCarProgram(gl: WebGLRenderingContext, vs: string, fs: string) {
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
  return p;
}

