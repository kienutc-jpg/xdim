import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import Plotly from 'plotly.js-dist-min';
import { CAV_COLORS, STATUS_STYLE, bestCpk, limitLines, specText } from './logic.js';

export const CHART_TYPES = [
  { id: 'dist', label: 'Distribution', scope: 'row' },
  { id: 'box', label: 'Box plot', scope: 'row' },
  { id: 'run', label: 'Line (by sample)', scope: 'row' },
  { id: 'cpk-fai', label: 'Cpk by cavity', scope: 'row', cpkOnly: true },
  { id: 'cpk-all', label: 'Cpk all FAIs', scope: 'all', cpkOnly: true },
  { id: 'util-all', label: '% Tolerance all FAIs', scope: 'all' },
];

const normalPdf = (x, m, s) => Math.exp(-0.5 * ((x - m) / s) ** 2) / (s * Math.sqrt(2 * Math.PI));
const pad = (lo, hi, f = 0.08) => { const d = (hi - lo) || Math.abs(hi) || 1; return [lo - d * f, hi + d * f]; };

const hLine = (v, l) => ({ type: 'line', xref: 'paper', x0: 0, x1: 1, yref: 'y', y0: v, y1: v, line: { color: l.color, dash: l.dash, width: 1.5 } });
const vLine = (v, l) => ({ type: 'line', yref: 'paper', y0: 0, y1: 1, xref: 'x', x0: v, x1: v, line: { color: l.color, dash: l.dash, width: 1.5 } });
const hLabel = (v, l) => ({ xref: 'paper', x: 1, y: v, yref: 'y', text: l.name, showarrow: false, xanchor: 'left', font: { size: 10, color: l.color } });
const vLabel = (v, l) => ({ yref: 'paper', y: 1, x: v, xref: 'x', text: l.name, showarrow: false, yanchor: 'bottom', font: { size: 10, color: l.color } });

const BASE_LAYOUT = {
  paper_bgcolor: '#ffffff',
  plot_bgcolor: '#ffffff',
  font: { size: 12, color: '#1f2937' },
  margin: { l: 60, r: 56, t: 64, b: 56 },
  legend: { orientation: 'h', y: -0.18 },
  hovermode: 'closest',
};

function title(row, text) {
  const it = row.first;
  const sub = `${specText(it)}${it.type ? ` · ${it.type}` : ''}`;
  return `<b>${row.fai}</b> ${it.desc || ''} — ${text}<br><sup>${sub}</sup>`;
}

