// Turns the short element form agents write into full Excalidraw elements.
// The browser re-measures text with the real fonts, so sizes here are estimates.

const FONT_IDS = {
  virgil: 1,
  hand: 1,
  helvetica: 2,
  sans: 2,
  cascadia: 3,
  mono: 3,
  code: 3,
  excalifont: 5,
  nunito: 6,
  lilita: 7,
  comic: 8,
};
const CHAR_WIDTH = { 1: 0.56, 2: 0.52, 3: 0.6, 5: 0.56, 6: 0.55, 7: 0.5, 8: 0.6 };
const LINE_HEIGHT = { 1: 1.25, 2: 1.15, 3: 1.2, 5: 1.25, 6: 1.35, 7: 1.15, 8: 1.25 };
const TYPE_ALIASES = { box: "rectangle", rect: "rectangle", circle: "ellipse", html: "iframe" };

export const SHAPE_TYPES = new Set(["rectangle", "ellipse", "diamond"]);
export const LINEAR_TYPES = new Set(["arrow", "line"]);
export const ARROW_GAP = 6;

// Props an agent may set directly; everything else is derived.
export const PASSTHROUGH_KEYS = [
  "strokeColor",
  "backgroundColor",
  "fillStyle",
  "strokeWidth",
  "strokeStyle",
  "roughness",
  "opacity",
  "angle",
  "locked",
  "link",
  "groupIds",
  "frameId",
  "textAlign",
  "verticalAlign",
  "startArrowhead",
  "endArrowhead",
  "name",
];

export function randomInt() {
  return Math.floor(Math.random() * 2 ** 31);
}

export function randomId() {
  return Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
}

export function normalizeType(type) {
  return TYPE_ALIASES[type] ?? type;
}

export function fontId(value) {
  if (typeof value === "number") return value;
  if (typeof value === "string") return FONT_IDS[value.toLowerCase()] ?? 5;
  return 5;
}

function charUnits(line) {
  let units = 0;
  for (const ch of line) units += ch.codePointAt(0) > 0x2e80 ? 1.8 : 1;
  return units;
}

function wrapLine(line, maxUnits) {
  if (charUnits(line) <= maxUnits) return [line];
  const out = [];
  let current = "";
  for (const word of line.split(/(\s+)/)) {
    if (charUnits(current + word) <= maxUnits) {
      current += word;
      continue;
    }
    if (current.trim()) out.push(current.trimEnd());
    current = word.trimStart();
    while (charUnits(current) > maxUnits) {
      const cut = Math.max(1, Math.floor(maxUnits));
      out.push(current.slice(0, cut));
      current = current.slice(cut);
    }
  }
  if (current.trim()) out.push(current.trimEnd());
  return out.length ? out : [""];
}

export function measureText(text, fontSize = 20, fontFamily = 5, maxWidth) {
  const charWidth = fontSize * (CHAR_WIDTH[fontFamily] ?? 0.56);
  const lineHeight = LINE_HEIGHT[fontFamily] ?? 1.25;
  let lines = String(text ?? "").split("\n");
  if (maxWidth) lines = lines.flatMap((line) => wrapLine(line, Math.max(1, maxWidth / charWidth)));
  const widest = Math.max(1, ...lines.map(charUnits));
  return {
    width: Math.ceil(widest * charWidth),
    height: Math.ceil(lines.length * fontSize * lineHeight),
    lineHeight,
    wrapped: lines.join("\n"),
  };
}

function roundnessFor(type, skeleton) {
  if (skeleton.sharp === true || skeleton.roundness === null) return null;
  if (type === "rectangle" || type === "diamond" || type === "iframe") return { type: 3 };
  if (LINEAR_TYPES.has(type)) return { type: 2 };
  return null;
}

export function baseElement(type, skeleton, now = Date.now()) {
  const element = {
    id: skeleton.id ?? randomId(),
    type,
    x: Number(skeleton.x) || 0,
    y: Number(skeleton.y) || 0,
    width: Number(skeleton.width) || 0,
    height: Number(skeleton.height) || 0,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: null,
    roundness: roundnessFor(type, skeleton),
    seed: randomInt(),
    version: 1,
    versionNonce: randomInt(),
    isDeleted: false,
    boundElements: null,
    updated: now,
    link: null,
    locked: false,
  };
  for (const key of PASSTHROUGH_KEYS) {
    if (skeleton[key] !== undefined && key in element) element[key] = skeleton[key];
  }
  return element;
}

// Bump the fields Excalidraw uses to decide which copy of an element wins.
export function touch(element, now = Date.now()) {
  element.version = (element.version || 0) + 1;
  element.versionNonce = randomInt();
  element.updated = now;
  return element;
}

export function center(element) {
  return { x: element.x + element.width / 2, y: element.y + element.height / 2 };
}

