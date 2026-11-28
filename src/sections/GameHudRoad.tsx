import { useEffect, useMemo, useRef } from 'react';
import { approachHudProgress, GameHudGeometry } from '../lib/gameHud';
import type { Route } from '../lib/routing';

import { paintGameHudRoad } from '../lib/gameHudPaint';

export function GameHudRoad({ route, remaining, step, aligned }: { route: Route | null; remaining: number | null; step: number | null; aligned: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const geometry = useMemo(() => route ? new GameHudGeometry(route) : null, [route]);
  const target = useRef({ remaining, step, aligned });
  target.current = { remaining, step, aligned };

  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext('2d');
    if (!element || !ctx || !geometry) return;
    let width = 0, height = 0, shown: number | null = null, last = 0, previousStep: number | null = null, raf = 0;
    let dirty = true;
    let stepAt = 0;
    let previousFade = 0;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const resize = () => {
      width = element.clientWidth;
      height = element.clientHeight;
      const ratio = Math.min(devicePixelRatio || 1, 1.5);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      dirty = true;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < 32) return;
      const dt = (now - last) / 1000;
      last = now;
      const next = target.current;
      if (!next.aligned || next.remaining == null) {
        if (shown != null || dirty) ctx.clearRect(0, 0, width, height);
        shown = null;
        previousStep = null;
        dirty = false;
        if (element.dataset.chevrons !== '0') element.dataset.chevrons = '0';
        return;
      }
      const distance = geometry.total - next.remaining;
      const position = shown == null || reduced.matches ? distance : approachHudProgress(shown, distance, dt);
      if (previousStep !== next.step) stepAt = now;
      const fade = reduced.matches ? 1 : Math.min(1, (now - stepAt) / 230);
      if (!dirty && position === shown && previousStep === next.step && (next.step == null || fade === previousFade)) return;
      previousFade = fade;
      shown = position;
      previousStep = next.step;
      dirty = false;
      const scene = geometry.scene(position, next.step, width, height);
      paintGameHudRoad(ctx, scene, width, height, fade);
      element.dataset.chevrons = String(scene.chevrons.length);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      ctx.clearRect(0, 0, width, height);
    };
  }, [geometry]);

  return <canvas ref={canvas} className="hud-game-road" aria-hidden="true" data-chevrons="0" />;
}
