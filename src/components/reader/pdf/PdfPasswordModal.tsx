import { useEffect, useRef, useState } from "react";
import {
  ModalBackdrop,
  ModalFooter,
  ModalHeader,
  ModalPanel,
} from "../../ModalPrimitives";
import { registerBackHandler } from "../../../platform";

interface PdfPasswordModalProps {
  fileName: string;
  errorMessage: string | null;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}

export default function PdfPasswordModal({
  fileName,
  errorMessage,
  onSubmit,
  onCancel,
}: PdfPasswordModalProps) {
  const [password, setPassword] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    return registerBackHandler(() => {
      onCancel();
      return true;
    });
  }, [onCancel]);

  return (
    <ModalBackdrop zClass="z-[60]" onDismiss={onCancel}>
      <ModalPanel className="max-w-md">
        <ModalHeader
          title="Password Required"
          ariaLabel="Close password prompt"
          onClose={onCancel}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(password);
          }}
          className="bg-neo-surface"
        >
          <div className="p-4 space-y-3">
            <p className="text-xs sm:text-sm font-medium leading-relaxed text-neo-muted">
              "{fileName}" is password protected. Enter the password to open
              it.
            </p>
            <input
              ref={inputRef}
              type="password"
              value={password}
              autoComplete="off"
              placeholder="Password"
              onChange={(e) => setPassword(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              className="neo-input"
              aria-label="PDF password"
            />
            {errorMessage && (
              <p
                role="alert"
                className="text-xs font-bold text-neo-danger"
              >
                {errorMessage}
              </p>
            )}
          </div>
          <ModalFooter className="px-4 py-3 border-t-2 border-neo-border bg-neo-surface-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="neo-btn neo-btn--sm"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!password}
              className="neo-btn neo-btn--sm"
            >
              Unlock
            </button>
          </ModalFooter>
        </form>
      </ModalPanel>
    </ModalBackdrop>
  );
}
