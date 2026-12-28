import type { HighlightColor } from "../../utils/sync";

export type ReadingMode = "scrolled" | "paginated";

export type SelectionPageTurnResult = "turned" | "boundary" | "unavailable";

export type SelectionPageTurnAvailability =
  | "available"
  | Exclude<SelectionPageTurnResult, "turned">;

export interface SelectionEdgeTurnIndicator {
  direction: "prev" | "next";
  durationMs: number;
  edgeOffset: number;
  token: number;
}

export interface TocItem {
  id: string;
  href: string;
  label: string;
  subitems?: TocItem[];
}

export interface HighlightItem {
  cfi: string;
  text: string;
  chapter?: string;
  percentage?: number;
  color?: HighlightColor;
  colorUpdatedAt?: number;
  note?: string;
  noteUpdatedAt?: number;
  createdAt?: number;
}

export interface ExtendSelectionState {
  anchorCfi: string;
  spineIndex: number | null;
  isPicking: boolean;
  existingHighlight: HighlightItem | null;
  chapterMismatchNotice?: boolean;
}

export interface SearchResult {
  cfi: string;
  excerpt: string;
  chapter: string;
  percentage?: number;
}

export interface DeleteMenuState {
  cfi: string;
  hasNote?: boolean;
  color: HighlightColor;
  showColors?: boolean;
}

export interface NoteModalState {
  cfi: string;
  highlightText: string;
  initialNote: string;
}

export interface ContextCardAnchor {
  x: number;
  top: number;
  bottom: number;
}

export type SelectionHandleEdge = "start" | "end";

export interface SelectionOverlayRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SelectionHandlePoint {
  x: number;
  y: number;
  placement: "above" | "below";
}

export interface SelectionOverlayGeometry {
  rects: SelectionOverlayRect[];
  // Null when the true range endpoint is outside the visible viewport.
  start: SelectionHandlePoint | null;
  end: SelectionHandlePoint | null;
}

interface ParsedCfiStep {
  index: number;
  indirection: boolean;
}

interface ParsedPointCfi {
  steps: ParsedCfiStep[];
  charOffset: number;
  temporalOffset: number;
  spatialX: number;
  spatialY: number;
}

interface ParsedCfiRange {
  start: ParsedPointCfi;
  end: ParsedPointCfi;
}

export const HIGHLIGHT_COLORS: HighlightColor[] = [
  "blue",
  "yellow",
  "orange",
  "pink",
];

export const HIGHLIGHT_COLOR_CONFIG: Record<
  HighlightColor,
  {
    label: string;
    fill: string;
    dotClass: string;
    streakClass: string;
  }
> = {
  blue: {
    label: "Blue",
    fill: "#3b82f6",
    dotClass: "bg-blue-500",
    streakClass: "bg-blue-500",
  },
  yellow: {
    label: "Yellow",
    fill: "#eab308",
    dotClass: "bg-yellow-500",
    streakClass: "bg-yellow-500",
  },
  orange: {
    label: "Orange",
    fill: "#f97316",
    dotClass: "bg-orange-500",
    streakClass: "bg-orange-500",
  },
  pink: {
    label: "Pink",
    fill: "#ec4899",
    dotClass: "bg-pink-500",
    streakClass: "bg-pink-500",
  },
};

export const normalizeHighlightColor = (color: unknown): HighlightColor =>
  color === "yellow" || color === "orange" || color === "pink" || color === "blue"
    ? color
    : "blue";

const unwrapCfi = (cfi: string): string => {
  const trimmed = cfi.trim();
  const match = /^epubcfi\((.*)\)$/i.exec(trimmed);
  return match ? match[1] : trimmed;
};

const splitCfiTopLevelCommas = (core: string): string[] => {
  const parts: string[] = [];
  let start = 0;
  let bracketDepth = 0;

  for (let i = 0; i < core.length; i++) {
    const ch = core[i];
    if (ch === "^" && i + 1 < core.length) {
      i++;
      continue;
    }
    if (ch === "[") {
      bracketDepth++;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
    } else if (ch === "," && bracketDepth === 0) {
      parts.push(core.slice(start, i));
      start = i + 1;
    }
  }

  parts.push(core.slice(start));
  return parts;
};

