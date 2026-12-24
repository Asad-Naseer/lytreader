import { EpubCFI } from "epubjs";

const PATCHED_MAPPING_FLAG = "__lytMappingPatched";
const PATCHED_CONTENTS_FLAG = "__lytContentsLocationPatched";
const PATCHED_VIEW_FLAG = "__lytViewLocationPatched";
const PATCHED_MANAGER_MOVETO_FLAG = "__lytManagerMoveToPatched";

const getFirstNonEmptyClientRect = (range: Range): DOMRect | null => {
  const rects = range.getClientRects?.();
  let firstNonEmpty: DOMRect | null = null;
  if (rects) {
    for (let i = 0; i < rects.length; i++) {
      const rect = rects[i];
      if (rect.width > 0 && rect.height > 0) {
        return rect;
      }
      if (!firstNonEmpty && (rect.width > 0 || rect.height > 0)) {
        firstNonEmpty = rect;
      }
    }
  }
  if (firstNonEmpty) return firstNonEmpty;
  const br = range.getBoundingClientRect?.();
  if (br && (br.width > 0 || br.height > 0)) {
    return br;
  }
  return null;
};

const getNodeBounds = (node: Node): DOMRect | null => {
  const doc = node.ownerDocument;
  if (!doc) return null;
  if (node.nodeType === Node.TEXT_NODE) {
    const range = doc.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    return (node as Element).getBoundingClientRect();
  }
  return null;
};

const findBoundaryCrossingCharRange = (
  doc: Document,
  range: Range,
  horizontal: boolean,
  direction: string,
  start: number,
  end: number,
): Range | null => {
  if (range.startContainer.nodeType !== Node.TEXT_NODE) return null;
  const rawRects = range.getClientRects?.();
  const rects: DOMRect[] = [];
  if (rawRects) {
    for (let i = 0; i < rawRects.length; i++) {
      const rect = rawRects[i];
      if (rect.width > 0 && rect.height > 0) rects.push(rect);
    }
  }
  if (rects.length <= 1) return null;

  const isRectOnPage = (r: DOMRect): boolean => {
    if (horizontal && direction === "ltr") {
      return r.left >= start && r.left <= end;
    }
    if (horizontal && direction === "rtl") {
      return r.right <= end && r.right >= start;
    }
    return r.top >= start && r.top <= end;
  };

  if (!rects.some(isRectOnPage)) return null;

  const textNode = range.startContainer as Text;
  let lo = range.startOffset;
  let hi = range.endOffset - 1;
  let best = -1;
  const probe = doc.createRange();

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    probe.setStart(textNode, mid);
    probe.setEnd(textNode, Math.min(range.endOffset, mid + 1));
    const rect = getFirstNonEmptyClientRect(probe);
    if (!rect) {
      lo = mid + 1;
      continue;
    }
    const matches =
      horizontal && direction === "ltr"
        ? rect.left >= start
        : horizontal && direction === "rtl"
          ? rect.right <= end
          : rect.top >= start;
    if (matches) {
      best = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  if (best === -1) return null;
  const splitRange = doc.createRange();
  splitRange.setStart(textNode, best);
  splitRange.setEnd(textNode, range.endOffset);
  return splitRange;
};

const findMatchingTextStartRange = (
  mapping: any,
  node: Node,
  start: number,
  end: number,
): Range | null => {
  const ranges: Range[] = mapping.splitTextNodeIntoRanges(node);
  if (!ranges.length) return null;

  const horizontal = Boolean(mapping.horizontal);
  const direction = mapping.direction || "ltr";
  const doc = node.ownerDocument;

  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i];
    const pos =
      getFirstNonEmptyClientRect(range) ?? range.getBoundingClientRect();
    if (!pos) continue;

    if (horizontal && direction === "ltr") {
      if (pos.left >= start) return range;
      if (doc && pos.right > start) {
        const crossed = findBoundaryCrossingCharRange(
          doc,
          range,
          true,
          "ltr",
          start,
          end,
        );
        if (crossed) return crossed;
      }
    } else if (horizontal && direction === "rtl") {
      if (pos.right <= end) return range;
      if (doc && pos.left < end) {
        const crossed = findBoundaryCrossingCharRange(
          doc,
          range,
          true,
          "rtl",
          start,
          end,
        );
        if (crossed) return crossed;
      }
    } else {
      if (pos.top >= start) return range;
      if (doc && pos.bottom > start) {
        const crossed = findBoundaryCrossingCharRange(
          doc,
          range,
          false,
          direction,
          start,
          end,
        );
        if (crossed) return crossed;
      }
    }
  }

  return null;
};

