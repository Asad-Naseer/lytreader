import type { Book, ReaderSyncUpdate } from "../App";
import { useRef, useState, useEffect, useLayoutEffect } from "react";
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
  PIPER_VOICE_ID,
  TTS_SPEED_OPTIONS,
  TTS_SPEED_STORAGE_KEY,
  clearSentenceHighlight,
  extractChapterSentences,
  findSentenceIndexAtPoint,
  findStartingSentenceIndex,
  highlightSentenceRange,
  scrollSentenceIntoView,
  type ReadAloudSentence,
} from "../utils/readAloud";
import type {
  WorkerInMessage,
  WorkerOutMessage,
} from "../utils/piperTtsWorker";

interface readerProps {
  bookData: Book;
  onClose: () => void;
  syncUpdate?: ReaderSyncUpdate | null;
  showKeybinds?: boolean;
  onOpenKeybinds?: () => void;
  onCloseKeybinds?: () => void;
  onThemeChange?: (theme: "dark" | "light") => void;
}

interface tocItem {
  id: string;
  href: string;
  label: string;
  subitems?: tocItem[];
}

interface highlightItem {
  cfi: string;
  text: string;
  chapter?: string;
  percentage?: number;
  color?: HighlightColor;
  colorUpdatedAt?: number;
  note?: string;
  noteUpdatedAt?: number;
  createdAt?: number;
}

interface SearchResult {
  cfi: string;
  excerpt: string;
  chapter: string;
  percentage?: number;
}

interface ParsedCfiStep {
  index: number;
  indirection: boolean;
}

interface ParsedPointCfi {
  steps: ParsedCfiStep[];
  charOffset: number;
  temporalOffset: number;
  spatialX: number;
  spatialY: number;
}

interface ParsedCfiRange {
  start: ParsedPointCfi;
  end: ParsedPointCfi;
}

const HIGHLIGHT_COLORS: HighlightColor[] = ["blue", "orange", "pink"];

const HIGHLIGHT_COLOR_CONFIG: Record<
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
};

const SILENT_WAV_DATA_URI =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

const normalizeHighlightColor = (color: unknown): HighlightColor =>
  color === "orange" || color === "pink" || color === "blue" ? color : "blue";

const unwrapCfi = (cfi: string): string => {
  const trimmed = cfi.trim();
  const match = /^epubcfi\((.*)\)$/i.exec(trimmed);
  return match ? match[1] : trimmed;
};

const splitCfiTopLevelCommas = (core: string): string[] => {
  const parts: string[] = [];
  let start = 0;
  let bracketDepth = 0;

  for (let i = 0; i < core.length; i++) {
    const ch = core[i];
    if (ch === "^" && i + 1 < core.length) {
      i++;
      continue;
    }
    if (ch === "[") {
      bracketDepth++;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
    } else if (ch === "," && bracketDepth === 0) {
      parts.push(core.slice(start, i));
      start = i + 1;
    }
  }

  parts.push(core.slice(start));
  return parts;
};

const parsePointCfi = (pointStr: string): ParsedPointCfi | null => {
  const s = pointStr.trim();
  if (!s) return null;

  const steps: ParsedCfiStep[] = [];
  let charOffset = -1;
  let temporalOffset = -1;
  let spatialX = -1;
  let spatialY = -1;

  const skipAssertions = (pos: number): number => {
    let i = pos;
    while (i < s.length && s[i] === "[") {
      i++;
      while (i < s.length) {
        if (s[i] === "^" && i + 1 < s.length) {
          i += 2;
          continue;
        }
        if (s[i] === "]") {
          i++;
          break;
        }
        i++;
      }
    }
    return i;
  };

  const readDigits = (pos: number): { value: number; next: number } | null => {
    let end = pos;
    while (end < s.length && s[end] >= "0" && s[end] <= "9") {
      end++;
    }
    if (end === pos) return null;
    return { value: Number(s.slice(pos, end)), next: end };
  };

  const readDecimal = (pos: number): { value: number; next: number } | null => {
    let end = pos;
    let seenDot = false;
    while (end < s.length) {
      const ch = s[end];
      if (ch >= "0" && ch <= "9") {
        end++;
      } else if (ch === "." && !seenDot) {
        seenDot = true;
        end++;
      } else {
        break;
      }
    }
    if (end === pos || s.slice(pos, end) === ".") return null;
    return { value: Number(s.slice(pos, end)), next: end };
  };

  let i = 0;
  while (i < s.length) {
    let indirection = false;
    if (s[i] === "!") {
      indirection = true;
      i++;
      if (i < s.length && s[i] === "/") {
        i++;
      }
    } else if (s[i] === "/") {
      i++;
    } else {
      break;
    }

    const stepNum = readDigits(i);
    if (!stepNum) return null;
    steps.push({ index: stepNum.value, indirection });
    i = skipAssertions(stepNum.next);

    while (i < s.length && (s[i] === ":" || s[i] === "~" || s[i] === "@")) {
      const marker = s[i];
      i++;
      if (marker === ":") {
        const off = readDigits(i);
        if (!off) return null;
        charOffset = off.value;
        i = skipAssertions(off.next);
      } else if (marker === "~") {
        const t = readDecimal(i);
        if (!t) return null;
        temporalOffset = t.value;
        i = skipAssertions(t.next);
      } else if (marker === "@") {
        const x = readDecimal(i);
        if (!x || s[x.next] !== ":") return null;
        const y = readDecimal(x.next + 1);
        if (!y) return null;
        spatialX = x.value;
        spatialY = y.value;
        i = skipAssertions(y.next);
      }
    }
  }

  if (steps.length === 0 || i !== s.length) {
    return null;
  }

  return { steps, charOffset, temporalOffset, spatialX, spatialY };
};

const parseCfiRange = (cfi: string): ParsedCfiRange | null => {
  const core = unwrapCfi(cfi);
  if (!core) return null;

  const parts = splitCfiTopLevelCommas(core);
  if (parts.length === 1) {
    const point = parsePointCfi(parts[0]);
    return point ? { start: point, end: point } : null;
  }

  if (parts.length === 3) {
    const [base, startRel, endRel] = parts;
    const start = parsePointCfi(base + startRel);
    const end = parsePointCfi(base + endRel);
    if (start && end) {
      return { start, end };
    }
    if (start) {
      return { start, end: start };
    }
  }

  if (parts.length === 2) {
    const first = parsePointCfi(parts[0]);
    const second = parsePointCfi(parts[1]);
    if (first && second) {
      return { start: first, end: second };
    }
    const combined = parsePointCfi(parts[0] + parts[1]);
    if (combined) {
      return { start: combined, end: combined };
    }
    if (first) {
      return { start: first, end: first };
    }
  }

  return null;
};

const comparePointCfis = (a: ParsedPointCfi, b: ParsedPointCfi): number => {
  const minLen = Math.min(a.steps.length, b.steps.length);
  for (let i = 0; i < minLen; i++) {
    if (a.steps[i].index !== b.steps[i].index) {
      return a.steps[i].index - b.steps[i].index;
    }
    if (a.steps[i].indirection !== b.steps[i].indirection) {
      return a.steps[i].indirection ? 1 : -1;
    }
  }
  if (a.steps.length !== b.steps.length) {
    return a.steps.length - b.steps.length;
  }
  if (a.charOffset !== b.charOffset) {
    return a.charOffset - b.charOffset;
  }
  if (a.temporalOffset !== b.temporalOffset) {
    return a.temporalOffset - b.temporalOffset;
  }
  if (a.spatialY !== b.spatialY) {
    return a.spatialY - b.spatialY;
  }
  if (a.spatialX !== b.spatialX) {
    return a.spatialX - b.spatialX;
  }
  return 0;
};

