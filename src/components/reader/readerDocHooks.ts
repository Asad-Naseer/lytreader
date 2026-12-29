import {
  applyDefaultAlignmentToDocument,
  applyMediaFixToDocument,
  invalidateDocLayoutCache,
  stripEpubjsMediaConstraints,
} from "./readerDocLayout";
import { applyThemeToDocument } from "./readerTheme";
import { suppressImageOnlyLinkNavigation } from "./readerDomUtils";
import { getPaginatedState, type ReaderGesturesContext } from "./readerGestureShared";
import { attachDocInteractions } from "./readerDocInteractions";

export const registerDocContentHooks = (
  newRendition: any,
  ctx: ReaderGesturesContext,
) => {
  newRendition.hooks.content.register((contents: any) => {
    const doc = contents.document as Document;
    const body = doc.body;
    const pState = getPaginatedState(ctx.viewerEl);
    ctx.activeContentsRef.current = contents;
    ctx.lastTapDocRef.current = doc;
    // Measure alignment before theme mutates attributes and injects styles
    applyDefaultAlignmentToDocument(doc);
    applyThemeToDocument(doc, ctx.themeRef.current);
    suppressImageOnlyLinkNavigation(doc);

    let lastExpandedHeight = 0;
    let expandRafId: number | null = null;
    const scheduleMediaExpand = () => {
      if (ctx.isDestroyed() || !doc.body) return;
      const win = doc.defaultView || window;
      if (expandRafId !== null) {
        win.cancelAnimationFrame(expandRafId);
      }
      expandRafId = win.requestAnimationFrame(() => {
        expandRafId = null;
        if (ctx.isDestroyed() || !doc.body) return;
        applyMediaFixToDocument(
          doc,
          ctx.getViewerViewportHeight(),
          ctx.readingModeRef.current,
        );
        if (ctx.readingModeRef.current !== "scrolled") {
          return;
        }
        const currHeight = doc.documentElement?.scrollHeight ?? 0;
        const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
        const frameHeight = frameEl?.clientHeight ?? 0;
        if (
          currHeight > 0 &&
          (currHeight !== lastExpandedHeight ||
            Math.abs(currHeight - frameHeight) > 2)
        ) {
          lastExpandedHeight = currHeight;
          try {
            contents?.expand?.();
          } catch {
            // Ignore if view was destroyed
          }
        }
      });
    };

    applyMediaFixToDocument(
      doc,
      ctx.getViewerViewportHeight(),
      ctx.readingModeRef.current,
    );
    scheduleMediaExpand();

    if (
      typeof contents?.addStylesheetRules === "function" &&
      !contents.__lytPatchedAddStylesheetRules
    ) {
      const origAddStylesheetRules = contents.addStylesheetRules.bind(contents);
      contents.__lytPatchedAddStylesheetRules = true;
      contents.addStylesheetRules = (...args: any[]) => {
        const result = origAddStylesheetRules(...args);
        invalidateDocLayoutCache(doc);
        if (
          ctx.readingModeRef.current === "scrolled" &&
          stripEpubjsMediaConstraints(doc)
        ) {
          scheduleMediaExpand();
        }
        return result;
      };
    }

    const handleMediaResourceLoad = (e: Event) => {
      const targetName = (e.target as Element | null)?.nodeName?.toLowerCase();
      if (
        targetName === "img" ||
        targetName === "image" ||
        targetName === "link" ||
        targetName === "svg"
      ) {
        if (targetName === "link" || targetName === "svg") {
          invalidateDocLayoutCache(doc);
        }
        applyMediaFixToDocument(
          doc,
          ctx.getViewerViewportHeight(),
          ctx.readingModeRef.current,
        );
        scheduleMediaExpand();
      }
    };
    doc.addEventListener("load", handleMediaResourceLoad, true);

    const isOwnReaderStyleNode = (node: Node): boolean =>
      node.nodeType === 1 &&
      ((node as Element).id?.startsWith("lyt-reader-") ?? false);

    let headObserver: MutationObserver | null = null;
    if (doc.head && typeof MutationObserver !== "undefined") {
      headObserver = new MutationObserver((mutations) => {
        const hasRelevantMutation = mutations.some((m) => {
          for (let i = 0; i < m.addedNodes.length; i++) {
            if (!isOwnReaderStyleNode(m.addedNodes[i])) return true;
          }
          for (let i = 0; i < m.removedNodes.length; i++) {
            if (!isOwnReaderStyleNode(m.removedNodes[i])) return true;
          }
          return false;
        });
        if (!hasRelevantMutation) return;
        invalidateDocLayoutCache(doc);
        applyMediaFixToDocument(
          doc,
          ctx.getViewerViewportHeight(),
          ctx.readingModeRef.current,
        );
        scheduleMediaExpand();
      });
      headObserver.observe(doc.head, { childList: true });
    }

    if (body) {
      body.setAttribute("tabindex", "-1");
      body.setAttribute("contenteditable", "false");
      body.setAttribute("inputmode", "none");
      body.setAttribute("spellcheck", "false");
      body.setAttribute("data-reader-content", "true");
    }

    const disposeInteractions = attachDocInteractions(ctx, doc, contents, pState);

    if (typeof contents?.on === "function") {
      contents.on("unload", () => {
        disposeInteractions();
        if (expandRafId !== null) {
          (doc.defaultView || window).cancelAnimationFrame(expandRafId);
          expandRafId = null;
        }
        doc.removeEventListener("load", handleMediaResourceLoad, true);
        headObserver?.disconnect();
        headObserver = null;
      });
    }
  });
};
