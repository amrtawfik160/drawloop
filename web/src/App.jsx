import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chat } from "./Chat.jsx";
import { Overlay } from "./Overlay.jsx";
import { AgentMark, ChatIcon, CloseIcon } from "./icons.jsx";
import { BoardSync } from "./sync.js";

const UI_OPTIONS = { canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: true } };
const KIND = { iframe: "html card", freedraw: "freehand stroke" };
const TITLED = new Set(["rectangle", "ellipse", "diamond"]);
const MIN_CHAT = 320;
const MAX_CHAT = 640;

function stored(key, fallback) {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function store(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked. The setting then lasts for this page only.
  }
}

/** A shape's name: its bound label, or the topmost free text placed inside it. */
function labelOf(element, elements) {
  if (element.type === "text") return element.text;
  if (element.type === "frame") return element.name;
  const bound = (element.boundElements ?? []).find((b) => b.type === "text");
  if (bound && elements.get(bound.id)) return elements.get(bound.id).text;
  if (!TITLED.has(element.type)) return "";
  let title = null;
  for (const el of elements.values()) {
    if (el.type !== "text" || el.containerId) continue;
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    if (cx < element.x || cx > element.x + element.width || cy < element.y || cy > element.y + element.height) continue;
    if (!title || el.y < title.y) title = el;
  }
  return title?.text ?? "";
}

/** The selected elements as the chat names them. A selected label counts as its shape. */
function describeTargets(api, ids) {
  if (!api || !ids.length) return [];
  const elements = new Map(api.getSceneElements().map((el) => [el.id, el]));
  const seen = new Set();
  const targets = [];
  for (const id of ids) {
    let element = elements.get(id);
    if (element?.type === "text" && element.containerId) element = elements.get(element.containerId);
    if (!element || seen.has(element.id)) continue;
    seen.add(element.id);
    targets.push({
      id: element.id,
      type: element.type,
      kind: KIND[element.type] ?? element.type,
      label: (labelOf(element, elements) ?? "").replace(/\s+/g, " ").slice(0, 60),
    });
  }
  return targets;
}

