// Charts drawn from the agent's own numbers, as ordinary Excalidraw shapes: rectangles for bars,
// a line for a series, filled polygons for pie slices. They look hand-drawn like everything else
// on the board, and the user can restyle any part of one.
import { baseElement, linearElement, measureText, setLinearPoints, textElement } from "./skeleton.js";

export const CHART_KINDS = ["column", "bar", "line", "pie"];
export const DEFAULT_CHART_SIZE = { width: 420, height: 280 };
const PALETTE = ["#a5d8ff", "#b2f2bb", "#ffec99", "#ffc9c9", "#d0bfff", "#99e9f2", "#ffd8a8", "#e9ecef"];
const STROKES = ["#1971c2", "#2f9e44", "#f08c00", "#e03131", "#6741d9", "#0c8599", "#e8590c", "#495057"];
const INK = "#1e1e1e";
const MUTED = "#868e96";

const compact = (value) => {
  const n = Number(value);
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${+(n / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${+(n / 1e3).toFixed(1)}k`;
  return String(+n.toFixed(abs < 10 ? 2 : abs < 100 ? 1 : 0));
};

/** A round number at or above the largest value, so the axis ends on a clean tick. */
function niceMax(max) {
  if (!(max > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * power).find((candidate) => candidate >= max);
}

/**
 * Read the two ways an agent can give data into one shape: labels along the axis, and one or
 * more named series of values.
 *   data: [{ label, value }]                      one series
 *   labels: [...], series: [{ name, values }]     several series
 */
export function normalizeChart(spec) {
  const kind = String(spec.chart ?? "column").toLowerCase();
  if (!CHART_KINDS.includes(kind)) throw new Error(`chart must be one of ${CHART_KINDS.join(", ")}`);
  let labels;
  let series;
  if (Array.isArray(spec.series) && spec.series.length) {
    labels = (spec.labels ?? spec.series[0].values.map((_v, i) => String(i + 1))).map(String);
    series = spec.series.map((s, i) => ({ name: String(s.name ?? `Series ${i + 1}`), values: (s.values ?? []).map(Number) }));
  } else if (Array.isArray(spec.data) && spec.data.length) {
    labels = spec.data.map((d) => String(d.label ?? ""));
    series = [{ name: "", values: spec.data.map((d) => Number(d.value)) }];
  } else {
    throw new Error('a chart needs data: [{"label":"Q1","value":120}, ...] or labels with series');
  }
  if (labels.length > 40) throw new Error("a chart takes at most 40 values per series. Group the rest into one");
  for (const s of series) {
    if (s.values.length !== labels.length) throw new Error(`series "${s.name}" has ${s.values.length} values for ${labels.length} labels`);
    if (s.values.some((v) => !Number.isFinite(v))) throw new Error("every chart value must be a number");
  }
  if (kind === "pie" && (series.length > 1 || series[0].values.some((v) => v < 0))) throw new Error("a pie chart takes one series of values that are not negative");
  return { kind, title: spec.title ? String(spec.title) : "", labels, series, unit: spec.unit ? String(spec.unit) : "" };
}

/** The elements of a chart inside the box at (x, y). Ids are left for the board to assign. */
export function chartElements(spec, { x, y, width = DEFAULT_CHART_SIZE.width, height = DEFAULT_CHART_SIZE.height }) {
  const chart = normalizeChart(spec);
  const out = [];
  const text = (content, tx, ty, { size = 14, align = "left", color = INK } = {}) => {
    const el = textElement({ x: tx, y: ty, text: String(content), fontSize: size, textAlign: align, strokeColor: color });
    if (align === "center") el.x = tx - el.width / 2;
    else if (align === "right") el.x = tx - el.width;
    out.push(el);
    return el;
  };
  const rect = (rx, ry, rw, rh, fill, stroke = INK) =>
    out.push({ ...baseElement("rectangle", { x: rx, y: ry, width: Math.max(1, rw), height: Math.max(1, rh), backgroundColor: fill, strokeColor: stroke, strokeWidth: 1 }), roundness: null });
  const line = (points, { color = INK, width: strokeWidth = 1, fill, style = "solid" } = {}) => {
    const el = linearElement("line", { strokeColor: color, strokeWidth, strokeStyle: style, backgroundColor: fill ?? "transparent" });
    el.roundness = null;
    out.push(setLinearPoints(el, points));
  };

  let top = y;
  if (chart.title) {
    text(chart.title, x + width / 2, y, { size: 20, align: "center" });
    top += 34;
  }
  const many = chart.series.length > 1;
  if (many || chart.kind === "pie") {
    // The legend: one swatch and name per series, or per slice of a pie.
    const names = chart.kind === "pie" ? chart.labels : chart.series.map((s) => s.name);
    let lx = x;
    let ly = top;
    names.forEach((name, i) => {
      const w = 18 + measureText(name, 13).width + 16;
      if (lx + w > x + width && lx > x) {
        lx = x;
        ly += 22;
      }
      rect(lx, ly + 3, 12, 12, PALETTE[i % PALETTE.length], STROKES[i % STROKES.length]);
      text(name, lx + 18, ly, { size: 13 });
      lx += w;
    });
    top = ly + 28;
  }
  const bottom = y + height;

  if (chart.kind === "pie") {
    const values = chart.series[0].values;
    const total = values.reduce((sum, v) => sum + v, 0) || 1;
    const radius = Math.max(20, Math.min(width, bottom - top) / 2 - 4);
    const cx = x + width / 2;
    const cy = top + (bottom - top) / 2;
    let angle = -Math.PI / 2;
    values.forEach((value, i) => {
      const sweep = (value / total) * Math.PI * 2;
      if (sweep <= 0) return;
      const steps = Math.max(2, Math.ceil(sweep / 0.12));
      const arc = Array.from({ length: steps + 1 }, (_p, s) => ({ x: cx + Math.cos(angle + (sweep * s) / steps) * radius, y: cy + Math.sin(angle + (sweep * s) / steps) * radius }));
      line([{ x: cx, y: cy }, ...arc, { x: cx, y: cy }], { fill: PALETTE[i % PALETTE.length] });
      if (sweep > 0.3) {
        const mid = angle + sweep / 2;
        text(`${Math.round((value / total) * 100)}%`, cx + Math.cos(mid) * radius * 0.62, cy + Math.sin(mid) * radius * 0.62 - 9, { size: 14, align: "center" });
      }
      angle += sweep;
    });
    return { elements: out, width, height };
  }

  const all = chart.series.flatMap((s) => s.values);
  const max = niceMax(Math.max(0, ...all));
  const min = Math.min(0, ...all) < 0 ? -niceMax(-Math.min(...all)) : 0;
  const span = max - min || 1;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => min + span * t);
  const suffix = chart.unit;

  if (chart.kind === "bar") {
    // Horizontal bars: names down the left, values at the end of each bar.
    const labelWidth = Math.min(width * 0.35, Math.max(...chart.labels.map((l) => measureText(l, 14).width)) + 10);
    const left = x + labelWidth;
    const right = x + width - 44;
    const band = (bottom - top) / chart.labels.length;
    const thick = Math.min(34, (band * 0.72) / chart.series.length);
    const zero = left + ((0 - min) / span) * (right - left);
    line([{ x: zero, y: top }, { x: zero, y: bottom }], { color: MUTED });
    chart.labels.forEach((label, i) => {
      const mid = top + band * (i + 0.5);
      text(label, left - 8, mid - 9, { align: "right" });
      chart.series.forEach((s, j) => {
        const value = s.values[i];
        const end = left + ((value - min) / span) * (right - left);
        const by = mid - (thick * chart.series.length) / 2 + thick * j;
        rect(Math.min(zero, end), by, Math.abs(end - zero), thick - 3, PALETTE[(many ? j : 0) % PALETTE.length], STROKES[(many ? j : 0) % STROKES.length]);
        text(`${compact(value)}${suffix}`, Math.max(zero, end) + 6, by + (thick - 3) / 2 - 8, { size: 13, color: MUTED });
      });
    });
    return { elements: out, width, height };
  }

  // Column and line charts share a frame: a value axis on the left and names along the bottom.
  const axisWidth = Math.max(...ticks.map((t) => measureText(`${compact(t)}${suffix}`, 12).width)) + 10;
  const left = x + axisWidth;
  const right = x + width;
  const base = bottom - 24;
  const plotTop = top + 8;
  const toY = (value) => base - ((value - min) / span) * (base - plotTop);
  for (const tick of ticks) {
    line([{ x: left, y: toY(tick) }, { x: right, y: toY(tick) }], { color: tick === 0 ? INK : "#dee2e6", style: tick === 0 ? "solid" : "dashed" });
    text(`${compact(tick)}${suffix}`, left - 6, toY(tick) - 8, { size: 12, align: "right", color: MUTED });
  }
  const band = (right - left) / chart.labels.length;
  // Names are thinned out when there is no room for all of them.
  const every = Math.max(1, Math.ceil((Math.max(...chart.labels.map((l) => measureText(l, 13).width)) + 8) / band));
  chart.labels.forEach((label, i) => {
    if (i % every === 0) text(label, left + band * (i + 0.5), base + 6, { size: 13, align: "center" });
  });

  if (chart.kind === "column") {
    const thick = Math.min(56, (band * 0.76) / chart.series.length);
    chart.labels.forEach((_label, i) => {
      chart.series.forEach((s, j) => {
        const value = s.values[i];
        const bx = left + band * (i + 0.5) - (thick * chart.series.length) / 2 + thick * j;
        const colour = (many ? j : 0) % PALETTE.length;
        rect(bx + 2, Math.min(toY(0), toY(value)), thick - 4, Math.abs(toY(value) - toY(0)), PALETTE[colour], STROKES[colour]);
        if (!many && chart.labels.length <= 12) text(`${compact(value)}${suffix}`, bx + thick / 2, Math.min(toY(0), toY(value)) - 19, { size: 12, align: "center", color: MUTED });
      });
    });
    return { elements: out, width, height };
  }

  chart.series.forEach((s, j) => {
    const points = s.values.map((value, i) => ({ x: left + band * (i + 0.5), y: toY(value) }));
    line(points, { color: STROKES[j % STROKES.length], width: 2 });
    if (points.length <= 24) {
      for (const p of points) {
        out.push({ ...baseElement("ellipse", { x: p.x - 4, y: p.y - 4, width: 8, height: 8, backgroundColor: PALETTE[j % PALETTE.length], strokeColor: STROKES[j % STROKES.length], strokeWidth: 1 }), roundness: null, roughness: 0 });
      }
    }
  });
  return { elements: out, width, height };
}