const findNextNonWhitespaceTokenRange = (
  doc: Document,
  startNode: Text,
  startOffset: number,
): Range | null => {
  const root = doc.body || doc.documentElement;
  if (!root) return null;

  const makeWordRange = (node: Text, idx: number): Range => {
    const text = node.nodeValue ?? "";
    let end = idx;
    while (end < text.length && !/\s/.test(text[end])) {
      end++;
    }
    if (end === idx && idx < text.length) {
      end = Math.min(text.length, idx + 1);
    }
    const r = doc.createRange();
    r.setStart(node, idx);
    r.setEnd(node, end);
    return r;
  };

  const findNextTextNodeRange = (): Range | null => {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    walker.currentNode = startNode;
    let next = walker.nextNode() as Text | null;
    while (next) {
      const nText = next.nodeValue ?? "";
      const match = /\S+/.exec(nText);
      if (match) {
        const r = doc.createRange();
        r.setStart(next, match.index);
        r.setEnd(next, match.index + match[0].length);
        return r;
      }
      next = walker.nextNode() as Text | null;
    }
    return null;
  };

  const text = startNode.nodeValue ?? "";
  let idx = Math.max(0, Math.min(startOffset, text.length));

  if (idx < text.length) {
    if (/\s/.test(text[idx])) {
      while (idx < text.length && /\s/.test(text[idx])) {
        idx++;
      }
      if (idx < text.length) {
        return makeWordRange(startNode, idx);
      }
      const nextRange = findNextTextNodeRange();
      if (nextRange) return nextRange;

      const re = /\S+/g;
      let lastMatch: RegExpExecArray | null = null;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        lastMatch = m;
      }
      if (lastMatch) {
        const r = doc.createRange();
        r.setStart(startNode, lastMatch.index);
        r.setEnd(startNode, lastMatch.index + lastMatch[0].length);
        return r;
      }
      return null;
    }
    return makeWordRange(startNode, idx);
  }

  if (text.trim().length === 0) {
    return findNextTextNodeRange();
  }

  const r = doc.createRange();
  r.setStart(startNode, Math.max(0, text.length - 1));
  r.setEnd(startNode, text.length);
  return r;
};