function labelMaxWidth(container) {
  if (LINEAR_TYPES.has(container.type)) return undefined;
  const inner = container.width - 10;
  if (container.type === "ellipse") return Math.max(20, inner * 0.7);
  if (container.type === "diamond") return Math.max(20, inner * 0.5);
  return Math.max(20, inner);
}

export function layoutLabel(textElement, container) {
  const measured = measureText(
    textElement.originalText,
    textElement.fontSize,
    textElement.fontFamily,
    labelMaxWidth(container),
  );
  const mid = LINEAR_TYPES.has(container.type) ? linearMidpoint(container) : center(container);
  textElement.text = measured.wrapped;
  textElement.width = measured.width;
  textElement.height = measured.height;
  textElement.lineHeight = measured.lineHeight;
  textElement.x = mid.x - measured.width / 2;
  textElement.y = mid.y - measured.height / 2;
  return textElement;
}

/**
 * Excalidraw grows a container when its text does not fit. Do the same for agent shapes,
 * around the center so rows and arrows stay aligned. Returns true when the shape grew.
 */
export function growToFit(container, textElement) {
  if (LINEAR_TYPES.has(container.type)) return false;
  const factor = container.type === "ellipse" ? 0.7 : container.type === "diamond" ? 0.5 : 1;
  const needed = Math.ceil((textElement.height + 14) / factor);
  if (needed <= container.height) return false;
  container.y -= (needed - container.height) / 2;
  container.height = needed;
  layoutLabel(textElement, container);
  return true;
}

export function labelElement(container, label, skeleton = {}, now = Date.now()) {
  const element = {
    ...baseElement("text", { id: skeleton.labelId }, now),
    roundness: null,
    strokeColor: skeleton.textColor ?? (container.type === "arrow" ? "#1e1e1e" : container.strokeColor),
    text: String(label),
    originalText: String(label),
    fontSize: skeleton.fontSize ?? (LINEAR_TYPES.has(container.type) ? 16 : 20),
    fontFamily: fontId(skeleton.fontFamily),
    textAlign: "center",
    verticalAlign: "middle",
    containerId: container.id,
    autoResize: true,
    lineHeight: 1.25,
  };
  return layoutLabel(element, container);
}

export function textElement(skeleton, now = Date.now()) {
  const fontSize = skeleton.fontSize ?? 20;
  const fontFamily = fontId(skeleton.fontFamily);
  const text = String(skeleton.text ?? "");
  const fixedWidth = Number(skeleton.width) > 0 ? Number(skeleton.width) : undefined;
  const measured = measureText(text, fontSize, fontFamily, fixedWidth);
  return {
    ...baseElement("text", skeleton, now),
    roundness: null,
    width: fixedWidth ?? measured.width,
    height: measured.height,
    text: measured.wrapped,
    originalText: text,
    fontSize,
    fontFamily,
    textAlign: skeleton.textAlign ?? "left",
    verticalAlign: skeleton.verticalAlign ?? "top",
    containerId: null,
    autoResize: !fixedWidth,
    lineHeight: measured.lineHeight,
  };
}

export function shapeElement(type, skeleton, now = Date.now()) {
  const element = baseElement(type, skeleton, now);
  if (!element.width || !element.height) {
    const label = skeleton.label ? measureText(skeleton.label, skeleton.fontSize ?? 20, fontId(skeleton.fontFamily)) : null;
    const grow = type === "rectangle" ? 1 : 1.35;
    element.width ||= Math.max(140, Math.ceil(((label?.width ?? 0) + 40) * grow));
    element.height ||= Math.max(70, Math.ceil(((label?.height ?? 0) + 34) * grow));
  }
  return element;
}

export function frameElement(skeleton, now = Date.now()) {
  return {
    ...baseElement("frame", skeleton, now),
    roundness: null,
    strokeColor: "#bbb",
    name: skeleton.name ?? skeleton.label ?? null,
    width: Number(skeleton.width) || 400,
    height: Number(skeleton.height) || 300,
  };
}

export function wrapHtml(html) {
  const source = String(html ?? "");
  if (/<html[\s>]/i.test(source)) return source;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0}body{padding:16px;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1b1b1f;background:#fff}*{box-sizing:border-box}</style></head><body>${source}</body></html>`;
}

// An Excalidraw `iframe` element renders `customData.generationData.html` in a sandboxed frame.
export function htmlElement(skeleton, now = Date.now()) {
  return {
    ...baseElement("iframe", skeleton, now),
    width: Number(skeleton.width) || 480,
    height: Number(skeleton.height) || 320,
    strokeColor: skeleton.strokeColor ?? "#ced4da",
    backgroundColor: skeleton.backgroundColor ?? "#ffffff",
    customData: { generationData: { status: "done", html: wrapHtml(skeleton.html) } },
  };
}

export function htmlOf(element) {
  return element?.customData?.generationData?.html ?? null;
}

