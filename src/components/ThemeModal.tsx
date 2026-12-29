import { useEffect, useState } from "react";
import { registerBackHandler } from "../platform";
import {
  DARK_THEME_OPTIONS,
  LIGHT_THEME_OPTIONS,
  getShelfThemeLabel,
  isLightShelfTheme,
  type DarkShelfTheme,
  type LightShelfTheme,
  type ShelfTheme,
} from "../theme";
import {
  ModalBackdrop,
  ModalHeader,
  ModalPanel,
} from "./ModalPrimitives";

interface ThemeModalProps {
  isOpen: boolean;
  onClose: () => void;
  theme: ShelfTheme;
  selectedLightTheme: LightShelfTheme;
  selectedDarkTheme: DarkShelfTheme;
  onSelectTheme: (theme: ShelfTheme) => void;
}

type OpenDropdown = "light" | "dark" | null;

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={`w-4 h-4 shrink-0 transition-transform duration-150 ${open ? "rotate-180" : ""}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      className="w-4 h-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function ThemeModalContent({
  onClose,
  theme,
  selectedLightTheme,
  selectedDarkTheme,
  onSelectTheme,
}: Omit<ThemeModalProps, "isOpen">) {
  const [openDropdown, setOpenDropdown] = useState<OpenDropdown>(null);

  useEffect(() => {
    return registerBackHandler(() => {
      if (openDropdown) {
        setOpenDropdown(null);
        return true;
      }
      onClose();
      return true;
    });
  }, [onClose, openDropdown]);

  const activeIsLight = isLightShelfTheme(theme);
  const lightOpen = openDropdown === "light";
  const darkOpen = openDropdown === "dark";

  const chooseTheme = (nextTheme: ShelfTheme) => {
    onSelectTheme(nextTheme);
    setOpenDropdown(null);
  };

  return (
    <ModalBackdrop theme={theme} zClass="z-[70]" onDismiss={onClose}>
      <ModalPanel
        role="dialog"
        ariaLabelledby="theme-modal-title"
        className="max-w-md max-h-[84vh]"
      >
        <ModalHeader
          title="Themes"
          titleId="theme-modal-title"
          ariaLabel="Close themes"
          onClose={onClose}
        />

        <div className="neo-scroll flex-1 overflow-y-auto p-4 space-y-5 bg-neo-surface">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <label id="theme-light-label" className="neo-label">
                Light Theme
              </label>
              {activeIsLight && (
                <span className="neo-chip neo-chip--accent">Active</span>
              )}
            </div>
            <button
              type="button"
              id="theme-light-select"
              aria-haspopup="listbox"
              aria-expanded={lightOpen}
              aria-controls="theme-light-options"
              aria-labelledby="theme-light-label theme-light-select"
              onClick={() =>
                setOpenDropdown((current) =>
                  current === "light" ? null : "light",
                )
              }
              className="neo-input neo-select-trigger"
            >
              <span className="truncate">
                {getShelfThemeLabel(selectedLightTheme)}
              </span>
              <ChevronIcon open={lightOpen} />
            </button>
            {lightOpen && (
              <div
                id="theme-light-options"
                role="listbox"
                aria-labelledby="theme-light-label"
                className="neo-options-panel"
              >
                {LIGHT_THEME_OPTIONS.map((option) => {
                  const selected = option === selectedLightTheme;
                  return (
                    <button
                      key={option}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-theme-option={option}
                      onClick={() => chooseTheme(option)}
                      className={`neo-option ${selected ? "neo-option--selected" : ""}`}
                    >
                      <span className="truncate">
                        {getShelfThemeLabel(option)}
                      </span>
                      {selected && <CheckIcon />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <label id="theme-dark-label" className="neo-label">
                Dark Theme
              </label>
              {!activeIsLight && (
                <span className="neo-chip neo-chip--accent">Active</span>
              )}
            </div>
            <button
              type="button"
              id="theme-dark-select"
              aria-haspopup="listbox"
              aria-expanded={darkOpen}
              aria-controls="theme-dark-options"
              aria-labelledby="theme-dark-label theme-dark-select"
              onClick={() =>
                setOpenDropdown((current) =>
                  current === "dark" ? null : "dark",
                )
              }
              className="neo-input neo-select-trigger"
            >
              <span className="truncate">
                {getShelfThemeLabel(selectedDarkTheme)}
              </span>
              <ChevronIcon open={darkOpen} />
            </button>
            {darkOpen && (
              <div
                id="theme-dark-options"
                role="listbox"
                aria-labelledby="theme-dark-label"
                className="neo-options-panel"
              >
                {DARK_THEME_OPTIONS.map((option) => {
                  const selected = option === selectedDarkTheme;
                  return (
                    <button
                      key={option}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-theme-option={option}
                      onClick={() => chooseTheme(option)}
                      className={`neo-option ${selected ? "neo-option--selected" : ""}`}
                    >
                      <span className="truncate">
                        {getShelfThemeLabel(option)}
                      </span>
                      {selected && <CheckIcon />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-3 text-xs font-medium leading-relaxed text-neo-muted">
            Tap the theme button in the menu to switch between your chosen
            light and dark themes, or hold it to reopen this panel. Shift+T
            does the same.
          </div>
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}

export default function ThemeModal({
  isOpen,
  ...props
}: ThemeModalProps) {
  if (!isOpen) return null;
  return <ThemeModalContent {...props} />;
}
