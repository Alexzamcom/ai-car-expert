import type { GameHudScene } from './gameHud';

export function paintGameHudRoad(ctx: CanvasRenderingContext2D, scene: GameHudScene, width: number, height: number, fade: number) {
  ctx.clearRect(0, 0, width, height);
  const half = Math.min(width * 0.32, height * 0.46);
  const points = scene.road;
  if (!points.length) return;
  const gradient = ctx.createLinearGradient(0, height * 0.32, 0, height * 0.82);
  gradient.addColorStop(0, '#030c12');
  gradient.addColorStop(1, '#082333');
  ctx.fillStyle = gradient;
  ctx.beginPath();
  points.forEach((p) => ctx.lineTo(p.x - p.scale * half, p.y));
  points.slice().reverse().forEach((p) => ctx.lineTo(p.x + p.scale * half, p.y));
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#4396b0';
  ctx.lineWidth = 2;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    points.forEach((p) => ctx.lineTo(p.x + side * p.scale * half, p.y));
    ctx.stroke();
  }
  ctx.lineJoin = 'round';
  for (const { point, angle, opacity } of scene.chevrons) {
    ctx.save();
    ctx.translate(point.x, point.y);
    ctx.rotate(angle);
    ctx.scale(point.scale, point.scale);
    ctx.globalAlpha = opacity * fade;
    const span = half * 0.58;
    for (const [offset, stroke, lineWidth] of [[4, '#13547a', 15], [0, '#2079a7', 14], [-1, '#69d9ff', 7], [-2, '#c2f5ff', 2]] as const) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.moveTo(-span, 9 + offset);
      ctx.lineTo(0, -10 + offset);
      ctx.lineTo(span, 9 + offset);
      ctx.stroke();
    }
    ctx.restore();
  }
}

