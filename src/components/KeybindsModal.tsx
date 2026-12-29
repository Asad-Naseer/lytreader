import { useEffect } from "react";
import type { ShelfTheme } from "../App";
import { registerBackHandler } from "../platform";
import {
  ModalBackdrop,
  ModalHeader,
  ModalPanel,
} from "./ModalPrimitives";

interface KeybindsModalProps {
  isOpen: boolean;
  onClose: () => void;
  theme: ShelfTheme;
}

interface KeybindEntry {
  keys: string[];
  altKeys?: string[];
  description: string;
}

const renderKeyCombo = (keys: string[]) => (
  <div className="flex items-center gap-1.5">
    {keys.map((k, idx) => (
      <span key={`${k}-${idx}`} className="flex items-center gap-1.5">
        {idx > 0 && (
          <span className="font-mono text-xs font-bold text-neo-muted">+</span>
        )}
        <kbd className="neo-kbd">{k}</kbd>
      </span>
    ))}
  </div>
);

export function KeybindsModal({ isOpen, onClose, theme }: KeybindsModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    return registerBackHandler(() => {
      onClose();
      return true;
    });
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const globalKeybinds: KeybindEntry[] = [
    { keys: ["/"], description: "Open keyboard shortcuts" },
  ];

  const readerKeybinds: KeybindEntry[] = [
    { keys: ["A"], description: "Scroll 30% up (Previous page in Paged)" },
    { keys: ["S"], description: "Scroll 30% down (Next page in Paged)" },
    { keys: ["←"], description: "Previous page (Paged mode)" },
    { keys: ["→"], description: "Next page (Paged mode)" },
    { keys: ["Space"], description: "Next page / chapter" },
    { keys: ["Shift", "Space"], description: "Previous page / chapter" },
    {
      keys: ["Shift", "T"],
      altKeys: ["Caps Lock", "T"],
      description: "Toggle light/dark reader theme",
    },
    { keys: ["Esc"], description: "Cancel / close menu or return to shelf" },
  ];

  const readAloudKeybinds: KeybindEntry[] = [
    { keys: ["Space"], description: "Play / pause Read Aloud" },
    { keys: ["←"], description: "Previous line" },
    { keys: ["→"], description: "Next line" },
  ];

  const shelfKeybinds: KeybindEntry[] = [
    { keys: ["S"], description: "Sync library with Dropbox" },
    {
      keys: ["Shift", "T"],
      altKeys: ["Caps Lock", "T"],
      description: "Toggle light/dark shelf theme",
    },
    { keys: ["Esc"], description: "Close open menu, search, or modal" },
  ];

  const renderSection = (title: string, items: KeybindEntry[]) => (
    <div className="space-y-2">
      <p className="neo-label px-0.5">{title}</p>
      <div className="overflow-hidden rounded-neo border-2 border-neo-border bg-neo-surface shadow-[3px_3px_0_0_var(--neo-shadow)] divide-y-2 divide-neo-border">
        {items.map((item) => (
          <div
            key={`${title}-${item.description}`}
            className="px-3.5 py-2.5 flex items-center justify-between gap-3"
          >
            <span className="text-xs sm:text-sm font-medium text-neo-ink">
              {item.description}
            </span>
            <div className="flex flex-col items-end gap-1.5 shrink-0">
              {renderKeyCombo(item.keys)}
              {item.altKeys && (
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[10px] font-bold uppercase text-neo-muted">
                    or
                  </span>
                  {renderKeyCombo(item.altKeys)}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <ModalBackdrop theme={theme} zClass="z-[60]" onDismiss={onClose}>
      <ModalPanel className="max-w-md max-h-[84vh]">
        <ModalHeader
          title="Keyboard Shortcuts"
          ariaLabel="Close keyboard shortcuts"
          onClose={onClose}
        />

        {/* Card Body */}
        <div className="neo-scroll flex-1 overflow-y-auto p-4 space-y-5 bg-neo-surface">
          {renderSection("Global", globalKeybinds)}
          {renderSection("Reader", readerKeybinds)}
          {renderSection("Read Aloud (When Active)", readAloudKeybinds)}
          {renderSection("Shelf", shelfKeybinds)}
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
