import { READER_THEME_SELECTOR } from "./readerTheme";
import type { ReadingMode } from "./readerUtils";

const READER_ALIGN_STYLE_ID = "lyt-reader-align-style";
const READER_ALIGN_ATTR = "data-lyt-align";
const READER_MEDIA_STYLE_ID = "lyt-reader-media-style";
const VIEWPORT_VH_REGEX =
  /(\d+(?:\.\d+)?|\.\d+)\s*(?:d|s|l)?vh(?![a-zA-Z0-9_-])/gi;
const MEDIA_TAG_SELECTOR_REGEX = /^\s*(img|svg)(\s*,\s*(img|svg))*\s*$/i;

const ALIGN_EXCLUDED_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "footer",
  "caption",
  "figcaption",
  "pre",
  "code",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "colgroup",
  "col",
  "nav",
  "dt",
  "svg",
  "math",
  "script",
  "style",
  "noscript",
  "template",
  "button",
  "input",
  "select",
  "textarea",
  "label",
]);

const ALIGN_VOID_OR_MEDIA_TAGS = new Set([
  "br",
  "wbr",
  "img",
  "picture",
  "source",
  "video",
  "audio",
  "canvas",
  "track",
  "area",
  "param",
  "map",
  "embed",
]);

const ALIGN_BLOCK_CHILD_TAGS = new Set([
  "p",
  "div",
  "section",
  "article",
  "aside",
  "main",
  "blockquote",
  "figure",
  "figcaption",
  "header",
  "footer",
  "nav",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "pre",
  "hr",
  "address",
  "details",
  "summary",
]);

const isPreservedTextAlign = (align: string): boolean =>
  align === "center" ||
  align === "-webkit-center" ||
  align === "right" ||
  align === "-webkit-right" ||
  align === "end";

const isExcludedAlignElement = (el: Element): boolean => {
  const tag = el.tagName.toLowerCase();
  if (ALIGN_EXCLUDED_TAGS.has(tag)) return true;
  if (el.getAttribute("role") === "heading") return true;
  const epubType = (el.getAttribute("epub:type") || "").toLowerCase();
  if (
    epubType &&
    /\b(title|fulltitle|halftitle|covertitle|subtitle|bridgehead|toc|landmarks)\b/.test(
      epubType,
    )
  ) {
    return true;
  }
  return false;
};

const hasBlockChildElement = (el: Element): boolean => {
  for (let i = 0; i < el.children.length; i++) {
    if (ALIGN_BLOCK_CHILD_TAGS.has(el.children[i].tagName.toLowerCase())) {
      return true;
    }
  }
  return false;
};

const hasDirectInlineText = (el: Element): boolean => {
  for (let node = el.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 3 && node.nodeValue && /\S/.test(node.nodeValue)) {
      return true;
    }
    if (node.nodeType === 1) {
      const child = node as Element;
      const childTag = child.tagName.toLowerCase();
      if (
        !ALIGN_BLOCK_CHILD_TAGS.has(childTag) &&
        !ALIGN_EXCLUDED_TAGS.has(childTag) &&
        child.textContent &&
        /\S/.test(child.textContent)
      ) {
        return true;
      }
    }
  }
  return false;
};

