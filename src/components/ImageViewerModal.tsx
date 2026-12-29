import { useCallback, useEffect, useRef, useState } from "react";
import {
  copyImageToClipboard,
  registerBackHandler,
  saveImageFile,
} from "../platform";
import type { ShelfTheme } from "../theme";

interface ImageViewerModalProps {
  url: string;
  theme: ShelfTheme;
  bookTitle?: string;
  onClose: () => void;
}

interface ViewTransform {
  scale: number;
  tx: number;
  ty: number;
}

interface SaveMenuState {
  x: number;
  y: number;
  kind: "mouse" | "touch";
}

const MIN_SCALE = 1;
const MAX_SCALE = 8;
const LONG_PRESS_MS = 380;
const TAP_SLOP_PX = 7;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const getPointerDistance = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

const getPointerMidpoint = (
  a: { x: number; y: number },
  b: { x: number; y: number },
) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

const inferMimeFromUrl = (url: string): string => {
  const clean = url.split("?")[0].split("#")[0].toLowerCase();
  if (clean.endsWith(".jpg") || clean.endsWith(".jpeg")) return "image/jpeg";
  if (clean.endsWith(".png")) return "image/png";
  if (clean.endsWith(".webp")) return "image/webp";
  if (clean.endsWith(".gif")) return "image/gif";
  if (clean.endsWith(".svg")) return "image/svg+xml";
  if (clean.endsWith(".avif")) return "image/avif";
  return "image/png";
};

const extensionForMime = (mime: string): string => {
  switch (mime) {
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/svg+xml":
      return "svg";
    case "image/avif":
      return "avif";
    case "image/png":
      return "png";
    default:
      return "png";
  }
};

