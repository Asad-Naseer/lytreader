import type { Book, ReaderSyncUpdate } from "../App";
import { useRef, useState, useEffect } from "react";
import ePub, { EpubCFI } from "epubjs";
import localforage from "localforage";
import {
  touchProgressMeta,
  recordHighlightTombstone,
  clearHighlightTombstone,
  touchSettingsMeta,
  recordBookReadingStat,
  type HighlightColor,
} from "../utils/sync";
import {
  HIGHLIGHT_COLOR_CONFIG,
  normalizeHighlightColor,
  sortHighlightsDescending,
  type ContextCardAnchor,
  type DeleteMenuState,
  type HighlightItem,
  type NoteModalState,
  type TocItem,
} from "./reader/readerUtils";
import { useReadAloud } from "./reader/useReadAloud";
import ReaderTopBar from "./reader/ReaderTopBar";
import ReaderFooter from "./reader/ReaderFooter";
import ReadAloudPlayer from "./reader/ReadAloudPlayer";
import ReaderSyncToast from "./reader/ReaderSyncToast";
import HighlightNoteModal from "./reader/HighlightNoteModal";
import BookSearchModal from "./reader/BookSearchModal";
import ReaderSidebar from "./reader/ReaderSidebar";
import ReaderContextCard from "./reader/ReaderContextCard";

interface readerProps {
  bookData: Book;
  onClose: () => void;
  onRegisterClose?: (closeFn: (() => Promise<void> | void) | null) => void;
  syncUpdate?: ReaderSyncUpdate | null;
  showKeybinds?: boolean;
  onOpenKeybinds?: () => void;
  onCloseKeybinds?: () => void;
  onThemeChange?: (theme: "dark" | "light") => void;
}

const WHEEL_OVERSCROLL_THRESHOLD = 360;
const TOUCH_OVERSCROLL_THRESHOLD = 115;
const WHEEL_BOUNDARY_SETTLE_MS = 160;
const MOUSE_DBLCLICK_GUARD_MS = 150;
const IMAGE_HOLD_MS = 320;
const READER_THEME_STYLE_ID = "lyt-reader-theme-style";
const READER_THEME_SELECTOR = "html:not(#__lyt_0):not(#__lyt_1)";
const READER_COLOR_ATTR = "data-lyt-color";
const READER_ALIGN_STYLE_ID = "lyt-reader-align-style";
const READER_ALIGN_ATTR = "data-lyt-align";
const READER_MEDIA_STYLE_ID = "lyt-reader-media-style";
const VIEWPORT_VH_REGEX =
  /(\d+(?:\.\d+)?|\.\d+)\s*(?:d|s|l)?vh(?![a-zA-Z0-9_-])/gi;
const MEDIA_TAG_SELECTOR_REGEX = /^\s*(img|svg)(\s*,\s*(img|svg))*\s*$/i;

type RgbaColor = { r: number; g: number; b: number; a: number };
type PseudoKind = "first-letter" | "first-line" | "before" | "after";
type HeldImageScrollLock = {
  targets: Array<{
    el: HTMLElement;
    prevOverflowY: string;
    prevTouchAction: string;
    prevOverscrollBehaviorY: string;
    scrollTop: number;
    scrollLeft: number;
  }>;
  docWin: Window | null;
  docScrollX: number;
  docScrollY: number;
};

const PSEUDO_COLOR_ATTRS: Record<PseudoKind, string> = {
  "first-letter": "data-lyt-fl-color",
  "first-line": "data-lyt-fline-color",
  before: "data-lyt-before-color",
  after: "data-lyt-after-color",
};

const THEME_SKIP_TAGS = new Set([
  "style",
  "script",
  "noscript",
  "template",
  "link",
  "meta",
  "title",
  "img",
  "picture",
  "video",
  "canvas",
  "hr",
  "svg",
]);

interface DocThemeColorCache {
  buckets: Array<{
    id: string;
    color: RgbaColor;
    usedOnElement: boolean;
    usedPseudos: Set<PseudoKind>;
  }>;
  hasFgElement: boolean;
  fgPseudos: Set<PseudoKind>;
}

const docThemeColorCache = new WeakMap<Document, DocThemeColorCache>();

const parseCssColor = (value: string | null | undefined): RgbaColor | null => {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const rgbMatch =
    /^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/i.exec(
      trimmed,
    );
  if (rgbMatch) {
    const parseChan = (token: string) =>
      token.endsWith("%")
        ? Math.round((parseFloat(token) / 100) * 255)
        : Math.round(parseFloat(token));
    const r = Math.min(255, Math.max(0, parseChan(rgbMatch[1])));
    const g = Math.min(255, Math.max(0, parseChan(rgbMatch[2])));
    const b = Math.min(255, Math.max(0, parseChan(rgbMatch[3])));
    let a = 1;
    if (rgbMatch[4] !== undefined) {
      a = rgbMatch[4].endsWith("%")
        ? parseFloat(rgbMatch[4]) / 100
        : parseFloat(rgbMatch[4]);
    }
    if (![r, g, b, a].every(Number.isFinite)) return null;
    return { r, g, b, a: Math.min(1, Math.max(0, a)) };
  }

  const srgbMatch =
    /^color\(\s*srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+%?))?\s*\)$/i.exec(
      trimmed,
    );
  if (srgbMatch) {
    const r = Math.min(255, Math.max(0, Math.round(parseFloat(srgbMatch[1]) * 255)));
    const g = Math.min(255, Math.max(0, Math.round(parseFloat(srgbMatch[2]) * 255)));
    const b = Math.min(255, Math.max(0, Math.round(parseFloat(srgbMatch[3]) * 255)));
    let a = 1;
    if (srgbMatch[4] !== undefined) {
      a = srgbMatch[4].endsWith("%")
        ? parseFloat(srgbMatch[4]) / 100
        : parseFloat(srgbMatch[4]);
    }
    if (![r, g, b, a].every(Number.isFinite)) return null;
    return { r, g, b, a: Math.min(1, Math.max(0, a)) };
  }

  return null;
};

const isChromaticColor = (c: RgbaColor): boolean => {
  const max = Math.max(c.r, c.g, c.b);
  const min = Math.min(c.r, c.g, c.b);
  const chroma = max - min;
  if (chroma < 28) return false;
  const denom = 255 - Math.abs(max + min - 255);
  const hslSat = denom > 0 ? chroma / denom : 0;
  return hslSat >= 0.18;
};

const getRelativeLuminance = (c: { r: number; g: number; b: number }): number => {
  const toLinear = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return (
    0.2126 * toLinear(c.r) +
    0.7152 * toLinear(c.g) +
    0.0722 * toLinear(c.b)
  );
};

const getContrastRatio = (l1: number, l2: number): number => {
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
};

const rgbToHsl = (
  r: number,
  g: number,
  b: number,
): [number, number, number] => {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
};

const hslToRgb = (
  h: number,
  s: number,
  l: number,
): { r: number; g: number; b: number } => {
  if (s === 0) {
    const v = Math.round(l * 255);
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  };
};

const formatRgba = (c: RgbaColor): string =>
  c.a < 0.999
    ? `rgba(${c.r}, ${c.g}, ${c.b}, ${Number(c.a.toFixed(3))})`
    : `rgb(${c.r}, ${c.g}, ${c.b})`;

const resolveThemedChromaticColor = (
  orig: RgbaColor,
  bgRgb: { r: number; g: number; b: number },
  minContrast: number,
): string => {
  const effectiveForContrast =
    orig.a < 0.999
      ? {
        r: Math.round(orig.r * orig.a + bgRgb.r * (1 - orig.a)),
        g: Math.round(orig.g * orig.a + bgRgb.g * (1 - orig.a)),
        b: Math.round(orig.b * orig.a + bgRgb.b * (1 - orig.a)),
      }
      : orig;

  const bgLum = getRelativeLuminance(bgRgb);
  const origLum = getRelativeLuminance(effectiveForContrast);
  if (getContrastRatio(origLum, bgLum) >= minContrast) {
    return formatRgba(orig);
  }

  const [h, s, l] = rgbToHsl(orig.r, orig.g, orig.b);
  const isLightBg = bgLum > 0.5;
  let low = isLightBg ? 0.08 : l;
  let high = isLightBg ? l : 0.92;
  let best = hslToRgb(h, s, isLightBg ? 0.08 : 0.92);

  for (let i = 0; i < 16; i++) {
    const mid = (low + high) / 2;
    const cand = hslToRgb(h, s, mid);
    const candBlended =
      orig.a < 0.999
        ? {
          r: Math.round(cand.r * orig.a + bgRgb.r * (1 - orig.a)),
          g: Math.round(cand.g * orig.a + bgRgb.g * (1 - orig.a)),
          b: Math.round(cand.b * orig.a + bgRgb.b * (1 - orig.a)),
        }
        : cand;
    const ratio = getContrastRatio(getRelativeLuminance(candBlended), bgLum);
    if (ratio >= minContrast) {
      best = cand;
      if (isLightBg) {
        low = mid;
      } else {
        high = mid;
      }
    } else {
      if (isLightBg) {
        high = mid;
      } else {
        low = mid;
      }
    }
  }

  return formatRgba({ ...best, a: orig.a });
};