export const patchMappingPrototype = (mappingProto: any): void => {
  if (!mappingProto || mappingProto[PATCHED_MAPPING_FLAG]) return;
  mappingProto[PATCHED_MAPPING_FLAG] = true;

  mappingProto.splitTextNodeIntoRanges = function patchedSplitTextNodeIntoRanges(
    this: any,
    node: Node,
    _splitter?: string,
  ): Range[] {
    if (!node) return [];
    const doc = node.ownerDocument;
    if (!doc) return [];

    if (node.nodeType !== Node.TEXT_NODE) {
      const range = doc.createRange();
      range.selectNodeContents(node);
      return [range];
    }

    const text = node.textContent || "";
    if (!text) {
      const range = doc.createRange();
      range.selectNodeContents(node);
      return [range];
    }

    const ranges: Range[] = [];
    if (_splitter && _splitter !== " ") {
      let startIdx = 0;
      while (startIdx < text.length) {
        const sepIdx = text.indexOf(_splitter, startIdx);
        const endIdx = sepIdx === -1 ? text.length : sepIdx;
        if (endIdx > startIdx) {
          const r = doc.createRange();
          r.setStart(node, startIdx);
          r.setEnd(node, endIdx);
          ranges.push(r);
        }
        if (sepIdx === -1) break;
        startIdx = sepIdx + _splitter.length;
      }
    } else {
      const re = /\S+/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(text)) !== null) {
        const r = doc.createRange();
        r.setStart(node, match.index);
        r.setEnd(node, match.index + match[0].length);
        ranges.push(r);
      }
    }

    if (ranges.length === 0) {
      const range = doc.createRange();
      range.selectNodeContents(node);
      return [range];
    }

    return ranges;
  };

  mappingProto.findTextStartRange = function patchedFindTextStartRange(
    this: any,
    node: Node,
    start: number,
    end: number,
  ): Range {
    const match = findMatchingTextStartRange(this, node, start, end);
    if (match) return match;
    const ranges: Range[] = this.splitTextNodeIntoRanges(node);
    return ranges[0];
  };

  mappingProto.findTextEndRange = function patchedFindTextEndRange(
    this: any,
    node: Node,
    start: number,
    end: number,
  ): Range {
    const ranges: Range[] = this.splitTextNodeIntoRanges(node);
    if (!ranges.length) {
      const r = (node.ownerDocument || document).createRange();
      r.selectNodeContents(node);
      return r;
    }

    const horizontal = Boolean(this.horizontal);
    const direction = this.direction || "ltr";
    let prev: Range | undefined;

    for (let i = 0; i < ranges.length; i++) {
      const range = ranges[i];
      const pos =
        getFirstNonEmptyClientRect(range) ?? range.getBoundingClientRect();
      if (!pos) continue;

      if (horizontal && direction === "ltr") {
        if (pos.left > end) return prev ?? range;
        if (pos.right > end) return range;
      } else if (horizontal && direction === "rtl") {
        if (pos.right < start) return prev ?? range;
        if (pos.left < start) return range;
      } else {
        if (pos.top > end) return prev ?? range;
        if (pos.bottom > end) return range;
      }

      prev = range;
    }

    return ranges[ranges.length - 1];
  };

  mappingProto.findStart = function patchedFindStart(
    this: any,
    root: Node,
    start: number,
    end: number,
  ): Range {
    const horizontal = Boolean(this.horizontal);
    const direction = this.direction || "ltr";
    let prevNode: Node = root;
    let matchedRange: Range | null = null;

    this.walk(root, (node: Node) => {
      const elPos = getNodeBounds(node);
      if (!elPos) {
        prevNode = node;
        return false;
      }

      let isCandidate = false;
      if (horizontal && direction === "ltr") {
        isCandidate =
          (elPos.left >= start && elPos.left <= end) || elPos.right > start;
      } else if (horizontal && direction === "rtl") {
        isCandidate =
          (elPos.right <= end && elPos.right >= start) || elPos.left < end;
      } else {
        isCandidate =
          (elPos.top >= start && elPos.top <= end) || elPos.bottom > start;
      }

      if (isCandidate) {
        const range = findMatchingTextStartRange(this, node, start, end);
        if (range) {
          matchedRange = range;
          return true;
        }
      }

      prevNode = node;
      return false;
    });

    if (matchedRange) {
      return matchedRange;
    }

    const fallbackRanges: Range[] = this.splitTextNodeIntoRanges(prevNode);
    return fallbackRanges[fallbackRanges.length - 1] || fallbackRanges[0];
  };
};