// The point where the line from a shape's center toward `target` leaves the shape, plus a gap.
export function edgePoint(shape, target, gap = ARROW_GAP) {
  const c = center(shape);
  const dx = target.x - c.x;
  const dy = target.y - c.y;
  const length = Math.hypot(dx, dy);
  if (length < 0.001) return { x: c.x, y: shape.y - gap };
  const a = Math.max(1, shape.width / 2);
  const b = Math.max(1, shape.height / 2);
  let scale;
  if (shape.type === "ellipse") scale = 1 / Math.hypot(dx / a, dy / b);
  else if (shape.type === "diamond") scale = 1 / (Math.abs(dx) / a + Math.abs(dy) / b);
  else scale = Math.min(dx === 0 ? Infinity : a / Math.abs(dx), dy === 0 ? Infinity : b / Math.abs(dy));
  return {
    x: c.x + dx * scale + (dx / length) * gap,
    y: c.y + dy * scale + (dy / length) * gap,
  };
}

export function linearMidpoint(element) {
  const points = element.points ?? [];
  if (points.length < 2) return { x: element.x, y: element.y };
  const middle = (points.length - 1) / 2;
  const before = points[Math.floor(middle)];
  const after = points[Math.ceil(middle)];
  return { x: element.x + (before[0] + after[0]) / 2, y: element.y + (before[1] + after[1]) / 2 };
}

export function setLinearPoints(element, absolutePoints) {
  const [first] = absolutePoints;
  const points = absolutePoints.map((p) => [p.x - first.x, p.y - first.y]);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  element.x = first.x;
  element.y = first.y;
  element.points = points;
  element.width = Math.max(...xs) - Math.min(...xs);
  element.height = Math.max(...ys) - Math.min(...ys);
  return element;
}

export function absolutePoints(element) {
  return (element.points ?? []).map(([px, py]) => ({ x: element.x + px, y: element.y + py }));
}

/** A right-angle route between two shapes: out of the facing sides, with one jog in the middle. */
export function elbowRoute(a, b, gap = ARROW_GAP) {
  const ac = center(a);
  const bc = center(b);
  const horizontalGap = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width));
  const verticalGap = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height));
  if (horizontalGap >= verticalGap) {
    const dir = bc.x >= ac.x ? 1 : -1;
    const start = { x: dir > 0 ? a.x + a.width + gap : a.x - gap, y: ac.y };
    const end = { x: dir > 0 ? b.x - gap : b.x + b.width + gap, y: bc.y };
    if (Math.abs(start.y - end.y) < 1) return [start, end];
    const mid = (start.x + end.x) / 2;
    return [start, { x: mid, y: start.y }, { x: mid, y: end.y }, end];
  }
  const dir = bc.y >= ac.y ? 1 : -1;
  const start = { x: ac.x, y: dir > 0 ? a.y + a.height + gap : a.y - gap };
  const end = { x: bc.x, y: dir > 0 ? b.y - gap : b.y + b.height + gap };
  if (Math.abs(start.x - end.x) < 1) return [start, end];
  const mid = (start.y + end.y) / 2;
  return [start, { x: start.x, y: mid }, { x: end.x, y: mid }, end];
}

/** Where a point sits on a shape, as the 0 to 1 ratios Excalidraw stores for elbow arrows. */
export function fixedPointOn(shape, point) {
  const ratio = (value, origin, size) => Math.min(1, Math.max(0, (value - origin) / Math.max(1, size)));
  return [ratio(point.x, shape.x, shape.width), ratio(point.y, shape.y, shape.height)];
}

/** Lay an elbow arrow along absolute points and record where it meets each bound shape. */
export function setElbowRoute(element, points, start, end) {
  setLinearPoints(element, points);
  if (start && element.startBinding) element.startBinding.fixedPoint = fixedPointOn(start, points[0]);
  if (end && element.endBinding) element.endBinding.fixedPoint = fixedPointOn(end, points[points.length - 1]);
  return element;
}

/** Where an elbow arrow's end sits for a shape now, from the spot on the shape it was attached to. */
function attachedPoint(shape, fixedPoint, gap = ARROW_GAP) {
  const [fx, fy] = fixedPoint;
  const point = { x: shape.x + fx * shape.width, y: shape.y + fy * shape.height };
  if (fx <= 0.001) return { point: { ...point, x: point.x - gap }, horizontal: true };
  if (fx >= 0.999) return { point: { ...point, x: point.x + gap }, horizontal: true };
  if (fy <= 0.001) return { point: { ...point, y: point.y - gap }, horizontal: false };
  if (fy >= 0.999) return { point: { ...point, y: point.y + gap }, horizontal: false };
  return null;
}

/**
 * Move one end of a right-angle route to `target`, taking along every point that lies on the
 * same straight run as that end, so the run stays straight. Returns the index where the run stops.
 */
