import { useEffect, useRef, useState } from "react";
import type { NoteModalState } from "./readerUtils";

interface HighlightNoteModalProps {
  noteModal: NoteModalState;
  isLight: boolean;
  onClose: () => void;
  onSave: (cfi: string, rawNote: string) => void | Promise<void>;
  onInputFocus: () => void;
}

export default function HighlightNoteModal({
  noteModal,
  isLight,
  onClose,
  onSave,
  onInputFocus,
}: HighlightNoteModalProps) {
  const [noteDraft, setNoteDraft] = useState<string>(noteModal.initialNote);
  const noteTextareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setNoteDraft(noteModal.initialNote);
    const t = setTimeout(() => {
      noteTextareaRef.current?.focus();
    }, 20);
    return () => clearTimeout(t);
  }, [noteModal]);

  return (
    <div
      onClick={onClose}
      className="absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-md rounded-2xl shadow-2xl border flex flex-col overflow-hidden ${
          isLight
            ? "bg-[#fdfaf3] border-stone-900/10 text-stone-800"
            : "bg-[#18181c] border-white/10 text-zinc-100"
        }`}
      >
        {/* Modal Header */}
        <div
          className={`flex items-center justify-between px-4 py-3.5 border-b ${
            isLight ? "border-stone-900/[0.08]" : "border-white/[0.08]"
          }`}
        >
          <h2 className="text-sm font-semibold tracking-tight">
            {noteModal.initialNote.trim() ? "Edit Note" : "Add Note"}
          </h2>
          <button
            onClick={onClose}
            aria-label="Close note modal"
            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
              isLight
                ? "text-stone-500 hover:bg-stone-900/[0.07] hover:text-stone-800"
                : "text-zinc-400 hover:bg-white/[0.08] hover:text-white"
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
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-4 space-y-3">
          {noteModal.highlightText && (
            <div
              className={`p-3 rounded-xl border max-h-28 overflow-y-auto text-xs italic leading-relaxed ${
                isLight
                  ? "bg-stone-900/[0.03] border-stone-900/[0.08] text-stone-600"
                  : "bg-white/[0.03] border-white/[0.08] text-zinc-400"
              }`}
            >
              "{noteModal.highlightText}"
            </div>
          )}

          <textarea
            ref={noteTextareaRef}
            rows={4}
            value={noteDraft}
            placeholder="Write a note for this highlight..."
            onFocus={onInputFocus}
            onChange={(e) => setNoteDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void onSave(noteModal.cfi, noteDraft);
              }
            }}
            className={`w-full rounded-xl px-3.5 py-2.5 text-sm border resize-y focus:outline-none transition-colors ${
              isLight
                ? "bg-white border-stone-900/10 text-stone-800 placeholder-stone-400 focus:border-blue-600/50"
                : "bg-white/[0.05] border-white/10 text-zinc-100 placeholder-zinc-500 focus:border-blue-400/50"
            }`}
          />
        </div>

        {/* Modal Footer */}
        <div
          className={`px-4 py-3 border-t flex items-center justify-between gap-2 ${
            isLight
              ? "border-stone-900/[0.08] bg-stone-900/[0.02]"
              : "border-white/[0.08] bg-white/[0.02]"
          }`}
        >
          <div>
            {noteModal.initialNote.trim() && (
              <button
                type="button"
                onClick={() => void onSave(noteModal.cfi, "")}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                  isLight
                    ? "bg-rose-600/10 hover:bg-rose-600/20 text-rose-700 border-rose-600/20"
                    : "bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border-rose-400/25"
                }`}
              >
                Remove Note
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                isLight
                  ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] text-stone-700 border-stone-900/10"
                  : "bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 border-white/10"
              }`}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void onSave(noteModal.cfi, noteDraft)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                isLight
                  ? "bg-blue-600 hover:bg-blue-700 text-white border-blue-600"
                  : "bg-blue-500 hover:bg-blue-600 text-white border-blue-500"
              }`}
            >
              Save Note
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}