import { LINEAR_TYPES, center, htmlOf } from "./skeleton.js";

const STYLE_KEYS = ["strokeColor", "backgroundColor", "fillStyle", "strokeWidth", "strokeStyle", "opacity", "fontSize", "locked"];
const MAX_LINES = 60;

const round = (n) => Math.round(n);
const signed = (n) => (n >= 0 ? `+${round(n)}` : `${round(n)}`);
const short = (text, max = 48) => {
  const flat = String(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** A piece of an icon's drawing. It is never named or reported: its icon is. */
export const isIconPart = (element) => Boolean(element?.customData?.iconPart);

export function labelOf(element, map) {
  if (!element) return "";
  if (element.customData?.icon) return element.customData.iconLabel || element.customData.iconName || "";
  if (element.customData?.chart) return element.customData.chart.title || "";
  if (element.type === "text") return element.originalText ?? element.text ?? "";
  if (element.type === "frame") return element.name ?? "";
  const bound = (element.boundElements ?? []).find((b) => b.type === "text");
  const text = bound ? map.get(bound.id) : null;
  if (text && !text.isDeleted) return text.originalText ?? text.text ?? "";
  return TITLED_TYPES.has(element.type) ? innerTitle(element, map) : "";
}

const TITLED_TYPES = new Set(["rectangle", "ellipse", "diamond"]);

/**
 * Many diagrams put free text on a box instead of binding a label to it.
 * The topmost such text inside the box is its title.
 */
function innerTitle(shape, map) {
  let title = null;
  for (const el of map.values()) {
    if (el.type !== "text" || el.isDeleted || el.containerId) continue;
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    if (cx < shape.x || cx > shape.x + shape.width || cy < shape.y || cy > shape.y + shape.height) continue;
    if (!title || el.y < title.y) title = el;
  }
  return title ? (title.originalText ?? title.text ?? "") : "";
}

export function kindOf(element) {
  if (element.customData?.icon) return "icon";
  if (element.customData?.chart) return "chart";
  if (element.type === "iframe") return "html card";
  if (element.type === "freedraw") return "freehand stroke";
  return element.type;
}

/** `rectangle "API" (api)`: the one way an element is named to the agent. */
export function nameOf(element, map) {
  const label = labelOf(element, map);
  return `${kindOf(element)}${label ? ` "${short(label)}"` : ""} (${element.id})`;
}

/** Elements that are reported through another element: a label through its shape, an icon's parts through the icon. */
function isBoundText(element, map) {
  return isIconPart(element) || (element.type === "text" && element.containerId && map.has(element.containerId));
}

/** The outermost group an element belongs to, as Excalidraw orders them. */
const outerGroup = (element) => element.groupIds?.[element.groupIds.length - 1] ?? null;

function endName(binding, map) {
  const target = binding ? map.get(binding.elementId) : null;
  return target ? labelOf(target, map) || target.id : "nothing";
}

function connection(element, map) {
  return `${endName(element.startBinding, map)} → ${endName(element.endBinding, map)}`;
}

function contains(outer, point) {
  return point.x >= outer.x && point.x <= outer.x + outer.width && point.y >= outer.y && point.y <= outer.y + outer.height;
}

/** What a hand-drawn mark sits on: the elements whose centers fall inside it, or the one an arrow ends at. */
function annotationTargets(element, map) {
  const others = [...map.values()].filter(
    (el) => el.id !== element.id && !el.isDeleted && !isBoundText(el, map) && !LINEAR_TYPES.has(el.type) && el.type !== "freedraw",
  );
  if (LINEAR_TYPES.has(element.type)) {
    if (element.startBinding || element.endBinding) return [];
    const last = element.points?.[element.points.length - 1] ?? [0, 0];
    const tip = { x: element.x + last[0], y: element.y + last[1] };
    const hit = others.find((el) => contains({ x: el.x - 40, y: el.y - 40, width: el.width + 80, height: el.height + 80 }, tip));
    return hit ? [hit] : [];
  }
  return others.filter((el) => contains(element, center(el)) && el.width * el.height < element.width * element.height).slice(0, 5);
}

function describeAdded(element, map) {
  const where = `at (${round(element.x)}, ${round(element.y)})`;
  if (LINEAR_TYPES.has(element.type)) {
    const label = labelOf(element, map);
    const bound = element.startBinding || element.endBinding;
    const targets = annotationTargets(element, map);
    const tail = bound ? `: ${connection(element, map)}` : targets.length ? `, pointing at ${nameOf(targets[0], map)}` : ` ${where}`;
    return `Added ${element.type}${label ? ` "${short(label)}"` : ""} (${element.id})${tail}`;
  }
  const unlabeled = !labelOf(element, map);
  const marks = element.type === "freedraw" || (unlabeled && ["ellipse", "rectangle"].includes(element.type));
  const targets = marks ? annotationTargets(element, map) : [];
  const around = targets.length ? `, around ${targets.map((t) => nameOf(t, map)).join(", ")}` : "";
  const size = element.type === "text" ? "" : ` ${round(element.width)}x${round(element.height)}`;
  return `Added ${nameOf(element, map)} ${where}${size}${around}`;
}

/**
 * What changed between the scene the agent last knew (`base`) and the scene now (`current`).
 * Both are Maps of id to element. Deleted elements count as absent.
 */
export function diffScenes(base, current) {
  const live = new Map([...current].filter(([, el]) => !el.isDeleted));
  const lines = [];
  const added = [];
  const removed = [];
  const changed = [];
  const moves = new Map();

  // A library item or a pasted drawing arrives as one group of many elements. It gets one line.
  const arrivals = [...live].filter(([id, element]) => !base.has(id) && !isBoundText(element, live)).map(([, element]) => element);
  const groups = new Map();
  for (const element of arrivals) {
    const group = outerGroup(element);
    if (group) groups.set(group, [...(groups.get(group) ?? []), element]);
  }
  const reported = new Set();
  for (const element of arrivals) {
    added.push(element.id);
    const members = groups.get(outerGroup(element)) ?? [];
    if (members.length < 3) {
      lines.push(describeAdded(element, live));
      continue;
    }
    if (reported.has(outerGroup(element))) continue;
    reported.add(outerGroup(element));
    const minX = Math.min(...members.map((el) => el.x));
    const minY = Math.min(...members.map((el) => el.y));
    const words = members.filter((el) => el.type === "text" && el.text).map((el) => short(el.text, 30)).slice(0, 3);
    lines.push(
      `Added a drawing of ${members.length} grouped elements at (${round(minX)}, ${round(minY)})${words.length ? `, with the text ${words.map((w) => `"${w}"`).join(", ")}` : ""}. Its elements: ${members.slice(0, 3).map((el) => el.id).join(", ")}${members.length > 3 ? ", and more" : ""}`,
    );
  }
  for (const [id, element] of base) {
    if (live.has(id) || isBoundText(element, base)) continue;
    removed.push(id);
    lines.push(`Deleted ${nameOf(element, base)}`);
  }
  let regrouped = 0;
  for (const [id, now] of live) {
    const was = base.get(id);
    if (!was || isBoundText(now, live)) continue;
    const notes = [];
    const oldLabel = labelOf(was, base);
    const newLabel = labelOf(now, live);
    if (oldLabel !== newLabel) {
      const verb = now.type === "text" ? "Edited text" : `Relabeled ${kindOf(now)}`;
      notes.push(`${verb} (${id}): "${short(oldLabel)}" → "${short(newLabel)}"`);
    }
    if (LINEAR_TYPES.has(now.type)) {
      const rebound =
        was.startBinding?.elementId !== now.startBinding?.elementId || was.endBinding?.elementId !== now.endBinding?.elementId;
      if (rebound) notes.push(`Reconnected ${nameOf(now, live)}: ${connection(was, base)} became ${connection(now, live)}`);
      else if (!now.startBinding && !now.endBinding && JSON.stringify([was.x, was.y, was.points]) !== JSON.stringify([now.x, now.y, now.points])) {
        notes.push(`Reshaped ${nameOf(now, live)}`);
      }
    } else {
      const dx = now.x - was.x;
      const dy = now.y - was.y;
      const resized = now.type !== "text" && (Math.abs(now.width - was.width) >= 1 || Math.abs(now.height - was.height) >= 1);
      if (resized) notes.push(`Resized ${nameOf(now, live)} from ${round(was.width)}x${round(was.height)} to ${round(now.width)}x${round(now.height)}`);
      else if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
        const key = `${round(dx)},${round(dy)}`;
        if (!moves.has(key)) moves.set(key, []);
        moves.get(key).push(now);
        changed.push(id);
      }
    }
    const styles = STYLE_KEYS.filter((key) => was[key] !== now[key]).map((key) => `${key} ${was[key]} → ${now[key]}`);
    if (styles.length) notes.push(`Restyled ${nameOf(now, live)}: ${styles.join(", ")}`);
    if (was.frameId !== now.frameId) {
      notes.push(now.frameId ? `Put ${nameOf(now, live)} in frame ${nameOf(live.get(now.frameId) ?? { type: "frame", id: now.frameId }, live)}` : `Took ${nameOf(now, live)} out of its frame`);
    }
    if (htmlOf(was) !== htmlOf(now)) notes.push(`Changed the HTML of ${nameOf(now, live)}`);
    if (JSON.stringify(was.groupIds ?? []) !== JSON.stringify(now.groupIds ?? [])) regrouped += 1;
    if (notes.length) {
      if (!changed.includes(id)) changed.push(id);
      lines.push(...notes);
    }
  }
  for (const [key, elements] of moves) {
    const [dx, dy] = key.split(",").map(Number);
    const delta = `by (${signed(dx)}, ${signed(dy)})`;
    if (elements.length === 1) {
      const [el] = elements;
      lines.push(`Moved ${nameOf(el, live)} ${delta} to (${round(el.x)}, ${round(el.y)})`);
    } else {
      const names = elements.slice(0, 6).map((el) => nameOf(el, live)).join(", ");
      lines.push(`Moved ${elements.length} elements together ${delta}: ${names}${elements.length > 6 ? ", and more" : ""}`);
    }
  }
  if (regrouped) lines.push(`Changed the grouping of ${regrouped} element${regrouped === 1 ? "" : "s"}`);

  const summary = lines.slice(0, MAX_LINES);
  if (lines.length > MAX_LINES) summary.push(`and ${lines.length - MAX_LINES} more changes; run look for the full board`);
  return { count: lines.length, summary, added, removed, changed };
}