function rowFigure(type, ctx) {
  const { row, entries, alarmPct, fitData, mode, cpkMin } = ctx;
  const it = row.first;
  const lines = limitLines(it, alarmPct);
  const all = entries.flatMap((e) => e.item.values);
  const dMin = Math.min(...all);
  const dMax = Math.max(...all);
  const lMin = Math.min(...lines.map((l) => l.v), dMin);
  const lMax = Math.max(...lines.map((l) => l.v), dMax);
  const [lo, hi] = fitData ? pad(dMin, dMax, 0.15) : pad(lMin, lMax);

  if (type === 'dist') {
    const data = [];
    entries.forEach((e) => {
      data.push({
        type: 'histogram', x: e.item.values, name: e.cav.label, histnorm: 'probability density',
        opacity: 0.5, marker: { color: e.color }, nbinsx: 14, legendgroup: e.cav.id,
      });
      const { mean, sd, n } = e.item;
      if (n >= 5 && sd > 0) {
        const xs = Array.from({ length: 80 }, (_, i) => lo + ((hi - lo) * i) / 79);
        data.push({
          type: 'scatter', mode: 'lines', x: xs, y: xs.map((x) => normalPdf(x, mean, sd)),
          line: { color: e.color, width: 2 }, name: `${e.cav.label} fit`, legendgroup: e.cav.id, showlegend: false, hoverinfo: 'skip',
        });
      }
    });
    // CPK mode: annotate each cavity's Cpk value
    const cpkAnnotations = mode === 'CPK' ? entries.map((e, i) => {
      const cpkVal = bestCpk(e.item);
      if (cpkVal === null) return null;
      const isNg = cpkVal < cpkMin;
      return {
        xref: 'paper', x: 0.02 + i * 0.13, yref: 'paper', y: 0.95,
        text: `<b>${e.cav.label}</b><br>Cpk=${cpkVal.toFixed(2)}`,
        showarrow: false, font: { size: 10, color: isNg ? '#dc2626' : '#16a34a' },
        bgcolor: isNg ? '#fef2f2' : '#f0fdf4', bordercolor: isNg ? '#dc2626' : '#16a34a',
        borderwidth: 1, borderpad: 3,
      };
    }).filter(Boolean) : [];
    return {
      data,
      layout: {
        ...BASE_LAYOUT,
        title: { text: title(row, 'Distribution'), font: { size: 14 } },
        barmode: 'overlay',
        xaxis: { title: 'Giá trị đo', range: [lo, hi] },
        yaxis: { title: 'Mật độ' },
        shapes: lines.map((l) => vLine(l.v, l)),
        annotations: [...lines.map((l) => vLabel(l.v, l)), ...cpkAnnotations],
      },
    };
  }

  const horizontal = {
    shapes: lines.map((l) => hLine(l.v, l)),
    annotations: lines.map((l) => hLabel(l.v, l)),
    yaxis: { title: 'Giá trị đo', range: [lo, hi], zeroline: false },
  };

  if (type === 'box') {
    return {
      data: entries.map((e) => ({
        type: 'box', y: e.item.values, name: e.cav.label, boxpoints: 'all', jitter: 0.4, pointpos: 0,
        marker: { color: e.color, size: 5 }, line: { color: e.color }, boxmean: true,
      })),
      layout: { ...BASE_LAYOUT, title: { text: title(row, 'Box plot'), font: { size: 14 } }, showlegend: false, ...horizontal },
    };
  }

  // Run chart — add control limits (mean ± 3σ) for CPK mode
  const runShapes = [...(horizontal.shapes || [])];
  const runAnnotations = [...(horizontal.annotations || [])];
  if (mode === 'CPK' && entries.length > 0) {
    entries.forEach((e) => {
      const { mean, sd } = e.item;
      if (!mean || !sd) return;
      const ucl = mean + 3 * sd;
      const lcl = mean - 3 * sd;
      runShapes.push(hLine(ucl, { color: e.color, dash: 'dot' }));
      runShapes.push(hLine(mean, { color: e.color, dash: 'dot' }));
      if (lcl > (it.lsl ?? -Infinity)) runShapes.push(hLine(lcl, { color: e.color, dash: 'dot' }));
    });
  }

  return {
    data: entries.map((e) => ({
      type: 'scatter', mode: 'lines+markers', name: e.cav.label,
      x: e.item.values.map((_, i) => i + 1), y: e.item.values,
      line: { color: e.color, width: 1.5 }, marker: { size: 5 },
    })),
    layout: {
      ...BASE_LAYOUT,
      title: { text: title(row, 'Line chart theo thứ tự mẫu'), font: { size: 14 } },
      xaxis: { title: 'Mẫu #', dtick: 1 },
      ...horizontal,
      shapes: runShapes,
      annotations: runAnnotations,
    },
  };
}

function cpkByCavity(ctx) {
  const { row, entries, cpkMin } = ctx;
  const cap = cpkMin * 3;
  const ys = entries.map((e) => bestCpk(e.item));
  const clipped = ys.some((y) => y !== null && y > cap);
  return {
    data: [{
      type: 'bar', x: entries.map((e) => e.cav.label), y: ys.map((y) => (y === null ? 0 : y)),
      text: ys.map((y) => (y === null ? '—' : y.toFixed(2))), textposition: 'outside', cliponaxis: false,
      marker: { color: entries.map((e) => STATUS_STYLE[e.status].hex) },
    }],
    layout: {
      ...BASE_LAYOUT,
      title: { text: title(row, 'Cpk theo cavity'), font: { size: 14 } },
      showlegend: false,
      yaxis: { title: clipped ? `Cpk (trục cắt tại ${cap.toFixed(1)})` : 'Cpk', range: [0, cap] },
      shapes: [hLine(cpkMin, { color: '#dc2626', dash: 'dash' })],
      annotations: [hLabel(cpkMin, { name: `Cpk ${cpkMin}`, color: '#dc2626' })],
    },
  };
}

