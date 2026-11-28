import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { History, Issues } from "./Panels.jsx";
import { ShareDialog } from "./Share.jsx";
import {
  AgentMark,
  ChatIcon,
  CheckIcon,
  CloseIcon,
  CollapseIcon,
  CopyIcon,
  ExpandIcon,
  HistoryIcon,
  ImageIcon,
  MoreIcon,
  SendIcon,
  ShapeGlyph,
  ShareIcon,
  WarningIcon,
} from "./icons.jsx";
import { clock, plural, withoutIds } from "./text.js";

const PRESENCE = {
  listening: "Agent is listening",
  working: "Agent is working",
  away: "No agent is waiting",
  ended: "Session ended",
  offline: "Reconnecting",
};

const RECEIPT = {
  sent: "waiting for the agent",
  seen: "seen by the agent",
  done: "answered",
};

const CONNECT_COMMAND = "claude mcp add drawloop -- drawloop mcp";
const MAX_IMAGES = 6;
const SHORTCUT = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘I" : "Ctrl+I";

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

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

function TargetChip({ target, onShow, onHover }) {
  return (
    <button
      type="button"
      className="dl-chip"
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

function Thumbs({ images, onRemove }) {
  if (!images?.length) return null;
  return (
    <div className="dl-thumbs">
      {images.map((id) => (
        <span key={id} className="dl-thumb">
          <a href={`/attachments/${id}`} target="_blank" rel="noreferrer">
            <img src={`/attachments/${id}`} alt="Attached image" />
          </a>
          {onRemove ? (
            <button type="button" onClick={() => onRemove(id)} aria-label="Remove the image">
              <CloseIcon size={11} />
            </button>
          ) : null}
        </span>
      ))}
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

function Message({ message, onShow, onHover, onAnswer }) {
  if (message.role === "system") return <li className="dl-activity">{message.text}</li>;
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
          {message.options?.length ? (
            <div className="dl-options">
              {message.options.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={message.answered === option ? "dl-chosen" : ""}
                  disabled={message.answered !== undefined}
                  onClick={() => onAnswer(message, option)}
                >
                  {message.answered === option ? <CheckIcon /> : null}
                  {option}
                </button>
              ))}
            </div>
          ) : null}
          <span className="dl-receipt">{clock(message.at)}</span>
        </div>
      </li>
    );
  }
  return (
    <li className="dl-message dl-mine">
      <div className="dl-bubble">
        <Chips targets={message.targets} onShow={onShow} onHover={onHover} />
        <Thumbs images={message.images} />
        {message.text ? <p>{message.text}</p> : null}
        {message.edits ? (
          <p className="dl-edits-tag">
            {message.text ? "with " : ""}
            {plural(message.edits, "board edit")}
          </p>
        ) : null}
      </div>
      <span className={`dl-receipt dl-receipt-${message.status}`}>
        {clock(message.at)}, {RECEIPT[message.status] ?? "sent"}
      </span>
    </li>
  );
}

