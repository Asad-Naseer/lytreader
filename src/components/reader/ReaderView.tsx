import type { Dispatch, RefObject, SetStateAction } from "react";
import type { Book } from "../../App";
import type { HighlightColor } from "../../utils/highlightColors";
import type { DictionaryLookupResult } from "../../dictionary/types";
import type { ViewportRect } from "../../utils/readAloud";
import type {
  DarkShelfTheme,
  LightShelfTheme,
  ShelfTheme,
} from "../../theme";
import { getToggledLightDarkTheme } from "../../theme";
import type { ChapterOverscrollState } from "./ChapterOverscrollIndicator";
import type { FloatingBarPosition } from "./useDraggableFloatingBar";
import type { ScrollAnimTarget } from "./readerDomUtils";
import type {
  ContextCardAnchor,
  DeleteMenuState,
  HighlightItem,
  NoteModalState,
  ReadingMode,
  SelectionEdgeTurnIndicator,
  SelectionHandleEdge,
  SelectionOverlayGeometry,
  TocItem,
} from "./readerUtils";
import type { TtsStage } from "./useTtsEngine";
import ChapterOverscrollIndicator from "./ChapterOverscrollIndicator";
import ReaderTopBar from "./ReaderTopBar";
import ReaderFooter from "./ReaderFooter";
import ReadAloudPlayer from "./ReadAloudPlayer";
import ReturnPositionBar from "./ReturnPositionBar";
import ReaderSyncToast from "./ReaderSyncToast";
import HighlightNoteModal from "./HighlightNoteModal";
import HighlightNoteIndicators from "./HighlightNoteIndicators";
import BookSearchModal from "./BookSearchModal";
import ReaderSidebar from "./ReaderSidebar";
import ReaderContextCard from "./ReaderContextCard";
import SelectionOverlay from "./SelectionOverlay";
import ImageViewerModal from "../ImageViewerModal";
import DictionaryPromptModal from "../DictionaryPromptModal";
import DictionaryDefinitionModal from "../DictionaryDefinitionModal";
import HighlightColorInfoModal from "./HighlightColorInfoModal";

const PAGINATED_BASE_MAX_WIDTH = 1440;
const PAGINATED_LARGE_MAX_WIDTH = 1760;
const PAGINATED_MIN_SIDE_MARGIN = 48;

