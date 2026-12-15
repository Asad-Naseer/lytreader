import { attachEpubjsCfiLocationFix } from "./readerCfiLocationFix";

const PATCHED_MANAGER_FLAG = "__lytPaginationPatched";
const PIN_STATE_KEY = "__lytPaginationPinState";

interface PaginationPinState {
  pinnedScrollLeft: number | null;
  pinnedScrollTop: number;
  allowScrollDepth: number;
  pendingNavCount: number;
  rafId: number | null;
  guardUntil: number;
  getDoc: (() => Document | null) | null;
  shouldKeepRunning: (() => boolean) | null;
}

const getPinState = (manager: any): PaginationPinState | null =>
  manager?.[PIN_STATE_KEY] ?? null;

const syncPinnedFromContainer = (
  manager: any,
  pinState: PaginationPinState,
) => {
  if (!manager?.isPaginated || manager.settings?.fullsize) return;
  const container = manager.container as HTMLElement | undefined;
  if (!container) return;
  pinState.pinnedScrollLeft = container.scrollLeft;
  pinState.pinnedScrollTop =
    manager.settings?.axis === "vertical" ? container.scrollTop : 0;
  manager.scrollLeft = container.scrollLeft;
  if (manager.settings?.axis === "vertical") {
    manager.scrollTop = container.scrollTop;
  }
};

const isThenable = (val: any): val is PromiseLike<any> =>
  Boolean(val && typeof val.then === "function");

const enforceScrollPinOnManager = (
  manager: any,
  pinState: PaginationPinState,
): boolean => {
  if (
    !manager?.isPaginated ||
    manager.settings?.fullsize ||
    pinState.allowScrollDepth > 0 ||
    pinState.pendingNavCount > 0 ||
    pinState.pinnedScrollLeft === null
  ) {
    return false;
  }

  const container = manager.container as HTMLElement | undefined;
  if (!container) return false;

  let restored = false;
  if (Math.abs(container.scrollLeft - pinState.pinnedScrollLeft) > 0.5) {
    container.scrollLeft = pinState.pinnedScrollLeft;
    if (Math.abs(container.scrollLeft - pinState.pinnedScrollLeft) > 1) {
      pinState.pinnedScrollLeft = container.scrollLeft;
    }
    restored = true;
  }

  if (
    manager.settings?.axis !== "vertical" &&
    Math.abs(container.scrollTop - pinState.pinnedScrollTop) > 0.5
  ) {
    container.scrollTop = pinState.pinnedScrollTop;
    restored = true;
  }

  if (restored) {
    manager.scrollLeft = container.scrollLeft;
    if (manager.settings?.axis !== "vertical") {
      manager.scrollTop = container.scrollTop;
    }
  }

  const viewerEl = container.parentElement;
  if (viewerEl) {
    if (Math.abs(viewerEl.scrollLeft) > 0.5) {
      viewerEl.scrollLeft = 0;
      restored = true;
    }
    if (Math.abs(viewerEl.scrollTop) > 0.5) {
      viewerEl.scrollTop = 0;
      restored = true;
    }
    const viewportEl = viewerEl.parentElement;
    if (viewportEl) {
      if (Math.abs(viewportEl.scrollLeft) > 0.5) {
        viewportEl.scrollLeft = 0;
        restored = true;
      }
      if (Math.abs(viewportEl.scrollTop) > 0.5) {
        viewportEl.scrollTop = 0;
        restored = true;
      }
    }
  }

  return restored;
};

