import React, { useState, useCallback, useRef, useEffect, useImperativeHandle } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';
import FileUploadButton from './FileUploadButton.jsx';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

const CAT_COLOR = {
  'FAI/SPC': '#f43f5e',
  'Notes':   '#6b7280',
  'GD&T':    '#14b8a6',
};

// ── PDF Pane with auto-zoom & highlight ───────────────────────────────────
const PdfPane = React.forwardRef(function PdfPane({ filePath, pageNumber, scale, bbox, zone, borderColor, label, onNumPages, onScroll, onWheel }, ref) {
  const viewRef = useRef(null);
  const [pageDims, setPageDims] = useState(null);
  const syncingRef = useRef(false);
  const isDraggingRef = useRef(false);

  // DEBUG: Log zone prop at component level
  console.log(`[${label}] zone prop:`, zone, 'bbox:', bbox, 'pageDims:', pageDims);

  useEffect(() => {
    if (viewRef.current) viewRef.current.scrollTo({ top: 0, left: 0 });
  }, [pageNumber, filePath]);

  // Detect drag and sync continuously
  useEffect(() => {
    const container = viewRef.current;
    if (!container || !onScroll) return;

    const handleMouseDown = () => { isDraggingRef.current = true; };
    const handleMouseUp = () => { isDraggingRef.current = false; };

    container.addEventListener('mousedown', handleMouseDown);
    container.addEventListener('mouseup', handleMouseUp);
    container.addEventListener('mouseleave', handleMouseUp);

    // Sync while dragging or continuously
    const syncLoop = setInterval(() => {
      if (syncingRef.current || !container) return;
      const { scrollLeft, scrollTop } = container;
      onScroll({ left: scrollLeft, top: scrollTop });
    }, 50);

    return () => {
      container.removeEventListener('mousedown', handleMouseDown);
      container.removeEventListener('mouseup', handleMouseUp);
      container.removeEventListener('mouseleave', handleMouseUp);
      clearInterval(syncLoop);
    };
  }, [onScroll]);

  // Handle wheel events (pinch zoom on trackpad)
  useEffect(() => {
    const container = viewRef.current;
    if (!container || !onWheel) return;

    const handleWheel = (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      onWheel(e);
    };

    container.addEventListener('wheel', handleWheel, { passive: false, capture: true });
    console.log('✅ Wheel listener added to PdfPane');

    return () => container.removeEventListener('wheel', handleWheel, { capture: true });
  }, [onWheel]);

  // Apply scroll from other pane
  const setScrollPos = useCallback((pos) => {
    if (!viewRef.current || !pos || isDraggingRef.current) return;
    syncingRef.current = true;
    viewRef.current.scrollLeft = pos.left;
    viewRef.current.scrollTop = pos.top;
    setTimeout(() => { syncingRef.current = false; }, 50);
  }, []);

  useImperativeHandle(ref, () => ({ setScrollPos }), [setScrollPos]);

  // Use bbox directly from selected
  const effectiveBbox = bbox;

  useEffect(() => {
    console.log(`📍 [${label}] bbox prop:`, bbox, 'pageDims:', pageDims, 'scale:', scale);
    if (bbox) {
      const w = pageDims?.w ?? 612 * scale;
      const h = pageDims?.h ?? 792 * scale;
      console.log(`🎯 [${label}] CALC:`, {
        left_px: bbox[0] * w,
        top_px: bbox[1] * h,
        width_px: (bbox[2] - bbox[0]) * w,
        height_px: (bbox[3] - bbox[1]) * h,
      });
    }
  }, [bbox, pageDims, scale, label]);

  useEffect(() => {
    if (viewRef.current) {
      requestAnimationFrame(() => {
        const container = viewRef.current;
        if (!container) return;
        const pageDiv = container.querySelector('div[style*="display: inline-block"]');
        if (pageDiv) {
          const rect = pageDiv.getBoundingClientRect();
          const containerRect = container.getBoundingClientRect();
          const offsetX = rect.left - containerRect.left;
          const offsetY = rect.top - containerRect.top;
          setPageDims({
            w: pageDiv.offsetWidth,
            h: pageDiv.offsetHeight,
            offsetX: offsetX,
            offsetY: offsetY
          });
        }
      });
    }
  }, [scale, pageNumber]);

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0" style={{ borderLeft: `3px solid ${borderColor}` }}>
      <div className="shrink-0 py-1 px-3 text-xs font-bold text-white text-center"
        style={{ background: borderColor }}>{label}</div>

      <div ref={viewRef} className="flex-1 overflow-auto bg-gray-300 flex justify-center py-3" style={{ position: 'relative' }}>
        {/* Rectangle highlight - 3x size, 2px border */}
        {bbox && (() => {
          const [x0, y0, x1, y1] = bbox;
          const padding = 40;
          const offsetX = pageDims?.offsetX || 0;
          const offsetY = pageDims?.offsetY || 0;

          // Calculate base dimensions
          const baseWidth = (x1 - x0 + padding * 2) * scale;
          const baseHeight = (y1 - y0 + padding * 2) * scale;

          // 3x size
          const finalWidth = baseWidth * 3;
          const finalHeight = baseHeight * 3;

          // Center position
          const baseCenterX = offsetX + (x0 - padding) * scale + baseWidth / 2;
          const baseCenterY = offsetY + (y0 - padding) * scale + baseHeight / 2;

          // Final position (centered)
          const finalLeft = baseCenterX - finalWidth / 2;
          const finalTop = baseCenterY - finalHeight / 2;

          return (
            <div style={{
              position: 'absolute',
              left: `${finalLeft}px`,
              top: `${finalTop}px`,
              width: `${finalWidth}px`,
              height: `${finalHeight}px`,
              border: `2px solid ${borderColor}`,
              pointerEvents: 'none',
              zIndex: 999,
              background: `${borderColor}20`,
            }} />
          );
        })()}

        {filePath ? (
          <Document
            file={filePath}
            onLoadSuccess={({ numPages: n }) => { onNumPages?.(n); }}
            loading={<div className="text-gray-400 text-sm mt-8">Loading...</div>}
            error={<div className="text-red-400 text-sm mt-8">Failed to open PDF</div>}
          >
            <div style={{ position: 'relative', display: 'inline-block', boxShadow: '0 2px 16px #0005' }}>
              <Page pageNumber={pageNumber} scale={scale}
                renderTextLayer={false} renderAnnotationLayer={false} />
            </div>
          </Document>
        ) : (
          <div className="flex flex-col items-center justify-center text-gray-400 mt-16 gap-2">
            <div className="text-4xl">📄</div>
            <div className="text-sm">No PDF Selected</div>
          </div>
        )}
      </div>
    </div>
  );
});

