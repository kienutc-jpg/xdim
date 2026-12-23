import React, { useCallback, useMemo, useRef, useState } from 'react';
import PlotlyChart, { CHART_TYPES, buildFigure } from './review/ReviewChart.jsx';
import FileUploadButton from './FileUploadButton.jsx';
import {
  CAV_COLORS, DEFAULTS, STATUS_STYLE, bestCp, bestCpk, buildCavities, computeView, cpkMismatch,
  describeError, fmtCpk, fmtNum, specText, zoneCount,
} from './review/logic.js';

const MODE_INFO = {
  FAI: {
    title: 'FAI Review',
    openLabel: 'Open FAI Excel',
    hint: 'Select supplier\'s "FAI Data Sheet" file (each sheet = 1 cavity).',
    statuses: ['NG', 'ALARM', 'OK', 'NA'],
    defaultShow: { NG: true, ALARM: true, OK: false, NA: true },
    defaultChart: 'box',
  },
  CPK: {
    title: 'CPK Review',
    openLabel: 'Open CPK Excel',
    hint: 'Select supplier\'s "Enhanced Cpk Data Sheet" file (each sheet = 1 cavity).',
    statuses: ['NG', 'OK', 'NA'],
    defaultShow: { NG: true, ALARM: false, OK: false, NA: false },
    defaultChart: 'dist',
  },
};

const STATUS_LABEL = { NG: 'NG', ALARM: 'ALARM', OK: 'OK', NA: 'N/A' };

