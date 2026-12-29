import { useEffect } from "react";
import { registerBackHandler } from "../../../platform";
import type { ShelfTheme } from "../../../theme";
import {
  ModalBackdrop,
  ModalFooter,
  ModalHeader,
  ModalPanel,
} from "../../ModalPrimitives";

interface PdfExtractedModeModalProps {
  theme: ShelfTheme;
  onClose: () => void;
}

export default function PdfExtractedModeModal({
  theme,
  onClose,
}: PdfExtractedModeModalProps) {
  useEffect(() => {
    return registerBackHandler(() => {
      onClose();
      return true;
    });
  }, [onClose]);

  return (
    <ModalBackdrop
      theme={theme}
      zClass="z-[85]"
      onDismiss={onClose}
    >
      <ModalPanel
        role="dialog"
        ariaLabelledby="pdf-extracted-mode-title"
        className="max-w-md"
      >
        <ModalHeader
          title="Extracted Text Mode"
          titleId="pdf-extracted-mode-title"
          ariaLabel="Close extracted text information"
          onClose={onClose}
        />

        <div className="p-4 space-y-3 bg-neo-surface text-sm">
          <p className="leading-relaxed">
            PDFs now open with{" "}
            <span className="font-bold">Extracted Text Mode</span> enabled by
            default. Text is laid out like an EPUB so it can reflow, resize,
            and use themes more comfortably.
          </p>
          <div className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-3 text-xs font-medium leading-relaxed text-neo-ink space-y-1.5">
            <p>
              Turn it off any time from the reader footer to view the
              original fixed PDF pages.
            </p>
            <p>
              Your choice is remembered for future PDFs. Scanned PDFs without
              extractable text still show the original pages.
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