export const applyDefaultAlignmentToDocument = (
  doc: Document | null | undefined,
) => {
  const win = doc?.defaultView;
  if (!doc?.documentElement || !doc.body || !win) return;
  if (doc.getElementById(READER_ALIGN_STYLE_ID)) return;

  const toJustify: Element[] = [];
  const toKeep: Array<{ el: Element; align: string }> = [];

  const walk = (
    el: Element,
    inExcludedAncestor: boolean,
    hasJustifiedAncestor: boolean,
  ) => {
    if (ALIGN_VOID_OR_MEDIA_TAGS.has(el.tagName.toLowerCase())) return;
    const excluded = inExcludedAncestor || isExcludedAlignElement(el);
    const style = win.getComputedStyle(el);
    const align = style.textAlign;
    const display = style.display;

    if (excluded) {
      if (
        hasJustifiedAncestor &&
        align !== "justify" &&
        align !== "justify-all"
      ) {
        toKeep.push({
          el,
          align: align === "match-parent" ? "start" : align,
        });
      }
      return;
    }

    if (isPreservedTextAlign(align)) {
      if (hasJustifiedAncestor) {
        toKeep.push({ el, align });
      }
      for (let i = 0; i < el.children.length; i++) {
        walk(el.children[i], false, false);
      }
      return;
    }

    const isFlowContainer =
      display !== "none" &&
      display !== "inline" &&
      !display.includes("flex") &&
      !display.includes("grid") &&
      !display.includes("table");

    const hasBlockChild = hasBlockChildElement(el);
    const shouldJustify =
      isFlowContainer &&
      (hasDirectInlineText(el) ||
        (!hasBlockChild &&
          Boolean(el.textContent && /\S/.test(el.textContent))));

    if (shouldJustify) {
      toJustify.push(el);
    }

    const nextJustifiedAncestor = hasJustifiedAncestor || shouldJustify;
    for (let i = 0; i < el.children.length; i++) {
      walk(el.children[i], false, nextJustifiedAncestor);
    }
  };

  walk(doc.body, false, false);

  for (const el of toJustify) {
    const htmlEl = el as HTMLElement;
    if (htmlEl.style?.getPropertyPriority("text-align") === "important") {
      htmlEl.style.setProperty(
        "text-align",
        htmlEl.style.getPropertyValue("text-align"),
        "",
      );
    }
    el.setAttribute(READER_ALIGN_ATTR, "justify");
  }

  for (const { el, align } of toKeep) {
    el.setAttribute(READER_ALIGN_ATTR, align);
  }

  const styleEl = doc.createElement("style");
  styleEl.id = READER_ALIGN_STYLE_ID;
  styleEl.textContent = `
${READER_THEME_SELECTOR} [${READER_ALIGN_ATTR}="justify"] {
  text-align: justify !important;
}
${READER_THEME_SELECTOR} [${READER_ALIGN_ATTR}="start"] {
  text-align: start !important;
}
${READER_THEME_SELECTOR} [${READER_ALIGN_ATTR}="end"] {
  text-align: end !important;
}
${READER_THEME_SELECTOR} [${READER_ALIGN_ATTR}="left"] {
  text-align: left !important;
}
${READER_THEME_SELECTOR} [${READER_ALIGN_ATTR}="-webkit-left"] {
  text-align: -webkit-left !important;
}
${READER_THEME_SELECTOR} [${READER_ALIGN_ATTR}="center"] {
  text-align: center !important;
}
${READER_THEME_SELECTOR} [${READER_ALIGN_ATTR}="-webkit-center"] {
  text-align: -webkit-center !important;
}
${READER_THEME_SELECTOR} [${READER_ALIGN_ATTR}="right"] {
  text-align: right !important;
}
${READER_THEME_SELECTOR} [${READER_ALIGN_ATTR}="-webkit-right"] {
  text-align: -webkit-right !important;
}
`.trim();
  (doc.head || doc.documentElement).appendChild(styleEl);
};

const replaceViewportVhUnits = (value: string): string | null => {
  if (!value || value.includes("--lyt-vh")) return null;
  VIEWPORT_VH_REGEX.lastIndex = 0;
  if (!VIEWPORT_VH_REGEX.test(value)) return null;
  VIEWPORT_VH_REGEX.lastIndex = 0;
  return value.replace(
    VIEWPORT_VH_REGEX,
    "calc($1 * var(--lyt-vh, 8px))",
  );
};

