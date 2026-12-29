import { useEffect, useRef, useState } from "react";
import type { NoteModalState } from "./readerUtils";
import {
  ModalBackdrop,
  ModalFooter,
  ModalHeader,
  ModalPanel,
} from "../ModalPrimitives";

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
  useEffect(() => {
    setNoteDraft(noteModal.initialNote);
    const t = setTimeout(() => {
      noteTextareaRef.current?.focus();
    }, 20);
    return () => clearTimeout(t);
  }, [noteModal]);

  return (
    <ModalBackdrop
      variant="absolute"
      zClass="z-30"
      safeArea={false}
      onDismiss={onClose}
    >
      <ModalPanel className="max-w-md">
        <ModalHeader
          title={noteModal.initialNote.trim() ? "Edit Note" : "Add Note"}
          ariaLabel="Close note modal"
          onClose={onClose}
        />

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

        <ModalFooter className="px-4 py-3 border-t-2 border-neo-border bg-neo-surface-2 flex flex-wrap items-center justify-between gap-2">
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
        </ModalFooter>
      </ModalPanel>
    </ModalBackdrop>
  );
}