const splitCssSelectors = (selectorText: string): string[] => {
  const result: string[] = [];
  let current = "";
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: string | null = null;

  for (let i = 0; i < selectorText.length; i++) {
    const ch = selectorText[i];
    if (quote) {
      current += ch;
      if (ch === "\\" && i + 1 < selectorText.length) {
        current += selectorText[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === "(") {
      parenDepth++;
      current += ch;
    } else if (ch === ")" && parenDepth > 0) {
      parenDepth--;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
      current += ch;
    } else if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
      if (current.trim()) result.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) result.push(current.trim());
  return result;
};

const stripImportantInlineThemeProps = (el: HTMLElement) => {
  if (!el.style) return;
  if (el.style.getPropertyPriority("color") === "important") {
    el.style.setProperty("color", el.style.getPropertyValue("color"), "");
  }
  if (el.style.getPropertyPriority("background") === "important") {
    el.style.setProperty(
      "background",
      el.style.getPropertyValue("background"),
      "",
    );
  }
  if (el.style.getPropertyPriority("background-color") === "important") {
    el.style.setProperty(
      "background-color",
      el.style.getPropertyValue("background-color"),
      "",
    );
  }
  if (el.style.getPropertyPriority("-webkit-text-fill-color") === "important") {
    el.style.setProperty(
      "-webkit-text-fill-color",
      el.style.getPropertyValue("-webkit-text-fill-color"),
      "",
    );
  }
};

const buildDocThemeColorCache = (doc: Document): DocThemeColorCache => {
  const win = doc.defaultView;
  const cache: DocThemeColorCache = {
    buckets: [],
    hasFgElement: false,
    fgPseudos: new Set<PseudoKind>(),
  };
  if (!win || !doc.body) return cache;

  stripImportantInlineThemeProps(doc.documentElement as HTMLElement);
  stripImportantInlineThemeProps(doc.body);
  doc.body.querySelectorAll('[style*="important"]').forEach((node) => {
    stripImportantInlineThemeProps(node as HTMLElement);
  });

  const bucketMap = new Map<
    string,
    {
      id: string;
      color: RgbaColor;
      usedOnElement: boolean;
      usedPseudos: Set<PseudoKind>;
    }
  >();

  const getOrCreateBucket = (
    color: RgbaColor,
    pseudo?: PseudoKind,
  ): string => {
    const key = `${color.r},${color.g},${color.b},${Number(color.a.toFixed(3))}`;
    let entry = bucketMap.get(key);
    if (!entry) {
      entry = {
        id: `c${bucketMap.size}`,
        color,
        usedOnElement: !pseudo,
        usedPseudos: new Set<PseudoKind>(),
      };
      bucketMap.set(key, entry);
      cache.buckets.push(entry);
    }
    if (pseudo) {
      entry.usedPseudos.add(pseudo);
    } else {
      entry.usedOnElement = true;
    }
    return entry.id;
  };

  const pendingAttrs: Array<{ el: Element; attr: string; value: string }> = [];

  const walk = (el: Element) => {
    const tag = el.tagName.toLowerCase();
    if (THEME_SKIP_TAGS.has(tag)) return;

    if (el !== doc.body) {
      const cs = win.getComputedStyle(el);
      const effective =
        parseCssColor(cs.webkitTextFillColor) ?? parseCssColor(cs.color);
      if (effective && effective.a > 0) {
        if (isChromaticColor(effective)) {
          const id = getOrCreateBucket(effective);
          pendingAttrs.push({ el, attr: READER_COLOR_ATTR, value: id });
        } else {
          cache.hasFgElement = true;
          pendingAttrs.push({ el, attr: READER_COLOR_ATTR, value: "fg" });
        }
      }
    }

    for (let i = 0; i < el.children.length; i++) {
      walk(el.children[i]);
    }
  };

  walk(doc.body);

  // Inspect pseudo-elements (::first-letter, ::first-line, ::before, ::after) only where EPUB CSS sets color
  const pseudoSelectors: Record<PseudoKind, Set<string>> = {
    "first-letter": new Set<string>(),
    "first-line": new Set<string>(),
    before: new Set<string>(),
    after: new Set<string>(),
  };
  let hasInaccessibleSheet = false;

  const inspectRuleList = (rules: CSSRuleList | undefined) => {
    if (!rules) return;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      if ("selectorText" in rule && "style" in rule) {
        const styleRule = rule as CSSStyleRule;
        const hasColor = Boolean(
          styleRule.style.getPropertyValue("color") ||
          styleRule.style.getPropertyValue("-webkit-text-fill-color"),
        );
        if (!hasColor) continue;
        for (const sel of splitCssSelectors(styleRule.selectorText)) {
          const matches = sel.match(
            /::?(first-letter|first-line|before|after)\b/gi,
          );
          if (!matches) continue;
          const baseSel =
            sel
              .replace(/::?(first-letter|first-line|before|after)\b/gi, "")
              .trim() || "*";
          for (const m of matches) {
            const kind = m.replace(/^:+/, "").toLowerCase() as PseudoKind;
            pseudoSelectors[kind].add(baseSel);
          }
        }
      } else if ("cssRules" in rule) {
        try {
          inspectRuleList((rule as CSSGroupingRule).cssRules);
        } catch {
          hasInaccessibleSheet = true;
        }
      }
    }
  };

  for (let i = 0; i < doc.styleSheets.length; i++) {
    const sheet = doc.styleSheets[i];
    if (
      sheet.ownerNode instanceof Element &&
      sheet.ownerNode.id === READER_THEME_STYLE_ID
    ) {
      continue;
    }
    try {
      inspectRuleList(sheet.cssRules);
    } catch {
      hasInaccessibleSheet = true;
    }
  }

  const recordPseudoColor = (el: Element, kind: PseudoKind) => {
    const pcs = win.getComputedStyle(el, `::${kind}`);
    if ((kind === "before" || kind === "after") && (!pcs.content || pcs.content === "none")) {
      return;
    }
    const effective =
      parseCssColor(pcs.webkitTextFillColor) ?? parseCssColor(pcs.color);
    if (!effective || effective.a === 0) return;

    const attr = PSEUDO_COLOR_ATTRS[kind];
    if (isChromaticColor(effective)) {
      const id = getOrCreateBucket(effective, kind);
      pendingAttrs.push({ el, attr, value: id });
    } else {
      cache.fgPseudos.add(kind);
      pendingAttrs.push({ el, attr, value: "fg" });
    }
  };

  (Object.keys(pseudoSelectors) as PseudoKind[]).forEach((kind) => {
    const selectors = Array.from(pseudoSelectors[kind]);
    if (selectors.length === 0) return;
    const matched = new Set<Element>();
    try {
      doc.body.querySelectorAll(selectors.join(", ")).forEach((el) => {
        matched.add(el);
      });
    } catch {
      for (const s of selectors) {
        try {
          doc.body.querySelectorAll(s).forEach((el) => matched.add(el));
        } catch {
          // Ignore unsupported selector syntax
        }
      }
    }
    matched.forEach((el) => {
      if (THEME_SKIP_TAGS.has(el.tagName.toLowerCase()) || el.closest("svg")) {
        return;
      }
      recordPseudoColor(el, kind);
    });
  });

  if (hasInaccessibleSheet) {
    const walkGenerated = (el: Element) => {
      if (THEME_SKIP_TAGS.has(el.tagName.toLowerCase())) return;
      recordPseudoColor(el, "before");
      recordPseudoColor(el, "after");
      for (let i = 0; i < el.children.length; i++) {
        walkGenerated(el.children[i]);
      }
    };
    walkGenerated(doc.body);
  }

  for (const { el, attr, value } of pendingAttrs) {
    el.setAttribute(attr, value);
  }

  return cache;
};

const applyThemeToDocument = (
  doc: Document | null | undefined,
  activeTheme: "dark" | "light",
) => {
  if (!doc?.documentElement) return;

  const isLightTheme = activeTheme === "light";
  const bg = isLightTheme ? "#fbf5e6" : "#1c1c1c";
  const bgRgb = isLightTheme
    ? { r: 251, g: 245, b: 230 }
    : { r: 28, g: 28, b: 28 };
  const fg = isLightTheme ? "#2b2b2b" : "#c2c2c2";
  const minContrast = isLightTheme ? 2.8 : 4.5;

  let styleEl = doc.getElementById(
    READER_THEME_STYLE_ID,
  ) as HTMLStyleElement | null;
  let cache = docThemeColorCache.get(doc);
  if (!cache) {
    if (styleEl) styleEl.disabled = true;
    cache = buildDocThemeColorCache(doc);
    docThemeColorCache.set(doc, cache);
  }

  if (!styleEl) {
    styleEl = doc.createElement("style");
    styleEl.id = READER_THEME_STYLE_ID;
    (doc.head || doc.documentElement).appendChild(styleEl);
  }
  styleEl.disabled = false;

  const fgSelectors: string[] = [];
  if (cache.hasFgElement) {
    fgSelectors.push(`${READER_THEME_SELECTOR} [${READER_COLOR_ATTR}="fg"]`);
  }
  cache.fgPseudos.forEach((kind) => {
    fgSelectors.push(
      `${READER_THEME_SELECTOR} [${PSEUDO_COLOR_ATTRS[kind]}="fg"]::${kind}`,
    );
  });

  const bucketRules: string[] = [];
  for (const bucket of cache.buckets) {
    const selectors: string[] = [];
    if (bucket.usedOnElement) {
      selectors.push(
        `${READER_THEME_SELECTOR} [${READER_COLOR_ATTR}="${bucket.id}"]`,
      );
    }
    bucket.usedPseudos.forEach((kind) => {
      selectors.push(
        `${READER_THEME_SELECTOR} [${PSEUDO_COLOR_ATTRS[kind]}="${bucket.id}"]::${kind}`,
      );
    });
    if (selectors.length === 0) continue;
    const resolvedColor = resolveThemedChromaticColor(
      bucket.color,
      bgRgb,
      minContrast,
    );
    bucketRules.push(
      `${selectors.join(",\n")} {\n  color: ${resolvedColor} !important;\n  -webkit-text-fill-color: ${resolvedColor} !important;\n}`,
    );
  }

  const fgRuleBlock =
    fgSelectors.length > 0
      ? `\n${fgSelectors.join(",\n")} {\n  color: ${fg} !important;\n  -webkit-text-fill-color: ${fg} !important;\n}`
      : "";
  const bucketRuleBlock =
    bucketRules.length > 0 ? `\n${bucketRules.join("\n")}` : "";

  styleEl.textContent = `
${READER_THEME_SELECTOR} {
  color-scheme: ${isLightTheme ? "light" : "dark"};
  background-color: ${bg} !important;
  color: ${fg} !important;
}
${READER_THEME_SELECTOR} body {
  background-color: ${bg} !important;
  color: ${fg} !important;
  -webkit-text-fill-color: ${fg} !important;
}${fgRuleBlock}${bucketRuleBlock}
${READER_THEME_SELECTOR} body *:not(img):not(picture):not(video):not(canvas):not(svg):not(svg *):not(hr) {
  background-color: transparent !important;
}
`.trim();
};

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

const applyDefaultAlignmentToDocument = (doc: Document | null | undefined) => {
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
        (!hasBlockChild && Boolean(el.textContent && /\S/.test(el.textContent))));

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

const stripEpubjsMediaConstraints = (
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

const applyMediaFixToDocument = (
  doc: Document | null | undefined,
  viewportHeight: number,
) => {
  if (!doc?.documentElement) return;

  if (Number.isFinite(viewportHeight) && viewportHeight > 0) {
    doc.documentElement.style.setProperty(
      "--lyt-vh",
      `${(viewportHeight / 100).toFixed(4)}px`,
    );
  }

  let styleEl = doc.getElementById(
    READER_MEDIA_STYLE_ID,
  ) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement("style");
    styleEl.id = READER_MEDIA_STYLE_ID;
    styleEl.textContent = `
${READER_THEME_SELECTOR},
${READER_THEME_SELECTOR} body {
  height: auto !important;
}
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
    (doc.head || doc.documentElement).appendChild(styleEl);
  }

  doc.body?.querySelectorAll("svg").forEach((svg) => {
    if (svg.querySelector("image")) {
      const svgEl = svg as SVGElement;
      svgEl.style.setProperty("touch-action", "none", "important");
      svgEl.style.setProperty("-webkit-touch-callout", "none", "important");
      svgEl.style.setProperty("-webkit-user-select", "none", "important");
      svgEl.style.setProperty("user-select", "none", "important");
    }
  });

  stripEpubjsMediaConstraints(doc);
  rewriteViewportVhInDocument(doc);
};

export default function Reader({
  bookData,
  onClose,
  onRegisterClose,
  syncUpdate,
  showKeybinds = false,
  onOpenKeybinds,
  onCloseKeybinds,
  onThemeChange,
}: readerProps) {
  // Global book search states
  const lookupCfiRef = useRef<string | null>(null);
  const overlayCfiRef = useRef<string | null>(null);
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overlayInputFocusedRef = useRef<boolean>(false);
  const [showSearch, setShowSearch] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [backwardsOnly, setBackwardsOnly] = useState<boolean>(false);
  const backwardsOnlyRef = useRef<boolean>(backwardsOnly);
  backwardsOnlyRef.current = backwardsOnly;
  const backwardsOnlyUserChangedRef = useRef<boolean>(false);

  // Active reading WPM & daily progress tracking refs
  const readingAnchorRef = useRef<{ cfi: string; timestamp: number } | null>(
    null,
  );
  const visibleSinceRef = useRef<number | null>(
    document.visibilityState === "visible" ? Date.now() : null,
  );
  const accumulatedActiveMsRef = useRef<number>(0);
  const skipNextReadingTrackRef = useRef<boolean>(false);
  const hasUserMovedRef = useRef<boolean>(false);
  const restoreIgnoreCfiRef = useRef<string | null>(null);
  const isClosingRef = useRef<boolean>(false);
  const latestRelocationIdRef = useRef<number>(0);

  // Live sync update & reader notification refs/state
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const syncNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasCompletedInitialDisplayRef = useRef<boolean>(false);
  const hasInitialSavedProgressRef = useRef<boolean>(false);
  const hasUserInputRef = useRef<boolean>(false);
  const lastKnownCfiRef = useRef<string | null>(null);
  const isApplyingSyncProgressRef = useRef<boolean>(false);
  const pendingSyncUpdateRef = useRef<ReaderSyncUpdate | null>(null);
  const lastProcessedSyncIdRef = useRef<number>(0);
  const activeRenditionRef = useRef<any>(null);
  const renderedHighlightColorsRef = useRef<Map<string, HighlightColor>>(
    new Map(),
  );
  const syncAppliedThemeRef = useRef<boolean>(false);

  const viewerRef = useRef<HTMLDivElement>(null);
  const readerContainerRef = useRef<HTMLDivElement>(null);
  const readerViewportRef = useRef<HTMLDivElement>(null);
  const [contextCardAnchor, setContextCardAnchor] =
    useState<ContextCardAnchor | null>(null);

  const locationsPromiseRef = useRef<Promise<any> | null>(null);
  const pendingHighlight = useRef<{ cfi: string; contents: any } | null>(null);
  const pendingHighlightSaveRef = useRef<Map<string, Promise<void>>>(new Map());
  const lastTapViewportRef = useRef<{ x: number; y: number } | null>(null);
  const highlightGestureRef = useRef<{
    activeTouch: boolean;
    startX: number;
    startY: number;
    startScrollTop: number;
    startScrollLeft: number;
    movedOrScrolled: boolean;
    pointerStartX: number;
    pointerStartY: number;
    pointerMoved: boolean;
    lastTouchEndAt: number;
    touchStartAt: number;
    lastTouchHoldMs: number;
    mouseDownAt: number;
    lastMouseHoldMs: number;
  }>({
    activeTouch: false,
    startX: 0,
    startY: 0,
    startScrollTop: 0,
    startScrollLeft: 0,
    movedOrScrolled: false,
    pointerStartX: 0,
    pointerStartY: 0,
    pointerMoved: false,
    lastTouchEndAt: 0,
    touchStartAt: 0,
    lastTouchHoldMs: 0,
    mouseDownAt: 0,
    lastMouseHoldMs: 0,
  });
  const viewerGestureRef = useRef<{
    activeTouch: boolean;
    startX: number;
    startY: number;
    touchMoved: boolean;
    lastTouchEndAt: number;
    pointerStartX: number;
    pointerStartY: number;
    pointerMoved: boolean;
  }>({
    activeTouch: false,
    startX: 0,
    startY: 0,
    touchMoved: false,
    lastTouchEndAt: 0,
    pointerStartX: 0,
    pointerStartY: 0,
    pointerMoved: false,
  });
  const highlightClickClaimedRef = useRef<boolean>(false);
  const lastTapDocRef = useRef<Document | null>(null);
  const lastSelectedAtRef = useRef<number>(0);
  const isMouseDownRef = useRef<boolean>(false);
  const isTouchSelectingRef = useRef<boolean>(false);
  const activeContentsRef = useRef<any>(null);
  const pendingSelectionRef = useRef<{ cfi: string; contents: any } | null>(
    null,
  );
  const committedSelectionCfiRef = useRef<string | null>(null);
  const lastSelectionChangeAtRef = useRef<number>(0);
  const selectionCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const selectionEmptyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const pointerSelectionDismissTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const dismissedSelectionOnPointerRef = useRef<boolean>(false);
  const pendingBarToggleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  // Image hold & double-click viewer refs
  const heldImageRef = useRef<{
    el: HTMLElement;
    touchId: number;
    prevTransition: string;
    prevTransform: string;
    prevOpacity: string;
    bodyEl: HTMLElement | null;
    prevBodyContentEditable: string | null;
    ready: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    scrollLock: HeldImageScrollLock | null;
  } | null>(null);
  const imageJsScrollRef = useRef<{
    active: boolean;
    touchId: number | null;
    lastScreenY: number;
    samples: Array<{ y: number; t: number }>;
    momentumRafId: number | null;
    boundaryStarted: boolean;
  }>({
    active: false,
    touchId: null,
    lastScreenY: 0,
    samples: [],
    momentumRafId: null,
    boundaryStarted: false,
  });
  const suppressImageTapUntilRef = useRef<number>(0);
  const lastImageDblOpenedAtRef = useRef<number>(0);
  const openedImageBlobUrlsRef = useRef<string[]>([]);

  // Chapter boundary overscroll animation state & refs
  const [chapterOverscroll, setChapterOverscroll] = useState<{
    direction: "prev" | "next";
    progress: number;
  } | null>(null);
  const chapterOverscrollRef = useRef<{
    direction: "prev" | "next" | null;
    amount: number;
    cooldownUntil: number;
    wheelIdleTimer: ReturnType<typeof setTimeout> | null;
    clearAnimTimer: ReturnType<typeof setTimeout> | null;
    wasAtTop: boolean;
    wasAtBottom: boolean;
    reachedTopAt: number;
    reachedBottomAt: number;
    touchActive: boolean;
    touchLastY: number;
    touchPrevAtTop: boolean;
    touchPrevAtBottom: boolean;
    touchReadyToTrigger: boolean;
  }>({
    direction: null,
    amount: 0,
    cooldownUntil: 0,
    wheelIdleTimer: null,
    clearAnimTimer: null,
    wasAtTop: false,
    wasAtBottom: false,
    reachedTopAt: 0,
    reachedBottomAt: 0,
    touchActive: false,
    touchLastY: 0,
    touchPrevAtTop: false,
    touchPrevAtBottom: false,
    touchReadyToTrigger: false,
  });

  const [selectionText, setSelectionText] = useState<string>("");
  const bookHighlightsKey = `highlights-${bookData.id}`;
  const bookLocationsKey = `locations-${bookData.id}`;

  const [highlightsList, setHighlightsList] = useState<HighlightItem[]>([]);
  const [highlightsSearch, setHighlightsSearch] = useState<string>("");
  const [deleteMenu, setDeleteMenu] = useState<DeleteMenuState | null>(null);
  const highlightsByCfiRef = useRef<Map<string, HighlightItem>>(new Map());
  const [noteModal, setNoteModal] = useState<NoteModalState | null>(null);

  const [book, setBook] = useState<any>(null);
  const [rendition, setRendition] = useState<any>(null);
  const [pageInfo, setPageInfo] = useState<string>("Calculating");

  const [currentChapter, setCurrentChapter] =
    useState<string>("Unknown Chapter");
  const [currentPercentage, setCurrentPercentage] = useState<number>(0);
  const [currentChapterHref, setCurrentChapterHref] = useState<string>("");

  const [showHeaderFooter, setShowHeaderFooter] = useState<boolean>(false);

  // Sidebar and TOC states
  const [showSidebar, setShowSidebar] = useState<boolean>(false);
  const [sidebarTab, setSidebarTab] = useState<"toc" | "highlights" | "photos">(
    "toc",
  );
  const [toc, setToc] = useState<TocItem[]>([]);

  const [fontSize, setFontSize] = useState<number>(100);
  const [showFontMenu, setShowFontMenu] = useState<boolean>(false);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const themeRef = useRef<"dark" | "light">(theme);
  themeRef.current = theme;
  const isLight = theme === "light";

  // Keyboard navigation refs (avoid stale closures inside rendition listeners)
  const showSearchRef = useRef<boolean>(showSearch);
  showSearchRef.current = showSearch;
  const showSidebarRef = useRef<boolean>(showSidebar);
  showSidebarRef.current = showSidebar;
  const noteModalRef = useRef(noteModal);
  noteModalRef.current = noteModal;
  const deleteMenuRef = useRef(deleteMenu);
  deleteMenuRef.current = deleteMenu;
  const showFontMenuRef = useRef<boolean>(showFontMenu);
  showFontMenuRef.current = showFontMenu;
  const showKeybindsRef = useRef<boolean>(showKeybinds);
  showKeybindsRef.current = showKeybinds;
  const onOpenKeybindsRef = useRef<() => void>(() => { });
  onOpenKeybindsRef.current = onOpenKeybinds ?? (() => { });
  const onCloseKeybindsRef = useRef<() => void>(() => { });
  onCloseKeybindsRef.current = onCloseKeybinds ?? (() => { });
  const handleCloseRef = useRef<() => Promise<void> | void>(() => { });
  const toggleThemeRef = useRef<() => void>(() => { });
  const closeNoteModalRef = useRef<() => void>(() => { });
  const scrollReaderByPercentRef = useRef<
    (fraction: number, isRepeat?: boolean) => void
  >(() => { });
  const scrollAnimTargetRef = useRef<{
    el: Element | Window;
    targetTop: number;
    setAt: number;
  } | null>(null);
  const lastTtsKeyStepAtRef = useRef<number>(0);

  // Read Aloud (Piper TTS)
  const {
    ttsBarOpen,
    ttsIsPlaying,
    ttsStage,
    ttsDownloadPercent,
    ttsSpeed,
    ttsError,
    setTtsError,
    ttsBarOpenRef,
    ttsIsPlayingRef,
    ttsAudioUnlockedRef,
    ttsBookTitleRef,
    ttsToggleRef,
    ttsStepRef,
    jumpToSentenceAtPointRef,
    getActiveReaderDoc,
    unlockTtsAudio,
    pauseReadAloud,
    closeReadAloud,
    resetReadAloud,
    handleOpenReadAloud,
    handleToggleTtsPlayPause,
    handleStepTtsSentence,
    cycleTtsSpeed,
  } = useReadAloud({
    book,
    rendition,
    viewerRef,
    activeContentsRef,
    theme,
    fontSize,
    currentChapter,
    isClosingRef,
    hasUserInputRef,
    scrollAnimTargetRef,
    onOpenPlayer: () => {
      setShowFontMenu(false);
      setShowHeaderFooter(false);
    },
  });

  const pauseReadAloudRef = useRef(pauseReadAloud);
  pauseReadAloudRef.current = pauseReadAloud;
  const unlockTtsAudioRef = useRef(unlockTtsAudio);
  unlockTtsAudioRef.current = unlockTtsAudio;
  const getActiveReaderDocRef = useRef(getActiveReaderDoc);
  getActiveReaderDocRef.current = getActiveReaderDoc;

  useEffect(() => {
    onThemeChange?.(theme);
  }, [theme, onThemeChange]);

  useEffect(() => {
    if (!onRegisterClose) return;
    onRegisterClose(() => handleCloseRef.current());
    return () => {
      onRegisterClose(null);
    };
  }, [onRegisterClose]);

  // Prevent browser pull-to-refresh on the outer page without blocking iframe scroll chaining
  useEffect(() => {
    const prevDocOverscroll = document.documentElement.style.overscrollBehaviorY;
    const prevBodyOverscroll = document.body.style.overscrollBehaviorY;
    document.documentElement.style.overscrollBehaviorY = "contain";
    document.body.style.overscrollBehaviorY = "contain";
    return () => {
      document.documentElement.style.overscrollBehaviorY = prevDocOverscroll;
      document.body.style.overscrollBehaviorY = prevBodyOverscroll;
    };
  }, []);

  const consumeActiveElapsedSec = (now = Date.now()): number => {
    const liveMs =
      visibleSinceRef.current !== null ? now - visibleSinceRef.current : 0;
    const elapsedSec = Math.max(
      0,
      (accumulatedActiveMsRef.current + liveMs) / 1000,
    );
    accumulatedActiveMsRef.current = 0;
    visibleSinceRef.current =
      document.visibilityState === "visible" &&
        overlayCfiRef.current === null &&
        !isClosingRef.current
        ? now
        : null;
    return elapsedSec;
  };

  const pauseActiveReadingTimer = (now = Date.now()) => {
    if (visibleSinceRef.current !== null) {
      accumulatedActiveMsRef.current += Math.max(
        0,
        now - visibleSinceRef.current,
      );
      visibleSinceRef.current = null;
    }
  };

  const resumeActiveReadingTimer = (now = Date.now()) => {
    if (
      document.visibilityState === "visible" &&
      visibleSinceRef.current === null &&
      overlayCfiRef.current === null &&
      !isClosingRef.current
    ) {
      visibleSinceRef.current = now;
    }
  };

  const showReaderSyncNotice = (message: string) => {
    if (!message) return;
    if (syncNoticeTimerRef.current) {
      clearTimeout(syncNoticeTimerRef.current);
    }
    setSyncNotice(message);
    syncNoticeTimerRef.current = setTimeout(() => {
      syncNoticeTimerRef.current = null;
      setSyncNotice(null);
    }, 5000);
  };

  const formatUpdatedItemsMessage = (items: string[]): string => {
    if (items.length === 0) return "";
    let joined = "";
    if (items.length === 1) {
      joined = items[0];
    } else if (items.length === 2) {
      joined = `${items[0]} and ${items[1]}`;
    } else {
      joined = `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
    }
    const capitalized = joined.charAt(0).toUpperCase() + joined.slice(1);
    return `${capitalized} updated from Dropbox sync`;
  };

  const mergePendingSyncUpdate = (
    existing: ReaderSyncUpdate | null,
    incoming: ReaderSyncUpdate,
  ): ReaderSyncUpdate => {
    if (!existing || existing.bookId !== incoming.bookId) {
      return incoming;
    }
    return {
      ...existing,
      ...incoming,
      ...(existing.highlightsUpdated || incoming.highlightsUpdated
        ? { highlightsUpdated: true }
        : {}),
    };
  };

  useEffect(() => {
    return () => {
      if (syncNoticeTimerRef.current) {
        clearTimeout(syncNoticeTimerRef.current);
        syncNoticeTimerRef.current = null;
      }
      if (pendingBarToggleTimerRef.current) {
        clearTimeout(pendingBarToggleTimerRef.current);
        pendingBarToggleTimerRef.current = null;
      }
      if (pointerSelectionDismissTimerRef.current) {
        clearTimeout(pointerSelectionDismissTimerRef.current);
        pointerSelectionDismissTimerRef.current = null;
      }
      openedImageBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      openedImageBlobUrlsRef.current = [];
    };
  }, []);

  // 1. Load saved local font size, reader theme, and search settings on initial mount
  useEffect(() => {
    let cancelled = false;
    const loadSavedSettings = async () => {
      const savedFontSize =
        await localforage.getItem<number>("reader-font-size");
      if (!cancelled && savedFontSize) {
        setFontSize(savedFontSize);
        console.log("saved font size applied", savedFontSize);
      }
      const savedTheme =
        await localforage.getItem<"dark" | "light">("reader-theme");
      if (
        !cancelled &&
        !syncAppliedThemeRef.current &&
        (savedTheme === "dark" || savedTheme === "light")
      ) {
        setTheme(savedTheme);
      }
      const savedBackwardsOnly = await localforage.getItem<boolean>(
        "reader-search-backwards-only",
      );
      if (
        !cancelled &&
        !backwardsOnlyUserChangedRef.current &&
        typeof savedBackwardsOnly === "boolean"
      ) {
        backwardsOnlyRef.current = savedBackwardsOnly;
        setBackwardsOnly(savedBackwardsOnly);
      }
    };
    void loadSavedSettings();
    return () => {
      cancelled = true;
    };
  }, []);

  // Track tab visibility so backgrounded time never inflates/deflates WPM
  useEffect(() => {
    const handleVisibilityTrack = () => {
      if (document.visibilityState === "hidden") {
        pauseActiveReadingTimer();
      } else if (document.visibilityState === "visible") {
        resumeActiveReadingTimer();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityTrack);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityTrack);
    };
  }, []);

  const getPercentageForCfi = (
    targetBook: any,
    cfi: string | null | undefined,
  ): number | null => {
    if (!targetBook?.locations || !cfi) return null;
    try {
      if (targetBook.locations.length() > 0) {
        const percentCfi = targetBook.locations.percentageFromCfi(cfi);
        if (typeof percentCfi === "number" && Number.isFinite(percentCfi)) {
          return Math.min(100, Math.max(0, Math.round(percentCfi * 100)));
        }
      }
    } catch {
      // Ignore if book/locations were destroyed
    }
    return null;
  };

  const getScrollOffsets = (doc?: Document | null) => {
    const epubContainer = viewerRef.current?.querySelector(".epub-container");
    const docWin = doc?.defaultView;
    return {
      top:
        (epubContainer?.scrollTop ?? 0) +
        (docWin?.scrollY ?? doc?.documentElement?.scrollTop ?? 0),
      left:
        (epubContainer?.scrollLeft ?? 0) +
        (docWin?.scrollX ?? doc?.documentElement?.scrollLeft ?? 0),
    };
  };

  const clearSelectionCommitTimer = () => {
    if (selectionCommitTimerRef.current) {
      clearTimeout(selectionCommitTimerRef.current);
      selectionCommitTimerRef.current = null;
    }
  };

  const clearSelectionEmptyTimer = () => {
    if (selectionEmptyTimerRef.current) {
      clearTimeout(selectionEmptyTimerRef.current);
      selectionEmptyTimerRef.current = null;
    }
  };

  const clearPointerSelectionDismissTimer = () => {
    if (pointerSelectionDismissTimerRef.current) {
      clearTimeout(pointerSelectionDismissTimerRef.current);
      pointerSelectionDismissTimerRef.current = null;
    }
  };

  const clearPendingBarToggleTimer = () => {
    if (pendingBarToggleTimerRef.current) {
      clearTimeout(pendingBarToggleTimerRef.current);
      pendingBarToggleTimerRef.current = null;
    }
  };

  const stopImageScrollMomentum = () => {
    const jsScroll = imageJsScrollRef.current;
    if (jsScroll.momentumRafId !== null) {
      cancelAnimationFrame(jsScroll.momentumRafId);
      jsScroll.momentumRafId = null;
    }
  };

  const restoreHeldImageScrollLock = (
    scrollLock: HeldImageScrollLock | null,
  ) => {
    if (!scrollLock) return;
    for (const entry of scrollLock.targets) {
      entry.el.style.overflowY = entry.prevOverflowY;
      entry.el.style.touchAction = entry.prevTouchAction;
      entry.el.style.overscrollBehaviorY = entry.prevOverscrollBehaviorY;
      if (
        entry.prevOverflowY !== "hidden" &&
        Math.abs(entry.el.scrollTop - entry.scrollTop) > 1
      ) {
        entry.el.scrollTop = entry.scrollTop;
      }
      if (Math.abs(entry.el.scrollLeft - entry.scrollLeft) > 1) {
        entry.el.scrollLeft = entry.scrollLeft;
      }
    }
    if (
      scrollLock.docWin &&
      typeof scrollLock.docWin.scrollTo === "function"
    ) {
      const currX = scrollLock.docWin.scrollX ?? 0;
      const currY = scrollLock.docWin.scrollY ?? 0;
      if (
        Math.abs(currX - scrollLock.docScrollX) > 1 ||
        Math.abs(currY - scrollLock.docScrollY) > 1
      ) {
        scrollLock.docWin.scrollTo(
          scrollLock.docScrollX,
          scrollLock.docScrollY,
        );
      }
    }
  };

  const clearHeldImage = () => {
    const held = heldImageRef.current;
    if (!held) return;
    if (held.timer) {
      clearTimeout(held.timer);
    }
    held.el.style.transition = held.prevTransition;
    held.el.style.transform = held.prevTransform;
    held.el.style.opacity = held.prevOpacity;
    if (held.bodyEl && held.prevBodyContentEditable !== null) {
      held.bodyEl.setAttribute("contenteditable", held.prevBodyContentEditable);
    }
    restoreHeldImageScrollLock(held.scrollLock);
    heldImageRef.current = null;
  };

  const getImageTarget = (target: EventTarget | null): HTMLElement | null => {
    const node = target as Node | null;
    if (!node) return null;
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
    if (!el || typeof el.closest !== "function") return null;
    const img = el.closest("img");
    if (img) return img as HTMLElement;
    const svgImg = el.closest("image");
    if (svgImg) return svgImg as unknown as HTMLElement;
    const svg = el.closest("svg");
    if (svg) {
      const innerImage = svg.querySelector("image");
      if (innerImage) return innerImage as unknown as HTMLElement;
    }
    return null;
  };

  const dataUrlToBlobUrl = (dataUrl: string): string | null => {
    try {
      const commaIdx = dataUrl.indexOf(",");
      if (commaIdx === -1) return null;
      const header = dataUrl.slice(0, commaIdx);
      const payload = dataUrl.slice(commaIdx + 1);
      const mimeMatch = /^data:([^;,]+)/i.exec(header);
      const mime = mimeMatch?.[1] || "image/png";

      let blob: Blob;
      if (/;base64/i.test(header)) {
        const binary = atob(payload);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        blob = new Blob([bytes], { type: mime });
      } else {
        const decoded = decodeURIComponent(payload);
        blob = new Blob([decoded], { type: mime });
      }

      const blobUrl = URL.createObjectURL(blob);
      openedImageBlobUrlsRef.current.push(blobUrl);
      return blobUrl;
    } catch {
      return null;
    }
  };

  const getCardAnchorFromRect = (
    rect: DOMRect | null | undefined,
    iframeEl: Element | null | undefined,
  ): ContextCardAnchor | null => {
    const container = readerViewportRef.current;
    if (!container || !rect) return null;

    const containerRect = container.getBoundingClientRect();
    const iframeRect = iframeEl?.getBoundingClientRect();
    const offsetX = iframeRect ? iframeRect.left : 0;
    const offsetY = iframeRect ? iframeRect.top : 0;

    return {
      x: offsetX + rect.left + rect.width / 2 - containerRect.left,
      top: offsetY + rect.top - containerRect.top,
      bottom: offsetY + rect.bottom - containerRect.top,
    };
  };

  const getCardAnchorFromPoint = (
    clientX: number,
    clientY: number,
    iframeEl: Element | null | undefined,
  ): ContextCardAnchor | null => {
    const container = readerViewportRef.current;
    if (!container) return null;

    const containerRect = container.getBoundingClientRect();
    const iframeRect = iframeEl?.getBoundingClientRect();
    const x = (iframeRect ? iframeRect.left : 0) + clientX - containerRect.left;
    const y = (iframeRect ? iframeRect.top : 0) + clientY - containerRect.top;

    return { x, top: y, bottom: y };
  };

  const openContextMenuForSelection = (
    cfiRange: string,
    contents: any,
    range: Range,
    text: string,
  ) => {
    clearPendingBarToggleTimer();
    lastSelectedAtRef.current = Date.now();
    committedSelectionCfiRef.current = cfiRange;
    const rect =
      range?.getBoundingClientRect?.() || range?.getClientRects?.()?.[0];
    const iframeEl =
      contents?.window?.frameElement ||
      viewerRef.current?.querySelector("iframe");

    setDeleteMenu(null);
    pendingHighlight.current = { cfi: cfiRange, contents };
    setSelectionText(text);
    setContextCardAnchor(getCardAnchorFromRect(rect, iframeEl));
  };

  const scheduleSelectionCommit = (
    doc: Document | null | undefined,
    contents: any,
  ) => {
    clearSelectionCommitTimer();
    if (!doc || !contents) return;

    const settleMs = isTouchSelectingRef.current ? 350 : 120;
    const elapsedSinceChange = Date.now() - lastSelectionChangeAtRef.current;
    const delay = Math.max(
      isTouchSelectingRef.current ? 150 : 50,
      settleMs - elapsedSinceChange,
    );

    selectionCommitTimerRef.current = setTimeout(() => {
      selectionCommitTimerRef.current = null;

      if (highlightGestureRef.current.activeTouch || isMouseDownRef.current) {
        return;
      }

      if (!doc.defaultView) {
        return;
      }

      const sel = doc.defaultView.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        return;
      }

      const range = sel.getRangeAt(0);
      const text = range.toString().trim();
      if (!text) {
        return;
      }

      const quietTime = Date.now() - lastSelectionChangeAtRef.current;
      const requiredQuiet = isTouchSelectingRef.current ? 350 : 120;
      if (quietTime < requiredQuiet) {
        scheduleSelectionCommit(doc, contents);
        return;
      }

      let cfiRange: string | null = null;
      try {
        const rawCfi = contents.cfiFromRange?.(range);
        if (rawCfi) {
          cfiRange = typeof rawCfi === "string" ? rawCfi : rawCfi.toString();
        }
      } catch {
        // Fallback to pendingSelectionRef below
      }

      if (!cfiRange) {
        cfiRange = pendingSelectionRef.current?.cfi || null;
      }
      if (!cfiRange) {
        return;
      }

      pendingSelectionRef.current = null;
      openContextMenuForSelection(cfiRange, contents, range, text);
    }, delay);
  };

  const attachHighlightAnnotation = (
    targetRendition: any,
    cfi: string,
    color?: HighlightColor,
  ) => {
    const resolvedColor = normalizeHighlightColor(color);
    const colorStyle = HIGHLIGHT_COLOR_CONFIG[resolvedColor];

    try {
      targetRendition.annotations.remove(cfi, "highlight");
    } catch {
      // Ignore if annotation wasn't attached yet
    }
    renderedHighlightColorsRef.current.set(cfi, resolvedColor);
    targetRendition.annotations.add(
      "highlight",
      cfi,
      {},
      (e: MouseEvent | TouchEvent) => {
        if (e.type !== "click") {
          return;
        }

        const activeDoc =
          lastTapDocRef.current ||
          viewerRef.current?.querySelector("iframe")?.contentDocument ||
          null;
        const g = highlightGestureRef.current;
        const touchJustEnded =
          g.activeTouch || Date.now() - g.lastTouchEndAt < 1000;
        const scrollNow = getScrollOffsets(activeDoc);
        const scrollChangedSinceTouch =
          touchJustEnded &&
          (Math.abs(scrollNow.top - g.startScrollTop) > 2 ||
            Math.abs(scrollNow.left - g.startScrollLeft) > 2);

        if (
          (touchJustEnded && (g.movedOrScrolled || scrollChangedSinceTouch)) ||
          g.pointerMoved ||
          Date.now() - lastSelectedAtRef.current < 400
        ) {
          return;
        }

        const activeSelection =
          activeDoc?.defaultView?.getSelection()?.toString().trim() || "";
        if (activeSelection) {
          return;
        }

        clearPendingBarToggleTimer();
        clearPointerSelectionDismissTimer();
        dismissedSelectionOnPointerRef.current = false;
        highlightClickClaimedRef.current = true;
        setTimeout(() => {
          highlightClickClaimedRef.current = false;
          if (!pendingHighlight.current) {
            activeDoc?.defaultView?.getSelection()?.removeAllRanges();
            (activeDoc?.activeElement as HTMLElement | null)?.blur?.();
          }
        }, 0);

        const targetEl = e.target as Element | null;
        const iframeEl = targetEl?.ownerDocument?.defaultView?.frameElement;
        const rect = targetEl?.getBoundingClientRect?.();
        const childRects = Array.from(
          targetEl?.querySelectorAll?.("rect") ?? [],
        )
          .map((r) => r.getBoundingClientRect())
          .filter((r) => r.width > 0 || r.height > 0);

        const tap = lastTapViewportRef.current;
        const matchedRect =
          tap && childRects.length > 0
            ? childRects.find(
              (r) =>
                tap.x >= r.left - 8 &&
                tap.x <= r.right + 8 &&
                tap.y >= r.top - 8 &&
                tap.y <= r.bottom + 8,
            )
            : null;

        const effectiveRect =
          matchedRect ||
          (rect && (rect.width > 0 || rect.height > 0) ? rect : childRects[0]);

        const rectAnchor = effectiveRect
          ? getCardAnchorFromRect(effectiveRect, iframeEl)
          : null;
        const tapAnchor = tap
          ? getCardAnchorFromPoint(tap.x, tap.y, null)
          : null;

        const anchor =
          rectAnchor && tapAnchor && matchedRect
            ? { x: tapAnchor.x, top: rectAnchor.top, bottom: rectAnchor.bottom }
            : rectAnchor || tapAnchor;

        pendingHighlight.current?.contents?.window
          ?.getSelection()
          ?.removeAllRanges();
        pendingHighlight.current = null;
        activeDoc?.defaultView?.getSelection()?.removeAllRanges();
        (activeDoc?.activeElement as HTMLElement | null)?.blur?.();
        setSelectionText("");
        const existingHighlight = highlightsByCfiRef.current.get(cfi);
        setDeleteMenu({
          cfi,
          hasNote: Boolean(existingHighlight?.note?.trim()),
          color: normalizeHighlightColor(existingHighlight?.color),
          showColors: false,
        });
        setContextCardAnchor(anchor);
      },
      "epubjs-hl",
      {
        fill: colorStyle.fill,
        "fill-opacity": "1",
        opacity: "0.3",
        "mix-blend-mode": "normal",
      },
    );
  };

  const syncHighlightsOnRendition = async (targetRendition: any) => {
    if (!targetRendition) return;
    const savedHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const nextMap = new Map<string, HighlightItem>();
    for (const hl of savedHighlights) {
      nextMap.set(hl.cfi, hl);
    }
    highlightsByCfiRef.current = nextMap;
    const nextCfis = new Set(savedHighlights.map((h) => h.cfi));

    for (const existingCfi of Array.from(
      renderedHighlightColorsRef.current.keys(),
    )) {
      if (!nextCfis.has(existingCfi)) {
        try {
          targetRendition.annotations.remove(existingCfi, "highlight");
        } catch {
          // Ignore if view isn't rendered
        }
        renderedHighlightColorsRef.current.delete(existingCfi);
      }
    }

    savedHighlights.forEach((hl) => {
      const nextColor = normalizeHighlightColor(hl.color);
      if (renderedHighlightColorsRef.current.get(hl.cfi) !== nextColor) {
        try {
          attachHighlightAnnotation(targetRendition, hl.cfi, nextColor);
        } catch {
          // Will also be applied on next `rendered` event
        }
      }
    });

    setDeleteMenu((prev) => {
      if (!prev) return prev;
      if (!nextCfis.has(prev.cfi)) {
        setContextCardAnchor(null);
        return null;
      }
      const updatedHl = nextMap.get(prev.cfi);
      return {
        ...prev,
        hasNote: Boolean(updatedHl?.note?.trim()),
        color: normalizeHighlightColor(updatedHl?.color),
      };
    });

    const sortedData = sortHighlightsDescending(savedHighlights);
    setHighlightsList(sortedData);
  };

  const applySyncUpdate = async (
    update: ReaderSyncUpdate,
    targetRendition: any,
    isCancelled: () => boolean,
  ) => {
    if (!targetRendition || isCancelled()) return;
    if (update.bookId !== bookData.id) return;

    const updatedItems: string[] = [];

    if (update.theme === "dark" || update.theme === "light") {
      syncAppliedThemeRef.current = true;
      setTheme(update.theme);
      updatedItems.push("theme");
    }

    if (update.highlightsUpdated) {
      await syncHighlightsOnRendition(targetRendition);
      if (isCancelled()) return;
      updatedItems.push("highlights");
    }

    if (update.progressCfi) {
      if (ttsBarOpenRef.current) {
        pauseReadAloud(true);
      }
      if (restoreTimerRef.current) {
        clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      restoreIgnoreCfiRef.current = null;
      scrollAnimTargetRef.current = null;

      isApplyingSyncProgressRef.current = true;
      skipNextReadingTrackRef.current = true;
      lastKnownCfiRef.current = update.progressCfi;

      if (overlayCfiRef.current !== null) {
        overlayCfiRef.current = update.progressCfi;
      }
      if (lookupCfiRef.current !== null) {
        lookupCfiRef.current = update.progressCfi;
      }

      pendingHighlight.current?.contents?.window
        ?.getSelection()
        ?.removeAllRanges();
      pendingHighlight.current = null;
      setSelectionText("");
      setDeleteMenu(null);
      setContextCardAnchor(null);

      try {
        await targetRendition.display(update.progressCfi);
        if (!isCancelled()) {
          await targetRendition.display(update.progressCfi);
        }
      } finally {
        isApplyingSyncProgressRef.current = false;
      }

      if (isCancelled()) return;

      const currentLoc = targetRendition.currentLocation?.() as any;
      const settledCfi =
        currentLoc?.start?.cfi ||
        targetRendition?.location?.start?.cfi ||
        update.progressCfi;
      lastKnownCfiRef.current = settledCfi;
      readingAnchorRef.current = { cfi: settledCfi, timestamp: Date.now() };
      accumulatedActiveMsRef.current = 0;
      visibleSinceRef.current =
        document.visibilityState === "visible" && overlayCfiRef.current === null
          ? Date.now()
          : null;

      if (!hasUserInputRef.current) {
        await localforage.setItem(`progress-${bookData.id}`, update.progressCfi);
      }

      updatedItems.unshift("book position");
    }

    if (updatedItems.length > 0 && !isCancelled()) {
      showReaderSyncNotice(formatUpdatedItemsMessage(updatedItems));
    }
  };

  const openImageElement = (el: Element): boolean => {
    let rawSrc = "";
    if (el.tagName.toLowerCase() === "img") {
      const imgEl = el as HTMLImageElement;
      rawSrc = imgEl.currentSrc || imgEl.getAttribute("src") || "";
    } else {
      rawSrc =
        el.getAttribute("href") ||
        el.getAttribute("xlink:href") ||
        (el as any).href?.baseVal ||
        "";
    }
    if (!rawSrc) return false;

    if (rawSrc.startsWith("data:")) {
      const blobUrl = dataUrlToBlobUrl(rawSrc);
      if (blobUrl) {
        handleOpenPhoto(blobUrl);
        return true;
      }
      return false;
    }

    if (
      rawSrc.startsWith("blob:") ||
      rawSrc.startsWith("http://") ||
      rawSrc.startsWith("https://")
    ) {
      handleOpenPhoto(rawSrc);
      return true;
    }

    const activeBook = book;
    if (activeBook?.archive && typeof activeBook.archive.createUrl === "function") {
      try {
        const resolved = activeBook.path?.resolve
          ? activeBook.path.resolve(rawSrc)
          : rawSrc;
        void activeBook.archive
          .createUrl(resolved, { base64: false })
          .then((url: string) => {
            if (url) handleOpenPhoto(url);
          })
          .catch(() => { });
        return true;
      } catch {
        return false;
      }
    }

    return false;
  };
  const openImageElementRef = useRef(openImageElement);
  openImageElementRef.current = openImageElement;

  const resetChapterOverscroll = () => {
    const s = chapterOverscrollRef.current;
    if (s.wheelIdleTimer) {
      clearTimeout(s.wheelIdleTimer);
      s.wheelIdleTimer = null;
    }
    if (s.clearAnimTimer) {
      clearTimeout(s.clearAnimTimer);
      s.clearAnimTimer = null;
    }
    s.direction = null;
    s.amount = 0;
    s.touchReadyToTrigger = false;
    setChapterOverscroll(null);
  };
  const resetChapterOverscrollRef = useRef(resetChapterOverscroll);
  resetChapterOverscrollRef.current = resetChapterOverscroll;

  const getActiveViewerIframe = (): HTMLIFrameElement | null => {
    const candidate = activeContentsRef.current?.window
      ?.frameElement as HTMLIFrameElement | null | undefined;
    if (
      candidate &&
      candidate.isConnected &&
      viewerRef.current?.contains(candidate)
    ) {
      return candidate;
    }
    return viewerRef.current?.querySelector("iframe") ?? null;
  };

  const isEpubContainerVerticallyScrollable = (
    epubContainer: HTMLElement | null,
  ): epubContainer is HTMLElement => {
    if (!epubContainer || epubContainer.clientHeight <= 0) return false;
    const overflowY = getComputedStyle(epubContainer).overflowY;
    if (
      overflowY !== "auto" &&
      overflowY !== "scroll" &&
      overflowY !== "overlay"
    ) {
      return false;
    }
    return epubContainer.scrollHeight > epubContainer.clientHeight + 3;
  };

  const isIframeDocVerticallyScrollable = (
    iframe: HTMLIFrameElement | null,
    docWin: Window | null | undefined,
    doc: Document | null | undefined,
    docEl: HTMLElement | null | undefined,
  ): boolean => {
    if (!iframe || !docWin || !docEl || docEl.clientHeight <= 0) return false;
    const scrollingAttr = (
      iframe.getAttribute("scrolling") || ""
    ).toLowerCase();
    if (scrollingAttr === "no") return false;

    const docElOverflowY = docWin.getComputedStyle(docEl).overflowY;
    if (docElOverflowY === "hidden" || docElOverflowY === "clip") {
      return false;
    }
    if ((docElOverflowY === "visible" || !docElOverflowY) && doc?.body) {
      const bodyOverflowY = docWin.getComputedStyle(doc.body).overflowY;
      if (bodyOverflowY === "hidden" || bodyOverflowY === "clip") {
        return false;
      }
    }

    return docEl.scrollHeight > docEl.clientHeight + 3;
  };

  const applyVerticalScrollDelta = (doc: Document, dy: number) => {
    const epubContainer = viewerRef.current?.querySelector(
      ".epub-container",
    ) as HTMLElement | null;

    if (isEpubContainerVerticallyScrollable(epubContainer)) {
      const prevTop = epubContainer.scrollTop;
      const maxTop = epubContainer.scrollHeight - epubContainer.clientHeight;
      const nextTop = Math.max(0, Math.min(maxTop, prevTop + dy));
      epubContainer.scrollTop = nextTop;
      const actualTop = epubContainer.scrollTop;
      return {
        scrolled: actualTop - prevTop,
        remaining: dy - (actualTop - prevTop),
        isAtTop: actualTop <= 3,
        isAtBottom: actualTop >= maxTop - 3,
      };
    }

    const iframe =
      (doc.defaultView?.frameElement as HTMLIFrameElement | null) ??
      getActiveViewerIframe();
    const docWin = doc.defaultView ?? null;
    const docEl = doc.documentElement as HTMLElement | null;

    if (
      docWin &&
      docEl &&
      isIframeDocVerticallyScrollable(iframe, docWin, doc, docEl)
    ) {
      const prevTop = docWin.scrollY ?? docEl.scrollTop ?? 0;
      const maxTop = docEl.scrollHeight - docEl.clientHeight;
      const nextTop = Math.max(0, Math.min(maxTop, prevTop + dy));
      docWin.scrollTo(docWin.scrollX ?? docEl.scrollLeft ?? 0, nextTop);
      const actualTop = docWin.scrollY ?? docEl.scrollTop ?? 0;
      return {
        scrolled: actualTop - prevTop,
        remaining: dy - (actualTop - prevTop),
        isAtTop: actualTop <= 3,
        isAtBottom: actualTop >= maxTop - 3,
      };
    }

    return {
      scrolled: 0,
      remaining: dy,
      isAtTop: true,
      isAtBottom: true,
    };
  };

  const lockScrollForHeldImage = (
    doc: Document,
    imgTarget: HTMLElement,
  ): HeldImageScrollLock => {
    const targets: HeldImageScrollLock["targets"] = [];
    const seen = new Set<HTMLElement>();

    const lockEl = (
      el: HTMLElement | null | undefined,
      lockOverflowY: boolean,
    ) => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      targets.push({
        el,
        prevOverflowY: el.style.overflowY,
        prevTouchAction: el.style.touchAction,
        prevOverscrollBehaviorY: el.style.overscrollBehaviorY,
        scrollTop: el.scrollTop,
        scrollLeft: el.scrollLeft,
      });
      if (lockOverflowY) {
        el.style.overflowY = "hidden";
      }
      el.style.touchAction = "none";
      el.style.overscrollBehaviorY = "none";
    };

    const epubContainer = viewerRef.current?.querySelector(
      ".epub-container",
    ) as HTMLElement | null;
    if (isEpubContainerVerticallyScrollable(epubContainer)) {
      lockEl(epubContainer, true);
    }

    const iframe =
      (doc.defaultView?.frameElement as HTMLIFrameElement | null) ??
      getActiveViewerIframe();
    const docWin = doc.defaultView ?? null;
    const docEl = doc.documentElement as HTMLElement | null;
    const iframeScrollable = isIframeDocVerticallyScrollable(
      iframe,
      docWin,
      doc,
      docEl,
    );
    const docScrollX = docWin?.scrollX ?? docEl?.scrollLeft ?? 0;
    const docScrollY = docWin?.scrollY ?? docEl?.scrollTop ?? 0;

    if (docEl) {
      lockEl(docEl, iframeScrollable);
    }
    if (doc.body) {
      lockEl(doc.body, false);
    }
    lockEl(imgTarget, false);

    return {
      targets,
      docWin,
      docScrollX,
      docScrollY,
    };
  };

  const getActiveScrollInfo = () => {
    const epubContainer = viewerRef.current?.querySelector(
      ".epub-container",
    ) as HTMLElement | null;
    const iframe = getActiveViewerIframe();
    const doc = iframe?.contentDocument;
    const docWin = iframe?.contentWindow;
    const docEl = doc?.documentElement;

    if (isEpubContainerVerticallyScrollable(epubContainer)) {
      const maxTop = epubContainer.scrollHeight - epubContainer.clientHeight;
      const scrollTop = epubContainer.scrollTop;
      return {
        scrollTop,
        maxTop,
        isAtTop: scrollTop <= 3,
        isAtBottom: scrollTop >= maxTop - 3,
      };
    }

    if (
      docWin &&
      docEl &&
      isIframeDocVerticallyScrollable(iframe, docWin, doc, docEl)
    ) {
      const maxTop = docEl.scrollHeight - docEl.clientHeight;
      const scrollTop = docWin.scrollY ?? docEl.scrollTop ?? 0;
      return {
        scrollTop,
        maxTop,
        isAtTop: scrollTop <= 3,
        isAtBottom: scrollTop >= maxTop - 3,
      };
    }

    return {
      scrollTop: 0,
      maxTop: 0,
      isAtTop: true,
      isAtBottom: true,
    };
  };

  const getChapterNavAvailability = () => {
    const activeRendition = activeRenditionRef.current;
    if (!activeRendition || !book?.spine) {
      return { hasPrev: false, hasNext: false };
    }
    try {
      const loc = activeRendition.currentLocation?.() as any;
      const cfi = loc?.start?.cfi;
      const href = loc?.start?.href;
      const section =
        (cfi ? book.spine.get(cfi) : null) ||
        (href ? book.spine.get(href) : null) ||
        (typeof loc?.start?.index === "number"
          ? book.spine.get(loc.start.index)
          : null);
      if (!section) return { hasPrev: false, hasNext: false };
      const hasPrev =
        typeof section.prev === "function"
          ? Boolean(section.prev())
          : (section.index ?? 0) > 0;
      const hasNext =
        typeof section.next === "function"
          ? Boolean(section.next())
          : (section.index ?? 0) < (book.spine.spineItems?.length ?? 1) - 1;
      return { hasPrev, hasNext };
    } catch {
      return { hasPrev: false, hasNext: false };
    }
  };

  const triggerChapterFromOverscroll = (dir: "prev" | "next") => {
    const s = chapterOverscrollRef.current;
    if (s.wheelIdleTimer) {
      clearTimeout(s.wheelIdleTimer);
      s.wheelIdleTimer = null;
    }
    if (s.clearAnimTimer) {
      clearTimeout(s.clearAnimTimer);
      s.clearAnimTimer = null;
    }
    s.cooldownUntil = Date.now() + 900;
    s.direction = null;
    s.amount = 0;
    s.touchReadyToTrigger = false;
    s.wasAtTop = false;
    s.wasAtBottom = false;

    setChapterOverscroll({ direction: dir, progress: 1 });
    s.clearAnimTimer = setTimeout(() => {
      s.clearAnimTimer = null;
      setChapterOverscroll(null);
    }, 220);

    clearPendingBarToggleTimer();
    scrollAnimTargetRef.current = null;
    if (ttsBarOpenRef.current) {
      pauseReadAloudRef.current(true);
    }
    hasUserInputRef.current = true;
    const activeRendition = activeRenditionRef.current;
    if (dir === "next") {
      activeRendition?.next?.();
    } else {
      activeRendition?.prev?.();
    }
  };

  const handleBoundaryWheel = (e: WheelEvent) => {
    if (
      showSearchRef.current ||
      showSidebarRef.current ||
      noteModalRef.current ||
      showKeybindsRef.current ||
      pendingHighlight.current ||
      deleteMenuRef.current
    ) {
      return;
    }

    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 32;
    else if (e.deltaMode === 2) dy *= 400;

    if (
      !Number.isFinite(dy) ||
      Math.abs(dy) < 0.5 ||
      Math.abs(e.deltaX) > Math.abs(dy) * 1.5
    ) {
      return;
    }

    const s = chapterOverscrollRef.current;
    const now = Date.now();
    if (now < s.cooldownUntil) {
      return;
    }

    const scrollInfo = getActiveScrollInfo();
    if (scrollInfo.isAtTop) {
      if (!s.wasAtTop) {
        s.wasAtTop = true;
        s.reachedTopAt = now;
      }
    } else {
      s.wasAtTop = false;
    }

    if (scrollInfo.isAtBottom) {
      if (!s.wasAtBottom) {
        s.wasAtBottom = true;
        s.reachedBottomAt = now;
      }
    } else {
      s.wasAtBottom = false;
    }

    if (dy > 0) {
      if (s.direction === "prev") {
        s.amount = Math.max(0, s.amount - dy);
        if (s.amount <= 0) {
          resetChapterOverscroll();
        } else {
          setChapterOverscroll({
            direction: "prev",
            progress: Math.min(1, s.amount / WHEEL_OVERSCROLL_THRESHOLD),
          });
        }
        return;
      }

      if (!scrollInfo.isAtBottom) {
        if (s.direction === "next") resetChapterOverscroll();
        return;
      }
      if (
        scrollInfo.maxTop > 2 &&
        now - s.reachedBottomAt < WHEEL_BOUNDARY_SETTLE_MS
      ) {
        return;
      }
      if (!getChapterNavAvailability().hasNext) {
        return;
      }

      s.direction = "next";
      s.amount += Math.min(dy, 140);
      const progress = Math.min(1, s.amount / WHEEL_OVERSCROLL_THRESHOLD);

      if (s.wheelIdleTimer) clearTimeout(s.wheelIdleTimer);
      s.wheelIdleTimer = setTimeout(() => {
        s.wheelIdleTimer = null;
        resetChapterOverscroll();
      }, 420);

      if (progress >= 1) {
        triggerChapterFromOverscroll("next");
      } else {
        setChapterOverscroll({ direction: "next", progress });
      }
      return;
    }

    // dy < 0 (scrolling up)
    const pullUp = -dy;
    if (s.direction === "next") {
      s.amount = Math.max(0, s.amount - pullUp);
      if (s.amount <= 0) {
        resetChapterOverscroll();
      } else {
        setChapterOverscroll({
          direction: "next",
          progress: Math.min(1, s.amount / WHEEL_OVERSCROLL_THRESHOLD),
        });
      }
      return;
    }

    if (!scrollInfo.isAtTop) {
      if (s.direction === "prev") resetChapterOverscroll();
      return;
    }
    if (
      scrollInfo.maxTop > 2 &&
      now - s.reachedTopAt < WHEEL_BOUNDARY_SETTLE_MS
    ) {
      return;
    }
    if (!getChapterNavAvailability().hasPrev) {
      return;
    }

    s.direction = "prev";
    s.amount += Math.min(pullUp, 140);
    const progress = Math.min(1, s.amount / WHEEL_OVERSCROLL_THRESHOLD);

    if (s.wheelIdleTimer) clearTimeout(s.wheelIdleTimer);
    s.wheelIdleTimer = setTimeout(() => {
      s.wheelIdleTimer = null;
      resetChapterOverscroll();
    }, 420);

    if (progress >= 1) {
      triggerChapterFromOverscroll("prev");
    } else {
      setChapterOverscroll({ direction: "prev", progress });
    }
  };
  const handleBoundaryWheelRef = useRef(handleBoundaryWheel);
  handleBoundaryWheelRef.current = handleBoundaryWheel;

  const handleBoundaryTouchStart = (e: TouchEvent) => {
    const s = chapterOverscrollRef.current;
    if (
      heldImageRef.current?.ready ||
      e.touches.length !== 1 ||
      showSearchRef.current ||
      showSidebarRef.current ||
      noteModalRef.current ||
      showKeybindsRef.current ||
      pendingHighlight.current ||
      deleteMenuRef.current ||
      Date.now() < s.cooldownUntil
    ) {
      s.touchActive = false;
      return;
    }

    const scrollInfo = getActiveScrollInfo();
    s.touchActive = true;
    s.touchReadyToTrigger = false;
    s.touchLastY = e.touches[0].screenY;
    s.touchPrevAtTop = scrollInfo.isAtTop;
    s.touchPrevAtBottom = scrollInfo.isAtBottom;
  };
  const handleBoundaryTouchStartRef = useRef(handleBoundaryTouchStart);
  handleBoundaryTouchStartRef.current = handleBoundaryTouchStart;

  const handleBoundaryTouchMove = (e: TouchEvent, doc?: Document | null) => {
    const s = chapterOverscrollRef.current;
    if (heldImageRef.current?.ready) {
      s.touchActive = false;
      resetChapterOverscroll();
      return;
    }
    if (!s.touchActive || e.touches.length !== 1) return;
    if (Date.now() < s.cooldownUntil) return;

    if (doc && !doc.defaultView?.getSelection()?.isCollapsed) {
      s.touchActive = false;
      resetChapterOverscroll();
      return;
    }

    const currY = e.touches[0].screenY;
    const dy = s.touchLastY - currY; // > 0 means scrolling down
    s.touchLastY = currY;
    if (Math.abs(dy) < 0.5) return;

    const scrollInfo = getActiveScrollInfo();

    if (dy > 0) {
      if (s.direction === "prev") {
        s.amount = Math.max(0, s.amount - dy);
        const progress = Math.min(1, s.amount / TOUCH_OVERSCROLL_THRESHOLD);
        s.touchReadyToTrigger = progress >= 1;
        if (s.amount <= 0) {
          resetChapterOverscroll();
        } else {
          setChapterOverscroll({ direction: "prev", progress });
        }
      } else if (scrollInfo.isAtBottom && s.touchPrevAtBottom) {
        if (getChapterNavAvailability().hasNext) {
          s.direction = "next";
          s.amount = Math.min(TOUCH_OVERSCROLL_THRESHOLD * 1.35, s.amount + dy);
          const progress = Math.min(1, s.amount / TOUCH_OVERSCROLL_THRESHOLD);
          const wasReady = s.touchReadyToTrigger;
          s.touchReadyToTrigger = progress >= 1;
          if (!wasReady && s.touchReadyToTrigger) {
            try {
              navigator.vibrate?.(12);
            } catch {
              // Ignore if vibrate not supported
            }
          }
          setChapterOverscroll({ direction: "next", progress });
        }
      } else if (s.direction === "next" && !scrollInfo.isAtBottom) {
        resetChapterOverscroll();
      }
    } else {
      const pullDown = -dy;
      if (s.direction === "next") {
        s.amount = Math.max(0, s.amount - pullDown);
        const progress = Math.min(1, s.amount / TOUCH_OVERSCROLL_THRESHOLD);
        s.touchReadyToTrigger = progress >= 1;
        if (s.amount <= 0) {
          resetChapterOverscroll();
        } else {
          setChapterOverscroll({ direction: "next", progress });
        }
      } else if (scrollInfo.isAtTop && s.touchPrevAtTop) {
        if (getChapterNavAvailability().hasPrev) {
          s.direction = "prev";
          s.amount = Math.min(
            TOUCH_OVERSCROLL_THRESHOLD * 1.35,
            s.amount + pullDown,
          );
          const progress = Math.min(1, s.amount / TOUCH_OVERSCROLL_THRESHOLD);
          const wasReady = s.touchReadyToTrigger;
          s.touchReadyToTrigger = progress >= 1;
          if (!wasReady && s.touchReadyToTrigger) {
            try {
              navigator.vibrate?.(12);
            } catch {
              // Ignore if vibrate not supported
            }
          }
          setChapterOverscroll({ direction: "prev", progress });
        }
      } else if (s.direction === "prev" && !scrollInfo.isAtTop) {
        resetChapterOverscroll();
      }
    }

    s.touchPrevAtTop = scrollInfo.isAtTop;
    s.touchPrevAtBottom = scrollInfo.isAtBottom;
  };
  const handleBoundaryTouchMoveRef = useRef(handleBoundaryTouchMove);
  handleBoundaryTouchMoveRef.current = handleBoundaryTouchMove;

  const handleBoundaryTouchEnd = (cancelled = false) => {
    const s = chapterOverscrollRef.current;
    s.touchActive = false;
    if (!cancelled && s.touchReadyToTrigger && s.direction) {
      triggerChapterFromOverscroll(s.direction);
    } else {
      resetChapterOverscroll();
    }
  };
  const handleBoundaryTouchEndRef = useRef(handleBoundaryTouchEnd);
  handleBoundaryTouchEndRef.current = handleBoundaryTouchEnd;

  const handleSurfaceClick = (params: {
    clientX: number;
    clientY: number;
    viewerRelativeX: number;
    detail: number;
    button: number;
    target: EventTarget | null;
    clickDoc: Document | null;
    isTouch: boolean;
  }) => {
    if (highlightClickClaimedRef.current) {
      return;
    }
    if (Date.now() < suppressImageTapUntilRef.current) {
      return;
    }

    if (
      ttsBarOpenRef.current &&
      !ttsIsPlayingRef.current &&
      !ttsAudioUnlockedRef.current &&
      !pendingHighlight.current
    ) {
      unlockTtsAudioRef.current();
    }

    setTimeout(() => {
      if (
        isClosingRef.current ||
        highlightClickClaimedRef.current ||
        Date.now() < suppressImageTapUntilRef.current
      ) {
        return;
      }

      if (params.clickDoc) {
        const iframeWindow = params.clickDoc.defaultView;
        if (iframeWindow?.getSelection()?.toString().trim()) {
          clearPendingBarToggleTimer();
          return;
        }
        iframeWindow?.getSelection()?.removeAllRanges();
        (iframeWindow?.document?.activeElement as HTMLElement | null)?.blur?.();
      } else if (lastTapDocRef.current) {
        const lastDoc = lastTapDocRef.current;
        lastDoc.defaultView?.getSelection()?.removeAllRanges();
        (lastDoc.activeElement as HTMLElement | null)?.blur?.();
      }

      if (pendingHighlight.current || dismissedSelectionOnPointerRef.current) {
        clearPendingBarToggleTimer();
        clearPointerSelectionDismissTimer();
        dismissedSelectionOnPointerRef.current = false;
        closeContextUIRef.current();
        return;
      }

      const hadDeleteMenu = Boolean(deleteMenuRef.current);
      const hadFontMenu = Boolean(showFontMenuRef.current);

      setDeleteMenu(null);
      setContextCardAnchor(null);
      setShowFontMenu(false);

      if (hadDeleteMenu) {
        clearPendingBarToggleTimer();
        return;
      }

      const rawTarget = params.target as Node | null;
      const targetEl =
        rawTarget?.nodeType === 1
          ? (rawTarget as Element)
          : rawTarget?.parentElement;
      const isLinkClick = Boolean(targetEl?.closest?.("a[href]"));
      if (isLinkClick) {
        clearPendingBarToggleTimer();
        return;
      }

      const viewerWidth = viewerRef.current
        ? viewerRef.current.clientWidth
        : window.innerWidth;
      const clickX = Math.max(0, Math.min(viewerWidth, params.viewerRelativeX));

      if (clickX < viewerWidth * 0.01) {
        clearPendingBarToggleTimer();
        if (ttsBarOpenRef.current) {
          pauseReadAloudRef.current(true);
        }
        hasUserInputRef.current = true;
        scrollAnimTargetRef.current = null;
        activeRenditionRef.current?.prev?.();
        return;
      }

      if (clickX > viewerWidth * 0.99) {
        clearPendingBarToggleTimer();
        if (ttsBarOpenRef.current) {
          pauseReadAloudRef.current(true);
        }
        hasUserInputRef.current = true;
        scrollAnimTargetRef.current = null;
        activeRenditionRef.current?.next?.();
        return;
      }

      if (ttsBarOpenRef.current && !hadFontMenu && params.clickDoc) {
        const g = highlightGestureRef.current;
        const touchJustEnded =
          g.activeTouch || Date.now() - g.lastTouchEndAt < 1000;
        const scrollNow = getScrollOffsets(params.clickDoc);
        const scrollChangedSinceTouch =
          touchJustEnded &&
          (Math.abs(scrollNow.top - g.startScrollTop) > 2 ||
            Math.abs(scrollNow.left - g.startScrollLeft) > 2);
        const isHoldOrScroll = touchJustEnded
          ? g.movedOrScrolled ||
          scrollChangedSinceTouch ||
          g.lastTouchHoldMs > 320
          : g.pointerMoved || g.lastMouseHoldMs > 320;
        const isPrimaryButton =
          typeof params.button !== "number" || params.button === 0;
        const recentlySelected = Date.now() - lastSelectedAtRef.current < 400;

        if (
          isPrimaryButton &&
          !isHoldOrScroll &&
          !recentlySelected &&
          typeof params.clientX === "number" &&
          typeof params.clientY === "number"
        ) {
          if (
            jumpToSentenceAtPointRef.current(
              params.clickDoc,
              params.clientX,
              params.clientY,
            )
          ) {
            clearPendingBarToggleTimer();
            return;
          }
        }
      }

      if (!params.isTouch && params.detail >= 2) {
        clearPendingBarToggleTimer();
        return;
      }

      if (params.isTouch) {
        clearPendingBarToggleTimer();
        setShowHeaderFooter((prev) => !prev);
        return;
      }

      // Mouse on PC: wait briefly so double-clicking a word or image does not toggle bars on click 1
      clearPendingBarToggleTimer();
      pendingBarToggleTimerRef.current = setTimeout(() => {
        pendingBarToggleTimerRef.current = null;
        if (
          isClosingRef.current ||
          highlightClickClaimedRef.current ||
          Date.now() < suppressImageTapUntilRef.current ||
          Date.now() - lastImageDblOpenedAtRef.current < 400 ||
          Date.now() - lastSelectedAtRef.current < 400 ||
          pendingHighlight.current ||
          deleteMenuRef.current ||
          isMouseDownRef.current
        ) {
          return;
        }
        const activeDoc = params.clickDoc || lastTapDocRef.current;
        const selText =
          activeDoc?.defaultView?.getSelection()?.toString().trim() || "";
        if (selText) {
          return;
        }
        setShowHeaderFooter((prev) => !prev);
      }, MOUSE_DBLCLICK_GUARD_MS);
    }, 0);
  };
  const handleSurfaceClickRef = useRef(handleSurfaceClick);
  handleSurfaceClickRef.current = handleSurfaceClick;

  // Initialize book & rendition
  useEffect(() => {
    if (!viewerRef.current || !bookData.data) return;

    readingAnchorRef.current = null;
    accumulatedActiveMsRef.current = 0;
    visibleSinceRef.current =
      document.visibilityState === "visible" ? Date.now() : null;
    skipNextReadingTrackRef.current = false;
    hasUserMovedRef.current = false;
    restoreIgnoreCfiRef.current = null;
    isClosingRef.current = false;
    latestRelocationIdRef.current = 0;
    hasCompletedInitialDisplayRef.current = false;
    hasInitialSavedProgressRef.current = false;
    hasUserInputRef.current = false;
    lastKnownCfiRef.current = null;
    isApplyingSyncProgressRef.current = false;
    renderedHighlightColorsRef.current = new Map();
    highlightsByCfiRef.current = new Map();
    pendingHighlightSaveRef.current = new Map();
    scrollAnimTargetRef.current = null;
    ttsBookTitleRef.current = "";
    if (
      pendingSyncUpdateRef.current &&
      pendingSyncUpdateRef.current.bookId !== bookData.id
    ) {
      pendingSyncUpdateRef.current = null;
    }
    highlightGestureRef.current = {
      activeTouch: false,
      startX: 0,
      startY: 0,
      startScrollTop: 0,
      startScrollLeft: 0,
      movedOrScrolled: false,
      pointerStartX: 0,
      pointerStartY: 0,
      pointerMoved: false,
      lastTouchEndAt: 0,
      touchStartAt: 0,
      lastTouchHoldMs: 0,
      mouseDownAt: 0,
      lastMouseHoldMs: 0,
    };
    viewerGestureRef.current = {
      activeTouch: false,
      startX: 0,
      startY: 0,
      touchMoved: false,
      lastTouchEndAt: 0,
      pointerStartX: 0,
      pointerStartY: 0,
      pointerMoved: false,
    };
    highlightClickClaimedRef.current = false;
    lastTapDocRef.current = null;
    lastSelectedAtRef.current = 0;
    isMouseDownRef.current = false;
    isTouchSelectingRef.current = false;
    activeContentsRef.current = null;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;
    lastSelectionChangeAtRef.current = 0;
    suppressImageTapUntilRef.current = 0;
    lastImageDblOpenedAtRef.current = 0;
    dismissedSelectionOnPointerRef.current = false;
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    clearPendingBarToggleTimer();
    stopImageScrollMomentum();
    imageJsScrollRef.current = {
      active: false,
      touchId: null,
      lastScreenY: 0,
      samples: [],
      momentumRafId: null,
      boundaryStarted: false,
    };
    clearHeldImage();
    resetChapterOverscrollRef.current();

    let isDestroyed = false;

    localforage
      .getItem<HighlightItem[]>(`highlights-${bookData.id}`)
      .then((saved) => {
        if (isDestroyed || !Array.isArray(saved)) return;
        const map = new Map<string, HighlightItem>();
        for (const h of saved) {
          map.set(h.cfi, h);
        }
        highlightsByCfiRef.current = map;
      })
      .catch(() => { });

    const viewerEl = viewerRef.current;

    const getViewerViewportHeight = () => {
      const h = viewerEl.clientHeight;
      return h > 0 ? h : window.innerHeight || 800;
    };

    const handleViewerScroll = () => {
      const held = heldImageRef.current;
      if (held?.ready) {
        if (held.scrollLock) {
          for (const entry of held.scrollLock.targets) {
            if (Math.abs(entry.el.scrollTop - entry.scrollTop) > 1) {
              entry.el.scrollTop = entry.scrollTop;
            }
            if (Math.abs(entry.el.scrollLeft - entry.scrollLeft) > 1) {
              entry.el.scrollLeft = entry.scrollLeft;
            }
          }
        }
        return;
      }
      if (held || imageJsScrollRef.current.active) {
        return;
      }
      if (highlightGestureRef.current.activeTouch) {
        highlightGestureRef.current.movedOrScrolled = true;
      }
      if (viewerGestureRef.current.activeTouch) {
        viewerGestureRef.current.touchMoved = true;
      }
    };
    const handleViewerWheel = (e: WheelEvent) => {
      stopImageScrollMomentum();
      scrollAnimTargetRef.current = null;
      if (hasCompletedInitialDisplayRef.current) {
        hasUserInputRef.current = true;
      }
      handleBoundaryWheelRef.current(e);
    };
    const handleViewerMouseDown = (e: MouseEvent) => {
      stopImageScrollMomentum();
      scrollAnimTargetRef.current = null;
      clearPendingBarToggleTimer();
      const v = viewerGestureRef.current;
      v.pointerStartX = e.screenX;
      v.pointerStartY = e.screenY;
      v.pointerMoved = false;
      if (
        !(e.target instanceof Element && e.target.closest("iframe")) &&
        e.button === 0
      ) {
        const g = highlightGestureRef.current;
        const isTouchEmulated =
          g.activeTouch ||
          v.activeTouch ||
          Date.now() - Math.max(g.lastTouchEndAt, v.lastTouchEndAt) <= 600;
        if (!isTouchEmulated) {
          const activeDoc = lastTapDocRef.current;
          const currentSelText =
            activeDoc?.defaultView?.getSelection()?.toString().trim() || "";
          if (pendingHighlight.current || currentSelText) {
            clearPointerSelectionDismissTimer();
            dismissedSelectionOnPointerRef.current = true;
            isMouseDownRef.current = true;
          }
        }
      }
      if (!hasCompletedInitialDisplayRef.current) return;
      const epubContainer = viewerEl.querySelector(".epub-container");
      if (e.target === epubContainer || e.button === 1) {
        hasUserInputRef.current = true;
      }
    };
    const handleViewerMouseMove = (e: MouseEvent) => {
      if (!e.buttons) return;
      const v = viewerGestureRef.current;
      if (
        Math.hypot(e.screenX - v.pointerStartX, e.screenY - v.pointerStartY) > 6
      ) {
        v.pointerMoved = true;
      }
    };
    const handleViewerTouchStart = (e: TouchEvent) => {
      stopImageScrollMomentum();
      scrollAnimTargetRef.current = null;
      if (heldImageRef.current?.ready && e.touches.length > 1) {
        if (e.cancelable) {
          e.preventDefault();
        }
        return;
      }
      const v = viewerGestureRef.current;
      const t = e.touches?.[0];
      if (e.touches.length > 1) {
        v.touchMoved = true;
        handleBoundaryTouchStartRef.current(e);
        return;
      }
      v.activeTouch = true;
      v.startX = t ? t.screenX : 0;
      v.startY = t ? t.screenY : 0;
      v.touchMoved = false;
      handleBoundaryTouchStartRef.current(e);
    };
    const handleViewerTouchMove = (e: TouchEvent) => {
      if (heldImageRef.current?.ready) {
        if (e.cancelable) {
          e.preventDefault();
        }
        return;
      }
      const v = viewerGestureRef.current;
      const t = e.touches?.[0] || e.changedTouches?.[0];
      if (
        t &&
        v.activeTouch &&
        Math.hypot(t.screenX - v.startX, t.screenY - v.startY) > 6
      ) {
        v.touchMoved = true;
        if (hasCompletedInitialDisplayRef.current) {
          hasUserInputRef.current = true;
        }
      }
      handleBoundaryTouchMoveRef.current(e, null);
    };
    const handleViewerTouchEnd = (e: TouchEvent) => {
      const v = viewerGestureRef.current;
      const isHeldImageReady = Boolean(heldImageRef.current?.ready);
      const t = e.changedTouches?.[0];
      if (
        !isHeldImageReady &&
        v.activeTouch &&
        t &&
        Math.hypot(t.screenX - v.startX, t.screenY - v.startY) > 10
      ) {
        v.touchMoved = true;
      }
      if (e.touches.length === 0) {
        v.activeTouch = false;
        v.lastTouchEndAt = Date.now();
        handleBoundaryTouchEndRef.current(isHeldImageReady);
      }
    };
    const handleViewerTouchCancel = () => {
      const v = viewerGestureRef.current;
      v.activeTouch = false;
      v.touchMoved = true;
      v.lastTouchEndAt = Date.now();
      handleBoundaryTouchEndRef.current(true);
    };
    const handleViewerClick = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest("iframe")) {
        return;
      }
      if (e.button !== 0) return;

      const v = viewerGestureRef.current;
      const touchJustEnded =
        v.activeTouch || Date.now() - v.lastTouchEndAt < 1000;

      if ((touchJustEnded && v.touchMoved) || (!touchJustEnded && v.pointerMoved)) {
        return;
      }

      const viewerRect = viewerEl.getBoundingClientRect();
      handleSurfaceClickRef.current({
        clientX: e.clientX,
        clientY: e.clientY,
        viewerRelativeX: e.clientX - viewerRect.left,
        detail: typeof e.detail === "number" ? e.detail : 1,
        button: e.button,
        target: e.target,
        clickDoc: null,
        isTouch: touchJustEnded,
      });
    };
    const handleViewerDblClick = () => {
      clearPendingBarToggleTimer();
    };

    viewerEl.addEventListener("scroll", handleViewerScroll, {
      capture: true,
      passive: true,
    });
    viewerEl.addEventListener("wheel", handleViewerWheel, {
      capture: true,
      passive: true,
    });
    viewerEl.addEventListener("mousedown", handleViewerMouseDown, true);
    viewerEl.addEventListener("mousemove", handleViewerMouseMove, true);
    viewerEl.addEventListener("touchstart", handleViewerTouchStart, {
      capture: true,
      passive: false,
    });
    viewerEl.addEventListener("touchmove", handleViewerTouchMove, {
      capture: true,
      passive: false,
    });
    viewerEl.addEventListener("touchend", handleViewerTouchEnd, {
      capture: true,
      passive: false,
    });
    viewerEl.addEventListener("touchcancel", handleViewerTouchCancel, {
      capture: true,
      passive: true,
    });
    viewerEl.addEventListener("click", handleViewerClick);
    viewerEl.addEventListener("dblclick", handleViewerDblClick);

    const handleHeldImageVisibility = () => {
      if (document.visibilityState === "hidden") {
        stopImageScrollMomentum();
        clearHeldImage();
      }
    };
    document.addEventListener("visibilitychange", handleHeldImageVisibility);

    const finishMouseUpGesture = (
      targetDoc: Document | null = lastTapDocRef.current,
      targetContents: any = activeContentsRef.current,
    ) => {
      const g = highlightGestureRef.current;
      if (g.mouseDownAt > 0) {
        g.lastMouseHoldMs = Date.now() - g.mouseDownAt;
        g.mouseDownAt = 0;
      }
      if (!isMouseDownRef.current) return;
      isMouseDownRef.current = false;
      const sel = targetDoc?.defaultView?.getSelection();
      const selText = sel && !sel.isCollapsed ? sel.toString().trim() : "";
      if (targetDoc && targetContents && sel && !sel.isCollapsed && selText) {
        dismissedSelectionOnPointerRef.current = false;
        clearPointerSelectionDismissTimer();
        scheduleSelectionCommit(targetDoc, targetContents);
        return;
      }
      if (pendingHighlight.current && !selectionEmptyTimerRef.current) {
        selectionEmptyTimerRef.current = setTimeout(() => {
          selectionEmptyTimerRef.current = null;
          const currentSel = targetDoc?.defaultView?.getSelection();
          const currentText =
            currentSel && !currentSel.isCollapsed
              ? currentSel.toString().trim()
              : "";
          if (!currentText && pendingHighlight.current) {
            pendingHighlight.current = null;
            setSelectionText("");
            setContextCardAnchor(null);
          }
        }, 50);
      }
      if (dismissedSelectionOnPointerRef.current) {
        clearPointerSelectionDismissTimer();
        pointerSelectionDismissTimerRef.current = setTimeout(() => {
          pointerSelectionDismissTimerRef.current = null;
          dismissedSelectionOnPointerRef.current = false;
        }, 120);
      }
    };

    const handleWindowMouseUp = () => {
      finishMouseUpGesture();
    };
    window.addEventListener("mouseup", handleWindowMouseUp, true);

    const newBook = ePub(bookData.data);
    setBook(newBook);
    const newRendition = newBook.renderTo(viewerRef.current, {
      width: "100%",
      height: "100%",
      flow: "scrolled",
    } as any);
    activeRenditionRef.current = newRendition;

    const syncMediaLayoutAcrossViews = () => {
      if (isDestroyed) return;
      const vh = getViewerViewportHeight();
      try {
        const rawContents = (newRendition as any).getContents?.();
        const allContents: any[] = Array.isArray(rawContents)
          ? rawContents
          : rawContents
            ? [rawContents]
            : [];
        allContents.forEach((contents: any) => {
          const doc = contents?.document;
          if (!doc) return;
          applyMediaFixToDocument(doc, vh);
          const currHeight = doc.documentElement?.scrollHeight ?? 0;
          const frameEl = doc.defaultView?.frameElement as HTMLElement | null;
          const frameHeight = frameEl?.clientHeight ?? 0;
          if (currHeight > 0 && Math.abs(currHeight - frameHeight) > 2) {
            try {
              contents?.expand?.();
            } catch {
              // Ignore if view was destroyed
            }
          }
        });
      } catch {
        // Ignore if rendition is tearing down
      }
    };

    const handleRenderedMedia = (_section?: unknown, viewOrContents?: any) => {
      const doc =
        viewOrContents?.document ?? viewOrContents?.contents?.document;
      if (doc) {
        applyMediaFixToDocument(doc, getViewerViewportHeight());
      }
      syncMediaLayoutAcrossViews();
      requestAnimationFrame(() => {
        syncMediaLayoutAcrossViews();
      });
    };

    const handleResizedMedia = () => {
      syncMediaLayoutAcrossViews();
      requestAnimationFrame(() => {
        syncMediaLayoutAcrossViews();
      });
    };

    newRendition.on("rendered", handleRenderedMedia);
    newRendition.on("resized", handleResizedMedia);

    let viewerResizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      viewerResizeObserver = new ResizeObserver(() => {
        syncMediaLayoutAcrossViews();
      });
      viewerResizeObserver.observe(viewerEl);
    }

    newBook.loaded.metadata
      .then((meta: any) => {
        if (!isDestroyed && meta?.title) {
          ttsBookTitleRef.current = String(meta.title);
        }
      })
      .catch(() => { });

    newRendition.hooks.content.register((contents: any) => {
      const doc = contents.document;
      const body = doc.body;
      activeContentsRef.current = contents;
      lastTapDocRef.current = doc;
      applyThemeToDocument(doc, themeRef.current);
      applyDefaultAlignmentToDocument(doc);

      let lastExpandedHeight = 0;
      let expandRafId: number | null = null;
      const scheduleMediaExpand = () => {
        if (isDestroyed || !doc.body) return;
        const win = doc.defaultView || window;
        if (expandRafId !== null) {
          win.cancelAnimationFrame(expandRafId);
        }
        expandRafId = win.requestAnimationFrame(() => {
          expandRafId = null;
          if (isDestroyed || !doc.body) return;
          applyMediaFixToDocument(doc, getViewerViewportHeight());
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

      applyMediaFixToDocument(doc, getViewerViewportHeight());
      scheduleMediaExpand();

      if (
        typeof contents?.addStylesheetRules === "function" &&
        !contents.__lytPatchedAddStylesheetRules
      ) {
        const origAddStylesheetRules =
          contents.addStylesheetRules.bind(contents);
        contents.__lytPatchedAddStylesheetRules = true;
        contents.addStylesheetRules = (...args: any[]) => {
          const result = origAddStylesheetRules(...args);
          if (stripEpubjsMediaConstraints(doc)) {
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
          applyMediaFixToDocument(doc, getViewerViewportHeight());
          scheduleMediaExpand();
        }
      };
      doc.addEventListener("load", handleMediaResourceLoad, true);

      let headObserver: MutationObserver | null = null;
      if (doc.head && typeof MutationObserver !== "undefined") {
        headObserver = new MutationObserver(() => {
          applyMediaFixToDocument(doc, getViewerViewportHeight());
          scheduleMediaExpand();
        });
        headObserver.observe(doc.head, { childList: true });
      }

      if (typeof contents?.on === "function") {
        contents.on("unload", () => {
          if (expandRafId !== null) {
            (doc.defaultView || window).cancelAnimationFrame(expandRafId);
            expandRafId = null;
          }
          doc.removeEventListener("load", handleMediaResourceLoad, true);
          headObserver?.disconnect();
          headObserver = null;
        });
      }

      if (body) {
        body.setAttribute("tabindex", "-1");
        body.setAttribute("contenteditable", "true");
        body.setAttribute("inputmode", "none");
        body.setAttribute("spellcheck", "false");
        body.setAttribute("data-reader-content", "true");
      }

      const preventDefault = (e: Event) => {
        e.preventDefault();
      };
      doc.addEventListener("beforeinput", preventDefault);
      doc.addEventListener("paste", preventDefault);
      doc.addEventListener("cut", preventDefault);
      doc.addEventListener("drop", preventDefault);
      doc.addEventListener("dragstart", preventDefault);
      doc.addEventListener("contextmenu", preventDefault);

      const recordTapCoords = (e: MouseEvent | TouchEvent) => {
        const touch =
          "touches" in e && e.touches?.length
            ? e.touches[0]
            : "changedTouches" in e && e.changedTouches?.length
              ? e.changedTouches[0]
              : null;
        const cx = touch ? touch.clientX : (e as MouseEvent).clientX;
        const cy = touch ? touch.clientY : (e as MouseEvent).clientY;
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
        const iframeRect =
          doc.defaultView?.frameElement?.getBoundingClientRect();
        lastTapViewportRef.current = {
          x: (iframeRect?.left ?? 0) + cx,
          y: (iframeRect?.top ?? 0) + cy,
        };
      };

      const handleTouchStart = (e: TouchEvent) => {
        stopImageScrollMomentum();
        scrollAnimTargetRef.current = null;
        clearPendingBarToggleTimer();

        if (heldImageRef.current?.ready && e.touches.length > 1) {
          if (e.cancelable) {
            e.preventDefault();
          }
          return;
        }

        clearHeldImage();
        imageJsScrollRef.current.active = false;
        imageJsScrollRef.current.touchId = null;
        imageJsScrollRef.current.boundaryStarted = false;
        imageJsScrollRef.current.samples = [];

        recordTapCoords(e);
        lastTapDocRef.current = doc;
        activeContentsRef.current = contents;
        isMouseDownRef.current = false;
        isTouchSelectingRef.current = true;
        clearSelectionCommitTimer();
        const g = highlightGestureRef.current;
        if (e.touches.length > 1) {
          g.movedOrScrolled = true;
          handleBoundaryTouchStartRef.current(e);
          return;
        }
        const t = e.touches[0];
        if (!t) return;
        const scroll = getScrollOffsets(doc);
        g.activeTouch = true;
        g.startX = t.screenX;
        g.startY = t.screenY;
        g.startScrollTop = scroll.top;
        g.startScrollLeft = scroll.left;
        g.movedOrScrolled = false;
        g.touchStartAt = Date.now();
        g.lastTouchHoldMs = 0;

        handleBoundaryTouchStartRef.current(e);

        const imgTarget = getImageTarget(e.target);
        if (
          imgTarget &&
          !showSearchRef.current &&
          !showSidebarRef.current &&
          !noteModalRef.current &&
          !showKeybindsRef.current
        ) {
          const touchId = t.identifier;
          let bodyEl: HTMLElement | null = null;
          let prevBodyContentEditable: string | null = null;
          if (doc.body && doc.body.hasAttribute("contenteditable")) {
            bodyEl = doc.body;
            prevBodyContentEditable = doc.body.getAttribute("contenteditable");
            doc.body.setAttribute("contenteditable", "false");
          }

          const prevTransition = imgTarget.style.transition;
          const prevTransform = imgTarget.style.transform;
          const prevOpacity = imgTarget.style.opacity;
          const timer = setTimeout(() => {
            const held = heldImageRef.current;
            if (
              !held ||
              held.el !== imgTarget ||
              !highlightGestureRef.current.activeTouch ||
              highlightGestureRef.current.movedOrScrolled ||
              imageJsScrollRef.current.active
            ) {
              return;
            }
            held.ready = true;
            held.scrollLock = lockScrollForHeldImage(doc, imgTarget);
            imgTarget.style.transition =
              "transform 140ms ease, opacity 140ms ease";
            imgTarget.style.transform = "scale(0.97)";
            imgTarget.style.opacity = "0.8";
            try {
              navigator.vibrate?.(12);
            } catch {
              // Ignore if vibrate not supported
            }
            doc.defaultView?.getSelection()?.removeAllRanges();
          }, IMAGE_HOLD_MS);

          heldImageRef.current = {
            el: imgTarget,
            touchId,
            prevTransition,
            prevTransform,
            prevOpacity,
            bodyEl,
            prevBodyContentEditable,
            ready: false,
            timer,
            scrollLock: null,
          };
        }
      };

      const handleTouchMove = (e: TouchEvent) => {
        const held = heldImageRef.current;
        if (held?.ready) {
          if (e.cancelable) {
            e.preventDefault();
          }
          return;
        }

        const jsScroll = imageJsScrollRef.current;
        if (jsScroll.active && jsScroll.touchId !== null) {
          const touch = Array.from(e.touches).find(
            (item) => item.identifier === jsScroll.touchId,
          );
          if (!touch) return;
          if (e.cancelable) {
            e.preventDefault();
          }
          const currY = touch.screenY;
          const dy = jsScroll.lastScreenY - currY;
          jsScroll.lastScreenY = currY;
          const now = Date.now();
          jsScroll.samples.push({ y: currY, t: now });
          if (jsScroll.samples.length > 8) {
            jsScroll.samples.shift();
          }

          if (Math.abs(dy) >= 0.5) {
            const res = applyVerticalScrollDelta(doc, dy);
            if (
              Math.abs(res.remaining) > 0.5 &&
              (res.isAtTop || res.isAtBottom)
            ) {
              if (!jsScroll.boundaryStarted) {
                jsScroll.boundaryStarted = true;
                chapterOverscrollRef.current.touchActive = true;
                chapterOverscrollRef.current.touchReadyToTrigger = false;
                chapterOverscrollRef.current.touchLastY = currY + dy;
                chapterOverscrollRef.current.touchPrevAtTop = res.isAtTop;
                chapterOverscrollRef.current.touchPrevAtBottom = res.isAtBottom;
              }
              handleBoundaryTouchMoveRef.current(e, doc);
            } else if (jsScroll.boundaryStarted) {
              jsScroll.boundaryStarted = false;
              chapterOverscrollRef.current.touchActive = false;
              resetChapterOverscrollRef.current();
            }
          }
          return;
        }

        const g = highlightGestureRef.current;
        if (g.activeTouch) {
          if (e.touches.length > 1) {
            g.movedOrScrolled = true;
            clearHeldImage();
          } else {
            const t =
              (held
                ? Array.from(e.touches).find(
                  (item) => item.identifier === held.touchId,
                )
                : null) ||
              e.touches[0] ||
              e.changedTouches?.[0];
            const moveSlop = held ? 16 : 10;
            const dist =
              t && Number.isFinite(t.screenX) && Number.isFinite(t.screenY)
                ? Math.hypot(t.screenX - g.startX, t.screenY - g.startY)
                : 0;
            if (dist > moveSlop) {
              g.movedOrScrolled = true;
              if (hasCompletedInitialDisplayRef.current) {
                hasUserInputRef.current = true;
              }
              if (held && t) {
                const absDx = Math.abs(t.screenX - g.startX);
                const absDy = Math.abs(t.screenY - g.startY);
                clearHeldImage();
                if (absDy >= absDx * 0.75) {
                  jsScroll.active = true;
                  jsScroll.touchId = t.identifier;
                  jsScroll.lastScreenY = t.screenY;
                  jsScroll.samples = [{ y: t.screenY, t: Date.now() }];
                  jsScroll.boundaryStarted = false;
                  const initialDy = g.startY - t.screenY;
                  if (e.cancelable) {
                    e.preventDefault();
                  }
                  const res = applyVerticalScrollDelta(doc, initialDy);
                  if (
                    Math.abs(res.remaining) > 0.5 &&
                    (res.isAtTop || res.isAtBottom)
                  ) {
                    jsScroll.boundaryStarted = true;
                    chapterOverscrollRef.current.touchActive = true;
                    chapterOverscrollRef.current.touchReadyToTrigger = false;
                    chapterOverscrollRef.current.touchLastY = t.screenY;
                    chapterOverscrollRef.current.touchPrevAtTop = res.isAtTop;
                    chapterOverscrollRef.current.touchPrevAtBottom =
                      res.isAtBottom;
                  }
                  return;
                }
              } else {
                clearHeldImage();
              }
            } else if (!held) {
              const scroll = getScrollOffsets(doc);
              if (
                Math.abs(scroll.top - g.startScrollTop) > 2 ||
                Math.abs(scroll.left - g.startScrollLeft) > 2
              ) {
                g.movedOrScrolled = true;
                if (hasCompletedInitialDisplayRef.current) {
                  hasUserInputRef.current = true;
                }
              }
            }
          }
        }
        handleBoundaryTouchMoveRef.current(e, doc);
      };

      const handleTouchEnd = (e: TouchEvent) => {
        const g = highlightGestureRef.current;
        const heldAtEnd = heldImageRef.current;
        const isHeldImageReady = Boolean(heldAtEnd?.ready);
        const heldTouchEnded =
          !heldAtEnd ||
          e.touches.length === 0 ||
          Array.from(e.changedTouches).some(
            (item) => item.identifier === heldAtEnd.touchId,
          );

        if (isHeldImageReady && !heldTouchEnded) {
          if (e.cancelable) {
            e.preventDefault();
          }
          return;
        }

        const jsScroll = imageJsScrollRef.current;
        if (jsScroll.active) {
          const jsScrollEnded =
            e.touches.length === 0 ||
            Array.from(e.changedTouches).some(
              (item) => item.identifier === jsScroll.touchId,
            );
          if (jsScrollEnded) {
            const now = Date.now();
            const recent = jsScroll.samples.filter((s) => now - s.t <= 110);
            if (recent.length >= 2 && !jsScroll.boundaryStarted) {
              const first = recent[0];
              const last = recent[recent.length - 1];
              const dt = last.t - first.t;
              if (dt >= 12) {
                let velocity = ((first.y - last.y) / dt) * 16;
                if (Math.abs(velocity) > 1.5) {
                  velocity = Math.max(-45, Math.min(45, velocity));
                  const step = () => {
                    if (
                      isDestroyed ||
                      isClosingRef.current ||
                      Math.abs(velocity) < 0.4
                    ) {
                      jsScroll.momentumRafId = null;
                      return;
                    }
                    const res = applyVerticalScrollDelta(doc, velocity);
                    if (Math.abs(res.scrolled) < 0.3) {
                      jsScroll.momentumRafId = null;
                      return;
                    }
                    velocity *= 0.94;
                    jsScroll.momentumRafId = requestAnimationFrame(step);
                  };
                  jsScroll.momentumRafId = requestAnimationFrame(step);
                }
              }
            }
            const hadBoundary = jsScroll.boundaryStarted;
            jsScroll.active = false;
            jsScroll.touchId = null;
            jsScroll.samples = [];
            jsScroll.boundaryStarted = false;
            g.activeTouch = false;
            g.lastTouchEndAt = now;
            g.touchStartAt = 0;
            suppressImageTapUntilRef.current = now + 400;
            if (e.cancelable) {
              e.preventDefault();
            }
            handleBoundaryTouchEndRef.current(!hadBoundary);
          }
          return;
        }

        if (!isHeldImageReady) {
          const t =
            (heldAtEnd
              ? Array.from(e.changedTouches).find(
                (item) => item.identifier === heldAtEnd.touchId,
              )
              : null) || e.changedTouches?.[0];
          const moveSlop = heldAtEnd ? 16 : 10;
          if (
            g.activeTouch &&
            t &&
            Number.isFinite(t.screenX) &&
            Number.isFinite(t.screenY) &&
            Math.hypot(t.screenX - g.startX, t.screenY - g.startY) > moveSlop
          ) {
            g.movedOrScrolled = true;
          }
          if (!heldAtEnd) {
            const scroll = getScrollOffsets(doc);
            if (
              g.activeTouch &&
              (Math.abs(scroll.top - g.startScrollTop) > 2 ||
                Math.abs(scroll.left - g.startScrollLeft) > 2)
            ) {
              g.movedOrScrolled = true;
            }
          }
        }

        if (e.touches.length === 0 || (isHeldImageReady && heldTouchEnded)) {
          g.activeTouch = false;
          const now = Date.now();
          g.lastTouchEndAt = now;
          g.lastTouchHoldMs = g.touchStartAt > 0 ? now - g.touchStartAt : 0;
          g.touchStartAt = 0;

          const held = heldImageRef.current;
          const shouldOpenHeldImage = Boolean(
            held &&
            (held.ready ||
              (!g.movedOrScrolled && g.lastTouchHoldMs >= IMAGE_HOLD_MS)),
          );
          const targetImgEl = held?.el ?? null;
          clearHeldImage();

          if (shouldOpenHeldImage && targetImgEl) {
            if (e.cancelable) {
              e.preventDefault();
            }
            suppressImageTapUntilRef.current = now + 600;
            clearPendingBarToggleTimer();
            clearSelectionCommitTimer();
            doc.defaultView?.getSelection()?.removeAllRanges();
            openImageElementRef.current(targetImgEl);
          } else {
            const sel = doc.defaultView?.getSelection();
            if (sel && !sel.isCollapsed && sel.toString().trim()) {
              scheduleSelectionCommit(doc, contents);
            }
          }
          handleBoundaryTouchEndRef.current(isHeldImageReady);
        }
      };

      const handleTouchCancel = (e: TouchEvent) => {
        const held = heldImageRef.current;
        if (held?.ready) {
          const canceledHeldTouch = Array.from(e.changedTouches).some(
            (item) => item.identifier === held.touchId,
          );
          if (!canceledHeldTouch && e.touches.length > 0) {
            return;
          }
        }
        const jsScroll = imageJsScrollRef.current;
        jsScroll.active = false;
        jsScroll.touchId = null;
        jsScroll.samples = [];
        jsScroll.boundaryStarted = false;
        const g = highlightGestureRef.current;
        g.activeTouch = false;
        g.movedOrScrolled = true;
        g.lastTouchEndAt = Date.now();
        g.touchStartAt = 0;
        g.lastTouchHoldMs = 9999;
        isMouseDownRef.current = false;
        clearSelectionCommitTimer();
        clearHeldImage();
        handleBoundaryTouchEndRef.current(true);
      };

      const handleMouseDown = (e: MouseEvent) => {
        stopImageScrollMomentum();
        // Cancel any pending single-click bar toggle before click 2 of a double-click arrives
        clearPendingBarToggleTimer();
        if (e.button === 0 && e.detail >= 2 && getImageTarget(e.target)) {
          e.preventDefault();
        }
        recordTapCoords(e);
        lastTapDocRef.current = doc;
        activeContentsRef.current = contents;
        if (
          hasCompletedInitialDisplayRef.current &&
          (e.button === 1 ||
            (doc.documentElement &&
              e.clientX > doc.documentElement.clientWidth))
        ) {
          hasUserInputRef.current = true;
        }
        const g = highlightGestureRef.current;
        if (!g.activeTouch && Date.now() - g.lastTouchEndAt > 600) {
          g.lastTouchEndAt = 0;
          g.movedOrScrolled = false;
          isTouchSelectingRef.current = false;
          isMouseDownRef.current = true;
          clearSelectionCommitTimer();
          if (e.button === 0) {
            g.mouseDownAt = Date.now();
            g.lastMouseHoldMs = 0;
            const currentSelText =
              doc.defaultView?.getSelection()?.toString().trim() || "";
            if (pendingHighlight.current || currentSelText) {
              clearPointerSelectionDismissTimer();
              dismissedSelectionOnPointerRef.current = true;
            }
          }
        }
        g.pointerStartX = e.screenX;
        g.pointerStartY = e.screenY;
        g.pointerMoved = false;
      };

      const handleMouseMove = (e: MouseEvent) => {
        const g = highlightGestureRef.current;
        if (!e.buttons) {
          isMouseDownRef.current = false;
          return;
        }
        if (
          Math.hypot(e.screenX - g.pointerStartX, e.screenY - g.pointerStartY) >
          6
        ) {
          g.pointerMoved = true;
        }
      };

      const handleMouseUp = () => {
        finishMouseUpGesture(doc, contents);
      };

      const handleDocDblClick = (e: MouseEvent) => {
        clearPendingBarToggleTimer();
        const g = highlightGestureRef.current;
        const touchJustEnded =
          g.activeTouch || Date.now() - g.lastTouchEndAt < 1000;
        if (touchJustEnded) return;

        const imgTarget = getImageTarget(e.target);
        if (imgTarget) {
          e.preventDefault();
          e.stopPropagation();
          clearSelectionCommitTimer();
          clearSelectionEmptyTimer();
          pendingSelectionRef.current = null;
          committedSelectionCfiRef.current = null;
          pendingHighlight.current = null;
          setSelectionText("");
          setContextCardAnchor(null);
          doc.defaultView?.getSelection()?.removeAllRanges();

          const now = Date.now();
          if (now - lastImageDblOpenedAtRef.current > 250) {
            lastImageDblOpenedAtRef.current = now;
            openImageElementRef.current(imgTarget);
          }
        }
      };

      const handleSelectionChange = () => {
        activeContentsRef.current = contents;
        lastTapDocRef.current = doc;
        if (heldImageRef.current) {
          doc.defaultView?.getSelection()?.removeAllRanges();
          return;
        }

        const sel = doc.defaultView?.getSelection();
        const text = sel && !sel.isCollapsed ? sel.toString().trim() : "";

        if (!text) {
          clearSelectionCommitTimer();
          pendingSelectionRef.current = null;
          committedSelectionCfiRef.current = null;
          if (
            pendingHighlight.current &&
            !isMouseDownRef.current &&
            !selectionEmptyTimerRef.current
          ) {
            selectionEmptyTimerRef.current = setTimeout(() => {
              selectionEmptyTimerRef.current = null;
              const currentSel = doc.defaultView?.getSelection();
              const currentText =
                currentSel && !currentSel.isCollapsed
                  ? currentSel.toString().trim()
                  : "";
              if (!currentText && pendingHighlight.current) {
                pendingHighlight.current = null;
                setSelectionText("");
                setContextCardAnchor(null);
              }
            }, 50);
          }
          return;
        }

        dismissedSelectionOnPointerRef.current = false;
        clearPointerSelectionDismissTimer();
        clearPendingBarToggleTimer();
        clearSelectionEmptyTimer();
        lastSelectionChangeAtRef.current = Date.now();
        pendingSelectionRef.current = null;
        committedSelectionCfiRef.current = null;

        setDeleteMenu(null);
        if (pendingHighlight.current) {
          pendingHighlight.current = null;
        }
        setSelectionText("");
        setContextCardAnchor(null);

        if (!highlightGestureRef.current.activeTouch && !isMouseDownRef.current) {
          scheduleSelectionCommit(doc, contents);
        }
      };

      const handleDocClick = (e: MouseEvent) => {
        lastTapDocRef.current = doc;
        activeContentsRef.current = contents;
        if (
          hasCompletedInitialDisplayRef.current &&
          (e.target as Element | null)?.closest?.("a[href]")
        ) {
          hasUserInputRef.current = true;
        }
      };

      const handleDocScroll = () => {
        const held = heldImageRef.current;
        if (held?.ready) {
          if (held.scrollLock) {
            for (const entry of held.scrollLock.targets) {
              if (Math.abs(entry.el.scrollTop - entry.scrollTop) > 1) {
                entry.el.scrollTop = entry.scrollTop;
              }
              if (Math.abs(entry.el.scrollLeft - entry.scrollLeft) > 1) {
                entry.el.scrollLeft = entry.scrollLeft;
              }
            }
            if (held.scrollLock.docWin) {
              const { docWin, docScrollX, docScrollY } = held.scrollLock;
              if (
                Math.abs((docWin.scrollX ?? 0) - docScrollX) > 1 ||
                Math.abs((docWin.scrollY ?? 0) - docScrollY) > 1
              ) {
                docWin.scrollTo(docScrollX, docScrollY);
              }
            }
          }
          return;
        }
        if (held || imageJsScrollRef.current.active) {
          return;
        }
        if (highlightGestureRef.current.activeTouch) {
          highlightGestureRef.current.movedOrScrolled = true;
        }
      };

      const handleDocWheel = (e: WheelEvent) => {
        stopImageScrollMomentum();
        scrollAnimTargetRef.current = null;
        if (hasCompletedInitialDisplayRef.current) {
          hasUserInputRef.current = true;
        }
        handleBoundaryWheelRef.current(e);
      };

      doc.addEventListener("touchstart", handleTouchStart, {
        capture: true,
        passive: false,
      });
      doc.addEventListener("touchmove", handleTouchMove, {
        capture: true,
        passive: false,
      });
      doc.addEventListener("touchend", handleTouchEnd, {
        capture: true,
        passive: false,
      });
      doc.addEventListener("touchcancel", handleTouchCancel, {
        capture: true,
        passive: true,
      });
      doc.addEventListener("mousedown", handleMouseDown, true);
      doc.addEventListener("mousemove", handleMouseMove, true);
      doc.addEventListener("mouseup", handleMouseUp, true);
      doc.addEventListener("dblclick", handleDocDblClick, true);
      doc.addEventListener("selectionchange", handleSelectionChange, {
        passive: true,
      });
      doc.addEventListener("click", handleDocClick, true);
      doc.addEventListener("scroll", handleDocScroll, {
        capture: true,
        passive: true,
      });
      doc.addEventListener("wheel", handleDocWheel, {
        capture: true,
        passive: true,
      });
    });

    newRendition.themes.default({
      body: {
        "-webkit-touch-callout": "none",
        "caret-color": "transparent",
        outline: "none",
        color: "#c2c2c2",
        "max-width": "1000px !important",
        margin: "0 auto !important",
        padding: "0 10px !important",
      },
      "img, picture, image": {
        "-webkit-touch-callout": "none",
        "-webkit-user-select": "none",
        "user-select": "none",
        "-webkit-user-drag": "none",
        "touch-action": "none",
      },
      "svg:has(image)": {
        "-webkit-touch-callout": "none",
        "-webkit-user-select": "none",
        "user-select": "none",
        "-webkit-user-drag": "none",
        "touch-action": "none",
      },
      "::selection": {
        background: "rgba(59, 130, 246, 0.3)",
      },
    });

    newBook.loaded.navigation.then((nav: any) => {
      if (!isDestroyed) setToc(nav.toc);
    });

    const loadSavedPositions = async () => {
      const savedCfi = await localforage.getItem<string>(
        `progress-${bookData.id}`,
      );
      if (isDestroyed) return;

      hasInitialSavedProgressRef.current = Boolean(savedCfi);

      const prePending =
        pendingSyncUpdateRef.current?.bookId === bookData.id
          ? pendingSyncUpdateRef.current
          : null;
      if (prePending) {
        pendingSyncUpdateRef.current = null;
        if (prePending.theme === "dark" || prePending.theme === "light") {
          syncAppliedThemeRef.current = true;
          setTheme(prePending.theme);
        }
      }

      const initialCfi = prePending?.progressCfi || savedCfi;
      lastKnownCfiRef.current = initialCfi;

      if (initialCfi) {
        await newRendition.display(initialCfi);
        await newRendition.display(initialCfi);
        console.log("Saved cfi displayed,", initialCfi);
      } else {
        await newRendition.display();
      }
      if (isDestroyed) return;

      if (prePending) {
        if (prePending.highlightsUpdated) {
          await syncHighlightsOnRendition(newRendition);
          if (isDestroyed) return;
        }
        const preItems: string[] = [];
        if (prePending.progressCfi) preItems.push("book position");
        if (prePending.highlightsUpdated) preItems.push("highlights");
        if (prePending.theme === "dark" || prePending.theme === "light") {
          preItems.push("theme");
        }
        if (preItems.length > 0) {
          showReaderSyncNotice(formatUpdatedItemsMessage(preItems));
        }
      }

      while (
        pendingSyncUpdateRef.current &&
        pendingSyncUpdateRef.current.bookId === bookData.id &&
        !isDestroyed
      ) {
        const nextPending = pendingSyncUpdateRef.current;
        pendingSyncUpdateRef.current = null;
        await applySyncUpdate(nextPending, newRendition, () => isDestroyed);
      }
      if (isDestroyed) return;

      hasCompletedInitialDisplayRef.current = true;

      const currentLoc = newRendition.currentLocation() as any;
      const startCfi = currentLoc?.start?.cfi || lastKnownCfiRef.current;
      if (startCfi) {
        lastKnownCfiRef.current = startCfi;
        readingAnchorRef.current = { cfi: startCfi, timestamp: Date.now() };
        accumulatedActiveMsRef.current = 0;
        visibleSinceRef.current =
          document.visibilityState === "visible" &&
            overlayCfiRef.current === null
            ? Date.now()
            : null;
      }
    };

    void loadSavedPositions();

    locationsPromiseRef.current = newBook.ready
      .then(async () => {
        if (isDestroyed) return null;
        const savedLocations =
          await localforage.getItem<string>(bookLocationsKey);
        if (isDestroyed) return null;

        if (savedLocations) {
          console.log("Found cached locations, loading instantly...");
          newBook.locations.load(savedLocations);
        } else {
          console.log(
            "No cached locations found. Generating (this might take a while)...",
          );
          await newBook.locations.generate(100);
          if (!isDestroyed) {
            await localforage.setItem(
              bookLocationsKey,
              newBook.locations.save(),
            );
            console.log("Locations generated and cached.");
          }
        }

        return newBook.locations;
      })
      .then((locations: any) => {
        if (isDestroyed || !(newRendition as any)?.manager) return locations;
        const currentLocation = newRendition.currentLocation() as any;
        if (currentLocation?.start?.displayed?.total) {
          setPageInfo(
            `${currentLocation.start.displayed.page} / ${currentLocation.start.displayed.total}`,
          );
        }
        return locations;
      })
      .catch((err: unknown) => {
        if (!isDestroyed) {
          console.error("Error preparing book locations:", err);
        }
        return null;
      });

    newRendition.on("relocated", async (location: any) => {
      if (isDestroyed) return;
      const relocationId = ++latestRelocationIdRef.current;
      const now = Date.now();
      const newCfi: string = location.start.cfi;

      chapterOverscrollRef.current.wasAtTop = false;
      chapterOverscrollRef.current.wasAtBottom = false;

      if (
        scrollAnimTargetRef.current &&
        now - scrollAnimTargetRef.current.setAt > 650
      ) {
        scrollAnimTargetRef.current = null;
      }

      const isCompletedInitial = hasCompletedInitialDisplayRef.current;
      const isSyncJump = isApplyingSyncProgressRef.current;
      const canTrackUserMove =
        isCompletedInitial && !isSyncJump && hasUserInputRef.current;

      // Capture active reading time & words traversed synchronously before async awaits
      let wordsDelta = 0;
      let activeSecondsDelta = 0;
      let readingSecondsDelta = 0;
      let didUserReadMove = false;
      let didUserNavigate = false;
      const isOverlayOpen = overlayCfiRef.current !== null;

      if (isCompletedInitial && !isOverlayOpen && !isSyncJump) {
        const elapsedSec = consumeActiveElapsedSec(now);

        const prevAnchor = readingAnchorRef.current;
        const isRestoringInitial =
          restoreIgnoreCfiRef.current !== null &&
          newCfi === restoreIgnoreCfiRef.current;

        if (!hasUserInputRef.current) {
          readingAnchorRef.current = { cfi: newCfi, timestamp: now };
        } else if (skipNextReadingTrackRef.current || !prevAnchor) {
          skipNextReadingTrackRef.current = false;
          if (!isRestoringInitial) {
            if (
              (prevAnchor && newCfi !== prevAnchor.cfi) ||
              (lastKnownCfiRef.current && newCfi !== lastKnownCfiRef.current)
            ) {
              didUserNavigate = true;
            }
          }
          if (isRestoringInitial) {
            restoreIgnoreCfiRef.current = null;
          }
          readingAnchorRef.current = { cfi: newCfi, timestamp: now };
        } else {
          didUserReadMove = newCfi !== prevAnchor.cfi;
          if (!isRestoringInitial && didUserReadMove) {
            didUserNavigate = true;
          }
          if (isRestoringInitial) {
            restoreIgnoreCfiRef.current = null;
          }
          try {
            const cfiHelper = (newRendition as any).epubcfi || new EpubCFI();
            const isForward = cfiHelper.compare(newCfi, prevAnchor.cfi) > 0;

            if (isForward && elapsedSec >= 1 && elapsedSec <= 180) {
              const r1 = newRendition.getRange(prevAnchor.cfi);
              const r2 = newRendition.getRange(newCfi);
              if (
                r1 &&
                r2 &&
                r1.startContainer?.ownerDocument &&
                r1.startContainer.ownerDocument ===
                r2.startContainer?.ownerDocument
              ) {
                const doc = r1.startContainer.ownerDocument;
                const span = doc.createRange();
                span.setStart(r1.startContainer, r1.startOffset);
                span.setEnd(r2.startContainer, r2.startOffset);
                const segmentText = span.toString().trim();
                const count = segmentText
                  ? segmentText.split(/\s+/).filter(Boolean).length
                  : 0;
                const instantWpm = count > 0 ? (count / elapsedSec) * 60 : 0;
                if (
                  count >= 3 &&
                  count <= 2500 &&
                  instantWpm >= 20 &&
                  instantWpm <= 1000
                ) {
                  wordsDelta = count;
                  activeSecondsDelta = elapsedSec;
                }
              }
            }
          } catch {
            // Ignore transient range mismatch on chapter boundary
          }
          if (
            (didUserReadMove || didUserNavigate) &&
            elapsedSec > 0 &&
            elapsedSec <= 300
          ) {
            readingSecondsDelta = elapsedSec;
          }
          readingAnchorRef.current = { cfi: newCfi, timestamp: now };
        }

        if (didUserNavigate || wordsDelta > 0) {
          restoreIgnoreCfiRef.current = null;
          hasUserMovedRef.current = true;
        }
      }

      if (canTrackUserMove) {
        void localforage.setItem(`progress-${bookData.id}`, newCfi);
        console.log("cfi saved", newCfi);
        if (newCfi !== lastKnownCfiRef.current) {
          lastKnownCfiRef.current = newCfi;
          void touchProgressMeta(bookData.id);
        }
      } else if (!isCompletedInitial) {
        if (
          !hasInitialSavedProgressRef.current &&
          !pendingSyncUpdateRef.current?.progressCfi
        ) {
          void localforage.setItem(`progress-${bookData.id}`, newCfi);
          console.log("cfi saved", newCfi);
        }
        if (!lastKnownCfiRef.current) {
          lastKnownCfiRef.current = newCfi;
        }
      } else if (!isSyncJump && !hasUserInputRef.current) {
        lastKnownCfiRef.current = newCfi;
      }

      if (location.start.displayed.total) {
        setPageInfo(
          `${location.start.displayed.page} / ${location.start.displayed.total}`,
        );
      }

      // 1. Get Current Chapter
      let chapter = "Unknown Chapter";
      let activeHref = "";
      try {
        const spineItem = newBook.spine.get(newCfi);
        if (spineItem) {
          const nav = await newBook.loaded.navigation;
          if (isDestroyed) return;
          const bookToc = nav.toc;

          const searchToc = (
            items: TocItem[],
            href: string,
          ): TocItem | null => {
            for (const item of items) {
              if (item.href === href || item.href.split("#")[0] === href)
                return item;
              if (item.subitems && item.subitems.length > 0) {
                const found = searchToc(item.subitems, href);
                if (found) return found;
              }
            }
            return null;
          };

          const foundItem = searchToc(bookToc, spineItem.href);
          if (foundItem) {
            chapter = foundItem.label.trim();
            activeHref = foundItem.href;
          }
        }
      } catch (error) {
        console.error("Error fetching current chapter:", error);
      }
      if (isDestroyed) return;
      setCurrentChapter(chapter);
      setCurrentChapterHref(activeHref);

      // 2. Get Current Percentage
      let percent = 0;
      let validPercent: number | null = null;
      try {
        if (locationsPromiseRef.current) {
          await locationsPromiseRef.current;
        }
        if (!isDestroyed) {
          validPercent = getPercentageForCfi(newBook, newCfi);
          if (validPercent !== null) {
            percent = validPercent;
          }
        }
      } catch (err) {
        console.error("Error waiting for locations to generate:", err);
      }
      if (isDestroyed) return;
      setCurrentPercentage(percent);

      // 3. Persist daily percentage, reading time & WPM when user actually reads/navigates
      const shouldRecordPercentage =
        !isClosingRef.current &&
        !isSyncJump &&
        relocationId === latestRelocationIdRef.current &&
        validPercent !== null &&
        !isOverlayOpen &&
        (didUserReadMove || didUserNavigate);
      const shouldRecordWords =
        !isSyncJump && wordsDelta > 0 && activeSecondsDelta > 0;
      const shouldRecordReadingTime =
        !isSyncJump && readingSecondsDelta > 0 && !isOverlayOpen;

      if (
        isCompletedInitial &&
        (shouldRecordPercentage || shouldRecordWords || shouldRecordReadingTime)
      ) {
        void recordBookReadingStat(bookData.id, {
          ...(shouldRecordPercentage && validPercent !== null
            ? { percentage: validPercent }
            : {}),
          ...(shouldRecordWords
            ? { addedWords: wordsDelta, addedSeconds: activeSecondsDelta }
            : {}),
          ...(shouldRecordReadingTime
            ? { addedReadingSeconds: readingSecondsDelta }
            : {}),
        });
      }
    });

    setRendition(newRendition);

    return () => {
      isDestroyed = true;
      resetReadAloud();
      if (activeRenditionRef.current === newRendition) {
        activeRenditionRef.current = null;
      }
      dismissedSelectionOnPointerRef.current = false;
      clearSelectionCommitTimer();
      clearSelectionEmptyTimer();
      clearPointerSelectionDismissTimer();
      clearPendingBarToggleTimer();
      stopImageScrollMomentum();
      clearHeldImage();
      resetChapterOverscrollRef.current();
      viewerResizeObserver?.disconnect();
      newRendition.off("rendered", handleRenderedMedia);
      newRendition.off("resized", handleResizedMedia);
      document.removeEventListener(
        "visibilitychange",
        handleHeldImageVisibility,
      );
      window.removeEventListener("mouseup", handleWindowMouseUp, true);
      viewerEl.removeEventListener("scroll", handleViewerScroll, true);
      viewerEl.removeEventListener("wheel", handleViewerWheel, true);
      viewerEl.removeEventListener("mousedown", handleViewerMouseDown, true);
      viewerEl.removeEventListener("mousemove", handleViewerMouseMove, true);
      viewerEl.removeEventListener("touchstart", handleViewerTouchStart, true);
      viewerEl.removeEventListener("touchmove", handleViewerTouchMove, true);
      viewerEl.removeEventListener("touchend", handleViewerTouchEnd, true);
      viewerEl.removeEventListener("touchcancel", handleViewerTouchCancel, true);
      viewerEl.removeEventListener("click", handleViewerClick);
      viewerEl.removeEventListener("dblclick", handleViewerDblClick);
      newBook.destroy();
    };
  }, [bookData]);

  // Handle live Dropbox sync updates arriving while already inside the book
  useEffect(() => {
    if (!syncUpdate || syncUpdate.bookId !== bookData.id) return;
    if (syncUpdate.id <= lastProcessedSyncIdRef.current) return;
    lastProcessedSyncIdRef.current = syncUpdate.id;

    if (
      !rendition ||
      activeRenditionRef.current !== rendition ||
      !hasCompletedInitialDisplayRef.current
    ) {
      pendingSyncUpdateRef.current = mergePendingSyncUpdate(
        pendingSyncUpdateRef.current,
        syncUpdate,
      );
      return;
    }

    const expectedRendition = rendition;
    void applySyncUpdate(
      syncUpdate,
      expectedRendition,
      () =>
        isClosingRef.current ||
        activeRenditionRef.current !== expectedRendition,
    );
  }, [syncUpdate, rendition, bookData.id]);

  // Apply Fontsize whenever it changes
  useEffect(() => {
    if (rendition) {
      rendition.themes.fontSize(`${fontSize}%`);
      console.log("Font size applied", fontSize);
    }
  }, [fontSize, rendition]);

  useEffect(() => {
    if (!rendition) return;

    const isLightTheme = theme === "light";
    rendition.themes.override(
      "background",
      isLightTheme ? "#fbf5e6" : "#1c1c1c",
      true,
    );
    rendition.themes.override(
      "color",
      isLightTheme ? "#2b2b2b" : "#c2c2c2",
      true,
    );

    const syncRenderedTheme = (_section?: unknown, viewOrContents?: any) => {
      applyThemeToDocument(
        viewOrContents?.document ?? viewOrContents?.contents?.document,
        theme,
      );
      try {
        const allContents = rendition.getContents?.() ?? [];
        allContents.forEach((contents: any) => {
          applyThemeToDocument(contents?.document, theme);
        });
      } catch {
        // Ignore if rendition is tearing down
      }
      viewerRef.current?.querySelectorAll("iframe").forEach((iframe) => {
        applyThemeToDocument(iframe.contentDocument, theme);
      });
    };

    syncRenderedTheme();
    rendition.on("rendered", syncRenderedTheme);
    return () => {
      rendition.off("rendered", syncRenderedTheme);
    };
  }, [theme, rendition]);

  useEffect(() => {
    if (!rendition) return;

    const syncRenderedAlignment = (_section?: unknown, viewOrContents?: any) => {
      applyDefaultAlignmentToDocument(
        viewOrContents?.document ?? viewOrContents?.contents?.document,
      );
      try {
        const allContents = rendition.getContents?.() ?? [];
        allContents.forEach((contents: any) => {
          applyDefaultAlignmentToDocument(contents?.document);
        });
      } catch {
        // Ignore if rendition is tearing down
      }
      viewerRef.current?.querySelectorAll("iframe").forEach((iframe) => {
        applyDefaultAlignmentToDocument(iframe.contentDocument);
      });
    };

    syncRenderedAlignment();
    rendition.on("rendered", syncRenderedAlignment);
    return () => {
      rendition.off("rendered", syncRenderedAlignment);
    };
  }, [rendition]);

  const changeFontSize = (delta: number) => {
    setFontSize((prev) => {
      const next = Math.min(300, Math.max(50, prev + delta));
      if (next !== prev) {
        void localforage.setItem("reader-font-size", next);
      }
      return next;
    });
  };

  const toggleTheme = () => {
    const nextTheme = theme === "dark" ? "light" : "dark";
    setTheme(nextTheme);
    void localforage.setItem("reader-theme", nextTheme);
    void touchSettingsMeta("theme");
  };
  toggleThemeRef.current = toggleTheme;

  const scrollReaderByPercent = (fraction: number, isRepeat = false) => {
    if (!rendition) return;
    hasUserInputRef.current = true;

    const now = Date.now();
    const epubContainer = viewerRef.current?.querySelector(
      ".epub-container",
    ) as HTMLElement | null;
    const iframe = getActiveViewerIframe();
    const doc = iframe?.contentDocument;
    const docWin = iframe?.contentWindow;
    const docEl = doc?.documentElement;

    if (isEpubContainerVerticallyScrollable(epubContainer)) {
      const pageHeight =
        epubContainer.clientHeight ||
        viewerRef.current?.clientHeight ||
        window.innerHeight;
      const maxTop = epubContainer.scrollHeight - epubContainer.clientHeight;
      const activeAnim =
        scrollAnimTargetRef.current &&
          scrollAnimTargetRef.current.el === epubContainer &&
          now - scrollAnimTargetRef.current.setAt < 650
          ? scrollAnimTargetRef.current
          : null;
      const baseTop = activeAnim ? activeAnim.targetTop : epubContainer.scrollTop;

      if (fraction > 0 && baseTop >= maxTop - 3) {
        if (!isRepeat) {
          scrollAnimTargetRef.current = null;
          rendition.next();
        }
        return;
      }
      if (fraction < 0 && baseTop <= 3) {
        if (!isRepeat) {
          scrollAnimTargetRef.current = null;
          rendition.prev();
        }
        return;
      }

      const delta = Math.round(pageHeight * fraction);
      const nextTop = Math.max(0, Math.min(maxTop, baseTop + delta));
      scrollAnimTargetRef.current = {
        el: epubContainer,
        targetTop: nextTop,
        setAt: now,
      };
      epubContainer.scrollTo({ top: nextTop, behavior: "smooth" });
      return;
    }

    if (
      docWin &&
      docEl &&
      isIframeDocVerticallyScrollable(iframe, docWin, doc, docEl)
    ) {
      const pageHeight =
        docEl.clientHeight ||
        viewerRef.current?.clientHeight ||
        window.innerHeight;
      const maxTop = docEl.scrollHeight - docEl.clientHeight;
      const activeAnim =
        scrollAnimTargetRef.current &&
          scrollAnimTargetRef.current.el === docWin &&
          now - scrollAnimTargetRef.current.setAt < 650
          ? scrollAnimTargetRef.current
          : null;
      const baseTop = activeAnim
        ? activeAnim.targetTop
        : (docWin.scrollY ?? docEl.scrollTop ?? 0);

      if (fraction > 0 && baseTop >= maxTop - 3) {
        if (!isRepeat) {
          scrollAnimTargetRef.current = null;
          rendition.next();
        }
        return;
      }
      if (fraction < 0 && baseTop <= 3) {
        if (!isRepeat) {
          scrollAnimTargetRef.current = null;
          rendition.prev();
        }
        return;
      }

      const delta = Math.round(pageHeight * fraction);
      const nextTop = Math.max(0, Math.min(maxTop, baseTop + delta));
      scrollAnimTargetRef.current = {
        el: docWin,
        targetTop: nextTop,
        setAt: now,
      };
      docWin.scrollTo({ top: nextTop, behavior: "smooth" });
      return;
    }

    if (!isRepeat) {
      scrollAnimTargetRef.current = null;
      if (fraction > 0) {
        rendition.next();
      } else {
        rendition.prev();
      }
    }
  };
  scrollReaderByPercentRef.current = scrollReaderByPercent;

  // Navigation controls: keyboard, clicks, swipes
  useEffect(() => {
    if (!rendition) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (e.repeat) return;
        e.preventDefault();
        if (showKeybindsRef.current) {
          e.stopPropagation();
          onCloseKeybindsRef.current();
          return;
        }
        if (noteModalRef.current) {
          closeNoteModalRef.current();
          return;
        }
        if (showSearchRef.current) {
          closeOverlayAndRestore(setShowSearch);
          return;
        }
        if (showSidebarRef.current) {
          closeOverlayAndRestore(setShowSidebar);
          return;
        }
        void handleCloseRef.current();
        return;
      }

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          (target.isContentEditable &&
            !target.closest?.("[data-reader-content]")))
      ) {
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === "/") {
        if (e.repeat) return;
        e.preventDefault();
        e.stopPropagation();
        onOpenKeybindsRef.current();
        return;
      }

      const isToggleThemeKey =
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.key === "T" ||
          (e.key.toLowerCase() === "t" &&
            (e.shiftKey || e.getModifierState?.("CapsLock"))));
      if (isToggleThemeKey) {
        if (e.repeat) return;
        e.preventDefault();
        toggleThemeRef.current();
        return;
      }

      const lowerKey = e.key.toLowerCase();
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (lowerKey === "a" || lowerKey === "s")
      ) {
        if (
          showSearchRef.current ||
          showSidebarRef.current ||
          noteModalRef.current ||
          showKeybindsRef.current
        ) {
          return;
        }
        e.preventDefault();
        scrollReaderByPercentRef.current(
          lowerKey === "a" ? -0.3 : 0.3,
          e.repeat,
        );
        return;
      }

      const isTtsKeyboardActive =
        ttsBarOpenRef.current &&
        !showSearchRef.current &&
        !showSidebarRef.current &&
        !noteModalRef.current &&
        !showKeybindsRef.current;

      if (e.code === "Space") {
        if (
          isTtsKeyboardActive &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat) return;
          ttsToggleRef.current();
          return;
        }
        if (showKeybindsRef.current) {
          e.preventDefault();
          return;
        }
        if (ttsBarOpenRef.current && e.shiftKey) {
          pauseReadAloud(true);
        }
        hasUserInputRef.current = true;
        scrollAnimTargetRef.current = null;
        if (e.shiftKey) {
          rendition.prev();
        } else rendition.next();
      } else if (
        isTtsKeyboardActive &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.code === "ArrowLeft" || e.code === "ArrowRight")
      ) {
        e.preventDefault();
        e.stopPropagation();
        const now = Date.now();
        if (e.repeat && now - lastTtsKeyStepAtRef.current < 180) {
          return;
        }
        lastTtsKeyStepAtRef.current = now;
        ttsStepRef.current(e.code === "ArrowLeft" ? -1 : 1);
      } else if (
        e.code === "ArrowUp" ||
        e.code === "ArrowDown" ||
        e.code === "ArrowLeft" ||
        e.code === "ArrowRight" ||
        e.code === "PageUp" ||
        e.code === "PageDown" ||
        e.code === "Home" ||
        e.code === "End"
      ) {
        hasUserInputRef.current = true;
        scrollAnimTargetRef.current = null;
      }
    };

    const handleClick = (e: any) => {
      const clickDoc =
        (e.target as Node | null)?.ownerDocument ||
        e.view?.document ||
        getActiveReaderDocRef.current();
      const iframeEl = clickDoc?.defaultView?.frameElement;
      const iframeRect = iframeEl?.getBoundingClientRect();
      const viewerRect = viewerRef.current?.getBoundingClientRect();
      const viewportClientX = (iframeRect?.left ?? 0) + (e.clientX ?? 0);
      const viewerRelativeX = viewerRect
        ? viewportClientX - viewerRect.left
        : (e.clientX ?? 0);
      const g = highlightGestureRef.current;
      const isTouch = g.activeTouch || Date.now() - g.lastTouchEndAt < 1000;

      handleSurfaceClickRef.current({
        clientX: e.clientX,
        clientY: e.clientY,
        viewerRelativeX,
        detail: typeof e.detail === "number" ? e.detail : 1,
        button: typeof e.button === "number" ? e.button : 0,
        target: e.target,
        clickDoc,
        isTouch,
      });
    };

    let touchStartX = 0;
    let touchEndX = 0;

    const handleTouchStart = (e: any) => {
      touchStartX = e.changedTouches[0].screenX;
    };

    const handleTouchEnd = (e: any) => {
      if (
        heldImageRef.current?.ready ||
        Date.now() < suppressImageTapUntilRef.current
      ) {
        return;
      }
      touchEndX = e.changedTouches[0].screenX;

      const swipeDistance = touchStartX - touchEndX;
      if (swipeDistance > 200) {
        hasUserInputRef.current = true;
        scrollAnimTargetRef.current = null;
        rendition.next();
      } else if (swipeDistance < -200) {
        hasUserInputRef.current = true;
        scrollAnimTargetRef.current = null;
        rendition.prev();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    rendition.on("keydown", handleKeyDown);
    rendition.on("click", handleClick);
    rendition.on("touchstart", handleTouchStart);
    rendition.on("touchend", handleTouchEnd);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      rendition.off("keydown", handleKeyDown);
      rendition.off("click", handleClick);
      rendition.off("touchstart", handleTouchStart);
      rendition.off("touchend", handleTouchEnd);
    };
  }, [rendition]);

  const finalizeHighlight = async (cfiRange: string) => {
    if (!rendition || !book) return;

    const range = await book.getRange(cfiRange);
    const text = range.toString();

    let percentage = 0;
    try {
      if (locationsPromiseRef.current) {
        await locationsPromiseRef.current;
      }

      if (book.locations && book.locations.length() > 0) {
        const percentCfi = book.locations.percentageFromCfi(cfiRange);
        if (percentCfi > 0) {
          percentage = Math.round(percentCfi * 100);
        }
      }
    } catch (err) {
      console.error("Error waiting for locations to generate:", err);
    }

    let chapter = "Unknown Chapter";
    try {
      const spineItem = book.spine.get(cfiRange);
      if (spineItem) {
        const searchToc = (items: TocItem[], href: string): string | null => {
          for (const item of items) {
            if (item.href === href || item.href.split("#")[0] === href)
              return item.label;
            if (item.subitems && item.subitems.length > 0) {
              const found = searchToc(item.subitems, href);
              if (found) return found;
            }
          }
          return null;
        };

        const foundTitle = searchToc(toc, spineItem.href);
        if (foundTitle) chapter = foundTitle.trim();
      }
    } catch (error) {
      console.error("Error fetching chapter title for highlight:", error);
    }

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];

    if (!existingHighlights.find((h) => h.cfi === cfiRange)) {
      const newHighlight: HighlightItem = {
        cfi: cfiRange,
        text: text,
        chapter,
        percentage,
        color: "blue",
        createdAt: Date.now(),
      };
      existingHighlights.push(newHighlight);
      await localforage.setItem(bookHighlightsKey, existingHighlights);
      await clearHighlightTombstone(bookData.id, cfiRange);
      highlightsByCfiRef.current.set(cfiRange, newHighlight);
    }
  };

  useEffect(() => {
    if (!rendition || !book) return;
    const handleSelected = (cfiRange: string, contents: any) => {
      lastSelectedAtRef.current = Date.now();
      if (committedSelectionCfiRef.current === cfiRange) {
        return;
      }
      const doc = contents?.document || lastTapDocRef.current;
      if (doc) {
        lastTapDocRef.current = doc;
      }
      if (contents) {
        activeContentsRef.current = contents;
      }
      pendingSelectionRef.current = { cfi: cfiRange, contents };

      if (highlightGestureRef.current.activeTouch || isMouseDownRef.current) {
        return;
      }

      if (!selectionCommitTimerRef.current) {
        scheduleSelectionCommit(doc, contents);
      }
    };

    rendition.on("selected", handleSelected);

    return () => {
      rendition.off("selected", handleSelected);
      clearSelectionCommitTimer();
      clearSelectionEmptyTimer();
    };
  }, [rendition, book]);

  useEffect(() => {
    if (!rendition) return;

    const applySavedHighlights = async () => {
      const savedHighlights: HighlightItem[] =
        (await localforage.getItem(bookHighlightsKey)) || [];
      const nextMap = new Map<string, HighlightItem>();
      for (const hl of savedHighlights) {
        nextMap.set(hl.cfi, hl);
      }
      highlightsByCfiRef.current = nextMap;
      const nextCfis = new Set(savedHighlights.map((h) => h.cfi));

      for (const existingCfi of Array.from(
        renderedHighlightColorsRef.current.keys(),
      )) {
        if (!nextCfis.has(existingCfi)) {
          try {
            rendition.annotations.remove(existingCfi, "highlight");
          } catch {
            // Ignore
          }
          renderedHighlightColorsRef.current.delete(existingCfi);
        }
      }

      savedHighlights.forEach((hl) => {
        attachHighlightAnnotation(
          rendition,
          hl.cfi,
          normalizeHighlightColor(hl.color),
        );
      });

      console.log(`Applied ${savedHighlights.length} highlights`);
    };

    rendition.on("rendered", applySavedHighlights);

    return () => {
      rendition.off("rendered", applySavedHighlights);
    };
  }, [rendition, bookData.id]);

  const handleRemoveHighlight = async (cfi: string) => {
    if (!rendition) return;

    rendition.annotations.remove(cfi, "highlight");
    renderedHighlightColorsRef.current.delete(cfi);
    highlightsByCfiRef.current.delete(cfi);
    setDeleteMenu(null);
    setContextCardAnchor(null);

    const pendingSave = pendingHighlightSaveRef.current.get(cfi);
    if (pendingSave) {
      await pendingSave;
    }

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const updatedHighlights = existingHighlights.filter((h) => h.cfi !== cfi);
    await localforage.setItem(bookHighlightsKey, updatedHighlights);
    await recordHighlightTombstone(bookData.id, cfi);
  };

  const handleChangeHighlightColor = async (
    cfi: string,
    color: HighlightColor,
  ) => {
    if (!rendition) return;

    attachHighlightAnnotation(rendition, cfi, color);
    setDeleteMenu(null);
    setContextCardAnchor(null);

    const pendingSave = pendingHighlightSaveRef.current.get(cfi);
    if (pendingSave) {
      await pendingSave;
    }

    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const now = Date.now();
    const updatedHighlights = existingHighlights.map((item) =>
      item.cfi === cfi
        ? {
          ...item,
          color,
          colorUpdatedAt: now,
        }
        : item,
    );

    await localforage.setItem(bookHighlightsKey, updatedHighlights);

    const map = new Map<string, HighlightItem>();
    for (const h of updatedHighlights) {
      map.set(h.cfi, h);
    }
    highlightsByCfiRef.current = map;
    setHighlightsList(sortHighlightsDescending(updatedHighlights));
  };

  useEffect(() => {
    if (showSidebar && sidebarTab === "highlights") {
      const load = async () => {
        const data =
          await localforage.getItem<HighlightItem[]>(bookHighlightsKey);

        if (data) {
          const nextMap = new Map<string, HighlightItem>();
          for (const hl of data) {
            nextMap.set(hl.cfi, hl);
          }
          highlightsByCfiRef.current = nextMap;

          const sortedData = sortHighlightsDescending(data);
          setHighlightsList(sortedData);
        } else {
          highlightsByCfiRef.current = new Map();
          setHighlightsList([]);
        }
      };
      void load();
    }
  }, [showSidebar, sidebarTab, bookHighlightsKey]);

  const getCurrentCfi = (): string | null =>
    rendition?.currentLocation?.()?.start?.cfi ||
    rendition?.location?.start?.cfi ||
    null;

  const displayCfi = async (cfi: string) => {
    if (!rendition) return;
    skipNextReadingTrackRef.current = true;
    scrollAnimTargetRef.current = null;
    stopImageScrollMomentum();
    await rendition.display(cfi);
    await rendition.display(cfi);
  };

  const scheduleCfiRestore = (cfi: string | null) => {
    if (!cfi || !rendition) return;
    if (restoreTimerRef.current) {
      clearTimeout(restoreTimerRef.current);
    }
    restoreTimerRef.current = setTimeout(() => {
      restoreTimerRef.current = null;
      void displayCfi(cfi);
    }, 250);
  };

  const flushTrailingReadingTimeBeforeOverlay = () => {
    if (hasCompletedInitialDisplayRef.current && hasUserMovedRef.current) {
      const trailingSec = consumeActiveElapsedSec();
      if (trailingSec > 0 && trailingSec <= 300) {
        void recordBookReadingStat(bookData.id, {
          addedReadingSeconds: trailingSec,
        });
      }
    } else {
      accumulatedActiveMsRef.current = 0;
    }
    visibleSinceRef.current = null;
  };

  const openOverlayWithCfi = (setOverlayOpen: (open: boolean) => void) => {
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    clearPendingBarToggleTimer();
    stopImageScrollMomentum();
    clearHeldImage();
    resetChapterOverscroll();
    if (restoreTimerRef.current) {
      clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    flushTrailingReadingTimeBeforeOverlay();
    overlayCfiRef.current = getCurrentCfi();
    overlayInputFocusedRef.current = false;
    setOverlayOpen(true);
    setShowHeaderFooter(false);
  };

  const closeOverlayAndRestore = (setOverlayOpen: (open: boolean) => void) => {
    const cfi = overlayCfiRef.current;
    overlayCfiRef.current = null;
    overlayInputFocusedRef.current = false;
    if (!hasUserMovedRef.current && cfi) {
      restoreIgnoreCfiRef.current = cfi;
    }
    setOverlayOpen(false);
    resumeActiveReadingTimer();
    scheduleCfiRestore(cfi);
  };

  const closeNoteModal = () => {
    closeOverlayAndRestore(() => setNoteModal(null));
  };
  closeNoteModalRef.current = closeNoteModal;

  const handleOpenNoteModal = async (cfi: string) => {
    const pendingSave = pendingHighlightSaveRef.current.get(cfi);
    if (pendingSave) {
      await pendingSave;
    }

    let existing = highlightsByCfiRef.current.get(cfi);
    if (!existing) {
      const saved =
        (await localforage.getItem<HighlightItem[]>(bookHighlightsKey)) || [];
      const map = new Map<string, HighlightItem>();
      for (const h of saved) {
        map.set(h.cfi, h);
      }
      highlightsByCfiRef.current = map;
      existing = map.get(cfi);
    }

    setDeleteMenu(null);
    setContextCardAnchor(null);
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    clearPendingBarToggleTimer();
    if (restoreTimerRef.current) {
      clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    flushTrailingReadingTimeBeforeOverlay();
    overlayCfiRef.current = getCurrentCfi();
    overlayInputFocusedRef.current = false;
    setShowHeaderFooter(false);

    const initialNote = existing?.note ?? "";
    setNoteModal({
      cfi,
      highlightText: existing?.text ?? "",
      initialNote,
    });
  };

  const handleSaveHighlightNote = async (cfi: string, rawNote: string) => {
    const trimmed = rawNote.trim();
    const existingHighlights: HighlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];

    const updatedHighlights = existingHighlights.map((item) => {
      if (item.cfi !== cfi) return item;
      const nextItem: HighlightItem = {
        ...item,
        noteUpdatedAt: Date.now(),
      };
      if (trimmed) {
        nextItem.note = trimmed;
      } else {
        delete nextItem.note;
      }
      return nextItem;
    });

    await localforage.setItem(bookHighlightsKey, updatedHighlights);

    const map = new Map<string, HighlightItem>();
    for (const h of updatedHighlights) {
      map.set(h.cfi, h);
    }
    highlightsByCfiRef.current = map;

    const sortedData = sortHighlightsDescending(updatedHighlights);
    setHighlightsList(sortedData);
    closeNoteModal();
  };

  const flushClosingPercentage = async () => {
    if (!rendition || !book) return;
    if (!hasUserMovedRef.current) {
      pauseActiveReadingTimer();
      return;
    }
    const trailingSec = consumeActiveElapsedSec();
    const cfi =
      overlayCfiRef.current ||
      getCurrentCfi() ||
      readingAnchorRef.current?.cfi;
    const finalPercent = getPercentageForCfi(book, cfi);
    const validTrailingSec =
      trailingSec > 0 && trailingSec <= 300 ? trailingSec : 0;

    if (finalPercent !== null || validTrailingSec > 0) {
      await recordBookReadingStat(bookData.id, {
        ...(finalPercent !== null ? { percentage: finalPercent } : {}),
        ...(validTrailingSec > 0
          ? { addedReadingSeconds: validTrailingSec }
          : {}),
      });
    }
  };

  const handleClose = async () => {
    if (isClosingRef.current) return;
    isClosingRef.current = true;
    clearPendingBarToggleTimer();
    stopImageScrollMomentum();
    clearHeldImage();
    closeReadAloud();
    try {
      await flushClosingPercentage();
    } catch (err) {
      console.error("Failed to record closing reading percentage:", err);
    } finally {
      onClose();
    }
  };
  handleCloseRef.current = handleClose;

  useEffect(() => {
    const flushIfNeeded = () => {
      if (isClosingRef.current || !hasUserMovedRef.current) return;
      void flushClosingPercentage();
    };

    const handleVisibilityFlush = () => {
      if (document.visibilityState === "hidden") {
        flushIfNeeded();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityFlush);
    window.addEventListener("pagehide", flushIfNeeded);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityFlush);
      window.removeEventListener("pagehide", flushIfNeeded);
    };
  }, [book, rendition, bookData.id]);

  const handleDictionaryLookup = () => {
    const query = selectionText.replace(/\s+/g, " ").trim();
    if (!query) return;

    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent("define " + query)}`;
    lookupCfiRef.current = getCurrentCfi();
    window.open(searchUrl, "_blank", "noopener,noreferrer");
    closeContextUI();
  };

  const copyTextToClipboard = async (text: string): Promise<boolean> => {
    if (!text) return false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback to execCommand below
      }
    }
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.top = "-9999px";
      textarea.style.left = "-9999px";
      textarea.style.opacity = "0";
      textarea.style.fontSize = "16px";
      document.body.appendChild(textarea);
      textarea.focus({ preventScroll: true });
      textarea.select();
      textarea.setSelectionRange(0, text.length);
      const ok = document.execCommand("copy");
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  };

  const handleCopySelection = async (): Promise<boolean> => {
    if (!selectionText) return false;
    return copyTextToClipboard(selectionText);
  };

  useEffect(() => {
    if (!rendition) return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible" && lookupCfiRef.current) {
        const cfi = lookupCfiRef.current;
        lookupCfiRef.current = null;
        scheduleCfiRestore(cfi);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (restoreTimerRef.current) {
        clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
    };
  }, [rendition]);

  const closeContextUI = () => {
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;

    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();

    pendingHighlight.current = null;
    setSelectionText("");
    setContextCardAnchor(null);
  };
  const closeContextUIRef = useRef(closeContextUI);
  closeContextUIRef.current = closeContextUI;

  const handleFinalizePendingHighlight = () => {
    if (!pendingHighlight.current || !rendition || !book) return;
    const { cfi, contents } = pendingHighlight.current;

    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();
    clearPointerSelectionDismissTimer();
    dismissedSelectionOnPointerRef.current = false;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;
    contents?.window?.getSelection()?.removeAllRanges();
    pendingHighlight.current = null;
    setSelectionText("");

    attachHighlightAnnotation(rendition, cfi, "blue");

    const savePromise = finalizeHighlight(cfi).finally(() => {
      if (pendingHighlightSaveRef.current.get(cfi) === savePromise) {
        pendingHighlightSaveRef.current.delete(cfi);
      }
    });
    pendingHighlightSaveRef.current.set(cfi, savePromise);

    // Immediately show highlight color options after creating the highlight
    setDeleteMenu({
      cfi,
      hasNote: false,
      color: "blue",
      showColors: true,
    });
  };

  const toggleBackwardsOnly = () => {
    backwardsOnlyUserChangedRef.current = true;
    const next = !backwardsOnlyRef.current;
    backwardsOnlyRef.current = next;
    setBackwardsOnly(next);
    void localforage.setItem("reader-search-backwards-only", next);
  };

  const handleSearchSelection = () => {
    const selected = selectionText.replace(/\s+/g, " ").trim();
    openOverlayWithCfi(setShowSearch);
    if (selected) {
      setSearchQuery(selected);
      closeContextUI();
    }
  };

  const handleSelectSearchResult = async (cfi: string) => {
    if (ttsBarOpenRef.current) {
      pauseReadAloud(true);
    }
    const hadInputFocus = overlayInputFocusedRef.current;
    overlayCfiRef.current = null;
    overlayInputFocusedRef.current = false;
    hasUserInputRef.current = true;
    resumeActiveReadingTimer();
    setShowSearch(false);
    await displayCfi(cfi);
    if (hadInputFocus) {
      scheduleCfiRestore(cfi);
    }
  };

  const handleSelectTocItem = async (href: string) => {
    if (ttsBarOpenRef.current) {
      pauseReadAloud(true);
    }
    overlayCfiRef.current = null;
    overlayInputFocusedRef.current = false;
    hasUserInputRef.current = true;
    scrollAnimTargetRef.current = null;
    stopImageScrollMomentum();
    skipNextReadingTrackRef.current = true;
    resumeActiveReadingTimer();
    await rendition.display(href);
    setShowSidebar(false);
    setShowHeaderFooter(false);
  };

  const handleSelectHighlight = async (cfi: string) => {
    if (ttsBarOpenRef.current) {
      pauseReadAloud(true);
    }
    const hadInputFocus = overlayInputFocusedRef.current;
    overlayCfiRef.current = null;
    overlayInputFocusedRef.current = false;
    hasUserInputRef.current = true;
    resumeActiveReadingTimer();
    setShowSidebar(false);
    await displayCfi(cfi);
    if (hadInputFocus) {
      scheduleCfiRestore(cfi);
    }
  };

  const handleOpenPhoto = (url: string) => {
    lookupCfiRef.current = getCurrentCfi();
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const showTtsBar = ttsBarOpen && !showSidebar && !showSearch && !noteModal;
  const overscrollRadius = 17;
  const overscrollCircumference = 2 * Math.PI * overscrollRadius;
  const isOverscrollComplete = (chapterOverscroll?.progress ?? 0) >= 1;

  return (
    <div
      ref={readerContainerRef}
      className="flex flex-col absolute w-full h-full top-0 overflow-hidden"
    >
      {/* TOP BAR */}
      {showHeaderFooter && (
        <ReaderTopBar
          isLight={isLight}
          onOpenMenu={() => openOverlayWithCfi(setShowSidebar)}
          onClose={() => void handleClose()}
        />
      )}

      {/* HIGHLIGHT NOTE MODAL */}
      {noteModal && (
        <HighlightNoteModal
          noteModal={noteModal}
          isLight={isLight}
          onClose={closeNoteModal}
          onSave={handleSaveHighlightNote}
          onInputFocus={() => {
            overlayInputFocusedRef.current = true;
          }}
        />
      )}

      {/* SEARCH OVERLAY CARD */}
      {showSearch && (
        <BookSearchModal
          book={book}
          rendition={rendition}
          toc={toc}
          locationsPromiseRef={locationsPromiseRef}
          searchQuery={searchQuery}
          backwardsOnly={backwardsOnly}
          isLight={isLight}
          onSearchQueryChange={setSearchQuery}
          onBackwardsOnlyToggle={toggleBackwardsOnly}
          onInputFocus={() => {
            overlayInputFocusedRef.current = true;
          }}
          onSelectResult={handleSelectSearchResult}
          onClose={() => closeOverlayAndRestore(setShowSearch)}
        />
      )}

      {/* FLOATING MINIMALIST SIDEBAR */}
      {showSidebar && (
        <ReaderSidebar
          book={book}
          isLight={isLight}
          sidebarTab={sidebarTab}
          toc={toc}
          currentChapterHref={currentChapterHref}
          highlightsList={highlightsList}
          highlightsSearch={highlightsSearch}
          onTabChange={setSidebarTab}
          onHighlightsSearchChange={setHighlightsSearch}
          onInputFocus={() => {
            overlayInputFocusedRef.current = true;
          }}
          onSelectTocItem={handleSelectTocItem}
          onSelectHighlight={handleSelectHighlight}
          onOpenPhoto={handleOpenPhoto}
          onClose={() => closeOverlayAndRestore(setShowSidebar)}
        />
      )}

      {/* READER VIEWPORT (RESIZES BETWEEN TOP BAR AND FOOTER) */}
      <div
        ref={readerViewportRef}
        className={`flex-1 min-h-0 flex flex-col relative z-0 overflow-hidden ${isLight ? "bg-[#fbf5e6]" : "bg-[#1c1c1c]"
          }`}
      >
        {/* THE VIEWER */}
        <div
          ref={viewerRef}
          className={`flex-1 min-h-0 overflow-hidden relative z-0 [&_.epub-container]:overflow-x-hidden [&_.epub-container]:[scrollbar-width:none] [&_.epub-container::-webkit-scrollbar]:hidden [&_g.epubjs-hl]:opacity-30 [&_g.epubjs-hl]:[fill-opacity:1] [&_g.epubjs-hl_rect]:[fill-opacity:1] ${isLight ? "bg-[#fbf5e6]" : "bg-[#1c1c1c]"
            }`}
        ></div>

        {/* CHAPTER BOUNDARY COMPLETING LINE-CIRCLE INDICATOR */}
        {chapterOverscroll && (
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute left-1/2 -translate-x-1/2 z-10 ${chapterOverscroll.direction === "prev"
              ? "top-5"
              : showTtsBar
                ? "bottom-24"
                : "bottom-5"
              }`}
          >
            <div
              style={{
                opacity: Math.min(1, 0.35 + chapterOverscroll.progress * 0.65),
                transform: `scale(${isOverscrollComplete
                  ? 1.06
                  : 0.88 + chapterOverscroll.progress * 0.12
                  })`,
              }}
              className="relative w-11 h-11 rounded-full flex items-center justify-center transition-[opacity,transform] duration-150 ease-out"
            >
              <svg className="w-11 h-11 -rotate-90" viewBox="0 0 44 44">
                <circle
                  cx="22"
                  cy="22"
                  r={overscrollRadius}
                  fill="none"
                  stroke={
                    isLight
                      ? "rgba(120, 113, 108, 0.28)"
                      : "rgba(161, 161, 170, 0.28)"
                  }
                  strokeWidth="2"
                />
                <circle
                  cx="22"
                  cy="22"
                  r={overscrollRadius}
                  fill="none"
                  stroke={
                    isOverscrollComplete
                      ? isLight
                        ? "#16a34a"
                        : "#4ade80"
                      : isLight
                        ? "#2563eb"
                        : "#60a5fa"
                  }
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeDasharray={overscrollCircumference}
                  strokeDashoffset={
                    overscrollCircumference * (1 - chapterOverscroll.progress)
                  }
                  className="transition-[stroke-dashoffset,stroke] duration-100 ease-out"
                />
              </svg>
              <svg
                className={`w-4 h-4 absolute transition-colors duration-150 ${isOverscrollComplete
                  ? isLight
                    ? "text-green-600"
                    : "text-green-400"
                  : isLight
                    ? "text-stone-600"
                    : "text-zinc-300"
                  }`}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                {chapterOverscroll.direction === "prev" ? (
                  <polyline points="18 15 12 9 6 15" />
                ) : (
                  <polyline points="6 9 12 15 18 9" />
                )}
              </svg>
            </div>
          </div>
        )}

        {/* FLOATING CONTEXT CARD FOR SELECTED TEXT / CLICKED HIGHLIGHT */}
        {!showSidebar &&
          !showSearch &&
          !noteModal &&
          contextCardAnchor &&
          (selectionText || deleteMenu) && (
            <ReaderContextCard
              containerRef={readerViewportRef}
              anchor={contextCardAnchor}
              showTtsBar={showTtsBar}
              selectionText={selectionText}
              deleteMenu={deleteMenu}
              isLight={isLight}
              onOpenNote={(cfi) => void handleOpenNoteModal(cfi)}
              onToggleColors={() =>
                setDeleteMenu((prev) =>
                  prev ? { ...prev, showColors: !prev.showColors } : prev,
                )
              }
              onChangeColor={(cfi, color) =>
                void handleChangeHighlightColor(cfi, color)
              }
              onDeleteHighlight={(cfi) => void handleRemoveHighlight(cfi)}
              onCloseDeleteMenu={() => {
                setDeleteMenu(null);
                setContextCardAnchor(null);
              }}
              onDefine={handleDictionaryLookup}
              onCopySelection={handleCopySelection}
              onSearchSelection={handleSearchSelection}
              onHighlightSelection={handleFinalizePendingHighlight}
              onCloseSelection={closeContextUI}
            />
          )}

        {/* FLOATING READ ALOUD MINI-PLAYER */}
        {showTtsBar && (
          <ReadAloudPlayer
            isLight={isLight}
            ttsStage={ttsStage}
            ttsDownloadPercent={ttsDownloadPercent}
            ttsError={ttsError}
            ttsSpeed={ttsSpeed}
            ttsIsPlaying={ttsIsPlaying}
            onDismissError={() => setTtsError(null)}
            onCycleSpeed={cycleTtsSpeed}
            onStepSentence={handleStepTtsSentence}
            onTogglePlayPause={handleToggleTtsPlayPause}
            onClose={closeReadAloud}
          />
        )}

        {/* READER SYNC NOTIFICATION TOAST */}
        {syncNotice && (
          <ReaderSyncToast
            syncNotice={syncNotice}
            isLight={isLight}
            showTtsBar={showTtsBar}
            onDismiss={() => {
              if (syncNoticeTimerRef.current) {
                clearTimeout(syncNoticeTimerRef.current);
                syncNoticeTimerRef.current = null;
              }
              setSyncNotice(null);
            }}
          />
        )}
      </div>

      {/* FOOTER (PERSISTENT OR EXPANDED CONTROLS) */}
      <ReaderFooter
        isLight={isLight}
        showHeaderFooter={showHeaderFooter}
        showSidebar={showSidebar}
        pageInfo={pageInfo}
        currentChapter={currentChapter}
        currentPercentage={currentPercentage}
        fontSize={fontSize}
        theme={theme}
        showFontMenu={showFontMenu}
        ttsBarOpen={ttsBarOpen}
        onExpandFooter={() => setShowHeaderFooter(true)}
        onToggleFontMenu={() => setShowFontMenu((prev) => !prev)}
        onChangeFontSize={changeFontSize}
        onToggleTheme={toggleTheme}
        onOpenReadAloud={handleOpenReadAloud}
        onPrevPage={() => {
          if (ttsBarOpenRef.current) {
            pauseReadAloud(true);
          }
          hasUserInputRef.current = true;
          scrollAnimTargetRef.current = null;
          rendition?.prev();
        }}
        onNextPage={() => {
          if (ttsBarOpenRef.current) {
            pauseReadAloud(true);
          }
          hasUserInputRef.current = true;
          scrollAnimTargetRef.current = null;
          rendition?.next();
        }}
        onOpenSearch={handleSearchSelection}
      />
    </div>
  );
}