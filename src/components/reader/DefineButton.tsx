import { useEffect, useRef } from "react";
import { armSyntheticClickGuard } from "./clickGuard";

const DEFINE_HOLD_MS = 500;
const DEFINE_CANCEL_MOVE_PX = 14;

export default function DefineButton({
  onTap,
  onHold,
}: {
  onTap: () => void;
  onHold: () => void;
}) {
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
  } | null>(null);
  const heldRef = useRef(false);
  const suppressClickRef = useRef(false);
  const onTapRef = useRef(onTap);
  const onHoldRef = useRef(onHold);

  useEffect(() => {
    onTapRef.current = onTap;
    onHoldRef.current = onHold;
  }, [onTap, onHold]);

  const clearHoldTimer = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const clearResetTimer = () => {
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearHoldTimer();
      clearResetTimer();
    };
  }, []);

  const scheduleClickReset = () => {
    clearResetTimer();
    resetTimerRef.current = setTimeout(() => {
      resetTimerRef.current = null;
      suppressClickRef.current = false;
    }, 60);
  };

  const cancelPress = () => {
    pressRef.current = null;
    heldRef.current = false;
    clearHoldTimer();
  };

  const handlePointerDown = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (event.button !== 0 || pressRef.current) return;
    clearHoldTimer();
    clearResetTimer();
    heldRef.current = false;
    suppressClickRef.current = true;
    pressRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is optional.
    }
    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null;
      if (!pressRef.current) return;
      pressRef.current = null;
      heldRef.current = true;
      // Hold actions can close the context card while the finger is still
      // down; guard the eventual compatibility click until release/click.
      armSyntheticClickGuard(0);
      onHoldRef.current();
    }, DEFINE_HOLD_MS);
  };

  const handlePointerMove = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    const dx = event.clientX - press.startX;
    const dy = event.clientY - press.startY;
    if (dx * dx + dy * dy > DEFINE_CANCEL_MOVE_PX * DEFINE_CANCEL_MOVE_PX) {
      cancelPress();
      scheduleClickReset();
    }
  };

  const handlePointerUp = (
    event: React.PointerEvent<HTMLButtonElement>,
  ) => {
    armSyntheticClickGuard();
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) {
      scheduleClickReset();
      return;
    }
    pressRef.current = null;
    clearHoldTimer();
    if (!heldRef.current) {
      onTapRef.current();
    }
    heldRef.current = false;
    scheduleClickReset();
  };

  const handlePointerCancel = () => {
    cancelPress();
    scheduleClickReset();
  };

  const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (event.detail === 0) {
      onTapRef.current();
    }
  };

  return (
    <button
      type="button"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onContextMenu={(event) => event.preventDefault()}
      onBlur={cancelPress}
      onClick={handleClick}
      title="Tap to define · Hold to search Google"
      aria-label="Define. Hold to search Google."
      className="neo-btn neo-btn--sm neo-define-btn"
    >
      <svg
        className="w-3.5 h-3.5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="9" />
        <line x1="3.6" y1="9" x2="20.4" y2="9" />
        <line x1="3.6" y1="15" x2="20.4" y2="15" />
        <path d="M12 3a14.5 14.5 0 0 0 0 18" />
        <path d="M12 3a14.5 14.5 0 0 1 0 18" />
      </svg>
      <span>Define</span>
    </button>
  );
}
