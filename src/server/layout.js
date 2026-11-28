// Automatic layout for draw: the agent names shapes and arrows, ELK decides where they go.
// Frames become groups, arrows become right-angle routes, and arrow labels get room.
import { DEFAULT_CHART_SIZE } from "./chart.js";
import { DEFAULT_ICON_SIZE, findIcon, iconCaption, iconFootprint } from "./library.js";
import {
  centerRouteOn,
  ARROW_GAP,
  LINEAR_TYPES,
  SHAPE_TYPES,
  fontId,
  growToFit,
  labelElement,
  measureText,
  normalizeType,
  shapeElement,
} from "./skeleton.js";

const DIRECTIONS = { right: "RIGHT", down: "DOWN", left: "LEFT", up: "UP" };
const FRAME_PADDING = "[top=56,left=36,bottom=36,right=36]";

let elkInstance = null;
async function elk() {
  if (!elkInstance) {
    const { default: ELK } = await import("elkjs/lib/elk.bundled.js");
    elkInstance = new ELK();
  }
  return elkInstance;
}

// If the tuned options ever fail on a graph, the plain ones are tried before giving up.
function options(direction, plain = false) {
  const base = {
    "elk.algorithm": "layered",
    "elk.direction": direction,
    "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    "elk.edgeRouting": "ORTHOGONAL",
    "elk.padding": FRAME_PADDING,
  };
  if (plain) return base;
  return {
    ...base,
    "elk.edgeLabels.inline": "true",
    "elk.spacing.nodeNode": "48",
    "elk.spacing.edgeNode": "28",
    "elk.spacing.edgeEdge": "18",
    "elk.spacing.edgeLabel": "8",
    "elk.spacing.componentComponent": "70",
    "elk.layered.spacing.nodeNodeBetweenLayers": "60",
    "elk.layered.spacing.edgeNodeBetweenLayers": "30",
  };
}

/** The size an element will have once drawn, so ELK reserves exactly that much room. */
function sizeOf(board, skeleton, type) {
  const existing = skeleton.id ? board.get(skeleton.id) : null;
  if (existing && skeleton.label === undefined && skeleton.text === undefined) {
    return { width: skeleton.width ?? existing.width, height: skeleton.height ?? existing.height };
  }
  if (type === "icon") {
    const { item } = findIcon(skeleton.icon ?? "");
    const { width, height } = iconFootprint(item, skeleton.size ?? DEFAULT_ICON_SIZE, iconCaption(item, skeleton.label));
    return { width, height };
  }
  if (type === "chart") return { width: skeleton.width ?? existing?.width ?? DEFAULT_CHART_SIZE.width, height: skeleton.height ?? existing?.height ?? DEFAULT_CHART_SIZE.height };
  if (type === "text") {
    const text = skeleton.text ?? existing?.originalText ?? "";
    const measured = measureText(text, skeleton.fontSize ?? existing?.fontSize ?? 20, fontId(skeleton.fontFamily), skeleton.width);
    return { width: skeleton.width ?? measured.width, height: measured.height };
  }
  if (type === "iframe") return { width: skeleton.width ?? existing?.width ?? 480, height: skeleton.height ?? existing?.height ?? 320 };
  if (SHAPE_TYPES.has(type)) {
    const label = skeleton.label ?? (existing ? board.labelText(existing)?.originalText : undefined);
    const shape = shapeElement(type, { ...skeleton, width: skeleton.width ?? existing?.width, height: skeleton.height ?? existing?.height, label });
    if (label) growToFit(shape, labelElement(shape, label, skeleton));
    return { width: shape.width, height: shape.height };
  }
  return { width: skeleton.width ?? existing?.width ?? 160, height: skeleton.height ?? existing?.height ?? 80 };
}

/**
 * The arrows that close a loop, found by walking the arrows in the order the agent listed them.
 * A diagram is listed in the direction it flows, so the arrow that returns to an earlier step is
 * the one to lay out backwards. Left to itself the layout engine may break the loop at a forward
 * arrow instead, and then the whole flow runs the wrong way.
 */
function loopClosers(nodeIds, edges) {
  const out = new Map(nodeIds.map((id) => [id, []]));
  for (const edge of edges) out.get(edge.from).push(edge);
  const state = new Map();
  const closers = new Set();
  const visit = (id) => {
    state.set(id, "open");
    for (const edge of out.get(id)) {
      if (state.get(edge.to) === "open") closers.add(edge.id);
      else if (!state.has(edge.to)) visit(edge.to);
    }
    state.set(id, "done");
  };
  for (const id of nodeIds) if (!state.has(id)) visit(id);
  return closers;
}