function slideRun(points, from, step, target, horizontal) {
  const axis = horizontal ? "y" : "x";
  const old = points[from][axis];
  let i = from + step;
  while (i > 0 && i < points.length - 1 && Math.abs(points[i][axis] - old) < 0.5) {
    points[i][axis] = target[axis];
    i += step;
  }
  points[from] = { ...target };
  return i;
}

/**
 * Keep an elbow arrow's route and only move its two ends to where their shapes are now.
 * A planned route avoids other shapes, so it is worth keeping when a shape moves a little.
 * Returns false when the route cannot stay right-angled this way.
 */
function slideElbowEnds(element, start, end) {
  const points = absolutePoints(element);
  if (points.length < 3 || !element.startBinding?.fixedPoint || !element.endBinding?.fixedPoint) return false;
  const first = attachedPoint(start, element.startBinding.fixedPoint);
  const last = attachedPoint(end, element.endBinding.fixedPoint);
  if (!first || !last) return false;
  const n = points.length - 1;
  const reached = slideRun(points, 0, 1, first.point, first.horizontal);
  if (reached >= n) {
    // The whole route is one straight run. It can stay only if both ends still line up.
    const axis = first.horizontal ? "y" : "x";
    if (first.horizontal !== last.horizontal || Math.abs(first.point[axis] - last.point[axis]) > 0.5) return false;
    points[n] = { ...last.point };
  } else {
    slideRun(points, n, -1, last.point, last.horizontal);
  }
  setLinearPoints(element, points);
  return true;
}

/**
 * Add a point to a route at `spot` and pad the route so that point is the exact middle one.
 * Excalidraw draws an arrow's label on the middle point of its path. A layout engine reserves
 * a clear place for the label somewhere else on the path, and this makes the two agree.
 * The added points lie on the path, so its shape does not change.
 */
export function centerRouteOn(points, spot) {
  let best = null;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const length2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
    const t = Math.min(0.9, Math.max(0.1, ((spot.x - a.x) * (b.x - a.x) + (spot.y - a.y) * (b.y - a.y)) / length2));
    const on = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    const distance = Math.hypot(on.x - spot.x, on.y - spot.y);
    if (!best || distance < best.distance) best = { index: i, on, distance };
  }
  const before = points.slice(0, best.index + 1);
  const after = points.slice(best.index + 1);
  const between = (from, to, count) => Array.from({ length: count }, (_p, i) => ({ x: from.x + ((to.x - from.x) * (i + 1)) / (count + 1), y: from.y + ((to.y - from.y) * (i + 1)) / (count + 1) }));
  const lead = between(before[before.length - 1], best.on, Math.max(0, after.length - before.length));
  const trail = between(best.on, after[0], Math.max(0, before.length - after.length));
  return [...before, ...lead, best.on, ...trail, ...after];
}

// Recompute an arrow between the shapes it is bound to.
export function routeLinear(element, lookup) {
  const points = absolutePoints(element);
  const start = element.startBinding ? lookup(element.startBinding.elementId) : null;
  const end = element.endBinding ? lookup(element.endBinding.elementId) : null;
  if (element.elbowed) {
    if (!start || !end) return false;
    if (!slideElbowEnds(element, start, end)) setElbowRoute(element, elbowRoute(start, end), start, end);
    return true;
  }
  if (points.length !== 2) return false;
  if (!start && !end) return false;
  const startTarget = end ? center(end) : points[1];
  const endTarget = start ? center(start) : points[0];
  const next = [start ? edgePoint(start, startTarget) : points[0], end ? edgePoint(end, endTarget) : points[1]];
  setLinearPoints(element, next);
  return true;
}

export function linearElement(type, skeleton, now = Date.now()) {
  const element = {
    ...baseElement(type, skeleton, now),
    points: [
      [0, 0],
      [0, 0],
    ],
    lastCommittedPoint: null,
    startBinding: null,
    endBinding: null,
    startArrowhead: skeleton.startArrowhead ?? null,
    endArrowhead: skeleton.endArrowhead === undefined ? (type === "arrow" ? "arrow" : null) : skeleton.endArrowhead,
  };
  if (type === "arrow") element.elbowed = false;
  return element;
}

/** Turn an arrow into an Excalidraw elbow arrow: right angles that Excalidraw reroutes when a shape moves. */
export function makeElbow(element) {
  element.elbowed = true;
  element.roundness = null;
  element.fixedSegments = null;
  element.startIsSpecial = null;
  element.endIsSpecial = null;
  return element;
}

export function asPoint(value) {
  if (Array.isArray(value) && value.length >= 2) return { x: Number(value[0]), y: Number(value[1]) };
  if (value && typeof value === "object" && "x" in value) return { x: Number(value.x), y: Number(value.y) };
  return null;
}
