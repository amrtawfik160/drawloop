import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Chat, ChatIcon } from "./Chat.jsx";
import { BoardSync } from "./sync.js";

const UI_OPTIONS = { canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: true } };
const KIND = { iframe: "html card", freedraw: "freehand stroke" };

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
    const bound = (element.boundElements ?? []).find((b) => b.type === "text");
    const label = element.type === "text" ? element.text : element.type === "frame" ? element.name : elements.get(bound?.id)?.text;
    targets.push({ id: element.id, kind: KIND[element.type] ?? element.type, label: (label ?? "").replace(/\s+/g, " ").slice(0, 60) });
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
  const [follow, setFollow] = useState(() => stored("drawloop-follow", "off") === "on");
  const [unread, setUnread] = useState(false);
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
          if (message.role === "agent" && !chatOpenRef.current) setUnread(true);
        },
        onPresence: setPresence,
        onPending: (next) => setPending({ count: next.count, summary: next.summary }),
        shouldFollow: () => followRef.current,
      }),
    [],
  );

  useEffect(() => {
    sync.connect();
    return () => sync.close();
  }, [sync]);

  useEffect(() => {
    if (api) sync.attach(api);
  }, [api, sync]);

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

  const toggleChat = useCallback(() => {
    setChatOpen((open) => {
      store("drawloop-chat", open ? "closed" : "open");
      return !open;
    });
    setUnread(false);
  }, []);

  const toggleFollow = useCallback(() => {
    setFollow((on) => {
      store("drawloop-follow", on ? "off" : "on");
      return !on;
    });
  }, []);

  return (
    <div className={`dl-app${chatOpen ? " dl-chat-open" : ""}`} data-theme={theme}>
      <main className="dl-canvas">
        <Excalidraw
          excalidrawAPI={setApi}
          theme={theme}
          name={board?.name?.replace(/\.excalidraw$/, "")}
          UIOptions={UI_OPTIONS}
          validateEmbeddable
          onChange={onChange}
          renderTopRightUI={() =>
            chatOpen ? null : (
              <button type="button" className="dl-toggle" onClick={toggleChat} aria-label="Open the chat with the agent">
                <ChatIcon />
                <span>Chat</span>
                {unread ? <i className="dl-unread" aria-label="New reply" /> : null}
              </button>
            )
          }
        />
      </main>
      {chatOpen ? (
        <Chat
          board={board}
          connected={connected}
          messages={messages}
          presence={presence}
          pending={pending}
          targets={targets}
          follow={follow}
          onToggleFollow={toggleFollow}
          onClose={toggleChat}
          onSend={(notes) => sync.send({ type: "send", notes })}
          onShow={(ids) => sync.focus(ids, true)}
        />
      ) : null}
    </div>
  );
}
