import { memo, type CSSProperties } from "react";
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

function ThemeBloodSpace({ theme }: ThemeBloodSpaceProps) {
  if (theme !== "blood-dark") return null;

  return (
    <div
      aria-hidden="true"
      data-blood-space="blood-dark"
      className="neo-space-backdrop fixed inset-0 z-0 overflow-hidden pointer-events-none"
    >
      {SPACE_STARS.map((star) => {
        const style: CSSProperties = {
          left: `${star.x.toFixed(2)}%`,
          top: `${star.y.toFixed(2)}%`,
          width: `${star.size.toFixed(2)}px`,
          height: `${star.size.toFixed(2)}px`,
          backgroundColor: `rgba(${star.rgb}, ${star.alpha.toFixed(2)})`,
          boxShadow: star.glow
            ? `0 0 ${(star.size * 2.8).toFixed(1)}px rgba(${star.rgb}, 0.55)`
            : undefined,
          animationDuration: star.twinkle
            ? `${star.duration.toFixed(2)}s`
            : undefined,
          animationDelay: star.twinkle
            ? `-${star.delay.toFixed(2)}s`
            : undefined,
        };
        return (
          <span
            key={star.id}
            className={`neo-space-star${star.twinkle ? " neo-space-star--twinkle" : ""}`}
            style={style}
          />
        );
      })}
    </div>
  );
}

export default memo(ThemeBloodSpace);