export const enforcePaginatedScrollPin = (
  rendition: any,
  doc?: Document | null,
): boolean => {
  const manager = rendition?.manager;
  if (!manager?.isPaginated || manager.settings?.fullsize) {
    return false;
  }

  let restored = false;
  const pinState = getPinState(manager);
  if (pinState) {
    restored = enforceScrollPinOnManager(manager, pinState);
  }

  if (doc) {
    const docEl = doc.documentElement;
    const docWin = doc.defaultView;
    if (docEl) {
      if (Math.abs(docEl.scrollLeft) > 0.5) {
        docEl.scrollLeft = 0;
        restored = true;
      }
      if (Math.abs(docEl.scrollTop) > 0.5) {
        docEl.scrollTop = 0;
        restored = true;
      }
    }
    if (
      docWin &&
      (Math.abs(docWin.scrollX ?? 0) > 0.5 ||
        Math.abs(docWin.scrollY ?? 0) > 0.5)
    ) {
      docWin.scrollTo(0, 0);
      restored = true;
    }
  }

  return restored;
};

export const syncPaginatedScrollPin = (rendition: any): void => {
  const manager = rendition?.manager;
  const pinState = getPinState(manager);
  if (manager && pinState) {
    syncPinnedFromContainer(manager, pinState);
  }
};

export const stopPaginatedScrollGuard = (rendition: any): void => {
  const pinState = getPinState(rendition?.manager);
  if (!pinState) return;
  pinState.guardUntil = 0;
  pinState.shouldKeepRunning = null;
  if (pinState.rafId !== null) {
    cancelAnimationFrame(pinState.rafId);
    pinState.rafId = null;
  }
};

export const kickPaginatedScrollGuard = (
  rendition: any,
  getDoc: () => Document | null,
  shouldKeepRunning?: () => boolean,
  durationMs = 450,
): void => {
  const manager = rendition?.manager;
  if (!manager?.isPaginated || manager.settings?.fullsize) return;
  const pinState = getPinState(manager);
  if (!pinState) return;

  const deadline = Date.now() + durationMs;
  if (deadline > pinState.guardUntil) {
    pinState.guardUntil = deadline;
  }
  pinState.getDoc = getDoc;
  if (shouldKeepRunning) {
    pinState.shouldKeepRunning = shouldKeepRunning;
  }

  if (pinState.rafId !== null) return;

  const tick = () => {
    pinState.rafId = null;
    if (!manager.isPaginated || manager.settings?.fullsize) {
      return;
    }
    enforcePaginatedScrollPin(rendition, pinState.getDoc?.() ?? null);
    const active = Boolean(pinState.shouldKeepRunning?.());
    if (active || Date.now() < pinState.guardUntil) {
      pinState.rafId = requestAnimationFrame(tick);
    }
  };

  pinState.rafId = requestAnimationFrame(tick);
};

const getSnapTolerance = (stepSize: number): number =>
  Math.max(4, Math.min(16, stepSize * 0.02));

const getMinRemainingToAdvance = (
  stepSize: number,
  pageSize: number = stepSize,
): number => Math.max(8, Math.min(stepSize * 0.25, pageSize * 0.25));

const getNextAlignedOffset = (
  current: number,
  step: number,
  maxOffset: number,
  snapTol: number,
): number => {
  const nearest = Math.round(current / step) * step;
  const next =
    Math.abs(current - nearest) <= snapTol ? nearest + step : current + step;
  return Math.min(maxOffset, Math.max(0, next));
};

const getPrevAlignedOffset = (
  current: number,
  step: number,
  snapTol: number,
): number => {
  const nearest = Math.round(current / step) * step;
  const prev =
    Math.abs(current - nearest) <= snapTol
      ? nearest - step
      : Math.floor((current - snapTol) / step) * step;
  return Math.max(0, prev);
};

