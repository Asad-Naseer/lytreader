import {
  READER_SELECTION_COLORS,
  READER_THEME_COLORS,
  type ShelfTheme,
} from "../../theme";
import { isAndroid } from "../../platform";

const READER_THEME_STYLE_ID = "lyt-reader-theme-style";
export const READER_THEME_SELECTOR = "html:not(#__lyt_0):not(#__lyt_1)";
export const READER_SELECTION_TINT_PROPERTY = "--lyt-reader-selection-tint";
const READER_COLOR_ATTR = "data-lyt-color";

type RgbaColor = { r: number; g: number; b: number; a: number };
type PseudoKind = "first-letter" | "first-line" | "before" | "after";

const PSEUDO_COLOR_ATTRS: Record<PseudoKind, string> = {
  "first-letter": "data-lyt-fl-color",
  "first-line": "data-lyt-fline-color",
  before: "data-lyt-before-color",
  after: "data-lyt-after-color",
};

const PSEUDO_ELEMENT_RE = /::?(first-letter|first-line|before|after)\b/gi;
const DYNAMIC_PSEUDO_CLASS_RE =
  /:(?:link|visited|hover|active|focus|focus-visible|focus-within)\b/gi;
const BASE_ELEMENT_COLOR_SELECTOR =
  'a[href], [color], [style*="color" i], button, input, select, textarea, mark';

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
const docAppliedTheme = new WeakMap<Document, ShelfTheme>();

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

const hexToRgba = (hex: string, alpha: number): string => {
  const raw = hex.replace("#", "").trim();
  const full =
    raw.length === 3
      ? raw
          .split("")
          .map((ch) => ch + ch)
          .join("")
      : raw;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  if (![r, g, b].every(Number.isFinite)) return hex;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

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

const querySelectorSet = (
  root: Element,
  selectors: string[],
): Set<Element> => {
  const matched = new Set<Element>();
  if (selectors.length === 0) return matched;
  try {
    root.querySelectorAll(selectors.join(", ")).forEach((el) => {
      matched.add(el);
    });
  } catch {
    for (const s of selectors) {
      try {
        root.querySelectorAll(s).forEach((el) => matched.add(el));
      } catch {
        // Ignore unsupported selector syntax
      }
    }
  }
  return matched;
};

const buildDocThemeColorCache = (doc: Document): DocThemeColorCache => {
  const win = doc.defaultView;
  const cache: DocThemeColorCache = {
    buckets: [],
    hasFgElement: false,
    fgPseudos: new Set<PseudoKind>(),
  };
  if (!win || !doc.body) return cache;

  // Collect element and pseudo-element selectors declaring color in one stylesheet pass
  const elementColorSelectors = new Set<string>();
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
          PSEUDO_ELEMENT_RE.lastIndex = 0;
          const matches = sel.match(PSEUDO_ELEMENT_RE);
          if (matches) {
            const baseSel =
              sel.replace(PSEUDO_ELEMENT_RE, "").trim() || "*";
            for (const m of matches) {
              const kind = m.replace(/^:+/, "").toLowerCase() as PseudoKind;
              pseudoSelectors[kind].add(baseSel);
            }
            continue;
          }
          const normalizedSel = sel.replace(DYNAMIC_PSEUDO_CLASS_RE, "").trim();
          if (
            normalizedSel === "html" ||
            normalizedSel === "body" ||
            normalizedSel === ":root"
          ) {
            continue;
          }
          elementColorSelectors.add(normalizedSel || "*");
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
      sheet.ownerNode.id?.startsWith("lyt-reader-")
    ) {
      continue;
    }
    try {
      inspectRuleList(sheet.cssRules);
    } catch {
      hasInaccessibleSheet = true;
    }
  }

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

  const recordElementColor = (el: Element) => {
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
  };

  if (hasInaccessibleSheet || elementColorSelectors.has("*")) {
    const walk = (el: Element) => {
      const tag = el.tagName.toLowerCase();
      if (THEME_SKIP_TAGS.has(tag)) return;
      if (el !== doc.body) {
        recordElementColor(el);
      }
      for (let i = 0; i < el.children.length; i++) {
        walk(el.children[i]);
      }
    };
    walk(doc.body);
  } else {
    const candidateSelectors = [
      BASE_ELEMENT_COLOR_SELECTOR,
      ...elementColorSelectors,
    ];
    const matchedElements = querySelectorSet(doc.body, candidateSelectors);
    matchedElements.forEach((el) => {
      if (
        el === doc.body ||
        el === doc.documentElement ||
        THEME_SKIP_TAGS.has(el.tagName.toLowerCase()) ||
        el.closest("svg")
      ) {
        return;
      }
      recordElementColor(el);
    });
  }

  const recordPseudoColor = (el: Element, kind: PseudoKind) => {
    const pcs = win.getComputedStyle(el, `::${kind}`);
    if (
      (kind === "before" || kind === "after") &&
      (!pcs.content || pcs.content === "none")
    ) {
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
    const matched = querySelectorSet(doc.body, selectors);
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

export const setDocumentSelectionTint = (
  doc: Document | null | undefined,
  fill: string | null,
  opacity = 0.3,
) => {
  const root = doc?.documentElement;
  if (!root) return;
  if (!fill) {
    root.style.removeProperty(READER_SELECTION_TINT_PROPERTY);
    return;
  }
  root.style.setProperty(
    READER_SELECTION_TINT_PROPERTY,
    hexToRgba(fill, opacity),
  );
};

export const applyThemeToDocument = (
  doc: Document | null | undefined,
  activeTheme: ShelfTheme,
) => {
  if (!doc?.documentElement) return;

  const themeColors = READER_THEME_COLORS[activeTheme];
  const selectionColors = READER_SELECTION_COLORS[activeTheme];
  const isLightTheme = themeColors.isLight;
  const bg = themeColors.bg;
  const bgRgb = themeColors.bgRgb;
  const fg = themeColors.fg;
  const minContrast = themeColors.minContrast;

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
  if (
    docAppliedTheme.get(doc) === activeTheme &&
    styleEl.isConnected &&
    !styleEl.disabled &&
    styleEl.textContent
  ) {
    return;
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
${READER_THEME_SELECTOR} ::selection {
  background-color: var(${READER_SELECTION_TINT_PROPERTY}, ${hexToRgba(selectionColors.accent, 0.35)}) !important;
}${
  isAndroid
    ? `
${READER_THEME_SELECTOR},
${READER_THEME_SELECTOR} body,
${READER_THEME_SELECTOR} body * {
  -webkit-user-select: none !important;
  user-select: none !important;
  -webkit-touch-callout: none !important;
}`
    : ""
}
`.trim();
  docAppliedTheme.set(doc, activeTheme);
};