export const stripEpubjsMediaConstraints = (
  doc: Document | null | undefined,
): boolean => {
  if (!doc) return false;
  let changed = false;

  const processRules = (
    rules: CSSRuleList | undefined,
    isEpubjsSheet: boolean,
  ) => {
    if (!rules) return;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if ("selectorText" in rule && "style" in rule) {
        const styleRule = rule as CSSStyleRule;
        if (!MEDIA_TAG_SELECTOR_REGEX.test(styleRule.selectorText)) continue;
        const objFit = styleRule.style.getPropertyValue("object-fit");
        const boxSizing = styleRule.style.getPropertyValue("box-sizing");
        const maxHeightVal = styleRule.style.getPropertyValue("max-height");
        const maxHeightPriority =
          styleRule.style.getPropertyPriority("max-height");
        if (
          maxHeightPriority === "important" &&
          /px\s*$/i.test(maxHeightVal) &&
          (isEpubjsSheet ||
            (objFit === "contain" && boxSizing === "border-box"))
        ) {
          styleRule.style.removeProperty("max-height");
          if (
            styleRule.style.getPropertyValue("max-width") &&
            styleRule.style.getPropertyPriority("max-width") === "important"
          ) {
            styleRule.style.setProperty("max-width", "100%", "important");
          }
          changed = true;
        }
      } else if ("cssRules" in rule) {
        try {
          processRules((rule as CSSGroupingRule).cssRules, isEpubjsSheet);
        } catch {
          // Ignore inaccessible grouping rules
        }
      }
    }
  };

  for (let i = 0; i < doc.styleSheets.length; i++) {
    const sheet = doc.styleSheets[i];
    const ownerEl = sheet.ownerNode as Element | null;
    if (!ownerEl || ownerEl.nodeName?.toLowerCase() !== "style") {
      continue;
    }
    if (
      ownerEl.id?.startsWith("lyt-reader-") ||
      ownerEl.id === "epubjs-inserted-css-default"
    ) {
      continue;
    }
    const isEpubjsSheet = Boolean(
      ownerEl.id?.startsWith("epubjs-inserted-css"),
    );
    if (ownerEl.id && !isEpubjsSheet) {
      continue;
    }
    try {
      processRules(sheet.cssRules, isEpubjsSheet);
    } catch {
      // Ignore inaccessible stylesheet
    }
  }

  return changed;
};

const rewriteStyleDeclarationVh = (style: CSSStyleDeclaration) => {
  const updates: Array<{ prop: string; val: string; priority: string }> = [];
  for (let i = 0; i < style.length; i++) {
    const prop = style[i];
    const val = style.getPropertyValue(prop);
    const replaced = replaceViewportVhUnits(val);
    if (replaced !== null) {
      updates.push({
        prop,
        val: replaced,
        priority: style.getPropertyPriority(prop),
      });
    }
  }
  for (const { prop, val, priority } of updates) {
    style.setProperty(prop, val, priority);
  }
};

const rewriteViewportVhInDocument = (doc: Document) => {
  const rewriteRuleList = (rules: CSSRuleList | undefined) => {
    if (!rules) return;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if ("style" in rule) {
        rewriteStyleDeclarationVh((rule as CSSStyleRule).style);
      }
      if ("cssRules" in rule) {
        try {
          rewriteRuleList((rule as CSSGroupingRule).cssRules);
        } catch {
          // Ignore inaccessible grouping rules
        }
      }
    }
  };

  for (let i = 0; i < doc.styleSheets.length; i++) {
    const sheet = doc.styleSheets[i];
    const ownerEl = sheet.ownerNode as Element | null;
    if (ownerEl?.id?.startsWith("lyt-reader-")) {
      continue;
    }
    try {
      rewriteRuleList(sheet.cssRules);
    } catch {
      // Ignore cross-origin stylesheets
    }
  }

  const rootStyle = (doc.documentElement as HTMLElement | null)?.style;
  if (rootStyle) {
    rewriteStyleDeclarationVh(rootStyle);
  }
  const bodyStyle = (doc.body as HTMLElement | null)?.style;
  if (bodyStyle) {
    rewriteStyleDeclarationVh(bodyStyle);
  }
  doc.body?.querySelectorAll('[style*="vh" i]').forEach((el) => {
    const inlineStyle = (el as HTMLElement | SVGElement).style;
    if (inlineStyle) {
      rewriteStyleDeclarationVh(inlineStyle);
    }
  });
};

