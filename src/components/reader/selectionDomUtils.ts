export interface CaretPoint {
  node: Node;
  offset: number;
}

type CaretDocument = Document & {
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
  caretPositionFromPoint?: (
    x: number,
    y: number,
  ) => { offsetNode: Node; offset: number } | null;
};

const containsNode = (root: Node | undefined, node: Node): boolean =>
  !root || root === node || root.contains(node);

export const getCaretRangeAtPoint = (
  doc: Document,
  clientX: number,
  clientY: number,
): Range | null => {
  const anyDoc = doc as CaretDocument;
  if (typeof anyDoc.caretRangeFromPoint === "function") {
    return anyDoc.caretRangeFromPoint(clientX, clientY);
  }
  if (typeof anyDoc.caretPositionFromPoint === "function") {
    const position = anyDoc.caretPositionFromPoint(clientX, clientY);
    if (position) {
      try {
        const range = doc.createRange();
        range.setStart(position.offsetNode, position.offset);
        range.collapse(true);
        return range;
      } catch {
        return null;
      }
    }
  }
  return null;
};

export const findCaretPointAt = (
  doc: Document,
  clientX: number,
  clientY: number,
  root?: Node,
): CaretPoint | null => {
  const anyDoc = doc as CaretDocument;
  if (typeof anyDoc.caretRangeFromPoint === "function") {
    const range = anyDoc.caretRangeFromPoint(clientX, clientY);
    if (range && containsNode(root, range.startContainer)) {
      return { node: range.startContainer, offset: range.startOffset };
    }
  }
  if (typeof anyDoc.caretPositionFromPoint === "function") {
    const position = anyDoc.caretPositionFromPoint(clientX, clientY);
    if (position && containsNode(root, position.offsetNode)) {
      return { node: position.offsetNode, offset: position.offset };
    }
  }
  return null;
};

export const createRangeBetweenPoints = (
  doc: Document,
  anchor: CaretPoint,
  focus: CaretPoint,
): Range | null => {
  try {
    const anchorRange = doc.createRange();
    anchorRange.setStart(anchor.node, anchor.offset);
    anchorRange.collapse(true);
    const focusRange = doc.createRange();
    focusRange.setStart(focus.node, focus.offset);
    focusRange.collapse(true);
    const range = doc.createRange();
    if (
      anchorRange.compareBoundaryPoints(Range.START_TO_START, focusRange) <= 0
    ) {
      range.setStart(anchor.node, anchor.offset);
      range.setEnd(focus.node, focus.offset);
    } else {
      range.setStart(focus.node, focus.offset);
      range.setEnd(anchor.node, anchor.offset);
    }
    return range;
  } catch {
    return null;
  }
};

export const clearWindowSelection = (): void => {
  try {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) selection.removeAllRanges();
  } catch {
    // Ignore selection API failures
  }
};
