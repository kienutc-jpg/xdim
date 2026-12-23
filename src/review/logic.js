export function describeError(err, fallback) {
  if (err?.response?.data?.error) return err.response.data.error;
  if (err?.code === 'ECONNABORTED') return 'Quá thời gian xử lý (file quá lớn hoặc backend treo).';
  if (err?.code === 'ERR_NETWORK') return 'Không kết nối được backend. Thử khởi động lại app.';
  if (err?.response?.status === 401) return 'Backend từ chối yêu cầu (token không hợp lệ).';
  const detail = err?.message || err?.code || String(err);
  return `${fallback} [${detail}]`;
}

export const DEFAULTS = { alarmPct: 65, cpkMin: 1.33 };

export const STATUS_ORDER = { NG: 3, ALARM: 2, OK: 1, NA: 0 };

// Full class strings so Tailwind keeps them.
export const STATUS_STYLE = {
  NG: { cell: 'bg-red-100 text-red-800', chip: 'bg-red-600 text-white', soft: 'bg-red-50 text-red-700 border-red-300', bar: 'bg-red-500', hex: '#dc2626' },
  ALARM: { cell: 'bg-amber-100 text-amber-800', chip: 'bg-amber-500 text-white', soft: 'bg-amber-50 text-amber-700 border-amber-300', bar: 'bg-amber-400', hex: '#f59e0b' },
  OK: { cell: 'bg-green-50 text-green-800', chip: 'bg-green-600 text-white', soft: 'bg-green-50 text-green-700 border-green-300', bar: 'bg-green-500', hex: '#16a34a' },
  NA: { cell: 'bg-gray-50 text-gray-400', chip: 'bg-gray-500 text-white', soft: 'bg-gray-50 text-gray-500 border-gray-300', bar: 'bg-gray-300', hex: '#9ca3af' },
};

export const CAV_COLORS = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#ca8a04', '#db2777', '#4b5563', '#65a30d', '#7c3aed', '#0d9488'];

export function bestCpk(item) {
  return item.cpk_file ?? item.cpk ?? null;
}

export function bestCp(item) {
  return item.cp_file ?? item.cp ?? null;
}

// FAI mode: NG = any sample outside spec, ALARM = within spec but last sample in alarm zone
export const YIELD_MIN = 0.995;

// (100 - alarmPct)% of the tolerance band.  CPK mode: NG = Cpk < cpkMin or any
// sample outside spec, otherwise OK. Yield >= 99.5% overrides NG from Cpk alone.
export function itemStatus(item, mode, { alarmPct, cpkMin }) {
  if (!item || !item.n) return 'NA';
  if (!item.has_spec) return 'NA';
  if (mode === 'CPK') {
    if (item.oot > 0) return 'NG';
    const y = item.yield_file ?? null;
    if (y !== null && y >= YIELD_MIN) return 'OK';  // yield passes → OK regardless of Cpk
    const c = bestCpk(item);
    if (c !== null && c < cpkMin) return 'NG';
    return 'OK';
  }
  // FAI: NG if any sample outside spec
  if (item.oot > 0) return 'NG';
  // Check last sample for alarm zone
  const vals = item.values;
  const ratios = item.ratios;
  const lastVal = vals?.[vals.length - 1];
  if (lastVal !== null && lastVal !== undefined) {
    const lastRatio = ratios?.[ratios.length - 1];
    if (lastRatio !== null && lastRatio !== undefined && lastRatio > alarmPct / 100) return 'ALARM';
  }
  return 'OK';
}

export function zoneCount(item, alarmPct) {
  if (!item?.ratios) return 0;
  const p = alarmPct / 100;
  return item.ratios.filter((r) => r !== null && r > p && r <= 1).length;
}

export function cpkMismatch(item) {
  if (item.cpk == null || item.cpk_file == null) return false;
  const d = Math.abs(item.cpk - item.cpk_file);
  return d > 0.05 && d > 0.05 * Math.abs(item.cpk_file);
}

function shortFile(name) {
  const base = name.replace(/\.(xlsm|xlsx)$/i, '');
  return base.length > 22 ? `${base.slice(0, 22)}…` : base;
}

