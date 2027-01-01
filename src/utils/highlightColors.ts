export type HighlightColor =
  | "blue"
  | "yellow"
  | "orange"
  | "pink"
  | "green"
  | "red";

export const DEFAULT_HIGHLIGHT_COLORS: readonly HighlightColor[] = [
  "blue",
  "yellow",
  "orange",
  "pink",
  "green",
  "red",
];

export const HIGHLIGHT_COLOR_ORDER_KEY = "reader-highlight-color-order";
export const HIGHLIGHT_COLOR_ORDER_HINT_SEEN_KEY =
  "reader-highlight-color-order-hint-seen";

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
  green: {
    label: "Green",
    fill: "#22c55e",
    dotClass: "bg-green-500",
    streakClass: "bg-green-500",
  },
  red: {
    label: "Red",
    fill: "#ef4444",
    dotClass: "bg-red-500",
    streakClass: "bg-red-500",
  },
};

export const isHighlightColor = (value: unknown): value is HighlightColor =>
  value === "blue" ||
  value === "yellow" ||
  value === "orange" ||
  value === "pink" ||
  value === "green" ||
  value === "red";

export const normalizeHighlightColor = (color: unknown): HighlightColor =>
  isHighlightColor(color) ? color : "blue";

export const normalizeHighlightColorOrder = (
  value: unknown,
): HighlightColor[] => {
  const result: HighlightColor[] = [];
  const seen = new Set<HighlightColor>();
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isHighlightColor(item) && !seen.has(item)) {
        seen.add(item);
        result.push(item);
      }
    }
  }
  for (const fallback of DEFAULT_HIGHLIGHT_COLORS) {
    if (!seen.has(fallback)) {
      seen.add(fallback);
      result.push(fallback);
    }
  }
  return result;
};

export const reorderHighlightColors = (
  order: readonly HighlightColor[],
  fromIndex: number,
  toIndex: number,
): HighlightColor[] => {
  const normalized = normalizeHighlightColorOrder(order);
  if (
    fromIndex < 0 ||
    fromIndex >= normalized.length ||
    toIndex < 0 ||
    toIndex >= normalized.length ||
    fromIndex === toIndex
  ) {
    return normalized;
  }
  const next = [...normalized];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
};
