import { memo, useEffect, useRef } from "react";
import type { ShelfTheme } from "../theme";

interface ThemeBloodSpaceProps {
  theme: ShelfTheme;
}

interface SpaceStar {
  id: number;
  x: number;
  y: number;
  size: number;
  alpha: number;
  rgb: string;
  twinkle: boolean;
  duration: number;
  delay: number;
  glow: boolean;
}

const createStars = (): SpaceStar[] => {
  let state = 0x51f15e;
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return Array.from({ length: 1680 }, (_, id) => {
    const depth = rand();
    const bright = depth > 0.955;
    const mid = depth > 0.62;
    const size = bright
      ? 1.7 + rand() * 0.75
      : mid
        ? 0.95 + rand() * 0.65
        : 0.55 + rand() * 0.55;
    const alpha = bright
      ? 0.82 + rand() * 0.18
      : mid
        ? 0.42 + rand() * 0.36
        : 0.18 + rand() * 0.3;
    const tint = rand();
    const rgb =
      tint < 0.72
        ? "242, 242, 242"
        : tint < 0.88
          ? "255, 247, 236"
          : tint < 0.96
            ? "224, 224, 224"
            : "255, 220, 224";

    return {
      id,
      x: rand() * 100,
      y: rand() * 100,
      size,
      alpha,
      rgb,
      twinkle: rand() < 0.4,
      duration: 3.2 + rand() * 5.8,
      delay: rand() * 8,
      glow: bright && rand() < 0.55,
    };
  });
};

const SPACE_STARS = createStars();
const STATIC_STARS = SPACE_STARS.filter((star) => !star.twinkle);
const TWINKLE_STARS = SPACE_STARS.filter((star) => star.twinkle);

const MAX_DPR = 3;
const TWINKLE_FPS = 30;
const GLOW_BLUR_FACTOR = 2.8;
// CSS box-shadow blur radius maps to a Gaussian with sigma = blur / 2.
const GLOW_SIGMA_FACTOR = GLOW_BLUR_FACTOR / 2;
const GLOW_EXTENT_SIGMAS = 3;
const GLOW_ALPHA = 0.55;
const GLOW_STOPS = 10;
const ATLAS_WIDTH = 512;

const rgba = (rgb: string, alpha: number): string =>
  `rgba(${rgb}, ${alpha.toFixed(3)})`;

