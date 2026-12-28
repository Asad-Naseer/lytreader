import { useEffect } from "react";
import { registerBackHandler } from "../../platform";
import type { ShelfTheme } from "../../theme";
import type { HighlightColor } from "../../utils/highlightColors";
import {
  HIGHLIGHT_COLOR_CONFIG,
} from "./readerUtils";
import { useBackdropDismiss } from "../../utils/backdropDismiss";

interface HighlightColorInfoModalProps {
  isOpen: boolean;
  theme: ShelfTheme;
  colorOrder: HighlightColor[];
  onClose: () => void;
}

export default function HighlightColorInfoModal({
  isOpen,
  theme,
  colorOrder,
  onClose,
}: HighlightColorInfoModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    return registerBackHandler(() => {
      onClose();
      return true;
    });
  }, [isOpen, onClose]);

  const backdropDismissProps = useBackdropDismiss(onClose, !isOpen);

  if (!isOpen) return null;

  return (
    <div
      {...backdropDismissProps}
      className={`theme-${theme} fixed inset-0 z-[72] neo-overlay p-4 flex items-center justify-center`}
      style={{
        paddingTop: "max(1rem, env(safe-area-inset-top))",
        paddingBottom: "max(1rem, var(--neo-safe-bottom))",
        paddingLeft: "max(1rem, env(safe-area-inset-left))",
        paddingRight: "max(1rem, env(safe-area-inset-right))",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="highlight-color-info-title"
        onPointerDown={(event) => event.stopPropagation()}
        className="neo-panel neo-panel--modal w-full max-w-sm flex flex-col overflow-hidden"
      >
        <div className="px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2 flex items-center justify-between gap-2">
          <h2
            id="highlight-color-info-title"
            className="flex items-center gap-2 text-base font-bold tracking-tight"
          >
            <span className="inline-block w-3 h-3 bg-neo-accent border-2 border-neo-border" />
            Highlight Colors
          </h2>
          <button
            type="button"
            aria-label="Close highlight color tip"
            onClick={onClose}
            className="neo-btn neo-btn--icon-sm neo-btn--danger-hover"
          >
            <svg
              className="w-4 h-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="p-4 space-y-3 bg-neo-surface text-sm">
          <p className="leading-relaxed">
            Drag a color to the first position in the color row to set it as
            the default for new highlights.
          </p>
          <div className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-3 flex flex-col items-center gap-2">
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {colorOrder.map((colorKey, index) => {
                const cfg = HIGHLIGHT_COLOR_CONFIG[colorKey];
                return (
                  <span
                    key={colorKey}
                    className={`neo-chip ${index === 0 ? "neo-chip--accent" : ""}`}
                  >
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 border-2 border-neo-border ${cfg.dotClass}`}
                    />
                    {cfg.label}
                  </span>
                );
              })}
            </div>
            <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-neo-muted">
              First = default color
            </p>
          </div>
        </div>

        <div className="px-4 py-3 border-t-2 border-neo-border bg-neo-surface-2 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="neo-btn neo-btn--sm"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