function Badge({ status, children, className = '' }) {
  return (
    <span className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-semibold ${STATUS_STYLE[status].chip} ${className}`}>
      {children ?? STATUS_LABEL[status]}
    </span>
  );
}

function numberInput(raw, setRaw, fallback, min, max) {
  const n = Number(raw);
  const value = raw !== '' && Number.isFinite(n) && n >= min && n <= max ? n : fallback;
  return [value, (e) => setRaw(e.target.value)];
}

function ExcelReview({ mode, client, backendReady, backend }) {
  const info = MODE_INFO[mode];
  const [files, setFiles] = useState(null);
  const [fileErrors, setFileErrors] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);

  const [alarmRaw, setAlarmRaw] = useState(String(DEFAULTS.alarmPct));
  const [cpkRaw, setCpkRaw] = useState(String(DEFAULTS.cpkMin));
  const [alarmPct, onAlarm] = numberInput(alarmRaw, setAlarmRaw, DEFAULTS.alarmPct, 1, 99);
  const [cpkMin, onCpk] = numberInput(cpkRaw, setCpkRaw, DEFAULTS.cpkMin, 0.1, 10);

  const [show, setShow] = useState(info.defaultShow);
  const [showSub, setShowSub] = useState(false);
  const [expandedParents, setExpandedParents] = useState(() => new Set());
  const [search, setSearch] = useState('');
  const [cavFilter, setCavFilter] = useState(null);
  const [selected, setSelected] = useState(null);
  const [chartType, setChartType] = useState(info.defaultChart);
  const [hiddenCavs, setHiddenCavs] = useState(() => new Set());
  const [fitData, setFitData] = useState(false);
  const chartRef = useRef(null);

  const opts = useMemo(() => ({ alarmPct, cpkMin }), [alarmPct, cpkMin]);
  const cavs = useMemo(() => (files ? buildCavities(files) : []), [files]);
  const view = useMemo(() => (files ? computeView(cavs, mode, opts, { showSub: true }) : null), [files, cavs, mode, opts]);

  // Map GD&T sub-rows to parent FAI# (independent dimensions not nested)
  const subRowParent = useMemo(() => {
    if (!view) return {};
    const map = {};
    view.rows.forEach((r) => {
      if (r.first.sub_type === 'gdt') {
        const base = r.fai.replace(/[._].*$/, '');
        if (base && base !== r.fai) {
          map[r.fai] = base;
        }
      }
    });
    return map;
  }, [view]);

  // Set of parent FAI# that have at least one sub-row
  const parentMap = useMemo(() => {
    const parents = new Set(Object.values(subRowParent));
    return parents;
  }, [subRowParent]);

  const toggleParent = useCallback((fai) => {
    setExpandedParents((prev) => {
      const next = new Set(prev);
      if (next.has(fai)) next.delete(fai); else next.add(fai);
      return next;
    });
  }, []);

  const searchRows = useMemo(() => {
    if (!view) return [];
    const q = search.trim().toLowerCase();
    if (!q) return view.rows;
    return view.rows.filter((r) => [r.fai, r.first.desc, r.first.loc, r.first.spc].some((v) => String(v ?? '').toLowerCase().includes(q)));
  }, [view, search]);

  const visibleRows = useMemo(() => searchRows.filter((r) => {
    if (cavFilter) return show[r.cells[cavFilter]?.status ?? 'NA'];
    return show[r.worst];
  }), [searchRows, cavFilter, show]);

  // Table rows: GD&T subs hidden unless parent is expanded (or showSub = expand all)
  const tableRows = useMemo(() => {
    if (showSub) return visibleRows;
    return visibleRows.filter((r) => {
      // Show main entries and independent dimensions
      if (r.first.sub_type !== 'gdt') return true;
      // For GD&T subs, only show if parent is expanded
      const parent = subRowParent[r.fai];
      return parent ? expandedParents.has(parent) : false;
    });
  }, [visibleRows, showSub, expandedParents, subRowParent]);

  const selectedRow = useMemo(() => view?.rows.find((r) => r.fai === selected) ?? null, [view, selected]);
  const chartDef = CHART_TYPES.find((t) => t.id === chartType) ?? CHART_TYPES[0];

  // Compute display summary based on tableRows (respects showSub checkbox)
  const displaySummary = useMemo(() => {
    const summary = {};
    cavs.forEach((c) => { summary[c.id] = { NG: 0, ALARM: 0, OK: 0, NA: 0, total: 0 }; });
    const overall = { NG: 0, ALARM: 0, OK: 0, NA: 0, total: 0 };
    tableRows.forEach((row) => {
      cavs.forEach((c) => {
        const cell = row.cells[c.id];
        if (!cell) return;
        const st = cell.status ?? 'NA';
        summary[c.id][st] += 1;
        summary[c.id].total += 1;
      });
      overall[row.worst] += 1;
      overall.total += 1;
    });
    return { summary, overall };
  }, [tableRows, cavs]);

  const figure = useMemo(() => {
    if (!view) return null;
    const visibleIds = new Set(cavs.filter((c) => !hiddenCavs.has(c.id)).map((c) => c.id));
    const entries = selectedRow
      ? cavs.flatMap((c, i) => {
        const cell = selectedRow.cells[c.id];
        if (!cell || !visibleIds.has(c.id)) return [];
        return [{ cav: c, item: cell.item, status: cell.status, color: CAV_COLORS[i % CAV_COLORS.length] }];
      })
      : [];
    if (chartDef.scope === 'row' && !selectedRow) return null;
    return buildFigure(chartType, {
      row: selectedRow, entries, rows: searchRows, cavs, visible: visibleIds, alarmPct, cpkMin, fitData, mode,
    });
  }, [view, cavs, hiddenCavs, selectedRow, chartType, chartDef, searchRows, alarmPct, cpkMin, fitData]);

  const flash = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  }, []);

  const handleOpen = async (uploadedFiles) => {
    try {
      if (!uploadedFiles || uploadedFiles.length === 0) return;
      setLoading(true);
      setError(null);

      const formData = new FormData();
      uploadedFiles.forEach(file => formData.append('files', file));

      const res = await client.post('/api/upload-excel', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });

      const errs = [...(res.data.errors || [])];
      const good = [];
      res.data.files.forEach((f) => {
        if (f.kind !== mode && f.kind !== 'MIXED') {
          errs.push({ file: f.file, error: `Đây là file ${f.kind}, hãy mở ở tab ${f.kind === 'CPK' ? 'CPK' : 'FAI'} Review.` });
        } else good.push(f);
      });
      setFileErrors(errs);
      if (!good.length) {
        setError(errs.map((e) => `${e.file}: ${e.error}`).join('\n'));
        return;
      }
      setFiles(good);
      setSelected(null);
      setCavFilter(null);
      setHiddenCavs(new Set());
      setExpandedParents(new Set());
    } catch (err) {
      setError(describeError(err, 'Failed to read Excel file.'));
    } finally {
      setLoading(false);
    }
  };

  const exportPng = async () => {
    try {
      const url = await chartRef.current.toPng();
      // For web app, we can use browser's download
      const link = document.createElement('a');
      link.href = url;
      link.download = `${mode}_${chartType}_${selectedRow?.fai ?? 'overview'}.png`.replace(/[^\w.-]+/g, '_');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      flash('Downloaded chart image');
    } catch (err) {
      setError(`Failed to export image: ${err.message || err}`);
    }
  };

  const toggle = (set, setter, key) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key); else next.add(key);
    setter(next);
  };

  const meta = files?.[0]?.meta ?? {};
  const chartTypes = CHART_TYPES.filter((t) => !t.cpkOnly || mode === 'CPK');

  if (!view) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-gray-500 gap-3 bg-gray-100">
        <p className="text-xl font-semibold text-gray-700">{info.title}</p>
        <p className="text-sm max-w-md text-center">{info.hint}</p>
        <FileUploadButton
          label={loading ? 'Reading file...' : info.openLabel}
          accept=".xlsx,.xlsm"
          multiple={true}
          onUpload={handleOpen}
          disabled={!backendReady || loading}
          variant="primary"
        />
        {!backendReady && (
          <p className="text-sm text-red-600 whitespace-pre-wrap max-w-md text-center">{backend.error || 'Starting backend...'}</p>
        )}
        {error && <p className="text-sm text-red-600 whitespace-pre-wrap max-w-lg text-center">{error}</p>}
      </div>
    );
  }

  const cardClass = (active) => `text-left rounded-lg border bg-white p-2.5 min-w-[150px] transition-shadow hover:shadow ${active ? 'ring-2 ring-blue-500 border-blue-500' : 'border-gray-200'}`;

  const verdict = (s) => (s.NG > 0 ? 'NG' : s.ALARM > 0 ? 'ALARM' : 'OK');

  const SummaryBar = ({ s }) => (
    <div className="flex h-1.5 rounded overflow-hidden bg-gray-200 mt-2">
      {info.statuses.map((st) => (s[st] ? <div key={st} className={STATUS_STYLE[st].bar} style={{ width: `${(s[st] / s.total) * 100}%` }} /> : null))}
    </div>
  );

  const Counts = ({ s }) => (
    <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] mt-1">
      {info.statuses.filter((st) => st !== 'NA' || s.NA > 0).map((st) => (
        <span key={st} className={`${s[st] ? STATUS_STYLE[st].soft.split(' ')[1] : 'text-gray-300'} font-medium`}>{STATUS_LABEL[st]} {s[st]}</span>
      ))}
    </div>
  );

  const renderCell = (cell) => {
    if (!cell) return <td className="px-1 py-1 text-center text-gray-300 border-b border-gray-100">—</td>;
    const { item, status } = cell;

    let content;
    if (mode === 'CPK') {
      const cp = bestCp(item);
      const cpk = bestCpk(item);
      const cpkNg = cpk !== null && cpk < 1.33;
      const yld = item.yield_file ?? null;
      const yldOk = yld !== null && yld >= 0.995;
      content = (
        <div className="flex flex-col items-center leading-tight gap-px">
          <span className="font-bold text-gray-900 text-[12px]">{fmtNum(item.mean, 4)}</span>
          <span className="text-blue-600 text-[10px]">{cp !== null ? `Cp ${fmtCpk(cp)}` : <span className="text-gray-300">Cp —</span>}</span>
          <span className={`text-[10px] font-semibold ${cpkNg && !yldOk ? 'text-red-600' : 'text-emerald-600'}`}>
            Cpk {fmtCpk(cpk)}{item.oot ? '!' : ''}
          </span>
          {yld !== null && (
            <span className={`text-[10px] ${yldOk ? 'text-emerald-600' : 'text-amber-600'}`}>
              {(yld * 100).toFixed(2)}%
            </span>
          )}
        </div>
      );
    } else if (item.values && item.values.length > 0) {
      const vals = item.values;
      if (vals.length <= 5) {
        content = (
          <div className="flex flex-col items-center leading-tight">
            {vals.map((v, i) => {
              const isOot = v !== null && (
                (item.usl !== null && v > item.usl + 1e-12) ||
                (item.lsl !== null && v < item.lsl - 1e-12)
              );
              return <span key={i} className={isOot ? 'text-red-700 font-bold' : 'text-green-700'}>{fmtNum(v)}</span>;
            })}
          </div>
        );
      } else {
        content = `${fmtNum(item.min)}~${fmtNum(item.max)}`;
      }
    } else {
      content = item.oot ? 'OOT' : '—';
    }

    return (
      <td className={`px-1 py-1 text-center font-mono text-[11px] border-b border-gray-100 ${STATUS_STYLE[status].cell} ${status === 'NG' ? 'font-bold' : ''}`}
        title={`${STATUS_LABEL[status]} · n=${item.n} · max ${fmtNum(item.max)} · min ${fmtNum(item.min)}${item.oot ? ` · ${item.oot} out-of-spec samples` : ''}`}>
        {content}
      </td>
    );
  };

  return (
    <div className="h-full flex bg-gray-100 overflow-hidden text-sm">
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Header / toolbar */}
        <div className="bg-white border-b px-4 py-2 space-y-2">
          <div className="flex items-center gap-3 flex-wrap">
            <FileUploadButton
              label={loading ? 'Reading...' : info.openLabel}
              accept=".xlsx,.xlsm"
              multiple={true}
              onUpload={handleOpen}
              disabled={!backendReady || loading}
              variant="primary"
            />
            <div className="text-xs text-gray-600 leading-tight">
              <span className="font-semibold text-gray-800">{meta.part_number}</span> {meta.part_description}
              {meta.revision ? ` · Rev ${meta.revision}` : ''}
              <br />
              {meta.supplier} {meta.tool ? `· ${meta.tool}` : ''} {meta.date ? `· ${meta.date}` : ''}
              <span className="text-gray-400"> · {files.map((f) => f.file).join(', ').slice(0, 80)}</span>
            </div>
            <div className="ml-auto flex items-center gap-4 text-xs">
              {mode === 'FAI' ? (
                <label className="flex items-center gap-1">Alarm when &gt;
                  <input type="number" min="1" max="99" value={alarmRaw} onChange={onAlarm} className="w-14 border rounded px-1 py-0.5" />% tolerance
                </label>
              ) : (
                <label className="flex items-center gap-1">NG when Cpk &lt;
                  <input type="number" step="0.01" min="0.1" max="10" value={cpkRaw} onChange={onCpk} className="w-16 border rounded px-1 py-0.5" />
                </label>
              )}
              <label className="flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={showSub} onChange={(e) => setShowSub(e.target.checked)} /> Expand all sub-rows
              </label>
            </div>
          </div>

          {(error || fileErrors.length > 0) && (
            <div className="p-2 bg-red-50 border border-red-200 rounded text-xs text-red-700 flex justify-between gap-2">
              <span className="whitespace-pre-wrap">{error || fileErrors.map((e) => `${e.file}: ${e.error}`).join('\n')}</span>
              <button onClick={() => { setError(null); setFileErrors([]); }} className="font-bold text-red-400 hover:text-red-600">×</button>
            </div>
          )}

          {/* Cavity summary cards */}
          <div className="flex gap-2 overflow-x-auto pb-1">
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-2.5 min-w-[130px]">
              <div className="text-xs text-gray-500">Total ({displaySummary.overall.total} FAI)</div>
              <Counts s={displaySummary.overall} />
              <SummaryBar s={{ ...displaySummary.overall }} />
            </div>
            {cavs.map((c, i) => {
              const s = displaySummary.summary[c.id];
              const v = verdict(s);
              return (
                <button key={c.id} onClick={() => setCavFilter(cavFilter === c.id ? null : c.id)} className={cardClass(cavFilter === c.id)}
                  title="Click to view only this cavity">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-gray-800 flex items-center gap-1">
                      <span className="inline-block w-2 h-2 rounded-full" style={{ background: CAV_COLORS[i % CAV_COLORS.length] }} />{c.label}
                    </span>
                    <Badge status={v}>{v === 'OK' ? 'OK' : STATUS_LABEL[v]}</Badge>
                  </div>
                  <Counts s={s} />
                  <SummaryBar s={s} />
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-3 flex-wrap text-xs">
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find FAI#, description, location…"
              className="border rounded px-2 py-1 w-56" />
            <div className="flex gap-1">
              {info.statuses.map((st) => (
                <button key={st} onClick={() => setShow({ ...show, [st]: !show[st] })}
                  className={`px-2 py-1 rounded border font-medium ${show[st] ? `${STATUS_STYLE[st].chip} border-transparent` : 'bg-white text-gray-500 border-gray-300'}`}>
                  {STATUS_LABEL[st]}
                </button>
              ))}
            </div>
            <span className="text-gray-500">{tableRows.length}/{view.rows.length} rows{cavFilter ? ` · only ${cavs.find((c) => c.id === cavFilter)?.label}` : ''}</span>
            {mode === 'CPK' && <span className="text-gray-400">Number = Mean / Cp / Cpk · "!" = out-of-spec samples</span>}
            {mode === 'FAI' && <span className="text-gray-400">Number = measured value · red = out-of-spec</span>}
          </div>
        </div>

        {/* Matrix */}
        <div className="flex-1 overflow-auto bg-white">
          <table className="w-full border-separate border-spacing-0 text-xs">
            <thead className="sticky top-0 z-10 bg-gray-100">
              <tr>
                <th className="px-2 py-1.5 text-left border-b font-semibold">FAI#</th>
                <th className="px-2 py-1.5 text-left border-b font-semibold">Description</th>
                <th className="px-2 py-1.5 text-left border-b font-semibold">Spec</th>
                {cavs.map((c, i) => (
                  <th key={c.id} className="px-1 py-1.5 border-b font-semibold min-w-[56px]">
                    <span className="inline-block w-2 h-2 rounded-full mr-1" style={{ background: CAV_COLORS[i % CAV_COLORS.length] }} />{c.label}
                  </th>
                ))}
                <th className="px-2 py-1.5 border-b font-semibold">Result</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((r) => {
                const hasChildren = parentMap.has(r.fai);
                const isExpanded = expandedParents.has(r.fai);
                return (
                  <tr key={r.fai} onClick={() => setSelected(r.fai)}
                    className={`cursor-pointer hover:bg-blue-50 ${selected === r.fai ? 'bg-blue-100' : ''}`}>
                    <td className={`px-2 py-1 font-semibold border-b border-gray-100 whitespace-nowrap ${r.first.sub_type === 'gdt' ? 'pl-6 font-normal text-gray-600' : ''}`}>
                      {hasChildren && !showSub && (
                        <button onClick={(e) => { e.stopPropagation(); toggleParent(r.fai); }}
                          className="mr-1 text-gray-400 hover:text-gray-700 text-xs">
                          {isExpanded ? '▼' : '▶'}
                        </button>
                      )}
                      {r.fai}
                    </td>
                    <td className="px-2 py-1 border-b border-gray-100 text-gray-600 max-w-[200px] truncate" title={`${r.first.desc} ${r.first.loc}`}>
                      {r.first.desc}{r.first.loc ? <span className="text-gray-400"> · {r.first.loc}</span> : null}
                    </td>
                    <td className="px-2 py-1 border-b border-gray-100 font-mono whitespace-nowrap text-gray-600">{specText(r.first)}</td>
                    {cavs.map((c) => <React.Fragment key={c.id}>{renderCell(r.cells[c.id])}</React.Fragment>)}
                    <td className="px-2 py-1 border-b border-gray-100 text-center"><Badge status={r.worst} /></td>
                  </tr>
                );
              })}
              {!tableRows.length && (
                <tr><td colSpan={4 + cavs.length} className="p-8 text-center text-gray-400">No rows match the filter.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Detail + chart panel */}
      <div className="w-[520px] shrink-0 bg-white border-l flex flex-col overflow-y-auto">
        <div className="p-3 border-b">
          <div className="flex flex-wrap gap-1 mb-2">
            {chartTypes.map((t) => (
              <button key={t.id} onClick={() => setChartType(t.id)}
                className={`px-2 py-1 rounded border text-xs ${chartType === t.id ? 'bg-gray-800 text-white' : 'bg-white text-gray-600'}`}>
                {t.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1 items-center text-xs">
            <button
              onClick={() => setHiddenCavs(hiddenCavs.size === 0 ? new Set(cavs.map(c => c.id)) : new Set())}
              className="px-2 py-0.5 rounded-full border border-gray-400 text-gray-600 hover:bg-gray-100 font-medium">
              {hiddenCavs.size === 0 ? 'Hide All' : 'Show All'}
            </button>
            {cavs.map((c, i) => (
              <button key={c.id} onClick={() => toggle(hiddenCavs, setHiddenCavs, c.id)}
                className={`px-2 py-0.5 rounded-full border flex items-center gap-1 ${hiddenCavs.has(c.id) ? 'text-gray-400 border-gray-200' : 'border-gray-400 text-gray-800'}`}>
                <span className="inline-block w-2 h-2 rounded-full" style={{ background: hiddenCavs.has(c.id) ? '#d1d5db' : CAV_COLORS[i % CAV_COLORS.length] }} />{c.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-2">
          {figure ? (
            <PlotlyChart ref={chartRef} figure={figure} height={400} />
          ) : (
            <div className="h-[400px] flex items-center justify-center text-gray-400 text-center px-6">
              {chartDef.scope === 'row' ? 'Click a FAI row in the table to view chart.' : 'No data to display.'}
            </div>
          )}
          <div className="flex items-center gap-3 px-1 text-xs">
            <button onClick={exportPng} disabled={!figure} className="px-3 py-1 border rounded hover:bg-gray-50 disabled:opacity-40">Export PNG</button>
            {chartDef.scope === 'row' && (
              <label className="flex items-center gap-1 cursor-pointer text-gray-600">
                <input type="checkbox" checked={fitData} onChange={(e) => setFitData(e.target.checked)} /> Zoom to data
              </label>
            )}
          </div>
          {toast && <div className="mt-2 mx-1 p-2 bg-green-50 border border-green-200 rounded text-xs text-green-800 break-all">{toast}</div>}
        </div>

        {selectedRow && (
          <div className="p-3 border-t">
            <div className="font-semibold text-gray-800">{selectedRow.fai} <span className="font-normal text-gray-600">{selectedRow.first.desc}</span></div>
            <div className="text-xs text-gray-500 mb-2">
              {selectedRow.first.type} · {specText(selectedRow.first)} · USL {fmtNum(selectedRow.first.usl)} / LSL {fmtNum(selectedRow.first.lsl)}
              {selectedRow.first.loc ? ` · location ${selectedRow.first.loc}` : ''}{selectedRow.first.notes ? ` · ${selectedRow.first.notes}` : ''}
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-gray-500 border-b">
                  <th className="py-1">Cavity</th><th>n</th><th>Mean</th><th>Min</th><th>Max</th>
                  <th title="% worst tolerance">%tol</th>
                  <th title={`Number of samples in ${alarmPct}–100% tolerance range`}>zone {alarmPct}+</th>
                  <th title="Number of out-of-spec samples">OOT</th>
                  {mode === 'CPK' && <th>Cp</th>}
                  {mode === 'CPK' && <th>Cpk</th>}
                  <th />
                </tr>
              </thead>
              <tbody>
                {cavs.map((c) => {
                  const cell = selectedRow.cells[c.id];
                  if (!cell) return <tr key={c.id} className="text-gray-300"><td className="py-1">{c.label}</td><td colSpan={9}>no data</td></tr>;
                  const it = cell.item;
                  return (
                    <tr key={c.id} className="border-b border-gray-100">
                      <td className="py-1 font-medium">{c.label}</td>
                      <td>{it.n}</td>
                      <td className="font-mono">{fmtNum(it.mean)}</td>
                      <td className="font-mono">{fmtNum(it.min)}</td>
                      <td className="font-mono">{fmtNum(it.max)}</td>
                      <td className="font-mono">{it.max_ratio === null ? '—' : `${Math.round(it.max_ratio * 100)}%`}</td>
                      <td className="font-mono">{zoneCount(it, alarmPct)}</td>
                      <td className={`font-mono ${it.oot ? 'text-red-600 font-bold' : ''}`}>{it.oot}</td>
                      {mode === 'CPK' && (
                        <td className="font-mono">{fmtCpk(bestCp(it))}</td>
                      )}
                      {mode === 'CPK' && (
                        <td className="font-mono" title={cpkMismatch(it) ? `Cpk trong file: ${it.cpk_file}, tính lại: ${it.cpk}` : ''}>
                          {fmtCpk(bestCpk(it))}{cpkMismatch(it) ? ' ⚠' : ''}
                        </td>
                      )}
                      <td><Badge status={cell.status} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default ExcelReview;
