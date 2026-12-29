import { useEffect, useState } from "react";
import { registerBackHandler } from "../platform";
import type { ShelfTheme } from "../theme";
import {
  getWebInstallDescription,
  getWebInstallTitle,
  type WebInstallTarget,
} from "../utils/webInstall";
import {
  ModalBackdrop,
  ModalFooter,
  ModalHeader,
  ModalPanel,
} from "./ModalPrimitives";

interface WebInstallModalProps {
  theme: ShelfTheme;
  target: WebInstallTarget | null;
  onInstall: () => Promise<void>;
  onClose: () => void;
}

export default function WebInstallModal({
  theme,
  target,
  onInstall,
  onClose,
}: WebInstallModalProps) {
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!target) return;
    return registerBackHandler(() => {
      if (!busy) onClose();
      return true;
    });
  }, [target, busy, onClose]);

  if (!target) return null;

  const handleInstall = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onInstall();
    } finally {
      setBusy(false);
      onClose();
    }
  };

  const isLinux = target === "linux";

  return (
    <ModalBackdrop
      theme={theme}
      zClass="z-[88]"
      onDismiss={onClose}
      disabled={!target || busy}
    >
      <ModalPanel
        role="dialog"
        ariaLabelledby="web-install-title"
        className="max-w-md"
      >
        <ModalHeader
          title={getWebInstallTitle(target)}
          titleId="web-install-title"
          ariaLabel="Close install dialog"
          onClose={onClose}
          closeDisabled={busy}
        />

        <div className="p-4 space-y-3 bg-neo-surface text-sm">
          <p className="leading-relaxed">
            {getWebInstallDescription(target)}
          </p>
          <div className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-3 text-xs font-medium leading-relaxed text-neo-muted">
            {isLinux ? (
              <>
                Download the AppImage and run it directly, or manage it with
                Gearlever. You can also install it later from the library menu.
              </>
            ) : (
              <>
                Download the APK and open it to install. You may need to allow
                installs from your browser. You can also install it later from
                the library menu.
              </>
            )}
          </div>
        </div>

        <ModalFooter>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="neo-btn neo-btn--sm"
          >
            Not now
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleInstall()}
            className="neo-btn neo-btn--sm"
          >
            {busy ? (
              <span className="w-3.5 h-3.5 rounded-full border-2 border-neo-ink border-t-transparent animate-spin shrink-0" />
            ) : (
              <svg
                className="w-3.5 h-3.5"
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
            )}
            <span>{busy ? "Opening..." : "Install"}</span>
          </button>
        </ModalFooter>
      </ModalPanel>
    </ModalBackdrop>
  );
}
