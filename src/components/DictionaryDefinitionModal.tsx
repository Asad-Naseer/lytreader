import { useRef } from "react";
import type { ShelfTheme } from "../theme";
import type {
  DictionaryLookupResult,
  DictionaryPos,
  DictionaryPronunciation,
} from "../dictionary/types";
import DefineButton from "./reader/DefineButton";
import {
  ModalBackdrop,
  ModalHeader,
  ModalPanel,
} from "./ModalPrimitives";
import { useDictionaryDefinitionSelection } from "./useDictionaryDefinitionSelection";

const POS_LABEL: Record<DictionaryPos, string> = {
  n: "Noun",
  v: "Verb",
  a: "Adjective",
  r: "Adverb",
};

const POS_ORDER: DictionaryPos[] = ["n", "v", "a", "r"];

const formatPronunciation = (item: DictionaryPronunciation): string =>
  item.variety
    ? `${item.variety} /${item.value}/`
    : `/${item.value}/`;

interface DictionaryDefinitionModalProps {
  theme: ShelfTheme;
  result: DictionaryLookupResult;
  onDefine: (query: string, forceOnline: boolean) => void;
  onClose: () => void;
}


export default function DictionaryDefinitionModal({
  theme,
  result,
  onDefine,
  onClose,
}: DictionaryDefinitionModalProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const {
    cardRef,
    selection,
    cardVisible,
    copied,
    cardCoords,
    clearSelectionIfActive,
    handleCopy,
    handleDefine,
  } = useDictionaryDefinitionSelection({ contentRef, onDefine, onClose });

  const derivedRows = POS_ORDER.flatMap((pos) => {
    const words = result.derived[pos];
    return words && words.length > 0
      ? [{ pos, label: POS_LABEL[pos], words }]
      : [];
  });

  return (
    <ModalBackdrop
      theme={theme}
      zClass="z-[80]"
      className="neo-dict-selectable"
      style={{
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none",
      }}
      onContextMenu={(event) => event.preventDefault()}
      onDismiss={onClose}
    >
      <ModalPanel
        role="dialog"
        ariaLabelledby="dictionary-definition-title"
        className="max-w-lg max-h-[84vh]"
      >
        <ModalHeader
          title="Definition"
          titleId="dictionary-definition-title"
          subtitle="Hold Define to always use Google"
          rightExtra={<span className="neo-chip">Offline</span>}
          ariaLabel="Close definition"
          onClose={onClose}
        />

        <div
          className="neo-scroll flex-1 min-h-0 overflow-y-auto overscroll-contain bg-neo-surface"
          onScroll={clearSelectionIfActive}
        >
          <div
            ref={contentRef}
            data-dict-content
            className="neo-dict-selectable relative p-4 space-y-4"
            style={{
              userSelect: "none",
              WebkitUserSelect: "none",
              WebkitTouchCallout: "none",
            }}
          >
            {result.sections.map((section, sectionIndex) => {
              const pronunciation = section.pronunciation
                .map(formatPronunciation)
                .join(" · ");
              return (
                <section
                  key={`${section.word}-${section.pos}-${sectionIndex}`}
                  className="pb-4 border-b-2 border-neo-border last:border-b-0 last:pb-0"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="neo-chip neo-chip--accent">
                      {POS_LABEL[section.pos]}
                    </span>
                    <h3 className="text-lg font-extrabold leading-tight tracking-tight break-words">
                      : {section.word}
                    </h3>
                  </div>

                  {pronunciation && (
                    <p className="mt-1.5 font-mono text-xs font-semibold leading-relaxed text-neo-muted break-words">
                      | {pronunciation} |
                    </p>
                  )}

                  {section.forms.length > 0 && (
                    <p className="mt-0.5 text-[11px] font-semibold leading-relaxed text-neo-muted break-words">
                      ({section.forms.join(", ")})
                    </p>
                  )}

                  <ol className="mt-3 space-y-3">
                    {section.senses.map((sense, senseIndex) => (
                      <li
                        key={senseIndex}
                        className="flex items-start gap-2.5"
                      >
                        <span className="shrink-0 w-5 pt-0.5 text-right font-mono text-xs font-bold leading-relaxed text-neo-muted">
                          {senseIndex + 1}.
                        </span>
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <p className="text-sm font-medium leading-relaxed break-words">
                            {sense.definition}
                          </p>
                          {sense.examples.map((example, exampleIndex) => (
                            <p
                              key={exampleIndex}
                              className="text-xs sm:text-[13px] italic font-medium leading-relaxed text-neo-muted break-words"
                            >
                              <span className="not-italic font-bold">• </span>
                              {example}
                            </p>
                          ))}
                          {sense.synonyms.length > 0 && (
                            <p className="text-xs sm:text-[13px] font-semibold italic leading-relaxed text-neo-muted break-words">
                              = {sense.synonyms.join(", ")}
                            </p>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                </section>
              );
            })}

            {derivedRows.length > 0 && (
              <section className="rounded-neo border-2 border-neo-border bg-neo-surface-2 p-3.5 space-y-1.5">
                <h3 className="text-sm font-extrabold tracking-tight">
                  Derived
                </h3>
                {derivedRows.map((row) => (
                  <p
                    key={row.pos}
                    className="text-xs sm:text-[13px] font-medium leading-relaxed break-words"
                  >
                    <span className="font-bold">{row.label}:</span>{" "}
                    {row.words.join(", ")}
                  </p>
                ))}
              </section>
            )}

            <p className="border-t-2 border-neo-border pt-3 text-[10px] font-medium leading-relaxed text-neo-muted">
              Definitions from Open English WordNet 2026 (CC BY 4.0, derived
              from Princeton WordNet) · Pronunciations from Open English WordNet
              and CMUdict.
            </p>

            {selection?.rects.map((rect, index) => (
              <div
                key={`${index}-${rect.left}-${rect.top}-${rect.width}-${rect.height}`}
                aria-hidden="true"
                className="absolute z-10 pointer-events-none rounded-[2px]"
                style={{
                  left: `${rect.left}px`,
                  top: `${rect.top}px`,
                  width: `${rect.width}px`,
                  height: `${rect.height}px`,
                  backgroundColor: "var(--neo-accent)",
                  opacity: 0.32,
                }}
              />
            ))}
          </div>
        </div>
      </ModalPanel>

      {cardVisible && selection && (
        <div
          ref={cardRef}
          data-dict-selection-card
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
          style={{
            left: cardCoords ? `${cardCoords.left}px` : "0px",
            top: cardCoords ? `${cardCoords.top}px` : "0px",
            visibility: cardCoords ? "visible" : "hidden",
          }}
          className="fixed z-[90] max-w-[calc(100vw-16px)] p-1.5 neo-floating"
        >
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <DefineButton
              onTap={() => handleDefine(false)}
              onHold={() => handleDefine(true)}
            />
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void handleCopy()}
              className={`neo-btn neo-btn--sm ${
                copied ? "neo-btn--active" : ""
              }`}
            >
              {copied ? (
                <svg
                  className="w-3.5 h-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg
                  className="w-3.5 h-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                </svg>
              )}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
          </div>
        </div>
      )}
    </ModalBackdrop>
  );
}