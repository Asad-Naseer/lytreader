import type { CSSProperties, ReactNode } from "react";
import type { ShelfTheme } from "../theme";
import { useBackdropDismiss } from "../utils/backdropDismiss";

const MODAL_SAFE_AREA_STYLE: CSSProperties = {
  paddingTop: "max(1rem, env(safe-area-inset-top))",
  paddingBottom: "max(1rem, var(--neo-safe-bottom))",
  paddingLeft: "max(1rem, env(safe-area-inset-left))",
  paddingRight: "max(1rem, env(safe-area-inset-right))",
};

interface ModalBackdropProps {
  onDismiss: () => void;
  disabled?: boolean;
  theme?: ShelfTheme;
  zClass?: string;
  variant?: "fixed" | "absolute";
  safeArea?: boolean;
  className?: string;
  style?: CSSProperties;
  onContextMenu?: (event: React.MouseEvent<HTMLDivElement>) => void;
  children: ReactNode;
}

export function ModalBackdrop({
  onDismiss,
  disabled = false,
  theme,
  zClass = "",
  variant = "fixed",
  safeArea = true,
  className = "",
  style,
  onContextMenu,
  children,
}: ModalBackdropProps) {
  const backdropDismissProps = useBackdropDismiss(onDismiss, disabled);
  const classes = [
    theme ? `theme-${theme}` : "",
    className,
    variant,
    "inset-0",
    zClass,
    "neo-overlay p-4 flex items-center justify-center",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      {...backdropDismissProps}
      onContextMenu={onContextMenu}
      className={classes}
      style={{ ...(safeArea ? MODAL_SAFE_AREA_STYLE : null), ...style }}
    >
      {children}
    </div>
  );
}

interface ModalPanelProps {
  role?: "dialog" | "alertdialog";
  ariaModal?: boolean;
  ariaLabelledby?: string;
  ariaDescribedby?: string;
  className?: string;
  children: ReactNode;
}

export function ModalPanel({
  role,
  ariaModal,
  ariaLabelledby,
  ariaDescribedby,
  className = "",
  children,
}: ModalPanelProps) {
  return (
    <div
      role={role}
      aria-modal={
        role && ariaModal !== false ? true : undefined
      }
      aria-labelledby={ariaLabelledby}
      aria-describedby={ariaDescribedby}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      className={`neo-panel neo-panel--modal w-full flex flex-col overflow-hidden ${className}`}
    >
      {children}
    </div>
  );
}

interface ModalCloseButtonProps {
  onClick: () => void;
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
}

export function ModalCloseButton({
  onClick,
  ariaLabel,
  disabled,
  className = "",
}: ModalCloseButtonProps) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
      className={`neo-btn neo-btn--icon-sm neo-btn--danger-hover ${className}`}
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
  );
}

interface ModalHeaderProps {
  title: ReactNode;
  titleId?: string;
  subtitle?: ReactNode;
  rightExtra?: ReactNode;
  ariaLabel: string;
  onClose: () => void;
  closeDisabled?: boolean;
}

export function ModalHeader({
  title,
  titleId,
  subtitle,
  rightExtra,
  ariaLabel,
  onClose,
  closeDisabled,
}: ModalHeaderProps) {
  const heading = (
    <h2
      id={titleId}
      className="flex items-center gap-2 text-base font-bold tracking-tight"
    >
      <span className="inline-block w-3 h-3 bg-neo-accent border-2 border-neo-border" />
      {title}
    </h2>
  );

  return (
    <div className="px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2 flex items-center justify-between gap-2">
      {subtitle ? (
        <div className="min-w-0">
          {heading}
          <p className="mt-0.5 pl-5 text-[10px] sm:text-[11px] font-semibold leading-snug text-neo-muted">
            {subtitle}
          </p>
        </div>
      ) : (
        heading
      )}
      <div className="flex items-center gap-2 shrink-0">
        {rightExtra}
        <ModalCloseButton
          ariaLabel={ariaLabel}
          onClick={onClose}
          disabled={closeDisabled}
        />
      </div>
    </div>
  );
}

const MODAL_FOOTER_CLASS =
  "px-4 py-3 border-t-2 border-neo-border bg-neo-surface-2 flex flex-wrap items-center justify-end gap-2";

interface ModalFooterProps {
  className?: string;
  children: ReactNode;
}

export function ModalFooter({ className = MODAL_FOOTER_CLASS, children }: ModalFooterProps) {
  return <div className={className}>{children}</div>;
}
