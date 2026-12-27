import { useEffect, useRef } from "react";
import {
  getShelfThemeParticleKind,
  isLightShelfTheme,
  type ShelfTheme,
} from "../theme";

interface SakuraPetal {
  x: number;
  y: number;
  size: number;
  vy: number;
  wind: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  age: number;
  rotation: number;
  rotationSpeed: number;
  flutterFreq: number;
  flutterPhase: number;
  color: string;
  alpha: number;
}

interface SnowFlake {
  x: number;
  y: number;
  size: number;
  vy: number;
  wind: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  age: number;
  twinkleFreq: number;
  isStar: boolean;
}

interface ThemeParticlesProps {
  theme: ShelfTheme;
}

const SAKURA_COLORS_LIGHT = [
  "rgba(255, 143, 184, 0.84)",
  "rgba(255, 178, 207, 0.9)",
  "rgba(247, 132, 175, 0.78)",
  "rgba(255, 208, 227, 0.94)",
];

const SAKURA_COLORS_DARK = [
  "rgba(255, 135, 183, 0.9)",
  "rgba(255, 172, 205, 0.84)",
  "rgba(244, 148, 190, 0.84)",
  "rgba(255, 206, 226, 0.72)",
];

const rand = (min: number, max: number): number =>
  min + Math.random() * (max - min);

const pick = <T,>(items: readonly T[]): T =>
  items[Math.floor(Math.random() * items.length)];

