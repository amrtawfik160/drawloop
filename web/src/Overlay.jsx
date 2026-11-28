import { useEffect, useRef, useState } from "react";
import { NoteIcon } from "./icons.jsx";

const AGENT_MARK_MS = 2800;

function extent(element) {
  if (element.points?.length) {
    const xs = element.points.map((p) => p[0]);
    const ys = element.points.map((p) => p[1]);
    return [element.x + Math.min(...xs), element.y + Math.min(...ys), element.x + Math.max(...xs), element.y + Math.max(...ys)];
  }
  return [element.x, element.y, element.x + element.width, element.y + element.height];
}

function union(elements) {
  if (!elements.length) return null;
  const boxes = elements.map(extent);
  return [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
}

/**
 * Marks drawn over the canvas, in screen pixels: what the agent just changed, what a chat chip
 * points at, and a button on the current selection that starts a note about it.
 * It listens to Excalidraw itself, so panning the board never re-renders the rest of the app.
 */
export function Overlay({ api, agentMarks, hoverIds, canNote, onNote, onExpire }) {
  const [frame, setFrame] = useState({ boxes: [], pill: null });
  const latest = useRef({ agentMarks, hoverIds, canNote });
  latest.current = { agentMarks, hoverIds, canNote };
  const scheduled = useRef(0);

  const recompute = () => {
    scheduled.current = 0;
    if (!api) return;
    const { agentMarks: marks, hoverIds: hover, canNote: showPill } = latest.current;
    const state = api.getAppState();
    const zoom = state.zoom.value;
    const toScreen = (box, pad) => ({
      left: (box[0] + state.scrollX) * zoom - pad,
      top: (box[1] + state.scrollY) * zoom - pad,
      width: (box[2] - box[0]) * zoom + pad * 2,
      height: (box[3] - box[1]) * zoom + pad * 2,
    });
    const selected = Object.keys(state.selectedElementIds ?? {}).filter((id) => state.selectedElementIds[id]);
    const needElements = marks.length || hover?.length || (showPill && selected.length);
    const byId = needElements ? new Map(api.getSceneElements().map((el) => [el.id, el])) : new Map();
    const pick = (ids) => ids.map((id) => byId.get(id)).filter((el) => el && !(el.type === "text" && el.containerId));

    const boxes = [];
    for (const mark of marks) {
      const elements = pick(mark.ids);
      // A few changes get a box each. A large redraw gets one box around all of it.
      const groups = elements.length <= 6 ? elements.map((el) => [el]) : [elements];
      groups.forEach((group, i) => {
        const box = union(group);
        if (box) boxes.push({ key: `${mark.key}-${i}`, kind: "agent", flag: i === 0, ...toScreen(box, 7) });
      });
    }
    for (const element of pick(hover ?? [])) {
      boxes.push({ key: `hover-${element.id}`, kind: "hover", ...toScreen(extent(element), 6) });
    }

    let pill = null;
    const busy = state.selectedElementsAreBeingDragged || state.editingTextElement || state.newElement || state.isResizing || state.isRotating || state.multiElement;
    if (showPill && selected.length && !busy && state.activeTool?.type === "selection") {
      const box = union(pick(selected));
      if (box) {
        // Above the top right corner: clear of the shape, its label and the rotation handle.
        const screen = toScreen(box, 0);
        const canvas = api.getAppState();
        pill = {
          left: Math.min(Math.max(screen.left + screen.width + 10, 70), canvas.width - 70),
          top: Math.min(Math.max(screen.top - 40, 70), canvas.height - 50),
        };
      }
    }
    const next = { boxes, pill };
    setFrame((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  };

  const schedule = () => {
    if (!scheduled.current) scheduled.current = requestAnimationFrame(recompute);
  };

  useEffect(() => {
    if (!api) return undefined;
    const stopChange = api.onChange(schedule);
    const stopScroll = api.onScrollChange(schedule);
    return () => {
      stopChange();
      stopScroll();
      cancelAnimationFrame(scheduled.current);
      scheduled.current = 0;
    };
  }, [api]);

  useEffect(schedule, [agentMarks, hoverIds, canNote]);

  useEffect(() => {
    if (!agentMarks.length) return undefined;
    const timer = setTimeout(() => onExpire(Date.now() - AGENT_MARK_MS), 400);
    return () => clearTimeout(timer);
  }, [agentMarks, onExpire]);

  return (
    <div className="dl-overlay" aria-hidden={frame.pill ? undefined : true}>
      {frame.boxes.map((box) => (
        <div key={box.key} className={`dl-mark dl-mark-${box.kind}`} style={{ left: box.left, top: box.top, width: box.width, height: box.height }}>
          {box.flag ? <span className="dl-mark-flag">Agent</span> : null}
        </div>
      ))}
      {frame.pill ? (
        <button type="button" className="dl-note-pill" style={{ left: frame.pill.left, top: frame.pill.top }} onClick={onNote}>
          <NoteIcon />
          Note to agent
        </button>
      ) : null}
    </div>
  );
}

export { AGENT_MARK_MS };
