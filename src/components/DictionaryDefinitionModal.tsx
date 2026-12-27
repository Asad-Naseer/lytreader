import { useEffect } from "react";
import { registerBackHandler } from "../platform";
import type { ShelfTheme } from "../theme";
import type {
  DictionaryLookupResult,
  DictionaryPos,
  DictionaryPronunciation,
} from "../dictionary/types";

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
  onClose: () => void;
}

export default function DictionaryDefinitionModal({
  theme,
  result,
  onClose,
}: DictionaryDefinitionModalProps) {
  useEffect(() => {
    return registerBackHandler(() => {
      onClose();
      return true;
    });
  }, [onClose]);

  const derivedRows = POS_ORDER.flatMap((pos) => {
    const words = result.derived[pos];
    return words && words.length > 0
      ? [{ pos, label: POS_LABEL[pos], words }]
      : [];
  });

  return (
    <div
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        onClose();
      }}
      className={`theme-${theme} fixed inset-0 z-[80] neo-overlay p-4 flex items-center justify-center`}
      style={{
        paddingTop: "max(1rem, env(safe-area-inset-top))",
        paddingBottom: "max(1rem, var(--neo-safe-bottom))",
        paddingLeft: "max(1rem, env(safe-area-inset-left))",
        paddingRight: "max(1rem, env(safe-area-inset-right))",
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dictionary-definition-title"
        onPointerDown={(event) => event.stopPropagation()}
        className="neo-panel neo-panel--modal w-full max-w-lg max-h-[84vh] flex flex-col overflow-hidden"
      >
        <div className="px-4 py-3.5 border-b-2 border-neo-border bg-neo-surface-2 flex items-center justify-between gap-2">
          <h2
            id="dictionary-definition-title"
            className="flex items-center gap-2 text-base font-bold tracking-tight"
          >
            <span className="inline-block w-3 h-3 bg-neo-accent border-2 border-neo-border" />
            Definition
          </h2>
          <div className="flex items-center gap-2">
            <span className="neo-chip">Offline</span>
            <button
              type="button"
              aria-label="Close definition"
              onClick={onClose}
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
        </div>

        <div className="neo-scroll flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 space-y-4 bg-neo-surface">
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
              <h3 className="text-sm font-extrabold tracking-tight">Derived</h3>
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
            Definitions from Open English WordNet 2026 (CC BY 4.0, derived from
            Princeton WordNet) · Pronunciations from Open English WordNet and
            CMUdict.
          </p>
        </div>
      </div>
    </div>
  );
}
