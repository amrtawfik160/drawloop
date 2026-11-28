import { useEffect, useRef, useState } from "react";

const PRESENCE = {
  listening: "Agent is listening",
  working: "Agent is working",
  away: "No agent is waiting",
};

const RECEIPT = {
  sent: "Waiting for the agent",
  seen: "Seen by the agent",
  done: "Answered",
};

export function ChatIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 4.5h12a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 14.5H9l-4 3v-3H4A1.5 1.5 0 0 1 2.5 13V6A1.5 1.5 0 0 1 4 4.5Z" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M5 5l10 10M15 5L5 15" />
    </svg>
  );
}

/** Agent text with `code` and **bold**, built as React nodes so nothing is parsed as HTML. */
function RichText({ text }) {
  const parts = String(text).split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{part.slice(2, -2)}</strong>;
    return part;
  });
}

function TargetChip({ target, onShow, onRemove }) {
  return (
    <span className="dl-chip">
      <button type="button" className="dl-chip-main" onClick={() => onShow([target.id])} title="Show on the board">
        <span className="dl-chip-kind">{target.kind}</span>
        {target.label ? <span className="dl-chip-label">{target.label}</span> : null}
      </button>
      {onRemove ? (
        <button type="button" className="dl-chip-x" onClick={onRemove} aria-label="Detach from this note">
          <CloseIcon />
        </button>
      ) : null}
    </span>
  );
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function activityText(counts = {}) {
  if (counts.restored) return "Agent restored a checkpoint";
  const parts = [];
  if (counts.drew) parts.push(`drew ${plural(counts.drew, "element")}`);
  if (counts.changed) parts.push(`changed ${counts.changed}`);
  if (counts.erased) parts.push(`erased ${counts.erased}`);
  return `Agent ${parts.join(", ") || "updated the board"}`;
}

function Message({ message, onShow }) {
  if (message.role === "activity") {
    return (
      <li className="dl-activity">
        <span>{activityText(message.counts)}</span>
        {message.ids?.length ? (
          <button type="button" onClick={() => onShow(message.ids)}>
            Show
          </button>
        ) : null}
      </li>
    );
  }
  const mine = message.role === "user";
  return (
    <li className={`dl-message ${mine ? "dl-mine" : "dl-theirs"}`}>
      <div className="dl-bubble">
        {message.targets?.length ? (
          <div className="dl-chips">
            {message.targets.map((target) => (
              <TargetChip key={target.id} target={target} onShow={onShow} />
            ))}
          </div>
        ) : null}
        {message.text ? <p>{mine ? message.text : <RichText text={message.text} />}</p> : null}
        {message.edits ? <p className="dl-edits-tag">with {plural(message.edits, "board edit")}</p> : null}
      </div>
      {mine ? <span className={`dl-receipt dl-receipt-${message.status}`}>{RECEIPT[message.status] ?? ""}</span> : null}
    </li>
  );
}

export function Chat({ board, connected, messages, presence, pending, targets, follow, onToggleFollow, onClose, onSend, onShow }) {
  const [draft, setDraft] = useState("");
  const [queued, setQueued] = useState([]);
  const [detached, setDetached] = useState(false);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const targetKey = targets.map((t) => t.id).join(",");

  useEffect(() => setDetached(false), [targetKey]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, queued.length]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  }, [draft]);

  const attached = detached ? [] : targets;
  const text = draft.trim();
  const canSend = connected && Boolean(text || queued.length || pending.count);

  const currentNote = () => (text ? [{ text, targets: attached }] : []);

  const addNote = () => {
    if (!text) return;
    setQueued((notes) => [...notes, { key: `${Date.now()}-${notes.length}`, text, targets: attached }]);
    setDraft("");
  };

  const send = () => {
    if (!canSend) return;
    const notes = [...queued, ...currentNote()].map((note) => ({ text: note.text, targets: note.targets.map((t) => t.id) }));
    if (onSend(notes) === false) return;
    setQueued([]);
    setDraft("");
  };

  const onKeyDown = (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (event.altKey) addNote();
    else send();
  };

  const state = connected ? presence : "offline";
  const sendLabel = !text && !queued.length && pending.count ? "Send edits" : "Send";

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
          Follow
        </button>
        <button type="button" className="dl-icon-button" onClick={onClose} aria-label="Close the chat">
          <CloseIcon />
        </button>
      </header>

      <ol className="dl-messages" ref={listRef}>
        {messages.length === 0 && queued.length === 0 ? (
          <li className="dl-empty">
            <strong>Draw with your agent</strong>
            <p>Move things, draw over them, or select something and say what should change.</p>
            <p>Your message goes to the agent with every edit you made on the board.</p>
          </li>
        ) : null}
        {messages.map((message) => (
          <Message key={message.id} message={message} onShow={onShow} />
        ))}
        {queued.map((note) => (
          <li key={note.key} className="dl-message dl-mine dl-queued">
            <div className="dl-bubble">
              {note.targets.length ? (
                <div className="dl-chips">
                  {note.targets.map((target) => (
                    <TargetChip key={target.id} target={target} onShow={onShow} />
                  ))}
                </div>
              ) : null}
              <p>{note.text}</p>
            </div>
            <span className="dl-receipt">
              Not sent yet ·{" "}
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
            <summary>{plural(pending.count, "board edit")} will go with your next message</summary>
            <ul>
              {pending.summary.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
              {pending.count > pending.summary.length ? <li>and {pending.count - pending.summary.length} more</li> : null}
            </ul>
          </details>
        ) : null}
        {attached.length ? (
          <div className="dl-chips dl-attached">
            <span className="dl-about">About</span>
            {attached.slice(0, 4).map((target) => (
              <TargetChip key={target.id} target={target} onShow={onShow} />
            ))}
            {attached.length > 4 ? <span className="dl-about">and {attached.length - 4} more</span> : null}
            <button type="button" className="dl-chip-x" onClick={() => setDetached(true)} aria-label="Send without the selection">
              <CloseIcon />
            </button>
          </div>
        ) : null}
        <textarea
          ref={inputRef}
          rows={1}
          value={draft}
          placeholder={attached.length ? "Say what should change here" : "Message the agent"}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          aria-label="Message the agent"
        />
        <div className="dl-actions">
          <span className="dl-hint">{presence === "away" && connected ? "Kept until an agent polls." : "Enter sends. Alt+Enter adds a note."}</span>
          <button type="button" className="dl-button" onClick={addNote} disabled={!text}>
            Add note
          </button>
          <button type="button" className="dl-button dl-primary" onClick={send} disabled={!canSend}>
            {sendLabel}
          </button>
        </div>
      </footer>
    </aside>
  );
}