export default function ImageViewerModal({
  url,
  theme,
  bookTitle,
  onClose,
}: ImageViewerModalProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [view, setView] = useState<ViewTransform>({ scale: 1, tx: 0, ty: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;

  const [menu, setMenu] = useState<SaveMenuState | null>(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;

  const [feedback, setFeedback] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isCopying, setIsCopying] = useState(false);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragRef = useRef<{
    startX: number;
    startY: number;
    startTx: number;
    startTy: number;
    moved: boolean;
    startedOnImage: boolean;
  } | null>(null);
  const pinchRef = useRef<{
    startDistance: number;
    startScale: number;
    startTx: number;
    startTy: number;
    startMid: { x: number; y: number };
  } | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);
  const backdropClosePendingRef = useRef(false);
  const lastPointerTypeRef = useRef<string>("mouse");
  const lastTouchAtRef = useRef<number>(0);
  const mountedAtRef = useRef<number>(performance.now());
  const viewerPointerSeenRef = useRef<boolean>(false);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clampView = useCallback((candidate: ViewTransform): ViewTransform => {
    const scale = clamp(candidate.scale, MIN_SCALE, MAX_SCALE);
    if (scale <= 1.001) {
      return { scale: 1, tx: 0, ty: 0 };
    }
    const stage = stageRef.current;
    const img = imgRef.current;
    const vw = stage?.clientWidth ?? window.innerWidth;
    const vh = stage?.clientHeight ?? window.innerHeight;
    const bw = img?.offsetWidth ?? 0;
    const bh = img?.offsetHeight ?? 0;
    const maxTx = Math.max(0, (bw * scale - vw) / 2);
    const maxTy = Math.max(0, (bh * scale - vh) / 2);
    return {
      scale,
      tx: clamp(candidate.tx, -maxTx, maxTx),
      ty: clamp(candidate.ty, -maxTy, maxTy),
    };
  }, []);

  const showFeedback = useCallback((message: string) => {
    setFeedback(message);
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      feedbackTimerRef.current = null;
      setFeedback(null);
    }, 3200);
  }, []);

  const clearLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  };

  const openMenuAt = useCallback((x: number, y: number, kind: "mouse" | "touch") => {
    setMenu({ x, y, kind });
  }, []);

  // Reset zoom when the viewed image changes
  useEffect(() => {
    setView({ scale: 1, tx: 0, ty: 0 });
    setMenu(null);
    setFeedback(null);
    pointersRef.current.clear();
    dragRef.current = null;
    pinchRef.current = null;
    longPressFiredRef.current = false;
    mountedAtRef.current = performance.now();
    viewerPointerSeenRef.current = false;
    clearLongPress();
  }, [url]);

  // Cleanup timers
  useEffect(() => {
    return () => {
      clearLongPress();
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  // Close save menu first on Back/Escape; otherwise close the viewer
  useEffect(() => {
    return registerBackHandler(() => {
      if (menuRef.current) {
        setMenu(null);
        return true;
      }
      onCloseRef.current();
      return true;
    });
  }, []);

  // Wheel zoom around cursor (non-passive listener)
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (menuRef.current) {
        setMenu(null);
        return;
      }
      const rect = stage.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const current = viewRef.current;
      const factor = Math.exp(-e.deltaY * 0.0015);
      const nextScale = clamp(current.scale * factor, MIN_SCALE, MAX_SCALE);
      if (Math.abs(nextScale - current.scale) < 0.0005) return;
      const px = (e.clientX - cx - current.tx) / current.scale;
      const py = (e.clientY - cy - current.ty) / current.scale;
      const candidate = clampView({
        scale: nextScale,
        tx: e.clientX - cx - nextScale * px,
        ty: e.clientY - cy - nextScale * py,
      });
      viewRef.current = candidate;
      setView(candidate);
    };
    stage.addEventListener("wheel", handleWheel, { passive: false });
    return () => stage.removeEventListener("wheel", handleWheel);
  }, [clampView]);

  // Keep image within bounds when viewport resizes
  useEffect(() => {
    const handleResize = () => {
      const next = clampView(viewRef.current);
      viewRef.current = next;
      setView(next);
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [clampView]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    viewerPointerSeenRef.current = true;
    lastPointerTypeRef.current = e.pointerType;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    backdropClosePendingRef.current = false;
    if (menu) setMenu(null);

    if (e.pointerType !== "mouse") lastTouchAtRef.current = Date.now();

    const stage = stageRef.current;
    if (stage) {
      try {
        stage.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failures
      }
    }

    const point = { x: e.clientX, y: e.clientY };
    pointersRef.current.set(e.pointerId, point);

    if (pointersRef.current.size === 1) {
      const current = viewRef.current;
      dragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startTx: current.tx,
        startTy: current.ty,
        moved: false,
        startedOnImage: e.target === imgRef.current,
      };
      pinchRef.current = null;
      longPressFiredRef.current = false;

      if (e.pointerType !== "mouse") {
        clearLongPress();
        longPressStartRef.current = point;
        longPressTimerRef.current = setTimeout(() => {
          longPressTimerRef.current = null;
          if (
            pointersRef.current.size === 1 &&
            dragRef.current &&
            !dragRef.current.moved &&
            longPressStartRef.current
          ) {
            longPressFiredRef.current = true;
            dragRef.current.moved = true;
            openMenuAt(
              longPressStartRef.current.x,
              longPressStartRef.current.y,
              "touch",
            );
          }
        }, LONG_PRESS_MS);
      }
      return;
    }

    if (pointersRef.current.size === 2) {
      clearLongPress();
      if (dragRef.current) dragRef.current.moved = true;
      const [a, b] = Array.from(pointersRef.current.values());
      const current = viewRef.current;
      pinchRef.current = {
        startDistance: Math.max(1, getPointerDistance(a, b)),
        startScale: current.scale,
        startTx: current.tx,
        startTy: current.ty,
        startMid: getPointerMidpoint(a, b),
      };
      dragRef.current = null;
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    const point = { x: e.clientX, y: e.clientY };
    pointersRef.current.set(e.pointerId, point);

    if (pointersRef.current.size >= 2 && pinchRef.current) {
      const [a, b] = Array.from(pointersRef.current.values());
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const pinch = pinchRef.current;
      const distance = getPointerDistance(a, b);
      const mid = getPointerMidpoint(a, b);
      const nextScale = clamp(
        pinch.startScale * (distance / pinch.startDistance),
        MIN_SCALE,
        MAX_SCALE,
      );
      const px = (pinch.startMid.x - cx - pinch.startTx) / pinch.startScale;
      const py = (pinch.startMid.y - cy - pinch.startTy) / pinch.startScale;
      const candidate = clampView({
        scale: nextScale,
        tx: mid.x - cx - nextScale * px,
        ty: mid.y - cy - nextScale * py,
      });
      viewRef.current = candidate;
      setView(candidate);
      return;
    }

    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > TAP_SLOP_PX) {
      drag.moved = true;
      clearLongPress();
    }
    if (drag.moved && viewRef.current.scale > 1.001) {
      const candidate = clampView({
        scale: viewRef.current.scale,
        tx: drag.startTx + dx,
        ty: drag.startTy + dy,
      });
      viewRef.current = candidate;
      setView(candidate);
    }
  };

  const finishPointer = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.delete(e.pointerId);

    const stage = stageRef.current;
    if (stage) {
      try {
        stage.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore release failures
      }
    }

    if (pointersRef.current.size === 1) {
      clearLongPress();
      const [remaining] = Array.from(pointersRef.current.values());
      const current = viewRef.current;
      dragRef.current = {
        startX: remaining.x,
        startY: remaining.y,
        startTx: current.tx,
        startTy: current.ty,
        moved: true,
        startedOnImage: true,
      };
      pinchRef.current = null;
      return;
    }

    if (pointersRef.current.size === 0) {
      clearLongPress();
      const drag = dragRef.current;
      const wasLongPress = longPressFiredRef.current;
      dragRef.current = null;
      pinchRef.current = null;
      longPressFiredRef.current = false;
      if (
        !cancelled &&
        drag &&
        !drag.moved &&
        !wasLongPress &&
        !drag.startedOnImage
      ) {
        backdropClosePendingRef.current = true;
      }
    }
  };

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!backdropClosePendingRef.current) return;
    backdropClosePendingRef.current = false;
    e.stopPropagation();
    onCloseRef.current();
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    clearLongPress();
    // Ignore the compatibility contextmenu emitted after a long-press on the
    // page image that just opened this viewer; the finger never pressed down
    // inside the viewer.
    if (
      !viewerPointerSeenRef.current &&
      e.button !== 2 &&
      performance.now() - mountedAtRef.current < 1200
    ) {
      return;
    }
    const recentlyTouched = Date.now() - lastTouchAtRef.current < 900;
    const pointerType = lastPointerTypeRef.current;
    if (recentlyTouched || pointerType === "touch") {
      // Long-press context menu is handled by the timer; avoid double-opening.
      if (!menuRef.current) {
        openMenuAt(e.clientX, e.clientY, "touch");
      }
      return;
    }
    openMenuAt(e.clientX, e.clientY, "mouse");
  };

  const handleCopyImage = async () => {
    if (isCopying || isSaving) return;
    setIsCopying(true);
    setMenu(null);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error("Could not load the image.");
      const blob = await response.blob();
      const mime = blob.type || inferMimeFromUrl(url);
      const normalizedBlob =
        blob.type === mime ? blob : new Blob([blob], { type: mime });
      const result = await copyImageToClipboard(normalizedBlob);
      if (result.message) showFeedback(result.message);
    } catch (error) {
      console.error("Failed to copy image:", error);
      showFeedback(
        error instanceof Error && error.message
          ? error.message
          : "Could not copy image.",
      );
    } finally {
      setIsCopying(false);
    }
  };

  const handleSaveImage = async () => {
    if (isSaving || isCopying) return;
    setIsSaving(true);
    setMenu(null);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error("Could not load the image.");
      const blob = await response.blob();
      const mime = blob.type || inferMimeFromUrl(url);
      const ext = extensionForMime(mime);
      const fileName = `lytreader-image-${new Date()
        .toISOString()
        .replace(/[:.]/g, "-")
        .slice(0, 19)}.${ext}`;
      const normalizedBlob =
        blob.type === mime ? blob : new Blob([blob], { type: mime });
      const folderName = (bookTitle ?? "").trim() || "Untitled";
      const result = await saveImageFile(
        normalizedBlob,
        fileName,
        mime,
        folderName,
      );
      if (result.canceled) return;
      if (result.message) showFeedback(result.message);
    } catch (error) {
      console.error("Failed to save image:", error);
      showFeedback(
        error instanceof Error && error.message
          ? error.message
          : "Could not save image.",
      );
    } finally {
      setIsSaving(false);
    }
  };

  const menuStyle: React.CSSProperties =
    menu?.kind === "touch"
      ? {
          position: "fixed",
          left: "50%",
          bottom: "calc(1rem + var(--neo-safe-bottom))",
          transform: "translateX(-50%)",
        }
      : menu
        ? {
            position: "fixed",
            left: clamp(menu.x, 10, Math.max(10, window.innerWidth - 190)),
            top: clamp(menu.y, 10, Math.max(10, window.innerHeight - 120)),
          }
        : {};

  return (
    <div
      className={`theme-${theme} fixed inset-0 z-[80] select-none overflow-hidden`}
      style={{ backgroundColor: "rgba(0, 0, 0, 0.94)" }}
      role="dialog"
      aria-modal="true"
      aria-label="Image viewer"
      onClick={handleBackdropClick}
    >
      <div
        ref={stageRef}
        className="absolute inset-0 flex items-center justify-center overflow-hidden"
        style={{ touchAction: "none" }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        onContextMenu={handleContextMenu}
      >
        <img
          ref={imgRef}
          src={url}
          alt="Book illustration"
          draggable={false}
          onDragStart={(e) => e.preventDefault()}
          onDoubleClick={(e) => e.preventDefault()}
          className="max-w-full max-h-full object-contain"
          style={{
            transform: `translate3d(${view.tx}px, ${view.ty}px, 0) scale(${view.scale})`,
            transformOrigin: "center center",
            willChange: "transform",
          }}
        />
      </div>

      {/* Header controls */}
      <div
        className="absolute top-0 right-0 z-10 flex items-center gap-2 pointer-events-none"
        style={{
          paddingTop: "max(0.75rem, env(safe-area-inset-top))",
          paddingRight: "max(0.75rem, env(safe-area-inset-right))",
        }}
      >
        <button
          type="button"
          aria-label="Close image viewer"
          onClick={() => onCloseRef.current()}
          className="neo-btn neo-btn--icon-lg neo-btn--danger-hover pointer-events-auto shadow-lg"
        >
          <svg
            className="w-5 h-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>

      {/* Save menu / bottom sheet */}
      {menu && (
        <div
          className="absolute inset-0 z-20"
          onPointerDown={(e) => {
            e.preventDefault();
            setMenu(null);
          }}
          onContextMenu={(e) => {
            // A touch long-press can emit a contextmenu event after the menu
            // already opened; swallow it instead of closing the menu.
            e.preventDefault();
          }}
        >
          <div
            role="menu"
            aria-label="Image actions"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className={`neo-panel p-2 ${
              menu.kind === "touch"
                ? "w-[min(20rem,calc(100vw-2rem))] flex flex-col gap-1.5"
                : "w-44 flex flex-col gap-1"
            }`}
            style={menuStyle}
          >
            <button
              type="button"
              role="menuitem"
              disabled={isCopying || isSaving}
              onClick={() => void handleCopyImage()}
              className="neo-menu-item"
            >
              <svg
                className="w-4 h-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="9" y="9" width="11" height="11" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              <span>{isCopying ? "Copying…" : "Copy image"}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={isSaving || isCopying}
              onClick={() => void handleSaveImage()}
              className="neo-menu-item"
            >
              <svg
                className="w-4 h-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>{isSaving ? "Saving…" : "Save image"}</span>
            </button>
            {menu.kind === "touch" && (
              <button
                type="button"
                role="menuitem"
                onClick={() => setMenu(null)}
                className="neo-menu-item"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      )}

      {/* Save feedback toast */}
      {feedback && (
        <div
          className="absolute left-1/2 -translate-x-1/2 z-30 w-[calc(100%-2rem)] max-w-sm pointer-events-none"
          style={{ bottom: "calc(1rem + var(--neo-safe-bottom))" }}
        >
          <div
            role="status"
            className="neo-floating px-4 py-3 text-xs sm:text-sm font-bold text-center break-words"
          >
            {feedback}
          </div>
        </div>
      )}
    </div>
  );
}
