import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AgentMark, CloseIcon, CopyIcon, EyeIcon, SendIcon, ShapeGlyph } from "./icons.jsx";

const PRESENCE = {
  listening: "Agent is listening",
  working: "Agent is working",
  away: "No agent is waiting",
};

const RECEIPT = {
  sent: "waiting for the agent",
  seen: "seen by the agent",
  done: "answered",
};

const CONNECT_COMMAND = "claude mcp add drawloop -- drawloop mcp";

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function clock(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Edit sentences are written for the agent and carry element ids. People do not need the ids. */
const withoutIds = (line) => line.replace(/ \([^(),\s]+\)/g, "");

function inline(text, keyPrefix) {
  return String(text)
    .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g)
    .map((part, i) => {
      const key = `${keyPrefix}-${i}`;
      if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={key}>{part.slice(1, -1)}</code>;
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={key}>{part.slice(2, -2)}</strong>;
      const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(part);
      if (link) {
        return (
          <a key={key} href={link[2]} target="_blank" rel="noreferrer noopener">
            {link[1]}
          </a>
        );
      }
      return part;
    });
}

/**
 * The agent's Markdown, as React nodes: paragraphs, lists, code blocks, bold, code and links.
 * Nothing is parsed as HTML, so a reply can never inject markup into the page.
 */
function Markdown({ text }) {
  const blocks = [];
  const lines = String(text).replace(/\r/g, "").split("\n");
  let paragraph = [];
  let list = null;
  const flush = () => {
    if (paragraph.length) blocks.push({ type: "p", text: paragraph.join("\n") });
    if (list) blocks.push(list);
    paragraph = [];
    list = null;
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      flush();
      const code = [];
      for (i += 1; i < lines.length && !lines[i].trim().startsWith("```"); i += 1) code.push(lines[i]);
      blocks.push({ type: "pre", text: code.join("\n") });
      continue;
    }
    const item = /^\s*(?:([-*])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (item) {
      const type = item[1] ? "ul" : "ol";
      if (paragraph.length || (list && list.type !== type)) flush();
      list ??= { type, items: [] };
      list.items.push(item[3]);
    } else if (!line.trim()) flush();
    else {
      if (list) flush();
      paragraph.push(line);
    }
  }
  flush();
  return blocks.map((block, i) => {
    if (block.type === "pre") return <pre key={i}>{block.text}</pre>;
    if (block.type === "p") return <p key={i}>{inline(block.text, i)}</p>;
    const List = block.type;
    return (
      <List key={i}>
        {block.items.map((item, j) => (
          <li key={j}>{inline(item, `${i}-${j}`)}</li>
        ))}
      </List>
    );
  });
}

function TargetChip({ target, onShow, onHover, onRemove }) {
  return (
    <span className="dl-chip">
      <button
        type="button"
        className="dl-chip-main"
        onClick={() => onShow([target.id])}
        onMouseEnter={() => onHover([target.id])}
        onMouseLeave={() => onHover(null)}
        onFocus={() => onHover([target.id])}
        onBlur={() => onHover(null)}
        title="Show on the board"
      >
        <ShapeGlyph type={target.type} />
        <span className="dl-chip-label">{target.label || target.kind}</span>
      </button>
      {onRemove ? (
        <button type="button" className="dl-chip-x" onClick={onRemove} aria-label="Detach from this note">
          <CloseIcon size={12} />
        </button>
      ) : null}
    </span>
  );
}

function Chips({ targets, onShow, onHover, max = 12 }) {
  if (!targets?.length) return null;
  return (
    <div className="dl-chips">
      {targets.slice(0, max).map((target) => (
        <TargetChip key={target.id} target={target} onShow={onShow} onHover={onHover} />
      ))}
      {targets.length > max ? <span className="dl-more">and {targets.length - max} more</span> : null}
    </div>
  );
}

function activityText(counts = {}) {
  if (counts.restored) return "Agent restored a checkpoint";
  const parts = [];
  if (counts.drew) parts.push(`drew ${plural(counts.drew, "element")}`);
  if (counts.changed) parts.push(`changed ${counts.changed}`);
  if (counts.erased) parts.push(`erased ${counts.erased}`);
  return `Agent ${parts.join(", ") || "updated the board"}`;
}