interface ReaderViewProps {
backwardsOnly: boolean;
beginSelectionHandleDrag: (edge: SelectionHandleEdge, clientX: number, clientY: number, pointerType: string) => void;
book: any;
bookData: Book;
changeFontSize: (delta: number) => void;
chapterOverscroll: ChapterOverscrollState | null;
closeContextUI: () => void;
closeNoteModal: () => void;
closeOverlayAndRestore: (setOverlayOpen: (open: boolean) => void) => void;
closeReadAloud: () => void;
colorNotice: string | null;
colorOrder: HighlightColor[];
contextCardAnchor: ContextCardAnchor | null;
currentChapter: string;
currentChapterHref: string;
currentPercentage: number;
cycleTtsSpeed: () => void;
definitionResult: DictionaryLookupResult | null;
deleteMenu: DeleteMenuState | null;
dictionaryPromptQuery: string | null;
dismissColorNotice: () => void;
dismissSyncNotice: () => void;
endSelectionHandleDrag: (edge: SelectionHandleEdge, clientX: number, clientY: number, cancelled: boolean) => void;
fontSize: number;
getActiveSentenceRects: (containerEl: HTMLElement | null) => ViewportRect[];
handleChangeHighlightColorWithHint: (cfi: string, color: HighlightColor) => void;
handleChangeReadingMode: (nextMode: ReadingMode) => void;
handleClose: () => Promise<void>;
handleCopySelection: () => Promise<boolean>;
handleDefinitionModalLookup: (rawQuery: string, forceOnline: boolean) => void;
handleDictionaryLookup: (forceOnline: boolean) => void;
handleDictionaryPromptCancel: () => void;
handleDictionaryPromptDeclined: () => void;
handleDictionaryPromptDownloaded: () => void;
handleDismissReturnPosition: () => void;
handleFinalizePendingHighlight: () => void;
handleOpenPhoto: (url: string) => void;
handleOpenReadAloud: () => void;
handleRemoveHighlight: (cfi: string) => Promise<void>;
handleReorderHighlightColors: (fromIndex: number, toIndex: number) => void;
handleReturnToOriginalPosition: () => Promise<void>;
handleSaveHighlightNote: (cfi: string, rawNote: string) => Promise<void>;
handleSearchSelection: () => void;
handleSelectHighlight: (cfi: string) => Promise<void>;
handleSelectSearchResult: (cfi: string) => Promise<void>;
handleSelectTocItem: (href: string) => Promise<void>;
handleStepTtsSentence: (delta: -1 | 1) => void;
handleToggleTtsPlayPause: () => void;
hasUserInputRef: RefObject<boolean>;
highlightsList: HighlightItem[];
highlightsSearch: string;
isDoublePage: boolean;
isHighlightModified: boolean;
isLight: boolean;
locationsPromiseRef: RefObject<Promise<any> | null>;
markSyncExplicitNavigation: () => void;
moveSelectionHandleDrag: (edge: SelectionHandleEdge, clientX: number, clientY: number) => void;
notedHighlights: HighlightItem[];
noteModal: NoteModalState | null;
openHighlightNoteModal: (cfi: string) => void;
openOverlayWithCfi: (setOverlayOpen: (open: boolean) => void) => void;
overlayInputFocusedRef: RefObject<boolean>;
pageInfo: string;
pauseReadAloud: (clearChapterSentences?: boolean) => void;
pauseSelectionEdgeAutoTurn: () => void;
photoViewerUrl: string | null;
readerContainerRef: RefObject<HTMLDivElement | null>;
readerViewportRef: RefObject<HTMLDivElement | null>;
returnOriginCfi: string | null;
readingMode: ReadingMode;
rendition: any;
scrollAnimTargetRef: RefObject<ScrollAnimTarget | null>;
searchQuery: string;
selectedDarkTheme: DarkShelfTheme;
selectedLightTheme: LightShelfTheme;
selectionEdgeTurnIndicator: SelectionEdgeTurnIndicator | null;
selectionGeometry: SelectionOverlayGeometry | null;
selectionHandlesHidden: boolean;
selectionHighlightColor: HighlightColor | null;
selectionText: string;
setDefinitionResult: Dispatch<SetStateAction<DictionaryLookupResult | null>>;
setDeleteMenu: Dispatch<SetStateAction<DeleteMenuState | null>>;
setHighlightsSearch: Dispatch<SetStateAction<string>>;
setPhotoViewerUrl: Dispatch<SetStateAction<string | null>>;
setSearchQuery: Dispatch<SetStateAction<string>>;
setShowFontMenu: Dispatch<SetStateAction<boolean>>;
setShowHeaderFooter: Dispatch<SetStateAction<boolean>>;
setShowHighlightColorInfo: Dispatch<SetStateAction<boolean>>;
setShowSearch: Dispatch<SetStateAction<boolean>>;
setShowSidebar: Dispatch<SetStateAction<boolean>>;
setSidebarTab: Dispatch<SetStateAction<"toc" | "highlights" | "photos">>;
setTtsBarRect: Dispatch<SetStateAction<ViewportRect | null>>;
setTtsError: Dispatch<SetStateAction<string | null>>;
setTtsPlayerPosition: Dispatch<SetStateAction<FloatingBarPosition | null>>;
showFontMenu: boolean;
showHeaderFooter: boolean;
showHighlightColorInfo: boolean;
showSearch: boolean;
showSidebar: boolean;
sidebarTab: "toc" | "highlights" | "photos";
suppressNoteDismissClickRef: RefObject<boolean>;
syncNotice: string | null;
theme: ShelfTheme;
toc: TocItem[];
toggleBackwardsOnly: () => void;
toggleLightDarkTheme: () => void;
ttsBarOpen: boolean;
ttsBarOpenRef: RefObject<boolean>;
ttsBarRect: ViewportRect | null;
ttsDownloadPercent: number | null;
ttsError: string | null;
ttsHighlightVersion: number;
ttsIsPlaying: boolean;
ttsPlayerPosition: FloatingBarPosition | null;
ttsSpeed: number;
ttsStage: TtsStage;
viewerRef: RefObject<HTMLDivElement | null>;}