function overview(type, ctx) {
  const { rows, cavs, visible, alarmPct, cpkMin } = ctx;
  const isCpk = type === 'cpk-all';
  const xs = rows.map((r) => r.fai);
  const cap = cpkMin * 3;
  let anyClipped = false;
  const data = cavs.map((c, i) => ({ c, color: CAV_COLORS[i % CAV_COLORS.length] }))
    .filter(({ c }) => visible.has(c.id))
    .map(({ c, color }) => {
      const ys = rows.map((r) => {
        const it = r.cells[c.id]?.item;
        if (!it) return null;
        if (isCpk) {
          const v = bestCpk(it);
          if (v !== null && v > cap) anyClipped = true;
          return v;
        }
        return it.max_ratio === null ? null : it.max_ratio * 100;
      });
      // CPK mode: color each point by NG/OK status
      const markerColors = isCpk
        ? ys.map((v) => (v === null ? '#d1d5db' : v < cpkMin ? '#dc2626' : '#16a34a'))
        : color;
      return {
        type: 'scatter', mode: 'markers', name: c.label, x: xs, y: ys,
        marker: { color: markerColors, size: 7, symbol: isCpk ? ys.map((v) => (v !== null && v < cpkMin ? 'x' : 'circle')) : 'circle' },
        connectgaps: false,
        legendgroup: c.id,
      };
    });
  const maxY = Math.max(110, ...data.flatMap((d) => d.y.filter((v) => v !== null)).map((v) => v * 1.05));
  const lines = isCpk
    ? [{ v: cpkMin, name: `Cpk ${cpkMin}`, color: '#dc2626', dash: 'dash' }]
    : [{ v: alarmPct, name: `${alarmPct}%`, color: '#f59e0b', dash: 'dash' }, { v: 100, name: '100%', color: '#dc2626', dash: 'solid' }];
  return {
    data,
    layout: {
      ...BASE_LAYOUT,
      title: { text: `<b>${isCpk ? 'Cpk tất cả FAI' : '% dung sai (giá trị xấu nhất)'}</b> — đỏ × = NG (Cpk<${cpkMin}), xanh ● = OK`, font: { size: 14 } },
      xaxis: { type: 'category', tickangle: -60, automargin: true },
      yaxis: isCpk
        ? { title: anyClipped ? `Cpk (trục cắt tại ${cap.toFixed(1)})` : 'Cpk', range: [0, cap] }
        : { title: '% dung sai', range: [0, maxY] },
      margin: { ...BASE_LAYOUT.margin, b: 110 },
      shapes: lines.map((l) => hLine(l.v, l)),
      annotations: lines.map((l) => hLabel(l.v, l)),
    },
  };
}

export function buildFigure(type, ctx) {
  if (type === 'cpk-all' || type === 'util-all') return overview(type, ctx);
  if (!ctx.entries.length) return null;
  if (type === 'cpk-fai') return cpkByCavity(ctx);
  return rowFigure(type, ctx);
}

const PlotlyChart = forwardRef(function PlotlyChart({ figure, height = 420 }, ref) {
  const el = useRef(null);

  useImperativeHandle(ref, () => ({
    toPng: () => Plotly.toImage(el.current, { format: 'png', width: 1600, height: 900, scale: 2 }),
  }));

  useEffect(() => {
    if (!figure) { Plotly.purge(el.current); return; }
    Plotly.react(el.current, figure.data, figure.layout, { responsive: true, displaylogo: false, displayModeBar: 'hover' });
  }, [figure]);

  useEffect(() => {
    const node = el.current;
    const ro = new ResizeObserver(() => { if (node.data) Plotly.Plots.resize(node); });
    ro.observe(node);
    return () => { ro.disconnect(); Plotly.purge(node); };
  }, []);

  return <div ref={el} style={{ width: '100%', height }} />;
});

export default PlotlyChart;
