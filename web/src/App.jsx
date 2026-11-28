import { Excalidraw, useHandleLibrary } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chat, Rail } from "./Chat.jsx";
import { Overlay } from "./Overlay.jsx";
import { AgentMark, ChatIcon, CloseIcon } from "./icons.jsx";
import { BoardSync } from "./sync.js";

const UI_OPTIONS = { canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: true } };
const KIND = { iframe: "html card", freedraw: "freehand stroke" };

async function libraryItems(query) {
  try {
    const response = await fetch(`/api/library/panel?${query}`);
    return response.ok ? (await response.json()).libraryItems : null;
  } catch {
    return null;
  }
}

/**
 * The Library panel is stored on the server: what the user added by hand, plus every library an
 * agent installed. The page starts with the hand-added items only. The installed libraries are
 * megabytes of shapes, so they are fetched when the panel is first opened. Only the hand-added
 * items are saved back.
 */
const libraryAdapter = {
  load: async () => {
    const own = await libraryItems("own=1");
    return own ? { libraryItems: own } : null;
  },
  save: async ({ libraryItems }) => {
    const own = libraryItems.filter((item) => !String(item.id).startsWith("drawloop:"));
    await fetch("/api/library/panel", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ libraryItems: own }) }).catch(() => {});
  },
};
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
  if (element.customData?.icon) return element.customData.iconLabel || element.customData.iconName;
  if (element.customData?.chart) return element.customData.chart.title || "";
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
    // Any piece of an icon stands for the icon.
    if (element?.customData?.iconPart) element = elements.get(element.customData.iconPart);
    if (!element || seen.has(element.id)) continue;
    seen.add(element.id);
    const special = element.customData?.icon ? "icon" : element.customData?.chart ? "chart" : null;
    targets.push({
      id: element.id,
      type: special ?? element.type,
      kind: special ?? KIND[element.type] ?? element.type,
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
  const [ended, setEnded] = useState(false);
  const [pending, setPending] = useState({ count: 0, summary: [] });
  const [issues, setIssues] = useState([]);
  const [rounds, setRounds] = useState([]);
  const [targets, setTargets] = useState([]);
  const [theme, setTheme] = useState(() => stored("drawloop-theme", window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  const [chatOpen, setChatOpen] = useState(() => stored("drawloop-chat", window.innerWidth > 760 ? "open" : "closed") === "open");
  const [chatWidth, setChatWidth] = useState(() => Math.min(MAX_CHAT, Math.max(MIN_CHAT, Number(stored("drawloop-chat-width", "392")) || 392)));
  const [tab, setTab] = useState("chat");
  const [follow, setFollow] = useState(() => stored("drawloop-follow", "off") === "on");
  const [toast, setToast] = useState(null);
  const [unread, setUnread] = useState(0);
  const [queuedNotes, setQueuedNotes] = useState(0);
  const [agentMarks, setAgentMarks] = useState([]);
  const [hoverIds, setHoverIds] = useState(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const [resizing, setResizing] = useState(false);
  const followRef = useRef(follow);
  const apiRef = useRef(null);
  apiRef.current = api;
  useHandleLibrary({ excalidrawAPI: api, adapter: libraryAdapter });
  const seenRef = useRef(true);
  // "no", "loading" or "yes": whether the installed libraries are in the Library panel yet.
  const installedRef = useRef("no");
  followRef.current = follow;
  // A reply counts as seen when the chat tab of the panel is showing and the page is in front.
  seenRef.current = chatOpen && tab === "chat" && !document.hidden;

  const sync = useMemo(
    () =>
      new BoardSync({
        onStatus: setConnected,
        onInit: (init) => {
          setBoard(init.board);
          setMessages(init.messages);
          setPresence(init.presence);
          setPending(init.pending);
          setIssues(init.issues ?? []);
          setRounds(init.rounds ?? []);
          setEnded(Boolean(init.ended));
        },
        onMessage: (message) => {
          setMessages((list) => {
            const index = list.findIndex((m) => m.id === message.id);
            if (index === -1) return [...list, message];
            const next = list.slice();
            next[index] = message;
            return next;
          });
          if (message.role === "agent" && !seenRef.current) {
            setUnread((n) => n + 1);
            setToast({ id: message.id, text: message.text });
          }
        },
        onPresence: setPresence,
        onPending: (next) => setPending({ count: next.count, summary: next.summary }),
        onIssues: setIssues,
        onRounds: setRounds,
        onEnded: setEnded,
        // A library the agent just installed goes into the user's Library panel too.
        // Before the panel has been opened there is nothing to add to: opening it fetches them all.
        onLibrary: async (id) => {
          if (installedRef.current === "no") return;
          const items = await libraryItems(`id=${encodeURIComponent(id)}`);
          if (items && apiRef.current) apiRef.current.updateLibrary({ libraryItems: items, merge: true });
        },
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

  // The browser tab says when a reply is waiting, for when the board is in the background.
  useEffect(() => {
    const name = board?.name?.replace(/\.excalidraw$/, "") ?? "drawloop";
    document.title = `${unread ? `(${unread}) ` : ""}${name} · drawloop`;
  }, [board, unread]);

  useEffect(() => {
    const clear = () => {
      if (!document.hidden && chatOpen && tab === "chat") setUnread(0);
    };
    clear();
    document.addEventListener("visibilitychange", clear);
    return () => document.removeEventListener("visibilitychange", clear);
  }, [chatOpen, tab]);

  const onChange = useCallback(
    (elements, appState) => {
      if (appState.theme !== theme) {
        setTheme(appState.theme);
        store("drawloop-theme", appState.theme);
      }
      sync.onChange(elements, appState);
      if (appState.openSidebar?.name === "default" && installedRef.current === "no") {
        installedRef.current = "loading";
        libraryItems("").then((items) => {
          if (items) {
            installedRef.current = "yes";
            api?.updateLibrary({ libraryItems: items, merge: true });
          } else {
            // Try again later, and not on every change while the server is away.
            setTimeout(() => (installedRef.current = "no"), 5000);
          }
        });
      }
      // Recomputed on every change so a chip follows a relabel by the user or the agent.
      const selected = Object.keys(appState.selectedElementIds ?? {}).filter((id) => appState.selectedElementIds[id]);
      const next = describeTargets(api, selected);
      setTargets((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    },
    [api, sync, theme],
  );

  const openChat = useCallback((open, nextTab) => {
    setChatOpen(open);
    store("drawloop-chat", open ? "open" : "closed");
    if (nextTab) setTab(nextTab);
    setToast(null);
  }, []);

  // Ctrl+I or Cmd+I collapses and opens the panel from anywhere, the text field included.
  useEffect(() => {
    const onKey = (event) => {
      if (event.key.toLowerCase() !== "i" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      setChatOpen((open) => {
        store("drawloop-chat", open ? "closed" : "open");
        return !open;
      });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const startNote = useCallback(() => {
    openChat(true, "chat");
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
    setResizing(true);
    const move = (e) => {
      width = Math.min(MAX_CHAT, Math.max(MIN_CHAT, startWidth + startX - e.clientX));
      setChatWidth(width);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      setResizing(false);
      store("drawloop-chat-width", String(width));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  const state = !connected ? "offline" : ended ? "ended" : presence;
  const unsent = queuedNotes + pending.count;

  // On a phone the collapsed panel is this button in Excalidraw's top bar. Wider screens get the rail.
  const renderTopRightUI = useCallback(
    () =>
      chatOpen ? null : (
        <button type="button" className="dl-toggle" onClick={() => openChat(true)} aria-label="Open the chat with the agent">
          <ChatIcon />
          <span>Chat</span>
          {unread ? <i className="dl-unread" aria-label="New reply" /> : null}
        </button>
      ),
    [chatOpen, openChat, unread],
  );

  return (
    <div className={`dl-app${chatOpen ? " dl-chat-open" : " dl-chat-collapsed"}${resizing ? " dl-resizing" : ""}`} data-theme={theme} style={{ "--dl-chat-width": `${chatWidth}px` }}>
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
            <button type="button" className="dl-toast-text" onClick={() => openChat(true, "chat")}>
              {toast.text.replace(/[*`]/g, "").slice(0, 140)}
            </button>
            <button type="button" className="dl-icon-button" onClick={() => setToast(null)} aria-label="Dismiss">
              <CloseIcon size={14} />
            </button>
          </div>
        ) : null}
      </main>
      {chatOpen ? <div className="dl-resizer" onPointerDown={startResize} role="separator" aria-orientation="vertical" aria-label="Resize the panel" /> : null}
      <div className="dl-side">
        {/* The chat stays mounted while collapsed so a draft and its attachments are never lost. */}
        <div className="dl-side-open" hidden={!chatOpen}>
          <Chat
            board={board}
            connected={connected}
            messages={messages}
            presence={presence}
            ended={ended}
            pending={pending}
            issues={issues}
            rounds={rounds}
            targets={targets}
            follow={follow}
            focusSignal={focusSignal}
            tab={tab}
            onTab={setTab}
            onToggleFollow={toggleFollow}
            onCollapse={() => openChat(false)}
            onSend={(notes) => sync.send({ type: "send", notes })}
            onEnd={() => sync.send({ type: "end" })}
            onRestore={(id) => sync.send({ type: "restore", id })}
            onUpload={(file) => sync.upload(file)}
            onShow={show}
            onHover={setHoverIds}
            onUnsent={setQueuedNotes}
          />
        </div>
        {chatOpen ? null : <Rail state={state} unread={unread} unsent={unsent} issues={issues.length} onExpand={(nextTab) => openChat(true, nextTab)} />}
      </div>
    </div>
  );
}
