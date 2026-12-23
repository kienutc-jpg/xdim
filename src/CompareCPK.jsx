import React, { useCallback, useMemo, useState, useRef } from 'react';
import { buildCavities, computeView, STATUS_STYLE, describeError, DEFAULTS, specText, fmtNum, limitLines, bestCpk, bestCp, fmtCpk } from './review/logic.js';
import PlotlyChart from './review/ReviewChart.jsx';
import FileUploadButton from './FileUploadButton.jsx';

export default function CompareCPK({ client, backendReady, backend }) {
  const mode = 'CPK';
  const [vendors, setVendors] = useState({
    A: { name: 'Vendor A', files: null, loading: false, error: null },
    B: { name: 'Vendor B', files: null, loading: false, error: null },
    C: { name: 'Vendor C', files: null, loading: false, error: null },
  });

  const [cpkMin, setCpkMin] = useState(DEFAULTS.cpkMin);
  const [showSub, setShowSub] = useState(false);
  const [expandedParents, setExpandedParents] = useState(() => new Set());
  const [search, setSearch] = useState('');
  const [show, setShow] = useState({ NG: true, ALARM: true, OK: true, NA: false });
  const [renderError, setRenderError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [chartType, setChartType] = useState('cpk');
  const [chartPanelWidth, setChartPanelWidth] = useState(650);
  const resizeRef = useRef(null);
  const [isResizing, setIsResizing] = useState(false);

  const VENDOR_COLOR_MAP = {
    A: { main: '#2563eb', fill: 'rgba(37,99,235,0.1)', line: '#1d4ed8', dot: 'bg-blue-600' },
    B: { main: '#dc2626', fill: 'rgba(220,38,38,0.1)', line: '#b91c1c', dot: 'bg-red-600' },
    C: { main: '#16a34a', fill: 'rgba(22,163,74,0.1)', line: '#15803d', dot: 'bg-green-600' },
  };

  const COMPARE_CHART_TYPES = [
    { id: 'cpk', label: 'Cpk' },
    { id: 'box', label: 'Box plot' },
    { id: 'scatter', label: 'Scatter' },
  ];

  // Resize handlers
  const handleMouseDown = useCallback(() => {
    setIsResizing(true);
  }, []);

  const handleMouseUp = useCallback(() => {
    setIsResizing(false);
  }, []);

  const handleMouseMove = useCallback((e) => {
    if (!isResizing) return;
    const container = resizeRef.current?.parentElement;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const newWidth = rect.right - e.clientX;
    if (newWidth >= 300 && newWidth <= 800) {
      setChartPanelWidth(newWidth);
    }
  }, [isResizing]);

  const opts = useMemo(() => ({ alarmPct: 65, cpkMin }), [cpkMin]);

  const formatTolerance = (item) => {
    if (!item) return '—';
    if (item.nominal != null && item.tol_plus != null && item.tol_minus != null) {
      if (Math.abs(item.tol_plus) === Math.abs(item.tol_minus)) {
        return `${fmtNum(item.nominal, 4)} ±${fmtNum(item.tol_plus, 4)}`;
      }
      return `${fmtNum(item.nominal, 4)} +${fmtNum(item.tol_plus, 4)}/${fmtNum(item.tol_minus, 4)}`;
    }
    if (item.usl != null && item.lsl != null) {
      return `${fmtNum(item.lsl, 4)} … ${fmtNum(item.usl, 4)}`;
    }
    if (item.usl != null) return `≤ ${fmtNum(item.usl, 4)}`;
    if (item.lsl != null) return `≥ ${fmtNum(item.lsl, 4)}`;
    if (item.tol_plus != null && item.tol_minus != null) {
      return `±${fmtNum(item.tol_plus, 4)}/±${fmtNum(item.tol_minus, 4)}`;
    }
    return '—';
  };

  const loadVendor = useCallback(async (key, uploadedFiles) => {
    if (!backendReady || !client || !uploadedFiles?.length) return;
    setRenderError(null);
    try {
      setVendors(v => ({ ...v, [key]: { ...v[key], loading: true, error: null } }));

      const formData = new FormData();
      uploadedFiles.forEach(file => {
        formData.append('files', file);
      });

      const { data } = await client.post('/api/upload-excel', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });

      const good = (data.files || []).filter(f => f.kind === 'CPK' || f.kind === 'MIXED');
      console.log(`[CPK Compare] Loaded ${good.length} files for Vendor ${key}`, good);

      setVendors(v => ({ ...v, [key]: { ...v[key], files: good, loading: false } }));
    } catch (err) {
      console.error(`[CPK Compare] Error loading Vendor ${key}:`, err);
      setVendors(v => ({
        ...v,
        [key]: { ...v[key], loading: false, error: describeError(err, 'Failed to load') },
      }));
    }
  }, [backendReady, client]);

  const buildTaggedCavities = useCallback((files, vendorKey) => {
    if (!files) return [];
    try {
      const cavs = buildCavities(files);
      console.log(`[CPK Compare] Built ${cavs.length} cavities for Vendor ${vendorKey}`, cavs);

      const tagged = cavs.map(c => ({
        ...c,
        sheet: c.sheet.replace(/\s+/g, ''),
        vendor: vendorKey,
        id: `${vendorKey}:${c.id}`,
      }));

      tagged.sort((a, b) => {
        const aLower = a.sheet.toLowerCase();
        const bLower = b.sheet.toLowerCase();
        const aIs1st = aLower.includes('1st');
        const bIs1st = bLower.includes('1st');
        if (aIs1st !== bIs1st) return aIs1st ? -1 : 1;
        const aNum = parseInt(aLower.match(/\d+/)?.[0] || '0');
        const bNum = parseInt(bLower.match(/\d+/)?.[0] || '0');
        return aNum - bNum;
      });

      return tagged;
    } catch (err) {
      console.error(`[CPK Compare] Error building cavities for Vendor ${vendorKey}:`, err);
      setRenderError(`Error processing ${vendorKey} files: ${err.message}`);
      return [];
    }
  }, []);

  const cavsA = useMemo(() => {
    const result = buildTaggedCavities(vendors.A.files, 'A');
    const seen = new Set();
    return result.filter(c => { if (seen.has(c.sheet)) return false; seen.add(c.sheet); return true; });
  }, [vendors.A.files, buildTaggedCavities]);

  const cavsB = useMemo(() => {
    const result = buildTaggedCavities(vendors.B.files, 'B');
    const seen = new Set();
    return result.filter(c => { if (seen.has(c.sheet)) return false; seen.add(c.sheet); return true; });
  }, [vendors.B.files, buildTaggedCavities]);

  const cavsC = useMemo(() => {
    const result = buildTaggedCavities(vendors.C.files, 'C');
    const seen = new Set();
    return result.filter(c => { if (seen.has(c.sheet)) return false; seen.add(c.sheet); return true; });
  }, [vendors.C.files, buildTaggedCavities]);

  const allCavs = useMemo(() => [...cavsA, ...cavsB, ...cavsC], [cavsA, cavsB, cavsC]);

  const { uniqueCavitySheets, cavityVendors, cavityIndexMap } = useMemo(() => {
    const seen = new Set();
    const cavities = [];
    const vendors = {};
    const indexMap = {};

    const maxIdx = Math.max(cavsA.length - 1, cavsB.length - 1, cavsC.length - 1);
    for (let idx = 0; idx <= maxIdx; idx++) {
      const cavA = cavsA[idx];
      const cavB = cavsB[idx];
      const cavC = cavsC[idx];
      const sheetName = cavA ? cavA.sheet : (cavB ? cavB.sheet : cavC.sheet);

      if (!seen.has(sheetName)) {
        cavities.push(sheetName);
        vendors[sheetName] = [];
        seen.add(sheetName);
      }

      if (cavA && !vendors[sheetName].includes('A')) vendors[sheetName].push('A');
      if (cavB && !vendors[sheetName].includes('B')) vendors[sheetName].push('B');
      if (cavC && !vendors[sheetName].includes('C')) vendors[sheetName].push('C');

      indexMap[idx] = { cavA, cavB, cavC };
    }

    return { uniqueCavitySheets: cavities, cavityVendors: vendors, cavityIndexMap: indexMap };
  }, [cavsA, cavsB, cavsC]);

  const view = useMemo(() => {
    if (!allCavs.length) return { rows: [], summary: {}, overall: { NG: 0, ALARM: 0, OK: 0, NA: 0, total: 0 } };
    try {
      const result = computeView(allCavs, mode, opts, { showSub });
      console.log(`[CPK Compare] Computed view with ${result.rows.length} CPK rows`);
      return result;
    } catch (err) {
      console.error(`[CPK Compare] Error computing view:`, err);
      setRenderError(`Error computing view: ${err.message}`);
      return { rows: [], summary: {}, overall: { NG: 0, ALARM: 0, OK: 0, NA: 0, total: 0 } };
    }
  }, [allCavs, mode, opts, showSub]);

  const subRowParent = useMemo(() => {
    if (!view) return {};
    const map = {};
    view.rows.forEach((r) => {
      if (r.first.sub_type === 'gdt') {
        const base = r.fai.replace(/[._].*$/, '');
        if (base && base !== r.fai) map[r.fai] = base;
      }
    });
    return map;
  }, [view]);

  const parentMap = useMemo(() => new Set(Object.values(subRowParent)), [subRowParent]);

  const selectedRow = useMemo(() =>
    view?.rows.find(r => r.fai === selected) ?? null,
    [view, selected]
  );

  const figure = useMemo(() => {
    if (!selectedRow || (!cavsA.length && !cavsB.length && !cavsC.length)) return null;
    const it = selectedRow.first;

    if (chartType === 'cpk') {
      // CPK bar chart: Cpk per cavity for each vendor
      const maxCavIdx = Math.max(cavsA.length, cavsB.length, cavsC.length);
      const cavIndices = Array.from({ length: maxCavIdx }, (_, i) => i);
      const cavLabels = [];

      const aCpks = [], bCpks = [], cCpks = [];
      for (let i = 0; i < maxCavIdx; i++) {
        const cav = cavsA[i] || cavsB[i] || cavsC[i];
        if (cav) cavLabels.push(cav.sheet);

        // Get Cpk for each vendor at this cavity
        if (cavsA[i]) {
          const cell = selectedRow.cells?.[cavsA[i].id];
          aCpks.push(cell?.item ? bestCpk(cell.item) : null);
        } else {
          aCpks.push(null);
        }

        if (cavsB[i]) {
          const cell = selectedRow.cells?.[cavsB[i].id];
          bCpks.push(cell?.item ? bestCpk(cell.item) : null);
        } else {
          bCpks.push(null);
        }

        if (cavsC[i]) {
          const cell = selectedRow.cells?.[cavsC[i].id];
          cCpks.push(cell?.item ? bestCpk(cell.item) : null);
        } else {
          cCpks.push(null);
        }
      }

      const data = [];
      if (cavsA.length > 0) {
        data.push({
          type: 'bar',
          name: vendors.A.name,
          x: cavIndices,
          y: aCpks,
          marker: { color: VENDOR_COLOR_MAP.A.main },
          text: aCpks.map(v => v !== null ? fmtCpk(v) : ''),
          textposition: 'outside',
        });
      }
      if (cavsB.length > 0) {
        data.push({
          type: 'bar',
          name: vendors.B.name,
          x: cavIndices,
          y: bCpks,
          marker: { color: VENDOR_COLOR_MAP.B.main },
          text: bCpks.map(v => v !== null ? fmtCpk(v) : ''),
          textposition: 'outside',
        });
      }
      if (cavsC.length > 0) {
        data.push({
          type: 'bar',
          name: vendors.C.name,
          x: cavIndices,
          y: cCpks,
          marker: { color: VENDOR_COLOR_MAP.C.main },
          text: cCpks.map(v => v !== null ? fmtCpk(v) : ''),
          textposition: 'outside',
        });
      }

      return {
        data,
        layout: {
          paper_bgcolor: '#fff',
          plot_bgcolor: '#fafafa',
          font: { size: 11, color: '#1f2937' },
          margin: { l: 55, r: 20, t: 60, b: 80 },
          title: {
            text: `<b>${selectedRow.fai}</b> ${it.desc || ''}<br><sup>${specText(it)}${it.type ? ` · ${it.type}` : ''}</sup>`,
            font: { size: 13 },
          },
          barmode: 'group',
          xaxis: { title: 'Cavity', type: 'category', tickangle: -45, automargin: true, tickvals: cavIndices, ticktext: cavLabels },
          yaxis: { title: 'Cpk', zeroline: false },
          showlegend: true,
          legend: { x: 1.02, y: 0.5, xanchor: 'left', yanchor: 'middle', orientation: 'v', bordercolor: '#e5e7eb', borderwidth: 1 },
          shapes: [{
            type: 'line', xref: 'paper', x0: 0, x1: 1, yref: 'y', y0: cpkMin, y1: cpkMin,
            line: { color: '#dc2626', dash: 'dash', width: 2 }
          }],
          annotations: [{
            xref: 'paper', x: 1.01, y: cpkMin, yref: 'y',
            text: `cpkMin=${fmtCpk(cpkMin)}`, showarrow: false, xanchor: 'left',
            font: { size: 10, color: '#dc2626' },
          }],
        },
      };
    } else {
      // Raw values chart: box or scatter (like FAI Compare)
      const aYs = [], aXs = [], bYs = [], bXs = [], cYs = [], cXs = [];
      cavsA.forEach((cav, cavIdx) => {
        const vals = selectedRow.cells?.[cav.id]?.item?.values;
        if (!vals?.length) return;
        vals.forEach(v => { if (v !== null) { aYs.push(v); aXs.push(cavIdx); } });
      });
      cavsB.forEach((cav, cavIdx) => {
        const vals = selectedRow.cells?.[cav.id]?.item?.values;
        if (!vals?.length) return;
        vals.forEach(v => { if (v !== null) { bYs.push(v); bXs.push(cavIdx); } });
      });
      cavsC.forEach((cav, cavIdx) => {
        const vals = selectedRow.cells?.[cav.id]?.item?.values;
        if (!vals?.length) return;
        vals.forEach(v => { if (v !== null) { cYs.push(v); cXs.push(cavIdx); } });
      });

      if (!aYs.length && !bYs.length && !cYs.length) return null;

      const lines = limitLines(it, 65);
      const aName = vendors.A.name;
      const bName = vendors.B.name;
      const cName = vendors.C.name;

      const mkTrace = (ys, xs, name, colorObj) =>
        chartType === 'box' ? {
          type: 'box', name, y: ys, x: xs,
          boxpoints: 'all', jitter: 0.4, pointpos: 0, boxmean: true,
          marker: { color: colorObj.main, size: 5, opacity: 0.8 },
          line: { color: colorObj.line, width: 1.5 },
          fillcolor: colorObj.fill, whiskerwidth: 0.5,
        } : {
          type: 'scatter', mode: 'markers', name,
          y: ys, x: xs,
          marker: { color: colorObj.main, size: 6, opacity: 0.75, line: { color: colorObj.line, width: 0.5 } },
        };

      const data = [];
      if (aYs.length) data.push(mkTrace(aYs, aXs, aName, VENDOR_COLOR_MAP.A));
      if (bYs.length) data.push(mkTrace(bYs, bXs, bName, VENDOR_COLOR_MAP.B));
      if (cYs.length) data.push(mkTrace(cYs, cXs, cName, VENDOR_COLOR_MAP.C));

      const usl = it.usl, lsl = it.lsl;
      const bgShape = (usl != null && lsl != null) ? [{
        type: 'rect', xref: 'paper', x0: 0, x1: 1,
        yref: 'y', y0: lsl, y1: usl,
        fillcolor: 'rgba(22,163,74,0.08)', line: { width: 0 },
        layer: 'below',
      }] : [];

      const maxCavIdx = Math.max(cavsA.length, cavsB.length, cavsC.length);
      const cavLabels = [];
      for (let i = 0; i < maxCavIdx; i++) {
        const cav = cavsA[i] || cavsB[i] || cavsC[i];
        if (cav) cavLabels.push(cav.sheet);
      }

      return {
        data,
        layout: {
          paper_bgcolor: '#fff',
          plot_bgcolor: '#fafafa',
          font: { size: 11, color: '#1f2937' },
          margin: { l: 55, r: 80, t: 60, b: 80 },
          title: {
            text: `<b>${selectedRow.fai}</b> ${it.desc || ''}<br><sup>${specText(it)}${it.type ? ` · ${it.type}` : ''}</sup>`,
            font: { size: 13 },
          },
          boxmode: 'group', boxgap: 0.3, boxgroupgap: 0.1,
          xaxis: { title: 'Cavity', type: 'category', tickangle: -45, automargin: true, tickvals: Array.from({length: maxCavIdx}, (_, i) => i), ticktext: cavLabels },
          yaxis: { title: 'Data', zeroline: false },
          showlegend: true,
          legend: { x: 1.02, y: 0.5, xanchor: 'left', yanchor: 'middle', orientation: 'v', bordercolor: '#e5e7eb', borderwidth: 1 },
          shapes: [
            ...bgShape,
            ...lines.map(l => ({ type: 'line', xref: 'paper', x0: 0, x1: 1, yref: 'y', y0: l.v, y1: l.v, line: { color: l.color, dash: l.dash, width: 1.5 } })),
          ],
          annotations: lines.map(l => ({
            xref: 'paper', x: 1.01, y: l.v, yref: 'y',
            text: l.name, showarrow: false, xanchor: 'left',
            font: { size: 10, color: l.color },
          })),
        },
      };
    }
  }, [selectedRow, cavsA, cavsB, cavsC, chartType, cpkMin, vendors]);

  React.useEffect(() => {
    if (isResizing) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      return () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };
    }
  }, [isResizing, handleMouseMove, handleMouseUp]);

  const toggleParent = useCallback((fai) => {
    setExpandedParents((prev) => {
      const next = new Set(prev);
      if (next.has(fai)) next.delete(fai); else next.add(fai);
      return next;
    });
  }, []);

  const tableRows = useMemo(() => {
    if (!view) return [];
    let rows = view.rows;

    // Filter by GD&T visibility
    if (!showSub) {
      rows = rows.filter((r) => {
        if (r.first.sub_type !== 'gdt') return true;
        const parent = subRowParent[r.fai];
        return parent ? expandedParents.has(parent) : false;
      });
    }

    // Filter by status
    rows = rows.filter((r) => show[r.worst] !== false);

    return rows;
  }, [view, showSub, expandedParents, subRowParent, show]);

  if (renderError) {
    return (
      <div className="h-full flex flex-col p-6 bg-red-50">
        <h1 className="text-2xl font-bold mb-4 text-red-900">CPK Compare - Error</h1>
        <div className="bg-red-100 border border-red-300 rounded p-4 text-red-700">
          <p>{renderError}</p>
          <button onClick={() => setRenderError(null)} className="mt-3 px-3 py-1 bg-red-600 text-white rounded text-sm">Dismiss</button>
        </div>
      </div>
    );
  }

  if (!cavsA.length && !cavsB.length && !cavsC.length) {
    return (
      <div className="h-full flex flex-col p-6 bg-gray-50">
        <h1 className="text-2xl font-bold mb-6">CPK Compare</h1>
        <div className="space-y-4">
          {['A', 'B', 'C'].map(key => {
            let bgColor, btnColor;
            if (key === 'A') { bgColor = 'bg-blue-50'; btnColor = 'bg-blue-600 hover:bg-blue-700'; }
            else if (key === 'B') { bgColor = 'bg-red-50'; btnColor = 'bg-red-600 hover:bg-red-700'; }
            else { bgColor = 'bg-green-50'; btnColor = 'bg-green-600 hover:bg-green-700'; }
            return (
            <div key={key} className={`${bgColor} border rounded p-4 max-w-md`}>
              <h3 className="font-semibold mb-3">{vendors[key].name}</h3>
              <FileUploadButton
                label={vendors[key].loading ? 'Reading...' : 'Open Excel Files'}
                accept=".xlsx,.xlsm"
                multiple={true}
                onUpload={(files) => loadVendor(key, files)}
                disabled={vendors[key].loading || !backendReady}
                variant="primary"
              />
              {vendors[key].error && <p className="text-xs text-red-600 mt-2">{vendors[key].error}</p>}
              {vendors[key].files && (
                <div className="mt-3 bg-white rounded p-2 text-xs space-y-1">
                  {vendors[key].files.map((f, i) => (<div key={i}>✓ {f.file}</div>))}
                </div>
              )}
            </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-row bg-gray-50 overflow-hidden">
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        <div className="shrink-0 bg-white border-b p-3">
        <div className="flex justify-between items-center mb-2">
          <h1 className="text-lg font-bold">CPK Compare</h1>
          <div className="flex gap-2">
            {['A', 'B', 'C'].map(key => {
              let btnColor;
              if (key === 'A') btnColor = 'primary';
              else if (key === 'B') btnColor = 'secondary';
              else btnColor = 'success';
              return (
              <FileUploadButton
                key={key}
                label={vendors[key].loading ? 'Loading...' : `Load ${vendors[key].name}`}
                accept=".xlsx,.xlsm"
                multiple={true}
                onUpload={(files) => loadVendor(key, files)}
                disabled={vendors[key].loading || !backendReady}
                variant={btnColor}
              />
              );
            })}
          </div>
        </div>
        <div className="flex gap-2 text-xs flex-wrap">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={showSub} onChange={e => setShowSub(e.target.checked)} />
            Expand subs
          </label>
          <label className="flex items-center gap-1">
            Cpk Min:
            <input type="number" step="0.01" min="0" max="5" value={cpkMin}
              onChange={e => setCpkMin(Math.max(0, parseFloat(e.target.value) || DEFAULTS.cpkMin))}
              className="w-10 px-1 py-0.5 border rounded" />
          </label>
          <div className="flex gap-2 items-center">
            <span className="text-gray-600">Filter:</span>
            {['NG', 'ALARM', 'OK'].map(status => (
              <label key={status} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={show[status]}
                  onChange={e => setShow(prev => ({ ...prev, [status]: e.target.checked }))}
                />
                {status}
              </label>
            ))}
          </div>
          <input type="text" placeholder="Search CPK..." value={search}
            onChange={e => setSearch(e.target.value)}
            className="flex-1 px-2 py-0.5 border rounded text-xs" />
        </div>
      </div>

      <div className="flex-1 overflow-auto">
        {(!view?.rows || view.rows.length === 0) ? (
          <div className="p-4 text-gray-500">No CPK data available. Load files to compare.</div>
        ) : (
          <table className="w-full border-collapse text-[10px]">
            <thead className="sticky top-0 bg-gray-900 text-white">
              <tr>
                <th className="px-2 py-1 text-left font-semibold w-16">CPK#</th>
                <th className="px-2 py-1 text-left font-semibold w-40">Description</th>
                <th className="px-2 py-1 text-left font-semibold w-28">Tolerance</th>
                {Object.entries(cavityIndexMap).map(([idx, { cavA, cavB, cavC }]) => {
                  const sheet = cavA ? cavA.sheet : (cavB ? cavB.sheet : cavC?.sheet);
                  const v = cavityVendors[sheet];
                  return (
                    <th key={sheet} className="px-0.5 py-1 text-[9px] text-center border-l min-w-[70px]">
                      {sheet}
                      {v && v.length === 1 && (<div className="text-[8px] text-gray-500">Only {v[0]}</div>)}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {tableRows.map(row => {
                const hasChildren = parentMap.has(row.fai);
                const isExpanded = expandedParents.has(row.fai);
                if (search && !row.fai?.toLowerCase().includes(search.toLowerCase())) return null;
                if (!row?.cells) return null;

                return (
                  <React.Fragment key={row.fai}>
                    {/* Vendor A Row */}
                    <tr onClick={() => setSelected(row.fai)} className={`border-b bg-blue-50 hover:bg-blue-100 cursor-pointer ${selected === row.fai ? 'ring-1 ring-blue-400' : ''}`}>
                      <td className={`px-2 py-1 font-mono font-semibold text-blue-700 whitespace-nowrap text-[10px] ${row.first.sub_type === 'gdt' ? 'pl-6 font-normal text-gray-600' : ''}`}>
                        {hasChildren && !showSub && (
                          <button onClick={(e) => { e.stopPropagation(); toggleParent(row.fai); }}
                            className="mr-1 text-gray-400 hover:text-gray-700 text-xs">
                            {isExpanded ? '▼' : '▶'}
                          </button>
                        )}
                        {row.fai}
                      </td>
                      <td className="px-2 py-1 text-[9px]">
                        <div className="font-semibold text-gray-800">{row.first?.desc || ''}</div>
                        {row.first?.type && <div className="text-[8px] text-gray-600">Type: {row.first.type}</div>}
                      </td>
                      <td className="px-2 py-1 text-[9px] text-gray-600 font-mono whitespace-nowrap">{formatTolerance(row.first)}</td>
                      {Object.entries(cavityIndexMap).map(([idx, { cavA, cavB, cavC }]) => {
                        const cellA = cavA ? row.cells?.[cavA.id] : null;
                        return (
                          <td key={`a-${idx}`} className={`px-1 py-1 text-center border-l ${cellA ? STATUS_STYLE[cellA.status]?.cell : 'bg-gray-50'}`}>
                            {cellA ? (
                              <div className="flex flex-col items-center gap-px py-0.5 text-[8px]">
                                <span className={`text-[9px] font-bold px-1 py-0.5 rounded ${STATUS_STYLE[cellA.status]?.chip}`}>
                                  {cellA.status}
                                </span>
                                {cellA.item && (
                                  <>
                                    <div>μ: {fmtNum(cellA.item.mean, 4)}</div>
                                    <div>Cp: {fmtCpk(bestCp(cellA.item))}</div>
                                    <div className={cellA.item.oot > 0 ? 'font-bold' : ''}>
                                      Cpk: {fmtCpk(bestCpk(cellA.item))} {cellA.item.oot > 0 && '!'}
                                    </div>
                                    {cellA.item.yield_file != null && <div>{(cellA.item.yield_file * 100).toFixed(1)}%</div>}
                                  </>
                                )}
                              </div>
                            ) : (
                              <span className="text-gray-300">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>

                    {/* Vendor B Row */}
                    <tr onClick={() => setSelected(row.fai)} className={`border-b bg-red-50 hover:bg-red-100 cursor-pointer ${selected === row.fai ? 'ring-1 ring-blue-400' : ''}`}>
                      <td colSpan={3}></td>
                      {Object.entries(cavityIndexMap).map(([idx, { cavA, cavB, cavC }]) => {
                        const cellB = cavB ? row.cells?.[cavB.id] : null;
                        return (
                          <td key={`b-${idx}`} className={`px-1 py-1 text-center border-l ${cellB ? STATUS_STYLE[cellB.status]?.cell : 'bg-gray-50'}`}>
                            {cellB ? (
                              <div className="flex flex-col items-center gap-px py-0.5 text-[8px]">
                                <span className={`text-[9px] font-bold px-1 py-0.5 rounded ${STATUS_STYLE[cellB.status]?.chip}`}>
                                  {cellB.status}
                                </span>
                                {cellB.item && (
                                  <>
                                    <div>μ: {fmtNum(cellB.item.mean, 4)}</div>
                                    <div>Cp: {fmtCpk(bestCp(cellB.item))}</div>
                                    <div className={cellB.item.oot > 0 ? 'font-bold' : ''}>
                                      Cpk: {fmtCpk(bestCpk(cellB.item))} {cellB.item.oot > 0 && '!'}
                                    </div>
                                    {cellB.item.yield_file != null && <div>{(cellB.item.yield_file * 100).toFixed(1)}%</div>}
                                  </>
                                )}
                              </div>
                            ) : (
                              <span className="text-gray-300">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>

                    {/* Vendor C Row */}
                    {cavsC.length > 0 && (
                    <tr onClick={() => setSelected(row.fai)} className={`border-b bg-green-50 hover:bg-green-100 cursor-pointer ${selected === row.fai ? 'ring-1 ring-blue-400' : ''}`}>
                      <td colSpan={3}></td>
                      {Object.entries(cavityIndexMap).map(([idx, { cavA, cavB, cavC }]) => {
                        const cellC = cavC ? row.cells?.[cavC.id] : null;
                        return (
                          <td key={`c-${idx}`} className={`px-1 py-1 text-center border-l ${cellC ? STATUS_STYLE[cellC.status]?.cell : 'bg-gray-50'}`}>
                            {cellC ? (
                              <div className="flex flex-col items-center gap-px py-0.5 text-[8px]">
                                <span className={`text-[9px] font-bold px-1 py-0.5 rounded ${STATUS_STYLE[cellC.status]?.chip}`}>
                                  {cellC.status}
                                </span>
                                {cellC.item && (
                                  <>
                                    <div>μ: {fmtNum(cellC.item.mean, 4)}</div>
                                    <div>Cp: {fmtCpk(bestCp(cellC.item))}</div>
                                    <div className={cellC.item.oot > 0 ? 'font-bold' : ''}>
                                      Cpk: {fmtCpk(bestCpk(cellC.item))} {cellC.item.oot > 0 && '!'}
                                    </div>
                                    {cellC.item.yield_file != null && <div>{(cellC.item.yield_file * 100).toFixed(1)}%</div>}
                                  </>
                                )}
                              </div>
                            ) : (
                              <span className="text-gray-300">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      </div>

      {/* Resize handle */}
      <div ref={resizeRef} onMouseDown={handleMouseDown}
        className={`w-1 bg-gray-300 hover:bg-blue-500 cursor-col-resize transition-colors ${isResizing ? 'bg-blue-500' : ''}`}
        style={{ userSelect: 'none' }} />

      {/* Right: chart panel */}
      <div style={{ width: `${chartPanelWidth}px` }} className="shrink-0 bg-white border-l flex flex-col overflow-y-auto">
        <div className="p-2 border-b">
          <div className="flex gap-1 flex-wrap mb-2">
            {COMPARE_CHART_TYPES.map(t => (
              <button key={t.id} onClick={() => setChartType(t.id)}
                className={`px-2 py-1 rounded text-xs border font-medium ${chartType === t.id ? 'bg-gray-800 text-white border-gray-800' : 'bg-white text-gray-600 border-gray-300'}`}>
                {t.label}
              </button>
            ))}
          </div>
          <div className="flex gap-3 text-[10px] flex-wrap">
            {cavsA.length > 0 && (<span className="flex items-center gap-1"><span className="w-3 h-3 rounded-full bg-blue-600 inline-block"/>{vendors.A.name}</span>)}
            {cavsB.length > 0 && (<span className="flex items-center gap-1"><span className="w-3 h-3 rounded-full bg-red-600 inline-block"/>{vendors.B.name}</span>)}
            {cavsC.length > 0 && (<span className="flex items-center gap-1"><span className="w-3 h-3 rounded-full bg-green-600 inline-block"/>{vendors.C.name}</span>)}
          </div>
        </div>

        <div className="p-2 flex-1 flex flex-col">
          {figure ? (
            <PlotlyChart figure={figure} height={500} />
          ) : (
            <div className="h-full flex items-center justify-center text-gray-400 text-sm text-center px-4">
              {selectedRow ? 'Không có dữ liệu để hiển thị' : 'Click vào CPK# row để xem chart'}
            </div>
          )}
        </div>

        {selectedRow && (
          <div className="p-3 border-t text-xs bg-gray-50">
            <div className="font-semibold text-gray-800">{selectedRow.fai} <span className="font-normal text-gray-600">{selectedRow.first?.desc}</span></div>
            <div className="text-gray-500 mt-1">{selectedRow.first?.type} · {formatTolerance(selectedRow.first)}</div>
          </div>
        )}
      </div>
    </div>
  );
}
