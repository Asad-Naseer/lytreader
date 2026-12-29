import { EpubCFI } from "epubjs";

export interface AnchorPoint {
  x: number;
  y: number;
}

export interface ButtonPaintState {
  visible: boolean;
  x: number;
  y: number;
}

export interface PopupMetrics {
  popupWidth: number;
  popupHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface HighlightCfiMeta {
  cfiBase: string | null;
  spinePos: number | null;
}

export const HIT_SIZE_PX = 28;
export const HIT_HALF_PX = HIT_SIZE_PX / 2;
export const VIEWER_VISIBILITY_MARGIN_PX = 6;

const stripCfiAssertions = (value: string): string => {
  let out = "";
  let inBracket = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "^" && i + 1 < value.length) {
      if (!inBracket) {
        out += ch + value[i + 1];
      }
      i++;
      continue;
    }
    if (ch === "[") {
      inBracket = true;
      continue;
    }
    if (ch === "]") {
      inBracket = false;
      continue;
    }
    if (!inBracket) {
      out += ch;
    }
  }
  return out;
};

export const normalizeCfiBase = (
  raw: string | null | undefined,
  requireIndirection: boolean,
): string | null => {
  if (!raw || typeof raw !== "string") return null;
  const unwrapped = raw
    .trim()
    .replace(/^epubcfi\(/i, "")
    .replace(/\)$/, "");
  let bangIdx = -1;
  let inBracket = false;
  for (let i = 0; i < unwrapped.length; i++) {
    const ch = unwrapped[i];
    if (ch === "^" && i + 1 < unwrapped.length) {
      i++;
      continue;
    }
    if (ch === "[") {
      inBracket = true;
      continue;
    }
    if (ch === "]") {
      inBracket = false;
      continue;
    }
    if (!inBracket && ch === "!") {
      bangIdx = i;
      break;
    }
  }
  if (requireIndirection && bangIdx === -1) return null;
  const beforeBang = bangIdx >= 0 ? unwrapped.slice(0, bangIdx) : unwrapped;
  const cleaned = stripCfiAssertions(beforeBang).trim();
  if (!cleaned) return null;
  const normalized = cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
  return /^\/\d+(?:\/\d+)+$/.test(normalized) ? normalized : null;
};

export const doesHighlightBelongToContents = (
  cfi: string,
  meta: HighlightCfiMeta | undefined,
  contents: any,
  book: any,
): boolean => {
  const contentSpineIndex =
    typeof contents?.sectionIndex === "number" ? contents.sectionIndex : null;

  const contentCfiBase =
    normalizeCfiBase(contents?.cfiBase, false) ??
    (contentSpineIndex !== null
      ? normalizeCfiBase(book?.spine?.get?.(contentSpineIndex)?.cfiBase, false)
      : null);

  if (meta?.cfiBase && contentCfiBase) {
    return meta.cfiBase === contentCfiBase;
  }

  let hlSpineIndex: number | null = meta?.spinePos ?? null;
  if (hlSpineIndex === null && book?.spine) {
    try {
      const item = book.spine.get(cfi);
      if (typeof item?.index === "number") {
        hlSpineIndex = item.index;
      }
    } catch {
      hlSpineIndex = null;
    }
  }

  if (hlSpineIndex !== null && contentSpineIndex !== null) {
    return hlSpineIndex === contentSpineIndex;
  }

  // Fail closed so a CFI is never resolved against another chapter's document
  return false;
};

export const getHighlightStartRect = (range: Range): DOMRect | null => {
  const rects = range.getClientRects?.();
  if (rects) {
    for (let i = 0; i < rects.length; i++) {
      const rect = rects[i];
      if (rect.width >= 0.5 && rect.height >= 0.5) return rect;
    }
  }

  const fallback = range.getBoundingClientRect?.();
  return fallback && (fallback.width >= 0.5 || fallback.height >= 0.5)
    ? fallback
    : null;
};

export const resolveRangeInDoc = (
  cfi: string,
  doc: Document,
  contents: any,
): Range | null => {
  try {
    const r = contents?.range?.(cfi);
    if (r && r.startContainer?.ownerDocument === doc) {
      return r;
    }
  } catch {
    // Fallback to direct EpubCFI parsing below
  }
  try {
    const parsed = new EpubCFI(cfi);
    const r = parsed.toRange(doc);
    if (r && r.startContainer?.ownerDocument === doc) {
      return r;
    }
  } catch {
    // Ignore
  }
  return null;
};

export const getCachedRange = (
  rangeCache: WeakMap<Document, Map<string, Range>>,
  cfi: string,
  doc: Document,
  contents: any,
): Range | null => {
  let docRanges = rangeCache.get(doc);
  if (!docRanges) {
    docRanges = new Map<string, Range>();
    rangeCache.set(doc, docRanges);
  }
  const cached = docRanges.get(cfi);
  if (
    cached &&
    cached.startContainer?.isConnected &&
    cached.endContainer?.isConnected
  ) {
    return cached;
  }
  const resolved = resolveRangeInDoc(cfi, doc, contents);
  if (resolved) {
    docRanges.set(cfi, resolved);
  } else {
    docRanges.delete(cfi);
  }
  return resolved;
};

export const computePopupCoords = (
  anchor: AnchorPoint,
  popupWidth: number,
  popupHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  showTtsBar: boolean,
): { left: number; top: number } => {
  const minTop = 12;
  const maxTop = Math.max(
    minTop,
    viewportHeight - popupHeight - (showTtsBar ? 92 : 16),
  );
  const left = Math.max(
    8,
    Math.min(anchor.x - popupWidth / 2, viewportWidth - popupWidth - 8),
  );
  const aboveTop = anchor.y - popupHeight - 16;
  const belowTop = anchor.y + 16;
  const preferredTop = aboveTop >= minTop ? aboveTop : belowTop;
  const top = Math.max(minTop, Math.min(preferredTop, maxTop));
  return { left, top };
};