const parsePointCfi = (pointStr: string): ParsedPointCfi | null => {
  const s = pointStr.trim();
  if (!s) return null;

  const steps: ParsedCfiStep[] = [];
  let charOffset = -1;
  let temporalOffset = -1;
  let spatialX = -1;
  let spatialY = -1;

  const skipAssertions = (pos: number): number => {
    let i = pos;
    while (i < s.length && s[i] === "[") {
      i++;
      while (i < s.length) {
        if (s[i] === "^" && i + 1 < s.length) {
          i += 2;
          continue;
        }
        if (s[i] === "]") {
          i++;
          break;
        }
        i++;
      }
    }
    return i;
  };

  const readDigits = (pos: number): { value: number; next: number } | null => {
    let end = pos;
    while (end < s.length && s[end] >= "0" && s[end] <= "9") {
      end++;
    }
    if (end === pos) return null;
    return { value: Number(s.slice(pos, end)), next: end };
  };

  const readDecimal = (pos: number): { value: number; next: number } | null => {
    let end = pos;
    let seenDot = false;
    while (end < s.length) {
      const ch = s[end];
      if (ch >= "0" && ch <= "9") {
        end++;
      } else if (ch === "." && !seenDot) {
        seenDot = true;
        end++;
      } else {
        break;
      }
    }
    if (end === pos || s.slice(pos, end) === ".") return null;
    return { value: Number(s.slice(pos, end)), next: end };
  };

  let i = 0;
  while (i < s.length) {
    let indirection = false;
    if (s[i] === "!") {
      indirection = true;
      i++;
      if (i < s.length && s[i] === "/") {
        i++;
      }
    } else if (s[i] === "/") {
      i++;
    } else {
      break;
    }

    const stepNum = readDigits(i);
    if (!stepNum) return null;
    steps.push({ index: stepNum.value, indirection });
    i = skipAssertions(stepNum.next);

    while (i < s.length && (s[i] === ":" || s[i] === "~" || s[i] === "@")) {
      const marker = s[i];
      i++;
      if (marker === ":") {
        const off = readDigits(i);
        if (!off) return null;
        charOffset = off.value;
        i = skipAssertions(off.next);
      } else if (marker === "~") {
        const t = readDecimal(i);
        if (!t) return null;
        temporalOffset = t.value;
        i = skipAssertions(t.next);
      } else if (marker === "@") {
        const x = readDecimal(i);
        if (!x || s[x.next] !== ":") return null;
        const y = readDecimal(x.next + 1);
        if (!y) return null;
        spatialX = x.value;
        spatialY = y.value;
        i = skipAssertions(y.next);
      }
    }
  }

  if (steps.length === 0 || i !== s.length) {
    return null;
  }

  return { steps, charOffset, temporalOffset, spatialX, spatialY };
};

const parseCfiRange = (cfi: string): ParsedCfiRange | null => {
  const core = unwrapCfi(cfi);
  if (!core) return null;

  const parts = splitCfiTopLevelCommas(core);
  if (parts.length === 1) {
    const point = parsePointCfi(parts[0]);
    return point ? { start: point, end: point } : null;
  }

  if (parts.length === 3) {
    const [base, startRel, endRel] = parts;
    const start = parsePointCfi(base + startRel);
    const end = parsePointCfi(base + endRel);
    if (start && end) {
      return { start, end };
    }
    if (start) {
      return { start, end: start };
    }
  }

  if (parts.length === 2) {
    const first = parsePointCfi(parts[0]);
    const second = parsePointCfi(parts[1]);
    if (first && second) {
      return { start: first, end: second };
    }
    const combined = parsePointCfi(parts[0] + parts[1]);
    if (combined) {
      return { start: combined, end: combined };
    }
    if (first) {
      return { start: first, end: first };
    }
  }

  return null;
};

const comparePointCfis = (a: ParsedPointCfi, b: ParsedPointCfi): number => {
  const minLen = Math.min(a.steps.length, b.steps.length);
  for (let i = 0; i < minLen; i++) {
    if (a.steps[i].index !== b.steps[i].index) {
      return a.steps[i].index - b.steps[i].index;
    }
    if (a.steps[i].indirection !== b.steps[i].indirection) {
      return a.steps[i].indirection ? 1 : -1;
    }
  }
  if (a.steps.length !== b.steps.length) {
    return a.steps.length - b.steps.length;
  }
  if (a.charOffset !== b.charOffset) {
    return a.charOffset - b.charOffset;
  }
  if (a.temporalOffset !== b.temporalOffset) {
    return a.temporalOffset - b.temporalOffset;
  }
  if (a.spatialY !== b.spatialY) {
    return a.spatialY - b.spatialY;
  }
  if (a.spatialX !== b.spatialX) {
    return a.spatialX - b.spatialX;
  }
  return 0;
};

const compareParsedCfis = (
  aCfi: string,
  parsedA: ParsedCfiRange | null,
  bCfi: string,
  parsedB: ParsedCfiRange | null,
): number => {
  if (!parsedA && !parsedB) {
    return aCfi.localeCompare(bCfi, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  }
  if (!parsedA) return -1;
  if (!parsedB) return 1;

  const startCmp = comparePointCfis(parsedA.start, parsedB.start);
  if (startCmp !== 0) return startCmp;

  return comparePointCfis(parsedA.end, parsedB.end);
};

export const compareCfis = (aCfi: string, bCfi: string): number =>
  compareParsedCfis(aCfi, parseCfiRange(aCfi), bCfi, parseCfiRange(bCfi));

export const sortHighlightsDescending = (
  items: HighlightItem[],
): HighlightItem[] => {
  if (items.length <= 1) return [...items];
  return items
    .map((item) => ({ item, parsed: parseCfiRange(item.cfi) }))
    .sort((a, b) =>
      compareParsedCfis(b.item.cfi, b.parsed, a.item.cfi, a.parsed),
    )
    .map((entry) => entry.item);
};