interface DocLayoutCache {
  vhRewritten: boolean;
  mediaConstraintsStripped: boolean;
  svgTouchActionApplied: boolean;
}

const docLayoutCache = new WeakMap<Document, DocLayoutCache>();

const getDocLayoutCache = (doc: Document): DocLayoutCache => {
  let cache = docLayoutCache.get(doc);
  if (!cache) {
    cache = {
      vhRewritten: false,
      mediaConstraintsStripped: false,
      svgTouchActionApplied: false,
    };
    docLayoutCache.set(doc, cache);
  }
  return cache;
};

export const invalidateDocLayoutCache = (
  doc: Document | null | undefined,
): void => {
  if (doc) {
    docLayoutCache.delete(doc);
  }
};

export const applyMediaFixToDocument = (
  doc: Document | null | undefined,
  viewportHeight: number,
  readingMode: ReadingMode = "scrolled",
) => {
  if (!doc?.documentElement) return;
  const layoutCache = getDocLayoutCache(doc);

  if (Number.isFinite(viewportHeight) && viewportHeight > 0) {
    const vhValue = `${(viewportHeight / 100).toFixed(4)}px`;
    if (
      doc.documentElement.style.getPropertyValue("--lyt-vh") !== vhValue
    ) {
      doc.documentElement.style.setProperty("--lyt-vh", vhValue);
    }
  }

  let styleEl = doc.getElementById(
    READER_MEDIA_STYLE_ID,
  ) as HTMLStyleElement | null;
  if (!styleEl || styleEl.dataset.mode !== readingMode) {
    if (!styleEl) {
      styleEl = doc.createElement("style");
      styleEl.id = READER_MEDIA_STYLE_ID;
      (doc.head || doc.documentElement).appendChild(styleEl);
    }
    styleEl.dataset.mode = readingMode;
    const modeLayoutRules =
      readingMode === "scrolled"
        ? `
${READER_THEME_SELECTOR},
${READER_THEME_SELECTOR} body {
  height: auto !important;
}`
        : `
${READER_THEME_SELECTOR},
${READER_THEME_SELECTOR} body {
  touch-action: pan-y pinch-zoom;
  overscroll-behavior-x: contain;
}
${READER_THEME_SELECTOR} * {
  orphans: 1 !important;
  widows: 1 !important;
}
${READER_THEME_SELECTOR} p {
  break-inside: auto !important;
  page-break-inside: auto !important;
}`;
    styleEl.textContent = `${modeLayoutRules}
${READER_THEME_SELECTOR} img,
${READER_THEME_SELECTOR} picture,
${READER_THEME_SELECTOR} svg:not(svg svg) {
  max-width: 100% !important;
}
${READER_THEME_SELECTOR} img,
${READER_THEME_SELECTOR} picture,
${READER_THEME_SELECTOR} image {
  touch-action: none !important;
  -webkit-touch-callout: none !important;
  -webkit-user-select: none !important;
  user-select: none !important;
  -webkit-user-drag: none !important;
}
`.trim();
  }

  if (!layoutCache.svgTouchActionApplied) {
    doc.body?.querySelectorAll("svg").forEach((svg) => {
      if (svg.querySelector("image")) {
        const svgEl = svg as SVGElement;
        svgEl.style.setProperty("touch-action", "none", "important");
        svgEl.style.setProperty("-webkit-touch-callout", "none", "important");
        svgEl.style.setProperty("-webkit-user-select", "none", "important");
        svgEl.style.setProperty("user-select", "none", "important");
      }
    });
    layoutCache.svgTouchActionApplied = true;
  }

  if (readingMode === "scrolled" && !layoutCache.mediaConstraintsStripped) {
    stripEpubjsMediaConstraints(doc);
    layoutCache.mediaConstraintsStripped = true;
  }
  if (!layoutCache.vhRewritten) {
    rewriteViewportVhInDocument(doc);
    layoutCache.vhRewritten = true;
  }
};