import { useEffect, useRef, useState } from "react";
import type { NoteModalState } from "./readerUtils";
import { useBackdropDismiss } from "../../utils/backdropDismiss";

interface HighlightNoteModalProps {
  noteModal: NoteModalState;
  isLight: boolean;
  onClose: () => void;
  onSave: (cfi: string, rawNote: string) => void | Promise<void>;
  onInputFocus: () => void;
}

export default function HighlightNoteModal({
  noteModal,
  onClose,
  onSave,
  onInputFocus,
}: HighlightNoteModalProps) {
  const [noteDraft, setNoteDraft] = useState<string>(noteModal.initialNote);
  const noteTextareaRef = useRef<HTMLTextAreaElement>(null);
  const backdropDismissProps = useBackdropDismiss(onClose);

  useEffect(() => {
    setNoteDraft(noteModal.initialNote);
    const t = setTimeout(() => {
      noteTextareaRef.current?.focus();
    }, 20);
    return () => clearTimeout(t);
  }, [noteModal]);

  return (
    <div
      {...backdropDismissProps}
      className="absolute inset-0 z-30 flex items-center justify-center neo-overlay p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="neo-panel neo-panel--modal w-full max-w-md flex flex-col overflow-hidden"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2">
          <h2 className="flex items-center gap-2 text-base font-bold tracking-tight">
            <span className="inline-block w-3 h-3 bg-neo-accent border-2 border-neo-border" />
            {noteModal.initialNote.trim() ? "Edit Note" : "Add Note"}
          </h2>
          <button
            onClick={onClose}
            aria-label="Close note modal"
            className="neo-btn neo-btn--icon-sm neo-btn--danger-hover"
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
        </div>

        {/* Modal Body */}
        <div className="p-4 space-y-3 bg-neo-surface">
          {noteModal.highlightText && (
            <div className="p-3 rounded-neo border-2 border-neo-border bg-neo-surface-2 max-h-28 overflow-y-auto neo-scroll text-xs italic leading-relaxed font-medium text-neo-muted">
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
            className="neo-input resize-y"
          />
        </div>

        {/* Modal Footer */}
        <div className="px-4 py-3 border-t-2 border-neo-border bg-neo-surface-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            {noteModal.initialNote.trim() && (
              <button
                type="button"
                onClick={() => void onSave(noteModal.cfi, "")}
                className="neo-btn neo-btn--danger-hover neo-btn--sm"
              >
                Remove Note
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="neo-btn neo-btn--sm"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void onSave(noteModal.cfi, noteDraft)}
              className="neo-btn neo-btn--sm"
            >
              Save Note
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