export default function ThemeParticles({ theme }: ThemeParticlesProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const kind = getShelfThemeParticleKind(theme);
  const isLight = isLightShelfTheme(theme);

  useEffect(() => {
    if (!kind) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let petals: SakuraPetal[] = [];
    let flakes: SnowFlake[] = [];
    let rafId = 0;
    let running = false;
    let lastTime = 0;

    const buildPetals = () => {
      const count = Math.max(12, Math.min(28, Math.round(width / 58)));
      const colors = isLight ? SAKURA_COLORS_LIGHT : SAKURA_COLORS_DARK;
      petals = Array.from({ length: count }, () => ({
        x: rand(-20, width + 20),
        y: rand(-height * 0.2, height),
        size: rand(3.1, 5.8),
        vy: rand(24, 54),
        wind: rand(6, 18),
        swayAmp: rand(16, 34),
        swayFreq: rand(0.55, 1.2),
        phase: rand(0, Math.PI * 2),
        age: rand(0, 10),
        rotation: rand(0, Math.PI * 2),
        rotationSpeed: rand(-0.85, 0.85),
        flutterFreq: rand(1.4, 2.8),
        flutterPhase: rand(0, Math.PI * 2),
        color: pick(colors),
        alpha: rand(0.76, 1),
      }));
    };

    const buildFlakes = () => {
      const count = Math.max(
        34,
        Math.min(78, Math.round((width * height) / 24000)),
      );
      flakes = Array.from({ length: count }, () => ({
        x: rand(-10, width + 10),
        y: rand(-height * 0.15, height),
        size: rand(1.0, 2.8),
        vy: rand(20, 55),
        wind: rand(4, 15),
        swayAmp: rand(8, 20),
        swayFreq: rand(0.45, 1.1),
        phase: rand(0, Math.PI * 2),
        age: rand(0, 10),
        twinkleFreq: rand(1.2, 2.6),
        isStar: Math.random() < 0.16,
      }));
    };

    const resetPetal = (p: SakuraPetal) => {
      p.x = rand(-20, width + 20);
      p.y = rand(-60, -12);
      p.vy = rand(24, 54);
      p.wind = rand(6, 18);
      p.swayAmp = rand(16, 34);
      p.swayFreq = rand(0.55, 1.2);
      p.phase = rand(0, Math.PI * 2);
      p.age = 0;
      p.rotation = rand(0, Math.PI * 2);
      p.rotationSpeed = rand(-0.85, 0.85);
      p.flutterFreq = rand(1.4, 2.8);
      p.flutterPhase = rand(0, Math.PI * 2);
    };

    const resetFlake = (f: SnowFlake) => {
      f.x = rand(-10, width + 10);
      f.y = rand(-50, -8);
      f.vy = rand(20, 55);
      f.wind = rand(4, 15);
      f.swayAmp = rand(8, 20);
      f.swayFreq = rand(0.45, 1.1);
      f.phase = rand(0, Math.PI * 2);
      f.age = 0;
      f.twinkleFreq = rand(1.2, 2.6);
      f.isStar = Math.random() < 0.16;
    };

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (kind === "sakura") buildPetals();
      else buildFlakes();
    };

    const drawSakura = (dt: number) => {
      ctx.clearRect(0, 0, width, height);
      for (const p of petals) {
        p.age += dt;
        p.y += p.vy * dt;
        p.x +=
          (p.wind + Math.sin(p.age * p.swayFreq + p.phase) * p.swayAmp) * dt;
        p.rotation += p.rotationSpeed * dt;
        if (p.y > height + 16) resetPetal(p);
        if (p.x < -24) p.x = width + 18;
        else if (p.x > width + 24) p.x = -18;

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        const flutter = Math.sin(
          p.age * p.flutterFreq + p.flutterPhase,
        );
        ctx.scale(0.45 + 0.55 * Math.abs(flutter), 1);
        ctx.beginPath();
        ctx.moveTo(0, -p.size);
        ctx.bezierCurveTo(
          p.size * 0.95,
          -p.size * 0.65,
          p.size * 0.78,
          p.size * 0.62,
          0,
          p.size,
        );
        ctx.bezierCurveTo(
          -p.size * 0.78,
          p.size * 0.62,
          -p.size * 0.95,
          -p.size * 0.65,
          0,
          -p.size,
        );
        ctx.closePath();
        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = p.color;
        ctx.fill();
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    };

    const drawSnow = (dt: number) => {
      ctx.clearRect(0, 0, width, height);
      const outerColor = isLight
        ? "rgba(104, 146, 204, 0.42)"
        : "rgba(255, 255, 255, 0.22)";
      const innerColor = isLight
        ? "rgba(255, 255, 255, 0.98)"
        : "rgba(255, 255, 255, 0.92)";

      for (const f of flakes) {
        f.age += dt;
        f.y += f.vy * dt;
        f.x +=
          (f.wind + Math.sin(f.age * f.swayFreq + f.phase) * f.swayAmp) * dt;
        if (f.y > height + 12) resetFlake(f);
        if (f.x < -16) f.x = width + 10;
        else if (f.x > width + 16) f.x = -10;

        const twinkle =
          0.68 + 0.32 * Math.sin(f.age * f.twinkleFreq + f.phase);

        ctx.globalAlpha = twinkle;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.size + 0.85, 0, Math.PI * 2);
        ctx.fillStyle = outerColor;
        ctx.fill();

        if (f.isStar) {
          ctx.strokeStyle = innerColor;
          ctx.lineWidth = 0.85;
          const arm = f.size * 1.85;
          ctx.beginPath();
          for (let i = 0; i < 3; i++) {
            const angle = (i * Math.PI) / 3;
            const cx = Math.cos(angle) * arm;
            const cy = Math.sin(angle) * arm;
            ctx.moveTo(f.x - cx, f.y - cy);
            ctx.lineTo(f.x + cx, f.y + cy);
          }
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(f.x, f.y, f.size, 0, Math.PI * 2);
        ctx.fillStyle = innerColor;
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    const frame = (now: number) => {
      if (!running) return;
      const dt = Math.min(0.05, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;
      if (kind === "sakura") drawSakura(dt);
      else drawSnow(dt);
      rafId = requestAnimationFrame(frame);
    };

    const start = () => {
      if (running || motionQuery.matches) return;
      running = true;
      lastTime = performance.now();
      rafId = requestAnimationFrame(frame);
    };

    const stop = () => {
      running = false;
      cancelAnimationFrame(rafId);
    };

    const syncMotionPreference = () => {
      if (motionQuery.matches) {
        stop();
        ctx.clearRect(0, 0, width, height);
      } else {
        start();
      }
    };

    resize();
    syncMotionPreference();
    window.addEventListener("resize", resize);
    window.addEventListener("resize", start);
    motionQuery.addEventListener?.("change", syncMotionPreference);

    return () => {
      stop();
      window.removeEventListener("resize", resize);
      window.removeEventListener("resize", start);
      motionQuery.removeEventListener?.("change", syncMotionPreference);
      ctx.clearRect(0, 0, width, height);
    };
  }, [kind, isLight]);

  if (!kind) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 z-30 pointer-events-none"
    />
  );
}
