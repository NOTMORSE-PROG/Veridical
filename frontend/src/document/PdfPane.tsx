import { SourceViewDetails } from "./SourceViewDetails";
import {
  useCallback,
  useId,
  useEffect,
  useMemo,
  useRef,
  useState,
  useLayoutEffect,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import type { FlagRegionOut, FlagSummaryOut } from "../api/types";
import type { Severity } from "../domain/severity";
import { SeverityBand } from "../ui/StatusChip";
import { CHECK_KIND_SHORT_LABEL } from "../domain/checkKind";
import { COMPARISON_LEAD_COPY, comparisonLeadIdentity, isOptionalComparisonLead, sourceRecordPresentation, type ComparisonLeadSnapshot } from "../domain/comparisonLeadIdentity";
import { truncateAtWord } from "../format/text";
import { usePdfReadingPosition } from "./usePdfReadingPosition";
import { visiblePdfPage } from "./pdfReadingPosition";
import { claimFocusContinuation, type FocusContinuation } from "../routing/focusContinuation";
import type { EvidencePlacement } from "../report/evidenceTypes";
import { evidenceOverlayRects } from "./evidenceOverlay";
import { ApiError } from "../api/client";
import { revealRecordedPdfEvidence } from "./revealRecordedPdfEvidence";
import { COMMENT_ROOT_ATTRIBUTE, type SourceCommentLayer } from "./sourceCommentLayer";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

interface PageMetric {
  pageNumber: number;
  width: number;
  height: number;
}

interface HighlightRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface HighlightRegion {
  flagId: number;
  findingNumber: number;
  selected: boolean;
  rects: HighlightRect[];
}

const EMPTY_FINDING_NUMBERS: ReadonlyMap<number, number> = new Map();
const EMPTY_PAGE_METRICS: PageMetric[] = [];
const PDF_ZOOM_MIN = 0.8;
const PDF_ZOOM_MAX = 1.8;
const PDF_ZOOM_STEP = 0.2;

function SpinnerIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="signal-spin">
      <path d="M20 12a8 8 0 1 0-2.5 5.8" />
      <path d="M20 8v4h-4" />
    </svg>
  );
}

