import { LINEAR_TYPES, SHAPE_TYPES, absolutePoints, htmlOf, measureText } from "./skeleton.js";
import { isIconPart, labelOf, nameOf } from "./diff.js";

const round = (n) => Math.round(n);

function box(element) {
  return `at (${round(element.x)}, ${round(element.y)}) ${round(element.width)}x${round(element.height)}`;
}

function overlapArea(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function inside(inner, outer) {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

function segmentHitsBox(p, q, b, inset = 6) {
  const minX = b.x + inset;
  const maxX = b.x + b.width - inset;
  const minY = b.y + inset;
  const maxY = b.y + b.height - inset;
  if (minX >= maxX || minY >= maxY) return false;
  let t0 = 0;
  let t1 = 1;
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  for (const [delta, low, high, start] of [
    [dx, minX, maxX, p.x],
    [dy, minY, maxY, p.y],
  ]) {
    if (Math.abs(delta) < 1e-9) {
      if (start < low || start > high) return false;
      continue;
    }
    let a = (low - start) / delta;
    let b2 = (high - start) / delta;
    if (a > b2) [a, b2] = [b2, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b2);
    if (t0 > t1) return false;
  }
  return true;
}

/** The layout problems as sentences, for the agent. */
export function lintBoard(elements) {
  return lintIssues(elements).map((issue) => issue.text);
}

/**
 * Problems an agent cannot see without a screenshot: clipped labels, overlapping shapes, arrows
 * through shapes. Each one names the elements involved, so the board can show them to the user.
 */
export function lintIssues(all) {
  // An icon is judged by its anchor box. The lines and shapes inside it are its own business.
  const elements = all.filter((el) => !isIconPart(el));
  const map = new Map(all.map((el) => [el.id, el]));
  const issues = [];
  const warnings = { push: (text, ...ids) => issues.push({ text, ids }) };
  const solids = elements.filter((el) => SHAPE_TYPES.has(el.type) || el.type === "iframe" || el.type === "image");

  for (const shape of solids) {
    const label = (shape.boundElements ?? []).map((b) => map.get(b.id)).find((el) => el?.type === "text");
    if (!label) continue;
    const factor = shape.type === "ellipse" ? 0.7 : shape.type === "diamond" ? 0.5 : 1;
    const room = Math.max(20, (shape.width - 10) * factor);
    const need = measureText(label.originalText ?? label.text, label.fontSize, label.fontFamily, room);
    if (need.height > shape.height * factor - 6) {
      warnings.push(
        `Label of ${nameOf(shape, map)} does not fit in ${round(shape.width)}x${round(shape.height)}: make it at least ${Math.ceil((need.width + 30) / factor)}x${Math.ceil((need.height + 14) / factor)}`,
        shape.id,
      );
    }
  }
  for (let i = 0; i < solids.length; i += 1) {
    for (let j = i + 1; j < solids.length; j += 1) {
      const a = solids[i];
      const b = solids[j];
      if (inside(a, b) || inside(b, a)) continue;
      const shared = overlapArea(a, b);
      if (shared > 0.1 * Math.min(a.width * a.height, b.width * b.height)) {
        warnings.push(`${nameOf(a, map)} and ${nameOf(b, map)} overlap`, a.id, b.id);
      }
    }
  }
  const frames = elements.filter((el) => el.type === "frame");
  for (let i = 0; i < frames.length; i += 1) {
    for (let j = i + 1; j < frames.length; j += 1) {
      if (inside(frames[i], frames[j]) || inside(frames[j], frames[i])) continue;
      if (overlapArea(frames[i], frames[j]) > 0) warnings.push(`${nameOf(frames[i], map)} and ${nameOf(frames[j], map)} overlap. Move one, or pass both with layout to draw`, frames[i].id, frames[j].id);
    }
  }
  for (const line of elements.filter((el) => LINEAR_TYPES.has(el.type))) {
    const points = absolutePoints(line);
    const ends = new Set([line.startBinding?.elementId, line.endBinding?.elementId]);
    const crossed = solids.find(
      (shape) => !ends.has(shape.id) && points.some((p, i) => i > 0 && segmentHitsBox(points[i - 1], p, shape)),
    );
    if (crossed) warnings.push(`${nameOf(line, map)} passes through ${nameOf(crossed, map)}`, line.id, crossed.id);
    const label = (line.boundElements ?? []).map((b) => map.get(b.id)).find((el) => el?.type === "text");
    if (label && points.length >= 2) {
      const first = points[0];
      const last = points[points.length - 1];
      const length = Math.hypot(last.x - first.x, last.y - first.y);
      const horizontal = Math.abs(last.x - first.x) >= Math.abs(last.y - first.y);
      const needed = (horizontal ? label.width : label.height) + 50;
      if (length < needed) {
        warnings.push(`Label of ${nameOf(line, map)} hides the arrow: it is ${round(length)} long and needs ${round(needed)}. Move the shapes apart or shorten the label`, line.id);
      }
    }
  }
  return issues.slice(0, 30);
}

function describeElement(element, map) {
  const label = labelOf(element, map);
  const quoted = label ? ` "${label.replace(/\s+/g, " ").slice(0, 80)}"` : "";
  if (LINEAR_TYPES.has(element.type)) {
    const end = (binding, point) => (binding ? binding.elementId : `(${round(point.x)}, ${round(point.y)})`);
    const points = absolutePoints(element);
    const route = points.length ? `${end(element.startBinding, points[0])} → ${end(element.endBinding, points[points.length - 1])}` : "";
    return `${element.type} ${element.id}${quoted} ${route}`;
  }
  const extras = [];
  if (element.backgroundColor && element.backgroundColor !== "transparent" && element.type !== "iframe") extras.push(`fill ${element.backgroundColor}`);
  if (element.type === "text") extras.push(`size ${element.fontSize}`);
  if (element.type === "iframe") extras.push(`${(htmlOf(element) ?? "").length} chars of HTML`);
  if (element.frameId) extras.push(`in frame ${element.frameId}`);
  if (element.locked) extras.push("locked");
  if (element.customData?.icon) extras.push(element.customData.icon);
  const chart = element.customData?.chart;
  if (chart) extras.push(`${chart.chart ?? "column"} chart of ${(chart.data ?? chart.labels ?? []).length} values`);
  const kind = element.customData?.icon ? "icon" : chart ? "chart" : element.type === "iframe" ? "html" : element.type;
  return `${kind} ${element.id}${quoted} ${box(element)}${extras.length ? ` · ${extras.join(" · ")}` : ""}`;
}

/** The board as text: every element with its id, where it is, and what is wrong with the layout. */
export function describeBoard({ elements, file, selection = [], pending = null, ids = null }) {
  const map = new Map(elements.map((el) => [el.id, el]));
  const wanted = ids ? new Set(ids) : null;
  const visible = elements.filter((el) => !isIconPart(el) && !(el.type === "text" && el.containerId && map.has(el.containerId)) && (!wanted || wanted.has(el.id)));
  const lines = [`Board: ${file}`];
  if (!visible.length) {
    lines.push("The board is empty.");
  } else {
    const xs = visible.flatMap((el) => [el.x, el.x + el.width]);
    const ys = visible.flatMap((el) => [el.y, el.y + el.height]);
    lines.push(`${visible.length} elements, x ${round(Math.min(...xs))} to ${round(Math.max(...xs))}, y ${round(Math.min(...ys))} to ${round(Math.max(...ys))}`);
    lines.push("", "Elements, back to front:");
    for (const element of visible) lines.push(`- ${describeElement(element, map)}`);
  }
  const selected = selection.filter((id) => map.has(id));
  if (selected.length) lines.push("", `The user has selected: ${selected.map((id) => nameOf(map.get(id), map)).join(", ")}`);
  const warnings = lintBoard(elements);
  if (warnings.length) lines.push("", "Layout warnings:", ...warnings.map((w) => `- ${w}`));
  if (pending?.count) {
    lines.push("", "User edits not sent to you yet (they arrive with the user's next message):", ...pending.summary.map((s) => `- ${s}`));
  }
  return lines.join("\n");
}
