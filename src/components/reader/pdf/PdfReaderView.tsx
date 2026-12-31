import { useEffect, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { Book } from "../../../App";
import type { HighlightColor } from "../../../utils/highlightColors";
import type { DictionaryLookupResult } from "../../../dictionary/types";
import type { ViewportRect } from "../../../utils/readAloud";
import type { ShelfTheme } from "../../../theme";
import type { FloatingBarPosition } from "../useDraggableFloatingBar";
import type {
  HighlightItem,
  NoteModalState,
  ReadingMode,
  TocItem,
} from "../readerUtils";
import type { TtsStage } from "../useTtsEngine";
import type { PdfSession, PdfPageSize, PdfLinkArea } from "../../../pdf/pdfSession";
import type { PdfPointAnchor } from "../../../pdf/pdfText";
import type { FlatOutlineEntry } from "../../../pdf/pdfOutline";
import type { PdfDocumentHandle } from "./PdfDocumentView";
import type { PdfPageRegistry } from "./pdfPageRuntime";
import type { PdfPageHighlightSegment } from "./PdfPageView";
import type { PdfSelectionController } from "./usePdfSelection";
import type { PdfTtsHighlight } from "./usePdfReadAloud";
import type { PdfThumbnailSource } from "../ReaderSidebar";
import PdfDocumentView from "./PdfDocumentView";
import PdfExtractedDocumentView from "./PdfExtractedDocumentView";
import PdfNoteIndicators from "./PdfNoteIndicators";
import PdfSearchModal from "./PdfSearchModal";
import ReaderTopBar from "../ReaderTopBar";
import ReaderFooter from "../ReaderFooter";
import ReaderSidebar from "../ReaderSidebar";
import ReaderSyncToast from "../ReaderSyncToast";
import ReadAloudPlayer from "../ReadAloudPlayer";
import ReturnPositionBar from "../ReturnPositionBar";
import ReaderContextCard from "../ReaderContextCard";
import SelectionOverlay from "../SelectionOverlay";
import HighlightNoteModal from "../HighlightNoteModal";
import HighlightColorInfoModal from "../HighlightColorInfoModal";
import DictionaryPromptModal from "../../DictionaryPromptModal";
import DictionaryDefinitionModal from "../../DictionaryDefinitionModal";
import ImageViewerModal from "../../ImageViewerModal";
import ChapterOverscrollIndicator, {
  type ChapterOverscrollState,
} from "../ChapterOverscrollIndicator";
import { isDoublePageViewport } from "../readerLayoutPolicy";

interface PdfReaderViewProps {
  bookData: Book;
  theme: ShelfTheme;
  isLight: boolean;
  nextTheme: ShelfTheme;

  onCloseBook: () => void;
  readerContainerRef: RefObject<HTMLDivElement | null>;
  readerViewportRef: RefObject<HTMLDivElement | null>;
  viewerRef: RefObject<HTMLDivElement | null>;
  session: PdfSession;
  numPages: number;
  pageSizes: Map<number, PdfPageSize>;
  registry: PdfPageRegistry;
  readingMode: ReadingMode;
  zoomPercent: number;
  pageOverscroll: ChapterOverscrollState | null;
  extractedTextMode: boolean;
  textSizePercent: number;
  documentHandleRef: RefObject<PdfDocumentHandle | null>;
  highlightSegmentsByPage: Map<number, PdfPageHighlightSegment[]>;
  ttsHighlight: PdfTtsHighlight | null;
  onPositionChange: (anchor: PdfPointAnchor, percentage: number) => void;
  onLinkClick: (link: PdfLinkArea) => void;
  pdfThumbnailSource: PdfThumbnailSource;
  selection: PdfSelectionController;
  layoutVersion: string;

  onDictionaryLookup: (forceOnline: boolean) => void;
  onDefinitionModalLookup: (rawQuery: string, forceOnline: boolean) => void;
  onCopySelection: () => Promise<boolean>;
  onSearchSelection: () => void;
  onRequestColorChange: (cfi: string, color: HighlightColor) => void;
  onRequestColorReorder: (fromIndex: number, toIndex: number) => void;
  onRequestRemoveHighlight: (cfi: string) => void;
  onRequestFinalizeHighlight: () => void;

  noteModal: NoteModalState | null;
  onCloseNoteModal: () => void;
  onSaveHighlightNote: (cfi: string, rawNote: string) => Promise<void>;
  onOpenNoteModal: (cfi: string) => void;
  onInputFocus: () => void;

  showSearch: boolean;
  searchQuery: string;
  setSearchQuery: Dispatch<SetStateAction<string>>;
  backwardsOnly: boolean;
  onToggleBackwardsOnly: () => void;
  onCloseSearch: () => void;
  onSelectSearchResult: (cfi: string) => Promise<void>;

  showSidebar: boolean;
  sidebarTab: "toc" | "highlights" | "photos";
  setSidebarTab: Dispatch<SetStateAction<"toc" | "highlights" | "photos">>;
  toc: TocItem[];
  outlineFlat: FlatOutlineEntry[];
  currentAnchor: PdfPointAnchor;
  currentPercentage: number;
  currentChapter: string;
  currentChapterHref: string;
  highlightsList: HighlightItem[];
  highlightsSearch: string;
  setHighlightsSearch: Dispatch<SetStateAction<string>>;
  onSelectTocItem: (href: string) => Promise<void>;
  onSelectHighlight: (cfi: string) => Promise<void>;
  onOpenPhoto: (url: string) => void;
  onCloseSidebar: () => void;

  showHeaderFooter: boolean;
  setShowHeaderFooter: Dispatch<SetStateAction<boolean>>;
  showFontMenu: boolean;
  setShowFontMenu: Dispatch<SetStateAction<boolean>>;
  onOpenSidebar: () => void;
  onChangeZoom: (delta: number) => void;
  onToggleTheme: () => void;
  onChangeReadingMode: (mode: ReadingMode) => void;
  onToggleExtractedTextMode: () => void;
  onOpenReadAloud: () => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onOpenSearch: () => void;

  ttsBarOpen: boolean;
  ttsIsPlaying: boolean;
  ttsStage: TtsStage;
  ttsDownloadPercent: number | null;
  ttsSpeed: number;
  ttsError: string | null;
  ttsHighlightVersion: number;
  ttsPlayerPosition: FloatingBarPosition | null;
  setTtsPlayerPosition: Dispatch<SetStateAction<FloatingBarPosition | null>>;
  ttsBarRect: ViewportRect | null;
  setTtsBarRect: Dispatch<SetStateAction<ViewportRect | null>>;
  onDismissTtsError: () => void;
  onCycleTtsSpeed: () => void;
  onToggleTtsPlayPause: () => void;
  onStepTtsSentence: (delta: -1 | 1) => void;
  onCloseReadAloud: () => void;
  getActiveSentenceRects: (containerEl: HTMLElement | null) => ViewportRect[];

  returnOriginCfi: string | null;
  onReturnToOriginalPosition: () => Promise<void>;
  onDismissReturnPosition: () => void;

  colorNotice: string | null;
  onDismissColorNotice: () => void;
  colorOrder: HighlightColor[];
  showHighlightColorInfo: boolean;
  onCloseHighlightColorInfo: () => void;
  syncNotice: string | null;
  onDismissSyncNotice: () => void;

  photoViewerUrl: string | null;
  onClosePhotoViewer: () => void;
  dictionaryPromptQuery: string | null;
  onDictionaryPromptCancel: () => void;
  onDictionaryPromptDeclined: () => void;
  onDictionaryPromptDownloaded: () => void;
  definitionResult: DictionaryLookupResult | null;
  onCloseDefinition: () => void;
}

export default function PdfReaderView({
  bookData,
  theme,
  isLight,
  nextTheme,
  onCloseBook,
  readerContainerRef,
  readerViewportRef,
  viewerRef,
  session,
  numPages,
  pageSizes,
  registry,
  readingMode,
  zoomPercent,
  pageOverscroll,
  extractedTextMode,
  textSizePercent,
  documentHandleRef,
  highlightSegmentsByPage,
  ttsHighlight,
  onPositionChange,
  onLinkClick,
  pdfThumbnailSource,
  selection,
  layoutVersion,
  onDictionaryLookup,
  onDefinitionModalLookup,
  onCopySelection,
  onSearchSelection,
  onRequestColorChange,
  onRequestColorReorder,
  onRequestRemoveHighlight,
  onRequestFinalizeHighlight,
  noteModal,
  onCloseNoteModal,
  onSaveHighlightNote,
  onOpenNoteModal,
  onInputFocus,
  showSearch,
  searchQuery,
  setSearchQuery,
  backwardsOnly,
  onToggleBackwardsOnly,
  onCloseSearch,
  onSelectSearchResult,
  showSidebar,
  sidebarTab,
  setSidebarTab,
  toc,
  outlineFlat,
  currentAnchor,
  currentPercentage,
  currentChapter,
  currentChapterHref,
  highlightsList,
  highlightsSearch,
  setHighlightsSearch,
  onSelectTocItem,
  onSelectHighlight,
  onOpenPhoto,
  onCloseSidebar,
  showHeaderFooter,
  setShowHeaderFooter,
  showFontMenu,
  setShowFontMenu,
  onOpenSidebar,
  onChangeZoom,
  onToggleTheme,
  onChangeReadingMode,
  onToggleExtractedTextMode,
  onOpenReadAloud,
  onPrevPage,
  onNextPage,
  onOpenSearch,
  ttsBarOpen,
  ttsIsPlaying,
  ttsStage,
  ttsDownloadPercent,
  ttsSpeed,
  ttsError,
  ttsHighlightVersion,
  ttsPlayerPosition,
  setTtsPlayerPosition,
  ttsBarRect,
  setTtsBarRect,
  onDismissTtsError,
  onCycleTtsSpeed,
  onToggleTtsPlayPause,
  onStepTtsSentence,
  onCloseReadAloud,
  getActiveSentenceRects,
  returnOriginCfi,
  onReturnToOriginalPosition,
  onDismissReturnPosition,
  colorNotice,
  onDismissColorNotice,
  colorOrder,
  showHighlightColorInfo,
  onCloseHighlightColorInfo,
  syncNotice,
  onDismissSyncNotice,
  photoViewerUrl,
  onClosePhotoViewer,
  dictionaryPromptQuery,
  onDictionaryPromptCancel,
  onDictionaryPromptDeclined,
  onDictionaryPromptDownloaded,
  definitionResult,
  onCloseDefinition,
}: PdfReaderViewProps) {
  const [isDoublePage, setIsDoublePage] = useState<boolean>(() =>
    isDoublePageViewport(),
  );
  useEffect(() => {
    const handleResize = () => {
      setIsDoublePage(isDoublePageViewport());
    };
    window.addEventListener("resize", handleResize);
    window.visualViewport?.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.visualViewport?.removeEventListener("resize", handleResize);
    };
  }, []);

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
    Boolean(returnOriginCfi) && !showSidebar && !showSearch && !noteModal;
  const hasContextCard = Boolean(
    selection.contextCardAnchor &&
    (selection.selectionText || selection.deleteMenu),
  );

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
        {showHeaderFooter && (
          <ReaderTopBar
            isLight={isLight}
            overlay={readingMode === "paginated"}
            onOpenMenu={onOpenSidebar}
            onClose={onCloseBook}
          />
        )}

        {noteModal && (
          <HighlightNoteModal
            noteModal={noteModal}
            isLight={isLight}
            onClose={onCloseNoteModal}
            onSave={onSaveHighlightNote}
            onInputFocus={onInputFocus}
          />
        )}

        {showSearch && (
          <PdfSearchModal
            session={session}
            currentAnchor={currentAnchor}
            outlineFlat={outlineFlat}
            searchQuery={searchQuery}
            backwardsOnly={backwardsOnly}
            onSearchQueryChange={setSearchQuery}
            onBackwardsOnlyToggle={onToggleBackwardsOnly}
            onInputFocus={onInputFocus}
            onSelectResult={onSelectSearchResult}
            onClose={onCloseSearch}
          />
        )}

        {showSidebar && (
          <ReaderSidebar
            book={null}
            pdfThumbnailSource={pdfThumbnailSource}
            isLight={isLight}
            sidebarTab={sidebarTab}
            toc={toc}
            currentChapterHref={currentChapterHref}
            highlightsList={highlightsList}
            highlightsSearch={highlightsSearch}
            onTabChange={setSidebarTab}
            onHighlightsSearchChange={setHighlightsSearch}
            onInputFocus={onInputFocus}
            onSelectTocItem={onSelectTocItem}
            onSelectHighlight={onSelectHighlight}
            onOpenPhoto={onOpenPhoto}
            onClose={onCloseSidebar}
          />
        )}

        <div
          ref={readerViewportRef}
          tabIndex={-1}
          className="flex-1 min-h-0 flex flex-col relative z-0 overflow-hidden neo-reader-paper outline-none"
        >
          <div className="flex-1 min-h-0 relative">
            {extractedTextMode ? (
              <PdfExtractedDocumentView
                bookId={bookData.id}
                session={session}
                numPages={numPages}
                registry={registry}
                viewerRef={viewerRef}
                apiRef={documentHandleRef}
                highlightSegmentsByPage={highlightSegmentsByPage}
                ttsHighlight={ttsHighlight}
                textSizePercent={textSizePercent}
                readingMode={readingMode}
                isDoublePage={isDoublePage}
                selectionRange={selection.selectionRange}
                onPositionChange={onPositionChange}
                onOpenImage={onOpenPhoto}
              />
            ) : (
              <PdfDocumentView
                session={session}
                numPages={numPages}
                pageSizes={pageSizes}
                readingMode={readingMode}
                zoomPercent={zoomPercent}
                viewerRef={viewerRef}
                registry={registry}
                highlightSegmentsByPage={highlightSegmentsByPage}
                ttsHighlight={ttsHighlight}
                apiRef={documentHandleRef}
                selectionRange={selection.selectionRange}
                onPositionChange={onPositionChange}
                onLinkClick={onLinkClick}
              />
            )}

            {extractedTextMode &&
              readingMode === "paginated" &&
              isDoublePage && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute top-4 bottom-4 left-1/2 -translate-x-1/2 w-0.5 z-[1] bg-neo-border/30"
                />
              )}
          </div>

          <PdfNoteIndicators
            notedHighlights={highlightsList.filter((hl) =>
              Boolean(hl.note?.trim()),
            )}
            registry={registry}
            viewportRef={readerViewportRef}
            viewerRef={viewerRef}
            readingMode={readingMode}
            layoutVersion={layoutVersion}
            showHeaderFooter={showHeaderFooter}
            showTtsBar={ttsOccupyingBottom}
            hidden={showSidebar || showSearch || Boolean(noteModal)}
            hasContextCard={hasContextCard}
            suppressDismissClickRef={selection.suppressClickRef}
            onOpenNoteModal={onOpenNoteModal}
          />

          {(selection.selectionGeometry || selection.selectionRange) &&
            !showSidebar &&
            !showSearch &&
            !noteModal && (
              <SelectionOverlay
                geometry={selection.selectionGeometry}
                highlightColor={selection.selectionHighlightColor}
                edgeTurnIndicator={selection.edgeTurnIndicator}
                hideHandles={selection.selectionHandlesHidden}
                onDragStart={selection.beginSelectionHandleDrag}
                onDragMove={selection.moveSelectionHandleDrag}
                onDragEnd={selection.endSelectionHandleDrag}
                onDragOutOfBounds={undefined}
              />
            )}

          {!showSidebar &&
            !showSearch &&
            !noteModal &&
            hasContextCard && (
              <ReaderContextCard
                containerRef={readerViewportRef}
                anchor={selection.contextCardAnchor!}
                selectionGeometry={selection.selectionGeometry}
                showTtsBar={ttsOccupyingBottom}
                showHeaderFooter={showHeaderFooter}
                selectionText={selection.selectionText}
                deleteMenu={selection.deleteMenu}
                isLight={isLight}
                isModifiedHighlight={selection.isHighlightModified}
                onOpenNote={selection.handleOpenNoteModalForHighlight}
                onToggleColors={selection.toggleDeleteMenuColors}
                colorOrder={colorOrder}
                onChangeColor={onRequestColorChange}
                onReorderColors={onRequestColorReorder}
                onDeleteHighlight={onRequestRemoveHighlight}
                onSaveHighlightChanges={onRequestFinalizeHighlight}
                onCloseDeleteMenu={selection.closeContextUI}
                onDefine={onDictionaryLookup}
                onCopySelection={onCopySelection}
                onSearchSelection={onSearchSelection}
                onHighlightSelection={onRequestFinalizeHighlight}
                onCloseSelection={selection.closeContextUI}
              />
            )}

          <ChapterOverscrollIndicator
            chapterOverscroll={pageOverscroll}
            isLight={isLight}
            showTtsBar={ttsOccupyingBottom}
            orientation="horizontal"
          />

          {showReturnPositionBar && (
            <ReturnPositionBar
              isLight={isLight}
              showTtsBar={ttsOccupyingBottom}
              ttsBarRect={showTtsBar ? ttsBarRect : null}
              hasSyncNotice={Boolean(syncNotice)}
              hasBottomOverlay={
                readingMode === "paginated" && showHeaderFooter
              }
              onReturn={() => void onReturnToOriginalPosition()}
              onDismiss={onDismissReturnPosition}
            />
          )}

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
              isDoublePage={
                extractedTextMode &&
                readingMode === "paginated" &&
                isDoublePage
              }
              hasTopOverlay={showHeaderFooter}
              hasBottomOverlay={
                readingMode === "paginated" && showHeaderFooter
              }
              ttsHighlightVersion={ttsHighlightVersion}
              savedPosition={ttsPlayerPosition}
              onSavedPositionChange={setTtsPlayerPosition}
              getActiveSentenceRects={getActiveSentenceRects}
              onBarRectChange={setTtsBarRect}
              onDismissError={onDismissTtsError}
              onCycleSpeed={onCycleTtsSpeed}
              onStepSentence={onStepTtsSentence}
              onTogglePlayPause={onToggleTtsPlayPause}
              onClose={onCloseReadAloud}
            />
          )}

          {syncNotice && (
            <ReaderSyncToast
              syncNotice={syncNotice}
              isLight={isLight}
              showTtsBar={ttsOccupyingBottom}
              onDismiss={onDismissSyncNotice}
            />
          )}
        </div>

        <ReaderFooter
          isLight={isLight}
          showHeaderFooter={showHeaderFooter}
          showSidebar={showSidebar}
          pageInfo={`${currentAnchor.page} / ${Math.max(1, numPages)}`}
          currentChapter={currentChapter}
          currentPercentage={currentPercentage}
          fontSize={extractedTextMode ? textSizePercent : zoomPercent}
          nextTheme={nextTheme}
          readingMode={readingMode}
          showFontMenu={showFontMenu}
          ttsBarOpen={ttsBarOpen}
          extractedTextMode={extractedTextMode}
          onExpandFooter={() => setShowHeaderFooter(true)}
          onToggleFontMenu={() => setShowFontMenu((prev) => !prev)}
          onChangeFontSize={onChangeZoom}
          onToggleTheme={onToggleTheme}
          onChangeReadingMode={onChangeReadingMode}
          onToggleExtractedTextMode={onToggleExtractedTextMode}
          onOpenReadAloud={onOpenReadAloud}
          onPrevPage={onPrevPage}
          onNextPage={onNextPage}
          onOpenSearch={onOpenSearch}
        />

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
                onClick={onDismissColorNotice}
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
          bookTitle={bookData.name.replace(/\.(?:epub|pdf)$/i, "")}
          onClose={onClosePhotoViewer}
        />
      )}

      {dictionaryPromptQuery !== null && (
        <DictionaryPromptModal
          theme={theme}
          query={dictionaryPromptQuery}
          onCancel={onDictionaryPromptCancel}
          onDecline={onDictionaryPromptDeclined}
          onDownloaded={onDictionaryPromptDownloaded}
        />
      )}

      <HighlightColorInfoModal
        isOpen={showHighlightColorInfo}
        theme={theme}
        colorOrder={colorOrder}
        onClose={onCloseHighlightColorInfo}
      />

      {definitionResult && (
        <DictionaryDefinitionModal
          theme={theme}
          result={definitionResult}
          onDefine={onDefinitionModalLookup}
          onClose={onCloseDefinition}
        />
      )}
    </div>
  );
}