function Message({ message, onShow, onHover }) {
  if (message.role === "activity") {
    return (
      <li className="dl-activity">
        <span>{activityText(message.counts)}</span>
        {message.ids?.length ? (
          <button type="button" onClick={() => onShow(message.ids)} onMouseEnter={() => onHover(message.ids)} onMouseLeave={() => onHover(null)}>
            Show
          </button>
        ) : null}
      </li>
    );
  }
  if (message.role === "agent") {
    return (
      <li className="dl-message dl-theirs">
        <AgentMark />
        <div className="dl-body">
          <div className="dl-bubble">
            <Markdown text={message.text} />
            <Chips targets={message.targets} onShow={onShow} onHover={onHover} />
          </div>
          <span className="dl-receipt">{clock(message.at)}</span>
        </div>
      </li>
    );
  }
  return (
    <li className="dl-message dl-mine">
      <div className="dl-bubble">
        <Chips targets={message.targets} onShow={onShow} onHover={onHover} />
        {message.text ? <p>{message.text}</p> : null}
        {message.edits ? <p className="dl-edits-tag">{message.text ? "with " : ""}{plural(message.edits, "board edit")}</p> : null}
      </div>
      <span className={`dl-receipt dl-receipt-${message.status}`}>
        {clock(message.at)}, {RECEIPT[message.status] ?? "sent"}
      </span>
    </li>
  );
}

function EmptyState({ away }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(CONNECT_COMMAND);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard access can be refused. The command stays selectable.
    }
  };
  return (
    <li className="dl-empty">
      <strong>Draw with your agent</strong>
      <ol>
        <li>Change the board. Move a shape, sketch over it, or delete an arrow.</li>
        <li>Select a shape and write what should happen to it.</li>
        <li>Press Send. The agent gets your notes and every edit you made.</li>
      </ol>
      {away ? (
        <div className="dl-connect">
          <span>No agent is connected yet. In Claude Code, run</span>
          <button type="button" onClick={copy} title="Copy the command">
            <code>{CONNECT_COMMAND}</code>
            <CopyIcon />
            <span className="dl-copied" role="status">{copied ? "Copied" : ""}</span>
          </button>
          <span>then ask it to draw on the drawloop board.</span>
        </div>
      ) : null}
    </li>
  );
}

function loadDraft(key) {
  try {
    return JSON.parse(window.sessionStorage.getItem(key)) ?? {};
  } catch {
    return {};
  }
}