export default function ReaderView({
  backwardsOnly,
  beginSelectionHandleDrag,
  book,
  bookData,
  changeFontSize,
  chapterOverscroll,
  closeContextUI,
  closeNoteModal,
  closeOverlayAndRestore,
  closeReadAloud,
  colorNotice,
  colorOrder,
  contextCardAnchor,
  currentChapter,
  currentChapterHref,
  currentPercentage,
  cycleTtsSpeed,
  definitionResult,
  deleteMenu,
  dictionaryPromptQuery,
  dismissColorNotice,
  dismissSyncNotice,
  endSelectionHandleDrag,
  fontSize,
  getActiveSentenceRects,
  handleChangeHighlightColorWithHint,
  handleChangeReadingMode,
  handleClose,
  handleCopySelection,
  handleDefinitionModalLookup,
  handleDictionaryLookup,
  handleDictionaryPromptCancel,
  handleDictionaryPromptDeclined,
  handleDictionaryPromptDownloaded,
  handleDismissReturnPosition,
  handleFinalizePendingHighlight,
  handleOpenPhoto,
  handleOpenReadAloud,
  handleRemoveHighlight,
  handleReorderHighlightColors,
  handleReturnToOriginalPosition,
  handleSaveHighlightNote,
  handleSearchSelection,
  handleSelectHighlight,
  handleSelectSearchResult,
  handleSelectTocItem,
  handleStepTtsSentence,
  handleToggleTtsPlayPause,
  hasUserInputRef,
  highlightsList,
  highlightsSearch,
  isDoublePage,
  isHighlightModified,
  isLight,
  locationsPromiseRef,
  markSyncExplicitNavigation,
  moveSelectionHandleDrag,
  notedHighlights,
  noteModal,
  openHighlightNoteModal,
  openOverlayWithCfi,
  overlayInputFocusedRef,
  pageInfo,
  pauseReadAloud,
  pauseSelectionEdgeAutoTurn,
  photoViewerUrl,
  readerContainerRef,
  readerViewportRef,
  returnOriginCfi,
  readingMode,
  rendition,
  scrollAnimTargetRef,
  searchQuery,
  selectedDarkTheme,
  selectedLightTheme,
  selectionEdgeTurnIndicator,
  selectionGeometry,
  selectionHandlesHidden,
  selectionHighlightColor,
  selectionText,
  setDefinitionResult,
  setDeleteMenu,
  setHighlightsSearch,
  setPhotoViewerUrl,
  setSearchQuery,
  setShowFontMenu,
  setShowHeaderFooter,
  setShowHighlightColorInfo,
  setShowSearch,
  setShowSidebar,
  setSidebarTab,
  setTtsBarRect,
  setTtsError,
  setTtsPlayerPosition,
  showFontMenu,
  showHeaderFooter,
  showHighlightColorInfo,
  showSearch,
  showSidebar,
  sidebarTab,
  suppressNoteDismissClickRef,
  syncNotice,
  theme,
  toc,
  toggleBackwardsOnly,
  toggleLightDarkTheme,
  ttsBarOpen,
  ttsBarOpenRef,
  ttsBarRect,
  ttsDownloadPercent,
  ttsError,
  ttsHighlightVersion,
  ttsIsPlaying,
  ttsPlayerPosition,
  ttsSpeed,
  ttsStage,
  viewerRef,
}: ReaderViewProps) {
  const showTtsBar =
    ttsBarOpen && !showSidebar && !showSearch && !noteModal;
  const approxViewportHeight =
    typeof window !== "undefined" ? Math.max(0, window.innerHeight - 24) : 800;
  const ttsOccupyingBottom = Boolean(
    showTtsBar &&
    (!ttsBarRect ||
      ttsBarRect.bottom >
      Math.max(approxViewportHeight * 0.5, approxViewportHeight - 135)),
  );
  const showReturnPositionBar =
    Boolean(returnOriginCfi) &&
    !showSidebar &&
    !showSearch &&
    !noteModal;

  return (
    <div
      ref={readerContainerRef}
      className={`theme-${theme} neo-reader-paper absolute inset-0 overflow-hidden`}
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingBottom: "var(--neo-safe-bottom)",
        paddingLeft: "env(safe-area-inset-left)",
        paddingRight: "env(safe-area-inset-right)",
      }}
    >
      <div className="relative w-full h-full flex flex-col overflow-hidden">
      {/* TOP BAR */}
      {showHeaderFooter && (
        <ReaderTopBar
          isLight={isLight}
          overlay={readingMode === "paginated"}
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
        className="flex-1 min-h-0 flex flex-col relative z-0 overflow-hidden neo-reader-paper"
      >
        {/* THE VIEWER */}
        <div
          ref={viewerRef}
          style={
            readingMode === "paginated"
              ? {
                maxWidth: `clamp(${PAGINATED_BASE_MAX_WIDTH}px, calc(100% - ${PAGINATED_MIN_SIDE_MARGIN * 2}px), ${PAGINATED_LARGE_MAX_WIDTH}px)`,
              }
              : undefined
          }
          className={`flex-1 min-h-0 overflow-hidden relative z-0 neo-reader-paper ${readingMode === "paginated"
              ? "w-full mx-auto [&_.epub-container]:overflow-y-hidden [&_.epub-container]:overscroll-x-contain [&_.epub-container]:[touch-action:pan-y_pinch-zoom]"
              : ""
            } [&_.epub-container]:overflow-x-hidden [&_.epub-container]:[scrollbar-width:none] [&_.epub-container::-webkit-scrollbar]:hidden [&_g.epubjs-hl]:opacity-30 [&_g.epubjs-hl]:[fill-opacity:1] [&_g.epubjs-hl_rect]:[fill-opacity:1] [&_g.epubjs-hl-preview]:opacity-30 [&_g.epubjs-hl-preview]:[fill-opacity:1] [&_g.epubjs-hl-preview_rect]:[fill-opacity:1]`}
        ></div>

        {/* CENTER BOOK SPINE DIVIDER IN DOUBLE-PAGE PAGED MODE */}
        {readingMode === "paginated" && isDoublePage && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-4 bottom-4 left-1/2 -translate-x-1/2 w-0.5 z-[1] bg-neo-border/30"
          />
        )}

        {/* NOTE INDICATORS & CLICKABLE NOTE POPUP FOR HIGHLIGHTED NOTES */}
        <HighlightNoteIndicators
          book={book}
          rendition={rendition}
          viewerRef={viewerRef}
          viewportRef={readerViewportRef}
          notedHighlights={notedHighlights}
          isLight={isLight}
          readingMode={readingMode}
          fontSize={fontSize}
          theme={theme}
          showHeaderFooter={showHeaderFooter}
          showTtsBar={ttsOccupyingBottom}
          hidden={showSidebar || showSearch || Boolean(noteModal)}
          hasContextCard={Boolean(
            contextCardAnchor && (selectionText || deleteMenu),
          )}
          suppressDismissClickRef={suppressNoteDismissClickRef}
          onOpenNoteModal={openHighlightNoteModal}
        />

        {/* CHAPTER BOUNDARY COMPLETING LINE-CIRCLE INDICATOR */}
        <ChapterOverscrollIndicator
          chapterOverscroll={chapterOverscroll}
          isLight={isLight}
          showTtsBar={ttsOccupyingBottom}
        />

        {/* CUSTOM THEMED SELECTION HIGHLIGHT + DRAG HANDLES */}
        {(selectionGeometry || selectionEdgeTurnIndicator) &&
          !showSidebar &&
          !showSearch &&
          !noteModal && (
            <SelectionOverlay
              geometry={selectionGeometry}
              highlightColor={selectionHighlightColor}
              edgeTurnIndicator={selectionEdgeTurnIndicator}
              hideHandles={selectionHandlesHidden}
              onDragStart={beginSelectionHandleDrag}
              onDragMove={moveSelectionHandleDrag}
              onDragEnd={endSelectionHandleDrag}
              onDragOutOfBounds={pauseSelectionEdgeAutoTurn}
            />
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
              selectionGeometry={selectionGeometry}
              showTtsBar={ttsOccupyingBottom}
              showHeaderFooter={showHeaderFooter}
              selectionText={selectionText}
              deleteMenu={deleteMenu}
              isLight={isLight}
              isModifiedHighlight={isHighlightModified}
              onOpenNote={openHighlightNoteModal}
              onToggleColors={() =>
                setDeleteMenu((prev) =>
                  prev ? { ...prev, showColors: !prev.showColors } : prev,
                )
              }
              colorOrder={colorOrder}
              onChangeColor={handleChangeHighlightColorWithHint}
              onReorderColors={handleReorderHighlightColors}
              onDeleteHighlight={(cfi) => void handleRemoveHighlight(cfi)}
              onSaveHighlightChanges={handleFinalizePendingHighlight}
              onCloseDeleteMenu={closeContextUI}
              onDefine={handleDictionaryLookup}
              onCopySelection={handleCopySelection}
              onSearchSelection={handleSearchSelection}
              onHighlightSelection={handleFinalizePendingHighlight}
              onCloseSelection={closeContextUI}
            />
          )}

        {/* RETURN TO ORIGINAL POSITION AFTER JUMPING VIA HIGHLIGHT, CHAPTER, OR SEARCH */}
        {showReturnPositionBar && (
          <ReturnPositionBar
            isLight={isLight}
            showTtsBar={ttsOccupyingBottom}
            ttsBarRect={showTtsBar ? ttsBarRect : null}
            hasSyncNotice={Boolean(syncNotice)}
            hasBottomOverlay={
              readingMode === "paginated" && showHeaderFooter
            }
            onReturn={() => void handleReturnToOriginalPosition()}
            onDismiss={handleDismissReturnPosition}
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
            containerRef={readerViewportRef}
            readingMode={readingMode}
            isDoublePage={isDoublePage}
            hasTopOverlay={showHeaderFooter}
            hasBottomOverlay={
              readingMode === "paginated" && showHeaderFooter
            }
            ttsHighlightVersion={ttsHighlightVersion}
            savedPosition={ttsPlayerPosition}
            onSavedPositionChange={setTtsPlayerPosition}
            getActiveSentenceRects={getActiveSentenceRects}
            onBarRectChange={setTtsBarRect}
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
            showTtsBar={ttsOccupyingBottom}
            onDismiss={dismissSyncNotice}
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
        nextTheme={getToggledLightDarkTheme(
          theme,
          selectedLightTheme,
          selectedDarkTheme,
        )}
        readingMode={readingMode}
        showFontMenu={showFontMenu}
        ttsBarOpen={ttsBarOpen}
        onExpandFooter={() => setShowHeaderFooter(true)}
        onToggleFontMenu={() => setShowFontMenu((prev) => !prev)}
        onChangeFontSize={changeFontSize}
        onToggleTheme={toggleLightDarkTheme}
        onChangeReadingMode={handleChangeReadingMode}
        onOpenReadAloud={handleOpenReadAloud}
        onPrevPage={() => {
          if (ttsBarOpenRef.current) {
            pauseReadAloud(true);
          }
          markSyncExplicitNavigation();
          hasUserInputRef.current = true;
          scrollAnimTargetRef.current = null;
          rendition?.prev();
        }}
        onNextPage={() => {
          if (ttsBarOpenRef.current) {
            pauseReadAloud(true);
          }
          markSyncExplicitNavigation();
          hasUserInputRef.current = true;
          scrollAnimTargetRef.current = null;
          rendition?.next();
        }}
        onOpenSearch={handleSearchSelection}
      />

      {/* HIGHLIGHT COLOR DEFAULT NOTIFICATION (above reader bars/Read Aloud) */}
      {colorNotice && (
        <div
          className="absolute left-1/2 -translate-x-1/2 z-50 px-4 w-full max-w-md pointer-events-none"
          style={{
            bottom: ttsOccupyingBottom
              ? 190
              : showHeaderFooter
                ? 88
                : 40,
          }}
        >
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto neo-floating flex items-center gap-3 px-4 py-3 text-xs sm:text-sm font-bold"
          >
            <span className="w-6 h-6 rounded-neo border-2 border-neo-border bg-neo-success-soft text-neo-success-soft-ink flex items-center justify-center shrink-0">
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </span>
            <span className="flex-1 leading-snug">{colorNotice}</span>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={dismissColorNotice}
              className="neo-btn neo-btn--icon-sm neo-btn--danger-hover shrink-0"
            >
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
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
      </div>

      {photoViewerUrl && (
        <ImageViewerModal
          url={photoViewerUrl}
          theme={theme}
          bookTitle={bookData.name.replace(/\.epub$/i, "")}
          onClose={() => setPhotoViewerUrl(null)}
        />
      )}

      {dictionaryPromptQuery !== null && (
        <DictionaryPromptModal
          theme={theme}
          query={dictionaryPromptQuery}
          onCancel={handleDictionaryPromptCancel}
          onDecline={handleDictionaryPromptDeclined}
          onDownloaded={handleDictionaryPromptDownloaded}
        />
      )}

      <HighlightColorInfoModal
        isOpen={showHighlightColorInfo}
        theme={theme}
        colorOrder={colorOrder}
        onClose={() => setShowHighlightColorInfo(false)}
      />

      {definitionResult && (
        <DictionaryDefinitionModal
          theme={theme}
          result={definitionResult}
          onDefine={handleDefinitionModalLookup}
          onClose={() => setDefinitionResult(null)}
        />
      )}
    </div>  );
}