function ContinuousPdfPage({
  pdf,
  metric,
  totalPages,
  scrollRoot,
  regions,
  flagsById,
  selectedFlagId,
  findingNumbers,
  comparisonLeads,
  focusSelection,
  onSelectFlag,
  onVisibility,
  registerPage,
  documentNoun,
  recordedEvidence,
  onRecordedEvidenceReady,
  overlay,
}: {
  pdf: PDFDocumentProxy;
  metric: PageMetric;
  totalPages: number;
  scrollRoot: RefObject<HTMLDivElement | null>;
  regions: FlagRegionOut[];
  flagsById: ReadonlyMap<number, FlagSummaryOut>;
  selectedFlagId: number | null;
  findingNumbers: ReadonlyMap<number, number>;
  comparisonLeads?: ComparisonLeadSnapshot;
  focusSelection: boolean;
  onSelectFlag: (flagId: number) => void;
  onVisibility: (page: number, ratio: number) => void;
  registerPage: (page: number, element: HTMLElement | null) => void;
  documentNoun: string;
  recordedEvidence?: EvidencePlacement;
  onRecordedEvidenceReady?: (page: number, element: HTMLElement, referenceId: string) => void;
  // Comment marks for this page. Their places are fractions of the page, so
  // they are drawn whether or not the page itself has rendered yet.
  overlay?: ReactNode;
}) {
  const pageRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const markerRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const pendingSelectionFocus = useRef<FocusContinuation | null>(null);
  const observedSelection = useRef<number | null | undefined>(undefined);
  const hasSelectedMarker = regions.some((region) => region.flag_id === selectedFlagId
    && region.kind === "page_bbox" && region.page === metric.pageNumber && region.bbox);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const textLayerTaskRef = useRef<pdfjsLib.TextLayer | null>(null);
  const [isNear, setIsNear] = useState(metric.pageNumber <= 2);
  const [displayWidth, setDisplayWidth] = useState(0);
  const [viewport, setViewport] = useState<ReturnType<PDFPageProxy["getViewport"]> | null>(null);
  const [hoveredFlagId, setHoveredFlagId] = useState<number | null>(null);

  useEffect(() => {
    const element = pageRef.current;
    const root = scrollRoot.current;
    if (!element || !root) return;
    registerPage(metric.pageNumber, element);
    const nearObserver = new IntersectionObserver(
      (entries) => {
        const latest = entries.at(-1);
        if (latest) setIsNear(latest.isIntersecting);
      },
      { root, rootMargin: "100% 0px" },
    );
    const visibilityObserver = new IntersectionObserver(
      (entries) => {
        const latest = entries.at(-1);
        if (latest) onVisibility(metric.pageNumber, latest.intersectionRatio);
      },
      { root, threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    nearObserver.observe(element);
    visibilityObserver.observe(element);
    return () => {
      registerPage(metric.pageNumber, null);
      nearObserver.disconnect();
      visibilityObserver.disconnect();
    };
  }, [metric.pageNumber, onVisibility, registerPage, scrollRoot]);

  useEffect(() => {
    const element = pageRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setDisplayWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!isNear || displayWidth <= 0 || !canvasRef.current) return;
    let cancelled = false;
    let pageProxy: PDFPageProxy | null = null;
    const canvas = canvasRef.current;
    const textContainer = textLayerRef.current;

    pdf.getPage(metric.pageNumber).then(async (page) => {
      if (cancelled) return;
      pageProxy = page;
      const unscaled = page.getViewport({ scale: 1, rotation: page.rotate });
      const displayScale = displayWidth / unscaled.width;
      const displayViewport = page.getViewport({ scale: displayScale, rotation: page.rotate });
      const outputScale = window.devicePixelRatio || 1;
      const renderViewport = page.getViewport({ scale: displayScale * outputScale, rotation: page.rotate });
      const context = canvas.getContext("2d");
      if (!context) return;

      canvas.width = Math.ceil(renderViewport.width);
      canvas.height = Math.ceil(renderViewport.height);
      canvas.style.width = `${displayViewport.width}px`;
      canvas.style.height = `${displayViewport.height}px`;
      renderTaskRef.current?.cancel();
      const renderTask = page.render({ canvas, canvasContext: context, viewport: renderViewport });
      renderTaskRef.current = renderTask;
      await renderTask.promise;
      if (cancelled) return;
      setViewport(displayViewport);

      if (textContainer) {
        textLayerTaskRef.current?.cancel();
        textContainer.replaceChildren();
        const textContent = await page.getTextContent();
        if (cancelled) return;
        textContainer.style.setProperty("--total-scale-factor", String(displayScale));
        const textLayer = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textContainer,
          viewport: displayViewport,
        });
        textLayerTaskRef.current = textLayer;
        await textLayer.render();
      }
    }).catch((error: unknown) => {
      if (cancelled || (error as { name?: string })?.name === "RenderingCancelledException") return;
      setViewport(null);
    });

    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      textLayerTaskRef.current?.cancel();
      pageProxy?.cleanup();
    };
  }, [displayWidth, isNear, metric.pageNumber, pdf]);

  useEffect(() => {
    pendingSelectionFocus.current?.dispose();
    const changed = observedSelection.current !== selectedFlagId;
    observedSelection.current = selectedFlagId;
    pendingSelectionFocus.current = changed && focusSelection && selectedFlagId !== null
      ? claimFocusContinuation() : null;
    return () => { pendingSelectionFocus.current?.dispose(); pendingSelectionFocus.current = null; };
  }, [focusSelection, selectedFlagId]);

  useEffect(() => {
    if (selectedFlagId === null || !isNear || !focusSelection) return;
    const marker = markerRefs.current.get(selectedFlagId);
    if (!marker) return;
    pendingSelectionFocus.current?.focus(marker);
    pendingSelectionFocus.current = null;
  }, [focusSelection, isNear, selectedFlagId, viewport, hasSelectedMarker]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setHoveredFlagId(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const highlights = useMemo<HighlightRegion[]>(() => {
    if (!viewport) return [];
    return regions.flatMap((region) => {
      if (region.kind !== "page_bbox" || region.page !== metric.pageNumber || !region.bbox) return [];
      if (selectedFlagId !== null && region.flag_id !== selectedFlagId) return [];
      const sourceRects = region.all_bboxes.length > 0 ? region.all_bboxes : [region.bbox];
      const rects = sourceRects.map(([x0, y0, x1, y1]) => {
        const [vx0, vy0] = viewport.convertToViewportPoint(x0, y0);
        const [vx1, vy1] = viewport.convertToViewportPoint(x1, y1);
        return {
          left: Math.min(vx0, vx1),
          top: Math.min(vy0, vy1),
          width: Math.max(Math.abs(vx1 - vx0), 24),
          height: Math.max(Math.abs(vy1 - vy0), 24),
        };
      });
      return [{
        flagId: region.flag_id,
        findingNumber: findingNumbers.get(region.flag_id) ?? 1,
        selected: region.flag_id === selectedFlagId,
        rects,
      }];
    });
  }, [findingNumbers, metric.pageNumber, regions, selectedFlagId, viewport]);

  const popoverFlag = hoveredFlagId !== null && hoveredFlagId !== selectedFlagId
    ? flagsById.get(hoveredFlagId)
    : null;
  const aspectStyle = { aspectRatio: `${metric.width} / ${metric.height}` } as CSSProperties;
  const recordedRects = viewport ? evidenceOverlayRects(recordedEvidence, metric.pageNumber,
    (x, y) => viewport.convertToViewportPoint(x, y)) : [];
  const recordedReference = recordedEvidence?.reference_id;
  const recordedPage = recordedEvidence?.page;
  useLayoutEffect(() => {
    if (isNear && viewport && pageRef.current && recordedReference && recordedPage === metric.pageNumber) {
      onRecordedEvidenceReady?.(metric.pageNumber, pageRef.current, recordedReference);
    }
  }, [isNear, viewport, metric.pageNumber, recordedReference, recordedPage, onRecordedEvidenceReady]);

  return (
    <section
      ref={(element) => {
        pageRef.current = element;
      }}
      className="signal-document-pdf-page"
      style={aspectStyle}
      aria-label={`Page ${metric.pageNumber} of ${totalPages}`}
      tabIndex={-1}
      data-page={metric.pageNumber}
    >
      {isNear ? (
        <>
          <canvas ref={canvasRef} role="img" aria-label={`Rendered page ${metric.pageNumber} of the ${documentNoun}`} />
          <div ref={textLayerRef} className="signal-document-pdf-text-layer" aria-hidden="true" />
          <div className="signal-document-pdf-evidence-layer">
            {recordedRects.map((rect, index) => <span key={`${recordedEvidence!.reference_id}-${index}`}
              aria-hidden="true" data-reference-id={recordedEvidence!.reference_id}
              className="signal-recorded-source-mark" style={rect} />)}
            {highlights.map((highlight) => {
              const flag = flagsById.get(highlight.flagId);
              return highlight.rects.map((rect, index) => {
                const position = {
                  left: rect.left,
                  top: rect.top,
                  width: rect.width,
                  height: rect.height,
                } as CSSProperties;
                if (index > 0) {
                  return (
                    <span
                      key={`${highlight.flagId}-${index}`}
                      aria-hidden="true"
                      className={`signal-document-evidence-region signal-document-evidence-region--continuation${highlight.selected ? " is-selected" : ""}`}
                      style={position}
                    />
                  );
                }
                return (
                  <button
                    key={highlight.flagId}
                    type="button"
                    ref={(element) => {
                      if (element) markerRefs.current.set(highlight.flagId, element);
                      else markerRefs.current.delete(highlight.flagId);
                    }}
                    className={`signal-document-evidence-region${highlight.selected ? " is-selected" : ""}`}
                    style={position}
                    aria-label={flag
                      ? `${sourceRecordPresentation(flag, highlight.findingNumber, comparisonLeads).label}: ${CHECK_KIND_SHORT_LABEL[flag.check_kind] ?? flag.check_kind}. ${sourceRecordPresentation(flag, highlight.findingNumber, comparisonLeads).qualification}. Page ${metric.pageNumber}. Exact passage.${highlight.selected ? " Selected." : ""}`
                      : `Finding ${highlight.findingNumber} on page ${metric.pageNumber}. Exact passage.${highlight.selected ? " Selected." : ""}`}
                    aria-pressed={highlight.selected}
                    aria-describedby={popoverFlag?.id === highlight.flagId ? `region-popover-${highlight.flagId}` : undefined}
                    onMouseEnter={() => setHoveredFlagId(highlight.flagId)}
                    onMouseLeave={() => setHoveredFlagId((id) => id === highlight.flagId ? null : id)}
                    onFocus={() => setHoveredFlagId(highlight.flagId)}
                    onBlur={() => setHoveredFlagId((id) => id === highlight.flagId ? null : id)}
                    onClick={() => onSelectFlag(highlight.flagId)}
                  >
                    <span className={`signal-document-marker${flag && isOptionalComparisonLead(flag) ? " signal-document-marker--comparison" : ""}`} aria-hidden="true">{flag ? sourceRecordPresentation(flag, highlight.findingNumber, comparisonLeads).marker : highlight.findingNumber}</span>
                  </button>
                );
              });
            })}
          </div>
          {popoverFlag && (
            <div id={`region-popover-${popoverFlag.id}`} role="tooltip" className="signal-document-marker-tooltip">
              <p>{CHECK_KIND_SHORT_LABEL[popoverFlag.check_kind] ?? popoverFlag.check_kind}</p>
              <p>{truncateAtWord(popoverFlag.evidence_excerpt, 140)}</p>
              {isOptionalComparisonLead(popoverFlag) ? <><p>{comparisonLeadIdentity(popoverFlag, comparisonLeads).label}</p><span>{COMPARISON_LEAD_COPY.badge}</span></> : <SeverityBand severity={popoverFlag.severity as Severity} />}
            </div>
          )}
        </>
      ) : <span className="signal-document-page-placeholder" aria-hidden="true" />}
      {overlay}
      <span className="signal-document-page-number" aria-hidden="true">{metric.pageNumber}</span>
    </section>
  );
}

export function PdfPane({
  fileUrl,
  regions,
  flags,
  selectedFlagId,
  onSelectFlag,
  requestedPage,
  requestedPageAttempt,
  findingNumbers = EMPTY_FINDING_NUMBERS,
  comparisonLeads,
  focusSelection = true,
  onReadText,
  onObservedPage,
  onPlaceRequestedPage,
  documentKind = "manuscript",
  loadFile,
  recordedEvidence,
  canPlaceRequestedPage,
  onRetryLoad,
  commentLayer,
}: {
  fileUrl: string;
  regions: FlagRegionOut[];
  flags: FlagSummaryOut[];
  selectedFlagId: number | null;
  onSelectFlag: (flagId: number) => void;
  requestedPage: number | null;
  requestedPageAttempt?: number;
  findingNumbers?: ReadonlyMap<number, number>;
  comparisonLeads?: ComparisonLeadSnapshot;
  focusSelection?: boolean;
  onReadText?: () => void;
  onObservedPage?: (page: number) => void;
  onPlaceRequestedPage?: (page: number, element: HTMLElement) => void;
  documentKind?: "manuscript" | "required_format";
  loadFile?: () => Promise<Uint8Array>;
  recordedEvidence?: EvidencePlacement;
  canPlaceRequestedPage?: () => boolean;
  onRetryLoad?: (action: HTMLElement) => void;
  commentLayer?: SourceCommentLayer;
}) {
  const formatDocument = documentKind === "required_format";
  const documentLabel = formatDocument ? "Original rubric" : "Full manuscript";
  const [loadedPdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [loadedMetrics, setMetrics] = useState<PageMetric[]>([]);
  const [loadedSource, setLoadedSource] = useState<{ url: string; loader: typeof loadFile }>();
  const sourceCurrent = loadedSource?.url === fileUrl && loadedSource.loader === loadFile;
  const pdf = sourceCurrent ? loadedPdf : null;
  const metrics = sourceCurrent ? loadedMetrics : EMPTY_PAGE_METRICS;
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef<Map<number, HTMLElement>>(new Map());
  const pageVisibility = useRef<Map<number, number>>(new Map());
  const flagsById = useMemo(() => new Map(flags.map((flag) => [flag.id, flag])), [flags]);
  const publishPage = useCallback((page: number) => {
    setCurrentPage(page);
    onObservedPage?.(page);
  }, [onObservedPage]);
  const reading = usePdfReadingPosition(scrollRef, pageRefs, fileUrl, zoom, metrics.length, publishPage);

  useEffect(() => {
    let cancelled = false;
    setPdf(null);
    setMetrics([]);
    setLoadError(null);
    pageRefs.current.clear();
    pageVisibility.current.clear();
    setCurrentPage(1);
    setPageInput("1");
    let task: ReturnType<typeof pdfjsLib.getDocument> | undefined;
    async function openDocument() {
        // A retired effect must not consume the sole source-rendering slot.
        // StrictMode replays setup/cleanup before this transport starts.
        await Promise.resolve();
        if (cancelled) return;
      const options = loadFile ? { data: await loadFile() } : { url: fileUrl, withCredentials: true };
      if (cancelled) return;
      task = pdfjsLib.getDocument(options);
      const document = await task.promise;
      if (cancelled) return;
      const pageMetrics = await Promise.all(
        Array.from({ length: document.numPages }, async (_, index) => {
          const page = await document.getPage(index + 1);
          const viewport = page.getViewport({ scale: 1, rotation: page.rotate });
          return { pageNumber: index + 1, width: viewport.width, height: viewport.height };
        }),
      );
      if (!cancelled) {
        setPdf(document);
        setMetrics(pageMetrics);
        setLoadedSource({ url: fileUrl, loader: loadFile });
      }
    }
    openDocument().catch((error: unknown) => {
      if (!cancelled) setLoadError(error instanceof Error ? error : new Error("PDF source unavailable"));
    });
    return () => {
      cancelled = true;
      task?.destroy();
    };
  }, [fileUrl, loadAttempt, loadFile]);

  useEffect(() => setPageInput(String(currentPage)), [currentPage]);

  const registerPage = useCallback((page: number, element: HTMLElement | null) => {
    if (element) pageRefs.current.set(page, element);
    else {
      pageRefs.current.delete(page);
      pageVisibility.current.delete(page);
    }
  }, []);

  const updateVisibility = useCallback((page: number, ratio: number) => {
    const actualPage = scrollRef.current && visiblePdfPage(scrollRef.current, pageRefs.current);
    if (actualPage) { publishPage(actualPage); return; }
    pageVisibility.current.set(page, ratio);
    let mostVisiblePage = page;
    let mostVisibleRatio = -1;
    for (const [candidatePage, candidateRatio] of pageVisibility.current) {
      if (candidateRatio > mostVisibleRatio) {
        mostVisiblePage = candidatePage;
        mostVisibleRatio = candidateRatio;
      }
    }
    if (mostVisibleRatio > 0) { setCurrentPage(mostVisiblePage); onObservedPage?.(mostVisiblePage); }
  }, [onObservedPage, publishPage]);

  const scrollToPage = useCallback((page: number, behavior: ScrollBehavior = "smooth") => {
    const total = pdf?.numPages ?? metrics.length;
    if (total <= 0) return;
    const target = Math.max(1, Math.min(total, Math.round(page)));
    const root = scrollRef.current;
    const element = pageRefs.current.get(target);
    if (!root || !element) return;
    // Scroll the manuscript pane without moving the page toolbar beneath
    // the application's fixed navigation.
    const padding = Number.parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
    root.scrollTo({
      top: root.scrollTop + element.getBoundingClientRect().top
        - root.getBoundingClientRect().top - root.clientTop - padding,
      behavior,
    });
    setCurrentPage(target);
    setPageInput(String(target));
    onObservedPage?.(target);
  }, [metrics.length, pdf?.numPages, onObservedPage]);

  const requestedCallbacks = useRef({ scrollToPage, canPlaceRequestedPage, onPlaceRequestedPage });
  requestedCallbacks.current = { scrollToPage, canPlaceRequestedPage, onPlaceRequestedPage };
  const requestedSource = useRef({ fileUrl, loadFile, pdf });
  requestedSource.current = { fileUrl, loadFile, pdf };
  const pendingRecorded = useRef<{
    page: number; referenceId: string; intent: number;
    source: typeof requestedSource.current;
  } | undefined>(undefined);
  const revealRequestedEvidence = useCallback((page: number, element: HTMLElement, referenceId: string) => {
    const pending = pendingRecorded.current;
    if (!pending || pending.page !== page || pending.referenceId !== referenceId) return;
    const source = requestedSource.current;
    if (pending.source.fileUrl !== source.fileUrl || pending.source.loadFile !== source.loadFile
      || pending.source.pdf !== source.pdf || pending.intent !== reading.intent.current
      || (requestedCallbacks.current.canPlaceRequestedPage && !requestedCallbacks.current.canPlaceRequestedPage())) {
      pendingRecorded.current = undefined;
      return;
    }
    const root = scrollRef.current;
    if (!root || pageRefs.current.get(page) !== element || !revealRecordedPdfEvidence(root, element, referenceId)) return;
    pendingRecorded.current = undefined;
    requestedCallbacks.current.onPlaceRequestedPage?.(page, element);
  }, [reading.intent]);
  const recordedReferenceId = loadFile && recordedEvidence?.state === "text_layer_match"
    && recordedEvidence.page === requestedPage ? recordedEvidence.reference_id : undefined;
  useEffect(() => {
    if (requestedPage === null || metrics.length === 0) return;
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1 || requestedPage > metrics.length) return;
    const callbacks = requestedCallbacks.current;
    if (callbacks.canPlaceRequestedPage && !callbacks.canPlaceRequestedPage()) return;
    reading.retire();
    const intent = reading.intent.current;
    const pending = recordedReferenceId ? { page: requestedPage, referenceId: recordedReferenceId,
      intent, source: requestedSource.current } : undefined;
    pendingRecorded.current = pending;
    const frame = requestAnimationFrame(() => {
      if (reading.intent.current !== intent) return;
      const latest = requestedCallbacks.current;
      if (latest.canPlaceRequestedPage && !latest.canPlaceRequestedPage()) return;
      latest.scrollToPage(requestedPage, "auto");
      const element = pageRefs.current.get(requestedPage);
      if (element && recordedReferenceId) revealRequestedEvidence(requestedPage, element, recordedReferenceId);
      else if (element) latest.onPlaceRequestedPage?.(requestedPage, element);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (pendingRecorded.current === pending) pendingRecorded.current = undefined;
    };
  }, [metrics.length, requestedPage, requestedPageAttempt, recordedReferenceId, fileUrl, loadFile, pdf,
    reading.retire, reading.intent, revealRequestedEvidence]);

  function commitPageInput() {
    reading.retire();
    const page = Number(pageInput);
    if (Number.isFinite(page)) scrollToPage(page);
    else setPageInput(String(currentPage));
  }

  const detailsId = useId();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const comparisonMarkers = regions.some((region) => flags.some((flag) => flag.id === region.flag_id && isOptionalComparisonLead(flag)));
  const pagesLabel = loadError ? "Preview unavailable" : pdf ? `${pdf.numPages} ${pdf.numPages === 1 ? "page" : "pages"}` : "Loading pages";
  const zoomStyle = {
    inlineSize: `${zoom * 100}%`,
    maxInlineSize: `calc(var(--signal-paper-max-inline-size) * ${zoom})`,
  } as CSSProperties;
  function changeZoom(value: number) {
    reading.prepareZoom();
    setZoom(value);
  }

  return (
    <div className="signal-document-source">
      <div className="signal-document-toolbar">
        <div className="signal-document-toolbar__identity">
          <strong>{documentLabel}</strong>
          <span>Original PDF · {pagesLabel}{comparisonMarkers && " · L markers are comparison leads (not scored)"}</span>
        </div>
        <div className="signal-document-toolbar__controls" role="group" aria-label="PDF page and zoom controls">
          <div className="signal-document-toolbar__group" role="group" aria-label="PDF reading controls">
          {onReadText && <button type="button" aria-label="Read extracted text from the current PDF page" onClick={onReadText}>Read text</button>}
          <button type="button" aria-expanded={detailsOpen} aria-controls={detailsId} onClick={() => setDetailsOpen((value) => !value)}>Source view details</button>
          </div>
          <div className="signal-document-toolbar__group" role="group" aria-label="PDF zoom controls">
          <button type="button" onClick={() => changeZoom(Math.max(PDF_ZOOM_MIN, Number((zoom - PDF_ZOOM_STEP).toFixed(1))))} disabled={!pdf || zoom <= PDF_ZOOM_MIN}>Zoom out</button>
          <button type="button" onClick={() => changeZoom(1)} disabled={!pdf || zoom === 1}>Fit width</button>
          <button type="button" onClick={() => changeZoom(Math.min(PDF_ZOOM_MAX, Number((zoom + PDF_ZOOM_STEP).toFixed(1))))} disabled={!pdf || zoom >= PDF_ZOOM_MAX}>Zoom in</button>
          </div>
          <div className="signal-document-toolbar__group" role="group" aria-label="PDF page controls">
          <label>
            <span>Go to page</span>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={pdf?.numPages ?? 1}
              disabled={!pdf}
              value={pageInput}
              onChange={(event) => setPageInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                commitPageInput();
              }}
            />
          </label>
          <button type="button" aria-label="Go to entered page" onClick={commitPageInput} disabled={!pdf || !pageInput.trim()}>Go</button>
          <output aria-live="polite">{pdf ? `Page ${currentPage} of ${pdf.numPages}` : loadError ? "Page navigation unavailable" : "Loading page navigation"}</output>
          </div>
          {commentLayer && <div className="signal-document-toolbar__group" role="group" aria-label="Comments">
            {commentLayer.toolbar(pdf ? currentPage : null)}
          </div>}
        </div>
      </div>
      {commentLayer?.statusStrip}
      {pdf && requestedPage !== null && (!Number.isSafeInteger(requestedPage) || requestedPage < 1 || requestedPage > pdf.numPages) && <p role="alert" className="signal-document-reconstruction-note">The recorded page is not available in this PDF. Inspect the manuscript manually; no replacement page was selected.</p>}

      <div ref={scrollRef} role="region" tabIndex={0} aria-label={`${documentLabel}, scrollable`} className="signal-document-scroll signal-document-scroll--pdf" style={{ overflowAnchor: "none" }}
        {...(commentLayer ? { [COMMENT_ROOT_ATTRIBUTE]: "", "aria-keyshortcuts": "] [" } : {})}>
        <SourceViewDetails id={detailsId} open={detailsOpen} format="pdf" comparisonMarkers={comparisonMarkers} freshFormatView={formatDocument} />
        {loadError ? (
          <section className="signal-document-paper-state" role="alert">
            <p className="signal-section-kicker">PDF display unavailable</p>
            <h2>{loadError instanceof ApiError && loadError.status === 429 ? "The PDF source is temporarily unavailable" : "The PDF could not be displayed"}</h2>
            <p>{loadError instanceof ApiError && loadError.status === 429 ? loadError.message : formatDocument ? "The original PDF could not be displayed. Your prepared criteria remain available. You can download the original file instead." : "This source view failed to load. Any recorded review that loaded remains available on the right."}</p>
            <button type="button" onClick={(event) => { onRetryLoad?.(event.currentTarget); setLoadAttempt((attempt) => attempt + 1); }}>Try again</button>
          </section>
        ) : !pdf || metrics.length === 0 ? (
          <section className="signal-document-pdf-skeleton" role="status" aria-live="polite" aria-busy="true">
            <span><SpinnerIcon /> {formatDocument ? "Loading original rubric." : "Loading full manuscript."}</span>
            <i /><i /><i />
          </section>
        ) : (
          <div className="signal-document-pdf-pages" style={zoomStyle}>
            {metrics.map((metric) => (
              <ContinuousPdfPage
                key={metric.pageNumber}
                pdf={pdf}
                metric={metric}
                totalPages={pdf.numPages}
                scrollRoot={scrollRef}
                regions={regions}
                flagsById={flagsById}
                selectedFlagId={selectedFlagId}
                findingNumbers={findingNumbers}
                comparisonLeads={comparisonLeads}
                focusSelection={focusSelection}
                onSelectFlag={onSelectFlag}
                onVisibility={updateVisibility}
                registerPage={registerPage}
                documentNoun={formatDocument ? "rubric" : "manuscript"}
                recordedEvidence={loadFile ? recordedEvidence : undefined}
                onRecordedEvidenceReady={revealRequestedEvidence}
                overlay={commentLayer?.pageOverlay?.(metric.pageNumber)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
