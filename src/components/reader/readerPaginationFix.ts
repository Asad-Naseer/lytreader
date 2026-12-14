const PATCHED_MANAGER_FLAG = "__lytPaginationPatched";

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
      return origNext.apply(this, args);
    }

    const dir = this.settings?.direction;
    const axis = this.settings?.axis;

    if (axis === "horizontal" && (!dir || dir === "ltr")) {
      const delta = this.layout?.delta;
      if (!Number.isFinite(delta) || delta <= 0) {
        return origNext.apply(this, args);
      }

      const scrollWidth = container.scrollWidth;
      const rectWidth = container.getBoundingClientRect().width;
      const viewportWidth =
        Number.isFinite(rectWidth) && rectWidth > 0
          ? rectWidth
          : container.offsetWidth;
      if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
        return origNext.apply(this, args);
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
      return origNext.apply(this, args);
    }

    if (axis === "horizontal" && dir === "rtl") {
      const delta = this.layout?.delta;
      if (!Number.isFinite(delta) || delta <= 0) {
        return origNext.apply(this, args);
      }

      const scrollWidth = container.scrollWidth;
      const rectWidth = container.getBoundingClientRect().width;
      const viewportWidth =
        Number.isFinite(rectWidth) && rectWidth > 0
          ? rectWidth
          : container.offsetWidth;
      if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
        return origNext.apply(this, args);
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
        return origNext.apply(this, args);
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
      return origNext.apply(this, args);
    }

    if (axis === "vertical") {
      const delta = this.layout?.height;
      if (!Number.isFinite(delta) || delta <= 0) {
        return origNext.apply(this, args);
      }

      const scrollHeight = container.scrollHeight;
      const rectHeight = container.getBoundingClientRect().height;
      const viewportHeight =
        Number.isFinite(rectHeight) && rectHeight > 0
          ? rectHeight
          : container.offsetHeight;
      if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
        return origNext.apply(this, args);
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
      return origNext.apply(this, args);
    }

    return origNext.apply(this, args);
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
      return origPrev.apply(this, args);
    }

    const dir = this.settings?.direction;
    const axis = this.settings?.axis;

    if (axis === "horizontal" && (!dir || dir === "ltr")) {
      const delta = this.layout?.delta;
      if (!Number.isFinite(delta) || delta <= 0) {
        return origPrev.apply(this, args);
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
      return origPrev.apply(this, args);
    }

    if (axis === "horizontal" && dir === "rtl") {
      const delta = this.layout?.delta;
      if (!Number.isFinite(delta) || delta <= 0) {
        return origPrev.apply(this, args);
      }

      const scrollWidth = container.scrollWidth;
      const rectWidth = container.getBoundingClientRect().width;
      const viewportWidth =
        Number.isFinite(rectWidth) && rectWidth > 0
          ? rectWidth
          : container.offsetWidth;
      if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
        return origPrev.apply(this, args);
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
        return origPrev.apply(this, args);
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
      return origPrev.apply(this, args);
    }

    if (axis === "vertical") {
      const delta = this.layout?.height;
      if (!Number.isFinite(delta) || delta <= 0) {
        return origPrev.apply(this, args);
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
      return origPrev.apply(this, args);
    }

    return origPrev.apply(this, args);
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
  };
};