export default function App() {
  const [api, setApi] = useState(null);
  const [connected, setConnected] = useState(false);
  const [board, setBoard] = useState(null);
  const [messages, setMessages] = useState([]);
  const [presence, setPresence] = useState("away");
  const [pending, setPending] = useState({ count: 0, summary: [] });
  const [targets, setTargets] = useState([]);
  const [theme, setTheme] = useState(() => stored("drawloop-theme", window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  const [chatOpen, setChatOpen] = useState(() => stored("drawloop-chat", window.innerWidth > 760 ? "open" : "closed") === "open");
  const [chatWidth, setChatWidth] = useState(() => Math.min(MAX_CHAT, Math.max(MIN_CHAT, Number(stored("drawloop-chat-width", "392")) || 392)));
  const [follow, setFollow] = useState(() => stored("drawloop-follow", "off") === "on");
  const [toast, setToast] = useState(null);
  const [agentMarks, setAgentMarks] = useState([]);
  const [hoverIds, setHoverIds] = useState(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const followRef = useRef(follow);
  const chatOpenRef = useRef(chatOpen);
  followRef.current = follow;
  chatOpenRef.current = chatOpen;

  const sync = useMemo(
    () =>
      new BoardSync({
        onStatus: setConnected,
        onInit: (init) => {
          setBoard(init.board);
          setMessages(init.messages);
          setPresence(init.presence);
          setPending(init.pending);
          document.title = `${init.board.name.replace(/\.excalidraw$/, "")} · drawloop`;
        },
        onMessage: (message) => {
          setMessages((list) => {
            const index = list.findIndex((m) => m.id === message.id);
            if (index === -1) return [...list, message];
            const next = list.slice();
            next[index] = message;
            return next;
          });
          if (message.role === "agent" && !chatOpenRef.current) setToast({ id: message.id, text: message.text });
        },
        onPresence: setPresence,
        onPending: (next) => setPending({ count: next.count, summary: next.summary }),
        onAgentChange: (ids) => setAgentMarks((marks) => [...marks.slice(-4), { key: `${Date.now()}-${marks.length}`, at: Date.now(), ids }]),
        shouldFollow: () => followRef.current,
      }),
    [],
  );

  useEffect(() => {
    sync.connect();
    return () => sync.close();
  }, [sync]);

  useEffect(() => {
    if (!api) return;
    sync.attach(api);
    // For scripts and the browser console: the Excalidraw API of this board.
    window.drawloop = { api };
  }, [api, sync]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 9000);
    return () => clearTimeout(timer);
  }, [toast]);

  const onChange = useCallback(
    (elements, appState) => {
      if (appState.theme !== theme) {
        setTheme(appState.theme);
        store("drawloop-theme", appState.theme);
      }
      sync.onChange(elements, appState);
      // Recomputed on every change so a chip follows a relabel by the user or the agent.
      const selected = Object.keys(appState.selectedElementIds ?? {}).filter((id) => appState.selectedElementIds[id]);
      const next = describeTargets(api, selected);
      setTargets((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    },
    [api, sync, theme],
  );

  const openChat = useCallback((open) => {
    setChatOpen(open);
    store("drawloop-chat", open ? "open" : "closed");
    setToast(null);
  }, []);

  const startNote = useCallback(() => {
    openChat(true);
    setFocusSignal((n) => n + 1);
  }, [openChat]);

  const toggleFollow = useCallback(() => {
    setFollow((on) => {
      store("drawloop-follow", on ? "off" : "on");
      return !on;
    });
  }, []);

  const show = useCallback(
    (ids) => {
      const found = sync.focus(ids);
      setHoverIds(found.length ? found : null);
      if (found.length) setTimeout(() => setHoverIds((current) => (current === found ? null : current)), 1800);
    },
    [sync],
  );

  const expireMarks = useCallback((cutoff) => setAgentMarks((marks) => marks.filter((mark) => mark.at > cutoff)), []);

  const startResize = (event) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = chatWidth;
    let width = startWidth;
    const move = (e) => {
      width = Math.min(MAX_CHAT, Math.max(MIN_CHAT, startWidth + startX - e.clientX));
      setChatWidth(width);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      store("drawloop-chat-width", String(width));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  const renderTopRightUI = useCallback(
    () =>
      chatOpen ? null : (
        <button type="button" className="dl-toggle" onClick={() => openChat(true)} aria-label="Open the chat with the agent">
          <ChatIcon />
          <span>Chat</span>
          {toast ? <i className="dl-unread" aria-label="New reply" /> : null}
        </button>
      ),
    [chatOpen, openChat, toast],
  );

  return (
    <div className={`dl-app${chatOpen ? " dl-chat-open" : ""}`} data-theme={theme} style={{ "--dl-chat-width": `${chatWidth}px` }}>
      <main className="dl-canvas">
        <Excalidraw
          excalidrawAPI={setApi}
          theme={theme}
          name={board?.name?.replace(/\.excalidraw$/, "")}
          UIOptions={UI_OPTIONS}
          validateEmbeddable
          onChange={onChange}
          renderTopRightUI={renderTopRightUI}
        />
        <Overlay api={api} agentMarks={agentMarks} hoverIds={hoverIds} canNote={targets.length > 0} onNote={startNote} onExpire={expireMarks} />
        {toast && !chatOpen ? (
          <div className="dl-toast" role="status">
            <AgentMark />
            <button type="button" className="dl-toast-text" onClick={() => openChat(true)}>
              {toast.text.replace(/[*`]/g, "").slice(0, 140)}
            </button>
            <button type="button" className="dl-icon-button" onClick={() => setToast(null)} aria-label="Dismiss">
              <CloseIcon size={14} />
            </button>
          </div>
        ) : null}
      </main>
      {chatOpen ? (
        <>
          <div className="dl-resizer" onPointerDown={startResize} role="separator" aria-orientation="vertical" aria-label="Resize the chat" />
          <Chat
            board={board}
            connected={connected}
            messages={messages}
            presence={presence}
            pending={pending}
            targets={targets}
            follow={follow}
            focusSignal={focusSignal}
            onToggleFollow={toggleFollow}
            onClose={() => openChat(false)}
            onSend={(notes) => sync.send({ type: "send", notes })}
            onShow={show}
            onHover={setHoverIds}
          />
        </>
      ) : null}
    </div>
  );
}
