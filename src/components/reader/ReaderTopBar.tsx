interface ReaderTopBarProps {
  isLight: boolean;
  onOpenMenu: () => void;
  onClose: () => void;
}

export default function ReaderTopBar({
  isLight,
  onOpenMenu,
  onClose,
}: ReaderTopBarProps) {
  return (
    <div
      className={`relative z-10 w-full shrink-0 flex justify-between items-center px-3 py-2.5 border-b backdrop-blur-md shadow-sm ${
        isLight
          ? "bg-[#f4ecd8]/92 text-stone-800 border-stone-900/10"
          : "bg-[#18181c]/92 text-zinc-100 border-white/[0.08]"
      }`}
    >
      <button
        onClick={onOpenMenu}
        className={`rounded-xl py-2 px-3 text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer ${
          isLight
            ? "hover:bg-stone-900/[0.07] text-stone-800"
            : "hover:bg-white/[0.08] text-zinc-100"
        }`}
      >
        <svg
          className="w-4 h-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <line x1="4" y1="6" x2="20" y2="6" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <line x1="4" y1="18" x2="20" y2="18" />
        </svg>
        <span>Menu</span>
      </button>

      <button
        onClick={onClose}
        className={`rounded-xl px-3.5 py-2 text-xs sm:text-sm font-medium border transition-colors cursor-pointer ${
          isLight
            ? "bg-rose-600/12 hover:bg-rose-600/20 text-rose-700 border-rose-600/20"
            : "bg-rose-500/16 hover:bg-rose-500/26 text-rose-300 border-rose-400/25"
        }`}
      >
        Close
      </button>
    </div>
  );
}