const drawStarShape = (
  ctx: CanvasRenderingContext2D,
  star: SpaceStar,
  cx: number,
  cy: number,
): void => {
  const radius = star.size / 2;
  if (star.glow) {
    const sigma = star.size * GLOW_SIGMA_FACTOR;
    const outer = radius + sigma * GLOW_EXTENT_SIGMAS;
    const peak =
      GLOW_ALPHA *
      (1 - Math.exp(-(radius * radius) / (2 * sigma * sigma)));
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, outer);
    for (let i = 0; i <= GLOW_STOPS; i++) {
      const d = (i / GLOW_STOPS) * outer;
      const alpha =
        peak * Math.exp(-0.5 * (d * d) / (sigma * sigma));
      grad.addColorStop(i / GLOW_STOPS, rgba(star.rgb, alpha));
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, outer, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = rgba(star.rgb, star.alpha);
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
};

interface TwinkleAtlas {
  canvas: HTMLCanvasElement;
  rects: { sx: number; sy: number; px: number }[];
}

const buildTwinkleAtlas = (dpr: number): TwinkleAtlas | null => {
  const sprites = TWINKLE_STARS.map((star, index) => {
    const pad = star.glow
      ? star.size * GLOW_SIGMA_FACTOR * GLOW_EXTENT_SIGMAS
      : 0;
    const cssSize = star.size + pad * 2;
    const px = Math.max(1, Math.ceil(cssSize * dpr));
    return { index, px, cssSize, x: 0, y: 0 };
  });

  const sorted = [...sprites].sort((a, b) => b.px - a.px);
  const width = Math.max(
    1,
    Math.min(ATLAS_WIDTH, Math.max(...sorted.map((sprite) => sprite.px))),
  );

  let cursorX = 0;
  let cursorY = 0;
  let rowHeight = 0;
  for (const sprite of sorted) {
    if (cursorX + sprite.px > width) {
      cursorX = 0;
      cursorY += rowHeight;
      rowHeight = 0;
    }
    sprite.x = cursorX;
    sprite.y = cursorY;
    cursorX += sprite.px;
    rowHeight = Math.max(rowHeight, sprite.px);
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = Math.max(1, cursorY + rowHeight);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const rects = new Array<{ sx: number; sy: number; px: number }>(
    sprites.length,
  );
  for (const sprite of sorted) {
    const star = TWINKLE_STARS[sprite.index];
    const scale = sprite.px / sprite.cssSize;
    ctx.save();
    ctx.translate(sprite.x + sprite.px / 2, sprite.y + sprite.px / 2);
    ctx.scale(scale, scale);
    drawStarShape(ctx, star, 0, 0);
    ctx.restore();
    rects[sprite.index] = { sx: sprite.x, sy: sprite.y, px: sprite.px };
  }
  return { canvas, rects };
};

function ThemeBloodSpace({ theme }: ThemeBloodSpaceProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const staticCanvasRef = useRef<HTMLCanvasElement>(null);
  const twinkleCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (theme !== "blood-dark") return;
    const root = rootRef.current;
    const staticCanvas = staticCanvasRef.current;
    const twinkleCanvas = twinkleCanvasRef.current;
    if (!root || !staticCanvas || !twinkleCanvas) return;
    const staticCtx = staticCanvas.getContext("2d");
    const twinkleCtx = twinkleCanvas.getContext("2d");
    if (!staticCtx || !twinkleCtx) return;

    const motionQuery = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    );

    let width = 1;
    let height = 1;
    let dpr = 0;
    let atlas: TwinkleAtlas | null = null;
    let rafId = 0;
    let running = false;
    let lastDraw = 0;
    let resizeRaf = 0;
    let scaleX = 1;
    let scaleY = 1;
    const twinklePositions = new Array<{ cx: number; cy: number }>(
      TWINKLE_STARS.length,
    );

    const renderStatic = (includeTwinklers: boolean) => {
      const canvasW = Math.max(1, Math.round(width * dpr));
      const canvasH = Math.max(1, Math.round(height * dpr));
      if (staticCanvas.width !== canvasW) staticCanvas.width = canvasW;
      if (staticCanvas.height !== canvasH) staticCanvas.height = canvasH;

      staticCtx.setTransform(1, 0, 0, 1, 0, 0);
      staticCtx.clearRect(0, 0, canvasW, canvasH);
      staticCtx.setTransform(canvasW / width, 0, 0, canvasH / height, 0, 0);

      const stars = includeTwinklers ? SPACE_STARS : STATIC_STARS;
      for (const star of stars) {
        const cx = (star.x / 100) * width + star.size / 2;
        const cy = (star.y / 100) * height + star.size / 2;
        drawStarShape(staticCtx, star, cx, cy);
      }
    };

    const layout = () => {
      const rect = root.getBoundingClientRect();
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      const nextDpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      const dprChanged = nextDpr !== dpr;
      dpr = nextDpr;

      const deviceW = Math.max(1, Math.round(width * dpr));
      const deviceH = Math.max(1, Math.round(height * dpr));
      if (twinkleCanvas.width !== deviceW) twinkleCanvas.width = deviceW;
      if (twinkleCanvas.height !== deviceH) twinkleCanvas.height = deviceH;
      scaleX = deviceW / width;
      scaleY = deviceH / height;

      for (let i = 0; i < TWINKLE_STARS.length; i++) {
        const star = TWINKLE_STARS[i];
        twinklePositions[i] = {
          cx: ((star.x / 100) * width + star.size / 2) * scaleX,
          cy: ((star.y / 100) * height + star.size / 2) * scaleY,
        };
      }

      if (dprChanged || !atlas) atlas = buildTwinkleAtlas(dpr);
      renderStatic(motionQuery.matches);
    };

    const drawTwinkles = (now: number) => {
      if (!atlas) return;
      twinkleCtx.setTransform(1, 0, 0, 1, 0, 0);
      const time = now / 1000;

      // Clear only the dirty rects used by twinkle sprites.
      for (let i = 0; i < TWINKLE_STARS.length; i++) {
        const rect = atlas.rects[i];
        const pos = twinklePositions[i];
        const x = Math.floor(pos.cx - rect.px / 2) - 1;
        const y = Math.floor(pos.cy - rect.px / 2) - 1;
        twinkleCtx.clearRect(x, y, rect.px + 3, rect.px + 3);
      }

      for (let i = 0; i < TWINKLE_STARS.length; i++) {
        const star = TWINKLE_STARS[i];
        const rect = atlas.rects[i];
        const pos = twinklePositions[i];
        const phase = (time + star.delay) / star.duration;
        const opacity = 0.675 + 0.325 * Math.cos(phase * Math.PI * 2);
        twinkleCtx.globalAlpha = opacity;
        twinkleCtx.drawImage(
          atlas.canvas,
          rect.sx,
          rect.sy,
          rect.px,
          rect.px,
          pos.cx - rect.px / 2,
          pos.cy - rect.px / 2,
          rect.px,
          rect.px,
        );
      }
      twinkleCtx.globalAlpha = 1;
    };

    const stop = () => {
      running = false;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
    };

    const frame = (now: number) => {
      if (!running) return;
      rafId = requestAnimationFrame(frame);
      if (now - lastDraw < 1000 / TWINKLE_FPS - 1) return;
      lastDraw = now;
      drawTwinkles(now);
    };

    const start = () => {
      if (running || motionQuery.matches || document.hidden) return;
      running = true;
      lastDraw = 0;
      rafId = requestAnimationFrame(frame);
    };

    const handleMotionChange = () => {
      if (motionQuery.matches) {
        stop();
        twinkleCtx.setTransform(1, 0, 0, 1, 0, 0);
        twinkleCtx.clearRect(
          0,
          0,
          twinkleCanvas.width,
          twinkleCanvas.height,
        );
        renderStatic(true);
      } else {
        renderStatic(false);
        start();
      }
    };

    const handleVisibility = () => {
      if (document.hidden) stop();
      else if (!motionQuery.matches) start();
    };

    const resizeObserver = new ResizeObserver(() => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        layout();
      });
    });

    layout();
    if (!motionQuery.matches) start();
    resizeObserver.observe(root);
    motionQuery.addEventListener?.("change", handleMotionChange);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      stop();
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeObserver.disconnect();
      motionQuery.removeEventListener?.("change", handleMotionChange);
      document.removeEventListener("visibilitychange", handleVisibility);
      atlas = null;
      staticCtx.setTransform(1, 0, 0, 1, 0, 0);
      staticCtx.clearRect(0, 0, staticCanvas.width, staticCanvas.height);
      twinkleCtx.setTransform(1, 0, 0, 1, 0, 0);
      twinkleCtx.clearRect(
        0,
        0,
        twinkleCanvas.width,
        twinkleCanvas.height,
      );
    };
  }, [theme]);

  if (theme !== "blood-dark") return null;

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      data-blood-space="blood-dark"
      className="neo-space-backdrop fixed inset-0 z-0 overflow-hidden pointer-events-none"
    >
      <canvas
        ref={staticCanvasRef}
        className="absolute inset-0 block h-full w-full"
      />
      <canvas
        ref={twinkleCanvasRef}
        className="absolute inset-0 block h-full w-full"
      />
    </div>
  );
}

export default memo(ThemeBloodSpace);
