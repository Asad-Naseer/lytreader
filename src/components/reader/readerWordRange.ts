const isInlineTextHost = (el: Element): boolean => {
  const tag = el.tagName;
  if (
    tag === "BR" ||
    tag === "HR" ||
    tag === "IMG" ||
    tag === "SVG" ||
    tag === "VIDEO" ||
    tag === "AUDIO" ||
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "BUTTON"
  ) {
    return false;
  }
  const display =
    el.ownerDocument?.defaultView?.getComputedStyle(el).display ?? "";
  if (!display) {
    return true;
  }
  return (
    display === "inline" ||
    display === "contents" ||
    display.startsWith("ruby")
  );
};

const findEdgeTextInInline = (
  root: Node,
  direction: 1 | -1,
): Text | null => {
  const children = root.childNodes;
  for (
    let i = direction > 0 ? 0 : children.length - 1;
    i >= 0 && i < children.length;
    i += direction
  ) {
    const child = children[i];
    if (child.nodeType === Node.TEXT_NODE) {
      if ((child as Text).nodeValue) return child as Text;
      continue;
    }
    if (child.nodeType === Node.ELEMENT_NODE) {
      if (!isInlineTextHost(child as Element)) return null;
      const found = findEdgeTextInInline(child, direction);
      if (found) return found;
    }
  }
  return null;
};

const getAdjacentInlineTextNode = (
  doc: Document,
  textNode: Text,
  direction: 1 | -1,
): Text | null => {
  let current: Node | null = textNode;
  while (current && current !== doc.body && current !== doc.documentElement) {
    let sibling =
      direction > 0 ? current.nextSibling : current.previousSibling;
    while (sibling) {
      if (sibling.nodeType === Node.TEXT_NODE) {
        if ((sibling as Text).nodeValue) return sibling as Text;
      } else if (sibling.nodeType === Node.ELEMENT_NODE) {
        const el = sibling as Element;
        if (!isInlineTextHost(el)) return null;
        const found = findEdgeTextInInline(el, direction);
        if (found) return found;
      }
      sibling = direction > 0 ? sibling.nextSibling : sibling.previousSibling;
    }
    const parent: Node | null = current.parentNode;
    if (!parent || parent === doc.body) return null;
    if (
      parent.nodeType === Node.ELEMENT_NODE &&
      !isInlineTextHost(parent as Element)
    ) {
      return null;
    }
    current = parent;
  }
  return null;
};

