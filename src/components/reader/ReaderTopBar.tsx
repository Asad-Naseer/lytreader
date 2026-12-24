interface ReaderTopBarProps {
  isLight: boolean;
  overlay?: boolean;
  onOpenMenu: () => void;
  onClose: () => void;
}

export default function ReaderTopBar({
  overlay = false,
  onOpenMenu,
  onClose,
}: ReaderTopBarProps) {
  return (
    <div
      className={`${
        overlay
          ? "absolute top-0 left-0 right-0 z-20"
          : "relative z-10 shrink-0"
      } w-full flex justify-between items-center px-3 py-2.5 neo-reader-topbar`}
    >
      <button onClick={onOpenMenu} className="neo-btn">
        <svg
          className="w-4 h-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <line x1="4" y1="6" x2="20" y2="6" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <line x1="4" y1="18" x2="20" y2="18" />
        </svg>
        <span>Menu</span>
      </button>

      <button onClick={onClose} className="neo-btn neo-btn--danger-hover">
        <svg
          className="w-3.5 h-3.5"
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
        <span>Close</span>
      </button>
    </div>
  );
}