const compareCfis = (aCfi: string, bCfi: string): number => {
  const parsedA = parseCfiRange(aCfi);
  const parsedB = parseCfiRange(bCfi);

  if (!parsedA && !parsedB) {
    return aCfi.localeCompare(bCfi, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  }
  if (!parsedA) return -1;
  if (!parsedB) return 1;

  const startCmp = comparePointCfis(parsedA.start, parsedB.start);
  if (startCmp !== 0) return startCmp;

  return comparePointCfis(parsedA.end, parsedB.end);
};

const sortHighlightsDescending = (items: highlightItem[]): highlightItem[] =>
  [...items].sort((a, b) => compareCfis(b.cfi, a.cfi));

export default function Reader({
  bookData,
  onClose,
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
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const searchIdRef = useRef<number>(0);
  const [backwardsOnly, setBackwardsOnly] = useState<boolean>(false);
  const prevSearchQueryRef = useRef<string>("");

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
  const syncAppliedFontSizeRef = useRef<boolean>(false);
  const syncAppliedThemeRef = useRef<boolean>(false);

  const viewerRef = useRef<HTMLDivElement>(null);
  const readerContainerRef = useRef<HTMLDivElement>(null);
  const contextCardRef = useRef<HTMLDivElement>(null);
  const [contextCardAnchor, setContextCardAnchor] = useState<{
    x: number;
    top: number;
    bottom: number;
  } | null>(null);
  const [contextCardCoords, setContextCardCoords] = useState<{
    left: number;
    top: number;
  } | null>(null);

  const locationsPromiseRef = useRef<Promise<any> | null>(null);
  const pendingHighlight = useRef<{ cfi: string; contents: any } | null>(null);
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

  const [selectionText, setSelectionText] = useState<string>("");
  const bookHighlightsKey = `highlights-${bookData.id}`;
  const bookLocationsKey = `locations-${bookData.id}`;

  const [highlightsList, setHighlightsList] = useState<highlightItem[]>([]);
  const [highlightsSearch, setHighlightsSearch] = useState<string>("");
  const [deleteMenu, setDeleteMenu] = useState<{
    cfi: string;
    hasNote?: boolean;
    color: HighlightColor;
    showColors?: boolean;
  } | null>(null);
  const highlightsByCfiRef = useRef<Map<string, highlightItem>>(new Map());
  const [noteModal, setNoteModal] = useState<{
    cfi: string;
    highlightText: string;
    initialNote: string;
  } | null>(null);
  const [noteDraft, setNoteDraft] = useState<string>("");
  const noteTextareaRef = useRef<HTMLTextAreaElement>(null);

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
  const [photosList, setPhotosList] = useState<string[]>([]);
  const [photosLoading, setPhotosLoading] = useState<boolean>(false);
  const photoBlobUrlsRef = useRef<string[]>([]);
  const [toc, setToc] = useState<tocItem[]>([]);

  const highlightQuery = searchQuery.trim();
  const safeRegex = highlightQuery
    ? new RegExp(
        `(${highlightQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`,
        "gi",
      )
    : null;

  const [fontSize, setFontSize] = useState<number>(100);
  const [showFontMenu, setShowFontMenu] = useState<boolean>(false);
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const themeRef = useRef<"dark" | "light">(theme);
  themeRef.current = theme;

  // Read Aloud (Piper TTS) states & refs
  const [ttsBarOpen, setTtsBarOpen] = useState<boolean>(false);
  const [ttsIsPlaying, setTtsIsPlaying] = useState<boolean>(false);
  const [ttsStage, setTtsStage] = useState<
    "idle" | "downloading" | "loading" | "synthesizing" | "playing"
  >("idle");
  const [ttsDownloadPercent, setTtsDownloadPercent] = useState<number | null>(
    null,
  );
  const [ttsSpeed, setTtsSpeed] = useState<number>(1);
  const [ttsError, setTtsError] = useState<string | null>(null);

  const ttsWorkerRef = useRef<Worker | null>(null);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const ttsAudioUnlockedRef = useRef<boolean>(false);
  const ttsActiveBlobUrlRef = useRef<string | null>(null);
  const ttsSessionGenRef = useRef<number>(0);
  const ttsNextRequestIdRef = useRef<number>(0);
  const ttsMinValidReqIdRef = useRef<number>(0);
  const ttsPendingPromisesRef = useRef<
    Map<
      number,
      {
        resolve: (buf: ArrayBuffer) => void;
        reject: (err: Error) => void;
      }
    >
  >(new Map());
  const ttsPrefetchMapRef = useRef<Map<string, Promise<ArrayBuffer>>>(
    new Map(),
  );
  const ttsSentencesRef = useRef<ReadAloudSentence[]>([]);
  const ttsDocRef = useRef<Document | null>(null);
  const ttsIndexRef = useRef<number>(0);
  const ttsChapterRunIdRef = useRef<number>(0);
  const ttsSpeedRef = useRef<number>(1);
  const ttsIsPlayingRef = useRef<boolean>(false);
  const ttsBarOpenRef = useRef<boolean>(false);
  const ttsUserChangedSpeedRef = useRef<boolean>(false);
  const ttsBookTitleRef = useRef<string>("");
  const lastTtsKeyStepAtRef = useRef<number>(0);

  ttsSpeedRef.current = ttsSpeed;
  ttsIsPlayingRef.current = ttsIsPlaying;
  ttsBarOpenRef.current = ttsBarOpen;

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
  const onOpenKeybindsRef = useRef<() => void>(() => {});
  onOpenKeybindsRef.current = onOpenKeybinds ?? (() => {});
  const onCloseKeybindsRef = useRef<() => void>(() => {});
  onCloseKeybindsRef.current = onCloseKeybinds ?? (() => {});
  const handleCloseRef = useRef<() => Promise<void> | void>(() => {});
  const toggleThemeRef = useRef<() => void>(() => {});
  const closeNoteModalRef = useRef<() => void>(() => {});
  const scrollReaderByPercentRef = useRef<
    (fraction: number, isRepeat?: boolean) => void
  >(() => {});
  const scrollAnimTargetRef = useRef<{
    el: Element | Window;
    targetTop: number;
    setAt: number;
  } | null>(null);

  useEffect(() => {
    onThemeChange?.(theme);
  }, [theme, onThemeChange]);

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

  // --- Read Aloud (Piper TTS) helpers ---

  const getActiveReaderDoc = (): Document | null => {
    const iframeDoc =
      viewerRef.current?.querySelector("iframe")?.contentDocument ?? null;
    if (iframeDoc?.body) return iframeDoc;
    return activeContentsRef.current?.document ?? null;
  };

  const revokeTtsActiveBlobUrl = () => {
    if (ttsActiveBlobUrlRef.current) {
      URL.revokeObjectURL(ttsActiveBlobUrlRef.current);
      ttsActiveBlobUrlRef.current = null;
    }
  };

  const ensureTtsAudioElement = (): HTMLAudioElement => {
    if (!ttsAudioRef.current) {
      const audio = new Audio();
      audio.preload = "auto";
      ttsAudioRef.current = audio;
    }
    return ttsAudioRef.current;
  };

  const unlockTtsAudio = () => {
    const audio = ensureTtsAudioElement();
    if (ttsAudioUnlockedRef.current) return;
    if (!audio.paused && audio.src) return;
    try {
      audio.src = SILENT_WAV_DATA_URI;
      const playPromise = audio.play();
      if (playPromise) {
        playPromise
          .then(() => {
            ttsAudioUnlockedRef.current = true;
          })
          .catch(() => {});
      }
    } catch {
      // Ignore audio unlock errors
    }
  };

  const cancelPendingTtsWork = () => {
    ttsSessionGenRef.current += 1;
    ttsMinValidReqIdRef.current = ttsNextRequestIdRef.current + 1;

    if (ttsWorkerRef.current) {
      const cancelMsg: WorkerInMessage = {
        type: "cancel",
        minRequestId: ttsMinValidReqIdRef.current,
      };
      ttsWorkerRef.current.postMessage(cancelMsg);
    }

    ttsPendingPromisesRef.current.forEach(({ reject }) => {
      reject(new Error("CANCELLED"));
    });
    ttsPendingPromisesRef.current.clear();
    ttsPrefetchMapRef.current.clear();

    const audio = ttsAudioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    revokeTtsActiveBlobUrl();
  };

  const ensureTtsWorker = (): Worker => {
    if (ttsWorkerRef.current) return ttsWorkerRef.current;

    const worker = new Worker(
      new URL("../utils/piperTtsWorker.ts", import.meta.url),
      { type: "module" },
    );

    worker.onmessage = (event: MessageEvent<WorkerOutMessage>) => {
      const msg = event.data;
      if (msg.requestId < ttsMinValidReqIdRef.current) {
        return;
      }

      if (msg.type === "status") {
        if (msg.stage === "downloading") {
          setTtsStage("downloading");
          setTtsDownloadPercent(0);
        } else if (msg.stage === "loading") {
          setTtsStage("loading");
          setTtsDownloadPercent(null);
        } else if (msg.stage === "ready") {
          setTtsDownloadPercent(null);
          if (ttsIsPlayingRef.current) {
            setTtsStage("synthesizing");
          }
        }
        return;
      }

      if (msg.type === "progress") {
        setTtsStage("downloading");
        setTtsDownloadPercent(msg.percent);
        return;
      }

      if (msg.type === "result") {
        const pending = ttsPendingPromisesRef.current.get(msg.requestId);
        if (pending) {
          ttsPendingPromisesRef.current.delete(msg.requestId);
          pending.resolve(msg.buffer);
        }
        return;
      }

      if (msg.type === "error") {
        const pending = ttsPendingPromisesRef.current.get(msg.requestId);
        if (pending) {
          ttsPendingPromisesRef.current.delete(msg.requestId);
          pending.reject(new Error(msg.message));
        }
      }
    };

    worker.onerror = () => {
      const err = new Error("Read Aloud speech engine encountered an error.");
      ttsPendingPromisesRef.current.forEach(({ reject }) => reject(err));
      ttsPendingPromisesRef.current.clear();
      ttsPrefetchMapRef.current.clear();
      setTtsIsPlaying(false);
      setTtsStage("idle");
      setTtsDownloadPercent(null);
      setTtsError(err.message);
    };

    ttsWorkerRef.current = worker;
    return worker;
  };

  const requestSentenceSynthesis = (text: string): Promise<ArrayBuffer> => {
    const worker = ensureTtsWorker();
    const requestId = ++ttsNextRequestIdRef.current;

    return new Promise<ArrayBuffer>((resolve, reject) => {
      ttsPendingPromisesRef.current.set(requestId, { resolve, reject });
      const msg: WorkerInMessage = {
        type: "synthesize",
        requestId,
        voiceId: PIPER_VOICE_ID,
        text,
      };
      worker.postMessage(msg);
    });
  };

  const getOrPrefetchSentenceAudio = (
    chapterRunId: number,
    index: number,
  ): Promise<ArrayBuffer> | null => {
    const sentence = ttsSentencesRef.current[index];
    if (!sentence) return null;

    const key = `${chapterRunId}::${index}`;
    const cached = ttsPrefetchMapRef.current.get(key);
    if (cached) return cached;

    // Prune older entries so RAM stays bounded during long reading sessions
    for (const existingKey of Array.from(ttsPrefetchMapRef.current.keys())) {
      const parts = existingKey.split("::");
      const existingRun = Number(parts[0]);
      const existingIdx = Number(parts[1]);
      if (existingRun !== chapterRunId || existingIdx < index - 1) {
        ttsPrefetchMapRef.current.delete(existingKey);
      }
    }

    const promise = requestSentenceSynthesis(sentence.speechText).catch(
      (err) => {
        ttsPrefetchMapRef.current.delete(key);
        throw err;
      },
    );
    ttsPrefetchMapRef.current.set(key, promise);
    return promise;
  };

  const isRangeNearViewport = (
    range: Range | null | undefined,
    doc: Document | null | undefined,
  ): boolean => {
    if (!range || !viewerRef.current || !doc?.defaultView) return false;
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;

    const epubContainer = viewerRef.current.querySelector(
      ".epub-container",
    ) as HTMLElement | null;
    const viewportEl = epubContainer || viewerRef.current;
    const viewportRect = viewportEl.getBoundingClientRect();
    const iframeEl = doc.defaultView.frameElement as HTMLElement | null;
    const offsetTop = iframeEl ? iframeEl.getBoundingClientRect().top : 0;

    const topInView = offsetTop + rect.top - viewportRect.top;
    const bottomInView = offsetTop + rect.bottom - viewportRect.top;
    return bottomInView > -120 && topInView < viewportRect.height + 120;
  };

  const prepareChapterSentences = (
    doc: Document,
    pickFromViewport: boolean,
  ): number => {
    const sentences = extractChapterSentences(doc);
    ttsDocRef.current = doc;
    ttsSentencesRef.current = sentences;
    ttsChapterRunIdRef.current += 1;
    ttsPrefetchMapRef.current.clear();

    const startIdx = pickFromViewport
      ? findStartingSentenceIndex(sentences, viewerRef.current, doc)
      : 0;
    ttsIndexRef.current = startIdx;
    return startIdx;
  };

  const pauseReadAloud = (clearChapterSentences = false) => {
    cancelPendingTtsWork();
    setTtsIsPlaying(false);
    setTtsStage("idle");
    setTtsDownloadPercent(null);

    if (clearChapterSentences) {
      clearSentenceHighlight(ttsDocRef.current);
      ttsSentencesRef.current = [];
      ttsDocRef.current = null;
      ttsIndexRef.current = 0;
    }
  };

  const closeReadAloud = () => {
    cancelPendingTtsWork();
    clearSentenceHighlight(ttsDocRef.current);
    ttsSentencesRef.current = [];
    ttsDocRef.current = null;
    ttsIndexRef.current = 0;
    setTtsIsPlaying(false);
    setTtsStage("idle");
    setTtsDownloadPercent(null);
    setTtsError(null);
    setTtsBarOpen(false);
  };

  const terminateTtsEngine = () => {
    cancelPendingTtsWork();
    clearSentenceHighlight(ttsDocRef.current);
    ttsSentencesRef.current = [];
    ttsDocRef.current = null;
    ttsIndexRef.current = 0;

    if (ttsWorkerRef.current) {
      ttsWorkerRef.current.terminate();
      ttsWorkerRef.current = null;
    }

    if (ttsAudioRef.current) {
      ttsAudioRef.current.onended = null;
      ttsAudioRef.current.onerror = null;
      ttsAudioRef.current.pause();
      ttsAudioRef.current.removeAttribute("src");
      ttsAudioRef.current = null;
    }
    ttsAudioUnlockedRef.current = false;
  };

  const advanceToNextChapterForTts = async (
    prevDoc: Document | null,
    expectedGen: number,
  ): Promise<Document | null> => {
    if (!rendition || !book) return null;

    const currentLoc = rendition.currentLocation?.() as any;
    const totalSpineItems = book.spine?.spineItems?.length ?? 0;
    const currentSpineIndex = currentLoc?.start?.index;
    if (
      totalSpineItems > 0 &&
      typeof currentSpineIndex === "number" &&
      currentSpineIndex >= totalSpineItems - 1
    ) {
      return null;
    }

    hasUserInputRef.current = true;
    scrollAnimTargetRef.current = null;

    let settled = false;
    let cleanupWait: () => void = () => {};

    const renderedPromise = new Promise<Document | null>((resolve) => {
      const onRendered = (_section: unknown, contents: any) => {
        const doc =
          contents?.document ||
          viewerRef.current?.querySelector("iframe")?.contentDocument ||
          null;
        if (doc && doc !== prevDoc) {
          settled = true;
          cleanupWait?.();
          resolve(doc);
        }
      };

      const timeoutId = setTimeout(() => {
        if (!settled) {
          settled = true;
          cleanupWait?.();
          const fallbackDoc =
            viewerRef.current?.querySelector("iframe")?.contentDocument || null;
          resolve(fallbackDoc && fallbackDoc !== prevDoc ? fallbackDoc : null);
        }
      }, 2500);

      cleanupWait = () => {
        clearTimeout(timeoutId);
        rendition.off("rendered", onRendered);
      };

      rendition.on("rendered", onRendered);
    });

    try {
      await rendition.next();
    } catch {
      cleanupWait?.();
      return null;
    }

    if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
      cleanupWait?.();
      return null;
    }

    const immediateDoc =
      viewerRef.current?.querySelector("iframe")?.contentDocument || null;
    if (immediateDoc && immediateDoc !== prevDoc && immediateDoc.body) {
      cleanupWait?.();
      return immediateDoc;
    }

    return renderedPromise;
  };

  const playSentenceAt = async (index: number, expectedGen: number) => {
    if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
      return;
    }

    // Handle reaching the end of the current chapter -> advance chapters seamlessly
    if (index >= ttsSentencesRef.current.length) {
      clearSentenceHighlight(ttsDocRef.current);

      let nextDoc = await advanceToNextChapterForTts(
        ttsDocRef.current,
        expectedGen,
      );
      if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
        return;
      }

      // Skip blank / image-only divider sections (up to 5)
      let hops = 0;
      while (nextDoc && hops < 5) {
        await new Promise((r) => setTimeout(r, 80));
        if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
          return;
        }
        prepareChapterSentences(nextDoc, false);
        if (ttsSentencesRef.current.length > 0) {
          break;
        }
        hops += 1;
        nextDoc = await advanceToNextChapterForTts(nextDoc, expectedGen);
        if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
          return;
        }
      }

      if (!nextDoc || ttsSentencesRef.current.length === 0) {
        setTtsIsPlaying(false);
        setTtsStage("idle");
        setTtsDownloadPercent(null);
        return;
      }

      index = 0;
    }

    const sentence = ttsSentencesRef.current[index];
    if (!sentence) {
      setTtsIsPlaying(false);
      setTtsStage("idle");
      return;
    }

    ttsIndexRef.current = index;
    const doc = ttsDocRef.current;
    const chapterRunId = ttsChapterRunIdRef.current;

    highlightSentenceRange(doc, sentence.range, themeRef.current === "light");
    scrollSentenceIntoView(sentence.range, viewerRef.current, doc);

    setTtsError(null);
    setTtsStage((prev) =>
      prev === "downloading" || prev === "loading" ? prev : "synthesizing",
    );

    const synthPromise = getOrPrefetchSentenceAudio(chapterRunId, index);
    if (!synthPromise) {
      setTtsIsPlaying(false);
      setTtsStage("idle");
      return;
    }

    // Look-ahead prefetch for the next sentence while this one prepares/plays
    if (index + 1 < ttsSentencesRef.current.length) {
      void getOrPrefetchSentenceAudio(chapterRunId, index + 1);
    }

    let wavBuffer: ArrayBuffer;
    try {
      wavBuffer = await synthPromise;
    } catch (err: unknown) {
      if (
        expectedGen !== ttsSessionGenRef.current ||
        isClosingRef.current ||
        (err instanceof Error && err.message === "CANCELLED")
      ) {
        return;
      }

      const message =
        err instanceof Error ? err.message : "Failed to generate voice audio.";
      const lower = message.toLowerCase();
      if (
        lower.includes("fetch") ||
        lower.includes("network") ||
        lower.includes("download") ||
        lower.includes("failed to load")
      ) {
        setTtsError("Could not download voice. Check your internet connection.");
        setTtsIsPlaying(false);
        setTtsStage("idle");
        setTtsDownloadPercent(null);
        return;
      }

      // Skip isolated unpronounceable text edge cases cleanly
      void playSentenceAt(index + 1, expectedGen);
      return;
    }

    if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
      return;
    }

    const audio = ensureTtsAudioElement();
    revokeTtsActiveBlobUrl();
    const blobUrl = URL.createObjectURL(
      new Blob([wavBuffer], { type: "audio/wav" }),
    );
    ttsActiveBlobUrlRef.current = blobUrl;

    audio.onended = () => {
      if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
        return;
      }
      revokeTtsActiveBlobUrl();
      void playSentenceAt(index + 1, expectedGen);
    };

    audio.onerror = () => {
      if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
        return;
      }
      revokeTtsActiveBlobUrl();
      void playSentenceAt(index + 1, expectedGen);
    };

    audio.src = blobUrl;
    audio.defaultPlaybackRate = ttsSpeedRef.current;
    audio.playbackRate = ttsSpeedRef.current;

    try {
      setTtsStage("playing");
      setTtsDownloadPercent(null);
      await audio.play();
    } catch (err: unknown) {
      if (expectedGen !== ttsSessionGenRef.current || isClosingRef.current) {
        return;
      }
      const msg =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Tap Play to resume audio."
          : "Audio playback was interrupted.";
      setTtsError(msg);
      setTtsIsPlaying(false);
      setTtsStage("idle");
    }
  };

  const jumpTtsToSentence = (targetIdx: number) => {
    unlockTtsAudio();
    hasUserInputRef.current = true;
    setTtsError(null);
    if (targetIdx < 0 || targetIdx >= ttsSentencesRef.current.length) {
      return;
    }
    cancelPendingTtsWork();
    const gen = ttsSessionGenRef.current;
    setTtsIsPlaying(true);
    void playSentenceAt(targetIdx, gen);
  };

  const startOrResumeReadAloud = () => {
    unlockTtsAudio();
    hasUserInputRef.current = true;
    setTtsBarOpen(true);
    setTtsError(null);

    const activeDoc = getActiveReaderDoc();
    if (!activeDoc) {
      setTtsError("Chapter is still loading. Try again in a moment.");
      return;
    }

    let targetIndex = ttsIndexRef.current;
    const sameDoc = ttsDocRef.current === activeDoc;
    const hasSentences = ttsSentencesRef.current.length > 0;
    const currentSentence = hasSentences
      ? ttsSentencesRef.current[targetIndex]
      : undefined;

    if (
      !sameDoc ||
      !hasSentences ||
      !currentSentence ||
      !isRangeNearViewport(currentSentence.range, activeDoc)
    ) {
      targetIndex = prepareChapterSentences(activeDoc, true);
    }

    if (ttsSentencesRef.current.length === 0) {
      setTtsError("No readable text found in this section.");
      setTtsIsPlaying(false);
      setTtsStage("idle");
      return;
    }

    cancelPendingTtsWork();
    const gen = ttsSessionGenRef.current;
    setTtsIsPlaying(true);
    void playSentenceAt(targetIndex, gen);
  };

  const handleOpenReadAloud = () => {
    setShowFontMenu(false);
    setShowHeaderFooter(false);
    if (ttsBarOpenRef.current && ttsIsPlayingRef.current) {
      return;
    }
    startOrResumeReadAloud();
  };

  const handleToggleTtsPlayPause = () => {
    if (ttsIsPlayingRef.current) {
      pauseReadAloud(false);
      return;
    }
    startOrResumeReadAloud();
  };

  const handleStepTtsSentence = (delta: -1 | 1) => {
    hasUserInputRef.current = true;
    const activeDoc = getActiveReaderDoc();
    if (!activeDoc) return;

    if (ttsDocRef.current !== activeDoc || ttsSentencesRef.current.length === 0) {
      prepareChapterSentences(activeDoc, true);
    }

    if (ttsSentencesRef.current.length === 0) return;

    const currentIdx = ttsIndexRef.current;
    const nextIdx =
      delta < 0 ? Math.max(0, currentIdx - 1) : currentIdx + 1;

    if (ttsIsPlayingRef.current) {
      unlockTtsAudio();
      cancelPendingTtsWork();
      void playSentenceAt(nextIdx, ttsSessionGenRef.current);
      return;
    }

    // When paused, let user step visually through sentences
    const clampedIdx = Math.min(
      Math.max(0, nextIdx),
      ttsSentencesRef.current.length - 1,
    );
    ttsIndexRef.current = clampedIdx;
    const sentence = ttsSentencesRef.current[clampedIdx];
    if (sentence) {
      highlightSentenceRange(
        ttsDocRef.current,
        sentence.range,
        themeRef.current === "light",
      );
      scrollSentenceIntoView(sentence.range, viewerRef.current, ttsDocRef.current);
    }
  };

  const cycleTtsSpeed = () => {
    ttsUserChangedSpeedRef.current = true;
    const idx = TTS_SPEED_OPTIONS.indexOf(
      ttsSpeed as (typeof TTS_SPEED_OPTIONS)[number],
    );
    const nextSpeed = TTS_SPEED_OPTIONS[(idx + 1) % TTS_SPEED_OPTIONS.length];
    setTtsSpeed(nextSpeed);
    ttsSpeedRef.current = nextSpeed;
    if (ttsAudioRef.current) {
      ttsAudioRef.current.defaultPlaybackRate = nextSpeed;
      ttsAudioRef.current.playbackRate = nextSpeed;
    }
    void localforage.setItem(TTS_SPEED_STORAGE_KEY, nextSpeed);
  };

  const ttsToggleRef = useRef<() => void>(() => {});
  const ttsStepRef = useRef<(delta: -1 | 1) => void>(() => {});
  const ttsCloseRef = useRef<() => void>(() => {});
  const jumpTtsToSentenceRef = useRef<(targetIdx: number) => void>(() => {});
  ttsToggleRef.current = handleToggleTtsPlayPause;
  ttsStepRef.current = handleStepTtsSentence;
  ttsCloseRef.current = closeReadAloud;
  jumpTtsToSentenceRef.current = jumpTtsToSentence;

  // Keep active sentence highlight aligned after font size or theme changes
  useEffect(() => {
    if (!ttsBarOpen) return;
    const doc = ttsDocRef.current;
    const sentence = ttsSentencesRef.current[ttsIndexRef.current];
    if (!doc || !sentence) return;

    const timer = setTimeout(() => {
      if (ttsDocRef.current === doc) {
        highlightSentenceRange(doc, sentence.range, theme === "light");
      }
    }, 60);

    return () => clearTimeout(timer);
  }, [fontSize, theme, ttsBarOpen]);

  // Sync MediaSession metadata & lock-screen / headset playback controls
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;

    if (!ttsBarOpen) {
      try {
        navigator.mediaSession.playbackState = "none";
        navigator.mediaSession.setActionHandler("play", null);
        navigator.mediaSession.setActionHandler("pause", null);
        navigator.mediaSession.setActionHandler("previoustrack", null);
        navigator.mediaSession.setActionHandler("nexttrack", null);
        navigator.mediaSession.setActionHandler("stop", null);
      } catch {
        // Ignore unsupported actions
      }
      return;
    }

    try {
      if (typeof MediaMetadata !== "undefined") {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: ttsBookTitleRef.current || "LytReader",
          artist: currentChapter || "Read Aloud",
          album: "LytReader",
        });
      }
      navigator.mediaSession.playbackState = ttsIsPlaying
        ? "playing"
        : "paused";
      navigator.mediaSession.setActionHandler("play", () => {
        if (!ttsIsPlayingRef.current) ttsToggleRef.current();
      });
      navigator.mediaSession.setActionHandler("pause", () => {
        if (ttsIsPlayingRef.current) ttsToggleRef.current();
      });
      navigator.mediaSession.setActionHandler("previoustrack", () => {
        ttsStepRef.current(-1);
      });
      navigator.mediaSession.setActionHandler("nexttrack", () => {
        ttsStepRef.current(1);
      });
      navigator.mediaSession.setActionHandler("stop", () => {
        ttsCloseRef.current();
      });
    } catch {
      // Ignore MediaSession errors on restricted browsers
    }
  }, [ttsBarOpen, ttsIsPlaying, currentChapter]);

  useEffect(() => {
    return () => {
      if (syncNoticeTimerRef.current) {
        clearTimeout(syncNoticeTimerRef.current);
        syncNoticeTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!noteModal) return;
    const t = setTimeout(() => {
      noteTextareaRef.current?.focus();
    }, 20);
    return () => clearTimeout(t);
  }, [noteModal]);

  // 1. Load saved font size, reader theme, and local Read Aloud speed on initial mount
  useEffect(() => {
    let cancelled = false;
    const loadSavedSettings = async () => {
      const savedFontSize =
        await localforage.getItem<number>("reader-font-size");
      if (!cancelled && !syncAppliedFontSizeRef.current && savedFontSize) {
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
      const savedSpeed = await localforage.getItem<number>(
        TTS_SPEED_STORAGE_KEY,
      );
      if (
        !cancelled &&
        !ttsUserChangedSpeedRef.current &&
        typeof savedSpeed === "number" &&
        TTS_SPEED_OPTIONS.includes(
          savedSpeed as (typeof TTS_SPEED_OPTIONS)[number],
        )
      ) {
        setTtsSpeed(savedSpeed);
        ttsSpeedRef.current = savedSpeed;
      }
    };
    loadSavedSettings();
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

  const openContextMenuForSelection = (
    cfiRange: string,
    contents: any,
    range: Range,
    text: string,
  ) => {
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
    setShowHeaderFooter(true);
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

  const getCardAnchorFromRect = (
    rect: DOMRect | null | undefined,
    iframeEl: Element | null | undefined,
  ): { x: number; top: number; bottom: number } | null => {
    const container = readerContainerRef.current;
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
  ): { x: number; top: number; bottom: number } | null => {
    const container = readerContainerRef.current;
    if (!container) return null;

    const containerRect = container.getBoundingClientRect();
    const iframeRect = iframeEl?.getBoundingClientRect();
    const x = (iframeRect ? iframeRect.left : 0) + clientX - containerRect.left;
    const y = (iframeRect ? iframeRect.top : 0) + clientY - containerRect.top;

    return { x, top: y, bottom: y };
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
        setShowHeaderFooter(true);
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
    const savedHighlights: highlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const nextMap = new Map<string, highlightItem>();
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

    if (typeof update.fontSize === "number") {
      syncAppliedFontSizeRef.current = true;
      targetRendition.themes.fontSize(`${update.fontSize}%`);
      setFontSize(update.fontSize);
      updatedItems.push("font size");
    }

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
    highlightClickClaimedRef.current = false;
    lastTapDocRef.current = null;
    lastSelectedAtRef.current = 0;
    isMouseDownRef.current = false;
    isTouchSelectingRef.current = false;
    activeContentsRef.current = null;
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;
    lastSelectionChangeAtRef.current = 0;
    clearSelectionCommitTimer();
    clearSelectionEmptyTimer();

    let isDestroyed = false;

    localforage
      .getItem<highlightItem[]>(`highlights-${bookData.id}`)
      .then((saved) => {
        if (isDestroyed || !Array.isArray(saved)) return;
        const map = new Map<string, highlightItem>();
        for (const h of saved) {
          map.set(h.cfi, h);
        }
        highlightsByCfiRef.current = map;
      })
      .catch(() => {});

    const viewerEl = viewerRef.current;
    let viewerTouchStart: { x: number; y: number } | null = null;

    const handleViewerScroll = () => {
      if (highlightGestureRef.current.activeTouch) {
        highlightGestureRef.current.movedOrScrolled = true;
      }
    };
    const handleViewerWheel = () => {
      scrollAnimTargetRef.current = null;
      if (hasCompletedInitialDisplayRef.current) {
        hasUserInputRef.current = true;
      }
    };
    const handleViewerMouseDown = (e: MouseEvent) => {
      scrollAnimTargetRef.current = null;
      if (!hasCompletedInitialDisplayRef.current) return;
      const epubContainer = viewerEl.querySelector(".epub-container");
      if (e.target === epubContainer || e.button === 1) {
        hasUserInputRef.current = true;
      }
    };
    const handleViewerTouchStart = (e: TouchEvent) => {
      scrollAnimTargetRef.current = null;
      const t = e.touches?.[0];
      viewerTouchStart = t ? { x: t.screenX, y: t.screenY } : null;
    };
    const handleViewerTouchMove = (e: TouchEvent) => {
      if (!hasCompletedInitialDisplayRef.current || !viewerTouchStart) return;
      const t = e.touches?.[0];
      if (
        t &&
        Math.hypot(
          t.screenX - viewerTouchStart.x,
          t.screenY - viewerTouchStart.y,
        ) > 6
      ) {
        hasUserInputRef.current = true;
      }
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
    viewerEl.addEventListener("touchstart", handleViewerTouchStart, {
      capture: true,
      passive: true,
    });
    viewerEl.addEventListener("touchmove", handleViewerTouchMove, {
      capture: true,
      passive: true,
    });

    const handleWindowMouseUp = () => {
      const g = highlightGestureRef.current;
      if (g.mouseDownAt > 0) {
        g.lastMouseHoldMs = Date.now() - g.mouseDownAt;
        g.mouseDownAt = 0;
      }
      if (!isMouseDownRef.current) return;
      isMouseDownRef.current = false;
      const doc = lastTapDocRef.current;
      const contents = activeContentsRef.current;
      const sel = doc?.defaultView?.getSelection();
      if (doc && contents && sel && !sel.isCollapsed && sel.toString().trim()) {
        scheduleSelectionCommit(doc, contents);
      }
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

    newBook.loaded.metadata
      .then((meta: any) => {
        if (!isDestroyed && meta?.title) {
          ttsBookTitleRef.current = String(meta.title);
        }
      })
      .catch(() => {});

    newRendition.hooks.content.register((contents: any) => {
      const doc = contents.document;
      const body = doc.body;
      activeContentsRef.current = contents;
      lastTapDocRef.current = doc;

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
        scrollAnimTargetRef.current = null;
        recordTapCoords(e);
        lastTapDocRef.current = doc;
        activeContentsRef.current = contents;
        isMouseDownRef.current = false;
        isTouchSelectingRef.current = true;
        clearSelectionCommitTimer();
        const g = highlightGestureRef.current;
        if (e.touches.length > 1) {
          g.movedOrScrolled = true;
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
      };

      const handleTouchMove = (e: TouchEvent) => {
        const g = highlightGestureRef.current;
        if (!g.activeTouch) return;
        if (e.touches.length > 1) {
          g.movedOrScrolled = true;
          return;
        }
        const t = e.touches[0] || e.changedTouches[0];
        if (!t) return;
        if (
          Number.isFinite(t.screenX) &&
          Number.isFinite(t.screenY) &&
          Math.hypot(t.screenX - g.startX, t.screenY - g.startY) > 10
        ) {
          g.movedOrScrolled = true;
          if (hasCompletedInitialDisplayRef.current) {
            hasUserInputRef.current = true;
          }
          return;
        }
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
      };

      const handleTouchEnd = (e: TouchEvent) => {
        const g = highlightGestureRef.current;
        const t = e.changedTouches?.[0];
        if (
          g.activeTouch &&
          t &&
          Number.isFinite(t.screenX) &&
          Number.isFinite(t.screenY) &&
          Math.hypot(t.screenX - g.startX, t.screenY - g.startY) > 10
        ) {
          g.movedOrScrolled = true;
        }
        const scroll = getScrollOffsets(doc);
        if (
          g.activeTouch &&
          (Math.abs(scroll.top - g.startScrollTop) > 2 ||
            Math.abs(scroll.left - g.startScrollLeft) > 2)
        ) {
          g.movedOrScrolled = true;
        }
        if (e.touches.length === 0) {
          g.activeTouch = false;
          const now = Date.now();
          g.lastTouchEndAt = now;
          g.lastTouchHoldMs = g.touchStartAt > 0 ? now - g.touchStartAt : 0;
          g.touchStartAt = 0;
          const sel = doc.defaultView?.getSelection();
          if (sel && !sel.isCollapsed && sel.toString().trim()) {
            scheduleSelectionCommit(doc, contents);
          }
        }
      };

      const handleTouchCancel = () => {
        const g = highlightGestureRef.current;
        g.activeTouch = false;
        g.movedOrScrolled = true;
        g.lastTouchEndAt = Date.now();
        g.touchStartAt = 0;
        g.lastTouchHoldMs = 9999;
        isMouseDownRef.current = false;
        clearSelectionCommitTimer();
      };

      const handleMouseDown = (e: MouseEvent) => {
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
        const g = highlightGestureRef.current;
        if (g.mouseDownAt > 0) {
          g.lastMouseHoldMs = Date.now() - g.mouseDownAt;
          g.mouseDownAt = 0;
        }
        if (!isMouseDownRef.current) return;
        isMouseDownRef.current = false;
        const sel = doc.defaultView?.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim()) {
          scheduleSelectionCommit(doc, contents);
        }
      };

      const handleSelectionChange = () => {
        activeContentsRef.current = contents;
        lastTapDocRef.current = doc;

        const sel = doc.defaultView?.getSelection();
        const text = sel && !sel.isCollapsed ? sel.toString().trim() : "";

        if (!text) {
          clearSelectionCommitTimer();
          pendingSelectionRef.current = null;
          committedSelectionCfiRef.current = null;
          if (pendingHighlight.current && !selectionEmptyTimerRef.current) {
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
        if (highlightGestureRef.current.activeTouch) {
          highlightGestureRef.current.movedOrScrolled = true;
        }
      };

      const handleDocWheel = () => {
        scrollAnimTargetRef.current = null;
        if (hasCompletedInitialDisplayRef.current) {
          hasUserInputRef.current = true;
        }
      };

      doc.addEventListener("touchstart", handleTouchStart, {
        capture: true,
        passive: true,
      });
      doc.addEventListener("touchmove", handleTouchMove, {
        capture: true,
        passive: true,
      });
      doc.addEventListener("touchend", handleTouchEnd, {
        capture: true,
        passive: true,
      });
      doc.addEventListener("touchcancel", handleTouchCancel, {
        capture: true,
        passive: true,
      });
      doc.addEventListener("mousedown", handleMouseDown, true);
      doc.addEventListener("mousemove", handleMouseMove, true);
      doc.addEventListener("mouseup", handleMouseUp, true);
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
        if (typeof prePending.fontSize === "number") {
          syncAppliedFontSizeRef.current = true;
          newRendition.themes.fontSize(`${prePending.fontSize}%`);
          setFontSize(prePending.fontSize);
        }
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
        if (typeof prePending.fontSize === "number") preItems.push("font size");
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

    loadSavedPositions();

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
        if (isDestroyed) return locations;
        const currentLocation = newRendition.currentLocation() as any;
        if (currentLocation && currentLocation.start.displayed.total) {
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
        localforage.setItem(`progress-${bookData.id}`, newCfi);
        console.log("cfi saved", newCfi);
        if (newCfi !== lastKnownCfiRef.current) {
          lastKnownCfiRef.current = newCfi;
          touchProgressMeta(bookData.id);
        }
      } else if (!isCompletedInitial) {
        if (
          !hasInitialSavedProgressRef.current &&
          !pendingSyncUpdateRef.current?.progressCfi
        ) {
          localforage.setItem(`progress-${bookData.id}`, newCfi);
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
            items: tocItem[],
            href: string,
          ): tocItem | null => {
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
      terminateTtsEngine();
      setTtsBarOpen(false);
      setTtsIsPlaying(false);
      setTtsStage("idle");
      setTtsDownloadPercent(null);
      setTtsError(null);
      if (activeRenditionRef.current === newRendition) {
        activeRenditionRef.current = null;
      }
      clearSelectionCommitTimer();
      clearSelectionEmptyTimer();
      window.removeEventListener("mouseup", handleWindowMouseUp, true);
      viewerEl.removeEventListener("scroll", handleViewerScroll, true);
      viewerEl.removeEventListener("wheel", handleViewerWheel, true);
      viewerEl.removeEventListener("mousedown", handleViewerMouseDown, true);
      viewerEl.removeEventListener("touchstart", handleViewerTouchStart, true);
      viewerEl.removeEventListener("touchmove", handleViewerTouchMove, true);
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

    const isLight = theme === "light";
    rendition.themes.override(
      "background",
      isLight ? "#fbf5e6" : "#1c1c1c",
      true,
    );
    rendition.themes.override(
      "color",
      isLight ? "#2b2b2b" : "#c2c2c2",
      true,
    );
  }, [theme, rendition]);

  const changeFontSize = (delta: number) => {
    setFontSize((prev) => {
      const next = Math.min(300, Math.max(50, prev + delta));
      if (next !== prev) {
        void localforage.setItem("reader-font-size", next);
        void touchSettingsMeta("fontSize");
      }
      return next;
    });
  };

  const toggleTheme = () => {
    const nextTheme = theme === "dark" ? "light" : "dark";
    setTheme(nextTheme);
    localforage.setItem("reader-theme", nextTheme);
    touchSettingsMeta("theme");
  };
  toggleThemeRef.current = toggleTheme;

  const scrollReaderByPercent = (fraction: number, isRepeat = false) => {
    if (!rendition) return;
    hasUserInputRef.current = true;

    const now = Date.now();
    const epubContainer = viewerRef.current?.querySelector(
      ".epub-container",
    ) as HTMLElement | null;
    const iframe = viewerRef.current?.querySelector("iframe");
    const docWin = iframe?.contentWindow;
    const docEl = iframe?.contentDocument?.documentElement;

    if (
      epubContainer &&
      epubContainer.scrollHeight > epubContainer.clientHeight + 2
    ) {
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

      if (fraction > 0 && baseTop >= maxTop - 2) {
        if (!isRepeat) {
          scrollAnimTargetRef.current = null;
          rendition.next();
        }
        return;
      }
      if (fraction < 0 && baseTop <= 2) {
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

    if (docWin && docEl && docEl.scrollHeight > docEl.clientHeight + 2) {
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

      if (fraction > 0 && baseTop >= maxTop - 2) {
        if (!isRepeat) {
          scrollAnimTargetRef.current = null;
          rendition.next();
        }
        return;
      }
      if (fraction < 0 && baseTop <= 2) {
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

    let isCancelled = false;
    const clickTimers = new Set<ReturnType<typeof setTimeout>>();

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
      if (highlightClickClaimedRef.current) {
        return;
      }

      if (
        ttsBarOpenRef.current &&
        !ttsIsPlayingRef.current &&
        !ttsAudioUnlockedRef.current &&
        !pendingHighlight.current
      ) {
        unlockTtsAudio();
      }

      const timer = setTimeout(() => {
        clickTimers.delete(timer);
        if (isCancelled || highlightClickClaimedRef.current) {
          return;
        }

        const iframeWindow = e.view || e.target?.ownerDocument?.defaultView;
        if (iframeWindow?.getSelection()?.toString().trim()) {
          return;
        }

        iframeWindow?.getSelection()?.removeAllRanges();
        (iframeWindow?.document?.activeElement as HTMLElement | null)?.blur?.();

        if (pendingHighlight.current) {
          closeContextUI();
          return;
        }

        const hadMenuOpen = Boolean(
          deleteMenuRef.current || showFontMenuRef.current,
        );

        setDeleteMenu(null);
        setContextCardAnchor(null);
        setShowFontMenu(false);

        const viewerWidth = viewerRef.current
          ? viewerRef.current.clientWidth
          : window.innerWidth;

        const clickX = e.clientX % viewerWidth;

        if (clickX < viewerWidth * 0.01) {
          if (ttsBarOpenRef.current) {
            pauseReadAloud(true);
          }
          hasUserInputRef.current = true;
          scrollAnimTargetRef.current = null;
          rendition.prev();
        } else if (clickX > viewerWidth * 0.99) {
          if (ttsBarOpenRef.current) {
            pauseReadAloud(true);
          }
          hasUserInputRef.current = true;
          scrollAnimTargetRef.current = null;
          rendition.next();
        } else {
          if (ttsBarOpenRef.current && !hadMenuOpen) {
            const rawTarget = e.target as Node | null;
            const targetEl =
              rawTarget?.nodeType === 1
                ? (rawTarget as Element)
                : rawTarget?.parentElement;
            const isLinkClick = Boolean(targetEl?.closest?.("a[href]"));
            const clickDoc =
              rawTarget?.ownerDocument ||
              iframeWindow?.document ||
              getActiveReaderDoc();

            const g = highlightGestureRef.current;
            const touchJustEnded =
              g.activeTouch || Date.now() - g.lastTouchEndAt < 1000;
            const scrollNow = getScrollOffsets(clickDoc);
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
              typeof e.button !== "number" || e.button === 0;
            const recentlySelected =
              Date.now() - lastSelectedAtRef.current < 400;

            if (
              clickDoc &&
              isPrimaryButton &&
              !isLinkClick &&
              !isHoldOrScroll &&
              !recentlySelected &&
              typeof e.clientX === "number" &&
              typeof e.clientY === "number"
            ) {
              if (
                ttsDocRef.current !== clickDoc ||
                ttsSentencesRef.current.length === 0
              ) {
                prepareChapterSentences(clickDoc, false);
              }
              const clickedIdx = findSentenceIndexAtPoint(
                ttsSentencesRef.current,
                clickDoc,
                e.clientX,
                e.clientY,
              );
              if (clickedIdx !== -1) {
                jumpTtsToSentenceRef.current(clickedIdx);
                return;
              }
            }
          }

          setShowHeaderFooter((prev) => !prev);
        }
      }, 0);
      clickTimers.add(timer);
    };

    let touchStartX = 0;
    let touchEndX = 0;

    const handleTouchStart = (e: any) => {
      touchStartX = e.changedTouches[0].screenX;
    };

    const handleTouchEnd = (e: any) => {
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
      isCancelled = true;
      clickTimers.forEach((timer) => clearTimeout(timer));
      clickTimers.clear();
      document.removeEventListener("keydown", handleKeyDown);
      rendition.off("keydown", handleKeyDown);
      rendition.off("click", handleClick);
      rendition.off("touchstart", handleTouchStart);
      rendition.off("touchend", handleTouchEnd);
    };
  }, [rendition]);

  const finalizeHighlight = async (cfiRange: string, contents: any) => {
    if (!rendition || !book || !pendingHighlight.current) return;

    contents?.window?.getSelection()?.removeAllRanges();
    pendingHighlight.current = null;

    attachHighlightAnnotation(rendition, cfiRange, "blue");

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
        const searchToc = (items: tocItem[], href: string): string | null => {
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

    const existingHighlights: highlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];

    if (!existingHighlights.find((h) => h.cfi === cfiRange)) {
      const newHighlight: highlightItem = {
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
      const savedHighlights: highlightItem[] =
        (await localforage.getItem(bookHighlightsKey)) || [];
      const nextMap = new Map<string, highlightItem>();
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

    const existingHighlights: highlightItem[] =
      (await localforage.getItem(bookHighlightsKey)) || [];
    const updatedHighlights = existingHighlights.filter((h) => h.cfi !== cfi);
    await localforage.setItem(bookHighlightsKey, updatedHighlights);
    await recordHighlightTombstone(bookData.id, cfi);

    setDeleteMenu(null);
    setContextCardAnchor(null);
  };

  const handleChangeHighlightColor = async (
    cfi: string,
    color: HighlightColor,
  ) => {
    if (!rendition) return;

    attachHighlightAnnotation(rendition, cfi, color);

    const existingHighlights: highlightItem[] =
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

    const map = new Map<string, highlightItem>();
    for (const h of updatedHighlights) {
      map.set(h.cfi, h);
    }
    highlightsByCfiRef.current = map;
    setHighlightsList(sortHighlightsDescending(updatedHighlights));

    setDeleteMenu(null);
    setContextCardAnchor(null);
    setShowHeaderFooter(false);
  };

  useEffect(() => {
    if (showSidebar && sidebarTab === "toc") {
      const timer = setTimeout(() => {
        const activeEl = document.getElementById("active-toc-item");
        if (activeEl) {
          activeEl.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }, 50);

      return () => clearTimeout(timer);
    }
  }, [showSidebar, sidebarTab, currentChapterHref]);

  useEffect(() => {
    if (showSidebar && sidebarTab === "highlights") {
      const load = async () => {
        const data =
          await localforage.getItem<highlightItem[]>(bookHighlightsKey);

        if (data) {
          const nextMap = new Map<string, highlightItem>();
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
      load();
    }
  }, [showSidebar, sidebarTab, bookHighlightsKey]);

  useEffect(() => {
    if (!showSidebar || sidebarTab !== "photos" || !book) return;

    setPhotosList([]);
    setPhotosLoading(true);

    let cancelled = false;

    const loadPhotos = async () => {
      try {
        await book.ready;
        const manifest = book.packaging.manifest;

        const imageItems = (Object.values(manifest) as any[])
          .filter(
            (item) =>
              typeof item.type === "string" && item.type.startsWith("image/"),
          )
          .sort((a, b) =>
            a.href.localeCompare(b.href, undefined, {
              numeric: true,
              sensitivity: "base",
            }),
          );

        console.log(`[Photos] ${imageItems.length} images sorted by href`);

        const urls: string[] = [];

        for (const item of imageItems as any[]) {
          if (cancelled) break;

          let url: string | null = null;

          try {
            const resolvedHref = book.path.resolve(item.href);
            if (book.archive && typeof book.archive.createUrl === "function") {
              url = await book.archive.createUrl(resolvedHref, {
                base64: false,
              });
            }
          } catch (e) {
            console.warn("[Photos] archive.createUrl failed for", item.href, e);
          }

          if (!url) {
            try {
              const blob = await book.load(item.href);
              if (blob instanceof Blob) {
                url = URL.createObjectURL(blob);
                photoBlobUrlsRef.current.push(url);
              }
            } catch (e) {
              console.warn("[Photos] book.load failed for", item.href, e);
            }
          }

          if (url) urls.push(url);
        }

        if (!cancelled) {
          setPhotosList(urls);
        }
      } catch (err) {
        if (!cancelled) {
          console.error("[Photos] Fatal error loading photos:", err);
          setPhotosList([]);
        }
      } finally {
        if (!cancelled) {
          setPhotosLoading(false);
        }
      }
    };

    loadPhotos();

    return () => {
      cancelled = true;
      photoBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      photoBlobUrlsRef.current = [];
    };
  }, [showSidebar, sidebarTab, book]);

  const normalizedHighlightsSearch = highlightsSearch.trim().toLowerCase();
  const filteredHighlights = normalizedHighlightsSearch
    ? highlightsList.filter((hl) => {
        return (
          hl.text.toLowerCase().includes(normalizedHighlightsSearch) ||
          (hl.note ?? "").toLowerCase().includes(normalizedHighlightsSearch)
        );
      })
    : highlightsList;

  const isLight = theme === "light";

  const getCurrentCfi = (): string | null =>
    rendition?.currentLocation?.()?.start?.cfi ||
    rendition?.location?.start?.cfi ||
    null;

  const displayCfi = async (cfi: string) => {
    if (!rendition) return;
    skipNextReadingTrackRef.current = true;
    scrollAnimTargetRef.current = null;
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
      displayCfi(cfi);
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
    let existing = highlightsByCfiRef.current.get(cfi);
    if (!existing) {
      const saved =
        (await localforage.getItem<highlightItem[]>(bookHighlightsKey)) || [];
      const map = new Map<string, highlightItem>();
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
    if (restoreTimerRef.current) {
      clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    flushTrailingReadingTimeBeforeOverlay();
    overlayCfiRef.current = getCurrentCfi();
    overlayInputFocusedRef.current = false;
    setShowHeaderFooter(false);

    const initialNote = existing?.note ?? "";
    setNoteDraft(initialNote);
    setNoteModal({
      cfi,
      highlightText: existing?.text ?? "",
      initialNote,
    });
  };

  const handleSaveHighlightNote = async (cfi: string, rawNote: string) => {
    const trimmed = rawNote.trim();
    const existingHighlights: highlightItem[] =
      (await localforage.getItem<highlightItem[]>(bookHighlightsKey)) || [];

    const updatedHighlights = existingHighlights.map((item) => {
      if (item.cfi !== cfi) return item;
      const nextItem: highlightItem = {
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

    const map = new Map<string, highlightItem>();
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

  const renderHighlights = () => {
    if (filteredHighlights.length === 0) {
      return (
        <p
          className={`p-6 text-center text-xs ${
            isLight ? "text-stone-500" : "text-zinc-500"
          }`}
        >
          {highlightsSearch
            ? "No matching highlights found"
            : "No highlights yet"}
        </p>
      );
    }

    return (
      <div className="p-2 space-y-1">
        {filteredHighlights.map((item, index) => {
          const hlColor = normalizeHighlightColor(item.color);
          const colorCfg = HIGHLIGHT_COLOR_CONFIG[hlColor];
          return (
            <button
              key={item.cfi || index}
              className={`relative overflow-hidden text-left w-full pt-3.5 px-3 pb-3 rounded-xl border transition-colors cursor-pointer ${
                isLight
                  ? "border-stone-900/[0.06] hover:bg-stone-900/[0.05] text-stone-800"
                  : "border-white/[0.06] hover:bg-white/[0.06] text-zinc-200"
              }`}
              onClick={async () => {
                if (ttsBarOpenRef.current) {
                  pauseReadAloud(true);
                }
                const hadInputFocus = overlayInputFocusedRef.current;
                overlayCfiRef.current = null;
                overlayInputFocusedRef.current = false;
                hasUserInputRef.current = true;
                resumeActiveReadingTimer();
                setShowSidebar(false);
                await displayCfi(item.cfi);
                if (hadInputFocus) {
                  scheduleCfiRestore(item.cfi);
                }
              }}
            >
              <span
                aria-hidden="true"
                className={`absolute top-0 left-0 right-0 h-[3px] ${colorCfg.streakClass}`}
              />
              <div
                className={`w-full flex justify-between items-start text-[10px] uppercase tracking-widest font-semibold mb-1.5 ${
                  isLight ? "text-stone-500" : "text-zinc-400"
                }`}
              >
                <span className="truncate pr-2">
                  {item.chapter || "Unknown Chapter"}
                </span>
                <span className="shrink-0">
                  {item.percentage !== undefined ? `${item.percentage}%` : ""}
                </span>
              </div>

              <p className="text-xs sm:text-sm italic leading-relaxed">
                "{item.text}"
              </p>

              {item.note && (
                <div
                  className={`mt-2.5 pt-2 border-t flex items-start gap-2 ${
                    isLight ? "border-stone-900/[0.08]" : "border-white/[0.08]"
                  }`}
                >
                  <span
                    className={`text-[10px] uppercase tracking-wider font-semibold px-1.5 py-0.5 rounded shrink-0 mt-0.5 ${
                      isLight
                        ? "bg-amber-500/15 text-amber-800"
                        : "bg-amber-500/20 text-amber-300"
                    }`}
                  >
                    Note
                  </span>
                  <p
                    className={`text-xs leading-relaxed whitespace-pre-wrap break-words ${
                      isLight ? "text-stone-700" : "text-zinc-300"
                    }`}
                  >
                    {item.note}
                  </p>
                </div>
              )}
            </button>
          );
        })}
      </div>
    );
  };

  const renderToc = (items: tocItem[], level = 0) => {
    return items.map((item, index) => {
      const isActive = item.href === currentChapterHref;

      return (
        <div key={item.id || index}>
          <button
            id={isActive ? "active-toc-item" : undefined}
            className={`w-full py-2.5 pr-3 rounded-xl flex justify-between items-center transition-colors text-left text-xs sm:text-sm cursor-pointer ${
              isActive
                ? isLight
                  ? "bg-amber-500/15 text-amber-800 font-semibold"
                  : "bg-amber-500/15 text-amber-300 font-semibold"
                : isLight
                  ? "text-stone-700 hover:bg-stone-900/[0.05]"
                  : "text-zinc-200 hover:bg-white/[0.06]"
            }`}
            style={{ paddingLeft: `${level * 1.1 + 0.75}rem` }}
            onClick={async () => {
              if (ttsBarOpenRef.current) {
                pauseReadAloud(true);
              }
              overlayCfiRef.current = null;
              overlayInputFocusedRef.current = false;
              hasUserInputRef.current = true;
              scrollAnimTargetRef.current = null;
              skipNextReadingTrackRef.current = true;
              resumeActiveReadingTimer();
              await rendition.display(item.href);
              setShowSidebar(false);
              setShowHeaderFooter(false);
            }}
          >
            <span className="truncate pr-3">{item.label}</span>
            {isActive && (
              <svg
                className="w-3.5 h-3.5 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
          </button>
          {item.subitems &&
            item.subitems.length > 0 &&
            renderToc(item.subitems, level + 1)}
        </div>
      );
    });
  };

  const handleDictionaryLookup = () => {
    if (!selectionText) return;

    const word = selectionText
      .split(/\s+/)[0]
      .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()]/g, "");

    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent("define " + word)}`;
    lookupCfiRef.current = getCurrentCfi();
    window.open(searchUrl, "_blank", "noopener,noreferrer");
    closeContextUI();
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
    pendingSelectionRef.current = null;
    committedSelectionCfiRef.current = null;

    pendingHighlight.current?.contents?.window
      ?.getSelection()
      ?.removeAllRanges();

    pendingHighlight.current = null;
    setSelectionText("");
    setContextCardAnchor(null);
    setShowHeaderFooter(false);
  };

  const handleFinalizePendingHighlight = () => {
    if (!pendingHighlight.current) return;
    const { cfi, contents } = pendingHighlight.current;
    finalizeHighlight(cfi, contents);
    closeContextUI();
  };

  const handleSearchSelection = () => {
    const selected = selectionText.replace(/\s+/g, " ").trim();
    openOverlayWithCfi(setShowSearch);
    if (selected) {
      prevSearchQueryRef.current = selected;
      setSearchQuery(selected);
      closeContextUI();
    }
  };

  useLayoutEffect(() => {
    const container = readerContainerRef.current;
    const card = contextCardRef.current;
    if (!contextCardAnchor || !container || !card) {
      setContextCardCoords(null);
      return;
    }

    const cardWidth = card.offsetWidth;
    const cardHeight = card.offsetHeight;
    const containerWidth = container.clientWidth;
    const containerHeight = container.clientHeight;

    const minTop = showHeaderFooter ? 68 : 12;
    const maxTop = Math.max(
      minTop,
      containerHeight - cardHeight - (showHeaderFooter ? 64 : 32),
    );

    const left = Math.max(
      8,
      Math.min(
        contextCardAnchor.x - cardWidth / 2,
        containerWidth - cardWidth - 8,
      ),
    );

    const aboveTop = contextCardAnchor.top - cardHeight - 10;
    const belowTop = contextCardAnchor.bottom + 14;
    const preferredTop = aboveTop >= minTop ? aboveTop : belowTop;
    const top = Math.max(minTop, Math.min(preferredTop, maxTop));

    setContextCardCoords({ left, top });
  }, [contextCardAnchor, showHeaderFooter, selectionText, deleteMenu]);

  const executeSearch = async (query: string) => {
    if (!book || !query.trim()) return;

    const currentSearchId = ++searchIdRef.current;

    setIsSearching(true);
    setSearchResults([]);

    try {
      if (locationsPromiseRef.current) {
        await locationsPromiseRef.current;
      }

      const currentLoc =
        (await rendition?.currentLocation?.()) || rendition?.location;
      const cutoffCfi = currentLoc?.end?.cfi || currentLoc?.start?.cfi;
      const currentSpineIndex =
        currentLoc?.end?.index ?? currentLoc?.start?.index ?? null;
      const cfiHelper = rendition?.epubcfi || new EpubCFI();

      const results: SearchResult[] = [];
      const spineItems = book.spine.spineItems;

      for (let i = 0; i < spineItems.length; i++) {
        if (currentSearchId !== searchIdRef.current) return;

        const item = spineItems[i];
        if (
          backwardsOnly &&
          currentSpineIndex !== null &&
          (item.index ?? i) > currentSpineIndex
        ) {
          break;
        }
        await item.load(book.load.bind(book));
        const matches = item.find(query);

        const expandedMatches: { cfi: string; excerpt: string }[] = [];

        if (matches && matches.length > 0) {
          for (const match of matches) {
            if (backwardsOnly && cutoffCfi) {
              try {
                const matchCfi = new EpubCFI(match.cfi);
                matchCfi.collapse(true);
                if (cfiHelper.compare(matchCfi, cutoffCfi) > 0) {
                  continue;
                }
              } catch {
                // ignore malformed CFI comparison
              }
            }
            let fullExcerpt = match.excerpt;
            try {
              const range = await book.getRange(match.cfi);
              if (range && range.startContainer) {
                let node: any = range.startContainer;
                if (node.nodeType === 3) node = node.parentNode;

                const block =
                  node.closest?.(
                    "p, div, section, li, h1, h2, h3, h4, h5, h6",
                  ) || node;
                if (block && block.textContent) {
                  fullExcerpt = block.textContent.replace(/\s+/g, " ").trim();
                }
              }
            } catch (err) {
              console.warn("Could not expand excerpt context", err);
            }
            expandedMatches.push({ cfi: match.cfi, excerpt: fullExcerpt });
          }
        }

        item.unload();

        if (expandedMatches.length > 0) {
          const searchToc = (
            items: tocItem[],
            targetHref: string,
          ): string | null => {
            for (const t of items) {
              if (t.href === targetHref || t.href.split("#")[0] === targetHref)
                return t.label;
              if (t.subitems && t.subitems.length > 0) {
                const found = searchToc(t.subitems, targetHref);
                if (found) return found;
              }
            }
            return null;
          };

          const chapterName = searchToc(toc, item.href) || "Unknown Chapter";

          for (const match of expandedMatches) {
            let percentage = 0;
            if (book.locations && book.locations.length() > 0) {
              const percentCfi = book.locations.percentageFromCfi(match.cfi);
              if (percentCfi > 0) {
                percentage = Math.round(percentCfi * 100);
              }
            }

            results.push({
              cfi: match.cfi,
              excerpt: match.excerpt,
              chapter: chapterName.trim(),
              percentage,
            });
          }

          if (currentSearchId === searchIdRef.current) {
            setSearchResults([...results]);
          }
        }
      }

      if (currentSearchId === searchIdRef.current) {
        setIsSearching(false);
      }
    } catch (error) {
      console.error("Search failed:", error);
      if (currentSearchId === searchIdRef.current) setIsSearching(false);
    }
  };

  useEffect(() => {
    if (!showSearch) return;

    const queryChanged = prevSearchQueryRef.current !== searchQuery;
    prevSearchQueryRef.current = searchQuery;

    if (!searchQuery.trim()) {
      searchIdRef.current++;
      setSearchResults([]);
      setIsSearching(false);
      return;
    }

    if (!queryChanged) {
      executeSearch(searchQuery);
      return;
    }

    const delayFn = setTimeout(() => {
      executeSearch(searchQuery);
    }, 1000);

    return () => clearTimeout(delayFn);
  }, [searchQuery, backwardsOnly, showSearch]);

  const showTtsBar = ttsBarOpen && !showSidebar && !showSearch && !noteModal;
  const isTtsBusy =
    ttsStage === "downloading" ||
    ttsStage === "loading" ||
    ttsStage === "synthesizing";

  return (
    <>
      <div
        ref={readerContainerRef}
        className="flex flex-col absolute w-full h-full top-0 overflow-hidden"
      >
        {/* TOP BAR */}
        {showHeaderFooter && (
          <div
            className={`absolute top-0 left-0 w-full z-10 flex justify-between items-center px-3 py-2.5 border-b backdrop-blur-md shadow-sm ${
              isLight
                ? "bg-[#f4ecd8]/92 text-stone-800 border-stone-900/10"
                : "bg-[#18181c]/92 text-zinc-100 border-white/[0.08]"
            }`}
          >
            <button
              onClick={() => openOverlayWithCfi(setShowSidebar)}
              className={`rounded-xl py-2 px-3 text-sm font-medium flex items-center gap-2 transition-colors cursor-pointer ${
                isLight
                  ? "hover:bg-stone-900/[0.07] text-stone-800"
                  : "hover:bg-white/[0.08] text-zinc-100"
              }`}
            >
              <svg
                className="w-4 h-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <line x1="4" y1="6" x2="20" y2="6" />
                <line x1="4" y1="12" x2="20" y2="12" />
                <line x1="4" y1="18" x2="20" y2="18" />
              </svg>
              <span>Menu</span>
            </button>

            <button
              onClick={handleClose}
              className={`rounded-xl px-3.5 py-2 text-xs sm:text-sm font-medium border transition-colors cursor-pointer ${
                isLight
                  ? "bg-rose-600/12 hover:bg-rose-600/20 text-rose-700 border-rose-600/20"
                  : "bg-rose-500/16 hover:bg-rose-500/26 text-rose-300 border-rose-400/25"
              }`}
            >
              Close
            </button>
          </div>
        )}

        {/* HIGHLIGHT NOTE MODAL */}
        {noteModal && (
          <div
            onClick={closeNoteModal}
            className="absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className={`w-full max-w-md rounded-2xl shadow-2xl border flex flex-col overflow-hidden ${
                isLight
                  ? "bg-[#fdfaf3] border-stone-900/10 text-stone-800"
                  : "bg-[#18181c] border-white/10 text-zinc-100"
              }`}
            >
              {/* Modal Header */}
              <div
                className={`flex items-center justify-between px-4 py-3.5 border-b ${
                  isLight ? "border-stone-900/[0.08]" : "border-white/[0.08]"
                }`}
              >
                <h2 className="text-sm font-semibold tracking-tight">
                  {noteModal.initialNote.trim() ? "Edit Note" : "Add Note"}
                </h2>
                <button
                  onClick={closeNoteModal}
                  aria-label="Close note modal"
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                    isLight
                      ? "text-stone-500 hover:bg-stone-900/[0.07] hover:text-stone-800"
                      : "text-zinc-400 hover:bg-white/[0.08] hover:text-white"
                  }`}
                >
                  <svg
                    className="w-4 h-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-4 space-y-3">
                {noteModal.highlightText && (
                  <div
                    className={`p-3 rounded-xl border max-h-28 overflow-y-auto text-xs italic leading-relaxed ${
                      isLight
                        ? "bg-stone-900/[0.03] border-stone-900/[0.08] text-stone-600"
                        : "bg-white/[0.03] border-white/[0.08] text-zinc-400"
                    }`}
                  >
                    "{noteModal.highlightText}"
                  </div>
                )}

                <textarea
                  ref={noteTextareaRef}
                  rows={4}
                  value={noteDraft}
                  placeholder="Write a note for this highlight..."
                  onFocus={() => {
                    overlayInputFocusedRef.current = true;
                  }}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      void handleSaveHighlightNote(noteModal.cfi, noteDraft);
                    }
                  }}
                  className={`w-full rounded-xl px-3.5 py-2.5 text-sm border resize-y focus:outline-none transition-colors ${
                    isLight
                      ? "bg-white border-stone-900/10 text-stone-800 placeholder-stone-400 focus:border-blue-600/50"
                      : "bg-white/[0.05] border-white/10 text-zinc-100 placeholder-zinc-500 focus:border-blue-400/50"
                  }`}
                />
              </div>

              {/* Modal Footer */}
              <div
                className={`px-4 py-3 border-t flex items-center justify-between gap-2 ${
                  isLight
                    ? "border-stone-900/[0.08] bg-stone-900/[0.02]"
                    : "border-white/[0.08] bg-white/[0.02]"
                }`}
              >
                <div>
                  {noteModal.initialNote.trim() && (
                    <button
                      type="button"
                      onClick={() =>
                        void handleSaveHighlightNote(noteModal.cfi, "")
                      }
                      className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                        isLight
                          ? "bg-rose-600/10 hover:bg-rose-600/20 text-rose-700 border-rose-600/20"
                          : "bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border-rose-400/25"
                      }`}
                    >
                      Remove Note
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={closeNoteModal}
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                      isLight
                        ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] text-stone-700 border-stone-900/10"
                        : "bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 border-white/10"
                    }`}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleSaveHighlightNote(noteModal.cfi, noteDraft)
                    }
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                      isLight
                        ? "bg-blue-600 hover:bg-blue-700 text-white border-blue-600"
                        : "bg-blue-500 hover:bg-blue-600 text-white border-blue-500"
                    }`}
                  >
                    Save Note
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* SEARCH OVERLAY CARD */}
        {showSearch && (
          <div
            onClick={() => closeOverlayAndRestore(setShowSearch)}
            className="absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className={`w-full max-w-lg h-[80%] max-h-[700px] rounded-2xl shadow-2xl border flex flex-col overflow-hidden ${
                isLight
                  ? "bg-[#fdfaf3] border-stone-900/10 text-stone-800"
                  : "bg-[#18181c] border-white/10 text-zinc-100"
              }`}
            >
              {/* Search Card Header */}
              <div
                className={`flex items-center justify-between px-4 py-3.5 border-b ${
                  isLight ? "border-stone-900/[0.08]" : "border-white/[0.08]"
                }`}
              >
                <h2 className="text-sm font-semibold tracking-tight">
                  Search Book
                </h2>
                <button
                  onClick={() => closeOverlayAndRestore(setShowSearch)}
                  aria-label="Close search"
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                    isLight
                      ? "text-stone-500 hover:bg-stone-900/[0.07] hover:text-stone-800"
                      : "text-zinc-400 hover:bg-white/[0.08] hover:text-white"
                  }`}
                >
                  <svg
                    className="w-4 h-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>

              {/* Search Input Area */}
              <div
                className={`p-4 border-b flex flex-col gap-3 ${
                  isLight
                    ? "border-stone-900/[0.08] bg-stone-900/[0.02]"
                    : "border-white/[0.08] bg-white/[0.02]"
                }`}
              >
                <input
                  type="text"
                  placeholder="Start typing to search..."
                  value={searchQuery}
                  onFocus={() => {
                    overlayInputFocusedRef.current = true;
                  }}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className={`w-full rounded-xl px-3.5 py-2 text-sm border focus:outline-none transition-colors ${
                    isLight
                      ? "bg-white border-stone-900/10 text-stone-800 placeholder-stone-400 focus:border-blue-600/50"
                      : "bg-white/[0.05] border-white/10 text-zinc-100 placeholder-zinc-500 focus:border-blue-400/50"
                  }`}
                />

                <button
                  type="button"
                  role="switch"
                  aria-checked={backwardsOnly}
                  onClick={() => setBackwardsOnly((prev) => !prev)}
                  className="w-full flex items-center justify-between cursor-pointer select-none"
                >
                  <span
                    className={`text-xs font-medium ${
                      isLight ? "text-stone-600" : "text-zinc-300"
                    }`}
                  >
                    Backwards only
                  </span>
                  <span
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      backwardsOnly
                        ? isLight
                          ? "bg-blue-600"
                          : "bg-blue-500"
                        : isLight
                          ? "bg-stone-900/15"
                          : "bg-white/20"
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                        backwardsOnly ? "translate-x-5" : "translate-x-0.5"
                      }`}
                    />
                  </span>
                </button>
              </div>

              {/* Search Results Area */}
              <div className="flex-1 overflow-y-auto p-2">
                {searchResults.length > 0 ? (
                  <div className="space-y-1">
                    {searchResults.map((res, i) => (
                      <button
                        key={i}
                        onClick={async () => {
                          if (ttsBarOpenRef.current) {
                            pauseReadAloud(true);
                          }
                          const hadInputFocus = overlayInputFocusedRef.current;
                          overlayCfiRef.current = null;
                          overlayInputFocusedRef.current = false;
                          hasUserInputRef.current = true;
                          resumeActiveReadingTimer();
                          setShowSearch(false);
                          await displayCfi(res.cfi);
                          if (hadInputFocus) {
                            scheduleCfiRestore(res.cfi);
                          }
                        }}
                        className={`w-full text-left p-3.5 rounded-xl border transition-colors cursor-pointer ${
                          isLight
                            ? "border-stone-900/[0.06] hover:bg-stone-900/[0.04]"
                            : "border-white/[0.06] hover:bg-white/[0.05]"
                        }`}
                      >
                        <div
                          className={`flex justify-between items-start text-[10px] uppercase tracking-widest font-semibold mb-1.5 ${
                            isLight ? "text-stone-500" : "text-zinc-400"
                          }`}
                        >
                          <span className="truncate pr-2">{res.chapter}</span>
                          <span className="shrink-0">{res.percentage}%</span>
                        </div>

                        <p
                          className={`text-xs sm:text-sm italic leading-relaxed ${
                            isLight ? "text-stone-700" : "text-zinc-300"
                          }`}
                        >
                          {safeRegex
                            ? (res.excerpt || "")
                                .split(safeRegex)
                                .map((part, index) =>
                                  part.toLowerCase() ===
                                  highlightQuery.toLowerCase() ? (
                                    <mark
                                      key={index}
                                      className={`rounded px-1 ${
                                        isLight
                                          ? "bg-amber-400/40 text-stone-900"
                                          : "bg-amber-400/30 text-amber-100"
                                      }`}
                                    >
                                      {part}
                                    </mark>
                                  ) : (
                                    part
                                  ),
                                )
                            : res.excerpt}
                        </p>
                      </button>
                    ))}

                    {isSearching && (
                      <div
                        className={`text-center py-4 text-[10px] uppercase tracking-widest animate-pulse font-semibold ${
                          isLight ? "text-stone-500" : "text-zinc-500"
                        }`}
                      >
                        Scanning remaining chapters...
                      </div>
                    )}
                  </div>
                ) : isSearching ? (
                  <div
                    className={`flex flex-col items-center justify-center h-full gap-3 ${
                      isLight ? "text-stone-500" : "text-zinc-400"
                    }`}
                  >
                    <span
                      className={`w-6 h-6 rounded-full border-2 border-t-transparent animate-spin ${
                        isLight ? "border-blue-600" : "border-blue-400"
                      }`}
                    />
                    <p className="text-xs sm:text-sm">Scanning entire book...</p>
                  </div>
                ) : searchQuery ? (
                  <p
                    className={`text-center mt-10 text-xs sm:text-sm ${
                      isLight ? "text-stone-500" : "text-zinc-500"
                    }`}
                  >
                    No results found for "{searchQuery}".
                  </p>
                ) : (
                  <p
                    className={`text-center mt-10 text-xs sm:text-sm ${
                      isLight ? "text-stone-500" : "text-zinc-500"
                    }`}
                  >
                    Type a keyword to begin searching.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* FLOATING MINIMALIST SIDEBAR (50% width, rounded corners, inset from all edges) */}
        {showSidebar && (
          <div
            onClick={() => closeOverlayAndRestore(setShowSidebar)}
            className="fixed inset-0 z-20 bg-black/45 backdrop-blur-sm p-3 sm:p-5 flex items-stretch justify-start"
          >
            <aside
              onClick={(e) => e.stopPropagation()}
              className={`w-1/2 min-w-[80%] h-full rounded-2xl border shadow-2xl flex flex-col overflow-hidden ${
                isLight
                  ? "bg-[#fdfaf3]/95 border-stone-900/10 text-stone-800"
                  : "bg-[#18181c]/95 border-white/10 text-zinc-100"
              }`}
            >
              {/* Segmented Tabs Header */}
              <div
                className={`p-2.5 border-b ${
                  isLight ? "border-stone-900/[0.08]" : "border-white/[0.08]"
                }`}
              >
                <div
                  className={`p-1 rounded-xl grid grid-cols-3 gap-1 ${
                    isLight ? "bg-stone-900/[0.05]" : "bg-white/[0.05]"
                  }`}
                >
                  <button
                    className={`py-1.5 px-1 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer truncate ${
                      sidebarTab === "toc"
                        ? isLight
                          ? "bg-white text-stone-900 shadow-sm"
                          : "bg-white/15 text-white shadow-sm"
                        : isLight
                          ? "text-stone-500 hover:text-stone-800"
                          : "text-zinc-400 hover:text-zinc-200"
                    }`}
                    onClick={() => setSidebarTab("toc")}
                  >
                    Chapters
                  </button>
                  <button
                    className={`py-1.5 px-1 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer truncate ${
                      sidebarTab === "highlights"
                        ? isLight
                          ? "bg-white text-stone-900 shadow-sm"
                          : "bg-white/15 text-white shadow-sm"
                        : isLight
                          ? "text-stone-500 hover:text-stone-800"
                          : "text-zinc-400 hover:text-zinc-200"
                    }`}
                    onClick={() => setSidebarTab("highlights")}
                  >
                    Highlights
                  </button>
                  <button
                    className={`py-1.5 px-1 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer truncate ${
                      sidebarTab === "photos"
                        ? isLight
                          ? "bg-white text-stone-900 shadow-sm"
                          : "bg-white/15 text-white shadow-sm"
                        : isLight
                          ? "text-stone-500 hover:text-stone-800"
                          : "text-zinc-400 hover:text-zinc-200"
                    }`}
                    onClick={() => setSidebarTab("photos")}
                  >
                    Photos
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto">
                {sidebarTab === "toc" && (
                  <div className="p-2 flex flex-col gap-0.5">
                    {toc.length > 0 ? (
                      renderToc(toc)
                    ) : (
                      <p
                        className={`p-4 text-center text-xs ${
                          isLight ? "text-stone-500" : "text-zinc-500"
                        }`}
                      >
                        No Table of Contents found.
                      </p>
                    )}
                  </div>
                )}

                {sidebarTab === "highlights" && (
                  <div className="flex flex-col h-full overflow-hidden">
                    <div className="flex-1 overflow-y-auto">
                      {renderHighlights()}
                    </div>

                    <div
                      className={`p-2.5 border-t ${
                        isLight
                          ? "border-stone-900/[0.08]"
                          : "border-white/[0.08]"
                      }`}
                    >
                      <div className="relative">
                        <input
                          type="text"
                          placeholder="Search highlights..."
                          value={highlightsSearch}
                          onFocus={() => {
                            overlayInputFocusedRef.current = true;
                          }}
                          onChange={(e) => setHighlightsSearch(e.target.value)}
                          className={`w-full rounded-xl px-3.5 py-2 pr-8 text-xs sm:text-sm border focus:outline-none transition-colors ${
                            isLight
                              ? "bg-white border-stone-900/10 text-stone-800 placeholder-stone-400 focus:border-blue-600/50"
                              : "bg-white/[0.05] border-white/10 text-zinc-100 placeholder-zinc-500 focus:border-blue-400/50"
                          }`}
                        />
                        {highlightsSearch && (
                          <button
                            onClick={() => setHighlightsSearch("")}
                            aria-label="Clear highlights search"
                            className={`absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded cursor-pointer ${
                              isLight
                                ? "text-stone-400 hover:text-stone-700"
                                : "text-zinc-400 hover:text-white"
                            }`}
                          >
                            <svg
                              className="w-3.5 h-3.5"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <line x1="18" y1="6" x2="6" y2="18" />
                              <line x1="6" y1="6" x2="18" y2="18" />
                            </svg>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {sidebarTab === "photos" && (
                  <>
                    {photosLoading ? (
                      <div
                        className={`flex items-center justify-center h-40 text-xs ${
                          isLight ? "text-stone-500" : "text-zinc-500"
                        }`}
                      >
                        Loading images...
                      </div>
                    ) : photosList.length === 0 ? (
                      <p
                        className={`p-4 text-center text-xs ${
                          isLight ? "text-stone-500" : "text-zinc-500"
                        }`}
                      >
                        No images found in this book.
                      </p>
                    ) : (
                      <>
                        <p
                          className={`text-[10px] uppercase tracking-widest font-semibold text-center py-2 border-b ${
                            isLight
                              ? "text-stone-400 border-stone-900/[0.08]"
                              : "text-zinc-500 border-white/[0.08]"
                          }`}
                        >
                          {photosList.length} image
                          {photosList.length !== 1 ? "s" : ""}
                        </p>
                        <div className="grid grid-cols-2 gap-2.5 p-3">
                          {photosList.map((url, index) => (
                            <button
                              key={index}
                              onClick={() => {
                                lookupCfiRef.current = getCurrentCfi();
                                window.open(
                                  url,
                                  "_blank",
                                  "noopener,noreferrer",
                                );
                              }}
                              className={`aspect-square rounded-xl overflow-hidden border transition-all cursor-pointer ${
                                isLight
                                  ? "bg-stone-900/[0.04] border-stone-900/10 hover:ring-2 hover:ring-blue-600/50"
                                  : "bg-white/[0.05] border-white/10 hover:ring-2 hover:ring-blue-400/50"
                              }`}
                            >
                              <img
                                src={url}
                                alt={`Book image ${index + 1}`}
                                className="w-full h-full object-cover"
                                onError={(e) => {
                                  const btn = (
                                    e.target as HTMLImageElement
                                  ).closest("button");
                                  if (btn) btn.style.display = "none";
                                }}
                              />
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>
            </aside>
          </div>
        )}

        {/* THE VIEWER */}
        <div
          ref={viewerRef}
          className={`flex-1 overflow-hidden relative z-0 [&_.epub-container]:overflow-x-hidden [&_.epub-container]:[scrollbar-width:none] [&_.epub-container::-webkit-scrollbar]:hidden [&_g.epubjs-hl]:opacity-30 [&_g.epubjs-hl]:[fill-opacity:1] [&_g.epubjs-hl_rect]:[fill-opacity:1] ${
            isLight ? "bg-[#fbf5e6]" : "bg-[#1c1c1c]"
          }`}
        ></div>

        {/* FLOATING CONTEXT CARD FOR SELECTED TEXT / CLICKED HIGHLIGHT */}
        {!showSidebar &&
          !showSearch &&
          !noteModal &&
          contextCardAnchor &&
          (selectionText || deleteMenu) && (
            <div
              ref={contextCardRef}
              style={{
                left: contextCardCoords ? `${contextCardCoords.left}px` : "0px",
                top: contextCardCoords ? `${contextCardCoords.top}px` : "0px",
                visibility: contextCardCoords ? "visible" : "hidden",
              }}
              className={`absolute z-[15] max-w-[calc(100%-16px)] rounded-2xl p-1.5 shadow-2xl border backdrop-blur-xl ${
                isLight
                  ? "bg-[#fdfaf3]/95 text-stone-800 border-stone-900/10"
                  : "bg-[#1e1e24]/95 text-zinc-100 border-white/10"
              }`}
            >
              {deleteMenu ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    <button
                      onClick={() => void handleOpenNoteModal(deleteMenu.cfi)}
                      className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                        isLight
                          ? "bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 border-amber-600/25"
                          : "bg-amber-500/18 hover:bg-amber-500/28 text-amber-300 border-amber-400/25"
                      }`}
                    >
                      <svg
                        className="w-3.5 h-3.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                      <span>{deleteMenu.hasNote ? "Edit Note" : "Add Note"}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setDeleteMenu((prev) =>
                          prev
                            ? { ...prev, showColors: !prev.showColors }
                            : prev,
                        )
                      }
                      aria-expanded={Boolean(deleteMenu.showColors)}
                      className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                        deleteMenu.showColors
                          ? isLight
                            ? "bg-stone-900/[0.12] text-stone-900 border-stone-900/20"
                            : "bg-white/[0.16] text-white border-white/20"
                          : isLight
                            ? "bg-stone-900/[0.06] hover:bg-stone-900/[0.12] text-stone-800 border-stone-900/10"
                            : "bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100 border-white/10"
                      }`}
                    >
                      <span
                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                          HIGHLIGHT_COLOR_CONFIG[deleteMenu.color].dotClass
                        }`}
                      />
                      <span>Change Color</span>
                    </button>

                    <button
                      onClick={() => handleRemoveHighlight(deleteMenu.cfi)}
                      className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                        isLight
                          ? "bg-rose-600/12 hover:bg-rose-600/20 text-rose-700 border-rose-600/20"
                          : "bg-rose-500/18 hover:bg-rose-500/28 text-rose-300 border-rose-400/25"
                      }`}
                    >
                      <svg
                        className="w-3.5 h-3.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <polyline points="3 6 5 6 21 6" />
                        <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                        <path d="M10 11v6" />
                        <path d="M14 11v6" />
                      </svg>
                      <span>Delete Highlight</span>
                    </button>

                    <button
                      onClick={() => {
                        setDeleteMenu(null);
                        setContextCardAnchor(null);
                      }}
                      aria-label="Close context card"
                      className={`p-1.5 rounded-xl text-xs transition-colors cursor-pointer ${
                        isLight
                          ? "hover:bg-stone-900/[0.08] text-stone-500"
                          : "hover:bg-white/[0.1] text-zinc-400"
                      }`}
                    >
                      <svg
                        className="w-3.5 h-3.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  </div>

                  {deleteMenu.showColors && (
                    <div
                      className={`pt-1.5 border-t flex flex-wrap items-center justify-center gap-1.5 ${
                        isLight ? "border-stone-900/10" : "border-white/10"
                      }`}
                    >
                      {HIGHLIGHT_COLORS.map((colorKey) => {
                        const cfg = HIGHLIGHT_COLOR_CONFIG[colorKey];
                        const isSelected = deleteMenu.color === colorKey;
                        return (
                          <button
                            key={colorKey}
                            type="button"
                            onClick={() =>
                              void handleChangeHighlightColor(
                                deleteMenu.cfi,
                                colorKey,
                              )
                            }
                            className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                              isSelected
                                ? isLight
                                  ? "bg-stone-900/[0.1] text-stone-900 border-stone-900/25"
                                  : "bg-white/[0.15] text-white border-white/25"
                                : isLight
                                  ? "bg-stone-900/[0.04] hover:bg-stone-900/[0.09] text-stone-700 border-stone-900/10"
                                  : "bg-white/[0.05] hover:bg-white/[0.12] text-zinc-200 border-white/10"
                            }`}
                          >
                            <span
                              className={`w-3 h-3 rounded-full shrink-0 ${cfg.dotClass}`}
                            />
                            <span>{cfg.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-1.5 whitespace-nowrap">
                  <button
                    onClick={handleDictionaryLookup}
                    className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                      isLight
                        ? "bg-stone-900/[0.06] hover:bg-stone-900/[0.12] text-stone-800 border-stone-900/10"
                        : "bg-white/[0.08] hover:bg-white/[0.14] text-zinc-100 border-white/10"
                    }`}
                  >
                    <svg
                      className="w-3.5 h-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <circle cx="12" cy="12" r="9" />
                      <line x1="3.6" y1="9" x2="20.4" y2="9" />
                      <line x1="3.6" y1="15" x2="20.4" y2="15" />
                      <path d="M12 3a14.5 14.5 0 0 0 0 18" />
                      <path d="M12 3a14.5 14.5 0 0 1 0 18" />
                    </svg>
                    <span>Define</span>
                  </button>
                  <button
                    onClick={handleSearchSelection}
                    className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                      isLight
                        ? "bg-blue-600/12 hover:bg-blue-600/20 text-blue-700 border-blue-600/20"
                        : "bg-blue-500/18 hover:bg-blue-500/28 text-blue-300 border-blue-400/25"
                    }`}
                  >
                    <svg
                      className="w-3.5 h-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <circle cx="11" cy="11" r="7" />
                      <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                    <span>Search</span>
                  </button>
                  <button
                    onClick={handleFinalizePendingHighlight}
                    className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition-colors cursor-pointer ${
                      isLight
                        ? "bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 border-amber-600/25"
                        : "bg-amber-500/18 hover:bg-amber-500/28 text-amber-300 border-amber-400/25"
                    }`}
                  >
                    <svg
                      className="w-3.5 h-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                    </svg>
                    <span>Highlight</span>
                  </button>
                  <button
                    onClick={closeContextUI}
                    aria-label="Cancel selection"
                    className={`p-1.5 rounded-xl text-xs transition-colors cursor-pointer ${
                      isLight
                        ? "hover:bg-stone-900/[0.08] text-stone-500"
                        : "hover:bg-white/[0.1] text-zinc-400"
                    }`}
                  >
                    <svg
                      className="w-3.5 h-3.5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                </div>
              )}
            </div>
          )}

        {/* FLOATING READ ALOUD MINI-PLAYER */}
        {showTtsBar && (
          <div
            className={`fixed left-1/2 -translate-x-1/2 z-20 px-3 w-full max-w-sm transition-all ${
              showHeaderFooter ? "bottom-16" : "bottom-8"
            }`}
          >
            <div
              className={`rounded-2xl border shadow-2xl backdrop-blur-xl px-3 py-2.5 flex flex-col gap-2 ${
                isLight
                  ? "bg-[#fdfaf3]/95 text-stone-800 border-stone-900/10"
                  : "bg-[#18181c]/95 text-zinc-100 border-white/10"
              }`}
            >
              {(ttsStage === "downloading" || ttsStage === "loading") && (
                <div className="px-1 flex flex-col gap-1">
                  <div className="flex items-center justify-between text-[11px] font-medium">
                    <span
                      className={isLight ? "text-stone-600" : "text-zinc-300"}
                    >
                      {ttsStage === "downloading"
                        ? "Downloading voice..."
                        : "Loading voice..."}
                    </span>
                    {ttsStage === "downloading" &&
                      ttsDownloadPercent !== null && (
                        <span className="tabular-nums opacity-80">
                          {ttsDownloadPercent}%
                        </span>
                      )}
                  </div>
                  <div
                    className={`h-1 w-full rounded-full overflow-hidden ${
                      isLight ? "bg-stone-900/10" : "bg-white/10"
                    }`}
                  >
                    <div
                      className={`h-full rounded-full transition-all duration-150 ${
                        isLight ? "bg-blue-600" : "bg-blue-400"
                      } ${
                        ttsStage === "loading" || ttsDownloadPercent === null
                          ? "w-full animate-pulse"
                          : ""
                      }`}
                      style={
                        ttsStage === "downloading" &&
                        ttsDownloadPercent !== null
                          ? { width: `${ttsDownloadPercent}%` }
                          : undefined
                      }
                    />
                  </div>
                </div>
              )}

              {ttsError && (
                <div
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-medium flex items-center justify-between gap-2 ${
                    isLight
                      ? "bg-rose-600/10 text-rose-700"
                      : "bg-rose-500/15 text-rose-300"
                  }`}
                >
                  <span className="leading-snug">{ttsError}</span>
                  <button
                    type="button"
                    onClick={() => setTtsError(null)}
                    aria-label="Dismiss read aloud error"
                    className="opacity-70 hover:opacity-100 cursor-pointer shrink-0 p-1.5 touch-manipulation"
                  >
                    ×
                  </button>
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                {/* Speed Control */}
                <button
                  type="button"
                  onClick={cycleTtsSpeed}
                  aria-label="Playback speed"
                  className={`h-11 min-w-[3.25rem] px-3 rounded-xl text-xs sm:text-sm font-semibold tabular-nums border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
                    isLight
                      ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/15 border-stone-900/10 text-stone-700"
                      : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/20 border-white/10 text-zinc-200"
                  }`}
                >
                  {ttsSpeed}×
                </button>

                {/* Transport Controls */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleStepTtsSentence(-1)}
                    aria-label="Previous line"
                    className={`w-11 h-11 rounded-xl border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
                      isLight
                        ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/15 border-stone-900/10 text-stone-700"
                        : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/20 border-white/10 text-zinc-200"
                    }`}
                  >
                    <svg
                      className="w-5 h-5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <polyline points="15 18 9 12 15 6" />
                    </svg>
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleTtsPlayPause}
                    aria-label={
                      ttsIsPlaying ? "Pause read aloud" : "Play read aloud"
                    }
                    className={`w-14 h-11 rounded-xl border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
                      isLight
                        ? "bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white border-blue-600"
                        : "bg-blue-500 hover:bg-blue-600 active:bg-blue-700 text-white border-blue-500"
                    }`}
                  >
                    {isTtsBusy && ttsIsPlaying ? (
                      <span className="w-5 h-5 rounded-full border-2 border-white border-t-transparent animate-spin" />
                    ) : ttsIsPlaying ? (
                      <svg
                        className="w-5 h-5"
                        viewBox="0 0 24 24"
                        fill="currentColor"
                      >
                        <rect x="6" y="5" width="4" height="14" rx="1" />
                        <rect x="14" y="5" width="4" height="14" rx="1" />
                      </svg>
                    ) : (
                      <svg
                        className="w-5 h-5 translate-x-[1px]"
                        viewBox="0 0 24 24"
                        fill="currentColor"
                      >
                        <polygon points="6 4 20 12 6 20 6 4" />
                      </svg>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => handleStepTtsSentence(1)}
                    aria-label="Next line"
                    className={`w-11 h-11 rounded-xl border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
                      isLight
                        ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/15 border-stone-900/10 text-stone-700"
                        : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/20 border-white/10 text-zinc-200"
                    }`}
                  >
                    <svg
                      className="w-5 h-5"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <polyline points="9 18 15 12 9 6" />
                    </svg>
                  </button>
                </div>

                {/* Close Read Aloud */}
                <button
                  type="button"
                  onClick={closeReadAloud}
                  aria-label="Close read aloud"
                  className={`w-11 h-11 rounded-xl border flex items-center justify-center transition-colors cursor-pointer touch-manipulation ${
                    isLight
                      ? "bg-stone-900/[0.04] text-stone-500 hover:bg-stone-900/[0.1] hover:text-stone-800 border-stone-900/10"
                      : "bg-white/[0.05] text-zinc-400 hover:bg-white/[0.12] hover:text-white border-white/10"
                  }`}
                >
                  <svg
                    className="w-5 h-5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* READER SYNC NOTIFICATION TOAST */}
        {syncNotice && (
          <div
            className={`fixed left-1/2 -translate-x-1/2 z-40 px-4 w-full max-w-md pointer-events-none transition-all ${
              showTtsBar
                ? showHeaderFooter
                  ? "bottom-32"
                  : "bottom-24"
                : showHeaderFooter
                  ? "bottom-16"
                  : "bottom-9"
            }`}
          >
            <div
              role="status"
              aria-live="polite"
              className={`pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-2xl border shadow-2xl backdrop-blur-md text-xs sm:text-sm font-medium ${
                isLight
                  ? "bg-[#fdfaf3]/95 text-stone-800 border-stone-900/10"
                  : "bg-[#1c1c21]/95 text-zinc-100 border-white/10"
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                  isLight
                    ? "bg-emerald-600/15 text-emerald-700"
                    : "bg-emerald-500/20 text-emerald-300"
                }`}
              >
                <svg
                  className="w-3.5 h-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </span>

              <span className="flex-1 leading-snug">{syncNotice}</span>

              <button
                type="button"
                aria-label="Dismiss sync notification"
                onClick={() => {
                  if (syncNoticeTimerRef.current) {
                    clearTimeout(syncNoticeTimerRef.current);
                    syncNoticeTimerRef.current = null;
                  }
                  setSyncNotice(null);
                }}
                className={`p-1 rounded-lg transition-colors shrink-0 cursor-pointer ${
                  isLight
                    ? "text-stone-500 hover:bg-stone-900/10 hover:text-stone-800"
                    : "text-zinc-400 hover:bg-white/10 hover:text-white"
                }`}
              >
                <svg
                  className="w-3.5 h-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>
          </div>
        )}

        {/* PERSISTENT FOOTER */}
        {!showHeaderFooter && !showSidebar && (
          <div
            onClick={() => setShowHeaderFooter(true)}
            className={`h-6 w-full shrink-0 flex items-center justify-between px-4 text-[10px] uppercase tracking-widest font-semibold relative z-10 cursor-pointer select-none ${
              isLight
                ? "bg-[#fbf5e6] text-stone-500"
                : "bg-[#1c1c1c] text-zinc-500"
            }`}
          >
            <div className="flex-1">{pageInfo}</div>
            <div className="flex-1 text-center truncate px-2">
              {currentChapter}
            </div>
            <div className="flex-1 text-right">{currentPercentage}%</div>
          </div>
        )}

        {/* FOOTER CONTROLS */}
        {showHeaderFooter && (
          <div
            className={`px-3 py-2 flex items-center justify-between border-t backdrop-blur-md relative z-10 ${
              isLight
                ? "bg-[#f4ecd8]/92 text-stone-800 border-stone-900/10"
                : "bg-[#18181c]/92 text-zinc-100 border-white/[0.08]"
            }`}
          >
            {/* Left Side: Typography, Reader Theme & Read Aloud */}
            <div className="relative w-1/3">
              <button
                onClick={() => setShowFontMenu(!showFontMenu)}
                className={`rounded-xl font-semibold text-sm py-2 px-3 flex items-center justify-center border transition-colors cursor-pointer ${
                  isLight
                    ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] border-stone-900/10 text-stone-800"
                    : "bg-white/[0.07] hover:bg-white/[0.14] border-white/10 text-zinc-100"
                }`}
              >
                Aa
              </button>

              {showFontMenu && (
                <div
                  className={`absolute bottom-full left-0 mb-3 p-3 rounded-2xl shadow-2xl border backdrop-blur-xl flex flex-col gap-2.5 min-w-[160px] ${
                    isLight
                      ? "bg-[#fdfaf3]/95 text-stone-800 border-stone-900/10"
                      : "bg-[#18181c]/95 text-zinc-100 border-white/10"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      onClick={() => changeFontSize(-10)}
                      className={`w-8 h-8 rounded-xl font-semibold text-lg flex items-center justify-center border transition-colors cursor-pointer ${
                        isLight
                          ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] border-stone-900/10"
                          : "bg-white/[0.07] hover:bg-white/[0.14] border-white/10"
                      }`}
                    >
                      −
                    </button>
                    <span className="w-12 text-center text-xs font-semibold">
                      {fontSize}%
                    </span>
                    <button
                      onClick={() => changeFontSize(10)}
                      className={`w-8 h-8 rounded-xl font-semibold text-lg flex items-center justify-center border transition-colors cursor-pointer ${
                        isLight
                          ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] border-stone-900/10"
                          : "bg-white/[0.07] hover:bg-white/[0.14] border-white/10"
                      }`}
                    >
                      +
                    </button>
                  </div>

                  <div
                    className={`border-t ${
                      isLight ? "border-stone-900/10" : "border-white/10"
                    }`}
                  />

                  <button
                    onClick={toggleTheme}
                    className={`w-full py-2 px-3 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap cursor-pointer ${
                      isLight
                        ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] border-stone-900/10"
                        : "bg-white/[0.07] hover:bg-white/[0.14] border-white/10"
                    }`}
                  >
                    {theme === "dark" ? "Light mode" : "Dark mode"}
                  </button>

                  <div
                    className={`border-t ${
                      isLight ? "border-stone-900/10" : "border-white/10"
                    }`}
                  />

                  <button
                    onClick={handleOpenReadAloud}
                    className={`w-full py-2 px-3 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap flex items-center justify-center gap-1.5 cursor-pointer ${
                      ttsBarOpen
                        ? isLight
                          ? "bg-blue-600/12 hover:bg-blue-600/20 text-blue-700 border-blue-600/20"
                          : "bg-blue-500/18 hover:bg-blue-500/28 text-blue-300 border-blue-400/25"
                        : isLight
                          ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] border-stone-900/10"
                          : "bg-white/[0.07] hover:bg-white/[0.14] border-white/10"
                    }`}
                  >
                    <svg
                      className="w-3.5 h-3.5 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                    </svg>
                    <span>Read Aloud</span>
                  </button>
                </div>
              )}
            </div>

            {/* Center Side: Navigation and Page Info */}
            <div className="flex items-center gap-3 sm:gap-5">
              <button
                onClick={() => {
                  if (ttsBarOpenRef.current) {
                    pauseReadAloud(true);
                  }
                  hasUserInputRef.current = true;
                  scrollAnimTargetRef.current = null;
                  rendition?.prev();
                }}
                aria-label="Previous page"
                className={`flex items-center justify-center rounded-xl p-2 border transition-colors cursor-pointer ${
                  isLight
                    ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/20 border-stone-900/10"
                    : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/25 border-white/10"
                }`}
              >
                <svg
                  className="w-4 h-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="15 18 9 12 15 6" />
                </svg>
              </button>

              <div
                className={`text-center text-[11px] uppercase whitespace-nowrap font-semibold tracking-wider ${
                  isLight ? "text-stone-600" : "text-zinc-400"
                }`}
              >
                {pageInfo}
              </div>

              <button
                onClick={() => {
                  if (ttsBarOpenRef.current) {
                    pauseReadAloud(true);
                  }
                  hasUserInputRef.current = true;
                  scrollAnimTargetRef.current = null;
                  rendition?.next();
                }}
                aria-label="Next page"
                className={`flex items-center justify-center rounded-xl p-2 border transition-colors cursor-pointer ${
                  isLight
                    ? "bg-stone-900/[0.05] hover:bg-stone-900/[0.1] active:bg-stone-900/20 border-stone-900/10"
                    : "bg-white/[0.07] hover:bg-white/[0.14] active:bg-white/25 border-white/10"
                }`}
              >
                <svg
                  className="w-4 h-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </button>
            </div>

            {/* Right Side: Search */}
            <div className="w-1/3 flex justify-end">
              <button
                onClick={handleSearchSelection}
                aria-label="Search book"
                className={`rounded-xl p-2.5 border transition-colors cursor-pointer ${
                  isLight
                    ? "bg-blue-600/12 hover:bg-blue-600/20 text-blue-700 border-blue-600/20"
                    : "bg-blue-500/18 hover:bg-blue-500/28 text-blue-300 border-blue-400/25"
                }`}
              >
                <svg
                  className="w-4 h-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="11" cy="11" r="7" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