function bounds(elements) {
  if (!elements.length) return null;
  return {
    minX: Math.min(...elements.map((el) => el.x)),
    minY: Math.min(...elements.map((el) => el.y)),
    maxX: Math.max(...elements.map((el) => el.x + el.width)),
    maxY: Math.max(...elements.map((el) => el.y + el.height)),
  };
}

/**
 * Give every element in the call that has no x and y a position, and every arrow between two of
 * them a route. Elements with x and y stay where the agent put them. Returns new skeletons.
 */
export async function planLayout(board, skeletons, direction = "right", origin = null) {
  const elkDirection = DIRECTIONS[String(direction).toLowerCase()];
  if (!elkDirection) throw new Error(`layout must be one of ${Object.keys(DIRECTIONS).join(", ")}`);
  const input = skeletons.filter((s) => s && typeof s === "object").map((s) => ({ ...s }));
  const typeOf = (s) => normalizeType(s.type ?? board.get(s.id)?.type);
  const placed = (s) => Number.isFinite(s.x) && Number.isFinite(s.y);

  let auto = 0;
  const nodes = new Map();
  for (const skeleton of input) {
    const type = typeOf(skeleton);
    if (LINEAR_TYPES.has(type) || placed(skeleton)) continue;
    skeleton.id ??= `n${Date.now().toString(36)}${(auto += 1)}`;
    nodes.set(skeleton.id, { skeleton, type, children: [] });
  }
  if (!nodes.size) return input;

  const roots = [];
  for (const node of nodes.values()) {
    const parent = nodes.get(node.skeleton.frameId ?? board.get(node.skeleton.id)?.frameId);
    if (parent && parent.type === "frame" && parent !== node) parent.children.push(node);
    else roots.push(node);
  }
  // Sizes are worked out before the engine runs, so a problem with the input, such as an icon
  // from a library that is not installed, reaches the agent in its own words.
  for (const node of nodes.values()) {
    if (node.type !== "frame") node.size = sizeOf(board, node.skeleton, node.type);
  }
  let plain = false;
  const toElk = (node) => {
    if (node.type === "frame") {
      return {
        id: node.skeleton.id,
        layoutOptions: options(elkDirection, plain),
        children: node.children.map(toElk),
        ...(node.children.length ? {} : { width: node.skeleton.width ?? 400, height: node.skeleton.height ?? 300 }),
      };
    }
    return { id: node.skeleton.id, ...node.size };
  };

  const edges = [];
  for (const skeleton of input) {
    if (typeOf(skeleton) !== "arrow" || Array.isArray(skeleton.points)) continue;
    const existing = skeleton.id ? board.get(skeleton.id) : null;
    const from = skeleton.from ?? existing?.startBinding?.elementId;
    const to = skeleton.to ?? existing?.endBinding?.elementId;
    if (typeof from !== "string" || typeof to !== "string" || !nodes.has(from) || !nodes.has(to) || from === to) continue;
    skeleton.id ??= `e${Date.now().toString(36)}${(auto += 1)}`;
    const labelText = skeleton.label ?? (existing ? board.labelText(existing)?.originalText : "");
    const label = labelText ? measureText(labelText, skeleton.fontSize ?? 16, fontId(skeleton.fontFamily)) : null;
    edges.push({
      id: skeleton.id,
      skeleton,
      from,
      to,
      elk: {
        id: skeleton.id,
        sources: [from],
        targets: [to],
        ...(label ? { labels: [{ text: labelText, width: label.width + 16, height: label.height + 8 }] } : {}),
      },
    });
  }

  // An arrow that closes a loop is given to the engine reversed, and its route is turned back after.
  const closers = loopClosers([...nodes.keys()], edges);
  for (const edge of edges) {
    if (closers.has(edge.id)) Object.assign(edge.elk, { sources: [edge.to], targets: [edge.from] });
  }

  const engine = await elk();
  const run = () =>
    engine.layout({
      id: "root",
      layoutOptions: {
        ...options(elkDirection, plain),
        "elk.padding": "[top=0,left=0,bottom=0,right=0]",
        // Keep groups and rows in the order the agent listed them. ELK 0.9 crashes when this
        // is also set on a nested group, so it goes on the root only.
        ...(plain ? {} : { "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES" }),
      },
      children: roots.map(toElk),
      edges: edges.map((edge) => structuredClone(edge.elk)),
    });
  let graph;
  try {
    graph = await run();
  } catch {
    plain = true;
    try {
      graph = await run();
    } catch (error) {
      throw new Error(`layout failed on this diagram (${error.message}). Draw it with x and y on each element`);
    }
  }

  // ELK positions are relative to the parent group. Walk the tree to make them absolute.
  const absolute = new Map([["root", { x: 0, y: 0 }]]);
  const walk = (node, offset) => {
    for (const child of node.children ?? []) {
      const position = { x: offset.x + child.x, y: offset.y + child.y, width: child.width, height: child.height };
      absolute.set(child.id, position);
      walk(child, position);
    }
  };
  walk(graph, { x: 0, y: 0 });

  // Where the block goes: where these elements already were, else beside what is on the board.
  const laidIds = new Set(nodes.keys());
  const before = bounds([...laidIds].map((id) => board.get(id)).filter(Boolean));
  const others = bounds(board.list().filter((el) => !laidIds.has(el.id) && !el.containerId && !LINEAR_TYPES.has(el.type)));
  const anchor = origin ?? (before ? { x: before.minX, y: before.minY } : others ? { x: others.maxX + 120, y: others.minY } : { x: 100, y: 100 });
  // A title the agent placed by hand in the same call stays clear: the block starts below it,
  // with room for a frame's name above the frame.
  if (!origin && !before) {
    const pinned = input.filter((s) => !LINEAR_TYPES.has(typeOf(s)) && placed(s) && !nodes.has(s.id));
    const bottoms = pinned.filter((s) => s.x < anchor.x + 800).map((s) => s.y + sizeOf(board, s, typeOf(s)).height);
    if (bottoms.length) anchor.y = Math.max(anchor.y, Math.max(...bottoms) + 48);
  }

  for (const [id, node] of nodes) {
    const position = absolute.get(id);
    if (!position) continue;
    node.skeleton.x = Math.round(anchor.x + position.x);
    node.skeleton.y = Math.round(anchor.y + position.y);
    node.skeleton.width = Math.round(position.width);
    node.skeleton.height = Math.round(position.height);
  }

  // Move an end point off the shape's border, toward the next point of the route.
  const pullOut = (end, next) => {
    const length = Math.hypot(next.x - end.x, next.y - end.y) || 1;
    return { x: end.x + ((next.x - end.x) / length) * ARROW_GAP, y: end.y + ((next.y - end.y) / length) * ARROW_GAP };
  };
  const routed = new Map((graph.edges ?? []).map((edge) => [edge.id, edge]));
  for (const edge of edges) {
    const result = routed.get(edge.id);
    const section = result?.sections?.[0];
    if (!section) continue;
    const base = absolute.get(result.container ?? "root") ?? { x: 0, y: 0 };
    const points = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint].map((p) => ({
      x: anchor.x + base.x + p.x,
      y: anchor.y + base.y + p.y,
    }));
    if (closers.has(edge.id)) points.reverse();
    // ELK ends an edge on the shape's border. Excalidraw arrows stop a few pixels short of it.
    points[0] = pullOut(points[0], points[1]);
    points[points.length - 1] = pullOut(points[points.length - 1], points[points.length - 2]);
    // Put the label where the layout kept room for it, clear of the other arrows.
    const label = result.labels?.[0];
    const placed = label ? centerRouteOn(points, { x: anchor.x + base.x + label.x + label.width / 2, y: anchor.y + base.y + label.y + label.height / 2 }) : points;
    edge.skeleton.from = edge.from;
    edge.skeleton.to = edge.to;
    edge.skeleton.route = placed;
  }

  // A block that grew pushes what sits below it or to its right, so nothing ends up underneath.
  if (before) {
    const after = bounds([...nodes.values()].map((node) => node.skeleton));
    const growX = Math.max(0, Math.round(after.maxX - before.maxX));
    const growY = Math.max(0, Math.round(after.maxY - before.maxY));
    const named = new Set(input.map((s) => s.id));
    for (const element of growX || growY ? board.list() : []) {
      if (named.has(element.id) || element.containerId || element.startBinding || element.endBinding) continue;
      const dx = element.x >= before.maxX - 1 ? growX : 0;
      const dy = element.y >= before.maxY - 1 ? growY : 0;
      if (dx || dy) input.push({ id: element.id, x: element.x + dx, y: element.y + dy });
    }
  }
  return input;
}
