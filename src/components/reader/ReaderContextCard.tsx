import { useLayoutEffect, useRef, useState } from "react";
import type { HighlightColor } from "../../utils/sync";
import {
  HIGHLIGHT_COLORS,
  HIGHLIGHT_COLOR_CONFIG,
  type ContextCardAnchor,
  type DeleteMenuState,
} from "./readerUtils";

interface ReaderContextCardProps {
  containerRef: { readonly current: HTMLDivElement | null };
  anchor: ContextCardAnchor;
  showTtsBar: boolean;
  selectionText: string;
  deleteMenu: DeleteMenuState | null;
  isLight: boolean;
  onOpenNote: (cfi: string) => void;
  onToggleColors: () => void;
  onChangeColor: (cfi: string, color: HighlightColor) => void;
  onDeleteHighlight: (cfi: string) => void;
  onCloseDeleteMenu: () => void;
  onDefine: () => void;
  onSearchSelection: () => void;
  onHighlightSelection: () => void;
  onCloseSelection: () => void;
}

export default function ReaderContextCard({
  containerRef,
  anchor,
  showTtsBar,
  selectionText,
  deleteMenu,
  isLight,
  onOpenNote,
  onToggleColors,
  onChangeColor,
  onDeleteHighlight,
  onCloseDeleteMenu,
  onDefine,
  onSearchSelection,
  onHighlightSelection,
  onCloseSelection,
}: ReaderContextCardProps) {
  const contextCardRef = useRef<HTMLDivElement>(null);
  const [contextCardCoords, setContextCardCoords] = useState<{
    left: number;
    top: number;
  } | null>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const card = contextCardRef.current;
    if (!anchor || !container || !card) {
      setContextCardCoords(null);
      return;
    }

    const cardWidth = card.offsetWidth;
    const cardHeight = card.offsetHeight;
    const containerWidth = container.clientWidth;
    const containerHeight = container.clientHeight;

    const minTop = 12;
    const maxTop = Math.max(
      minTop,
      containerHeight - cardHeight - (showTtsBar ? 92 : 16),
    );

    const left = Math.max(
      8,
      Math.min(anchor.x - cardWidth / 2, containerWidth - cardWidth - 8),
    );

    const aboveTop = anchor.top - cardHeight - 10;
    const belowTop = anchor.bottom + 14;
    const preferredTop = aboveTop >= minTop ? aboveTop : belowTop;
    const top = Math.max(minTop, Math.min(preferredTop, maxTop));

    setContextCardCoords({ left, top });
  }, [anchor, showTtsBar, selectionText, deleteMenu, containerRef]);

  return (
    <div
      ref={contextCardRef}
      style={{
        left: contextCardCoords ? `${contextCardCoords.left}px` : "0px",
        top: contextCardCoords ? `${contextCardCoords.top}px` : "0px",
        visibility: contextCardCoords ? "visible" : "hidden",
      }}
      className={`absolute z-[15] max-w-[calc(100%-16px)] rounded-2xl p-1.5 shadow-2xl border backdrop-blur-xl ${
        isLight
          ? "bg-[#fdfaf3]/95 text-stone-800 border-stone-900/10"
          : "bg-[#1e1e24]/95 text-zinc-100 border-white/10"
      }`}
    >
      {deleteMenu ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <button
              onClick={() => onOpenNote(deleteMenu.cfi)}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                isLight
                  ? "bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 border-amber-600/25"
                  : "bg-amber-500/18 hover:bg-amber-500/28 text-amber-300 border-amber-400/25"
              }`}
            >
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
              <span>{deleteMenu.hasNote ? "Edit Note" : "Add Note"}</span>
            </button>

            <button
              type="button"
              onClick={onToggleColors}
              aria-expanded={Boolean(deleteMenu.showColors)}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                deleteMenu.showColors
                  ? isLight
                    ? "bg-stone-900/[0.12] text-stone-900 border-stone-900/20"
                    : "bg-white/[0.16] text-white border-white/20"
                  : isLight
                    ? "bg-stone-900/[0.06] hover:bg-stone-900/[0.12] text-stone-800 border-stone-900/10"
                    : "bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100 border-white/10"
              }`}
            >
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  HIGHLIGHT_COLOR_CONFIG[deleteMenu.color].dotClass
                }`}
              />
              <span>Change Color</span>
            </button>

            <button
              onClick={() => onDeleteHighlight(deleteMenu.cfi)}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                isLight
                  ? "bg-rose-600/12 hover:bg-rose-600/20 text-rose-700 border-rose-600/20"
                  : "bg-rose-500/18 hover:bg-rose-500/28 text-rose-300 border-rose-400/25"
              }`}
            >
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                <path d="M10 11v6" />
                <path d="M14 11v6" />
              </svg>
              <span>Delete Highlight</span>
            </button>

            <button
              onClick={onCloseDeleteMenu}
              aria-label="Close context card"
              className={`p-1.5 rounded-xl text-xs transition-colors cursor-pointer ${
                isLight
                  ? "hover:bg-stone-900/[0.08] text-stone-500"
                  : "hover:bg-white/[0.1] text-zinc-400"
              }`}
            >
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          {deleteMenu.showColors && (
            <div
              className={`pt-1.5 border-t flex flex-wrap items-center justify-center gap-1.5 ${
                isLight ? "border-stone-900/10" : "border-white/10"
              }`}
            >
              {HIGHLIGHT_COLORS.map((colorKey) => {
                const cfg = HIGHLIGHT_COLOR_CONFIG[colorKey];
                const isSelected = deleteMenu.color === colorKey;
                return (
                  <button
                    key={colorKey}
                    type="button"
                    onClick={() => onChangeColor(deleteMenu.cfi, colorKey)}
                    className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                      isSelected
                        ? isLight
                          ? "bg-stone-900/[0.1] text-stone-900 border-stone-900/25"
                          : "bg-white/[0.15] text-white border-white/25"
                        : isLight
                          ? "bg-stone-900/[0.04] hover:bg-stone-900/[0.09] text-stone-700 border-stone-900/10"
                          : "bg-white/[0.05] hover:bg-white/[0.12] text-zinc-200 border-white/10"
                    }`}
                  >
                    <span
                      className={`w-3 h-3 rounded-full shrink-0 ${cfg.dotClass}`}
                    />
                    <span>{cfg.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-1.5 whitespace-nowrap">
          <button
            onClick={onDefine}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
              isLight
                ? "bg-stone-900/[0.06] hover:bg-stone-900/[0.12] text-stone-800 border-stone-900/10"
                : "bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100 border-white/10"
            }`}
          >
            <svg
              className="w-3.5 h-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="9" />
              <line x1="3.6" y1="9" x2="20.4" y2="9" />
              <line x1="3.6" y1="15" x2="20.4" y2="15" />
              <path d="M12 3a14.5 14.5 0 0 0 0 18" />
              <path d="M12 3a14.5 14.5 0 0 1 0 18" />
            </svg>
            <span>Define</span>
          </button>
          <button
            onClick={onSearchSelection}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
              isLight
                ? "bg-blue-600/12 hover:bg-blue-600/20 text-blue-700 border-blue-600/20"
                : "bg-blue-500/18 hover:bg-blue-500/28 text-blue-300 border-blue-400/25"
            }`}
          >
            <svg
              className="w-3.5 h-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="7" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <span>Search</span>
          </button>
          <button
            onClick={onHighlightSelection}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
              isLight
                ? "bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 border-amber-600/25"
                : "bg-amber-500/18 hover:bg-amber-500/28 text-amber-300 border-amber-400/25"
            }`}
          >
            <svg
              className="w-3.5 h-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
            <span>Highlight</span>
          </button>
          <button
            onClick={onCloseSelection}
            aria-label="Cancel selection"
            className={`p-1.5 rounded-xl text-xs transition-colors cursor-pointer ${
              isLight
                ? "hover:bg-stone-900/[0.08] text-stone-500"
                : "hover:bg-white/[0.1] text-zinc-400"
            }`}
          >
            <svg
              className="w-3.5 h-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}