// ── Main component ─────────────────────────────────────────────────────────
export default function DrawingCompare({ backend }) {
  const [oldFile, setOldFile] = useState(null);
  const [oldFileObj, setOldFileObj] = useState(null);
  const [oldFilePath, setOldFilePath] = useState(null);
  const [newFile, setNewFile] = useState(null);
  const [newFileObj, setNewFileObj] = useState(null);
  const [newFilePath, setNewFilePath] = useState(null);
  const [oldPages, setOldPages] = useState(null);
  const [newPages, setNewPages] = useState(null);
  const [scale,   setScale]   = useState(0.3);
  const [loading, setLoading] = useState(false);
  const [result,  setResult]  = useState(null);
  const [error,   setError]   = useState(null);
  const [selected, setSelected] = useState(null);
  const [filter,   setFilter]   = useState('All');
  const oldPaneRef = useRef(null);
  const newPaneRef = useRef(null);

  const client       = backend?.client;
  const backendReady = backend?.ready;
  const currentPage  = selected?.page ?? 1;

  // Handle both old_bbox/new_bbox and fallback to bbox field
  const oldBbox = selected?.old_bbox ?? selected?.bbox ?? null;
  const newBbox = selected?.new_bbox ?? selected?.bbox ?? null;

  const selectedZone = selected?.zone ?? null;
  const maxPage      = Math.max(oldPages ?? 1, newPages ?? 1);

  // Debug log
  useEffect(() => {
    if (selected) {
      console.log('✅ SELECTED ITEM DEBUG:', {
        bubble: selected.bubble_number,
        zone_in_selected: selected.zone,
        selectedZone_var: selectedZone,
        old_bbox: selected.old_bbox,
        new_bbox: selected.new_bbox,
        oldBbox_var: oldBbox,
        newBbox_var: newBbox,
        page: selected.page,
      });
    } else {
      console.log('⚠️ NO ITEM SELECTED');
    }
  }, [selected, selectedZone]);

  // No auto-zoom — keep scale fixed so user sees full drawing overview

  const openSingle = useCallback((which) => async (files) => {
    if (files.length === 0) return;
    const file = files[0];

    try {
      setError(null);
      const blobUrl = URL.createObjectURL(file);

      if (which === 'old') {
        setOldFile(blobUrl);
        setOldFileObj(file);
        setOldPages(null);
      } else {
        setNewFile(blobUrl);
        setNewFileObj(file);
        setNewPages(null);
      }
      setResult(null); setSelected(null);
    } catch (err) {
      setError(`Failed to upload PDF: ${err.message}`);
    }
  }, []);

  const openPair = useCallback(async (files) => {
    if (files.length < 2) {
      setError('Please select 2 PDF files for comparison');
      return;
    }

    try {
      setError(null);
      const blobUrl1 = URL.createObjectURL(files[0]);
      const blobUrl2 = URL.createObjectURL(files[1]);

      setOldFile(blobUrl1);
      setOldFileObj(files[0]);
      setNewFile(blobUrl2);
      setNewFileObj(files[1]);
      setOldPages(null);
      setNewPages(null);
      setResult(null);
      setSelected(null);
    } catch (err) {
      setError(`Failed to upload PDFs: ${err.message}`);
    }
  }, []);

  const compare = useCallback(async () => {
    if (!oldFileObj || !newFileObj || !client) return;
    setLoading(true); setError(null); setSelected(null); setResult(null);
    setScale(0.3);
    try {
      // Upload old file
      const formData1 = new FormData();
      formData1.append('file', oldFileObj);
      const res1 = await client.post('/api/upload-pdf-compare', formData1, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      const oldPath = res1.data.path;
      setOldFilePath(oldPath);

      // Upload new file
      const formData2 = new FormData();
      formData2.append('file', newFileObj);
      const res2 = await client.post('/api/upload-pdf-compare', formData2, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      const newPath = res2.data.path;
      setNewFilePath(newPath);

      // Compare
      const res = await client.post('/api/compare-drawings', { old_pdf: oldPath, new_pdf: newPath });
      setResult(res.data);
      const diffs = res.data.differences ?? [];
      if (diffs.length) {
        console.log('Diffs from backend:', diffs);
        console.log('First diff:', diffs[0]);
        console.log('First diff old_bbox:', diffs[0].old_bbox);
        console.log('First diff new_bbox:', diffs[0].new_bbox);
        console.log('First diff zone:', diffs[0].zone);
        setSelected(diffs[0]);
      }
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || 'Comparison error.');
    } finally {
      setLoading(false);
    }
  }, [oldFileObj, newFileObj, client]);

  const downloadPptx = useCallback(async () => {
    if (!result?.pptx_path || !client) return;
    const url = `${client.defaults.baseURL}/api/download-pptx?path=${encodeURIComponent(result.pptx_path)}`;
    Object.assign(document.createElement('a'), { href: url, download: result.pptx_path.split('/').pop() }).click();
  }, [result, client]);

  const exportVisualReport = useCallback(async () => {
    if (!oldFilePath || !newFilePath || !client) return;
    try {
      setLoading(true);
      setError(null);
      const res = await client.post('/api/export-visual-report',
        { old_pdf: oldFilePath, new_pdf: newFilePath },
        { responseType: 'blob' }
      );
      // Get filename from Content-Disposition header or use default
      const contentDisposition = res.headers['content-disposition'];
      let filename = 'visual_report.pptx';
      if (contentDisposition) {
        const filenameMatch = contentDisposition.match(/filename[^;=\n]*=(?:(['"]).*?\1|[^;\n]*)/);
        if (filenameMatch && filenameMatch[0]) {
          filename = filenameMatch[0].replace(/['"`]/g, '').replace('filename=', '');
        }
      }

      // Download blob
      const url = window.URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);

      console.log('✅ Visual report downloaded:', filename);
    } catch (e) {
      setError(`Failed to export visual report: ${e.message}`);
    } finally {
      setLoading(false);
    }
  }, [oldFilePath, newFilePath, client]);

  const getCircleStyle = (bbox, scale) => {
    if (!bbox) return null;
    const [x0, y0, x1, y1] = bbox;
    const centerX = (x0 + x1) / 2;
    const centerY = (y0 + y1) / 2;
    const radius = 60;
    return {
      position: 'absolute',
      left: `${(centerX - radius) * scale}px`,
      top: `${(centerY - radius) * scale}px`,
      width: `${radius * 2 * scale}px`,
      height: `${radius * 2 * scale}px`,
      cursor: 'pointer',
      zIndex: 10,
      borderRadius: '50%',
    };
  };

  const zoneToPixel = (zone, pageW, pageH) => {
    if (!zone) return null;
    const GRID_X = [0.32, 0.50, 0.65, 0.81, 0.98];
    const GRID_Y = [0.04, 0.235, 0.42, 0.605, 0.80];
    const ROW_MAP = { 'D': 0, 'C': 1, 'B': 2, 'A': 3 };
    const COL_MAP = { '4': 0, '3': 1, '2': 2, '1': 3 };

    const match = zone.match(/^([A-D])-?([1-4])$/);
    if (!match) return null;

    const row = ROW_MAP[match[1]];
    const col = COL_MAP[match[2]];
    if (row === undefined || col === undefined) return null;

    const x0 = GRID_X[col] * pageW;
    const y0 = GRID_Y[row] * pageH;
    const x1 = GRID_X[col + 1] * pageW;
    const y1 = GRID_Y[row + 1] * pageH;

    return [x0, y0, x1, y1];
  };

  const fname = (p) => p?.split('/').pop() ?? '';
  const diffs = result?.differences.filter(d => filter === 'All' || d.category === filter) ?? [];
  const categories = result ? ['All', ...new Set(result.differences.map(d => d.category))] : [];
  const zoom = (d) => setScale(s => parseFloat(Math.min(5, Math.max(0.2, s + d)).toFixed(1)));

  // Sync scroll between panes
  const handleOldPaneScroll = useCallback((scrollPos) => {
    newPaneRef.current?.setScrollPos(scrollPos);
  }, []);

  const handleNewPaneScroll = useCallback((scrollPos) => {
    oldPaneRef.current?.setScrollPos(scrollPos);
  }, []);

  // MacBook trackpad pinch zoom: 2 fingers spread/pinch
  const handlePinchZoom = useCallback((e) => {
    console.log('🤌 Pinch detected! deltaY:', e.deltaY);

    // deltaY positive = pinch in (zoom out)
    // deltaY negative = pinch out (zoom in)
    const zoomDelta = e.deltaY > 0 ? -0.15 : 0.15;
    setScale(s => {
      const newScale = Math.min(5, Math.max(0.2, s + zoomDelta));
      console.log('📊 Scale:', s, '→', newScale);
      return newScale;
    });
  }, []);

  return (
    <div className="h-full flex flex-col overflow-hidden bg-gray-900">

      {/* ── Toolbar ─────────────────────────────────────────── */}
      <div className="shrink-0 flex items-center gap-2 px-3 py-2 bg-gray-800 flex-wrap">
        <FileUploadButton
          label={oldFile ? `OLD: ${fname(oldFile)}` : '+ Old PDF'}
          accept=".pdf"
          onUpload={openSingle('old')}
          disabled={loading || !backendReady}
          variant="primary"
        />
        <FileUploadButton
          label={newFile ? `NEW: ${fname(newFile)}` : '+ New PDF'}
          accept=".pdf"
          onUpload={openSingle('new')}
          disabled={loading || !backendReady}
          variant="primary"
        />
        <FileUploadButton
          label="Select 2 PDFs"
          accept=".pdf"
          multiple={true}
          onUpload={openPair}
          disabled={loading || !backendReady}
          variant="secondary"
        />
        <div className="w-px h-5 bg-gray-600" />
        <button onClick={compare} disabled={!oldFile || !newFile || loading || !backendReady}
          className="px-4 py-1.5 bg-blue-600 text-white rounded text-sm font-semibold hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed">
          {loading ? '⏳ Analyzing...' : '🔍 Compare'}
        </button>
        {result && (
          <>
            <span className="text-gray-300 text-xs">
              {result.old_info?.part} Rev {result.old_info?.rev} → {result.new_info?.rev}
              &nbsp;·&nbsp;<b className="text-white">{diffs.length}</b> changes
            </span>
            <button onClick={exportVisualReport} disabled={loading}
              className="px-3 py-1 bg-purple-600 text-white rounded text-xs font-medium hover:bg-purple-500 disabled:opacity-40">
              📊 Visual Report
            </button>
          </>
        )}
        {error   && <span className="text-red-400 text-xs max-w-xs truncate">{error}</span>}
        {loading && <span className="text-blue-300 text-xs animate-pulse">Comparing each page...</span>}

        {/* Zoom controls */}
        <div className="ml-auto flex items-center gap-1">
          <button onClick={() => zoom(-0.1)} className="px-2 py-1 bg-gray-700 text-white rounded text-sm hover:bg-gray-600">−</button>
          <span className="text-gray-300 text-xs w-12 text-center">{Math.round(scale*100)}%</span>
          <button onClick={() => zoom(+0.1)} className="px-2 py-1 bg-gray-700 text-white rounded text-sm hover:bg-gray-600">+</button>
          <button onClick={() => setScale(0.6)} className="px-2 py-1 bg-gray-700 text-gray-300 rounded text-xs hover:bg-gray-600">Reset</button>
        </div>
      </div>

      {/* ── Body ────────────────────────────────────────────── */}
      <div className="flex-1 flex min-h-0">

        {/* Left sidebar: change list */}
        {result && (
          <div className="w-[260px] shrink-0 bg-white flex flex-col border-r border-gray-200 min-h-0">
            {/* Category filter */}
            <div className="px-2 py-1.5 border-b flex flex-wrap gap-1 shrink-0">
              {categories.map(c => (
                <button key={c} onClick={() => setFilter(c)}
                  className={`px-2 py-0.5 rounded text-[10px] border ${filter===c
                    ? 'bg-gray-800 text-white border-gray-800'
                    : 'text-gray-600 border-gray-300 hover:border-gray-500'}`}>
                  {c}
                </button>
              ))}
            </div>

            {/* Change rows */}
            <div className="flex-1 overflow-y-auto text-xs">
              {diffs.map((d, i) => {
                const col = CAT_COLOR[d.category] ?? '#9ca3af';
                const isSel = selected === d;
                return (
                  <div key={i} onClick={() => setSelected(d)}
                    className={`px-3 py-2 border-b cursor-pointer transition-colors ${isSel
                      ? 'bg-blue-50'
                      : 'hover:bg-gray-50'}`}
                    style={{ borderLeft: `3px solid ${isSel ? '#3b82f6' : col}` }}>
                    <div className="flex items-center gap-1.5 mb-0.5 flex-wrap">
                      <span className="text-[9px] px-1.5 py-0.5 rounded-full font-bold bg-gray-300 text-gray-900 w-5 h-5 flex items-center justify-center">
                        {i + 1}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded font-medium text-white"
                        style={{ background: col }}>{d.category}</span>
                      <span className="text-gray-400">Sh.{d.page}</span>
                      {d.impact === 'Yes' && <span className="text-red-500 font-bold">⚠</span>}
                      {d.bbox ? <span className="text-blue-400">📍</span> : <span className="text-gray-300">📄</span>}
                    </div>
                    <div className="font-medium text-gray-800 leading-snug">{d.title || d.item}</div>
                    {/* Dimension breakdown for FAI/SPC */}
                    {d.category === 'FAI/SPC' && (d.nominal_old || d.nominal_new || d.tol_old || d.tol_new || d.usl_old || d.usl_new || d.lsl_old || d.lsl_new || d.tol_plus_old || d.tol_plus_new || d.tol_minus_old || d.tol_minus_new || d.datum_old || d.datum_new) ? (
                      <div className="mt-1 space-y-0.5 text-[10px]">
                        {(d.nominal_old || d.nominal_new) && (
                          <div className="flex gap-1">
                            <span className="text-gray-400 w-12">Nominal</span>
                            <span className="text-red-600">{d.nominal_old !== null ? parseFloat(d.nominal_old).toFixed(4) : '—'}</span>
                            <span className="text-gray-400">→</span>
                            <span className="text-green-700">{d.nominal_new !== null ? parseFloat(d.nominal_new).toFixed(4) : '—'}</span>
                          </div>
                        )}
                        {(d.tol_plus_old || d.tol_plus_new || d.tol_minus_old || d.tol_minus_new) && (
                          <div className="flex gap-1">
                            <span className="text-gray-400 w-12">Tol±</span>
                            <span className="text-red-600 text-[9px]">
                              {d.tol_plus_old !== null || d.tol_minus_old !== null
                                ? `+${d.tol_plus_old !== null ? parseFloat(d.tol_plus_old).toFixed(4) : '—'}/${d.tol_minus_old !== null ? parseFloat(d.tol_minus_old).toFixed(4) : '—'}`
                                : '—'}
                            </span>
                            <span className="text-gray-400">→</span>
                            <span className="text-green-700 text-[9px]">
                              {d.tol_plus_new !== null || d.tol_minus_new !== null
                                ? `+${d.tol_plus_new !== null ? parseFloat(d.tol_plus_new).toFixed(4) : '—'}/${d.tol_minus_new !== null ? parseFloat(d.tol_minus_new).toFixed(4) : '—'}`
                                : '—'}
                            </span>
                          </div>
                        )}
                        {(d.usl_old || d.usl_new || d.lsl_old || d.lsl_new) && (
                          <div className="flex gap-1">
                            <span className="text-gray-400 w-12">USL/LSL</span>
                            <span className="text-red-600 text-[9px]">
                              {d.usl_old || d.lsl_old
                                ? `${d.lsl_old !== null ? parseFloat(d.lsl_old).toFixed(4) : '—'}~${d.usl_old !== null ? parseFloat(d.usl_old).toFixed(4) : '—'}`
                                : '—'}
                            </span>
                            <span className="text-gray-400">→</span>
                            <span className="text-green-700 text-[9px]">
                              {d.usl_new || d.lsl_new
                                ? `${d.lsl_new !== null ? parseFloat(d.lsl_new).toFixed(4) : '—'}~${d.usl_new !== null ? parseFloat(d.usl_new).toFixed(4) : '—'}`
                                : '—'}
                            </span>
                          </div>
                        )}
                        {(d.tol_old || d.tol_new) && !d.tol_plus_old && !d.tol_plus_new && (
                          <div className="flex gap-1">
                            <span className="text-gray-400 w-12">Tol.</span>
                            <span className="text-red-600">{d.tol_old ?? '—'}</span>
                            <span className="text-gray-400">→</span>
                            <span className="text-green-700">{d.tol_new ?? '—'}</span>
                          </div>
                        )}
                        {(d.datum_old || d.datum_new) && (
                          <div className="flex gap-1">
                            <span className="text-gray-400 w-12">Datum</span>
                            <span className="text-red-600">{d.datum_old ?? '—'}</span>
                            <span className="text-gray-400">→</span>
                            <span className="text-green-700">{d.datum_new ?? '—'}</span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex gap-1 mt-0.5 text-[11px]">
                        <span className="text-red-600 truncate max-w-[100px]" title={d.old_value}>{d.old_value}</span>
                        <span className="text-gray-400">→</span>
                        <span className="text-green-700 truncate max-w-[100px]" title={d.new_value}>{d.new_value}</span>
                      </div>
                    )}
                  </div>
                );
              })}
              {!diffs.length && (
                <div className="p-4 text-center text-gray-400">No changes found</div>
              )}
            </div>

            {/* Page nav */}
            <div className="shrink-0 border-t px-2 py-1.5 flex items-center justify-between text-xs bg-gray-50">
              <button onClick={() => setSelected(s => s ? {...s, page: Math.max(1, (s.page||1)-1)} : s)}
                className="px-2 py-1 bg-gray-200 rounded hover:bg-gray-300">◀</button>
              <span className="text-gray-600">Sheet {currentPage} / {maxPage}</span>
              <button onClick={() => setSelected(s => s ? {...s, page: Math.min(maxPage, (s.page||1)+1)} : s)}
                className="px-2 py-1 bg-gray-200 rounded hover:bg-gray-300">▶</button>
            </div>
          </div>
        )}

        {/* Two PDF panes side by side */}
        <div className="flex-1 flex min-h-0 min-w-0">
          <PdfPane
            ref={oldPaneRef}
            filePath={oldFile}
            pageNumber={currentPage}
            scale={scale}
            bbox={oldBbox}
            zone={selectedZone}
            borderColor="#dc2626"
            label={`OLD${result ? `  ·  Rev ${result.old_info?.rev}` : ''}`}
            onNumPages={setOldPages}
            onScroll={handleOldPaneScroll}
            onWheel={handlePinchZoom}
          />
          <PdfPane
            ref={newPaneRef}
            filePath={newFile}
            pageNumber={currentPage}
            scale={scale}
            bbox={newBbox}
            zone={selectedZone}
            borderColor="#16a34a"
            label={`NEW${result ? `  ·  Rev ${result.new_info?.rev}` : ''}`}
            onNumPages={setNewPages}
            onScroll={handleNewPaneScroll}
            onWheel={handlePinchZoom}
          />
        </div>
      </div>
    </div>
  );
}