function EmptyState({ away }) {
  const [copied, setCopied] = useState(false);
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
          <button
            type="button"
            title="Copy the command"
            onClick={async () => {
              setCopied(await copyText(CONNECT_COMMAND));
              setTimeout(() => setCopied(false), 1600);
            }}
          >
            <code>{CONNECT_COMMAND}</code>
            <CopyIcon />
            <span className="dl-copied" role="status">
              {copied ? "Copied" : ""}
            </span>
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

function Menu({ follow, ended, boardKey, onToggleFollow, onEnd, onShare }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [boards, setBoards] = useState([]);
  const ref = useRef(null);
  // The other boards open on this server, read each time the menu opens.
  useEffect(() => {
    if (!open) return;
    fetch("/api/boards")
      .then((response) => response.json())
      .then((result) => setBoards((result.boards ?? []).filter((board) => board.key !== boardKey)))
      .catch(() => setBoards([]));
  }, [open, boardKey]);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => {
      if (event.type === "keydown" ? event.key === "Escape" : !ref.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div className="dl-menu" ref={ref}>
      <button type="button" className="dl-icon-button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label="More actions">
        <MoreIcon />
      </button>
      {open ? (
        <div className="dl-menu-list" role="menu">
          <button type="button" role="menuitemcheckbox" aria-checked={follow} onClick={onToggleFollow}>
            <span className="dl-menu-check">{follow ? <CheckIcon /> : null}</span>
            <span>
              Follow the agent
              <small>Scroll the board to each change it makes</small>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={async () => {
              setCopied(await copyText(CONNECT_COMMAND));
              setTimeout(() => setCopied(false), 1600);
            }}
          >
            <span className="dl-menu-check">{copied ? <CheckIcon /> : <CopyIcon />}</span>
            <span>
              {copied ? "Copied" : "Copy the agent setup command"}
              <small>{CONNECT_COMMAND}</small>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onShare();
              setOpen(false);
            }}
          >
            <span className="dl-menu-check">
              <ShareIcon />
            </span>
            <span>
              Share or export
              <small>A file, a link that opens in Excalidraw, or a public page</small>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={ended}
            onClick={() => {
              onEnd();
              setOpen(false);
            }}
          >
            <span className="dl-menu-check" />
            <span>
              End the session
              <small>{ended ? "Already ended. Send a message to start again." : "Tells the agent to stop waiting on this board"}</small>
            </span>
          </button>
          {boards.length ? (
            <div className="dl-menu-boards">
              <span>Other boards</span>
              {boards.slice(0, 8).map((other) => (
                <a key={other.key} href={`/b/${other.key}`} role="menuitem" title={other.board}>
                  <i className={`dl-dot dl-presence-${other.presence}`} aria-hidden="true" />
                  <span>{other.name.replace(/\.excalidraw$/, "")}</span>
                  <small>{plural(other.elements, "element")}</small>
                </a>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The collapsed panel: a narrow strip that still shows what needs attention. */
export function Rail({ state, unread, unsent, issues, onExpand }) {
  return (
    <aside className="dl-rail" aria-label="Chat with the agent, collapsed">
      <button type="button" className="dl-icon-button" onClick={() => onExpand("chat")} aria-label={`Open the panel (${SHORTCUT})`} title={`Open the panel (${SHORTCUT})`}>
        <ExpandIcon />
      </button>
      <button type="button" className="dl-rail-item" onClick={() => onExpand("chat")} title={unread ? `${plural(unread, "new reply")}. ${PRESENCE[state]}` : PRESENCE[state]}>
        <ChatIcon />
        <i className={`dl-dot dl-presence-${state}`} aria-hidden="true" />
        {unread ? <b className="dl-badge dl-badge-new">{unread}</b> : null}
      </button>
      {unsent ? (
        <button type="button" className="dl-rail-item" onClick={() => onExpand("chat")} title={`${unsent} not sent yet`}>
          <SendIcon />
          <b className="dl-badge dl-badge-unsent">{unsent}</b>
        </button>
      ) : null}
      {issues ? (
        <button type="button" className="dl-rail-item" onClick={() => onExpand("issues")} title={plural(issues, "layout issue")}>
          <WarningIcon />
          <b className="dl-badge">{issues}</b>
        </button>
      ) : null}
    </aside>
  );
}

export function Chat({
  board,
  connected,
  messages,
  presence,
  ended,
  pending,
  issues,
  rounds,
  targets,
  follow,
  focusSignal,
  tab,
  onTab,
  onToggleFollow,
  onCollapse,
  onSend,
  onEnd,
  onRestore,
  onUpload,
  onShow,
  onHover,
  onUnsent,
}) {
  const storageKey = `drawloop-draft:${board?.file ?? ""}`;
  const [draft, setDraft] = useState("");
  const [queued, setQueued] = useState([]);
  const [images, setImages] = useState([]);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState("");
  const [detachedKey, setDetachedKey] = useState(null);
  const [editTargets, setEditTargets] = useState(null);
  const [sharing, setSharing] = useState(false);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const fileRef = useRef(null);
  const stuckToEnd = useRef(true);
  const targetKey = targets.map((t) => t.id).join(",");

  // Unsent work survives a reload of this tab.
  useEffect(() => {
    if (!board?.file) return;
    const saved = loadDraft(storageKey);
    setDraft(saved.draft ?? "");
    setQueued(Array.isArray(saved.queued) ? saved.queued : []);
    setImages(Array.isArray(saved.images) ? saved.images : []);
  }, [storageKey, board?.file]);

  useEffect(() => {
    if (!board?.file) return;
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify({ draft, queued, images }));
    } catch {
      // Storage can be blocked. The draft then lasts until the tab reloads.
    }
  }, [storageKey, board?.file, draft, queued, images]);

  useEffect(() => onUnsent(queued.length), [queued.length, onUnsent]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && stuckToEnd.current) list.scrollTop = list.scrollHeight;
  }, [messages, queued.length, presence, tab]);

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
  }, [draft, tab]);

  useEffect(() => {
    if (focusSignal) inputRef.current?.focus();
  }, [focusSignal]);

  // A note taken back for editing keeps the shapes it was about. Otherwise the selection
  // attaches, unless it is left over from the note before.
  const attached = editTargets ?? (detachedKey === targetKey ? [] : targets);
  const text = draft.trim();
  const hasNote = Boolean(text || images.length);
  const canSend = connected && !uploading && Boolean(hasNote || queued.length || pending.count);

  const clearComposer = () => {
    setDraft("");
    setImages([]);
    setEditTargets(null);
    setDetachedKey(targetKey);
    setError("");
  };

  const addNote = () => {
    if (!hasNote || uploading) return;
    setQueued((notes) => [...notes, { key: `${Date.now()}-${notes.length}`, text, targets: attached, images }]);
    clearComposer();
  };

  const send = () => {
    if (!canSend) return;
    const notes = [...queued, ...(hasNote ? [{ text, targets: attached, images }] : [])].map((note) => ({
      text: note.text,
      targets: note.targets.map((t) => t.id),
      images: note.images ?? [],
    }));
    if (onSend(notes) === false) return;
    stuckToEnd.current = true;
    setQueued([]);
    clearComposer();
  };

  const editNote = (note) => {
    setQueued((notes) => notes.filter((n) => n.key !== note.key));
    setDraft(note.text);
    setImages(note.images ?? []);
    setEditTargets(note.targets);
    inputRef.current?.focus();
  };

  const attach = async (files) => {
    const picked = [...files].filter((file) => file.type.startsWith("image/")).slice(0, MAX_IMAGES - images.length);
    if (!picked.length) return;
    setError("");
    setUploading((n) => n + picked.length);
    for (const file of picked) {
      try {
        const id = await onUpload(file);
        setImages((list) => (list.includes(id) ? list : [...list, id]));
      } catch (failure) {
        setError(failure.message);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const onKeyDown = (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (event.altKey) addNote();
    else send();
  };

  const state = !connected ? "offline" : ended ? "ended" : presence;
  const noteCount = queued.length + (hasNote ? 1 : 0);
  const sendLabel = noteCount > 1 ? `Send ${noteCount} notes` : !hasNote && !queued.length && pending.count ? `Send ${plural(pending.count, "edit")}` : "Send";
  const hint = error
    ? error
    : !connected
      ? "Reconnecting. Your notes are kept."
      : ended
        ? "Session ended. A new message starts it again."
        : presence === "away"
          ? "No agent is waiting. Your message is kept for the next one."
          : "Enter to send. Alt+Enter to add a note.";

  const tabs = [
    { id: "chat", label: "Chat", icon: <ChatIcon /> },
    { id: "issues", label: "Issues", icon: <WarningIcon />, count: issues.length },
    { id: "history", label: "History", icon: <HistoryIcon />, count: rounds.length },
  ];

  return (
    <aside className="dl-chat" aria-label="Chat with the agent">
      <header className="dl-chat-head">
        <button type="button" className="dl-icon-button" onClick={onCollapse} aria-label={`Collapse the panel (${SHORTCUT})`} title={`Collapse (${SHORTCUT})`}>
          <CollapseIcon />
        </button>
        <div className="dl-chat-title">
          <strong title={board?.file}>{board?.name?.replace(/\.excalidraw$/, "") ?? "Board"}</strong>
          <span className={`dl-presence dl-presence-${state}`}>
            <i className="dl-dot" aria-hidden="true" />
            {PRESENCE[state]}
          </span>
        </div>
        <Menu follow={follow} ended={ended} boardKey={board?.key} onToggleFollow={onToggleFollow} onEnd={onEnd} onShare={() => setSharing(true)} />
      </header>

      {sharing && board ? <ShareDialog board={board} onClose={() => setSharing(false)} /> : null}

      <div className="dl-tabs" role="tablist">
        {tabs.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={tab === item.id ? "dl-on" : ""} onClick={() => onTab(item.id)}>
            {item.icon}
            {item.label}
            {item.count ? <b className="dl-badge">{item.count}</b> : null}
          </button>
        ))}
      </div>

      {tab === "issues" ? (
        <Issues
          issues={issues}
          onShow={onShow}
          onHover={onHover}
          onQueue={(note) => {
            setQueued((notes) => [...notes, { key: `${Date.now()}-${notes.length}`, images: [], ...note }]);
            onTab("chat");
          }}
        />
      ) : null}
      {tab === "history" ? <History rounds={rounds} onRestore={onRestore} /> : null}

      {tab === "chat" ? (
        <>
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
              <Message
                key={message.id}
                message={message}
                onShow={onShow}
                onHover={onHover}
                onAnswer={(question, option) => onSend([{ text: option, targets: [], images: [], answers: question.id }])}
              />
            ))}
            {connected && !ended && presence === "working" ? (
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
                  <Chips targets={note.targets.filter((t) => t.label || t.kind !== "element")} onShow={onShow} onHover={onHover} />
                  <Thumbs images={note.images} />
                  <p>{note.text}</p>
                </div>
                <span className="dl-receipt">
                  Not sent yet.{" "}
                  <button type="button" onClick={() => editNote(note)}>
                    Edit
                  </button>{" "}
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
                <summary>{plural(pending.count, "board edit")} not sent yet</summary>
                <ul>
                  {pending.summary.map((line, i) => (
                    <li key={i}>{withoutIds(line)}</li>
                  ))}
                  {pending.count > pending.summary.length ? <li>and {pending.count - pending.summary.length} more</li> : null}
                </ul>
              </details>
            ) : null}
            <div
              className="dl-field"
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                attach(event.dataTransfer.files);
              }}
            >
              {attached.length ? (
                <div className="dl-chips dl-attached">
                  <span className="dl-more">About</span>
                  {attached.slice(0, 4).map((target) => (
                    <TargetChip key={target.id} target={target} onShow={onShow} onHover={onHover} />
                  ))}
                  {attached.length > 4 ? <span className="dl-more">and {attached.length - 4} more</span> : null}
                  <button
                    type="button"
                    className="dl-chip-x"
                    onClick={() => {
                      setEditTargets(null);
                      setDetachedKey(targetKey);
                    }}
                    aria-label="Write without these shapes"
                    title="Write without these shapes"
                  >
                    <CloseIcon size={12} />
                  </button>
                </div>
              ) : null}
              <Thumbs images={images} onRemove={(id) => setImages((list) => list.filter((item) => item !== id))} />
              <textarea
                ref={inputRef}
                rows={1}
                value={draft}
                placeholder={attached.length ? "What should change here?" : "Message the agent"}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
                onPaste={(event) => {
                  if (event.clipboardData.files.length) attach(event.clipboardData.files);
                }}
                aria-label="Message the agent"
              />
            </div>
            <div className="dl-actions">
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                hidden
                onChange={(event) => {
                  attach(event.target.files);
                  event.target.value = "";
                }}
              />
              <button type="button" className="dl-icon-button" onClick={() => fileRef.current?.click()} disabled={images.length >= MAX_IMAGES} aria-label="Attach an image" title="Attach an image. You can also paste or drop one.">
                <ImageIcon />
              </button>
              <span className={`dl-hint${error ? " dl-hint-error" : ""}`} role={error ? "alert" : undefined}>
                {uploading ? "Attaching the image" : hint}
              </span>
              <button type="button" className="dl-button" onClick={addNote} disabled={!hasNote || Boolean(uploading)} title="Keep this note and write another before sending (Alt+Enter)">
                Add note
              </button>
              <button type="button" className="dl-button dl-primary" onClick={send} disabled={!canSend}>
                {sendLabel}
                <SendIcon />
              </button>
            </div>
          </footer>
        </>
      ) : null}
    </aside>
  );
}
