import { paintGameHudRoad } from '../src/lib/gameHudPaint';
import { CAR_MODELS, MAT_COLOR } from '../src/lib/car3d/mesh';
import { CAR_FS, CAR_VS, compileCarProgram } from '../src/lib/car3d/shaders';

type Direction = 'left' | 'right' | 'straight';

const road = document.querySelector<HTMLCanvasElement>('#game-road')!;
const car = document.querySelector<HTMLCanvasElement>('#game-car')!;
const roadContext = road.getContext('2d')!;
let direction: Direction | null = null;

// Station only describes perspective on the HUD. It is never vehicle progress.
function scene(width: number, height: number) {
  const point = (station: number) => {
    const depth = 1 / (1 + station / 26);
    return { x: width * .5, y: height * (.30 + .52 * depth), scale: depth };
  };
  const side = direction === 'left' ? -1 : direction === 'right' ? 1 : 0;
  const half = Math.min(width * .32, height * .46);
  return {
    road: Array.from({ length: 29 }, (_, i) => point(105 * i / 28)),
    chevrons: direction === null ? [] : [26, 36, 47, 59].map((station, i) => {
      const marker = point(station);
      marker.x += side * half * marker.scale * i * .23;
      return { point: marker, angle: side * Math.PI / 3, opacity: 1 - i * .17 };
    }),
  };
}

const gl = car.getContext('webgl', { alpha: true, antialias: true });
function prepareCar(g: WebGLRenderingContext) {
  const mesh = CAR_MODELS.ev.build();
  const program = compileCarProgram(g, CAR_VS, CAR_FS);
  g.useProgram(program);
  for (const [name, data, size] of [
    ['aPos', mesh.positions, 3], ['aNor', mesh.normals, 3], ['aMat', mesh.materials, 1],
  ] as const) {
    const index = g.getAttribLocation(program, name);
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer());
    g.bufferData(g.ARRAY_BUFFER, data, g.STATIC_DRAW);
    g.enableVertexAttribArray(index);
    g.vertexAttribPointer(index, size, g.FLOAT, false, 0, 0);
  }
  const uniform = (name: string) => g.getUniformLocation(program, name);
  g.uniform4fv(uniform('uMats'), new Float32Array(Object.values(MAT_COLOR).flat()));
  g.uniform3f(uniform('uBody'), 1, 1, 1);
  g.uniform1f(uniform('uNight'), 0);
  g.enable(g.DEPTH_TEST);
  return (width: number, height: number) => {
    const pitch = (width > height ? 62 : 64) * Math.PI / 180;
    const rise = Math.cos(pitch);
    const run = Math.sin(pitch);
    g.uniform3f(uniform('uView'), 0, -run, rise);
    const unit = Math.min(width, height * 1.95) * .075 / mesh.width;
    const sx = 2 * unit / width;
    const sy = 2 * unit / height;
    const anchor = -.60;
    const perspective = .035;
    g.viewport(0, 0, car.width, car.height);
    g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT);
    g.uniformMatrix4fv(uniform('uMvp'), false, new Float32Array([
      sx, 0, 0, 0,
      0, sy * rise + anchor * run * perspective, run * .075, run * perspective,
      0, sy * run - anchor * rise * perspective, -rise * .075, -rise * perspective,
      0, anchor, 0, 1,
    ]));
    g.drawArrays(g.TRIANGLES, 0, mesh.materials.length);
    car.dataset.model = 'ev';
  };
}

let drawCar: ReturnType<typeof prepareCar> | undefined;
function redraw() {
  const width = road.clientWidth;
  const height = road.clientHeight;
  if (!width || !height) return;
  const ratio = Math.min(devicePixelRatio || 1, 1.5);
  for (const canvas of [road, car]) {
    const w = Math.round(width * ratio), h = Math.round(height * ratio);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  }
  roadContext.setTransform(ratio, 0, 0, ratio, 0, 0);
  const current = scene(width, height);
  paintGameHudRoad(roadContext, current, width, height, 1);
  road.dataset.chevrons = String(current.chevrons.length);
  drawCar?.(width, height);
}

if (gl) {
  drawCar = prepareCar(gl);
  car.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    drawCar = undefined;
  });
  car.addEventListener('webglcontextrestored', () => { drawCar = prepareCar(gl); redraw(); });
}
new ResizeObserver(redraw).observe(road);
redraw();
window.addEventListener('ace-hud-direction', (event) => {
  direction = (event as CustomEvent<Direction | null>).detail;
  redraw();
});
