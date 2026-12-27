import { useEffect, useRef, useState } from "react";
import { getShelfThemeLabel, type ShelfTheme } from "../theme";
import {
  primeThemeBuzzAudio,
  startThemeBuzz,
  stopThemeBuzz,
} from "../utils/themeFeedback";
import ThemeIcon from "./ThemeIcon";

const HOLD_DURATION_MS = 500;
const TAP_MIN_BUZZ_MS = 140;
const TAP_JITTER_MS = 230;
const CANCEL_MOVE_PX = 14;

type PressPhase = "idle" | "holding" | "tap";

interface ActivePress {
  pointerId: number | null;
  startX: number;
  startY: number;
  startedAt: number;
}

interface ThemeHoldButtonProps {
  theme: ShelfTheme;
  onTap: () => void;
  onHoldComplete: () => void;
}

export default function ThemeHoldButton({
  theme,
  onTap,
  onHoldComplete,
}: ThemeHoldButtonProps) {
  const [phase, setPhase] = useState<PressPhase>("idle");
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tapJitterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const tapSoundTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressRef = useRef<ActivePress | null>(null);
  const holdTriggeredRef = useRef(false);
  const pointerActivationRef = useRef(false);
  const onHoldCompleteRef = useRef(onHoldComplete);
  const onTapRef = useRef(onTap);

  useEffect(() => {
    onHoldCompleteRef.current = onHoldComplete;
  }, [onHoldComplete]);

  useEffect(() => {
    onTapRef.current = onTap;
  }, [onTap]);

  const clearTimer = (
    ref: React.MutableRefObject<ReturnType<typeof setTimeout> | null>,
  ) => {
    if (ref.current) {
      clearTimeout(ref.current);
      ref.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearTimer(holdTimerRef);
      clearTimer(tapJitterTimerRef);
      clearTimer(tapSoundTimerRef);
      if (!holdTriggeredRef.current) {
        stopThemeBuzz(0.015);
      }
    };
  }, []);

  const triggerHold = () => {
    if (!pressRef.current || holdTriggeredRef.current) return;
    holdTriggeredRef.current = true;
    pressRef.current = null;
    holdTimerRef.current = null;
    onHoldCompleteRef.current();
  };

  const beginPress = (
    pointerId: number | null,
    clientX: number,
    clientY: number,
  ) => {
    if (holdTriggeredRef.current || pressRef.current) return;

    clearTimer(holdTimerRef);
    clearTimer(tapJitterTimerRef);
    clearTimer(tapSoundTimerRef);

    pressRef.current = {
      pointerId,
      startX: clientX,
      startY: clientY,
      startedAt: performance.now(),
    };
    setPhase("holding");

    primeThemeBuzzAudio();
    startThemeBuzz();

    holdTimerRef.current = setTimeout(triggerHold, HOLD_DURATION_MS);
  };

  const cancelPress = () => {
    if (holdTriggeredRef.current) return;
    pressRef.current = null;
    clearTimer(holdTimerRef);
    clearTimer(tapSoundTimerRef);
    stopThemeBuzz(0.02);
    setPhase("idle");
  };

  const finishPress = (cancelled: boolean) => {
    const press = pressRef.current;
    if (!press || holdTriggeredRef.current) {
      if (cancelled) cancelPress();
      return;
    }
    if (!cancelled && performance.now() - press.startedAt >= HOLD_DURATION_MS) {
      triggerHold();
      return;
    }

    pressRef.current = null;
    clearTimer(holdTimerRef);

    if (cancelled) {
      clearTimer(tapSoundTimerRef);
      stopThemeBuzz(0.02);
      setPhase("idle");
      return;
    }

    const elapsed = performance.now() - press.startedAt;
    const remaining = Math.max(0, TAP_MIN_BUZZ_MS - elapsed);
    if (remaining > 0) {
      tapSoundTimerRef.current = setTimeout(() => {
        tapSoundTimerRef.current = null;
        stopThemeBuzz(0.035);
      }, remaining);
    } else {
      stopThemeBuzz(0.035);
    }

    onTapRef.current();

    setPhase("tap");
    clearTimer(tapJitterTimerRef);
    tapJitterTimerRef.current = setTimeout(() => {
      tapJitterTimerRef.current = null;
      setPhase("idle");
    }, TAP_JITTER_MS);
  };

  const releasePointerActivationSoon = () => {
    window.setTimeout(() => {
      pointerActivationRef.current = false;
    }, 0);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (pressRef.current) return;
    pointerActivationRef.current = true;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is optional.
    }
    beginPress(event.pointerId, event.clientX, event.clientY);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    const dx = event.clientX - press.startX;
    const dy = event.clientY - press.startY;
    if (dx * dx + dy * dy > CANCEL_MOVE_PX * CANCEL_MOVE_PX) {
      cancelPress();
      releasePointerActivationSoon();
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) {
      releasePointerActivationSoon();
      return;
    }
    finishPress(false);
    releasePointerActivationSoon();
  };

  const handlePointerCancel = () => {
    cancelPress();
    pointerActivationRef.current = false;
  };

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (pointerActivationRef.current) {
      pointerActivationRef.current = false;
      return;
    }
    if (event.detail === 0) {
      onHoldCompleteRef.current();
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.repeat) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onHoldCompleteRef.current();
    }
  };

  const label = getShelfThemeLabel(theme);
  const phaseClass =
    phase === "holding"
      ? "neo-theme-btn--holding"
      : phase === "tap"
        ? "neo-theme-btn--tap"
        : "";

  return (
    <button
      type="button"
      aria-label={`Theme: ${label}. Tap to switch light/dark, hold to choose themes.`}
      title="Tap to switch light/dark · Hold to choose themes"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onContextMenu={(event) => event.preventDefault()}
      onBlur={cancelPress}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={`neo-btn neo-btn--start w-full neo-theme-btn ${phaseClass}`}
    >
      <span className="flex items-center gap-2.5 truncate">
        <span className="w-7 h-7 rounded-neo border-2 border-neo-border bg-neo-accent text-neo-accent-ink flex items-center justify-center shrink-0">
          <ThemeIcon theme={theme} />
        </span>
        <span className="truncate">{label}</span>
      </span>
    </button>
  );
}
