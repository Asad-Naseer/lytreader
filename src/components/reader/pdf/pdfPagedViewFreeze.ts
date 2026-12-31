// Freezes the currently visible paged spread while a page turn performs
// layout, range-window, or alignment changes underneath it. Those changes can
// span multiple animation frames (and multiple temporary column layouts), so
// showing the live stage during the turn causes visible page jitter/repeats.
// The returned release function removes the frozen copy once the final spread
// and scroll position are ready to be painted.
export interface PdfPagedViewFreeze {
  release: () => void;
}

export const freezePagedView = (
  viewer: HTMLElement,
  track: HTMLElement,
): PdfPagedViewFreeze => {
  const parent = viewer.parentElement;
  if (!parent) {
    return { release: () => {} };
  }
  const viewerRect = viewer.getBoundingClientRect();
  const parentRect = parent.getBoundingClientRect();
  const trackRect = track.getBoundingClientRect();

  const clone = track.cloneNode(true) as HTMLElement;
  clone.removeAttribute("id");
  clone.querySelectorAll("[id]").forEach((element) => {
    element.removeAttribute("id");
  });
  clone.setAttribute("aria-hidden", "true");
  clone.style.position = "absolute";
  clone.style.left = `${trackRect.left - viewerRect.left}px`;
  clone.style.top = `${trackRect.top - viewerRect.top}px`;
  clone.style.margin = "0";
  clone.style.pointerEvents = "none";

  const overlay = document.createElement("div");
  overlay.className = "neo-pdf-paged-freeze";
  overlay.setAttribute("aria-hidden", "true");
  overlay.setAttribute("inert", "");
  overlay.style.position = "absolute";
  overlay.style.left = `${viewerRect.left - parentRect.left}px`;
  overlay.style.top = `${viewerRect.top - parentRect.top}px`;
  overlay.style.width = `${viewer.clientWidth}px`;
  overlay.style.height = `${viewer.clientHeight}px`;
  overlay.style.overflow = "hidden";
  overlay.style.pointerEvents = "none";
  overlay.style.zIndex = "6";
  overlay.style.backgroundColor = "var(--neo-reader-bg)";
  overlay.appendChild(clone);
  parent.appendChild(overlay);

  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      overlay.remove();
    },
  };
};
