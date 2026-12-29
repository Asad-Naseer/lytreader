// Shared reading layout policy used by both the EPUB and PDF readers.
// Keep EPUB and extracted-text PDF dimensions/breakpoints in sync by consuming
// these constants rather than duplicating values per renderer.

export const PAGINATED_BASE_MAX_WIDTH = 1440;
export const PAGINATED_LARGE_MAX_WIDTH = 1760;
export const PAGINATED_MIN_SIDE_MARGIN = 48;
export const PAGINATED_MAX_WIDTH_CSS = `clamp(${PAGINATED_BASE_MAX_WIDTH}px, calc(100% - ${PAGINATED_MIN_SIDE_MARGIN * 2}px), ${PAGINATED_LARGE_MAX_WIDTH}px)`;

export const DOUBLE_PAGE_MIN_WIDTH = 1001;

export const SCROLLED_CONTENT_MAX_WIDTH = 1000;
export const SCROLLED_CONTENT_PADDING_X = 10;
// With border-box sizing, the outer box includes the horizontal padding so the
// inner content width matches the 1000px EPUB body cap.
export const SCROLLED_CONTENT_OUTER_MAX_WIDTH =
  SCROLLED_CONTENT_MAX_WIDTH + SCROLLED_CONTENT_PADDING_X * 2;

export const isDoublePageViewport = (
  viewportWidth: number =
    typeof window !== "undefined" ? window.innerWidth : 0,
): boolean => viewportWidth >= DOUBLE_PAGE_MIN_WIDTH;