export function Chat({ board, connected, messages, presence, pending, targets, follow, focusSignal, onToggleFollow, onClose, onSend, onShow, onHover }) {
  const storageKey = `drawloop-draft:${board?.file ?? ""}`;
  const [draft, setDraft] = useState("");
  const [queued, setQueued] = useState([]);
  const [detachedKey, setDetachedKey] = useState(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const stuckToEnd = useRef(true);
  const targetKey = targets.map((t) => t.id).join(",");

  // Unsent work survives a reload of this tab.
  useEffect(() => {
    if (!board?.file) return;
    const saved = loadDraft(storageKey);
    setDraft(saved.draft ?? "");
    setQueued(Array.isArray(saved.queued) ? saved.queued : []);
  }, [storageKey, board?.file]);

  useEffect(() => {
    if (!board?.file) return;
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify({ draft, queued }));
    } catch {
      // Storage can be blocked. The draft then lasts until the tab reloads.
    }
  }, [storageKey, board?.file, draft, queued]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && stuckToEnd.current) list.scrollTop = list.scrollHeight;
  }, [messages, queued.length, presence]);

  // The field is as tall as its text. It is measured again when the panel changes width,
  // because a measurement taken before the panel has its final width is too tall.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return undefined;
    const fit = () => {
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(input.parentElement);
    return () => observer.disconnect();
  }, [draft]);

  useEffect(() => {
    if (focusSignal) inputRef.current?.focus();
  }, [focusSignal]);

  // A selection left over from the last note does not attach itself to the next one.
  const attached = detachedKey === targetKey ? [] : targets;
  const text = draft.trim();
  const canSend = connected && Boolean(text || queued.length || pending.count);

  const addNote = () => {
    if (!text) return;
    setQueued((notes) => [...notes, { key: `${Date.now()}-${notes.length}`, text, targets: attached }]);
    setDraft("");
    setDetachedKey(targetKey);
  };

  const send = () => {
    if (!canSend) return;
    const notes = [...queued, ...(text ? [{ text, targets: attached }] : [])].map((note) => ({
      text: note.text,
      targets: note.targets.map((t) => t.id),
    }));
    if (onSend(notes) === false) return;
    stuckToEnd.current = true;
    setQueued([]);
    setDraft("");
    setDetachedKey(targetKey);
  };

  const onKeyDown = (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (event.altKey) addNote();
    else send();
  };

  const state = connected ? presence : "offline";
  const sendLabel = !text && !queued.length && pending.count ? `Send ${plural(pending.count, "edit")}` : queued.length ? `Send ${queued.length + (text ? 1 : 0)} notes` : "Send";
  const hint = !connected
    ? "Reconnecting. Your notes are kept."
    : presence === "away"
      ? "No agent is waiting. Your message is kept for the next one."
      : "Enter to send. Alt+Enter to add a note.";

  return (
    <aside className="dl-chat" aria-label="Chat with the agent">
      <header className="dl-chat-head">
        <div className="dl-chat-title">
          <strong title={board?.file}>{board?.name?.replace(/\.excalidraw$/, "") ?? "Board"}</strong>
          <span className={`dl-presence dl-presence-${state}`}>
            <i aria-hidden="true" />
            {connected ? PRESENCE[presence] : "Reconnecting"}
          </span>
        </div>
        <button type="button" className={`dl-follow${follow ? " dl-on" : ""}`} onClick={onToggleFollow} aria-pressed={follow} title="Scroll the board to each change the agent makes">
          <EyeIcon />
          Follow
        </button>
        <button type="button" className="dl-icon-button" onClick={onClose} aria-label="Close the chat">
          <CloseIcon />
        </button>
      </header>

      <ol
        className="dl-messages"
        ref={listRef}
        onScroll={(event) => {
          const list = event.currentTarget;
          stuckToEnd.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
        }}
      >
        {messages.length === 0 && queued.length === 0 ? <EmptyState away={connected && presence === "away"} /> : null}
        {messages.map((message) => (
          <Message key={message.id} message={message} onShow={onShow} onHover={onHover} />
        ))}
        {connected && presence === "working" ? (
          <li className="dl-message dl-theirs dl-working" aria-label="The agent is working on your notes">
            <AgentMark />
            <div className="dl-bubble">
              <i />
              <i />
              <i />
            </div>
          </li>
        ) : null}
        {queued.map((note) => (
          <li key={note.key} className="dl-message dl-mine dl-queued">
            <div className="dl-bubble">
              <Chips targets={note.targets} onShow={onShow} onHover={onHover} />
              <p>{note.text}</p>
            </div>
            <span className="dl-receipt">
              Not sent yet.{" "}
              <button type="button" onClick={() => setQueued((notes) => notes.filter((n) => n.key !== note.key))}>
                Remove
              </button>
            </span>
          </li>
        ))}
      </ol>

      <footer className="dl-composer">
        {pending.count ? (
          <details className="dl-pending">
            <summary>
              {plural(pending.count, "board edit")} not sent yet
            </summary>
            <ul>
              {pending.summary.map((line, i) => (
                <li key={i}>{withoutIds(line)}</li>
              ))}
              {pending.count > pending.summary.length ? <li>and {pending.count - pending.summary.length} more</li> : null}
            </ul>
          </details>
        ) : null}
        <div className="dl-field">
          {attached.length ? (
            <div className="dl-chips dl-attached">
              <span className="dl-more">About</span>
              {attached.slice(0, 4).map((target) => (
                <TargetChip key={target.id} target={target} onShow={onShow} onHover={onHover} />
              ))}
              {attached.length > 4 ? <span className="dl-more">and {attached.length - 4} more</span> : null}
              <button type="button" className="dl-chip-x" onClick={() => setDetachedKey(targetKey)} aria-label="Write without the selection">
                <CloseIcon size={12} />
              </button>
            </div>
          ) : null}
          <textarea
            ref={inputRef}
            rows={1}
            value={draft}
            placeholder={attached.length ? "What should change here?" : "Message the agent"}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            aria-label="Message the agent"
          />
        </div>
        <div className="dl-actions">
          <span className="dl-hint">{hint}</span>
          <button type="button" className="dl-button" onClick={addNote} disabled={!text} title="Keep this note and write another before sending (Alt+Enter)">
            Add note
          </button>
          <button type="button" className="dl-button dl-primary" onClick={send} disabled={!canSend}>
            {sendLabel}
            <SendIcon />
          </button>
        </div>
      </footer>
    </aside>
  );
}