export const patchContentsPrototype = (contentsProto: any): void => {
  if (!contentsProto || contentsProto[PATCHED_CONTENTS_FLAG]) return;
  if (typeof contentsProto.locationOf !== "function") return;
  contentsProto[PATCHED_CONTENTS_FLAG] = true;

  const origLocationOf = contentsProto.locationOf;

  contentsProto.locationOf = function patchedLocationOf(
    this: any,
    target: any,
    ignoreClass?: string,
  ): { left: number; top: number } {
    if (!this.document) {
      return { left: 0, top: 0 };
    }

    const isCfi =
      typeof target === "string"
        ? Boolean(
            this.epubcfi?.isCfiString?.(target) ??
              new EpubCFI().isCfiString(target),
          )
        : Boolean(target && typeof target === "object" && "spinePos" in target);

    if (!isCfi) {
      return origLocationOf.call(this, target, ignoreClass);
    }

    let range: Range | null = null;
    try {
      range = new EpubCFI(target).toRange(this.document, ignoreClass);
    } catch {
      range = null;
    }

    if (!range) {
      return origLocationOf.call(this, target, ignoreClass);
    }

    let position: DOMRect | null = null;

    if (range.collapsed) {
      if (range.startContainer.nodeType === Node.TEXT_NODE) {
        const wordRange = findNextNonWhitespaceTokenRange(
          this.document,
          range.startContainer as Text,
          range.startOffset,
        );
        if (wordRange) {
          position = getFirstNonEmptyClientRect(wordRange);
        }
      } else if (range.startContainer.nodeType === Node.ELEMENT_NODE) {
        const el = range.startContainer as Element;
        const child = el.childNodes[range.startOffset];
        if (child) {
          if (child.nodeType === Node.TEXT_NODE) {
            const wordRange = findNextNonWhitespaceTokenRange(
              this.document,
              child as Text,
              0,
            );
            if (wordRange) {
              position = getFirstNonEmptyClientRect(wordRange);
            }
          } else if (child.nodeType === Node.ELEMENT_NODE) {
            const r = (child as Element).getBoundingClientRect();
            if (r.width > 0 || r.height > 0) {
              position = r;
            }
          }
        }
        if (!position) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 || r.height > 0) {
            position = r;
          }
        }
      }
    } else {
      position = getFirstNonEmptyClientRect(range);
      if (!position && range.startContainer.nodeType === Node.ELEMENT_NODE) {
        const r = (range.startContainer as Element).getBoundingClientRect();
        if (r.width > 0 || r.height > 0) {
          position = r;
        }
      }
    }

    if (position) {
      return { left: position.left, top: position.top };
    }

    return origLocationOf.call(this, target, ignoreClass);
  };
};

export const attachEpubjsCfiLocationFix = (manager: any): void => {
  if (!manager) return;

  if (manager.mapping) {
    patchMappingPrototype(Object.getPrototypeOf(manager.mapping));
  } else if (typeof manager.setLayout === "function") {
    const origSetLayout = manager.setLayout;
    manager.setLayout = function wrappedSetLayout(this: any, ...args: any[]) {
      const res = origSetLayout.apply(this, args);
      if (this.mapping) {
        patchMappingPrototype(Object.getPrototypeOf(this.mapping));
      }
      return res;
    };
  }

  const viewProto = manager.View?.prototype;
  if (
    viewProto &&
    typeof viewProto.locationOf === "function" &&
    !viewProto[PATCHED_VIEW_FLAG]
  ) {
    viewProto[PATCHED_VIEW_FLAG] = true;
    const origViewLocationOf = viewProto.locationOf;
    viewProto.locationOf = function patchedViewLocationOf(
      this: any,
      target: any,
    ) {
      if (this.contents) {
        patchContentsPrototype(Object.getPrototypeOf(this.contents));
      }
      return origViewLocationOf.call(this, target);
    };
  }

  if (
    typeof manager.moveTo === "function" &&
    !manager[PATCHED_MANAGER_MOVETO_FLAG]
  ) {
    manager[PATCHED_MANAGER_MOVETO_FLAG] = true;
    const origMoveTo = manager.moveTo;
    manager.moveTo = function patchedMoveTo(
      this: any,
      offset: { left: number; top: number },
      width: number,
    ) {
      if (
        this.isPaginated &&
        !this.settings?.fullsize &&
        this.settings?.axis === "horizontal" &&
        (!this.settings?.direction || this.settings.direction === "ltr")
      ) {
        const delta = this.layout?.delta;
        const container = this.container as HTMLElement | undefined;
        if (
          container &&
          Number.isFinite(delta) &&
          delta > 0 &&
          Number.isFinite(offset?.left)
        ) {
          const snapEps = Math.min(2, Math.max(0.5, delta * 0.003));
          let distX = Math.max(
            0,
            Math.floor((offset.left + snapEps) / delta) * delta,
          );
          if (distX + delta > container.scrollWidth) {
            distX = Math.max(0, container.scrollWidth - delta);
          }
          this.scrollTo(distX, 0, true);
          return;
        }
      }
      return origMoveTo.call(this, offset, width);
    };
  }
};