import React, { useState, useEffect, useCallback } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

import { describeError } from './review/logic.js';
import FileUploadButton from './FileUploadButton.jsx';

function DrawingReview({ client, backend, backendReady }) {
  const [pdfPath, setPdfPath] = useState(null);
  const [numPages, setNumPages] = useState(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [scale, setScale] = useState(0.5);
  const [extractedData, setExtractedData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState('Processing...');
  const [error, setError] = useState(null);
  const [selectedEntry, setSelectedEntry] = useState(null);
  const [filter, setFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const [isPanning, setIsPanning] = useState(false);
  const [panStart, setPanStart] = useState({ x: 0, y: 0 });
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });

  const extractData = useCallback(async (fileBlob) => {
    if (!client) { setError('Backend is not ready, please wait a few seconds.'); return; }
    setLoading(true);
    setLoadingLabel('Analyzing drawing...');
    setError(null);
    try {
      const formData = new FormData();
      formData.append('file', fileBlob);
      const response = await client.post('/api/upload-pdf', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      setExtractedData(response.data);
      setPdfPath(URL.createObjectURL(fileBlob));
      if (!response.data?.entries?.length) {
        setError('No FAI/SPC callouts found in this drawing.');
      }
    } catch (err) {
      setError(describeError(err, 'Failed to read data from PDF.'));
    } finally {
      setLoading(false);
    }
  }, [client]);

  const handlePdfUpload = (files) => {
    if (files.length > 0) {
      const file = files[0];
      setExtractedData(null);
      setSelectedEntry(null);
      setPageNumber(1);
      extractData(file);
    }
  };

  const onDocumentLoadSuccess = ({ numPages: n }) => setNumPages(n);

  const handleEntryClick = (entry) => {
    setSelectedEntry(entry);
    setPageNumber(entry.page);
  };

  const getFilteredEntries = () => {
    if (!extractedData?.entries) return [];
    const filtered = extractedData.entries.filter((entry) => {
      if (filter === 'FAI' && entry.type !== 'FAI') return false;
      if (filter === 'SPC' && !entry.type.includes('SPC')) return false;
      if (filter === 'Datum' && entry.type !== 'Datum') return false;
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        return (
          entry.bubble_number.toString().includes(q) ||
          (entry.description && entry.description.toLowerCase().includes(q)) ||
          (entry.spc_code && entry.spc_code.toLowerCase().includes(q))
        );
      }
      return true;
    });
    return filtered.sort((a, b) => a.bubble_number - b.bubble_number);
  };

  const getCircleStyle = (bbox) => {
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

  const handleMouseDown = (e) => {
    if (e.button === 0) { setIsPanning(true); setPanStart({ x: e.clientX - panOffset.x, y: e.clientY - panOffset.y }); }
  };
  const handleMouseMove = (e) => { if (isPanning) setPanOffset({ x: e.clientX - panStart.x, y: e.clientY - panStart.y }); };
  const handleMouseUp = () => setIsPanning(false);
  const handleWheel = (e) => { e.preventDefault(); setScale((s) => Math.min(Math.max(0.3, s + e.deltaY * -0.001), 3.0)); };

  useEffect(() => { setPanOffset({ x: 0, y: 0 }); }, [pageNumber, pdfPath]);

  return (
    <div className="flex h-full bg-gray-100 overflow-hidden">
      {/* Sidebar */}
      <div className={`bg-white shadow-lg flex flex-col z-20 h-full transition-all duration-300 ${sidebarCollapsed ? 'w-0' : 'w-72'}`}>
        <div className={`p-4 border-b bg-gray-50 ${sidebarCollapsed ? 'hidden' : ''}`}>

          {!backendReady && (
            <div className={`mb-3 p-2 rounded text-xs ${backend.error ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-yellow-50 text-yellow-800'}`}>
              {backend.error
                ? <><span className="font-semibold">Backend Error:</span> <span className="whitespace-pre-wrap">{backend.error}</span></>
                : 'Starting backend...'}
            </div>
          )}

          <div className="mb-3">
            <FileUploadButton
              label="Open PDF Drawing"
              accept=".pdf"
              onUpload={handlePdfUpload}
              disabled={!backendReady}
              variant="primary"
            />
          </div>

          <div className="space-y-2">
            <input
              type="text"
              placeholder="Search description or #..."
              className="w-full p-2 border rounded text-sm"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <div className="flex gap-2 text-xs">
              {['ALL', 'FAI', 'SPC', 'Datum'].map((f) => (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  className={`px-3 py-1 rounded border ${filter === f ? 'bg-gray-800 text-white' : 'bg-white text-gray-600'}`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className={`flex-1 overflow-y-auto p-2 ${sidebarCollapsed ? 'hidden' : ''}`}>
          {loading && <div className="text-center p-4 text-gray-500">{loadingLabel}</div>}
          {error && (
            <div className="m-2 p-3 bg-red-50 border border-red-200 rounded text-sm text-red-700 flex justify-between gap-2">
              <span className="whitespace-pre-wrap">{error}</span>
              <button onClick={() => setError(null)} className="text-red-400 hover:text-red-600 font-bold shrink-0">×</button>
            </div>
          )}
          {!loading && extractedData && (
            <div className="space-y-2">
              {getFilteredEntries().map((entry) => {
                const isSelected = selectedEntry && selectedEntry.bubble_number === entry.bubble_number;
                return (
                  <div
                    key={`${entry.page}-${entry.bubble_number}`}
                    onClick={() => handleEntryClick(entry)}
                    className={`p-3 rounded border cursor-pointer transition-colors ${isSelected ? 'bg-blue-50 border-blue-500' : 'bg-white hover:bg-gray-50'}`}
                  >
                    <div className="flex justify-between items-start">
                      <span className="font-bold text-gray-700">#{entry.bubble_number}</span>
                      <span className={`text-xs px-2 py-0.5 rounded ${
                        entry.type === 'FAI' ? 'bg-blue-100 text-blue-800'
                          : entry.type === 'SPC' ? 'bg-yellow-100 text-yellow-800'
                          : entry.type === 'Datum' ? 'bg-teal-100 text-teal-800'
                            : 'bg-purple-100 text-purple-800'
                      }`}>
                        {entry.type}
                      </span>
                    </div>
                    <p className="text-sm text-gray-600 mt-1 line-clamp-2" title={entry.description}>
                      {entry.description || 'No description'}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Main Content */}
      <div
        className="flex-1 bg-gray-200 relative overflow-hidden flex justify-center items-center h-full"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onWheel={handleWheel}
        style={{ cursor: isPanning ? 'grabbing' : 'grab' }}
      >
        <button
          onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
          className="absolute top-4 left-4 z-40 bg-white rounded-lg shadow-lg p-2 hover:bg-gray-100 transition-colors"
          title={sidebarCollapsed ? 'Show Sidebar' : 'Hide Sidebar'}
        >
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            {sidebarCollapsed
              ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 5l7 7-7 7M5 5l7 7-7 7" />
              : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />}
          </svg>
        </button>

        {pdfPath ? (
          <div
            className="relative shadow-2xl h-fit"
            style={{ transform: `translate(${panOffset.x}px, ${panOffset.y}px)`, transition: isPanning ? 'none' : 'transform 0.1s ease-out' }}
          >
            <Document
              file={pdfPath}
              onLoadSuccess={onDocumentLoadSuccess}
              onLoadError={(e) => setError(`Failed to render PDF: ${e?.message || e}`)}
              loading={<div className="p-10">Loading PDF...</div>}
              className="flex flex-col gap-4"
            >
              <div className="relative">
                <Page pageNumber={pageNumber} scale={scale} renderTextLayer={false} renderAnnotationLayer={false} />
                {extractedData?.entries.filter((e) => e.page === pageNumber).map((entry) => {
                  const isSelected = selectedEntry && selectedEntry.bubble_number === entry.bubble_number;
                  const isDatum = entry.type === 'Datum';
                  return (
                    <div
                      key={`marker-${entry.page}-${entry.bubble_number}`}
                      style={{
                        ...getCircleStyle(entry.bbox),
                        borderRadius: isDatum ? '2px' : '50%',
                      }}
                      onClick={(e) => { e.stopPropagation(); handleEntryClick(entry); }}
                      title={isDatum ? `Datum ${entry.bubble_number}: ${entry.description}` : `#${entry.bubble_number}: ${entry.description}`}
                      className={`absolute transition-all duration-300 ${isSelected
                        ? `opacity-100 border-2 z-50 ${isDatum ? 'border-teal-500' : 'border-cyan-500'}`
                        : `opacity-0 hover:opacity-100 border-2 ${isDatum ? 'hover:border-teal-400' : 'hover:border-cyan-400'}`}`}
                    />
                  );
                })}
              </div>
            </Document>

            <div className="fixed bottom-8 right-8 bg-white rounded-lg shadow-lg p-2 flex gap-2 z-30">
              <button onClick={() => setScale((s) => Math.max(0.3, s - 0.1))} className="w-8 h-8 flex items-center justify-center hover:bg-gray-100 rounded-full">-</button>
              <span className="flex items-center text-sm w-12 justify-center">{Math.round(scale * 100)}%</span>
              <button onClick={() => setScale((s) => Math.min(3.0, s + 0.1))} className="w-8 h-8 flex items-center justify-center hover:bg-gray-100 rounded-full">+</button>
              <div className="w-px bg-gray-300 mx-1"></div>
              <button onClick={() => { setScale(0.5); setPanOffset({ x: 0, y: 0 }); }} className="px-3 h-8 flex items-center justify-center hover:bg-gray-100 rounded text-xs font-medium">Reset</button>
            </div>

            {numPages && (
              <div className="fixed bottom-8 left-1/2 transform -translate-x-1/2 bg-white rounded-full shadow-lg p-2 flex gap-2 z-30">
                <button onClick={() => setPageNumber((p) => Math.max(1, p - 1))} disabled={pageNumber <= 1} className="px-3 py-1 hover:bg-gray-100 rounded-full disabled:opacity-50">Prev</button>
                <span className="flex items-center text-sm px-2">Page {pageNumber} of {numPages}</span>
                <button onClick={() => setPageNumber((p) => Math.min(numPages, p + 1))} disabled={pageNumber >= numPages} className="px-3 py-1 hover:bg-gray-100 rounded-full disabled:opacity-50">Next</button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center text-gray-500 h-full">
            <p className="text-xl mb-4">No PDF Loaded</p>
            <p className="text-sm mb-4">Use "Open PDF Drawing" button above to load a file</p>
            {!backendReady && backend.error && (
              <p className="mt-4 max-w-md text-center text-sm text-red-600 whitespace-pre-wrap">{backend.error}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default DrawingReview;