const patchDefaultViewManager = (manager: any) => {
  if (!manager || manager[PATCHED_MANAGER_FLAG]) return;
  if (typeof manager.next !== "function" || typeof manager.prev !== "function") {
    return;
  }

  manager[PATCHED_MANAGER_FLAG] = true;

  const pinState: PaginationPinState = {
    pinnedScrollLeft:
      manager.isPaginated && !manager.settings?.fullsize && manager.container
        ? manager.container.scrollLeft
        : null,
    pinnedScrollTop:
      manager.isPaginated &&
      !manager.settings?.fullsize &&
      manager.settings?.axis === "vertical" &&
      manager.container
        ? manager.container.scrollTop
        : 0,
    allowScrollDepth: 0,
    pendingNavCount: 0,
    rafId: null,
    guardUntil: 0,
    getDoc: null,
    shouldKeepRunning: null,
  };
  manager[PIN_STATE_KEY] = pinState;

  attachEpubjsCfiLocationFix(manager);

  const wrapManagerNav = (methodName: string, tracksPromise: boolean) => {
    const orig = manager[methodName];
    if (typeof orig !== "function") return;
    manager[methodName] = function patchedNavMethod(
      this: any,
      ...args: any[]
    ) {
      pinState.allowScrollDepth += 1;
      if (tracksPromise) {
        pinState.pendingNavCount += 1;
      }
      let handedToPromise = false;
      try {
        const result = orig.apply(this, args);
        if (tracksPromise && isThenable(result)) {
          handedToPromise = true;
          return result.then(
            (val: any) => {
              pinState.pendingNavCount = Math.max(
                0,
                pinState.pendingNavCount - 1,
              );
              if (
                pinState.pendingNavCount === 0 &&
                pinState.allowScrollDepth === 0
              ) {
                syncPinnedFromContainer(this, pinState);
              }
              return val;
            },
            (err: any) => {
              pinState.pendingNavCount = Math.max(
                0,
                pinState.pendingNavCount - 1,
              );
              if (
                pinState.pendingNavCount === 0 &&
                pinState.allowScrollDepth === 0
              ) {
                syncPinnedFromContainer(this, pinState);
              }
              throw err;
            },
          );
        }
        return result;
      } finally {
        pinState.allowScrollDepth = Math.max(0, pinState.allowScrollDepth - 1);
        if (tracksPromise && !handedToPromise) {
          pinState.pendingNavCount = Math.max(0, pinState.pendingNavCount - 1);
        }
        if (pinState.allowScrollDepth === 0 && pinState.pendingNavCount === 0) {
          syncPinnedFromContainer(this, pinState);
        }
      }
    };
  };

  wrapManagerNav("scrollTo", false);
  wrapManagerNav("scrollBy", false);
  wrapManagerNav("moveTo", false);
  wrapManagerNav("afterDisplayed", false);
  wrapManagerNav("afterResized", false);
  wrapManagerNav("resize", true);
  wrapManagerNav("display", true);

  const runFallbackNav = (fn: () => any) => {
    pinState.allowScrollDepth += 1;
    pinState.pendingNavCount += 1;
    let handedToPromise = false;
    try {
      const result = fn();
      if (isThenable(result)) {
        handedToPromise = true;
        return result.then(
          (val: any) => {
            pinState.pendingNavCount = Math.max(
              0,
              pinState.pendingNavCount - 1,
            );
            if (
              pinState.pendingNavCount === 0 &&
              pinState.allowScrollDepth === 0
            ) {
              syncPinnedFromContainer(manager, pinState);
            }
            return val;
          },
          (err: any) => {
            pinState.pendingNavCount = Math.max(
              0,
              pinState.pendingNavCount - 1,
            );
            if (
              pinState.pendingNavCount === 0 &&
              pinState.allowScrollDepth === 0
            ) {
              syncPinnedFromContainer(manager, pinState);
            }
            throw err;
          },
        );
      }
      return result;
    } finally {
      pinState.allowScrollDepth = Math.max(0, pinState.allowScrollDepth - 1);
      if (!handedToPromise) {
        pinState.pendingNavCount = Math.max(0, pinState.pendingNavCount - 1);
      }
      if (pinState.allowScrollDepth === 0 && pinState.pendingNavCount === 0) {
        syncPinnedFromContainer(manager, pinState);
      }
    }
  };

  const origNext = manager.next;
  const origPrev = manager.prev;
  const origPaginatedLocation = manager.paginatedLocation;

  manager.next = function patchedNext(this: any, ...args: any[]) {
    if (
      !this.views?.length ||
      !this.isPaginated ||
      this.settings?.fullsize
    ) {
      return origNext.apply(this, args);
    }

    const container = this.container as HTMLElement | undefined;
    if (!container) {
      return runFallbackNav(() => origNext.apply(this, args));
    }

    enforceScrollPinOnManager(this, pinState);

    const dir = this.settings?.direction;
    const axis = this.settings?.axis;

    if (axis === "horizontal" && (!dir || dir === "ltr")) {
      const delta = this.layout?.delta;
      if (!Number.isFinite(delta) || delta <= 0) {
        return runFallbackNav(() => origNext.apply(this, args));
      }

      const scrollWidth = container.scrollWidth;
      const rectWidth = container.getBoundingClientRect().width;
      const viewportWidth =
        Number.isFinite(rectWidth) && rectWidth > 0
          ? rectWidth
          : container.offsetWidth;
      if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
        return runFallbackNav(() => origNext.apply(this, args));
      }

      const currentLeft = container.scrollLeft;
      const maxScrollLeft = Math.max(0, scrollWidth - viewportWidth);
      const pageWidth = this.layout?.pageWidth || delta;
      const minRemaining = getMinRemainingToAdvance(delta, pageWidth);
      const remaining = scrollWidth - (currentLeft + viewportWidth);

      this.scrollLeft = currentLeft;

      if (remaining >= minRemaining) {
        const snapTol = getSnapTolerance(delta);
        const nextLeft = getNextAlignedOffset(
          currentLeft,
          delta,
          maxScrollLeft,
          snapTol,
        );
        this.scrollTo(nextLeft, container.scrollTop || 0, true);
        return;
      }

      if (currentLeft + container.offsetWidth + delta <= scrollWidth) {
        this.scrollTo(
          Math.max(0, scrollWidth - container.offsetWidth),
          container.scrollTop || 0,
          true,
        );
      }
      return runFallbackNav(() => origNext.apply(this, args));
    }

    if (axis === "horizontal" && dir === "rtl") {
      const delta = this.layout?.delta;
      if (!Number.isFinite(delta) || delta <= 0) {
        return runFallbackNav(() => origNext.apply(this, args));
      }

      const scrollWidth = container.scrollWidth;
      const rectWidth = container.getBoundingClientRect().width;
      const viewportWidth =
        Number.isFinite(rectWidth) && rectWidth > 0
          ? rectWidth
          : container.offsetWidth;
      if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
        return runFallbackNav(() => origNext.apply(this, args));
      }

      const currentLeft = container.scrollLeft;
      const snapTol = getSnapTolerance(delta);
      this.scrollLeft = currentLeft;

      if (this.settings?.rtlScrollType === "default") {
        if (currentLeft > snapTol) {
          const prevLeft = getPrevAlignedOffset(currentLeft, delta, snapTol);
          this.scrollTo(prevLeft, container.scrollTop || 0, true);
          return;
        }
        if (currentLeft > 0) {
          this.scrollTo(0, container.scrollTop || 0, true);
        }
        return runFallbackNav(() => origNext.apply(this, args));
      }

      const maxNegScrollLeft = Math.max(0, scrollWidth - viewportWidth);
      const pageWidth = this.layout?.pageWidth || delta;
      const minRemaining = getMinRemainingToAdvance(delta, pageWidth);
      const remaining = scrollWidth - (-currentLeft + viewportWidth);

      if (remaining >= minRemaining) {
        const nextNegOffset = getNextAlignedOffset(
          -currentLeft,
          delta,
          maxNegScrollLeft,
          snapTol,
        );
        this.scrollTo(-nextNegOffset, container.scrollTop || 0, true);
        return;
      }

      if (currentLeft - delta > -scrollWidth) {
        this.scrollTo(
          -Math.max(0, scrollWidth - container.offsetWidth),
          container.scrollTop || 0,
          true,
        );
      }
      return runFallbackNav(() => origNext.apply(this, args));
    }

    if (axis === "vertical") {
      const delta = this.layout?.height;
      if (!Number.isFinite(delta) || delta <= 0) {
        return runFallbackNav(() => origNext.apply(this, args));
      }

      const scrollHeight = container.scrollHeight;
      const rectHeight = container.getBoundingClientRect().height;
      const viewportHeight =
        Number.isFinite(rectHeight) && rectHeight > 0
          ? rectHeight
          : container.offsetHeight;
      if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
        return runFallbackNav(() => origNext.apply(this, args));
      }

      const currentTop = container.scrollTop;
      const maxScrollTop = Math.max(0, scrollHeight - viewportHeight);
      const minRemaining = getMinRemainingToAdvance(delta);
      const remaining = scrollHeight - (currentTop + viewportHeight);

      this.scrollTop = currentTop;

      if (remaining >= minRemaining) {
        const snapTol = getSnapTolerance(delta);
        const nextTop = getNextAlignedOffset(
          currentTop,
          delta,
          maxScrollTop,
          snapTol,
        );
        this.scrollTo(container.scrollLeft || 0, nextTop, true);
        return;
      }

      if (currentTop + container.offsetHeight < scrollHeight) {
        this.scrollTo(
          container.scrollLeft || 0,
          Math.max(0, scrollHeight - container.offsetHeight),
          true,
        );
      }
      return runFallbackNav(() => origNext.apply(this, args));
    }

    return runFallbackNav(() => origNext.apply(this, args));
  };

  manager.prev = function patchedPrev(this: any, ...args: any[]) {
    if (
      !this.views?.length ||
      !this.isPaginated ||
      this.settings?.fullsize
    ) {
      return origPrev.apply(this, args);
    }

    const container = this.container as HTMLElement | undefined;
    if (!container) {
      return runFallbackNav(() => origPrev.apply(this, args));
    }

    enforceScrollPinOnManager(this, pinState);

    const dir = this.settings?.direction;
    const axis = this.settings?.axis;

    if (axis === "horizontal" && (!dir || dir === "ltr")) {
      const delta = this.layout?.delta;
      if (!Number.isFinite(delta) || delta <= 0) {
        return runFallbackNav(() => origPrev.apply(this, args));
      }

      const currentLeft = container.scrollLeft;
      const snapTol = getSnapTolerance(delta);
      this.scrollLeft = currentLeft;

      if (currentLeft > snapTol) {
        const prevLeft = getPrevAlignedOffset(currentLeft, delta, snapTol);
        this.scrollTo(prevLeft, container.scrollTop || 0, true);
        return;
      }

      if (currentLeft > 0) {
        this.scrollTo(0, container.scrollTop || 0, true);
      }
      return runFallbackNav(() => origPrev.apply(this, args));
    }

    if (axis === "horizontal" && dir === "rtl") {
      const delta = this.layout?.delta;
      if (!Number.isFinite(delta) || delta <= 0) {
        return runFallbackNav(() => origPrev.apply(this, args));
      }

      const scrollWidth = container.scrollWidth;
      const rectWidth = container.getBoundingClientRect().width;
      const viewportWidth =
        Number.isFinite(rectWidth) && rectWidth > 0
          ? rectWidth
          : container.offsetWidth;
      if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
        return runFallbackNav(() => origPrev.apply(this, args));
      }

      const currentLeft = container.scrollLeft;
      const snapTol = getSnapTolerance(delta);
      this.scrollLeft = currentLeft;

      if (this.settings?.rtlScrollType === "default") {
        const maxScrollLeft = Math.max(0, scrollWidth - viewportWidth);
        const pageWidth = this.layout?.pageWidth || delta;
        const minRemaining = getMinRemainingToAdvance(delta, pageWidth);
        const remaining = scrollWidth - (currentLeft + viewportWidth);

        if (remaining >= minRemaining) {
          const nextLeft = getNextAlignedOffset(
            currentLeft,
            delta,
            maxScrollLeft,
            snapTol,
          );
          this.scrollTo(nextLeft, container.scrollTop || 0, true);
          return;
        }

        if (currentLeft + container.offsetWidth < scrollWidth) {
          this.scrollTo(
            Math.max(0, scrollWidth - container.offsetWidth),
            container.scrollTop || 0,
            true,
          );
        }
        return runFallbackNav(() => origPrev.apply(this, args));
      }

      if (currentLeft < -snapTol) {
        const prevNegOffset = getPrevAlignedOffset(
          -currentLeft,
          delta,
          snapTol,
        );
        this.scrollTo(-prevNegOffset, container.scrollTop || 0, true);
        return;
      }

      if (currentLeft < 0) {
        this.scrollTo(0, container.scrollTop || 0, true);
      }
      return runFallbackNav(() => origPrev.apply(this, args));
    }

    if (axis === "vertical") {
      const delta = this.layout?.height;
      if (!Number.isFinite(delta) || delta <= 0) {
        return runFallbackNav(() => origPrev.apply(this, args));
      }

      const currentTop = container.scrollTop;
      const snapTol = getSnapTolerance(delta);
      this.scrollTop = currentTop;

      if (currentTop > snapTol) {
        const prevTop = getPrevAlignedOffset(currentTop, delta, snapTol);
        this.scrollTo(container.scrollLeft || 0, prevTop, true);
        return;
      }

      if (currentTop > 0) {
        this.scrollTo(container.scrollLeft || 0, 0, true);
      }
      return runFallbackNav(() => origPrev.apply(this, args));
    }

    return runFallbackNav(() => origPrev.apply(this, args));
  };

  if (typeof origPaginatedLocation === "function") {
    manager.paginatedLocation = function patchedPaginatedLocation(
      this: any,
      ...args: any[]
    ) {
      const sections = origPaginatedLocation.apply(this, args);
      if (
        !Array.isArray(sections) ||
        sections.length !== 1 ||
        !this.isPaginated ||
        this.settings?.axis !== "horizontal" ||
        this.settings?.fullsize ||
        (this.settings?.direction && this.settings.direction !== "ltr") ||
        this.layout?.name === "pre-paginated"
      ) {
        return sections;
      }

      const container = this.container as HTMLElement | undefined;
      const pageWidth = this.layout?.pageWidth;
      const divisor = this.layout?.divisor || 1;
      if (
        !container ||
        !Number.isFinite(pageWidth) ||
        pageWidth <= 0 ||
        typeof this.visible !== "function"
      ) {
        return sections;
      }

      const visible = this.visible();
      if (!Array.isArray(visible) || visible.length !== 1) {
        return sections;
      }

      const section = sections[0];
      const totalPages = section?.totalPages;
      if (!Number.isFinite(totalPages) || totalPages <= 0) {
        return sections;
      }

      const rawStart =
        container.getBoundingClientRect().left - visible[0].position().left;
      const nearestBoundary = Math.round(rawStart / pageWidth) * pageWidth;
      const snapTol = Math.max(4, Math.min(12, pageWidth * 0.02));
      if (Math.abs(rawStart - nearestBoundary) <= snapTol) {
        const startPage = Math.min(
          Math.max(0, totalPages - 1),
          Math.max(0, Math.round(nearestBoundary / pageWidth)),
        );
        const endPage = Math.min(totalPages, startPage + divisor);
        const pages: number[] = [];
        for (let i = startPage + 1; i <= endPage; i++) {
          pages.push(i);
        }
        if (pages.length > 0) {
          section.pages = pages;
        }
      }

      return sections;
    };
  }
};

export const attachPaginatedNavigationFix = (rendition: any): (() => void) => {
  if (!rendition) return () => {};

  const handleStarted = () => {
    patchDefaultViewManager(rendition.manager);
  };

  if (rendition.manager) {
    patchDefaultViewManager(rendition.manager);
  }

  rendition.on?.("started", handleStarted);

  return () => {
    rendition.off?.("started", handleStarted);
    stopPaginatedScrollGuard(rendition);
  };
};