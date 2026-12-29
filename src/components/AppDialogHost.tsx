import { useEffect, useSyncExternalStore } from "react";
import { registerBackHandler } from "../platform";
import type { ShelfTheme } from "../theme";
import {
  getAppDialogSnapshot,
  settleAppDialog,
  subscribeAppDialog,
} from "../utils/appDialog";
import {
  ModalBackdrop,
  ModalFooter,
  ModalHeader,
  ModalPanel,
} from "./ModalPrimitives";

interface AppDialogHostProps {
  theme: ShelfTheme;
}

export default function AppDialogHost({ theme }: AppDialogHostProps) {
  const dialog = useSyncExternalStore(
    subscribeAppDialog,
    getAppDialogSnapshot,
    getAppDialogSnapshot,
  );

  useEffect(() => {
    if (!dialog) return;
    return registerBackHandler(() => {
      settleAppDialog(false);
      return true;
    });
  }, [dialog]);

  if (!dialog) return null;

  return (
    <ModalBackdrop
      theme={theme}
      zClass="z-[100]"
      onDismiss={() => settleAppDialog(false)}
    >
      <ModalPanel
        role="alertdialog"
        ariaLabelledby="app-dialog-title"
        ariaDescribedby="app-dialog-message"
        className="max-w-md max-h-[84vh]"
      >
        <ModalHeader
          title={dialog.title}
          titleId="app-dialog-title"
          ariaLabel="Close dialog"
          onClose={() => settleAppDialog(false)}
        />

        <div className="neo-scroll flex-1 overflow-y-auto overscroll-contain p-4 bg-neo-surface text-sm">
          <p id="app-dialog-message" className="leading-relaxed break-words">
            {dialog.message}
          </p>
        </div>

        <ModalFooter>
          {dialog.type === "confirm" && (
            <button
              type="button"
              onClick={() => settleAppDialog(false)}
              className="neo-btn neo-btn--sm"
            >
              {dialog.cancelLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => settleAppDialog(true)}
            className={`neo-btn neo-btn--sm ${dialog.danger ? "neo-btn--danger-hover" : ""}`}
          >
            {dialog.confirmLabel}
          </button>
        </ModalFooter>
      </ModalPanel>
    </ModalBackdrop>
  );
}