export const getWordRangeAtPoint = (
  doc: Document | null | undefined,
  clientX: number,
  clientY: number,
): Range | null => {
  if (!doc?.body) return null;
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;

  const anyDoc = doc as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };

  let caretNode: Node | null = null;
  let caretOffset = 0;

  if (typeof anyDoc.caretRangeFromPoint === "function") {
    const r = anyDoc.caretRangeFromPoint(clientX, clientY);
    if (r) {
      caretNode = r.startContainer;
      caretOffset = r.startOffset;
    }
  } else if (typeof anyDoc.caretPositionFromPoint === "function") {
    const pos = anyDoc.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      caretNode = pos.offsetNode;
      caretOffset = pos.offset;
    }
  }

  const buildWordRangeAt = (textNode: Text, rawOffset: number): Range | null => {
    const text = textNode.nodeValue ?? "";
    if (!text.trim()) return null;

    let idx = Math.max(0, Math.min(text.length - 1, rawOffset));
    if (/\s/.test(text[idx])) {
      if (idx > 0 && !/\s/.test(text[idx - 1])) {
        idx -= 1;
      } else if (idx + 1 < text.length && !/\s/.test(text[idx + 1])) {
        idx += 1;
      } else {
        let left = idx - 1;
        let right = idx + 1;
        let found = -1;
        while (left >= 0 || right < text.length) {
          if (left >= 0 && !/\s/.test(text[left])) {
            found = left;
            break;
          }
          if (right < text.length && !/\s/.test(text[right])) {
            found = right;
            break;
          }
          left--;
          right++;
        }
        if (found === -1) return null;
        idx = found;
      }
    }

    let start = idx;
    let end = idx + 1;
    while (start > 0 && !/\s/.test(text[start - 1])) {
      start--;
    }
    while (end < text.length && !/\s/.test(text[end])) {
      end++;
    }
    if (start >= end) return null;

    // Words split by inline markup (e.g. <em>Wall</em>breaker) should still be
    // selected as one word when extending a highlight.
    let startNode: Node = textNode;
    let startOffset = start;
    if (start === 0) {
      let prev = getAdjacentInlineTextNode(doc, textNode, -1);
      while (prev) {
        const prevText = prev.nodeValue ?? "";
        if (!prevText) {
          prev = getAdjacentInlineTextNode(doc, prev, -1);
          continue;
        }
        if (/\s/.test(prevText[prevText.length - 1])) break;
        let prevStart = prevText.length;
        while (prevStart > 0 && !/\s/.test(prevText[prevStart - 1])) {
          prevStart--;
        }
        startNode = prev;
        startOffset = prevStart;
        if (prevStart > 0) break;
        prev = getAdjacentInlineTextNode(doc, prev, -1);
      }
    }

    let endNode: Node = textNode;
    let endOffset = end;
    if (end === text.length) {
      let next = getAdjacentInlineTextNode(doc, textNode, 1);
      while (next) {
        const nextText = next.nodeValue ?? "";
        if (!nextText) {
          next = getAdjacentInlineTextNode(doc, next, 1);
          continue;
        }
        if (/\s/.test(nextText[0])) break;
        let nextEnd = 0;
        while (nextEnd < nextText.length && !/\s/.test(nextText[nextEnd])) {
          nextEnd++;
        }
        endNode = next;
        endOffset = nextEnd;
        if (nextEnd < nextText.length) break;
        next = getAdjacentInlineTextNode(doc, next, 1);
      }
    }

    try {
      const range = doc.createRange();
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);
      return range;
    } catch {
      return null;
    }
  };

  const isRangeNearPoint = (range: Range, maxDist = 42): boolean => {
    const rects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 0 || r.height > 0,
    );
    for (const r of rects) {
      const dx =
        clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      const dy =
        clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
      if (Math.hypot(dx, dy) <= maxDist) return true;
    }
    return false;
  };

  if (caretNode && caretNode.nodeType === Node.TEXT_NODE) {
    const wordRange = buildWordRangeAt(caretNode as Text, caretOffset);
    if (wordRange && isRangeNearPoint(wordRange, 48)) {
      return wordRange;
    }
  }

  // Fallback: locate the closest visible text node / word near the tapped coordinates
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let bestTextNode: Text | null = null;
  let bestNodeDist = Infinity;

  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    if (textNode.nodeValue && /\S/.test(textNode.nodeValue)) {
      const r = doc.createRange();
      r.selectNodeContents(textNode);
      const rects = r.getClientRects();
      for (let i = 0; i < rects.length; i++) {
        const rect = rects[i];
        if (rect.width <= 0 && rect.height <= 0) continue;
        const dx =
          clientX < rect.left
            ? rect.left - clientX
            : clientX > rect.right
              ? clientX - rect.right
              : 0;
        const dy =
          clientY < rect.top
            ? rect.top - clientY
            : clientY > rect.bottom
              ? clientY - rect.bottom
              : 0;
        if (dx <= 90 && dy <= 44) {
          const score = dy * 3 + dx;
          if (score < bestNodeDist) {
            bestNodeDist = score;
            bestTextNode = textNode;
          }
        }
      }
    }
    current = walker.nextNode();
  }

  if (!bestTextNode) return null;

  const text = bestTextNode.nodeValue ?? "";
  let bestWordRange: Range | null = null;
  let bestWordDist = Infinity;
  const tokenRe = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(text)) !== null) {
    const r = buildWordRangeAt(bestTextNode, match.index);
    if (!r) continue;
    const rects = r.getClientRects();
    for (let i = 0; i < rects.length; i++) {
      const rect = rects[i];
      if (rect.width <= 0 && rect.height <= 0) continue;
      const dx =
        clientX < rect.left
          ? rect.left - clientX
          : clientX > rect.right
            ? clientX - rect.right
            : 0;
      const dy =
        clientY < rect.top
          ? rect.top - clientY
          : clientY > rect.bottom
            ? clientY - rect.bottom
            : 0;
      const score = dy * 3 + dx;
      if (score < bestWordDist) {
        bestWordDist = score;
        bestWordRange = r;
      }
    }
  }

  return bestWordRange;
};