export function buildCavities(files) {
  const cavs = [];
  files.forEach((f, fi) => {
    f.cavities.forEach((c) => {
      cavs.push({
        id: `${fi}:${c.sheet}`,
        sheet: c.sheet,
        file: f.file,
        kind: c.kind,
        meta: c.meta,
        items: c.items,  // Keep all items, even n=0 (parent items for GD&T)
      });
    });
  });
  const seen = {};
  cavs.forEach((c) => { seen[c.sheet] = (seen[c.sheet] || 0) + 1; });
  cavs.forEach((c) => { c.label = seen[c.sheet] > 1 ? `${c.sheet} · ${shortFile(c.file)}` : c.sheet; });
  return cavs;
}

/**
 * rows: one per FAI#, in sheet order, each with a cell per cavity.
 * summary: per-cavity counts over the same rows (a cavity missing a FAI that
 * another cavity has counts as NA).
 */
export function computeView(cavs, mode, opts, { showSub = true } = {}) {
  const map = new Map();
  cavs.forEach((c) => {
    if (!c.items || c.items.length === 0) return;

    c.items.forEach((it) => {
      // Filter GD&T sub-measurements unless showSub is true
      if (!showSub && it.sub_type === 'gdt') return;
      // Normalize FAI to string and remove "FAI " prefix for consistent matching across vendors
      let faiKey = String(it.fai).trim();
      // Remove "FAI " prefix if present (for Vendor B compatibility)
      if (faiKey.startsWith('FAI ')) {
        faiKey = faiKey.substring(4).trim();
      }
      let row = map.get(faiKey);
      if (!row) {
        row = { fai: it.fai, first: it, cells: {}, worst: 'NA' };
        map.set(faiKey, row);
      }
      row.cells[c.id] = { item: it, status: itemStatus(it, mode, opts) };
    });
  });
  const rows = [...map.values()];

  const summary = {};
  cavs.forEach((c) => { summary[c.id] = { NG: 0, ALARM: 0, OK: 0, NA: 0, total: 0 }; });
  const overall = { NG: 0, ALARM: 0, OK: 0, NA: 0, total: 0 };
  rows.forEach((row) => {
    cavs.forEach((c) => {
      const cell = row.cells[c.id];
      if (!cell) return;  // Skip if cavity doesn't have this FAI
      const st = cell.status ?? 'NA';
      summary[c.id][st] += 1;
      summary[c.id].total += 1;
      if (STATUS_ORDER[st] > STATUS_ORDER[row.worst]) row.worst = st;
    });
    overall[row.worst] += 1;
    overall.total += 1;
  });
  return { rows, summary, overall };
}

export function limitLines(item, alarmPct) {
  const p = alarmPct / 100;
  const lines = [];
  if (item.usl != null) lines.push({ v: item.usl, name: 'USL', color: '#dc2626', dash: 'solid' });
  if (item.lsl != null) lines.push({ v: item.lsl, name: 'LSL', color: '#dc2626', dash: 'solid' });
  if (item.nominal != null) lines.push({ v: item.nominal, name: 'Nom', color: '#6b7280', dash: 'dot' });
  if (item.ref != null && p < 1) {
    const gdt = (item.type || '').toLowerCase() === 'gd&t';
    if (item.tol_plus) lines.push({ v: item.ref + p * item.tol_plus, name: `${alarmPct}%`, color: '#f59e0b', dash: 'dash' });
    if (item.tol_minus && !gdt) lines.push({ v: item.ref + p * item.tol_minus, name: `${alarmPct}%`, color: '#f59e0b', dash: 'dash' });
  }
  return lines;
}

export function specText(item) {
  const fmt = (v) => (v === null || v === undefined ? '' : String(v));
  if (item.nominal != null) {
    const up = item.tol_plus, lo = item.tol_minus;
    if (up != null && lo != null && Math.abs(up) === Math.abs(lo)) return `${fmt(item.nominal)} ±${fmt(up)}`;
    return `${fmt(item.nominal)} +${fmt(up ?? 0)} / ${fmt(lo ?? 0)}`;
  }
  if (item.usl != null && item.lsl != null) return `${item.lsl} … ${item.usl}`;
  if (item.usl != null) return `≤ ${item.usl}`;
  if (item.lsl != null) return `≥ ${item.lsl}`;
  return '—';
}

export function fmtNum(v, nd = 4) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  if (Math.abs(v) >= 1000) return v.toFixed(0);
  return Number(v.toFixed(nd)).toString();
}

export function fmtCpk(c) {
  if (c === null || c === undefined) return '—';
  return c >= 100 ? '>99' : c.toFixed(2);
}
