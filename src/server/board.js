import { generateNKeysBetween } from "fractional-indexing";
import { DEFAULT_CHART_SIZE, chartElements, normalizeChart } from "./chart.js";
import { DEFAULT_ICON_SIZE, findIcon, iconCaption, instantiateIcon } from "./library.js";
import {
  baseElement,
  randomId,
  LINEAR_TYPES,
  PASSTHROUGH_KEYS,
  SHAPE_TYPES,
  absolutePoints,
  asPoint,
  fontId,
  frameElement,
  growToFit,
  htmlElement,
  labelElement,
  layoutLabel,
  elbowRoute,
  linearElement,
  makeElbow,
  measureText,
  normalizeType,
  routeLinear,
  setElbowRoute,
  setLinearPoints,
  shapeElement,
  textElement,
  touch,
  wrapHtml,
} from "./skeleton.js";

const clone = (value) => structuredClone(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The fields of a short-form element that describe a chart. Only the ones given are returned. */
function chartSpec(skeleton) {
  const spec = {};
  for (const key of ["chart", "title", "data", "labels", "series", "unit"]) if (skeleton[key] !== undefined) spec[key] = skeleton[key];
  return spec;
}

function compareIndex(a, b) {
  if (a.index === b.index) return 0;
  if (a.index == null) return 1;
  if (b.index == null) return -1;
  return a.index < b.index ? -1 : 1;
}

/**
 * The scene, plus the baseline: the scene as the agent last knew it.
 * Agent writes change both. User edits change only the scene, so the
 * difference between the two is exactly what the user did since the agent looked.
 */
export class Board {
  constructor({ elements = [], files = {}, baseline = null } = {}) {
    this.elements = new Map();
    this.files = { ...files };
    for (const element of elements) {
      if (element?.id && !element.isDeleted) this.elements.set(element.id, element);
    }
    this.repairIndices();
    this.grown = new Set();
    this.baseline = new Map();
    for (const element of baseline ?? this.list()) this.baseline.set(element.id, clone(element));
  }

  get(id) {
    const element = this.elements.get(id);
    return element && !element.isDeleted ? element : null;
  }

  /** Live elements in z-order. */
  list() {
    return [...this.elements.values()].filter((el) => !el.isDeleted).sort(compareIndex);
  }

  all() {
    return [...this.elements.values()].sort(compareIndex);
  }

  labelText(element) {
    const bound = (element.boundElements ?? []).find((b) => b.type === "text");
    return bound ? this.get(bound.id) : null;
  }

  repairIndices() {
    const ordered = this.all();
    const valid = ordered.every((el, i) => typeof el.index === "string" && (i === 0 || ordered[i - 1].index < el.index));
    if (valid) return;
    const keys = generateNKeysBetween(null, null, ordered.length);
    ordered.forEach((el, i) => (el.index = keys[i]));
  }

  topIndices(count) {
    let top = null;
    for (const el of this.elements.values()) {
      if (typeof el.index === "string" && (top === null || el.index > top)) top = el.index;
    }
    try {
      return generateNKeysBetween(top, null, count);
    } catch {
      this.repairIndices();
      return this.topIndices(count);
    }
  }

  // ---- agent writes -------------------------------------------------------

  /** Record an agent write so it is not reported back as a user edit. */
  commit(before, after) {
    if (after.isDeleted) {
      this.baseline.delete(after.id);
      return;
    }
    const known = this.baseline.get(after.id);
    if (!before) {
      this.baseline.set(after.id, clone(after));
      return;
    }
    if (!known) return; // the user added it and has not sent it yet
    for (const key of Object.keys(after)) {
      if (!same(before[key], after[key])) known[key] = clone(after[key]);
    }
  }

  /**
   * Run an agent mutation and return the elements it changed.
   * `mutate` receives `change(id)`, which returns a writable element and tracks it.
   */
  transaction(mutate) {
    const before = new Map();
    const created = [];
    const tx = {
      change: (id) => {
        const element = this.elements.get(id);
        if (!element) return null;
        if (!before.has(id)) before.set(id, clone(element));
        return element;
      },
      add: (element) => {
        before.set(element.id, null);
        created.push(element);
        this.elements.set(element.id, element);
        return element;
      },
    };
    const result = mutate(tx);
    if (created.length) {
      const keys = this.topIndices(created.length);
      created.forEach((element, i) => (element.index = keys[i]));
    }
    const changed = [];
    const now = Date.now();
    for (const [id, previous] of before) {
      const element = this.elements.get(id);
      if (previous && same(previous, element)) continue;
      if (previous) touch(element, now);
      this.commit(previous, element);
      changed.push(element);
    }
    return { result, changed };
  }

  /** Create or update elements from the short form. Existing ids are patched. */
  draw(skeletons) {
    const created = [];
    const updated = [];
    const errors = [];
    this.grown = new Set();
    const input = (Array.isArray(skeletons) ? skeletons : [skeletons]).filter((s) => s && typeof s === "object");
    const isLinear = (s) => LINEAR_TYPES.has(normalizeType(s.type ?? this.elements.get(s.id)?.type));
    const ordered = [...input.filter((s) => !isLinear(s)), ...input.filter(isLinear)];

    // Arrows that arrive with a planned route keep it. Everything else bound to a moved shape follows.
    const routed = new Set(ordered.filter((s) => Array.isArray(s.route) && s.id).map((s) => s.id));
    const { changed } = this.transaction((tx) => {
      const moved = new Map();
      for (const skeleton of ordered) {
        try {
          const existing = skeleton.id ? this.get(skeleton.id) : null;
          if (existing) {
            const from = { x: existing.x, y: existing.y };
            if (this.patch(tx, existing.id, skeleton) || this.grown.has(existing.id)) {
              moved.set(existing.id, { dx: existing.x - from.x, dy: existing.y - from.y });
            }
            updated.push(existing.id);
          } else {
            created.push(this.create(tx, skeleton).id);
          }
        } catch (error) {
          errors.push({ id: skeleton.id ?? null, error: error.message });
        }
      }
      for (const id of moved.keys()) this.relayoutDependents(tx, id, moved, routed);
    });
    const grown = [...this.grown].map((id) => this.get(id)).filter(Boolean);
    return { created, updated, errors, changed, grown };
  }

  /** draw, after an automatic layout has given every unplaced element a position and every arrow a route. */
  async drawLaidOut(skeletons, direction, origin) {
    const { planLayout } = await import("./layout.js");
    return this.draw(await planLayout(this, skeletons, direction, origin));
  }

  create(tx, skeleton) {
    const type = normalizeType(skeleton.type);
    // A deleted element keeps its id. Reusing it needs a higher version to win in the browser.
    const ghost = skeleton.id ? this.elements.get(skeleton.id) : null;
    if (ghost) this.elements.delete(ghost.id);
    if (type === "icon") return this.createIcon(tx, skeleton, ghost);
    if (type === "chart") return this.createChart(tx, skeleton, ghost);
    let element;
    if (SHAPE_TYPES.has(type)) element = shapeElement(type, skeleton);
    else if (type === "text") element = textElement(skeleton);
    else if (type === "frame") element = frameElement(skeleton);
    else if (type === "iframe") element = htmlElement(skeleton);
    else if (LINEAR_TYPES.has(type)) element = this.buildLinear(tx, type, skeleton);
    else throw new Error(`unknown type "${skeleton.type}". Use rectangle, ellipse, diamond, text, arrow, line, frame, html, icon or chart`);
    if (ghost) element.version = ghost.version + 1;
    tx.add(element);
    if (skeleton.label != null && skeleton.label !== "" && (SHAPE_TYPES.has(type) || type === "arrow")) {
      const label = tx.add(labelElement(element, skeleton.label, skeleton));
      element.boundElements = [...(element.boundElements ?? []), { type: "text", id: label.id }];
      if (growToFit(element, label)) this.grown.add(element.id);
    }
    return element;
  }

  /**
   * An icon is a library drawing made of many elements. One invisible rectangle, the anchor,
   * carries the agent's id and is what arrows attach to. The drawing's elements are its parts:
   * grouped with the anchor so the user moves them as one, and marked so they are never
   * reported on their own.
   */
  createIcon(tx, skeleton, ghost) {
    const { ref, item } = findIcon(skeleton.icon ?? "");
    const anchor = {
      ...baseElement("rectangle", { id: skeleton.id }),
      strokeColor: "transparent",
      roughness: 0,
      roundness: null,
      groupIds: [randomId()],
      frameId: skeleton.frameId ?? null,
    };
    if (ghost) anchor.version = ghost.version + 1;
    tx.add(anchor);
    this.fillIcon(tx, anchor, { ref, item, x: Number(skeleton.x) || 0, y: Number(skeleton.y) || 0, size: skeleton.size, label: skeleton.label });
    return anchor;
  }

  /** Draw an icon's parts for its anchor, and size the anchor around the drawing and its label. */
  fillIcon(tx, anchor, { ref, item, x, y, size = DEFAULT_ICON_SIZE, label }) {
    const text = iconCaption(item, label);
    const { elements, footprint } = instantiateIcon(item, { x, y, size, label: text });
    const groupId = anchor.groupIds[anchor.groupIds.length - 1];
    Object.assign(anchor, { x, y, width: footprint.width, height: footprint.height });
    anchor.customData = { icon: ref, iconName: item.name, iconSize: size, iconLabel: text };
    for (const el of elements) {
      tx.add({ ...el, groupIds: [...el.groupIds, groupId], frameId: anchor.frameId, customData: { ...el.customData, iconPart: anchor.id } });
    }
    if (text) {
      const caption = textElement({ text, fontSize: 16, textAlign: "center" });
      caption.x = x + (footprint.width - caption.width) / 2;
      caption.y = y + footprint.icon.height + 8;
      Object.assign(caption, { groupIds: [groupId], frameId: anchor.frameId, customData: { iconPart: anchor.id } });
      tx.add(caption);
    }
  }

  /**
   * A chart is built like an icon: an invisible anchor with the agent's id, and the bars, lines
   * and labels as its parts. The anchor keeps the data, so a later patch can redraw the chart.
   */
  createChart(tx, skeleton, ghost) {
    const anchor = {
      ...baseElement("rectangle", { id: skeleton.id }),
      strokeColor: "transparent",
      roughness: 0,
      roundness: null,
      groupIds: [randomId()],
      frameId: skeleton.frameId ?? null,
    };
    const spec = chartSpec(skeleton);
    normalizeChart(spec);
    if (ghost) anchor.version = ghost.version + 1;
    tx.add(anchor);
    this.fillChart(tx, anchor, spec, {
      x: Number(skeleton.x) || 0,
      y: Number(skeleton.y) || 0,
      width: Number(skeleton.width) || DEFAULT_CHART_SIZE.width,
      height: Number(skeleton.height) || DEFAULT_CHART_SIZE.height,
    });
    return anchor;
  }

  fillChart(tx, anchor, spec, box) {
    const { elements } = chartElements(spec, box);
    Object.assign(anchor, box);
    anchor.customData = { chart: spec };
    const groupId = anchor.groupIds[anchor.groupIds.length - 1];
    for (const el of elements) tx.add({ ...el, groupIds: [groupId], frameId: anchor.frameId, customData: { iconPart: anchor.id } });
  }

  /** Move a chart with its parts, or redraw it when its data, title, kind or size changes. */
  patchChart(tx, anchor, skeleton) {
    if (skeleton.frameId !== undefined) anchor.frameId = skeleton.frameId;
    const spec = { ...anchor.customData.chart, ...chartSpec(skeleton) };
    const box = {
      x: Number.isFinite(skeleton.x) ? skeleton.x : anchor.x,
      y: Number.isFinite(skeleton.y) ? skeleton.y : anchor.y,
      width: Number(skeleton.width) || anchor.width,
      height: Number(skeleton.height) || anchor.height,
    };
    if (!same(spec, anchor.customData.chart) || box.width !== anchor.width || box.height !== anchor.height) {
      normalizeChart(spec);
      for (const part of this.iconParts(anchor.id)) tx.change(part.id).isDeleted = true;
      this.fillChart(tx, anchor, spec, box);
      return true;
    }
    const dx = box.x - anchor.x;
    const dy = box.y - anchor.y;
    for (const part of this.iconParts(anchor.id)) {
      const moving = tx.change(part.id);
      moving.x += dx;
      moving.y += dy;
      moving.frameId = anchor.frameId;
    }
    anchor.x = box.x;
    anchor.y = box.y;
    return Boolean(dx || dy);
  }

  iconParts(anchorId) {
    return this.list().filter((el) => el.customData?.iconPart === anchorId);
  }

  /** Move an icon with its parts, or redraw it when its drawing, size or label changes. */
  patchIcon(tx, anchor, skeleton) {
    const data = anchor.customData;
    const x = Number.isFinite(skeleton.x) ? skeleton.x : anchor.x;
    const y = Number.isFinite(skeleton.y) ? skeleton.y : anchor.y;
    if (skeleton.frameId !== undefined) anchor.frameId = skeleton.frameId;
    const label = skeleton.label === undefined ? data.iconLabel : iconCaption(findIcon(skeleton.icon ?? data.icon).item, skeleton.label);
    const size = skeleton.size ?? data.iconSize;
    const redraw = (skeleton.icon !== undefined && skeleton.icon !== data.icon) || size !== data.iconSize || label !== data.iconLabel;
    if (redraw) {
      const found = findIcon(skeleton.icon ?? data.icon);
      for (const part of this.iconParts(anchor.id)) tx.change(part.id).isDeleted = true;
      this.fillIcon(tx, anchor, { ...found, x, y, size, label });
      return true;
    }
    const dx = x - anchor.x;
    const dy = y - anchor.y;
    for (const part of this.iconParts(anchor.id)) {
      const moving = tx.change(part.id);
      moving.x += dx;
      moving.y += dy;
      moving.frameId = anchor.frameId;
    }
    anchor.x = x;
    anchor.y = y;
    return Boolean(dx || dy);
  }

  buildLinear(tx, type, skeleton) {
    const element = linearElement(type, skeleton);
    const planned = Array.isArray(skeleton.route) && skeleton.route.length >= 2;
    if (type === "arrow" && (planned || skeleton.elbow === true)) {
      const start = this.resolveEnd(skeleton.from, "from").shape;
      const end = this.resolveEnd(skeleton.to, "to").shape;
      if (start && end) {
        makeElbow(element);
        this.bind(tx, element, "startBinding", start);
        this.bind(tx, element, "endBinding", end);
        setElbowRoute(element, planned ? skeleton.route.map(asPoint) : elbowRoute(start, end), start, end);
        return element;
      }
    }
    if (Array.isArray(skeleton.points) && skeleton.points.length >= 2) {
      // Absolute waypoints.
      setLinearPoints(element, skeleton.points.map(asPoint));
      return element;
    }
    const ends = [this.resolveEnd(skeleton.from, "from"), this.resolveEnd(skeleton.to, "to")];
    const fallback = [
      { x: element.x, y: element.y },
      { x: element.x + (element.width || 120), y: element.y + (element.height || 0) },
    ];
    setLinearPoints(element, ends.map((end, i) => end.point ?? fallback[i]));
    if (ends[0].shape) this.bind(tx, element, "startBinding", ends[0].shape);
    if (ends[1].shape) this.bind(tx, element, "endBinding", ends[1].shape);
    routeLinear(element, (id) => this.get(id));
    return element;
  }

  resolveEnd(value, name) {
    if (value == null) return {};
    const point = asPoint(value);
    if (point) return { point };
    const shape = this.get(String(value));
    if (!shape) throw new Error(`${name} "${value}" is not an element on the board`);
    if (LINEAR_TYPES.has(shape.type)) throw new Error(`${name} "${value}" is a ${shape.type}; connect to a shape`);
    return { shape, point: { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 } };
  }

  bind(tx, linear, side, shape) {
    this.unbind(tx, linear, side);
    linear[side] = { elementId: shape.id, focus: 0, gap: 6 };
    const target = tx.change(shape.id);
    if (!(target.boundElements ?? []).some((b) => b.id === linear.id)) {
      target.boundElements = [...(target.boundElements ?? []), { type: linear.type, id: linear.id }];
    }
  }

  unbind(tx, linear, side) {
    const previous = linear[side]?.elementId;
    linear[side] = null;
    const other = side === "startBinding" ? linear.endBinding : linear.startBinding;
    if (!previous || other?.elementId === previous) return;
    const target = tx.change(previous);
    if (target?.boundElements) target.boundElements = target.boundElements.filter((b) => b.id !== linear.id);
  }

  /** Apply a short-form patch. Returns true when geometry moved. */
  patch(tx, id, skeleton) {
    const element = tx.change(id);
    if (element.customData?.icon) return this.patchIcon(tx, element, skeleton);
    if (element.customData?.chart) return this.patchChart(tx, element, skeleton);
    const requested = skeleton.type ? normalizeType(skeleton.type) : element.type;
    if (requested !== element.type) throw new Error(`"${id}" is a ${element.type}; erase it to change its type`);
    const before = { x: element.x, y: element.y, width: element.width, height: element.height };

    for (const key of PASSTHROUGH_KEYS) if (skeleton[key] !== undefined && key in element) element[key] = skeleton[key];
    if (skeleton.sharp === true) element.roundness = null;
    if (skeleton.fontFamily !== undefined && element.type === "text") element.fontFamily = fontId(skeleton.fontFamily);
    if (skeleton.fontSize !== undefined && element.type === "text") element.fontSize = skeleton.fontSize;

    if (LINEAR_TYPES.has(element.type)) {
      this.patchLinear(tx, element, skeleton);
    } else {
      for (const key of ["x", "y", "width", "height"]) if (Number.isFinite(skeleton[key])) element[key] = skeleton[key];
    }
    if (element.type === "text" && !element.containerId) this.patchText(element, skeleton);
    if (element.type === "iframe" && skeleton.html !== undefined) {
      element.customData = { ...element.customData, generationData: { status: "done", html: wrapHtml(skeleton.html) } };
    }
    if (skeleton.label !== undefined) this.patchLabel(tx, element, skeleton);
    else if (skeleton.fontSize !== undefined || skeleton.textColor !== undefined) this.patchLabel(tx, element, skeleton, true);

    return ["x", "y", "width", "height"].some((key) => before[key] !== element[key]);
  }

  patchText(element, skeleton) {
    if (skeleton.text === undefined && skeleton.fontSize === undefined && skeleton.fontFamily === undefined) return;
    if (skeleton.text !== undefined) element.originalText = String(skeleton.text);
    const fixedWidth = element.autoResize === false ? element.width : undefined;
    const measured = measureText(element.originalText ?? element.text, element.fontSize, element.fontFamily, fixedWidth);
    element.text = measured.wrapped;
    element.height = measured.height;
    element.lineHeight = measured.lineHeight;
    if (!fixedWidth) element.width = measured.width;
  }

  patchLinear(tx, element, skeleton) {
    if (Array.isArray(skeleton.points) && skeleton.points.length >= 2) {
      this.unbind(tx, element, "startBinding");
      this.unbind(tx, element, "endBinding");
      setLinearPoints(element, skeleton.points.map(asPoint));
      return;
    }
    const points = absolutePoints(element);
    for (const [key, side, index] of [
      ["from", "startBinding", 0],
      ["to", "endBinding", points.length - 1],
    ]) {
      if (skeleton[key] === undefined) continue;
      const end = this.resolveEnd(skeleton[key], key);
      if (end.shape) this.bind(tx, element, side, end.shape);
      else this.unbind(tx, element, side);
      if (end.point) points[index] = end.point;
    }
    if (skeleton.elbow === true && element.type === "arrow") makeElbow(element);
    const planned = Array.isArray(skeleton.route) && skeleton.route.length >= 2;
    if (planned && element.elbowed && element.startBinding && element.endBinding) {
      setElbowRoute(element, skeleton.route.map(asPoint), this.get(element.startBinding.elementId), this.get(element.endBinding.elementId));
    } else if (skeleton.from !== undefined || skeleton.to !== undefined || skeleton.elbow === true) {
      setLinearPoints(element, points.length === 2 ? points : [points[0], points[points.length - 1]]);
      routeLinear(element, (id) => this.get(id));
    } else if (!element.startBinding && !element.endBinding) {
      if (Number.isFinite(skeleton.x)) element.x = skeleton.x;
      if (Number.isFinite(skeleton.y)) element.y = skeleton.y;
    }
  }

  patchLabel(tx, element, skeleton, styleOnly = false) {
    const current = this.labelText(element);
    if (styleOnly && !current) return;
    if (!styleOnly && (skeleton.label === null || skeleton.label === "")) {
      if (current) {
        tx.change(current.id).isDeleted = true;
        element.boundElements = (element.boundElements ?? []).filter((b) => b.id !== current.id);
      }
      return;
    }
    if (!current) {
      const label = tx.add(labelElement(element, skeleton.label, skeleton));
      element.boundElements = [...(element.boundElements ?? []), { type: "text", id: label.id }];
      if (growToFit(element, label)) this.grown.add(element.id);
      return;
    }
    const label = tx.change(current.id);
    if (!styleOnly) label.originalText = String(skeleton.label);
    if (skeleton.fontSize !== undefined) label.fontSize = skeleton.fontSize;
    if (skeleton.fontFamily !== undefined) label.fontFamily = fontId(skeleton.fontFamily);
    if (skeleton.textColor !== undefined) label.strokeColor = skeleton.textColor;
    layoutLabel(label, element);
    if (growToFit(element, label)) this.grown.add(element.id);
  }

  /** After an agent moves or resizes a shape, keep its label centered and its arrows attached. */
  relayoutDependents(tx, id, moved = new Map(), routed = new Set()) {
    const element = this.get(id);
    if (!element) return;
    for (const bound of element.boundElements ?? []) {
      const dependent = this.get(bound.id);
      if (!dependent) continue;
      if (bound.type === "text") layoutLabel(tx.change(dependent.id), element);
      else if (LINEAR_TYPES.has(dependent.type)) {
        if (routed.has(dependent.id)) continue;
        const linear = tx.change(dependent.id);
        // Both ends moved by the same amount: slide the arrow and keep its route.
        const a = moved.get(linear.startBinding?.elementId);
        const b = moved.get(linear.endBinding?.elementId);
        if (a && b && Math.abs(a.dx - b.dx) < 0.5 && Math.abs(a.dy - b.dy) < 0.5) {
          if (linear.startBinding.elementId === id || linear.startBinding.elementId === linear.endBinding.elementId) {
            linear.x += a.dx;
            linear.y += a.dy;
            const label = this.labelText(linear);
            if (label) layoutLabel(tx.change(label.id), linear);
          }
          continue;
        }
        if (routeLinear(linear, (other) => this.get(other))) {
          const label = this.labelText(linear);
          if (label) layoutLabel(tx.change(label.id), linear);
        }
      }
    }
    if (LINEAR_TYPES.has(element.type)) {
      const label = this.labelText(element);
      if (label) layoutLabel(tx.change(label.id), element);
    }
  }

  erase(ids) {
    const targets = ids === "all" ? this.list().map((el) => el.id) : ids;
    const erased = [];
    const { changed } = this.transaction((tx) => {
      const remove = (id) => {
        const element = this.get(id);
        if (!element) return;
        tx.change(id).isDeleted = true;
        erased.push(id);
        for (const part of this.iconParts(id)) tx.change(part.id).isDeleted = true;
        for (const bound of element.boundElements ?? []) {
          const dependent = this.get(bound.id);
          if (!dependent) continue;
          if (bound.type === "text") tx.change(dependent.id).isDeleted = true;
          else {
            const linear = tx.change(dependent.id);
            if (linear.startBinding?.elementId === id) linear.startBinding = null;
            if (linear.endBinding?.elementId === id) linear.endBinding = null;
          }
        }
        for (const side of ["startBinding", "endBinding"]) {
          const shape = element[side] && this.get(element[side].elementId);
          if (shape) {
            const target = tx.change(shape.id);
            target.boundElements = (target.boundElements ?? []).filter((b) => b.id !== id);
          }
        }
        const container = element.containerId && this.get(element.containerId);
        if (container) {
          const target = tx.change(container.id);
          target.boundElements = (target.boundElements ?? []).filter((b) => b.id !== id);
        }
        if (element.type === "frame") {
          for (const child of this.list()) if (child.frameId === id) tx.change(child.id).frameId = null;
        }
      };
      for (const id of targets) remove(id);
    });
    return { erased, changed };
  }

  /** Take finished Excalidraw elements produced for the agent (a Mermaid conversion). */
  ingest(elements) {
    const { changed } = this.transaction((tx) => {
      for (const element of elements) {
        if (!element?.id || this.elements.has(element.id)) continue;
        tx.add({ ...element, index: null });
      }
    });
    return { changed };
  }

  /** Replace the scene with a saved list of elements, as an agent write. */
  replaceWith(elements) {
    const keep = new Set(elements.map((el) => el.id));
    const { changed } = this.transaction((tx) => {
      for (const element of this.list()) if (!keep.has(element.id)) tx.change(element.id).isDeleted = true;
      for (const saved of elements) {
        const current = this.elements.get(saved.id);
        if (!current) {
          tx.add({ ...clone(saved), index: null });
          continue;
        }
        const target = tx.change(saved.id);
        const { version, versionNonce, updated, index } = target;
        Object.assign(target, clone(saved), { version, versionNonce, updated, index, isDeleted: false });
      }
    });
    return { changed };
  }

  // ---- user edits ---------------------------------------------------------

  /** Accept element copies from a browser tab. The higher version wins, as in Excalidraw collaboration. */
  applyUserPatch(elements) {
    const accepted = [];
    const rejected = [];
    for (const incoming of elements ?? []) {
      if (!incoming?.id || typeof incoming.version !== "number") continue;
      const stored = this.elements.get(incoming.id);
      const wins =
        !stored ||
        incoming.version > stored.version ||
        (incoming.version === stored.version && incoming.versionNonce < stored.versionNonce);
      if (wins) {
        this.elements.set(incoming.id, incoming);
        accepted.push(incoming);
      } else if (incoming.version !== stored.version || incoming.versionNonce !== stored.versionNonce) {
        // The sender holds a losing copy. It gets the stored one back.
        rejected.push(stored);
      }
    }
    return { accepted, rejected };
  }

  /**
   * Put a saved scene back because the user asked for it. Unlike replaceWith this leaves the
   * baseline alone, so the agent is told what the user undid.
   */
  revertTo(elements) {
    const keep = new Set(elements.map((el) => el.id));
    const changed = [];
    const now = Date.now();
    for (const element of this.list()) {
      if (keep.has(element.id)) continue;
      element.isDeleted = true;
      changed.push(touch(element, now));
    }
    for (const saved of elements) {
      const current = this.elements.get(saved.id);
      if (current && !current.isDeleted && same({ ...current, version: 0, versionNonce: 0, updated: 0, index: 0 }, { ...saved, version: 0, versionNonce: 0, updated: 0, index: 0 })) continue;
      const restored = { ...clone(saved), isDeleted: false, index: current?.index ?? saved.index ?? null, version: Math.max(current?.version ?? 0, saved.version ?? 0) };
      this.elements.set(saved.id, touch(restored, now));
      changed.push(restored);
    }
    this.repairIndices();
    return { changed };
  }

  /** The agent now knows the current scene. */
  markSeen() {
    this.baseline = new Map(this.list().map((el) => [el.id, clone(el)]));
  }
}
