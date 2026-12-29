import { useEffect } from "react";
import { registerBackHandler } from "../../platform";
import type { ShelfTheme } from "../../theme";
import {
  HIGHLIGHT_COLOR_CONFIG,
  type HighlightColor,
} from "../../utils/highlightColors";
import {
  ModalBackdrop,
  ModalFooter,
  ModalHeader,
  ModalPanel,
} from "../ModalPrimitives";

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

  if (!isOpen) return null;

  return (
    <ModalBackdrop theme={theme} zClass="z-[72]" onDismiss={onClose}>
      <ModalPanel
        role="dialog"
        ariaLabelledby="highlight-color-info-title"
        className="max-w-sm"
      >
        <ModalHeader
          title="Highlight Colors"
          titleId="highlight-color-info-title"
          ariaLabel="Close highlight color tip"
          onClose={onClose}
        />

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

        <ModalFooter>
          <button
            type="button"
            onClick={onClose}
            className="neo-btn neo-btn--sm"
          >
            Got it
          </button>
        </ModalFooter>
      </ModalPanel>
    </ModalBackdrop>
  );
}
