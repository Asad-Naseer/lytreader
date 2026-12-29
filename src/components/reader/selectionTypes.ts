import type { HighlightItem, SelectionHandleEdge } from "./readerUtils";

export interface CustomSelectionEntry {
  range: Range;
  doc: Document;
  contents: any;
  iframeEl: Element | null;
}

export type SelectionDragKind = "handle" | "mouse" | "touch";

export interface SelectionDragState {
  kind: SelectionDragKind;
  edge: SelectionHandleEdge;
  entry: CustomSelectionEntry;
  fixedNode: Node;
  fixedOffset: number;
  originalRange: Range;
  pointerStartX: number;
  pointerStartY: number;
  offsetX: number;
  offsetY: number;
  moveThreshold: number;
  hasMoved: boolean;
  movingSide: SelectionHandleEdge | null;
  lastClientX: number;
  lastClientY: number;
  edgeDir: "prev" | "next" | null;
  edgeBlockedDir: "prev" | "next" | null;
  edgeTimer: ReturnType<typeof setTimeout> | null;
  edgeTurnInFlight: boolean;
  edgeTurnDir: "prev" | "next" | null;
  edgeHoldBroken: boolean;
  edgePaused: boolean;
  cancelled: boolean;
  activated: boolean;
  nativeRange: Range | null;
  wordRange: Range | null;
}

export interface ActiveHighlightEdit {
  originalCfi: string;
  originalRange: Range;
  originalHighlight: HighlightItem;
  entry: CustomSelectionEntry;
  dirty: boolean;
}

export interface SelectionEdgeTurnTarget {
  direction: "prev" | "next";
  edgeOffset: number;
}
